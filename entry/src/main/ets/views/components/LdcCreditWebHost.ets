import { Log } from '../../services/logging/Log';
import webview from '@ohos.web.webview';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { WebSessionManager } from '../../services/web/WebSessionManager';
import { WebResourceDiagnostics } from '../../services/web/WebResourceDiagnostics';

const LOG_TAG: string = '[ArkDO][LdcHost]';
// 就绪看门狗:主框架既没 onPageEnd 也没报错(慢速僵死连接)时兜底判失败,不让调用方干等到超时。
const BOOT_WATCHDOG_MS: number = 12000;

/**
 * credit.linux.do 的注入式 fetch 宿主。与 ArkWebHost 同构,只是换了源。
 *
 * 存在的理由:credit 的接口不回 CORS 头,只有「credit 同源文档」内的 fetch 能拿到数据;而 credit
 * 同样在 CF 后面,原生 http 请求过不了盾。故这里真加载一个 credit 文档(最轻的那个 JSON 接口,
 * 只为定 origin),再把 bridge 挂上去——之后所有 credit 请求都走注入 fetch,天然带 cookie、过盾。
 *
 * 满视口 + 近透明:被上层不透明 UI 完全遮挡,视觉无变化;但给 CF 挑战 JS 一个真实浏览器视口
 * (1×1 会被判机器人),非交互挑战才可能在此静默跑通。login=true 时改为完全可见且可交互,
 * 用于让用户就地完成 LinuxDO OAuth 授权。
 */
@Component
export struct LdcCreditWebHost {
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  // 可见交互模式:走登录流程时为 true(用户要能点授权按钮),取数时为 false(隐藏在底层)。
  @Prop interactive: boolean = false;
  // 首屏地址。默认是最轻的 JSON 接口(只为拿一个 credit 同源文档);登录流程改传站内页。
  // 与 navTarget 分工明确:本组件是新建的走 initialUrl,已挂载再要跳转才走 navTarget——
  // @Watch 对「创建时的初值」不触发,只靠 navTarget 会让新建即登录的那条路加载错页面。
  initialUrl: string = LinuxDoConstants.CREDIT_BOOTSTRAP_URL;
  // 导航目标。父组件改这个值即触发一次真实页面跳转(登录流程跳 credit 站内页);空串表示不跳。
  // Web 的 src 只在创建时生效,后续导航只能经 controller.loadUrl,故这里用 @Watch 转成一次调用。
  @Prop @Watch('onNavTargetChanged') navTarget: string = '';
  onReady: () => void = () => {};
  onLoadFailed: () => void = () => {};
  // 每次主框架加载完成都回调(含 OAuth 跳转落地),登录流程据此复查 cookie。
  onPageSettled: (url: string) => void = () => {};
  onPageStarted: () => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('LdcCreditWebHost');
  private hasNotifiedReady: boolean = false;
  private hasReportedFailure: boolean = false;
  private bootWatchdogTimer: number = -1;
  private controllerAttached: boolean = false;
  private active: boolean = false;
  private documentProbeSequence: number = 0;
  private hostDocumentUrl: string = '';
  private allowsOAuthRedirect: boolean = false;

  aboutToAppear(): void {
    webview.WebviewController.initializeWebEngine();
    WebSessionManager.configureCookieAccess('LdcCreditWebHost');
    this.active = true;
    this.bridge.setHostReloadHandler((): boolean => this.loadHostDocument(this.initialUrl));
    this.beginHostAttempt(this.initialUrl);
  }

  aboutToDisappear(): void {
    this.active = false;
    this.documentProbeSequence++;
    this.clearBootWatchdog();
    this.bridge.setHostReloadHandler(undefined);
    this.bridge.invalidateHostDocument();
    this.bridge.forceHostReady('creditDisappear');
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
        this.controllerAttached = true;
        WebSessionManager.applyUserAgent(this.controller, 'LdcCreditWebHost');
      })
      .onPageBegin(() => {
        this.resourceDiagnostics.beginNavigation();
        this.documentProbeSequence++;
        this.bridge.invalidateHostDocument();
        this.bridge.markHostReloading();
        this.hasNotifiedReady = false;
        this.startBootWatchdog();
        this.onPageStarted();
      })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        try {
          const diagnostic: string = this.resourceDiagnostics.failure(
            event.request.getRequestUrl(), event.request.isMainFrame(), event.error.getErrorCode());
          if (diagnostic.length > 0) Log.i(diagnostic);
        } catch (_) {
          // 诊断读取失败不能影响原有加载失败判定。
        }
        if (!event.request.isMainFrame()) {
          return;
        }
        Log.i(`${LOG_TAG} main frame error code=${event.error.getErrorCode()} info=${event.error.getErrorInfo()}`);
        this.reportLoadFailed('errorReceive');
      })
      .onResourceLoad((event: OnResourceLoadEvent) => {
        const diagnostic: string = this.resourceDiagnostics.resource(event.url);
        if (diagnostic.length > 0) Log.i(diagnostic);
      })
      .onPageEnd((event: OnPageEndEvent) => {
        this.verifyHostDocument(event.url);
      })
      .width('100%')
      .height('100%')
      .opacity(this.interactive ? 1 : 0.01)
      // 取数模式下压在页面底层:不吃触摸,免得挡住上层滚动/点击。登录模式必须可交互。
      .hitTestBehavior(this.interactive ? HitTestMode.Default : HitTestMode.None)
  }

  // 导航到 credit 站内页(登录流程用:让用户在真实页面里走完 LinuxDO OAuth)。
  private onNavTargetChanged(): void {
    if (this.navTarget.length > 0) this.loadHostDocument(this.navTarget);
  }

  private beginHostAttempt(url: string): void {
    // Cookie 轮询可能先收起登录 UI，当前 OAuth 导航仍需接受不带引导标记的最终回跳。
    this.allowsOAuthRedirect = this.interactive;
    this.documentProbeSequence++;
    this.hasNotifiedReady = false;
    this.bridge.invalidateHostDocument();
    this.bridge.markHostLoadIssued();
    const separator: string = url.indexOf('?') >= 0 ? '&' : '?';
    this.hostDocumentUrl = `${url}${separator}_arkdo_credit_host=${this.bridge.getHostGeneration()}`;
    this.startBootWatchdog();
  }

  private loadHostDocument(url: string): boolean {
    if (!this.active || !this.controllerAttached) return false;
    this.beginHostAttempt(url);
    this.onPageStarted();
    try {
      this.controller.loadUrl(this.hostDocumentUrl);
      return true;
    } catch (_) {
      this.reportLoadFailed('navigation');
      return false;
    }
  }

  private async verifyHostDocument(url: string): Promise<void> {
    if (!this.active) return;
    const probe: number = ++this.documentProbeSequence;
    const generation: number = this.bridge.getHostGeneration();
    const expected: string = JSON.stringify(this.hostDocumentUrl);
    // OAuth 的中间页可以跨源，但只有实际 credit 完整文档才可执行数据请求。
    // 隐藏的引导/重试同时要求当前导航标记，不能接受旧文档的迟到完成回调。
    const markerCheck: string = this.allowsOAuthRedirect ? 'true' :
      "actual.searchParams.get('_arkdo_credit_host')===expected.searchParams.get('_arkdo_credit_host')";
    const script: string = `(function(){try{const expected=new URL(${expected});` +
      `const actual=new URL(document.documentURI);return document.readyState==='complete' && ` +
      `actual.origin===expected.origin && location.origin===expected.origin && ${markerCheck};}catch(_){return false;}})()`;
    let result: string = '';
    try {
      result = await this.controller.runJavaScript(script);
    } catch (_) {
      // 继续由本次看门狗给出有界失败。
    }
    if (!this.active || probe !== this.documentProbeSequence || generation !== this.bridge.getHostGeneration()) return;
    if (result !== 'true') {
      this.onPageSettled(url);
      return;
    }
    this.clearBootWatchdog();
    WebSessionManager.saveCookies('LdcCreditWebHost');
    this.bridge.attachController(this.controller);
    this.bridge.markHostReady(generation);
    if (!this.hasNotifiedReady) {
      this.hasNotifiedReady = true;
      this.onReady();
    }
    this.onPageSettled(url);
  }

  private reportLoadFailed(reason: string): void {
    if (!this.active || this.hasReportedFailure) {
      return;
    }
    this.hasReportedFailure = true;
    this.hasNotifiedReady = false;
    this.documentProbeSequence++;
    this.bridge.invalidateHostDocument();
    this.clearBootWatchdog();
    Log.i(`${LOG_TAG} load failed reason=${reason}`);
    // 放行排队的注入 fetch,让它们快速失败暴露「加载失败/重试」,而不是悬住到超时。
    // 这条路上不会再有 onPageEnd 来销账,故无条件开闸。
    this.bridge.forceHostReady(reason);
    this.onLoadFailed();
  }

  private startBootWatchdog(): void {
    this.clearBootWatchdog();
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
