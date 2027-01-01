import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { NativeBusChannel, NativeBusConfiguration, NativeMessageBusPort } from '../message/NativeMessageBus';
import { parseForumBootstrap } from '../message/ForumBootstrapParser';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { detectChallenge } from './ChallengeDetector';
import { forwardFailure, unexpectedResponse } from './NetworkResults';
import { PublicDnsPolicy } from './PublicDnsPolicy';
import { nativeHeaderValues, NativeHttpReply, NativeMessageBusTarget, NativeRcpTransport,
  NativeTransportCode } from './NativeRcpTransport';

// 论坛凭据与 Cookie 轮换仍只由 NativeRcpClient 管理；跨域订阅绝不调用此入口。
export type NativeForumBusRequest = (transport: NativeRcpTransport, path: string, body: string | undefined,
  html: boolean, owns: () => boolean) => Promise<NetworkResult<string>>;

function busPortFailure(reason: string): NetworkResult<string> {
  return unexpectedResponse<string>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
}

function busPortTransportFailure(code: number): NetworkResult<string> {
  if (code === NativeTransportCode.CANCELLED) return busPortFailure('实时连接所属会话或网络配置已变化。');
  if (code === NativeTransportCode.BAD_TARGET || code === NativeTransportCode.TOO_LARGE || code === NativeTransportCode.BUSY) {
    return busPortFailure('本次实时订阅读取未能完成。');
  }
  return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
    error: { code: NetworkErrorCode.NETWORK_FAILURE, requiresChallenge: false, message: '实时连接未能完成。',
      failureKind: code === 2300028 || code === 1007900028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
      suggestNetworkSettings: code === NativeTransportCode.BAD_DNS } };
}

// 一次 start 的只读订阅能力。cancel 是终态；恢复必须由上层创建新 port，不能复活旧长轮询。
export class NativeMessageBusRcpPort implements NativeMessageBusPort {
  private readonly bootstrapTransport: NativeRcpTransport;
  private pollTransport?: NativeRcpTransport;
  private target?: NativeMessageBusTarget;
  private sharedKey: string = '';
  private ready: boolean = false;
  private cancelled: boolean = false;
  private closed: boolean = false;
  private configTask?: Promise<NetworkResult<NativeBusConfiguration>>;
  private readonly expectedUserId: number;
  private readonly dns: () => PublicDnsPolicy;
  private readonly owner: () => boolean;
  private readonly forumRequest: NativeForumBusRequest;
  private readonly onDispose: () => void;

  // 配置、同源和跨域订阅只传递等待时间。重复字段或不规范日期使用引擎的保守默认值。
  static withRetryAfter(reply: NativeHttpReply, result: NetworkResult<string>): NetworkResult<string> {
    if (reply.status !== 429 || !result.error || result.error.requiresChallenge || result.loggedOutByServer) return result;
    const values = nativeHeaderValues(reply, 'retry-after');
    if (values.length !== 1) return result;
    const value = values[0].trim();
    if (/^\d+$/.test(value)) {
      const ms = Number(value) * 1000;
      if (Number.isSafeInteger(ms)) result.error.retryAfterMs = ms;
    } else if (value.length === 29) {
      const timestamp = Date.parse(value);
      if (Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === value) {
        result.error.retryAfterMs = Math.max(0, timestamp - Date.now());
      }
    }
    return result;
  }

  constructor(expectedUserId: number, dns: () => PublicDnsPolicy, owns: () => boolean,
    forumRequest: NativeForumBusRequest, onDispose: () => void) {
    this.expectedUserId = expectedUserId;
    this.dns = dns;
    this.owner = owns;
    this.forumRequest = forumRequest;
    this.onDispose = onDispose;
    this.bootstrapTransport = new NativeRcpTransport('https://linux.do', dns, (): boolean => this.current());
  }

  private current(): boolean {
    return !this.cancelled && !this.closed && this.owner();
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.ready = false;
    this.sharedKey = '';
    this.bootstrapTransport.dispose();
    this.pollTransport?.dispose();
  }

  dispose(): void {
    if (this.closed) return;
    this.cancel();
    this.closed = true;
    this.onDispose();
  }

  readConfig(): Promise<NetworkResult<NativeBusConfiguration>> {
    if (!this.current()) return Promise.resolve(forwardFailure<NativeBusConfiguration>(busPortFailure('实时连接已停止。')));
    if (!Number.isSafeInteger(this.expectedUserId) || this.expectedUserId <= 0) {
      return Promise.resolve(forwardFailure<NativeBusConfiguration>(busPortFailure('尚未验证论坛账号。')));
    }
    if (this.ready) return Promise.resolve<NetworkResult<NativeBusConfiguration>>({ success: true, statusCode: 200, challengeState: ChallengeState.NONE,
      data: { userId: this.expectedUserId } });
    if (this.configTask) return this.configTask;
    this.configTask = this.loadConfig().finally((): void => { this.configTask = undefined; });
    return this.configTask;
  }

  private async loadConfig(): Promise<NetworkResult<NativeBusConfiguration>> {
    const reply = await this.forumRequest(this.bootstrapTransport, '/', undefined, true, (): boolean => this.current());
    // A forum rejection may itself revoke this port; preserve that response's session/challenge signals.
    if (!reply.success) return forwardFailure<NativeBusConfiguration>(reply);
    if (!this.current()) return forwardFailure<NativeBusConfiguration>(busPortFailure('实时连接已停止。'));
    const config = parseForumBootstrap(reply.data ?? '');
    if (!config) return unexpectedResponse<NativeBusConfiguration>(reply.statusCode, ChallengeState.NONE, '论坛实时配置无法读取。');
    if (config.userId !== this.expectedUserId) {
      const rejected = unexpectedResponse<NativeBusConfiguration>(reply.statusCode, ChallengeState.NONE,
        '论坛实时配置的账号与当前会话不一致。', undefined, NetworkFailureKind.SESSION_EXPIRED);
      rejected.notLoggedIn = true;
      return rejected;
    }
    const target = NativeMessageBusTarget.parse(config.pollingBase);
    if (!target || (target.crossOrigin && !/^[!-~]{1,4096}$/.test(config.sharedSessionKey))) {
      return unexpectedResponse<NativeBusConfiguration>(reply.statusCode, ChallengeState.NONE, '论坛实时地址配置不可用。');
    }
    this.target = target;
    this.sharedKey = target.crossOrigin ? config.sharedSessionKey : '';
    this.pollTransport = new NativeRcpTransport(target, this.dns, (): boolean => this.current());
    this.ready = true;
    return { success: true, statusCode: reply.statusCode, challengeState: ChallengeState.NONE,
      data: { userId: this.expectedUserId } };
  }

  async poll(clientId: string, sequence: number, channels: NativeBusChannel[]): Promise<NetworkResult<string>> {
    if (!this.current() || !this.ready || !this.target || !this.pollTransport) return busPortFailure('实时连接尚未就绪。');
    const path = this.target.pollPath(clientId);
    if (!path || !Number.isSafeInteger(sequence) || sequence < 1 || !Array.isArray(channels) ||
      channels.length === 0 || channels.length > 128) return busPortFailure('实时订阅参数无效。');
    const names = new Set<string>();
    const fields: string[] = [];
    for (const channel of channels) {
      if (!channel || typeof channel.name !== 'string' || channel.name.length > 512 ||
        !/^\/(?!\/)[^\s?#\\\u0000-\u001f\u007f]+$/.test(channel.name) || names.has(channel.name) ||
        !Number.isSafeInteger(channel.position) || channel.position < -1) return busPortFailure('实时频道参数无效。');
      names.add(channel.name);
      fields.push(encodeURIComponent(channel.name) + '=' + channel.position);
    }
    fields.push('__seq=' + sequence);
    const body = fields.join('&');
    if (!this.target.crossOrigin) {
      return this.forumRequest(this.pollTransport, path, body, false, (): boolean => this.current());
    }
    // 全新 RCP Session 没有共享浏览器 Cookie 仓；仅携带论坛配置明确下发的专用订阅 key。
    const headers: Record<string, string> = { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest', 'Dont-Chunk': 'true', 'X-SILENCE-LOGGER': 'true',
      'X-Shared-Session-Key': this.sharedKey };
    try {
      const reply = await this.pollTransport.fetch(path, 'POST', headers, body, (): boolean => this.current(), undefined,
        (head: NativeHttpReply): boolean => nativeHeaderValues(head, 'discourse-logged-out')
          .some((value: string): boolean => value.trim() === '1'));
      if (!this.current()) return busPortFailure('实时连接已停止。');
      return NativeMessageBusRcpPort.withRetryAfter(reply, this.convertExternal(reply));
    } catch (error) {
      return busPortTransportFailure(this.current() ? (error as BusinessError)?.code ?? 0 : NativeTransportCode.CANCELLED);
    }
  }

  private convertExternal(reply: NativeHttpReply): NetworkResult<string> {
    const body = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(reply.body));
    const mime = (nativeHeaderValues(reply, 'content-type')[0] ?? '').toLowerCase().split(';')[0].trim();
    const challenge = detectChallenge(reply.status, mime, body, nativeHeaderValues(reply, 'cf-mitigated').join(','));
    if (challenge !== ChallengeState.NONE) {
      return { success: false, statusCode: reply.status, challengeState: challenge,
        error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, requiresChallenge: true, message: '实时连接需要用户确认验证。' } };
    }
    const loggedOut = nativeHeaderValues(reply, 'discourse-logged-out').some((value: string): boolean => value.trim() === '1');
    const isJson = mime === 'application/json' || mime.endsWith('+json');
    let notLoggedIn = false;
    if (isJson && (reply.status === 401 || reply.status === 403)) {
      try { notLoggedIn = (JSON.parse(body) as Record<string, string>)?.error_type === 'not_logged_in'; } catch (_) {}
    }
    if (loggedOut || reply.status < 200 || reply.status >= 300) {
      const failed = unexpectedResponse<string>(reply.status, challenge, '实时连接暂时不可用。', undefined,
        loggedOut || notLoggedIn || reply.status === 401 ? NetworkFailureKind.SESSION_EXPIRED : undefined);
      failed.notLoggedIn = notLoggedIn;
      failed.loggedOutByServer = loggedOut;
      return failed;
    }
    if (isJson) {
      try {
        if (Array.isArray(JSON.parse(body))) return { success: true, statusCode: reply.status, challengeState: challenge, data: body };
      } catch (_) {}
    }
    return unexpectedResponse<string>(reply.status, challenge, '实时连接未返回可读消息。');
  }
}
