import { Log } from '../logging/Log';
import webview from '@ohos.web.webview';
import { fileIo as fs } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { CurrentSite } from '../site/CurrentSite';
import { SessionEventBus } from '../session/SessionEventBus';
import { ChallengeEventBus } from '../challenge/ChallengeEventBus';
import { DownloadEventBus } from '../content/DownloadEventBus';
import { detectChallenge } from './ChallengeDetector';
import { ChallengeState, HttpHeaderEntry, JsonNetworkClient, JsonRequestOptions, NetworkErrorCode,
  NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { discourseErrorMessage } from './DiscourseErrors';
import { buildMessageBusScript, buildMessageBusStopScript } from './webscript/MessageBusScriptTemplate';
import { createCreditHistoryScript, createCreditSessionScript, createFetchScript, createFormScript, createHeaderedFetchScript, createImageFetchScript, createPostJsonScript,
  createPutScript, createRedEnvelopeScript, createUploadScript, REQUEST_ID_TOKEN } from './ArkWebFetchScriptFactory';
import { RedEnvelopeLink } from '../credit/RedEnvelopeLink';
import { RedEnvelopeNetworkClient } from '../credit/RedEnvelopeService';
import { CreditHistoryTab, isCreditHistoryRequest } from '../../models/CreditHistory';
import { CreditAccountClient } from '../credit/LdcCreditService';
import { PresenceClient } from '../presence/TopicPresenceService';
import { CreditHistoryClient } from '../credit/CreditHistoryService';
import { unexpectedResponse } from './NetworkResults';
import { NativeForumClient } from './NativeForumClient';
import { PublicImageLoader } from '../topic/PublicImageLoader';
import { extractMessageBusClientId, MessageBusEventBus, parseMessageBusEvent } from '../message/MessageBusEventBus';
import { classifyCsrfFailure } from './CsrfFailurePolicy';
import { ComposerClient, ImageFetchResult, MediaTransferClient } from './MediaTransferClient';
import { RealtimeStreamClient, RealtimeForumClient } from './RealtimeStreamClient';

const MEDIA_DOWNLOAD_TIMEOUT_MS: number = 120000;
// 只约束 startDownload 到 onBeforeDownload 的握手时间，不限制已开始的附件传输。
// 某些连接失败不会来回调，到期后才允许重试相同的原始 URL。
const DOWNLOAD_INTENT_TTL_MS: number = 15000;
// 单个请求最多为「宿主重载」让路几轮。每轮各自带 HOST_RELOAD_READY_TIMEOUT_MS 超时,
// 所以这也是等待时长的硬上限,防止连环重载把请求无限期压住。
const HOST_READY_MAX_ROUNDS: number = 3;

function logNetwork(message: string): void {
  Log.i(`[ArkDO][Network] ${message}`);
}

// 注入脚本只报「CSRF 没读到」这一事实,是否算会话过期由这里判定:
// 只有服务端明确说没登录(discourse-logged-out / 401 / 非 CF 的 403)才升为 SESSION_EXPIRED,
// 其余(挑战页 HTML、执行器卡死、429/5xx)保持 CSRF_UNAVAILABLE → 按网络档提示重试。
function classifyScriptFailure(envelope: WebFetchEnvelope): NetworkFailureKind {
  if (envelope.failureKind === NetworkFailureKind.LOCAL_ABORT) {
    return NetworkFailureKind.LOCAL_ABORT;
  }
  if (envelope.failureKind === NetworkFailureKind.SESSION_EXPIRED) {
    return NetworkFailureKind.SESSION_EXPIRED;
  }
  if (envelope.failureKind === NetworkFailureKind.CSRF_UNAVAILABLE) {
    return classifyCsrfFailure(
      (envelope.csrfLoggedOut ? envelope.csrfLoggedOut : '').length > 0,
      envelope.csrfLastStatus ? envelope.csrfLastStatus : 0,
      (envelope.csrfCfMitigated ? envelope.csrfCfMitigated : '').length > 0
    );
  }
  return NetworkFailureKind.TRANSPORT;
}

export interface ArkWebJsonExecutor {
  run(script: string): Promise<string>;
}

interface ArkWebResultReceiver {
  onJsonResult(requestId: string, payload: string): void;
  onBusEvent(payload: string): void;
}

interface WebFetchEnvelope {
  statusCode?: number;
  contentType?: string;
  cfMitigated?: string;
  body?: string;
  errorMessage?: string;
  // 注入脚本给的**结构化**失败分类('csrf_unavailable' / 'session_expired')。
  // 刻意不用 errorMessage 里的英文字符串判断 —— 那是给日志看的,不是契约。
  failureKind?: string;
  // POST 诊断:本次使用的 CSRF token 来源(session/cache/meta/none)与长度,用于定位 403 是否为 CSRF 不匹配。
  csrfSource?: string;
  csrfLength?: number;
  // CSRF 读取现场。脚本把「读了几次、最后一次看到什么」如实带回,分类在 ArkTS 侧做
  // (CsrfFailurePolicy.classifyCsrfFailure):只有服务端明确说没登录才算会话过期。
  csrfAttempts?: number;
  csrfLastStatus?: number;
  csrfLastError?: string;
  csrfCfMitigated?: string;
  csrfLoggedOut?: string;
  csrfUsedCache?: boolean;
  // 响应头 `Discourse-Logged-Out` 的值(上游在 BAD_TOKEN 时回 "1")。见 NetworkTypes 的说明:
  // 它把「404 到底是游客还是令牌失效」这件事说清楚了,是会话判定唯一可靠的服务端正面证据。
  loggedOut?: string;
}

class PendingJsonRequest {
  resolve: (value: string) => void;
  reject: (reason: ExecutorFailure) => void;
  timeoutId: number;

  constructor(resolve: (value: string) => void, reject: (reason: ExecutorFailure) => void, timeoutId: number) {
    this.resolve = resolve;
    this.reject = reject;
    this.timeoutId = timeoutId;
  }
}

// executor 失败时抛出的原因。**带分类**,因为「超时」「脚本没跑起来」「注入的 fetch 自己失败」
// 这三件事在用户语言里的引导不同,而旧写法把三者压成同一个字符串、再在 execute() 的 catch 里
// 统一换成「ArkWeb 请求失败。」——分类信息就此丢失,界面层想区分只能去猜 message,那是静默失效
// 的老路(见 UserFacingError 的说明)。字符串原文仍保留在 .message 里进日志。
class ExecutorFailure {
  message: string;
  kind: NetworkFailureKind;

  constructor(message: string, kind: NetworkFailureKind) {
    this.message = message;
    this.kind = kind;
  }
}

// 在 WebDownloadItem 提供 GUID 之前，用重定向前的原始地址匹配下载意图。
class DownloadIntent {
  isMedia: boolean;
  url: string;
  scope: string;
  waiter?: MediaDownloadWaiter;
  // 入队时刻。onBeforeDownload 迟迟不来的意图会被当作「这次下载压根没起来」丢弃,见 pruneStaleIntents。
  queuedAt: number;

  constructor(isMedia: boolean, url: string, scope: string, waiter?: MediaDownloadWaiter) {
    this.isMedia = isMedia;
    this.url = url;
    this.scope = scope;
    this.waiter = waiter;
    this.queuedAt = Date.now();
  }
}

// 一次媒体下载的等待者:委托完成/失败后按原始 URL 找到它并 resolve 本地路径 / reject。
class MediaDownloadWaiter {
  resolve: (path: string) => void;
  reject: (reason: Object) => void;
  timeoutId: number;

  constructor(resolve: (path: string) => void, reject: (reason: Object) => void, timeoutId: number) {
    this.resolve = resolve;
    this.reject = reject;
    this.timeoutId = timeoutId;
  }
}

export class ArkWebCallbackProxy {
  private receiver: ArkWebResultReceiver;

  constructor(receiver: ArkWebResultReceiver) {
    this.receiver = receiver;
  }

  onJsonResult(requestId: string, payload: string): void {
    this.receiver.onJsonResult(requestId, payload);
  }

  onBusEvent(payload: string): void {
    this.receiver.onBusEvent(payload);
  }
}

class WebviewJsonExecutor implements ArkWebJsonExecutor, ArkWebResultReceiver {
  private controller: webview.WebviewController;
  private callbackProxy: ArkWebCallbackProxy = new ArkWebCallbackProxy(this);
  private pendingRequests: Map<string, PendingJsonRequest> = new Map();
  // 连续超时计数与 host 文档代次:定位「执行器整段卡死」(known-issues 问题 3)时,
  // 关键是区分「偶发一次慢」与「文档 JS 上下文已死、之后每个请求都只会走满超时」。
  // 连续计数跨过阈值就说明后者;hostGeneration 用来核对卡死是否发生在某次 host 重载前后
  // (重载会换掉文档,旧上下文里的回调再也不会回来)。
  private consecutiveTimeouts: number = 0;
  private hostGenerationProvider: () => number;
  // 长轮询客户端 id(由注入脚本生成、经 config-ready 上报;值本身不敏感,不进日志全文)。
  private messageBusClientId: string = '';
  private messageBusSiteEpoch: number = -1;
  private messageBusSessionVersion: number = -1;
  private requestSequence: number = 0;

  constructor(controller: webview.WebviewController, hostGenerationProvider: () => number) {
    this.controller = controller;
    this.hostGenerationProvider = hostGenerationProvider;
  }

  getCallbackProxy(): ArkWebCallbackProxy {
    return this.callbackProxy;
  }

  run(script: string): Promise<string> {
    const requestId: string = `arkdo_${this.requestSequence}`;
    this.requestSequence++;
    logNetwork(`ArkWeb executor start requestId=${requestId}`);

    return new Promise<string>((resolve: (value: string) => void, reject: (reason: ExecutorFailure) => void) => {
      const timeoutId: number = setTimeout(() => {
        this.consecutiveTimeouts++;
        logNetwork(`ArkWeb executor timeout requestId=${requestId} consecutiveTimeouts=${this.consecutiveTimeouts}` +
          ` pending=${this.pendingRequests.size} hostGeneration=${this.hostGenerationProvider()}`);
        this.rejectRequest(requestId, new ExecutorFailure('ArkWeb 请求超时。', NetworkFailureKind.TIMEOUT));
      }, AppConstants.DEFAULT_TIMEOUT_MS);
      this.pendingRequests.set(requestId, new PendingJsonRequest(resolve, reject, timeoutId));

      try {
        this.controller.runJavaScript(script.replace(REQUEST_ID_TOKEN, requestId))
          .catch(() => {
            this.rejectRequest(requestId,
              new ExecutorFailure('ArkWeb 脚本执行失败。', NetworkFailureKind.SCRIPT_FAILURE));
          });
      } catch (error) {
        this.rejectRequest(requestId,
          new ExecutorFailure('ArkWeb 脚本执行失败。', NetworkFailureKind.SCRIPT_FAILURE));
      }
    });
  }

  onJsonResult(requestId: string, payload: string): void {
    const pendingRequest: PendingJsonRequest | undefined = this.pendingRequests.get(requestId);
    if (!pendingRequest) {
      logNetwork(`ArkWeb callback ignored requestId=${requestId}`);
      return;
    }

    logNetwork(`ArkWeb callback received requestId=${requestId} payloadLength=${payload.length}`);
    // 有回执 = 执行器还活着,连续超时链断开。
    this.consecutiveTimeouts = 0;
    clearTimeout(pendingRequest.timeoutId);
    this.pendingRequests.delete(requestId);
    pendingRequest.resolve(payload);
  }

  onBusEvent(payload: string): void {
    const event = parseMessageBusEvent(payload);
    if (!this.ownsMessageBus() || !event || event.siteEpoch !== this.messageBusSiteEpoch ||
      event.sessionVersion !== this.messageBusSessionVersion) return;
    // presence 上行必须使用当前轮询的同一个客户端 ID。
    if (event.stage === 'config-ready') {
      const clientId: string | undefined = extractMessageBusClientId(event);
      if (clientId !== undefined && clientId !== this.messageBusClientId) {
        this.messageBusClientId = clientId;
        logNetwork(`message bus clientId captured length=${clientId.length}`);
      }
    }
    MessageBusEventBus.publishPayload(payload);
  }

  startMessageBusScope(): void {
    if (this.ownsMessageBus()) return;
    this.messageBusClientId = '';
    this.messageBusSiteEpoch = CurrentSite.epoch;
    this.messageBusSessionVersion = SessionEventBus.getCurrentVersion();
  }

  clearMessageBusScope(): void {
    this.messageBusClientId = '';
    this.messageBusSiteEpoch = -1;
    this.messageBusSessionVersion = -1;
  }

  private ownsMessageBus(): boolean {
    return this.messageBusSiteEpoch === CurrentSite.epoch &&
      this.messageBusSessionVersion === SessionEventBus.getCurrentVersion();
  }

  // 长轮询客户端的 id(未就绪返回空串)。presence 上行用它。
  getMessageBusClientId(): string {
    return this.ownsMessageBus() ? this.messageBusClientId : '';
  }

  private rejectRequest(requestId: string, failure: ExecutorFailure): void {
    const pendingRequest: PendingJsonRequest | undefined = this.pendingRequests.get(requestId);
    if (!pendingRequest) {
      return;
    }

    logNetwork(`ArkWeb executor reject requestId=${requestId} kind=${failure.kind}`);
    // 超时由上面的回调自己计数;其余失败(脚本抛错)同样证明执行器有响应,链断开。
    if (failure.kind !== NetworkFailureKind.TIMEOUT) {
      this.consecutiveTimeouts = 0;
    }
    clearTimeout(pendingRequest.timeoutId);
    this.pendingRequests.delete(requestId);
    pendingRequest.reject(failure);
  }
}

export class ArkWebNetworkBridge implements JsonNetworkClient, RedEnvelopeNetworkClient, CreditHistoryClient,
  CreditAccountClient, PresenceClient, MediaTransferClient, ComposerClient, RealtimeStreamClient, RealtimeForumClient {
  private publicClient?: NativeForumClient;
  private mediaGeneration: number = 0;

  setPublicClient(client?: NativeForumClient): void {
    if (this.publicClient === client) return;
    this.publicClient?.dispose();
    this.publicClient = client;
    this.mediaGeneration++;
    if (client && this.webviewExecutor) this.stopMessageBus();
    this.syncDownloadScope();
  }

  mediaScope(): string {
    return `${CurrentSite.epoch}:${SessionEventBus.getCurrentVersion()}:${this.mediaGeneration}`;
  }

  publicImages(): PublicImageLoader | undefined {
    return this.publicClient?.images;
  }

  private executor?: ArkWebJsonExecutor;
  private webviewExecutor?: WebviewJsonExecutor;
  // host webview 是否正在被 loadUrl 重载。重载期间注入的 fetch 会落在正被销毁的文档上,
  // 因此排队等待,直到重载后的 onPageEnd 再执行。默认 false = 就绪,不影响正常请求。
  private reloading: boolean = false;
  private readyWaiters: Array<() => void> = [];
  // 已发出、但还没等到「自己那一次」onPageEnd 的 loadUrl 笔数。
  //
  // 光靠 reloading 这个布尔量不够:两次重载叠在一起时(典型链路 —— 过盾成功广播会话变更触发重载,
  // 抢在关门前发出的请求因文档被销毁而失败,又触发一次网络自愈重载),第一次的 onPageEnd 会把门闩
  // 打开、放行整个队列,而此时第二次 loadUrl 已经在途 —— 请求注进一个马上被销毁的文档,回调永远
  // 不来,只能干等到执行器 15s 超时。计数保证「最后一次重载真正落地」才放行。
  private outstandingLoads: number = 0;
  // host 文档代次:每发一次 loadUrl 自增。执行器超时日志带上它,用来核对「卡死是否发生在
  // 某次重载之后」——重载会换掉文档,旧上下文里未完成的回调再也不会回来。
  private hostGeneration: number = 0;
  private hostReloadHandler?: () => boolean;
  // host webview 控制器与其原生下载委托:附件下载走它,天然带会话 Cookie、自动跟随 302 到 CDN、不受 CORS 限制。
  private controller?: webview.WebviewController;
  // 按站点代次挂起:普通前后台 stop/start 不能重新发拒签流量,切站不继承旧闸。
  private messageBusSuspendedEpoch: number = -1;
  private downloadContext?: Context;
  private downloadDelegateReady: boolean = false;
  // 媒体下载(音视频)复用同一下载委托。CF 会对非浏览器客户端(fetch/http/AVPlayer)返回 403,
  // 唯有 host webview(Chromium)下载能过盾、跟 302、带 cookie。按 URL 缓存本地路径 + 并发去重;
  // GUID 对应原始下载意图和具体等待者，旧回调不能写到后来同 URL 的任务里。
  private mediaWaiters: Map<string, MediaDownloadWaiter> = new Map();
  private mediaInflight: Map<string, Promise<string>> = new Map();
  private activeDownloads: Map<string, DownloadIntent> = new Map();
  private mediaCache: Map<string, string> = new Map();
  private downloadScope: string = '';
  // 待启动的意图按原始 URL 匹配，回调顺序不保证与发起顺序一致。
  private downloadIntents: DownloadIntent[] = [];

  attachController(controller: webview.WebviewController): void {
    this.controller = controller;
    this.setExecutor(this.ensureWebviewExecutor(controller));
    this.configureDownloadDelegate();
  }

  // 清空媒体缓存目录(音视频下到 filesDir/media_cache)。冷启动时调用,避免缓存无限增长;
  // 同会话内文件保留以便重复播放不重复下载。不碰附件目录 download(那是用户主动下的文件)。
  // rmdirSync 删非空目录必抛(MediaKit 文件持续写入时会失败),故先逐个 unlink 再删目录；
  // 个别文件删不掉(正被播放占用)也继续,尽量清。
  static clearMediaCacheDir(context: Context): void {
    const dir: string = `${context.filesDir}/media_cache`;
    try {
      if (fs.accessSync(dir)) {
        let removed: number = 0;
        const names: string[] = fs.listFileSync(dir);
        for (let index: number = 0; index < names.length; index++) {
          try {
            fs.unlinkSync(`${dir}/${names[index]}`);
            removed++;
          } catch (fileError) {
            Log.i(`[ArkDO][Network] media cache file remove failed`);
          }
        }
        // 全删干净才值得补一刀目录本身;有残留就留着,下次冷启动再试。
        if (removed === names.length && names.length > 0) {
          fs.rmdirSync(dir);
        }
        Log.i(`[ArkDO][Network] media cache cleared removed=${removed}/${names.length}`);
      }
    } catch (error) {
      Log.i(`[ArkDO][Network] media cache clear failed`);
    }
  }

  // 记录用于保存下载文件的沙箱上下文(filesDir)。在 host 就绪前由页面注入一次。
  setDownloadContext(context: Context): void {
    this.downloadContext = context;
    this.configureDownloadDelegate();
  }

  // 触发一次附件下载。成功交给 host webview 的下载委托,结果经 DownloadEventBus 上抛。
  startDownload(url: string): boolean {
    const controller = this.controller;
    if (!controller || !this.downloadsReady()) {
      Log.i('[ArkDO][Network] startDownload skipped: controller not ready');
      return false;
    }
    this.pruneStaleIntents();
    if (this.queuedIntentIndex(url) >= 0) return false;
    const intent = new DownloadIntent(false, url, this.mediaScope());
    this.downloadIntents.push(intent);
    try {
      controller.startDownload(url);
      return true;
    } catch (error) {
      this.removeQueuedIntent(intent);
      const err: BusinessError = error as BusinessError;
      Log.i(`[ArkDO][Network] startDownload failed code=${err.code}`);
      return false;
    }
  }

  // 触发一次媒体下载(音视频),返回下到沙箱后的本地文件路径。走 host webview 下载委托过 CF。
  // 已下过的直接命中缓存;进行中的复用同一 Promise(去重),避免重复播放重复下载。
  downloadMedia(url: string): Promise<string> {
    this.syncDownloadScope();
    const controller = this.controller;
    if (!controller || !this.downloadsReady()) return Promise.reject(new Error('媒体下载尚未就绪'));
    const cached: string | undefined = this.mediaCache.get(url);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const pending: Promise<string> | undefined = this.mediaInflight.get(url);
    if (pending !== undefined) {
      return pending;
    }
    this.pruneStaleIntents();
    // SDK 启动前没有 GUID。不能同时启动两个 URL 相同、归属可能不同的下载。
    if (this.queuedIntentIndex(url) >= 0) return Promise.reject(new Error('相同地址的下载正在启动，请稍后重试'));
    const scope = this.downloadScope;
    const promise: Promise<string> = new Promise<string>((resolve: (path: string) => void, reject: (reason: Object) => void) => {
      const timeoutId: number = setTimeout(() => {
        this.settleMediaFailure(url, new Error('媒体下载超时'));
      }, MEDIA_DOWNLOAD_TIMEOUT_MS);
      this.mediaWaiters.set(url, new MediaDownloadWaiter(resolve, reject, timeoutId));
    });
    this.mediaInflight.set(url, promise);
    const intent = new DownloadIntent(true, url, scope, this.mediaWaiters.get(url));
    this.downloadIntents.push(intent);
    try {
      controller.startDownload(url);
    } catch (error) {
      this.removeQueuedIntent(intent);
      const err: BusinessError = error as BusinessError;
      Log.i(`[ArkDO][Network] downloadMedia start failed code=${err.code}`);
      this.settleMediaFailure(url, new Error('媒体下载启动失败'));
    }
    return promise;
  }

  private downloadsReady(): boolean {
    return this.controller !== undefined && this.downloadDelegateReady && !this.publicClient &&
      this.executor !== undefined && !this.reloading;
  }

  private syncDownloadScope(): void {
    const scope = this.mediaScope();
    if (this.downloadScope === scope) return;
    this.downloadScope = scope;
    this.mediaWaiters.forEach((waiter: MediaDownloadWaiter) => {
      clearTimeout(waiter.timeoutId);
      waiter.reject(new Error('媒体下载所属会话已变化'));
    });
    this.mediaWaiters.clear();
    this.mediaInflight.clear();
    // 已交给播放器的文件不抢删；冷启动清理目录。不同下载使用不同 GUID 文件名。
    this.mediaCache.clear();
  }

  private queuedIntentIndex(url: string): number {
    return this.downloadIntents.findIndex((intent: DownloadIntent): boolean => intent.url === url);
  }

  private removeQueuedIntent(intent: DownloadIntent): void {
    const index: number = this.downloadIntents.indexOf(intent);
    if (index >= 0) this.downloadIntents.splice(index, 1);
  }

  // 丢掉队首那些早就该被消费掉的意图。只从队首扫(队列按入队时间有序),遇到还新鲜的就停。
  private pruneStaleIntents(): void {
    const deadline: number = Date.now() - DOWNLOAD_INTENT_TTL_MS;
    let dropped: number = 0;
    while (this.downloadIntents.length > 0 && this.downloadIntents[0].queuedAt < deadline) {
      this.downloadIntents.shift();
      dropped++;
    }
    if (dropped > 0) {
      Log.i(`[ArkDO][Network] dropped ${dropped} stale download intent(s)`);
    }
  }

  private settleMediaSuccess(url: string, path: string): void {
    this.mediaInflight.delete(url);
    this.mediaCache.set(url, path);
    const waiter: MediaDownloadWaiter | undefined = this.mediaWaiters.get(url);
    if (waiter) {
      this.mediaWaiters.delete(url);
      clearTimeout(waiter.timeoutId);
      waiter.resolve(path);
    }
  }

  private settleMediaFailure(url: string, reason: Object): void {
    this.mediaInflight.delete(url);
    // 保留委托中的下载身份，防止超时后的旧回调错认成新任务或附件。
    const waiter: MediaDownloadWaiter | undefined = this.mediaWaiters.get(url);
    if (waiter) {
      this.mediaWaiters.delete(url);
      clearTimeout(waiter.timeoutId);
      waiter.reject(reason);
    }
  }

  // 给 host 控制器挂下载委托:onBeforeDownload 选沙箱保存路径并启动;完成/失败经 DownloadEventBus 通知页面
  // (媒体下载则对回到 downloadMedia 的等待者)。需控制器与保存上下文都就绪,且只挂一次。
  private configureDownloadDelegate(): void {
    if (this.downloadDelegateReady || !this.controller || !this.downloadContext) {
      return;
    }
    const context: Context = this.downloadContext;
    const attachmentDir: string = `${context.filesDir}/download`;
    const mediaDir: string = `${context.filesDir}/media_cache`;
    try {
      const delegate: webview.WebDownloadDelegate = new webview.WebDownloadDelegate();
      delegate.onBeforeDownload((item: webview.WebDownloadItem) => {
        // getUrl() 可能是 302 后的 CDN 地址。不存在明确的原始地址匹配时，不认领其它任务。
        this.pruneStaleIntents();
        const index: number = this.queuedIntentIndex(item.getOriginalUrl());
        const intent: DownloadIntent | undefined = index >= 0 ? this.downloadIntents.splice(index, 1)[0] : undefined;
        this.syncDownloadScope();
        if (!intent || intent.scope !== this.downloadScope ||
          (intent.isMedia && this.mediaWaiters.get(intent.url) !== intent.waiter)) {
          item.cancel();
          return;
        }
        const isMedia: boolean = intent.isMedia;
        this.activeDownloads.set(item.getGuid(), intent);
        // 媒体下到独立目录(便于整目录清理、不误删用户附件);附件仍到 download。
        const dir: string = isMedia ? mediaDir : attachmentDir;
        try {
          if (!fs.accessSync(dir)) {
            fs.mkdirSync(dir);
          }
        } catch (error) {
          const err: BusinessError = error as BusinessError;
          Log.i(`[ArkDO][Network] download dir failed code=${err.code}`);
        }
        const suggested: string = item.getSuggestedFileName();
        const fileName: string = suggested && suggested.length > 0 ? suggested : `download_${item.getGuid()}`;
        if (isMedia) {
          item.start(`${dir}/${item.getGuid()}_${fileName}`);
          return;
        }
        item.start(`${dir}/${fileName}`);
      });
      delegate.onDownloadFinish((item: webview.WebDownloadItem) => {
        const guid: string = item.getGuid();
        const intent = this.activeDownloads.get(guid);
        this.activeDownloads.delete(guid);
        if (!intent) return;
        const fullPath: string = item.getFullPath();
        if (intent.isMedia) {
          Log.i(`[ArkDO][Network] media download finished`);
          this.syncDownloadScope();
          if (intent.scope === this.downloadScope && intent.waiter &&
            this.mediaWaiters.get(intent.url) === intent.waiter) {
            this.settleMediaSuccess(intent.url, fullPath);
          } else {
            try {
              fs.unlinkSync(fullPath);
            } catch (_) {
              // 冷启动仍会清理 media_cache 中的残留。
            }
          }
          return;
        }
        if (intent.scope !== this.mediaScope()) return;
        const fileName: string = fullPath.substring(fullPath.lastIndexOf('/') + 1);
        DownloadEventBus.notify({ success: true, fileName, filePath: fullPath, message: `已下载：${fileName}` });
      });
      delegate.onDownloadFailed((item: webview.WebDownloadItem) => {
        const guid: string = item.getGuid();
        const intent = this.activeDownloads.get(guid);
        this.activeDownloads.delete(guid);
        if (!intent) return;
        if (intent.isMedia) {
          Log.i('[ArkDO][Network] media download failed');
          this.syncDownloadScope();
          if (intent.scope === this.downloadScope && intent.waiter &&
            this.mediaWaiters.get(intent.url) === intent.waiter) {
            this.settleMediaFailure(intent.url, new Error('媒体下载失败'));
          }
          return;
        }
        if (intent.scope !== this.mediaScope()) return;
        const suggested: string = item.getSuggestedFileName();
        DownloadEventBus.notify({ success: false, fileName: suggested, filePath: '', message: '下载失败' });
      });
      this.controller.setDownloadDelegate(delegate);
      this.downloadDelegateReady = true;
      Log.i('[ArkDO][Network] download delegate configured');
    } catch (error) {
      const err: BusinessError = error as BusinessError;
      Log.i(`[ArkDO][Network] configure download delegate failed code=${err.code}`);
    }
  }

  // 只关门,不计数。给「先关门,随后由别处真正 loadUrl」的调用方用(登录成功/登出/DoH 变更:
  // 它们广播 SessionEventBus,由 ArkWebHost 去发 loadUrl)。抢在广播之前关门,才能让同一批
  // 监听者里跑在 ArkWebHost 之前的那些请求也排进队列,而不是注进一个即将被销毁的文档。
  markHostReloading(): void {
    this.reloading = true;
  }

  // 关门 + 记一笔在途重载。给真正调 loadUrl 的地方用,必须与其后的 markHostReady() 配对。
  markHostLoadIssued(): void {
    this.reloading = true;
    this.outstandingLoads++;
    this.hostGeneration++;
    logNetwork(`host load issued generation=${this.hostGeneration} outstanding=${this.outstandingLoads}`);
  }

  getHostGeneration(): number {
    return this.hostGeneration;
  }

  // Discourse 宿主统一接管会话、切站和挑战恢复重载,保证每次导航都有相同的文档校验。
  // Credit 的独立宿主不注册此处理器,继续使用原有销账路径。
  setHostReloadHandler(handler?: () => boolean): void {
    this.hostReloadHandler = handler;
  }

  invalidateHostDocument(): void {
    this.stopMessageBus();
    this.executor = undefined;
  }

  // 主动重载 host 首页:一次真实页面导航,让 CF 挑战 JS 在真浏览器环境里运行以拿 cf_clearance
  // (fetch 拿到的挑战页无法执行 JS)。用于挑战恢复协调器静默过盾;onPageEnd 会放行排队的 fetch。
  reloadHost(): boolean {
    if (this.hostReloadHandler) {
      return this.hostReloadHandler();
    }
    if (!this.controller) {
      Log.i('[ArkDO][Network] reloadHost skipped: controller not ready');
      return false;
    }
    try {
      this.markHostLoadIssued();
      this.controller.loadUrl(AppConstants.HOST_BOOTSTRAP_URL);
      return true;
    } catch (error) {
      // loadUrl 抛异常时不会有后续 onPageEnd,立即放行等待者以免请求悬住。
      this.markHostReady();
      const err: BusinessError = error as BusinessError;
      Log.i(`[ArkDO][Network] reloadHost failed code=${err.code}`);
      return false;
    }
  }

  // host webview 首屏是否已真正就绪到可发请求（executor 已在 onPageEnd → attachController 里挂上）。
  // 与 RootTabPage 的 isArkWebReady（UI 解锁标志）不同：看门狗/失败路径会把 isArkWebReady 置真以解锁
  // 导航，但那一刻 executor 仍为空，任何 fetch 都会被 getJson 等直接跳过（skipped: not ready）。
  // 首页用它区分「桥能真发请求」与「UI 已解锁」，避免在冷启动空窗里硬闪「加载失败」。
  // Discourse 导航开始即撤销 executor;等待者在文档校验成功后才重新取得它。
  canFetch(): boolean {
    return this.publicClient !== undefined || this.executor !== undefined;
  }

  // host webview 一次重载落地(onPageEnd),或那次 loadUrl 抛异常需要销账时调用:
  // 销掉一笔在途重载,只有全部落地才放行队列。还有更新的重载在途就继续压着 —— 现在放行等于
  // 把请求注进一个马上被下一次 loadUrl 销毁的文档。
  markHostReady(generation?: number): void {
    if (generation !== undefined) {
      if (generation !== this.hostGeneration) return;
      // 当前文档的导航身份已验证,之前被取消的 load 不再需要等待各自的 onPageEnd。
      this.outstandingLoads = 0;
    }
    if (this.outstandingLoads > 0) {
      this.outstandingLoads--;
    }
    if (this.outstandingLoads > 0) {
      logNetwork(`host page settled but ${this.outstandingLoads} reload(s) still in flight, keep gate closed`);
      return;
    }
    this.releaseHostWaiters();
  }

  // 兜底放行:清零在途计数并无条件开闸。给「不会再有 onPageEnd 了」的路径用 —— 首屏加载失败、
  // 看门狗超时、排队超时。计数万一因某次 loadUrl 没能产出 onPageEnd 而漂移,也由这里兜回来,
  // 不至于让门闩永久关死。
  forceHostReady(reason: string): void {
    if (this.outstandingLoads > 0 || this.reloading) {
      logNetwork(`force host ready reason=${reason} dropped=${this.outstandingLoads}`);
    }
    this.outstandingLoads = 0;
    this.releaseHostWaiters();
  }

  private releaseHostWaiters(): void {
    this.reloading = false;
    if (this.readyWaiters.length === 0) {
      return;
    }
    const waiters: Array<() => void> = this.readyWaiters;
    this.readyWaiters = [];
    for (let index: number = 0; index < waiters.length; index++) {
      waiters[index]();
    }
  }

  startMessageBus(): void {
    if (this.publicClient || this.messageBusSuspendedEpoch === CurrentSite.epoch) {
      return;
    }
    // Root 等直接调用者同样遵守文档边界;保留 controller 不代表当前文档仍可请求。
    if (!this.controller || !this.executor || this.reloading) {
      logNetwork('MessageBus start skipped: host document not ready');
      return;
    }
    try {
      this.webviewExecutor?.startMessageBusScope();
      this.controller.runJavaScript(buildMessageBusScript(CurrentSite.epoch, SessionEventBus.getCurrentVersion())).catch(() => {
        logNetwork('MessageBus script injection failed');
      });
    } catch (error) {
      logNetwork('MessageBus script injection failed');
    }
  }

  suspendMessageBus(): void {
    this.messageBusSuspendedEpoch = CurrentSite.epoch;
    this.stopMessageBus();
  }

  // 由权威登录成功解除,不擅自绕过宿主前后台闸;不能把 Cookie 删除指令当作已验证删除。
  resumeMessageBus(): void {
    this.messageBusSuspendedEpoch = -1;
  }

  // 与 startMessageBus 对称：取消在途读取与计时器,并作废代次以丢弃可能已在回调队列中的旧响应。
  // controller 未就绪时 no-op——此时本就没有注入过循环。
  stopMessageBus(): void {
    this.webviewExecutor?.clearMessageBusScope();
    if (!this.controller) {
      logNetwork('MessageBus stop skipped: controller not ready');
      return;
    }
    try {
      this.controller.runJavaScript(buildMessageBusStopScript()).catch(() => {
        logNetwork('MessageBus stop injection failed');
      });
    } catch (error) {
      logNetwork('MessageBus stop injection failed');
    }
  }

  // 详情页动态订阅 /topic/<id>：注入到运行中的长轮询脚本（复用单例循环，不另起）。
  // position=打开帖子时的 message_bus_last_id（-1=只收新）。脚本已注入则即时加频道；
  // 未注入(loop 未跑)则兜底写持久集合 __arkdoMessageBusChannels，待下次 startMessageBus 并入。
  subscribeTopicChannel(topicId: number, position: number): void {
    this.subscribeChannel(`/topic/${topicId}`, position);
  }

  // 离开详情页时退订 /topic/<id>：删频道，下一轮 poll 不再携带它。
  unsubscribeTopicChannel(topicId: number): void {
    this.unsubscribeChannel(`/topic/${topicId}`);
  }

  // 通用：往运行中的长轮询循环动态订阅任意 MessageBus 频道(如 Presence 的 /presence/...)。
  // position=订阅起点游标(-1=只收新)。脚本已注入则即时加频道；未注入(loop 未跑)则兜底写持久集合，
  // 待下次 startMessageBus 并入。controller 未就绪时 skip。
  subscribeChannel(channelName: string, position: number): void {
    if (!this.controller) {
      logNetwork('MessageBus subscribeChannel skipped: controller not ready');
      return;
    }
    const channel: string = JSON.stringify(channelName);
    const pos: number = Number.isFinite(position) ? Math.floor(position) : -1;
    const script: string =
      `if (window.__arkdoMessageBusAddChannel) { window.__arkdoMessageBusAddChannel(${channel}, ${pos}); } ` +
      `else { window.__arkdoMessageBusChannels = window.__arkdoMessageBusChannels || {}; ` +
      `if (!(${channel} in window.__arkdoMessageBusChannels)) { window.__arkdoMessageBusChannels[${channel}] = ${pos}; } }`;
    try {
      this.controller.runJavaScript(script).catch(() => {
        logNetwork('MessageBus subscribeChannel injection failed');
      });
    } catch (error) {
      logNetwork('MessageBus subscribeChannel injection failed');
    }
  }

  unsubscribeChannel(channelName: string): void {
    if (!this.controller) {
      logNetwork('MessageBus unsubscribeChannel skipped: controller not ready');
      return;
    }
    const channel: string = JSON.stringify(channelName);
    const script: string =
      `if (window.__arkdoMessageBusRemoveChannel) { window.__arkdoMessageBusRemoveChannel(${channel}); } ` +
      `else if (window.__arkdoMessageBusChannels) { delete window.__arkdoMessageBusChannels[${channel}]; }`;
    try {
      this.controller.runJavaScript(script).catch(() => {
        logNetwork('MessageBus unsubscribeChannel injection failed');
      });
    } catch (error) {
      logNetwork('MessageBus unsubscribeChannel injection failed');
    }
  }

  // 醒来后要复查一次门闩再走:放行与本请求真正注入之间隔着一个微任务,期间完全可能又有新的
  // loadUrl 发出(会话变更/网络自愈常常连着来)。复查命中就重新排队,轮数设上限,免得重载风暴里
  // 无限续等 —— 超出上限就照发,让它走正常的失败/重试路径,总好过一直悬着。
  private async whenHostReady(): Promise<void> {
    for (let round: number = 0; round < HOST_READY_MAX_ROUNDS; round++) {
      if (!this.reloading) {
        return;
      }
      await this.awaitHostReadyOnce();
    }
    if (this.reloading) {
      logNetwork(`host still reloading after ${HOST_READY_MAX_ROUNDS} rounds, proceed anyway`);
    }
  }

  private awaitHostReadyOnce(): Promise<void> {
    return new Promise<void>((resolve: () => void) => {
      // 兜底超时:万一重载信号丢失(onPageEnd 始终不触发),自愈放行并恢复就绪态,
      // 既不让本次请求永久悬住,也避免后续请求持续等待。
      const timeoutId: number = setTimeout(() => {
        this.forceHostReady('waiterTimeout');
      }, AppConstants.HOST_RELOAD_READY_TIMEOUT_MS);
      this.readyWaiters.push(() => {
        clearTimeout(timeoutId);
        resolve();
      });
    });
  }

  // 长轮询客户端 id(clientId 由注入脚本生成、经 config-ready 上报,执行器回捞)。
  // 未就绪返回空串:presence 上行在没有它时不发(见 TopicPresenceService.setSelfPresent)。
  getMessageBusClientId(): string {
    return this.webviewExecutor !== undefined ? this.webviewExecutor.getMessageBusClientId() : '';
  }

  createJavaScriptProxy(controller: webview.WebviewController): JavaScriptProxy {
    const executor: WebviewJsonExecutor = this.ensureWebviewExecutor(controller);
    return {
      object: executor.getCallbackProxy(),
      name: 'ArkDOBridge',
      methodList: ['onJsonResult', 'onBusEvent'],
      controller: controller
    };
  }

  // 未选定论坛时不发请求:BASE_URL 为空,拼出来的会是 `/latest.json` 这种没有 host 的地址,
  // 打到宿主 webview 里等于向「about:blank 的同源」发请求,失败信息还很难看懂。
  // 正常路径上 Index 会用引导页顶掉主界面,不该走到这里;这里是兜住推送/通知等
  // 不经页面的后台链路,让它们拿到一条明确的失败而不是一串诡异报错。
  private noActiveSiteFailure(verb: string, requestPath: string): NetworkResult<string> {
    logNetwork(`${verb} skipped: no active site`);
    return {
      success: false,
      statusCode: 0,
      challengeState: ChallengeState.NONE,
      error: {
        code: NetworkErrorCode.NETWORK_FAILURE,
        message: 'Linux.DO 尚未就绪，请稍后重试。',
        requiresChallenge: false,
        // 只标 failureKind、**不**再标 userReason:两个都标会让分类层先命中 USER_REASON,
        // NO_ACTIVE_SITE 那一档于是永远走不到(文案恰好一样,所以肉眼看不出来)。
        // 一个事实只留一个来源,文案由映射层给。
        failureKind: NetworkFailureKind.NO_ACTIVE_SITE
      }
    };
  }

  setExecutor(executor: ArkWebJsonExecutor): void {
    this.executor = executor;
  }

  private hostNotReadyFailure(verb: string, requestPath: string): NetworkResult<string> {
    logNetwork(`${verb} skipped: ArkWeb host is not ready`);
    return {
      success: false,
      statusCode: 0,
      challengeState: ChallengeState.NONE,
      error: {
        code: NetworkErrorCode.NETWORK_FAILURE,
        message: 'ArkWeb 宿主尚未就绪。',
        requiresChallenge: false,
        failureKind: NetworkFailureKind.HOST_NOT_READY
      }
    };
  }

  /**
   * 所有走「注入 fetch → 信封 → 挑战判定」的请求的公共骨架。
   *
   * 抽出来之前,getJson / postForm / postJson / uploadImage / putJson / sendFormWithBody 各自
   * 复制了同一段二十来行(查站点 → 查 executor → 等门闩 → run → JSON.parse → convertEnvelope
   * → catch),已经漂出过两处不一致:putJson 里有一段永远走不到的重复站点判断且日志动词标成了
   * 'GET',而除 getJson/putJson 外的写方法**根本没有站点判断** —— 未选论坛时推送等后台链路
   * 发出的写请求会拼出没有 host 的地址,报错难以理解。集中到这里后这两类问题都不可能再出现。
   *
   * verb 只用于日志(区分 GET / GET(headered) / POST(json) / UPLOAD…);method 参与
   * convertEnvelope 的判定(POST 会额外打印 CSRF 诊断),两者刻意分开。
   *
   * requireActiveSite=false 只给挂在副站点文档上的桥实例用(credit.linux.do):它的地址不由
   * 当前论坛派生,拿主站的「有没有选论坛」去拦它是错的。
   */
  private async execute(verb: string, requestPath: string, method: string,
    buildScript: () => string, options?: JsonRequestOptions,
    requireActiveSite: boolean = true): Promise<NetworkResult<string>> {
    if (this.publicClient) {
      return unexpectedResponse<string>(0, ChallengeState.NONE, 'Guest request not allowed', '此功能需要登录。',
        NetworkFailureKind.LOCAL_ABORT);
    }
    if (requireActiveSite && !AppConstants.HAS_ACTIVE_SITE) {
      return this.noActiveSiteFailure(verb, requestPath);
    }

    const siteEpoch: number = CurrentSite.epoch;
    const scope: string = this.mediaScope();
    const isCurrent = (): boolean => !requireActiveSite || scope === this.mediaScope();
    await this.whenHostReady();
    if (!isCurrent()) return this.staleRequestFailure();

    // 等待期间可能失败、切站或再导航;不能使用等待前捕获的旧文档执行器。
    const executor: ArkWebJsonExecutor | undefined = this.executor;
    if (!executor || this.reloading || (requireActiveSite && siteEpoch !== CurrentSite.epoch)) {
      return this.hostNotReadyFailure(verb, requestPath);
    }

    try {
      const rawResult: string = await executor.run(buildScript());
      if (!isCurrent()) return this.staleRequestFailure();
      return this.convertEnvelope(requestPath, JSON.parse(rawResult) as WebFetchEnvelope, method, options);
    } catch (error) {
      if (!isCurrent()) return this.staleRequestFailure();
      logNetwork('request failed');
      // executor 抛的是带分类的 ExecutorFailure;其它异常(主要是 JSON.parse 失败)归到
      // SCRIPT_FAILURE —— 回执来了但不是能读的 JSON,同样是「环境没给出可用结果」,不是断网。
      const failure: ExecutorFailure | undefined = error instanceof ExecutorFailure ? error : undefined;
      const kind: NetworkFailureKind = failure !== undefined
        ? failure.kind
        : NetworkFailureKind.SCRIPT_FAILURE;
      const message: string = failure !== undefined ? failure.message : 'ArkWeb 请求失败。';
      return {
        success: false,
        statusCode: 0,
        challengeState: ChallengeState.NONE,
        error: {
          code: NetworkErrorCode.NETWORK_FAILURE,
          message: message,
          requiresChallenge: false,
          failureKind: kind
        }
      };
    }
  }

  private staleRequestFailure(): NetworkResult<string> {
    return unexpectedResponse<string>(0, ChallengeState.NONE, '请求所属会话已变化，请重试。',
      undefined, NetworkFailureKind.LOCAL_ABORT);
  }

  async getJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const client = this.publicClient;
    if (client) {
      const epoch = CurrentSite.epoch;
      const session = SessionEventBus.getCurrentVersion();
      if (!CurrentSite.isLinuxDo) return this.staleRequestFailure();
      const result = await client.getJson(path, epoch, session);
      if (this.publicClient !== client || epoch !== CurrentSite.epoch || session !== SessionEventBus.getCurrentVersion()) {
        return this.staleRequestFailure();
      }
      return result;
    }
    const requestPath: string = this.normalizePath(path);
    return this.execute('GET', requestPath, 'GET', (): string => createFetchScript(requestPath), options);
  }

  /**
   * 带自定义头 + Referer 的 GET。与 getJson 同一条链路(注入 fetch → 信封 → 挑战判定),只是允许
   * 调用方补请求头与 Referer。给挂在副站点文档上的桥实例用(credit.linux.do 的接口要求
   * x-requested-with 与站内 referer);主站请求继续走 getJson,不受影响。
   */
  async getJsonWithHeaders(path: string, headers: HttpHeaderEntry[], referrer: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = this.normalizePath(path);
    // 不查「有没有选论坛」:这条路是给副站点(credit.linux.do)的桥实例用的,它的地址
    // 不由当前论坛派生。
    return this.execute('GET(headered)', requestPath, 'GET',
      (): string => createHeaderedFetchScript(requestPath, headers, referrer), options, false);
  }

  // 只供 Credit 同源宿主调用；只暴露读详情/领取两种操作，不提供任意无令牌写接口。
  async requestRedEnvelope(id: string, claim: boolean): Promise<NetworkResult<string>> {
    if (!RedEnvelopeLink.isValidId(id)) {
      return unexpectedResponse(0, ChallengeState.NONE, 'Invalid Credit red envelope ID',
        '红包链接无效', NetworkFailureKind.LOCAL_ABORT);
    }
    const path: string = claim ? '/api/v1/redenvelope/claim' : `/api/v1/redenvelope/${id}`;
    return this.execute(claim ? 'POST(credit)' : 'GET(credit)', path, claim ? 'POST' : 'GET',
      (): string => createRedEnvelopeScript(id, claim), { notifyChallenge: false }, false);
  }

  async getCreditSession(): Promise<NetworkResult<string>> {
    return this.execute('GET(credit-session)', '/api/v1/oauth/user-info', 'GET',
      (): string => createCreditSessionScript(), { notifyChallenge: false }, false);
  }

  // 两个固定的只读查询端点（协议为 POST）；不用论坛 CSRF、论坛 epoch 或任意 URL。
  async requestCreditHistory(tab: CreditHistoryTab, page: number): Promise<NetworkResult<string>> {
    if (!isCreditHistoryRequest(tab, page)) {
      return unexpectedResponse(0, ChallengeState.NONE, 'Invalid Credit history request',
        '红包记录请求无效', NetworkFailureKind.LOCAL_ABORT);
    }
    const path: string = tab === CreditHistoryTab.TRANSACTIONS
      ? '/api/v1/order/transactions' : '/api/v1/redenvelope/list';
    return this.execute('POST(credit-history)', path, 'POST',
      (): string => createCreditHistoryScript(tab, page), { notifyChallenge: false }, false);
  }

  /**
   * 经 host webview 取二进制资源(头像)并回传 base64。原生 Image/DownloadManager 走系统 netstack,
   * TLS 握手时明文 SNi=linux.do 被 RST 封锁(只有 webview 能用 ECH 藏 SNI 过盾),故头像必须走这条路。
   * 在 host 文档内 fetch → arrayBuffer → base64,复用 onJsonResult 回调通道。失败返回 ok=false。
   */
  async getImageBase64(target: string): Promise<ImageFetchResult> {
    if (this.publicClient) return { ok: false, base64: '', contentType: '' };
    const scope: string = this.mediaScope();
    await this.whenHostReady();
    const executor: ArkWebJsonExecutor | undefined = this.executor;
    if (!executor || this.reloading || scope !== this.mediaScope()) {
      return { ok: false, base64: '', contentType: '' };
    }
    try {
      const rawResult: string = await executor.run(createImageFetchScript(target));
      if (scope !== this.mediaScope()) return { ok: false, base64: '', contentType: '' };
      const envelope: WebFetchEnvelope = JSON.parse(rawResult) as WebFetchEnvelope;
      const status: number = envelope.statusCode ? envelope.statusCode : 0;
      const body: string = envelope.body ? envelope.body : '';
      if (status >= 200 && status < 300 && body.length > 0) {
        return { ok: true, base64: body, contentType: envelope.contentType ? envelope.contentType : '' };
      }
      return { ok: false, base64: '', contentType: '' };
    } catch (error) {
      return { ok: false, base64: '', contentType: '' };
    }
  }

  async postForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = this.normalizePath(path);
    const referrer: string = options?.referrer ? options.referrer : '';
    return this.execute('POST', requestPath, 'POST',
      (): string => createFormScript('POST', requestPath, body, referrer), options);
  }

  async postJson(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = this.normalizePath(path);
    const referrer: string = options?.referrer ? options.referrer : '';
    return this.execute('POST(json)', requestPath, 'POST',
      (): string => createPostJsonScript(requestPath, body, referrer), options);
  }

  // 上传图片到 /uploads.json:base64 是压缩后图片字节的 base64。脚本在 host 文档内 atob 还原字节 →
  // Blob → FormData → fetch(过 CF、带 cookie)。CSRF 复用同源逻辑;不手动设 Content-Type(FormData 自带 boundary)。
  async uploadImage(base64: string, fileName: string, mimeType: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = '/uploads.json';
    const referrer: string = options?.referrer ? options.referrer : '';
    return this.execute('UPLOAD', requestPath, 'POST',
      (): string => createUploadScript(base64, fileName, mimeType, referrer), options);
  }

  async putJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = this.normalizePath(path);
    const referrer: string = options?.referrer ? options.referrer : '';
    return this.execute('PUT', requestPath, 'PUT',
      (): string => createPutScript(requestPath, referrer), options);
  }

  async putForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.sendFormWithBody('PUT', path, body, options);
  }

  async deleteForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.sendFormWithBody('DELETE', path, body, options);
  }

  // PUT/DELETE + form body 的公共实现(投票/撤销投票用)。与 postForm 同源取 CSRF、带 cookie,
  // 仅 HTTP method 不同。
  private async sendFormWithBody(method: string, path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    const requestPath: string = this.normalizePath(path);
    const referrer: string = options?.referrer ? options.referrer : '';
    return this.execute(method, requestPath, method,
      (): string => createFormScript(method, requestPath, body, referrer), options);
  }

  private ensureWebviewExecutor(controller: webview.WebviewController): WebviewJsonExecutor {
    if (!this.webviewExecutor) {
      this.webviewExecutor = new WebviewJsonExecutor(controller, (): number => this.hostGeneration);
    }
    return this.webviewExecutor;
  }

  private normalizePath(path: string): string {
    if (path.startsWith('/')) {
      return path;
    }
    return `/${path}`;
  }

  private convertEnvelope(path: string, envelope: WebFetchEnvelope, method: string, options?: JsonRequestOptions): NetworkResult<string> {
    if (envelope.errorMessage) {
      logNetwork('request failed');
      // 脚本给的是现场事实,分类在 classifyScriptFailure 里按正面证据做。
      // 不按 errorMessage 里有没有 'CSRF' 去猜 —— 改一次措辞判定就静默失真。
      const scriptKind: NetworkFailureKind = classifyScriptFailure(envelope);
      return {
        success: false,
        statusCode: 0,
        challengeState: ChallengeState.NONE,
        error: {
          code: NetworkErrorCode.NETWORK_FAILURE,
          message: envelope.errorMessage,
          requiresChallenge: false,
          // 其余是注入页面的 fetch 自己失败了(断网 / 连接被拒 / DNS 污染 / CORS)。原文是浏览器
          // 给的英文(典型值 `TypeError: Failed to fetch`),只进日志;界面按 TRANSPORT 说「检查网络」。
          failureKind: scriptKind
        }
      };
    }

    const statusCode: number = envelope.statusCode ? envelope.statusCode : 0;
    const contentType: string = envelope.contentType ? envelope.contentType : '';
    const cfMitigated: string = envelope.cfMitigated ? envelope.cfMitigated : '';
    const body: string = envelope.body ? envelope.body : '';
    const challengeState: ChallengeState = detectChallenge(statusCode, contentType, body, cfMitigated);
    // 「服务端判本次凭据失效」的正面证据。上游在 BAD_TOKEN 时回该头,同时 Set-Cookie 删掉 `_t`,
    // 因此这一份 cookie 里的令牌已经救不回来了 —— 日志里单独打一行,是排查「谁把我顶下线」的关键。
    const loggedOut: boolean = (envelope.loggedOut ? envelope.loggedOut : '').length > 0;
    logNetwork(`${method} response status=${statusCode}`);
    if (loggedOut) {
      logNetwork(`${method} server reported Discourse-Logged-Out (auth token rejected)`);
    }

    if (challengeState !== ChallengeState.NONE) {
      logNetwork('challenge required');
      if (options?.notifyChallenge !== false) {
        ChallengeEventBus.notifyChallengeRequired(path, statusCode, challengeState);
      }
      return {
        success: false,
        statusCode: statusCode,
        challengeState: challengeState,
        loggedOutByServer: loggedOut,
        error: {
          code: NetworkErrorCode.CHALLENGE_REQUIRED,
          message: '需要完成可见 Cloudflare 验证后重试。',
          requiresChallenge: true
        }
      };
    }

    if (statusCode < 200 || statusCode >= 300) {
      // 鉴权失败识别:Discourse 对未登录请求回 403 + JSON {"error_type":"not_logged_in",
      // "errors":["您需要登录才能执行此操作。"]}。这是**账号层**判定,与 CF 挑战(流量层)正交。
      // 在桥这一层统一解析(它握着原始 body),任何调用方都能从 result.notLoggedIn 区分
      // 「去登录」和「重试」两种引导,不必各自翻体。
      const notLoggedIn: boolean = this.isNotLoggedInBody(body, statusCode);
      // Discourse 的业务校验文案(422/409 的 errors[])是站点按用户语言写好的,只有这一层握着
      // 原始 body 能把它捞出来。标进 userReason 后,**所有**调用点的界面都自动说得出具体原因
      // ——原先只有 TopicService.postFailure 三个点单独搬进 message,列表/书签/资料那一片
      // 撞 422 时用户只能看到一句「没通过论坛校验」,不知道自己踩了哪条。
      const serverReason: string = discourseErrorMessage({
        success: false,
        statusCode: statusCode,
        challengeState: ChallengeState.NONE,
        data: body
      });
      return {
        success: false,
        statusCode: statusCode,
        challengeState: ChallengeState.NONE,
        notLoggedIn: notLoggedIn,
        loggedOutByServer: loggedOut,
        // 失败态也把 body 带上。Discourse 的 422 会在 body 里给 {"errors":["新用户不能上传附件"]}
        // 这类**能直接展示给用户**的原因;原先这里丢掉 body,上层只能显示「站点返回 HTTP 422」,
        // 用户完全不知道自己踩了哪条规则。success 仍为 false,既有调用方不会误读 data。
        data: body,
        error: {
          code: NetworkErrorCode.UNEXPECTED_RESPONSE,
          message: `站点返回 HTTP ${statusCode}。`,
          requiresChallenge: false,
          userReason: serverReason.length > 0 ? serverReason : undefined
        }
      };
    }

    const result: NetworkResult<string> = {
      success: true,
      statusCode: statusCode,
      challengeState: ChallengeState.NONE,
      loggedOutByServer: loggedOut,
      data: body
    };

    return result;
  }

  // 判定响应体是否是 Discourse 的「未登录」错误。仅当 HTTP 状态为 401/403 且正文含明确的
  // not_logged_in 特征(JSON error_type 字段或 errors 数组)才判真,避免把网络/解析失败误判。
  private isNotLoggedInBody(body: string, statusCode: number): boolean {
    if (statusCode !== 401 && statusCode !== 403) {
      return false;
    }
    if (!body) {
      return false;
    }
    if (body.indexOf('not_logged_in') >= 0) {
      return true;
    }
    return body.indexOf('您需要登录才能执行此操作') >= 0;
  }
}
