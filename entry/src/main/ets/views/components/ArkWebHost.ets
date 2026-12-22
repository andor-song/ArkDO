import { Log } from '../../services/logging/Log';
import webview from '@ohos.web.webview';
import { AppConstants } from '../../common/constants/AppConstants';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { AppStateEventBus } from '../../services/session/AppStateEventBus';
import { LOGGED_IN_STORAGE_KEY } from '../../services/session/LoginGate';
import { WebSessionManager } from '../../services/web/WebSessionManager';
import { WebResourceDiagnostics } from '../../services/web/WebResourceDiagnostics';
import { REALTIME_TOPICS_ENABLED_STORAGE_KEY } from '../../services/realtime/RealtimeTopicsPrefs';
import { CurrentSite } from '../../services/site/CurrentSite';
import { ForumProvider } from '../../services/site/ForumProvider';

const LOG_TAG: string = '[ArkDO][ArkWebHost]';
// 冷启动看门狗:宿主首屏在此时长内仍未就绪(onErrorReceive 也没抓到,例如慢速僵死连接),
// 兜底判失败并解锁 UI,让用户不必干等 DNS/连接超时(可长达 30s+)就能进设置开 DoH/代理自救。
const BOOT_WATCHDOG_MS: number = 12000;

@Component
export struct ArkWebHost {
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  onReady: () => void = () => {};
  // 宿主首屏加载失败(主框架网络错误/看门狗超时)时回调:通知外层解锁 UI 进入降级可导航态。
  onLoadFailed: () => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('ArkWebHost');
  private hasNotifiedReady: boolean = false;
  private activeHost: boolean = false;
  private isControllerReady: boolean = false;
  // 控制器是否已附着到 Web 组件。附着后即可安全 loadUrl 重载,无需等首屏加载完成——
  // 这是让"首屏失败后开 DoH 仍能重载"成立的关键(旧逻辑误等 isControllerReady 而永不重载)。
  private isControllerAttached: boolean = false;
  private hostDocumentUrl: string = '';
  private hostSiteEpoch: number = -1;
  private documentProbeSequence: number = 0;
  // 失败只上报一次,避免主框架多次 errorReceive / 看门狗叠加重复解锁。
  private hasReportedFailure: boolean = false;
  private bootWatchdogTimer: number = -1;
  private handledSessionVersion: number = SessionEventBus.getCurrentVersion();
  private unsubscribeSessionChanged?: () => void = undefined;
  private unsubscribeAppState?: () => void = undefined;
  // MessageBus 长轮询的运行条件 = (已登录 || 「首页新话题提醒」开) && 前台。
  //  - 登录用户默认需要它承载实时通知(/notification/<id>)；
  //  - 匿名用户仅在开了「首页新话题提醒」时用它承载首页提示条(/latest、/new)；
  //  - 后台一律停:省电,且与 NotificationService 的前台化轮询保持一致。
  // 任一条件翻转都经 @Watch / 前台订阅走 onMessageBusGateChanged 即时启停。
  @StorageProp(LOGGED_IN_STORAGE_KEY) @Watch('onMessageBusGateChanged')
  private isLoggedIn: boolean = false;
  @StorageProp(REALTIME_TOPICS_ENABLED_STORAGE_KEY) @Watch('onMessageBusGateChanged')
  private realtimeEnabled: boolean = false;
  // 前台标志。AppStateEventBus 默认前台,冷启动即真;后台切换经订阅更新并触发启停。
  private isForeground: boolean = AppStateEventBus.isForeground();

  aboutToAppear(): void {
    this.activeHost = true;
    // 计时锚点③:宿主 webview 开始初始化并加载 BASE_URL。到 onPageEnd 就绪之间即为桥初始化耗时。
    Log.i(`${LOG_TAG} stage=hostInitStart ts=${Date.now()}`);
    webview.WebviewController.initializeWebEngine();
    WebSessionManager.configureCookieAccess('ArkWebHost');
    if (!this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged = SessionEventBus.subscribe((version: number) => {
        this.reloadBaseUrl(version);
      });
    }
    // 前后台切换驱动 MessageBus 启停:回前台若满足条件则重注入(脚本幂等),切后台则停循环。
    if (!this.unsubscribeAppState) {
      this.unsubscribeAppState = AppStateEventBus.subscribe((isForeground: boolean) => {
        this.isForeground = isForeground;
        this.onMessageBusGateChanged();
      });
    }
    this.bridge.setHostReloadHandler((): boolean => this.loadHostDocument());
    this.beginHostAttempt();
  }

  aboutToDisappear(): void {
    this.activeHost = false;
    this.documentProbeSequence++;
    this.clearBootWatchdog();
    this.bridge.setHostReloadHandler(undefined);
    this.bridge.invalidateHostDocument();
    this.bridge.forceHostReady('hostDisposed');
    if (this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged();
      this.unsubscribeSessionChanged = undefined;
    }
    if (this.unsubscribeAppState) {
      this.unsubscribeAppState();
      this.unsubscribeAppState = undefined;
    }
  }

  // 运行条件的返回值。
  private shouldRunMessageBus(): boolean {
    return this.isDiscourseHost() && this.isControllerReady &&
      (this.isLoggedIn || this.realtimeEnabled) && this.isForeground;
  }

  private isDiscourseHost(): boolean {
    return this.activeHost && CurrentSite.isConfigured && ForumProvider.kind(CurrentSite.baseUrl) === 'discourse';
  }

  // 运行条件翻转(登录态/实时开关/前后台任一变化)：满足⇒注入长轮询(脚本幂等，controller 未就绪时
  // no-op，随后 onPageEnd 兜底)；不满足⇒取消在途长轮询与定时任务。
  private onMessageBusGateChanged(): void {
    if (this.shouldRunMessageBus()) {
      this.bridge.startMessageBus();
    } else {
      this.bridge.stopMessageBus();
    }
  }

  build() {
    Web({ src: this.hostDocumentUrl, controller: this.controller })
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .onlineImageAccess(true)
      .imageAccess(true)
      .mixedMode(MixedMode.All)
      .cacheMode(CacheMode.Default)
      .javaScriptProxy(this.bridge.createJavaScriptProxy(this.controller))
      .onControllerAttached(() => {
        if (!this.isDiscourseHost()) return;
        this.isControllerAttached = true;
        WebSessionManager.applyUserAgent(this.controller, 'ArkWebHost');
      })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        try {
          const diagnostic: string = this.resourceDiagnostics.failure(
            event.request.getRequestUrl(), event.request.isMainFrame(), event.error.getErrorCode());
          if (diagnostic.length > 0) Log.i(diagnostic);
        } catch (_) {
          // 诊断读取失败不能影响原有加载失败判定。
        }
        // 主框架网络错误(ERR_NAME_NOT_RESOLVED / ERR_CONNECTION_REFUSED / ERR_TIMED_OUT 等):
        // 每次尝试都可失败,包括此前已成功的宿主;子资源错误只诊断。
        const isMainFrame: boolean = event.request.isMainFrame();
        if (!isMainFrame) {
          return;
        }
        // 错误回调也可能属于被新 loadUrl 取消的上一轮。未知/重定向地址由看门狗兜底,
        // 不让它把当前尝试直接判失败。
        if (event.request.getRequestUrl() !== this.hostDocumentUrl) return;
        Log.i(`${LOG_TAG} main frame error code=${event.error.getErrorCode()} info=${event.error.getErrorInfo()}`);
        this.reportLoadFailed('errorReceive');
      })
      .onPageBegin(() => {
        if (!this.isDiscourseHost() || this.hostSiteEpoch !== CurrentSite.epoch) return;
        this.documentProbeSequence++;
        this.isControllerReady = false;
        this.bridge.invalidateHostDocument();
        this.bridge.markHostReloading();
        // 同一引导地址的页面自身重导航(例如挑战脚本)也要重新验证文档。
        if (this.hasNotifiedReady) {
          this.hasNotifiedReady = false;
          this.startBootWatchdog();
        }
        this.resourceDiagnostics.beginNavigation();
        // 计时锚点③.5:导航已提交(DNS+CF+首字节完成,开始收正文)。切分建连阶段与页面渲染阶段。
        if (!this.hasNotifiedReady) {
          Log.i(`${LOG_TAG} stage=hostPageBegin ts=${Date.now()}`);
        }
      })
      .onResourceLoad((event: OnResourceLoadEvent) => {
        const diagnostic: string = this.resourceDiagnostics.resource(event.url);
        if (diagnostic.length > 0) Log.i(diagnostic);
      })
      .onPageEnd(() => {
        this.verifyHostDocument();
      })
      // 满视口 + 近透明:host 在 Stack 底层被上层不透明 UI 完全遮挡,视觉无变化;但给 CF 挑战
      // JS 一个真实浏览器视口(1×1 会被判机器人),非交互挑战才可能在此静默跑通并种下 cf_clearance。
      .width('100%')
      .height('100%')
      .opacity(0.01)
  }

  private reloadBaseUrl(version: number): void {
    if (!this.isDiscourseHost()) return;
    if (version <= this.handledSessionVersion) {
      return;
    }

    // 只要控制器已附着即可 loadUrl 重载,不等首屏加载完成:否则首屏失败(不可达)后
    // isControllerReady 永为 false,用户开 DoH 触发的重载会被这里挡掉 → 帖子/登录态死活刷不回来,
    // 只能重启。改判 isControllerAttached 后,开 DoH 能真正重导航,新 DNS 立即生效。
    if (!this.isControllerAttached) {
      Log.i(`${LOG_TAG} session changed before controller attached version=${version}`);
      return;
    }

    this.handledSessionVersion = version;
    Log.i(`${LOG_TAG} reload base url for session version=${version}`);
    this.loadHostDocument();
  }

  private beginHostAttempt(): void {
    this.documentProbeSequence++;
    this.hasNotifiedReady = false;
    this.isControllerReady = false;
    this.hostSiteEpoch = CurrentSite.epoch;
    this.bridge.invalidateHostDocument();
    this.bridge.markHostLoadIssued();
    // 非凭据导航标记。不能只用 onPageEnd URL/次数:旧文档完成回调可在新 loadUrl 后到达。
    // query 强制实际导航(仅变 hash 会留在旧文档);引导端点忽略此查询参数。
    this.hostDocumentUrl = `${AppConstants.HOST_BOOTSTRAP_URL}?_arkdo_host=${this.hostSiteEpoch}-${this.bridge.getHostGeneration()}`;
    this.startBootWatchdog();
  }

  private loadHostDocument(): boolean {
    if (!this.isDiscourseHost() || !this.isControllerAttached) return false;
    this.beginHostAttempt();
    try {
      this.controller.loadUrl(this.hostDocumentUrl);
      return true;
    } catch (_) {
      this.reportLoadFailed('loadUrl');
      return false;
    }
  }

  private async verifyHostDocument(): Promise<void> {
    if (!this.isDiscourseHost() || this.hostSiteEpoch !== CurrentSite.epoch) return;
    const generation: number = this.bridge.getHostGeneration();
    const siteEpoch: number = this.hostSiteEpoch;
    const probe: number = ++this.documentProbeSequence;
    const expectedUrl: string = JSON.stringify(this.hostDocumentUrl);
    // 在真实文档中执行;网络错误页的 documentURI 为内核地址,即使 location 看似目标网址也拒绝。
    const script: string = `(function(){try{const expected=new URL(${expectedUrl});` +
      `const actual=new URL(document.documentURI);return document.readyState==='complete' && ` +
      `actual.origin===expected.origin && location.origin===expected.origin && ` +
      `actual.searchParams.get('_arkdo_host')===expected.searchParams.get('_arkdo_host');}catch(_){return false;}})()`;
    let result: string = '';
    try {
      result = await this.controller.runJavaScript(script);
    } catch (_) {
      // 暂不可执行时保留看门狗;不得因迟到探测失败破坏新导航。
    }
    if (!this.isDiscourseHost() || siteEpoch !== CurrentSite.epoch ||
      generation !== this.bridge.getHostGeneration() || probe !== this.documentProbeSequence) return;
    if (result !== 'true') {
      Log.i(`${LOG_TAG} stage=hostDocumentRejected generation=${generation}`);
      return;
    }
    Log.i(`${LOG_TAG} stage=hostPageEndReady generation=${generation} ts=${Date.now()}`);
    this.isControllerReady = true;
    this.clearBootWatchdog();
    WebSessionManager.saveCookies('ArkWebHost');
    this.bridge.attachController(this.controller);
    this.bridge.markHostReady(generation);
    if (this.shouldRunMessageBus()) this.bridge.startMessageBus();
    // 尚未处理的会话变更会开启另一轮加载,不能再把这一轮的 ready 通知给 UI。
    this.syncSessionVersion();
    if (generation !== this.bridge.getHostGeneration()) return;
    if (!this.hasNotifiedReady) {
      this.hasNotifiedReady = true;
      this.onReady();
    }
  }

  private syncSessionVersion(): void {
    this.reloadBaseUrl(SessionEventBus.getCurrentVersion());
  }

  // 每次尝试只报一次失败;释放等待者但撤销执行器,使其快速返回 HOST_NOT_READY。
  private reportLoadFailed(reason: string): void {
    if (!this.isDiscourseHost() || this.hostSiteEpoch !== CurrentSite.epoch) return;
    if (this.hasReportedFailure) {
      return;
    }
    this.hasReportedFailure = true;
    this.hasNotifiedReady = false;
    this.isControllerReady = false;
    this.documentProbeSequence++;
    this.clearBootWatchdog();
    Log.i(`${LOG_TAG} stage=hostLoadFailed reason=${reason} ts=${Date.now()}`);
    this.bridge.invalidateHostDocument();
    this.bridge.forceHostReady(reason);
    this.onLoadFailed();
  }

  private startBootWatchdog(): void {
    this.clearBootWatchdog();
    // 允许下一轮(如开 DoH 后的重载)重新判定,故重开看门狗时清掉失败一次性闸。
    this.hasReportedFailure = false;
    this.bootWatchdogTimer = setTimeout(() => {
      this.bootWatchdogTimer = -1;
      this.reportLoadFailed('watchdog');
    }, BOOT_WATCHDOG_MS);
  }

  private clearBootWatchdog(): void {
    if (this.bootWatchdogTimer >= 0) {
      clearTimeout(this.bootWatchdogTimer);
      this.bootWatchdogTimer = -1;
    }
  }
}
