import { Log } from '../logging/Log';
import { fileIo as fs } from '@kit.CoreFileKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { CurrentSite } from '../site/CurrentSite';
import { SessionEventBus } from '../session/SessionEventBus';
import { DownloadEventBus } from '../content/DownloadEventBus';
import { ChallengeState, JsonNetworkClient, JsonRequestOptions, NetworkErrorCode,
  NetworkFailureKind, NetworkResult } from './NetworkTypes';
import { PresenceClient } from '../presence/TopicPresenceService';
import { unexpectedResponse } from './NetworkResults';
import { NativeForumClient } from './NativeForumClient';
import { isNativeAccountRead } from './NativeAccountReadRoute';
import { nativeRelativePath } from './NativeRcpTransport';
import { PublicImageLoader } from '../topic/PublicImageLoader';
import { ComposerClient, ImageFetchResult, MediaTransferClient, NativeAccountAuthority,
  NativeForumAccountClient } from './MediaTransferClient';
import { BinaryMediaClient } from './BinaryMediaClient';
import { NativeMediaAddress } from './NativeMediaAddress';
import { NativeMediaImageStore } from '../content/NativeMediaImageStore';
import { NativeMediaFileStore } from '../content/NativeMediaFileStore';
import { MediaSource } from '../content/MediaSource';
import { RealtimeStreamClient, RealtimeForumClient } from './RealtimeStreamClient';

function logNetwork(message: string): void {
  Log.i(`[ArkDO][Network] ${message}`);
}

// Compatibility name only: this facade has no Web controller, executor or hidden host.
// All forum operations require a current native guest/account capability.
export class ArkWebNetworkBridge implements JsonNetworkClient, PresenceClient, MediaTransferClient,
  ComposerClient, RealtimeStreamClient, RealtimeForumClient {
  private publicClient?: NativeForumClient;
  private nativeAccountReads?: NativeForumAccountClient;
  private nativeReadAuthority?: NativeAccountAuthority;
  private unsubscribeNativeReadAuthority?: () => void;
  private nativeReadScope: string = '';
  private nativeReadGeneration: number = 0;
  // A current grant can revoke itself while converting the response that rejects its token.
  // Keep only that terminal generation's rejection evidence, never its account response data.
  private nativeRevokedReadGeneration: number = -1;
  private nativeRevokedReadScope: string = '';
  private mediaGeneration: number = 0;
  private nativeRealtime?: RealtimeStreamClient;
  private nativeRealtimeScope: string = '';
  private nativeRealtimeGeneration: number = -1;

  private audienceHost?: ArkWebNetworkBridge;
  private audienceScope: string = '';
  private guestReads?: Set<() => void>;
  private guestReadsClosed: boolean = false;
  private audienceListeners: Set<() => void> = new Set();
  private topicLeases: Map<number, Map<Object, Object>> = new Map();

  // A retained page (and its child services) gets a non-switching view. In particular a
  // two-step draft cleanup or a deferred timings flush must not start step two as B.
  bindAudience(pageReads: boolean = false): ArkWebNetworkBridge {
    if (this.audienceHost && !pageReads) return this;
    const view = new ArkWebNetworkBridge();
    view.audienceHost = this.audienceHost ?? this;
    view.audienceScope = this.mediaScope();
    // 独立窗口沿用原有身份快照，不重新捕获宿主的当前账号。仅访客 GET 随页释放。
    if (pageReads && view.audienceHost.publicClient) view.guestReads = new Set<() => void>();
    return view;
  }

  cancelGuestReads(): void {
    if (!this.guestReads) return;
    this.guestReadsClosed = true;
    this.guestReads.forEach((cancel: () => void): void => cancel());
    this.guestReads.clear();
  }

  audienceCurrent(): boolean {
    return !this.audienceHost || (this.audienceHost.mediaScope() === this.audienceScope && this.audienceHost.canFetch());
  }

  watchAudience(listener: () => void): () => void {
    if (this.audienceHost) return this.audienceHost.watchAudience(listener);
    this.audienceListeners.add(listener);
    return (): void => { this.audienceListeners.delete(listener); };
  }

  setNativeAccountReads(client?: NativeForumAccountClient): void {
    this.replaceReads(client, this.publicClient);
  }

  private replaceReads(client: NativeForumAccountClient | undefined, guest: NativeForumClient | undefined): void {
    // Even rebinding the same object invalidates replies from the previous grant (including ABA).
    this.nativeRevokedReadGeneration = -1;
    this.nativeRevokedReadScope = '';
    this.unsubscribeNativeReadAuthority?.();
    this.unsubscribeNativeReadAuthority = undefined;
    this.nativeReadAuthority = undefined;
    // Cancel the outgoing binding, including a retained guest, before selecting its replacement.
    this.cancelNativeMediaReads();
    this.nativeRealtime?.stopMessageBus();
    this.nativeRealtime = undefined;
    this.topicLeases.clear();
    this.nativeRealtimeScope = '';
    this.nativeReadGeneration++;
    this.mediaGeneration++;
    if (this.publicClient !== guest) this.publicClient?.dispose();
    // Notify retained pages only after retiring the old guest and installing its replacement.
    this.publicClient = guest;
    this.nativeAccountReads = client;
    this.nativeReadScope = client ? this.mediaScope() : '';
    const authority = client?.captureAuthority?.();
    this.nativeReadAuthority = authority;
    this.invalidateNativeMedia();
    for (const listener of Array.from(this.audienceListeners)) {
      try { listener(); } catch (_) { logNetwork('audience cleanup failed'); }
    }
    if (!client || !authority) return;
    const generation = this.nativeReadGeneration;
    const current = (): boolean => this.nativeReadGeneration === generation &&
      this.nativeAccountReads === client && this.nativeReadAuthority === authority;
    const unsubscribe = authority.subscribeRevoked((): void => {
      // Delivery may already have been snapshotted before another subscriber rebinds this Bridge.
      if (!current()) return;
      this.setNativeAccountReads(undefined);
      // A reentrant replacement/unbind is not this grant's terminal transition.
      if (this.nativeReadGeneration === generation + 1 && !this.nativeAccountReads && !this.publicClient) {
        this.nativeRevokedReadGeneration = generation;
        this.nativeRevokedReadScope = this.mediaScope();
      }
    });
    // An already-revoked authority notifies synchronously during subscription.
    if (current()) this.unsubscribeNativeReadAuthority = unsubscribe;
    else unsubscribe();
  }

  // Realtime authority is granted after the matching native account. Revocation never falls back to a Web loop.
  setNativeRealtime(client?: RealtimeStreamClient): void {
    this.nativeRealtime?.stopMessageBus();
    this.topicLeases.clear();
    this.nativeRealtime = client;
    this.nativeRealtimeScope = client ? this.mediaScope() : '';
    this.nativeRealtimeGeneration = this.nativeReadGeneration;
  }

  private currentNativeRealtime(): RealtimeStreamClient | undefined {
    if (this.audienceHost) return this.audienceCurrent() ? this.audienceHost.currentNativeRealtime() : undefined;
    return !this.publicClient && this.canFetch() && this.nativeRealtimeScope === this.mediaScope() &&
      this.nativeRealtimeGeneration === this.nativeReadGeneration ? this.nativeRealtime : undefined;
  }

  setPublicClient(client?: NativeForumClient, fromRejection: boolean = false): void {
    if (this.publicClient === client) return;
    // A terminal response has already unbound its client. Preserve *only* its
    // rejection evidence across Root's synchronous fallback to a fresh guest.
    const rejected = this.nativeRevokedReadGeneration;
    const previous = this.nativeReadGeneration;
    const retain = fromRejection && client && !this.publicClient && !this.nativeAccountReads &&
      rejected === previous - 1 && this.nativeRevokedReadScope === this.mediaScope();
    this.replaceReads(undefined, client);
    if (retain && this.nativeReadGeneration === previous + 1 && this.publicClient === client) {
      this.nativeRevokedReadGeneration = rejected;
      this.nativeRevokedReadScope = this.mediaScope();
    }
  }

  mediaScope(): string {
    if (this.audienceHost) return this.audienceScope;
    return `${CurrentSite.epoch}:${SessionEventBus.getCurrentVersion()}:${this.mediaGeneration}`;
  }

  publicImages(): PublicImageLoader | undefined {
    return this.publicClient?.images;
  }

  // 按站点代次挂起:普通前后台 stop/start 不能重新发拒签流量,切站不继承旧闸。
  private messageBusSuspendedEpoch: number = -1;
  private downloadContext?: Context;
  private nativeImageStore?: NativeMediaImageStore;
  private nativeFileStore?: NativeMediaFileStore;
  private observedMediaScope: string = '';
  private attachmentSequence: number = 0;
  private readonly attachmentIntents = new Map<string, number>();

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

  // 原生启动即注入沙箱；更换目录必须撤销旧文件任务，不依赖任何 Web 宿主。
  setDownloadContext(context: Context): void {
    if (this.downloadContext?.filesDir === context.filesDir) return;
    if (this.downloadContext) {
      // Store 撤销还须释放共享原生 Port 的并发槽，不能被旧目录的慢请求占满。
      this.cancelNativeMediaReads();
    }
    this.nativeFileStore?.dispose();
    this.nativeFileStore = undefined;
    this.attachmentIntents.clear();
    this.downloadContext = context;
  }

  private mediaClient(): BinaryMediaClient | undefined {
    if (!CurrentSite.isLinuxDo || !AppConstants.HAS_ACTIVE_SITE) return undefined;
    if (this.publicClient) return this.publicClient;
    return this.nativeReadScope === this.mediaScope() && this.nativeReadAuthority?.owns() ?
      this.nativeAccountReads : undefined;
  }

  private cancelNativeMediaReads(): void {
    this.publicClient?.cancelMediaReads();
    this.nativeAccountReads?.cancelMediaReads?.();
  }

  private invalidateNativeMedia(): void {
    this.observedMediaScope = this.mediaScope();
    this.attachmentIntents.clear();
    this.nativeImageStore?.invalidate();
    this.nativeFileStore?.invalidate();
  }

  private syncNativeMediaScope(): void {
    if (this.observedMediaScope === this.mediaScope()) return;
    this.cancelNativeMediaReads();
    this.invalidateNativeMedia();
  }

  private mediaFiles(): NativeMediaFileStore | undefined {
    this.syncNativeMediaScope();
    if (!this.downloadContext || !this.mediaClient()) return undefined;
    if (!this.nativeFileStore) {
      this.nativeFileStore = new NativeMediaFileStore(this.downloadContext.filesDir,
        (): BinaryMediaClient | undefined => this.mediaClient(), (): string => this.mediaScope());
    }
    return this.nativeFileStore;
  }

  // true 仅表示已受理；提交成功或失败经总线通知。每个结果绑定 token、目录、账号和会话代次。
  startDownload(url: string): boolean {
    if (this.audienceHost) return this.audienceCurrent() && this.audienceHost.startDownload(url);
    const target = NativeMediaAddress.parse(url);
    const store = this.mediaFiles();
    const client = this.mediaClient();
    if (!target || !store || !client || this.attachmentIntents.has(target.url)) return false;
    const scope = this.mediaScope();
    const token = ++this.attachmentSequence;
    this.attachmentIntents.set(target.url, token);
    const current = (): boolean => this.attachmentIntents.get(target.url) === token &&
      this.nativeFileStore === store && this.mediaScope() === scope && this.mediaClient() === client;
    store.save(target.url, true).then((path: string): void => {
      if (!current()) return;
      const fileName = path.substring(path.lastIndexOf('/') + 1);
      DownloadEventBus.notify({ success: true, fileName, filePath: path, message: '附件已下载' });
    }).catch((error: Error): void => {
      if (current()) DownloadEventBus.notify({ success: false, fileName: '', filePath: '',
        message: MediaSource.failureHint(error, '附件下载失败，请手动重试') });
    }).finally((): void => {
      if (this.attachmentIntents.get(target.url) === token) this.attachmentIntents.delete(target.url);
    });
    return true;
  }

  // 非 async 保持 Store 的同 URL Promise 去重；失败只由用户重试，不回退 Web 或系统网络。
  downloadMedia(url: string): Promise<string> {
    if (this.audienceHost && this.audienceCurrent()) return this.audienceHost.downloadMedia(url);
    const store = this.mediaFiles();
    return store ? store.save(url) : Promise.reject(new Error('原生媒体下载尚未就绪'));
  }

  // Readiness is the current native grant, never UI readiness or a retained Web document.
  canFetch(): boolean {
    if (this.audienceHost) return this.audienceCurrent();
    if (!CurrentSite.isLinuxDo || !AppConstants.HAS_ACTIVE_SITE) return false;
    return this.publicClient !== undefined || (this.nativeAccountReads !== undefined &&
      this.nativeReadScope === this.mediaScope() && this.nativeReadAuthority?.owns() === true);
  }

  startMessageBus(): void {
    if (this.messageBusSuspendedEpoch !== CurrentSite.epoch) this.currentNativeRealtime()?.startMessageBus();
  }

  suspendMessageBus(): void {
    this.messageBusSuspendedEpoch = CurrentSite.epoch;
    this.stopMessageBus();
  }

  // Only verified login/revalidation removes the suspension; foregrounding does not.
  resumeMessageBus(): void {
    this.messageBusSuspendedEpoch = -1;
  }

  stopMessageBus(): void {
    this.nativeRealtime?.stopMessageBus();
  }

  acquireTopic(topicId: number, position: number, owner: Object): () => void {
    const host = this.audienceHost ?? this;
    const stream = this.currentNativeRealtime();
    if (!stream) return (): void => {};
    let owners = host.topicLeases.get(topicId);
    if (!owners) {
      owners = new Map<Object, Object>();
      host.topicLeases.set(topicId, owners);
      stream.subscribeChannel(`/topic/${topicId}`, position);
    }
    const ticket = new Object();
    owners.set(owner, ticket);
    const lease = owners;
    return (): void => {
      if (host.topicLeases.get(topicId) !== lease || lease.get(owner) !== ticket) return;
      lease.delete(owner);
      if (lease.size > 0) return;
      host.topicLeases.delete(topicId);
      stream.unsubscribeChannel(`/topic/${topicId}`);
    };
  }

  subscribeTopicChannel(topicId: number, position: number): void {
    this.subscribeChannel(`/topic/${topicId}`, position);
  }

  unsubscribeTopicChannel(topicId: number): void {
    this.unsubscribeChannel(`/topic/${topicId}`);
  }

  subscribeChannel(channelName: string, position: number): void {
    this.currentNativeRealtime()?.subscribeChannel(channelName, position);
  }

  unsubscribeChannel(channelName: string): void {
    this.currentNativeRealtime()?.unsubscribeChannel(channelName);
  }

  getMessageBusClientId(): string {
    return this.currentNativeRealtime()?.getMessageBusClientId() ?? '';
  }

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

  private hostNotReadyFailure(verb: string, requestPath: string): NetworkResult<string> {
    logNetwork(`${verb} skipped: native client is not ready`);
    return {
      success: false,
      statusCode: 0,
      challengeState: ChallengeState.NONE,
      error: {
        code: NetworkErrorCode.NETWORK_FAILURE,
        message: '原生网络客户端尚未就绪。',
        requiresChallenge: false,
        failureKind: NetworkFailureKind.HOST_NOT_READY
      }
    };
  }

  private staleRequestFailure(): NetworkResult<string> {
    return unexpectedResponse<string>(0, ChallengeState.NONE, '请求所属会话已变化，请重试。',
      undefined, NetworkFailureKind.LOCAL_ABORT);
  }

  // The explicit method/path allowlist is final. Unknown routes never acquire a fallback transport.
  private routeNativeAccountRead(path: string, method: string,
    send: (client: ComposerClient) => Promise<NetworkResult<string>>): Promise<NetworkResult<string>> {
    if (this.audienceHost) return this.audienceCurrent() ? this.audienceHost.routeNativeAccountRead(path, method, send) :
      Promise.resolve(this.staleRequestFailure());
    if (!CurrentSite.isLinuxDo || !nativeRelativePath(path) || path.split('?')[0].indexOf('//') >= 0 ||
      !isNativeAccountRead(path, method) || this.publicClient) {
      return Promise.resolve(this.staleRequestFailure());
    }
    const native = this.nativeAccountReads;
    if (!native && !AppConstants.HAS_ACTIVE_SITE) return Promise.resolve(this.noActiveSiteFailure(method, path));
    return native ? this.executeNativeAccountRead(native, send) : Promise.resolve(this.hostNotReadyFailure(method, path));
  }

  private async executeNativeAccountRead(native: ComposerClient,
    send: (client: ComposerClient) => Promise<NetworkResult<string>>): Promise<NetworkResult<string>> {
    const scope = this.nativeReadScope;
    const generation = this.nativeReadGeneration;
    const epoch = CurrentSite.epoch;
    const session = SessionEventBus.getCurrentVersion();
    const isCurrent = (): boolean => !this.publicClient && this.nativeAccountReads === native &&
      this.nativeReadGeneration === generation && this.nativeReadScope === scope && scope === this.mediaScope() &&
      CurrentSite.isLinuxDo && AppConstants.HAS_ACTIVE_SITE && this.nativeReadAuthority?.owns() === true;
    if (!isCurrent()) return this.staleRequestFailure();
    try {
      const result = await send(native);
      if (!isCurrent()) {
        if (this.nativeRevokedReadGeneration !== generation || this.nativeAccountReads ||
          this.nativeRevokedReadScope !== this.mediaScope() ||
          epoch !== CurrentSite.epoch || session !== SessionEventBus.getCurrentVersion() ||
          !CurrentSite.isLinuxDo || !AppConstants.HAS_ACTIVE_SITE || result.success ||
          result.challengeState !== ChallengeState.NONE || result.error?.failureKind !== NetworkFailureKind.SESSION_EXPIRED ||
          (result.loggedOutByServer !== true && result.notLoggedIn !== true && result.statusCode !== 401)) {
          return this.staleRequestFailure();
        }
        const rejected = unexpectedResponse<string>(result.statusCode, ChallengeState.NONE, '论坛登录状态已失效。',
          undefined, NetworkFailureKind.SESSION_EXPIRED);
        rejected.loggedOutByServer = result.loggedOutByServer;
        rejected.notLoggedIn = result.notLoggedIn;
        return rejected;
      }
      return result;
    } catch (_) {
      if (!isCurrent()) return this.staleRequestFailure();
      return unexpectedResponse<string>(0, ChallengeState.NONE, '原生请求暂不可用。',
        undefined, NetworkFailureKind.TRANSPORT);
    }
  }

  async getJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    if (this.guestReadsClosed || !this.audienceCurrent()) return this.staleRequestFailure();
    const host = this.audienceHost ?? this;
    const client = host.publicClient;
    if (client) {
      if (!AppConstants.HAS_ACTIVE_SITE) return this.noActiveSiteFailure('GET', path);
      const epoch = CurrentSite.epoch;
      const session = SessionEventBus.getCurrentVersion();
      if (!CurrentSite.isLinuxDo) return this.staleRequestFailure();
      const result = await client.getJson(path, epoch, session, this.guestReads);
      if (this.guestReadsClosed || !this.audienceCurrent() || host.publicClient !== client ||
        epoch !== CurrentSite.epoch || session !== SessionEventBus.getCurrentVersion() ||
        !CurrentSite.isLinuxDo || !AppConstants.HAS_ACTIVE_SITE) {
        return this.staleRequestFailure();
      }
      return result;
    }
    return host.routeNativeAccountRead(path, 'GET',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.getJson(path, options));
  }

  // 原生媒体验证 MIME、magic、尺寸和当前归属后才返回 base64，不运行网页脚本。
  getImageBase64(target: string): Promise<ImageFetchResult> {
    if (this.audienceHost && this.audienceCurrent()) return this.audienceHost.getImageBase64(target);
    this.syncNativeMediaScope();
    if (!this.nativeImageStore) {
      this.nativeImageStore = new NativeMediaImageStore(
        (): BinaryMediaClient | undefined => this.mediaClient(), (): string => this.mediaScope());
    }
    return this.nativeImageStore.load(target);
  }

  postForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.routeNativeAccountRead(path, 'POST',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.postForm(path, body, options));
  }

  postJson(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.routeNativeAccountRead(path, 'POST',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.postJson(path, body, options));
  }

  putJson(path: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.routeNativeAccountRead(path, 'PUT',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.putJson(path, options));
  }

  putForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.routeNativeAccountRead(path, 'PUT',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.putForm(path, body, options));
  }

  deleteForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.routeNativeAccountRead(path, 'DELETE',
      (account: ComposerClient): Promise<NetworkResult<string>> => account.deleteForm(path, body, options));
  }

  // Multipart is submitted once using the same native authority/CSRF fences. Never queue for a Web document.
  uploadImage(base64: string, fileName: string, mimeType: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    if (this.audienceHost) return this.audienceCurrent() ? this.audienceHost.uploadImage(base64, fileName, mimeType, options) :
      Promise.resolve(this.staleRequestFailure());
    if (!CurrentSite.isLinuxDo || this.publicClient) return Promise.resolve(this.staleRequestFailure());
    const native = this.nativeAccountReads;
    if (!native && !AppConstants.HAS_ACTIVE_SITE) return Promise.resolve(this.noActiveSiteFailure('UPLOAD', '/uploads.json'));
    return native ? this.executeNativeAccountRead(native,
      (account: ComposerClient): Promise<NetworkResult<string>> => account.uploadImage(base64, fileName, mimeType, options)) :
      Promise.resolve(this.hostNotReadyFailure('UPLOAD', '/uploads.json'));
  }
}
