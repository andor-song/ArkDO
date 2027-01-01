import { util } from '@kit.ArkTS';
import { NativeClearanceContext } from './NativeClearanceContext';
import { BusinessError } from '@kit.BasicServicesKit';
import { rcp } from '@kit.RemoteCommunicationKit';
import { ChallengeState, JsonRequestOptions, NetworkErrorCode, NetworkFailureKind,
  NetworkResult } from './NetworkTypes';
import { detectChallenge } from './ChallengeDetector';
import { discourseErrorMessage } from './DiscourseErrors';
import { unexpectedResponse } from './NetworkResults';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';
import { NativeAccountAuthority, NativeForumAccountClient } from './MediaTransferClient';
import { BinaryMediaClient, BinaryMediaKind, BinaryMediaResponse, BinaryMediaSink } from './BinaryMediaClient';
import { NativeMediaRcpPort } from './NativeMediaRcpPort';
import { NativeMessageBusPort } from '../message/NativeMessageBus';
import { NativeMessageBusRcpPort } from './NativeMessageBusRcpPort';
import { nativeHeaderValues, nativeRelativePath, NativeHttpMethod, NativeHttpReply, NativeInvalidationSubscription, NativeRcpTransport,
  NativeTransportCode } from './NativeRcpTransport';

const FORUM_ORIGIN = 'https://linux.do';
const FORM_CONTENT = 'application/x-www-form-urlencoded';
const JSON_CONTENT = 'application/json';
const UPLOAD_BYTES: number = 32 * 1024 * 1024;
const INPUT_BYTES: number = 5 * 1024 * 1024;

// 不为超大文本分配完整编码缓冲；未配对 surrogate 按 UTF-8 replacement character 的 3 字节计。
function inputWithinByteLimit(value: string): boolean {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > INPUT_BYTES) return false;
  }
  return true;
}

export type NativeForumAuthMode = 'cookie' | 'user-api-key';

export interface NativeForumCredential {
  mode: NativeForumAuthMode;
  authToken?: string;
  sessionCookie?: string;
  key?: string;
  clientId?: string;
}

// 只报告本次传输权限的存活性，不携带凭据或客户端，也不独立证明账号身份。
// 保留既有导出名，媒体消费者通过能力契约复用同一份通知，不反向依赖具体客户端。
export interface NativeForumAuthority extends NativeAccountAuthority {
}

export interface NativeAuthorityLoss {
  statusCode: number;
  loggedOutByServer: boolean;
}

interface ForumErrorShape {
  error_type?: string;
}

interface CsrfShape {
  csrf?: string;
}

function validHeaderToken(value: string | undefined): boolean {
  return typeof value === 'string' && /^[!-~]{1,4096}$/.test(value);
}

function validForumCookie(value: string | undefined): boolean {
  return validHeaderToken(value) && !/[",;\\]/.test(value ?? '');
}

export function nativeForumCredentialValid(auth: NativeForumCredential): boolean {
  if (!auth) return false;
  if (auth.mode === 'user-api-key') return validHeaderToken(auth.key) && validHeaderToken(auth.clientId);
  return auth.mode === 'cookie' && validForumCookie(auth.authToken) &&
    (auth.sessionCookie === undefined || validForumCookie(auth.sessionCookie));
}

function localFailure(reason: string): NetworkResult<string> {
  return unexpectedResponse<string>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
}

function nativeRequestFailure(code: number): NetworkResult<string> {
  if (code === NativeTransportCode.CANCELLED) return localFailure('请求所属会话或网络配置已变化，请重试。');
  if (code === NativeTransportCode.BUSY) return localFailure('正在加载其他内容，请稍后重试。');
  if (code === NativeTransportCode.TOO_LARGE) return localFailure('响应内容过大，已停止加载。');
  if (code === NativeTransportCode.BAD_TARGET) return localFailure('请求地址无效。');
  const timeout = code === 1007900028 || code === 2300028;
  const dohFailure = code === NativeTransportCode.BAD_DNS;
  return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
    error: { code: NetworkErrorCode.NETWORK_FAILURE, requiresChallenge: false, suggestNetworkSettings: dohFailure,
      message: '原生 HTTPS 请求失败。', failureKind: timeout ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
      userReason: dohFailure ? 'DoH 配置不可用或未能解析论坛，请检查网络设置。' : undefined } };
}

// 论坛账号传输。凭据只能来自用户已完成的登录或已授权的 User API Key，不能随请求传入任意鉴权头。
// 明确收到挑战时只返回信号，不伪造浏览器、不自动重发请求。会话交接由调用方统一裁决。
export class NativeRcpClient implements NativeForumAccountClient {
  private readonly transport: NativeRcpTransport;
  private readonly dns: () => PublicDnsPolicy;
  private readonly owner: () => boolean;
  private readonly onChallenge?: (status: number, state: ChallengeState) => void;
  private readonly onCookieChange?: (value: NativeForumCredential) => void;
  private credential: NativeForumCredential;
  private cookieRevision: number = 0;
  private generation: number = 0;
  private authorityRevoked: boolean = false;
  private loss?: NativeAuthorityLoss;

  authorityLoss(): NativeAuthorityLoss | undefined {
    return this.loss;
  }
  private readonly authorityListeners = new Set<() => void>();
  private unsubscribeInvalidation?: () => void;
  private readonly busPorts = new Set<NativeMessageBusPort>();
  private media?: NativeMediaRcpPort;
  private closed: boolean = false;

  constructor(credential: NativeForumCredential, dns: () => PublicDnsPolicy, owner: () => boolean,
    onChallenge?: (status: number, state: ChallengeState) => void, onCookieChange?: (value: NativeForumCredential) => void,
    subscribeInvalidation?: NativeInvalidationSubscription) {
    this.credential = { mode: credential.mode, authToken: credential.authToken, sessionCookie: credential.sessionCookie,
      key: credential.key, clientId: credential.clientId };
    this.dns = dns;
    this.owner = owner;
    this.onChallenge = onChallenge;
    this.onCookieChange = onCookieChange;
    this.transport = new NativeRcpTransport(FORUM_ORIGIN, dns, owner);
    this.unsubscribeInvalidation = subscribeInvalidation?.((): void => {
      if (this.closed) return;
      this.generation++;
      this.revokeAuthority();
      this.transport.cancelPending();
      this.media?.cancelPending();
      for (const port of this.busPorts) port.cancel();
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = undefined;
    this.credential = { mode: this.credential.mode };
    this.revokeAuthority();
    this.transport.dispose();
    this.media?.dispose();
    for (const port of this.busPorts) port.dispose();
    this.busPorts.clear();
  }

  // 媒体 grant 撤销不能让旧慢读占满新账号/新窗口的原生传输槽位。
  cancelMediaReads(): void {
    this.media?.cancelPending();
  }

  captureAuthority(): NativeForumAuthority {
    const owns = (): boolean => !this.closed && !this.authorityRevoked && this.owner() &&
      nativeForumCredentialValid(this.credential);
    return { owns: owns, subscribeRevoked: (listener: () => void): (() => void) => {
      if (!owns()) {
        try { listener(); } catch (_) {}
        return (): void => {};
      }
      this.authorityListeners.add(listener);
      return (): void => { this.authorityListeners.delete(listener); };
    } };
  }

  private revokeAuthority(): void {
    // 本客户端失效后不能再授予账号权限；新验证必须使用新会话/客户端。
    // 不改变 vault 清理所依赖的会话 current()。
    this.authorityRevoked = true;
    const listeners = Array.from(this.authorityListeners);
    this.authorityListeners.clear();
    for (const listener of listeners) {
      try { listener(); } catch (_) { /* 单个订阅者不能阻断其他域取消在途请求。 */ }
    }
  }

  createMessageBusPort(expectedUserId: number): NativeMessageBusPort {
    const generation = this.generation;
    const dnsKey = publicDnsKey(this.dns());
    const owns = (): boolean => !this.closed && this.generation === generation && this.owner() &&
      publicDnsKey(this.dns()) === dnsKey && nativeForumCredentialValid(this.credential);
    const port = new NativeMessageBusRcpPort(expectedUserId, this.dns, owns,
      (transport: NativeRcpTransport, path: string, body: string | undefined, html: boolean,
        current: () => boolean): Promise<NetworkResult<string>> => this.readMessageBus(transport, path, body, html,
          (): boolean => owns() && current()),
      (): void => { this.busPorts.delete(port); });
    if (this.closed) port.dispose();
    else this.busPorts.add(port);
    return port;
  }

  getJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'GET', undefined, '', options);
  }

  postForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'POST', body, FORM_CONTENT, options);
  }

  postJson(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'POST', body, JSON_CONTENT, options);
  }

  putJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'PUT', undefined, '', options);
  }

  putForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'PUT', body, FORM_CONTENT, options);
  }

  deleteForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.request(path, 'DELETE', body, FORM_CONTENT, options);
  }

  readMedia(url: string, kind: BinaryMediaKind, sink: BinaryMediaSink): Promise<NetworkResult<BinaryMediaResponse>> {
    if (!this.media) {
      this.media = new NativeMediaRcpPort(this.dns, (): boolean => !this.closed && !this.authorityRevoked && this.owner() &&
        nativeForumCredentialValid(this.credential), (): Record<string, string> | undefined => this.headers(),
        (): number => this.cookieRevision, (reply: NativeHttpReply, loggedOut: boolean): void => {
          if (this.credential.mode === 'cookie') this.acceptCookies(reply, loggedOut);
        }, this.onChallenge);
    }
    return this.media.readMedia(url, kind, sink);
  }

  async uploadImage(base64: string, fileName: string, mimeType: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    // 在解码/申请大块内存前限制大小；文件名与 MIME 会进入 multipart 头，拒绝路径和头部注入。
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    const byteLength = base64.length / 4 * 3 - padding;
    if (!base64 || base64.length > Math.ceil(UPLOAD_BYTES / 3) * 4 || base64.length % 4 !== 0 ||
      byteLength <= 0 || byteLength > UPLOAD_BYTES || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
      return localFailure('上传文件无效或超过 32 MiB。');
    }
    if (!fileName.trim() || fileName.length > 255 || fileName === '.' || fileName === '..' ||
      /[\\/"\u0000-\u001f\u007f]/.test(fileName) || mimeType.length > 128 ||
      !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mimeType)) {
      return localFailure('上传文件名或类型无效。');
    }
    let bytes: Uint8Array;
    try {
      bytes = new util.Base64Helper().decodeSync(base64, util.Type.BASIC);
    } catch (_) {
      return localFailure('上传文件编码无效。');
    }
    if (bytes.byteLength !== byteLength) return localFailure('上传文件编码无效。');
    const form = new rcp.MultipartForm({
      upload_type: 'composer', relativePath: 'null', name: fileName, type: mimeType,
      file: { contentType: mimeType, remoteFileName: fileName,
        contentOrPath: { content: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer } }
    });
    // 不指定 Content-Type，由 RCP 为 multipart 生成 boundary。沿用普通写请求的 CSRF、归属与禁止重放规则。
    return this.request('/uploads.json', 'POST', form, '', options);
  }

  private headers(): Record<string, string> | undefined {
    const headers: Record<string, string> = { 'Accept': JSON_CONTENT, 'X-Requested-With': 'XMLHttpRequest',
      'Cache-Control': 'no-store' };
    const auth = this.credential;
    if (!nativeForumCredentialValid(auth)) return undefined;
    if (auth.mode === 'user-api-key' && auth.key && auth.clientId) {
      headers['User-Api-Key'] = auth.key;
      headers['User-Api-Client-Id'] = auth.clientId;
      return NativeClearanceContext.apply(FORUM_ORIGIN, headers);
    }
    if (auth.mode !== 'cookie') return undefined;
    headers['Cookie'] = `_t=${auth.authToken}` + (auth.sessionCookie ? `; _forum_session=${auth.sessionCookie}` : '');
    return NativeClearanceContext.apply(FORUM_ORIGIN, headers);
  }

  private async request(path: string, method: NativeHttpMethod, body: rcp.RequestContent | undefined, mime: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const dnsKey = publicDnsKey(this.dns());
    const generation = this.generation;
    const clearanceGeneration = NativeClearanceContext.generation();
    // 网络失效允许新的显式请求；拒签清空的凭据必须同时封住已在途响应。
    const current = (): boolean => !this.closed && this.generation === generation && this.owner() &&
      nativeForumCredentialValid(this.credential) && publicDnsKey(this.dns()) === dnsKey &&
      NativeClearanceContext.generation() === clearanceGeneration;
    if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
    if (!nativeRelativePath(path)) return nativeRequestFailure(NativeTransportCode.BAD_TARGET);
    const referer = options?.referrer;
    if (referer !== undefined && (!referer.startsWith(FORUM_ORIGIN + '/') ||
      !nativeRelativePath(referer.substring(FORUM_ORIGIN.length)))) return nativeRequestFailure(NativeTransportCode.BAD_TARGET);
    let headers = this.headers();
    if (!headers) return localFailure('当前没有可用的论坛登录凭据。');
    if (typeof body === 'string' && !inputWithinByteLimit(body)) return localFailure('提交内容过大。');
    try {
      if (method !== 'GET' && this.credential.mode === 'cookie') {
        const revision = this.cookieRevision;
        const preflight = await this.transport.fetch('/session/csrf.json', 'GET', headers, undefined, current,
          options?.canDispatch);
        if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
        if (this.cookieRevision !== revision) return localFailure('写入凭证所属会话已变化，请重试。');
        const result = this.convert(preflight, options, revision);
        if (result.error?.requiresChallenge) return result;
        const token = this.csrfToken(result);
        if (!token) {
          const kind = result.loggedOutByServer || result.notLoggedIn || result.statusCode === 401 ?
            NetworkFailureKind.SESSION_EXPIRED : NetworkFailureKind.CSRF_UNAVAILABLE;
          const failed = unexpectedResponse<string>(result.statusCode, ChallengeState.NONE, '未能取得论坛写入凭证。',
            undefined, kind);
          failed.notLoggedIn = result.notLoggedIn;
          failed.loggedOutByServer = result.loggedOutByServer;
          return failed;
        }
        headers = this.headers();
        if (!headers) return localFailure('当前没有可用的论坛登录凭据。');
        headers['X-CSRF-Token'] = token;
      }
      if (method !== 'GET') headers['Origin'] = FORUM_ORIGIN;
      if (referer) headers['Referer'] = referer;
      if (mime) headers['Content-Type'] = mime;
      if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
      const revision = this.cookieRevision;
      const reply = await this.transport.fetch(path, method, headers, body, current,
        (): boolean => revision === this.cookieRevision && (!options?.canDispatch || options.canDispatch()));
      if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
      return this.convert(reply, options, revision);
    } catch (error) {
      if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
      return nativeRequestFailure((error as BusinessError)?.code ?? 0);
    }
  }

  private csrfToken(result: NetworkResult<string>): string | undefined {
    if (!result.success || !result.data) return undefined;
    try {
      const token = (JSON.parse(result.data) as CsrfShape)?.csrf;
      if (validHeaderToken(token)) return token;
    } catch (_) {}
    return undefined;
  }

  // MessageBus POST 仅订阅读取，不是论坛写请求。此窄入口不运行 CSRF 预检，也不能供业务写操作调用。
  private async readMessageBus(transport: NativeRcpTransport, path: string, body: string | undefined, html: boolean,
    current: () => boolean): Promise<NetworkResult<string>> {
    const clearanceGeneration = NativeClearanceContext.generation();
    const callerCurrent = current;
    current = (): boolean => callerCurrent() && NativeClearanceContext.generation() === clearanceGeneration;
    if (!current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
    if (html && (path !== '/' || body !== undefined)) return nativeRequestFailure(NativeTransportCode.BAD_TARGET);
    const headers = this.headers();
    if (!headers) return localFailure('当前没有可用的论坛登录凭据。');
    if (html) headers['Accept'] = 'text/html';
    else {
      headers['Content-Type'] = FORM_CONTENT;
      headers['Dont-Chunk'] = 'true';
      headers['X-SILENCE-LOGGER'] = 'true';
    }
    const revision = this.cookieRevision;
    try {
      const reply = await transport.fetch(path, html ? 'GET' : 'POST', headers, body, current,
        (): boolean => revision === this.cookieRevision,
        (head: NativeHttpReply): boolean => nativeHeaderValues(head, 'discourse-logged-out')
          .some((value: string): boolean => value.trim() === '1'));
      // Check before conversion: this reply may rotate its own cookies, but an older read cannot grant readiness/data.
      if (!current() || revision !== this.cookieRevision) return nativeRequestFailure(NativeTransportCode.CANCELLED);
      const result = this.convert(reply, { notifyChallenge: false }, revision, html);
      // Cookie removal can revoke this very read; keep rejection signals, but never return revoked success data.
      if (result.success && !current()) return nativeRequestFailure(NativeTransportCode.CANCELLED);
      return NativeMessageBusRcpPort.withRetryAfter(reply, result);
    } catch (error) {
      return nativeRequestFailure(current() && revision === this.cookieRevision ?
        (error as BusinessError)?.code ?? 0 : NativeTransportCode.CANCELLED);
    }
  }

  private convert(reply: NativeHttpReply, options: JsonRequestOptions | undefined, revision: number,
    allowHtml: boolean = false): NetworkResult<string> {
    const status = reply.status;
    const body = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(reply.body));
    const mime = (nativeHeaderValues(reply, 'content-type')[0] ?? '').toLowerCase().split(';')[0].trim();
    const challenge = detectChallenge(status, mime, body, nativeHeaderValues(reply, 'cf-mitigated').join(','));
    if (challenge !== ChallengeState.NONE) {
      if (options?.notifyChallenge !== false) {
        try { this.onChallenge?.(status, challenge); } catch (_) {}
      }
      return { success: false, statusCode: status, challengeState: challenge,
        error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, message: '需要完成可见 Cloudflare 验证后重试。',
          requiresChallenge: true } };
    }
    const loggedOut = nativeHeaderValues(reply, 'discourse-logged-out').some((value: string): boolean => value.trim() === '1');
    const redirect = status >= 300 && status < 400;
    // Redirects cannot grant data/cookies, but an explicit rejection must still suspend authority.
    if (redirect && !loggedOut) return unexpectedResponse<string>(status, challenge, '站点要求跳转，未自动跟随。');
    if (this.credential.mode === 'cookie' && this.cookieRevision === revision) this.acceptCookies(reply, loggedOut);
    let notLoggedIn = false;
    const isJson = mime === JSON_CONTENT || mime.endsWith('+json');
    if (isJson && (status === 401 || status === 403)) {
      try { notLoggedIn = (JSON.parse(body) as ForumErrorShape)?.error_type === 'not_logged_in'; } catch (_) {}
    }
    if (loggedOut || status < 200 || status >= 300) {
      const result = unexpectedResponse<string>(status, challenge, `站点返回 HTTP ${status}。`, undefined,
        loggedOut || notLoggedIn || status === 401 ? NetworkFailureKind.SESSION_EXPIRED : undefined);
      result.data = isJson && !redirect ? body : undefined;
      const reason = isJson ? discourseErrorMessage(result) : '';
      if (result.error && reason) result.error.userReason = reason;
      result.notLoggedIn = notLoggedIn;
      result.loggedOutByServer = loggedOut;
      return result;
    }
    if (status === 204 || status === 205) return { success: true, statusCode: status, challengeState: challenge, data: '' };
    if (allowHtml && mime === 'text/html') return { success: true, statusCode: status, challengeState: challenge, data: body };
    if (isJson) {
      try {
        const value = JSON.parse(body) as Object;
        if (value !== null && typeof value === 'object') {
          return { success: true, statusCode: status, challengeState: challenge, data: body };
        }
      } catch (_) {}
    }
    return unexpectedResponse<string>(status, challenge, '站点未返回可读的 JSON。');
  }

  private acceptCookies(reply: NativeHttpReply, loggedOut: boolean): void {
    const old = this.credential;
    const next: NativeForumCredential = { mode: 'cookie', authToken: old.authToken, sessionCookie: old.sessionCookie };
    if (loggedOut) {
      next.authToken = undefined;
      next.sessionCookie = undefined;
    } else {
      for (const line of nativeHeaderValues(reply, 'set-cookie')) this.applyCookie(line, next);
    }
    if (next.authToken !== old.authToken || next.sessionCookie !== old.sessionCookie) {
      this.cookieRevision++;
      this.credential = next;
      this.media?.credentialsChanged();
      // Losing forum authority terminally revokes every bus capability before notifying external owners.
      // A valid same-account cookie rotation deliberately keeps the ready grants alive.
      if (!nativeForumCredentialValid(next)) {
        // Disposal also revokes, but only response-driven loss carries server evidence.
        this.loss = { statusCode: reply.status, loggedOutByServer: loggedOut };
        this.revokeAuthority();
        // 凭据已被撤销，当前客户端不能再复用连接。仅同账号有效轮换保留连接池。
        this.transport.dispose();
        this.media?.dispose();
        for (const port of this.busPorts) port.cancel();
      }
      // 仅 401 认证失效或 404 + 拒签头足以清仓。200 矛盾信号、403 按 IP 限流与 5xx
      // 都不能证明凭据永久失效（见 SessionVerdict），即使附带删 Cookie 也保留安全存储。
      // 仍清空本客户端并撤销 grant/media/bus；保留备份不代表允许此客户端自动恢复或重试。
      if (!loggedOut || reply.status === 401 || reply.status === 404) {
        try { this.onCookieChange?.({ mode: next.mode, authToken: next.authToken, sessionCookie: next.sessionCookie }); } catch (_) {}
      }
    }
  }

  private applyCookie(line: string, credential: NativeForumCredential): void {
    // 只接受论坛根路径的两个已知凭据。不采信第三方、临时子路径或 Cloudflare 凭据。
    if (/[\u0000-\u001f\u007f]/.test(line)) return;
    const parts = line.split(';');
    const pair = parts[0].trim();
    const split = pair.indexOf('=');
    if (split <= 0) return;
    const name = pair.substring(0, split);
    if (name !== '_t' && name !== '_forum_session') return;
    let root = false;
    let expired = false;
    let maxAge: number | undefined;
    for (let i = 1; i < parts.length; i++) {
      const item = parts[i].trim();
      const equal = item.indexOf('=');
      if (equal < 0) continue;
      const attribute = item.substring(0, equal).trim().toLowerCase();
      const value = item.substring(equal + 1).trim();
      if (attribute === 'domain' && value.replace(/^\./, '').toLowerCase() !== 'linux.do') return;
      if (attribute === 'path') {
        if (value !== '/') return;
        root = true;
      }
      if (attribute === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
      if (attribute === 'expires') expired = Date.parse(value) <= Date.now();
    }
    if (!root) return;
    const value = pair.substring(split + 1);
    const removed = !value || (maxAge !== undefined ? maxAge <= 0 : expired);
    if (!removed && !validForumCookie(value)) return;
    if (name === '_t') credential.authToken = removed ? undefined : value;
    else credential.sessionCookie = removed ? undefined : value;
  }
}
