import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { BinaryMediaClient, BinaryMediaKind, BinaryMediaResponse, BinaryMediaSink } from './BinaryMediaClient';
import { NativeBinaryTransport } from './NativeBinaryTransport';
import { NativeMediaAddress } from './NativeMediaAddress';
import { NativeClearanceContext } from './NativeClearanceContext';
import { NativeHttpReply, nativeHeaderValues, NativeTransportCode } from './NativeRcpTransport';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';
import { detectChallenge } from './ChallengeDetector';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { unexpectedResponse } from './NetworkResults';

const MEDIA_CHAIN_MS: number = 120000;
const MEDIA_REDIRECTS: number = 3;
const MEDIA_PENDING: number = 3;

// 只接收客户端内部生成的鉴权头。每一跳重新验证资源能力，跨域头由 binary transport 二次剥离。
// 不解析网页、不启动 Web、不自动验证或重试。调用者必须在 success 前将 sink 视为未提交内容。
export class NativeMediaRcpPort implements BinaryMediaClient {
  private readonly dns: () => PublicDnsPolicy;
  private readonly owner: () => boolean;
  private readonly headers: () => Record<string, string> | undefined;
  private readonly revision: () => number;
  private readonly onForumReply: (reply: NativeHttpReply, loggedOut: boolean) => void;
  private readonly onChallenge?: (status: number, state: ChallengeState) => void;
  private readonly active = new Set<() => void>();
  private readonly transport: NativeBinaryTransport;
  private generation: number = 0;
  private pending: number = 0;
  private closed: boolean = false;

  constructor(dns: () => PublicDnsPolicy, owner: () => boolean, headers: () => Record<string, string> | undefined,
    revision: () => number, onForumReply: (reply: NativeHttpReply, loggedOut: boolean) => void,
    onChallenge?: (status: number, state: ChallengeState) => void) {
    this.dns = dns;
    this.owner = owner;
    this.headers = headers;
    this.revision = revision;
    this.onForumReply = onForumReply;
    this.onChallenge = onChallenge;
    this.transport = new NativeBinaryTransport(dns, owner);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPending();
    this.transport.dispose();
  }

  cancelPending(): void {
    this.generation++;
    this.credentialsChanged();
  }

  // 有效同账号 Cookie 轮换只取消旧读取；正在同步采纳自身响应头的读取暂不在 active 中。
  // 真正的会话/配置撤销还会锁存 generation，不能借轮换恢复旧权限。
  credentialsChanged(): void {
    for (const cancel of this.active) cancel();
  }

  async readMedia(url: string, kind: BinaryMediaKind, sink: BinaryMediaSink): Promise<NetworkResult<BinaryMediaResponse>> {
    let target = NativeMediaAddress.parse(url, kind);
    if (!target || (kind !== 'image' && kind !== 'file')) return this.failure(NativeTransportCode.BAD_TARGET);
    if (this.closed || !this.owner() || !this.headers()) return this.failure(NativeTransportCode.CANCELLED);
    const dnsKey = publicDnsKey(this.dns());
    if (dnsKey === undefined) return this.failure(NativeTransportCode.BAD_DNS);
    if (this.pending >= MEDIA_PENDING) return this.failure(NativeTransportCode.BUSY);
    this.pending++;
    const generation = this.generation;
    const clearanceGeneration = NativeClearanceContext.generation();
    let revision = this.revision();
    let complete = false;
    let timedOut = false;
    let cancelled = false;
    let cancelRequest: (() => void) | undefined;
    const current = (): boolean => !complete && !cancelled && !this.closed && this.generation === generation && this.owner() &&
      NativeClearanceContext.generation() === clearanceGeneration && this.revision() === revision && publicDnsKey(this.dns()) === dnsKey;
    const cancel = (): void => { cancelled = true; cancelRequest?.(); };
    this.active.add(cancel);
    const timeout: number = setTimeout((): void => { timedOut = true; cancel(); }, MEDIA_CHAIN_MS);
    const visited = new Set<string>();
    try {
      for (let hop = 0; hop <= MEDIA_REDIRECTS; hop++) {
        if (!current()) return this.failure(NativeTransportCode.CANCELLED);
        const supplied = this.headers();
        if (!supplied) return this.failure(NativeTransportCode.CANCELLED);
        const headers = NativeClearanceContext.apply('https://' + target.host, supplied);
        if (visited.has(target.url)) return this.invalidReply(0, '媒体地址发生循环跳转。');
        visited.add(target.url);
        sink.reset();
        const reply = await this.transport.get(target, kind, headers, (data: ArrayBuffer): void => {
          if (!current()) throw new Error('媒体读取已失效');
          sink.write(data);
        }, current, (stop: () => void): (() => void) => {
          cancelRequest = stop;
          if (!current()) stop();
          return (): void => { if (cancelRequest === stop) cancelRequest = undefined; };
        });
        if (!current()) return this.failure(NativeTransportCode.CANCELLED);
        const envelope: NativeHttpReply = { status: reply.status, headers: reply.headers, body: reply.prefix };
        const mime = (nativeHeaderValues(envelope, 'content-type')[0] ?? '').split(';')[0].trim().toLowerCase();
        const prefix = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(reply.prefix));
        // 只在已限长的前缀内跳过完整前导注释，不扫描普通附件正文中的关键字。
        let htmlPrefix = prefix.trimStart();
        while (htmlPrefix.startsWith('<!--')) {
          const commentEnd = htmlPrefix.indexOf('-->', 4);
          if (commentEnd < 0) break;
          htmlPrefix = htmlPrefix.substring(commentEnd + 3).trimStart();
        }
        const html = mime === 'text/html' || mime === 'application/xhtml+xml' ||
          /^<(?:!doctype\s+html|html|head|body)(?:\s|>)/i.test(htmlPrefix);
        const challenge = detectChallenge(reply.status, mime, html ? prefix : '',
          nativeHeaderValues(envelope, 'cf-mitigated').join(','));
        if (challenge !== ChallengeState.NONE) {
          if (target.forum) {
            try { this.onChallenge?.(reply.status, challenge); } catch (_) {}
          }
          return { success: false, statusCode: reply.status, challengeState: challenge,
            error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, requiresChallenge: true,
              message: '媒体需要用户完成可见站点验证后重试。' } };
        }
        const loggedOut = target.forum && nativeHeaderValues(envelope, 'discourse-logged-out')
          .some((value: string): boolean => value.trim() === '1');
        if (target.forum) {
          // 自身安全 Cookie 轮换不取消这个已收完的响应，但其他旧读取立即取消。
          this.active.delete(cancel);
          try { this.onForumReply(envelope, loggedOut); } finally { this.active.add(cancel); }
          revision = this.revision();
        }
        if (loggedOut || (target.forum && reply.status === 401)) {
          const rejected = this.invalidReply(reply.status, '媒体会话已失效，请重新登录。', NetworkFailureKind.SESSION_EXPIRED);
          rejected.loggedOutByServer = loggedOut;
          rejected.notLoggedIn = true;
          return rejected;
        }
        if (!current()) return this.failure(NativeTransportCode.CANCELLED);
        if (reply.status >= 300 && reply.status < 400) {
          const locations = nativeHeaderValues(envelope, 'location');
          if (hop === MEDIA_REDIRECTS || locations.length !== 1) return this.invalidReply(reply.status, '媒体跳转无效或次数过多。');
          const location = locations[0];
          const next = NativeMediaAddress.parse(location.startsWith('/') && !location.startsWith('//') ?
            'https://' + target.host + location : location, kind);
          if (!next || visited.has(next.url)) return this.invalidReply(reply.status, '媒体跳转不在允许的资源范围内。');
          target = next;
          continue;
        }
        if (reply.status !== 200 || reply.bytes === 0 || html) return this.invalidReply(reply.status, '站点未返回完整媒体文件。');
        return { success: true, statusCode: reply.status, challengeState: ChallengeState.NONE,
          data: { contentType: mime, bytes: reply.bytes } };
      }
      return this.invalidReply(0, '媒体跳转次数过多。');
    } catch (error) {
      if (timedOut) return this.failure(1007900028);
      if (!current()) return this.failure(NativeTransportCode.CANCELLED);
      return this.failure((error as BusinessError)?.code ?? 0);
    } finally {
      complete = true;
      clearTimeout(timeout);
      this.pending--;
      this.active.delete(cancel);
    }
  }

  private invalidReply(status: number, message: string, kind?: NetworkFailureKind): NetworkResult<BinaryMediaResponse> {
    return unexpectedResponse<BinaryMediaResponse>(status, ChallengeState.NONE, message, message, kind);
  }

  private failure(code: number): NetworkResult<BinaryMediaResponse> {
    if (code === NativeTransportCode.CANCELLED) return this.invalidReply(0, '媒体所属会话或网络配置已变化。', NetworkFailureKind.LOCAL_ABORT);
    if (code === NativeTransportCode.BUSY) return this.invalidReply(0, '正在加载其他媒体，请稍后重试。', NetworkFailureKind.LOCAL_ABORT);
    if (code === NativeTransportCode.BAD_TARGET) return this.invalidReply(0, '媒体地址不在允许的资源范围内。', NetworkFailureKind.LOCAL_ABORT);
    if (code === NativeTransportCode.TOO_LARGE) return this.invalidReply(0, '媒体文件超过大小限制。', NetworkFailureKind.LOCAL_ABORT);
    return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
      error: { code: NetworkErrorCode.NETWORK_FAILURE, requiresChallenge: false, message: '原生媒体读取失败。',
        failureKind: code === 1007900028 || code === 2300028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
        userReason: code === NativeTransportCode.BAD_DNS ? '媒体域名解析失败，请检查 DoH 设置后重试。' : undefined,
        suggestNetworkSettings: code === NativeTransportCode.BAD_DNS } };
  }
}
