import { Log } from '../../services/logging/Log';
import { WebResourceDiagnostics } from '../../services/web/WebResourceDiagnostics';
import webview from '@ohos.web.webview';
import { common } from '@kit.AbilityKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { AUTH_COOKIE_NAME, WebSessionManager } from '../../platform/web/WebSessionManager';
import { cookieValueFromHeader } from '../../services/web/CookieProbe';
import { friendlyWebLoadFailure } from '../../services/network/UserFacingError';
import { VisibleWebDns } from '../../platform/web/VisibleWebDns';
import { DohManager, WebEngineResult } from '../../services/network/DohManager';
import { LoginKeyboardBridge } from '../../platform/web/LoginKeyboardBridge';
import { window } from '@kit.ArkUI';

const LOG_TAG: string = '[ArkDO][Login]';
// 收键盘这条链路的日志统一用这个标签(与 LoginKeyboardBridge 里的一致),便于一次 grep 全链路。
const KBD_TAG: string = '[ArkDO][LoginKbd]';
// 登录态轮询:Discourse SPA 登录成功走客户端路由跳转(pushState),不触发 onPageEnd,
// 单靠 URL 判定会漏检。改盯登录令牌 cookie `_t`(登出时无、登录后下发)兜住这条路径。
const LOGIN_POLL_INTERVAL_MS: number = 800;
// 只有首次打开登录地址的主文档 GET 可以在连接被重置时重试。
const MAIN_FRAME_RST_RETRY_MAX: number = 2;

interface LoginKeyboardDismissTarget {
  dismissKeyboard(reason: string): void;
}

// ArkWeb may retain the proxy after its Web is retired; never lend it a new mount.
class OwnedLoginKeyboardProxy implements LoginKeyboardDismissTarget {
  private readonly target: LoginKeyboardDismissTarget;
  private readonly ownsMount: () => boolean;

  constructor(target: LoginKeyboardDismissTarget, ownsMount: () => boolean) {
    this.target = target;
    this.ownsMount = ownsMount;
  }

  dismissKeyboard(reason: string): void {
    if (this.ownsMount()) this.target.dismissKeyboard(reason);
  }
}

@Component
export struct LoginPage {
  onClose: () => void = () => {};
  @Prop loginAttempt: number = 0;
  onLoginSuccess: (loginAttempt: number) => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('LoginPage');
  // 收键盘桥:登录页专用,只暴露一个「请收起软键盘」的方法。见 LoginKeyboardBridge 的注释。
  private keyboardBridge: LoginKeyboardBridge = new LoginKeyboardBridge();
  private winClass: window.Window | undefined = undefined;
  /**
   * 注入时机绑在「软键盘弹起」上,而不是 onPageEnd。
   *
   * 登录前面还有一个加载/中转页,onPageEnd 多半是给那个页面触发的,之后真正的表单是客户端路由
   * 出来的 —— 那时既不会再有 onPageEnd,先前注入的监听也早被新文档冲掉了。
   * 而键盘弹起意味着用户已经点进了表单里的输入框:此刻文档一定是最终那个,且可交互。
   *
   * 每次弹起都注入一遍:脚本自身有 __arkdoLoginKbdReady 标记挡重复,而标记随文档销毁自动失效,
   * 换了文档正好重新挂上,不需要我们跟踪页面状态。
   */
  private onAvoidAreaChange: (data: window.AvoidAreaOptions) => void = () => {};
  private initialDocument: boolean = true;
  private resetHistoryOnLoginCommit: boolean = false;
  private mainFrameRstRetryCount: number = 0;
  private loginPollTimer: number = -1;
  private sawEmptyAuthCookie: boolean = false;
  private hasSignaledLoginSuccess: boolean = false;
  private alive: boolean = false;
  private cookiesRestricted: boolean = false;
  // 连续两次失败的文案可能相同。按钮复用时也要按当前代次重新绑定点击回调。
  @State private webSetupSequence: number = 0;
  @State private hintSequence: number = 0;
  @State private webReady: boolean = false;
  @State private errorMessage: string = '';
  @State private networkHint: string = '';

  aboutToAppear(): void {
    this.alive = true;
    this.prepareWeb();
  }

  private prepareWeb(): void {
    if (!this.alive) return;
    const context = this.getUIContext().getHostContext() as common.Context;
    const result: WebEngineResult = DohManager.ensureWebEngine(context, new VisibleWebDns());
    if (result !== 'ok') {
      this.failWeb(result === 'engineError' ? '登录网页引擎启动失败，请重试。' :
        '网络解析配置未能应用，尚未打开登录网页。');
      return;
    }
    if (!this.cookiesRestricted) {
      this.cookiesRestricted = WebSessionManager.restrictThirdPartyCookies();
      if (!this.cookiesRestricted) {
        this.failWeb('登录网页隐私设置未能应用，请重试。');
        return;
      }
    }
    if (this.webReady) return;
    if (!WebSessionManager.prepareVisibleSharedSession()) {
      this.failWeb('登录网页会话准备失败，请重试。');
      return;
    }
    this.errorMessage = '';
    this.networkHint = '';
    this.hasSignaledLoginSuccess = false;
    this.initialDocument = true;
    this.mainFrameRstRetryCount = 0;
    this.sawEmptyAuthCookie = false;
    this.hasNewLoginCookie();
    const sequence: number = ++this.webSetupSequence;
    this.webReady = true;
    this.startLoginCookiePolling();
    if (!this.winClass) {
      window.getLastWindow(context).then((win: window.Window) => {
        if (!this.ownsWeb(sequence)) return;
        this.onAvoidAreaChange = (data: window.AvoidAreaOptions) => {
          if (!this.ownsWeb(sequence) || data.type !== window.AvoidAreaType.TYPE_KEYBOARD) return;
          if (this.getUIContext().px2vp(data.area.bottomRect.height) > 0) {
            this.initialDocument = false;
            this.injectKeyboardDismissScript();
          }
        };
        this.winClass = win;
        win.on('avoidAreaChange', this.onAvoidAreaChange);
      }).catch(() => {
        if (this.ownsWeb(sequence)) Log.i(`${KBD_TAG} listen keyboard failed`);
      });
    }
  }

  private failWeb(detail: string): void {
    this.releaseWeb();
    this.errorMessage = detail;
  }

  private releaseWeb(): void {
    this.webSetupSequence++;
    this.resetHistoryOnLoginCommit = false;
    this.networkHint = '';
    this.stopLoginCookiePolling();
    if (this.winClass) {
      try { this.winClass.off('avoidAreaChange', this.onAvoidAreaChange); } catch (_) {
        // 窗口可能已销毁。旧监听由代次拦截，不能中断后面的网页和隐私设置清理。
      }
      this.winClass = undefined;
    }
    if (this.webReady) {
      this.webReady = false;
      try { this.controller.stop(); } catch (_) { /* Web may already be detached. */ }
    }
    if (this.cookiesRestricted) {
      this.cookiesRestricted = false;
      WebSessionManager.restoreCookieAccess();
    }
  }

  private ownsWeb(mount: number): boolean {
    return this.alive && this.webReady && mount === this.webSetupSequence;
  }

  private retryAction(): () => void {
    const sequence = this.webSetupSequence;
    const hint = this.hintSequence;
    return (): void => {
      if (!this.alive || sequence !== this.webSetupSequence) return;
      if (!this.webReady) {
        this.prepareWeb();
      } else if (hint === this.hintSequence && !this.hasSignaledLoginSuccess && this.networkHint.length > 0) {
        this.hintSequence++;
        this.networkHint = '';
        this.resetHistoryOnLoginCommit = true;
        this.loadLoginDocument();
      }
    };
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.releaseWeb();
  }

  build() {
    Column() {
      Row() {
        Blank()
        Text('登录')
          .fontSize(20)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
        Blank()
      }
      .width('100%')
      .height(60)
      .padding({ left: 16, right: 16 })
      .backgroundColor($r('app.color.page_bg'))
      .border({
        width: { bottom: 1 },
        color: $r('app.color.border')
      })

      if (this.webReady) {
        if (this.networkHint.length > 0) {
          Column({ space: 6 }) {
            Text(`${this.networkHint}。重新打开会重置当前输入和验证进度。`)
              .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
            Button('重新打开').onClick(this.retryAction())
          }
          .width('100%').padding(12).backgroundColor($r('app.color.warn_soft_bg'))
        }
        this.LoginWeb(this.webSetupSequence)
      } else if (this.errorMessage.length > 0) {
        Column({ space: 16 }) {
          Text(this.errorMessage).fontColor($r('app.color.text_secondary'))
          Button('重试').onClick(this.retryAction())
        }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center).padding(24)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private LoginWeb(mount: number) {
    Web({ src: AppConstants.LOGIN_URL, controller: this.controller })
      .javaScriptProxy(this.createKeyboardProxy(mount))
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .onlineImageAccess(true)
      .imageAccess(true)
      .fileAccess(false)
      .mixedMode(MixedMode.Compatible)
      .cacheMode(CacheMode.Default)
      .onTouch(() => {
        if (this.ownsWeb(mount)) this.initialDocument = false;
      })
      .onRenderExited(() => {
        if (this.ownsWeb(mount)) this.failWeb('登录网页已停止运行，请重试。');
      })
      .onNavigationEntryCommitted((event: LoadCommittedDetails) => {
        if (!this.ownsWeb(mount) || !this.resetHistoryOnLoginCommit || !event.isMainFrame || event.isSameDocument) return;
        this.resetHistoryOnLoginCommit = false;
        // 手动重新打开登录页后，返回不应再次请求中断的旧地址。保留正常登录跳转的历史。
        if (event.url !== AppConstants.LOGIN_URL || this.hasSignaledLoginSuccess) return;
        try { this.controller.clearHistory(); } catch (_) { /* 清理失败不影响当前页。 */ }
      })
      .onPageBegin((event: OnPageBeginEvent) => {
        if (!this.ownsWeb(mount) || this.hasSignaledLoginSuccess) return;
        if (event.url !== AppConstants.LOGIN_URL) this.initialDocument = false;
        this.hintSequence++;
        this.networkHint = '';
        this.resourceDiagnostics.beginNavigation();
        Log.i(`${LOG_TAG} page begin`);
      })
      .onPageEnd((event: OnPageEndEvent) => {
        if (!this.ownsWeb(mount) || this.hasSignaledLoginSuccess) return;
        this.initialDocument = false;
        Log.i(`${LOG_TAG} page end`);
        WebSessionManager.saveCookies('LoginPage');
        if (AppConstants.HAS_ACTIVE_SITE && event.url.startsWith(`${AppConstants.BASE_URL}/`) && this.hasNewLoginCookie()) {
          this.signalLoginSuccess('pageEnd');
        }
      })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        if (this.ownsWeb(mount) && !this.hasSignaledLoginSuccess) this.handleLoadError(event);
      })
      .onResourceLoad((event: OnResourceLoadEvent) => {
        if (!this.ownsWeb(mount)) return;
        if (this.isChallengeResource(event.url)) this.initialDocument = false;
        const diagnostic: string = this.resourceDiagnostics.resource(event.url);
        if (diagnostic.length > 0) Log.i(diagnostic);
      })
      .onInterceptRequest((event: OnInterceptRequestEvent) => {
        if (!this.ownsWeb(mount)) return undefined;
        return this.interceptThirdPartyBlockers(event);
      })
      .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
        if (!this.ownsWeb(mount) || this.hasSignaledLoginSuccess) return;
        const url: string = this.safeRequestUrl(event.request);
        const statusCode: number = this.safeResponseCode(event.response);
        Log.i(`${LOG_TAG} http error status=${statusCode}`);
        // 验证由可见网页自行推进。旧通行证和验证资源的 401 都不能触发页面跳转。
        if (this.isChallengeResource(url)) {
          this.initialDocument = false;
          if (statusCode >= 500) this.networkHint = '验证资源加载失败，请检查网络';
        } else if (url === AppConstants.LOGIN_URL) {
          this.initialDocument = false;
        }
      })
      .width('100%')
      .layoutWeight(1)
  }

  private createKeyboardProxy(mount: number): JavaScriptProxy {
    const proxy: JavaScriptProxy = this.keyboardBridge.createProxy(this.controller);
    proxy.object = new OwnedLoginKeyboardProxy(proxy.object as LoginKeyboardDismissTarget, () => this.ownsWeb(mount));
    return proxy;
  }

  // 键盘还杵着时点「登录」,ArkUI 的键盘避让已把整个 sheet 顶上去,hCaptcha 的验证弹层
  // 按顶起后的视口定位,弹出来有一截落在可视区外被裁掉,用户没法完成验证。
  // 实测手动收起键盘再点登录一切正常,所以在点击那一刻把键盘收掉即可。
  private injectKeyboardDismissScript(): void {
    if (!this.alive || !this.webReady) return;
    const mount: number = this.webSetupSequence;
    // runJavaScript 可能同步抛(控制器未就绪等),不是所有失败都走 Promise 的 reject 分支。
    // 成败都不打扰用户:注入不上只是少了这层便利,登录本身照常可用,所以只留失败日志。
    try {
      this.controller.runJavaScript(LoginKeyboardBridge.script())
        .catch(() => {
          if (this.ownsWeb(mount)) Log.i(`${KBD_TAG} script inject rejected`);
        });
    } catch (error) {
      Log.i(`${KBD_TAG} script inject threw`);
    }
  }

  private isChallengeResource(url: string): boolean {
    return /^https:\/\/challenges\.cloudflare\.com(?::443)?(?:[\/?#]|$)/i.test(url);
  }

  // 只记住本次看见过空的登录态。读失败不算空，普通网页跳转也无法替代新凭据。
  private hasNewLoginCookie(): boolean {
    const header = WebSessionManager.fetchCookieHeader(AppConstants.BASE_URL);
    if (header === undefined) return false;
    if (!cookieValueFromHeader(header, AUTH_COOKIE_NAME)) {
      this.sawEmptyAuthCookie = true;
      return false;
    }
    return this.sawEmptyAuthCookie;
  }

  // 登录态 cookie 轮询:登录页开着期间每 800ms 查一次 `_t`;新出现即判登录成功。
  // Discourse SPA 登录成功不必然触发 onPageEnd,这是补齐检测的主路径。页面关闭/成功即停。
  private startLoginCookiePolling(): void {
    if (!this.alive || !this.webReady || this.loginPollTimer >= 0) {
      return;
    }
    const mount: number = this.webSetupSequence;
    this.loginPollTimer = setInterval(() => {
      if (!this.ownsWeb(mount) || this.hasSignaledLoginSuccess) return;
      if (this.hasNewLoginCookie()) {
        this.signalLoginSuccess('cookiePoll');
      }
    }, LOGIN_POLL_INTERVAL_MS);
  }

  private stopLoginCookiePolling(): void {
    if (this.loginPollTimer < 0) {
      return;
    }
    clearInterval(this.loginPollTimer);
    this.loginPollTimer = -1;
  }

  // 登录成功统一出口:单次守卫,停止轮询、落盘 cookie,再通知上层(关登录页 + 刷新会话)。
  private async signalLoginSuccess(source: string): Promise<void> {
    if (this.hasSignaledLoginSuccess) {
      return;
    }
    // ArkUI 可在落盘等待期间更新组件参数；回调和令牌都必须属于触发时的那次登录。
    const loginAttempt: number = this.loginAttempt;
    const onLoginSuccess: (loginAttempt: number) => void = this.onLoginSuccess;
    this.hasSignaledLoginSuccess = true;
    Log.i(`${LOG_TAG} login success signaled source=${source}`);
    this.stopLoginCookiePolling();
    await WebSessionManager.saveCookies('LoginPage');
    onLoginSuccess(loginAttempt);
  }

  // 拦截会让登录页卡住的第三方脚本:主要是 Google 三方登录(accounts.google.com/gsi/client)。
  // 返回 204 空响应,页面 script 立即完成,登录表单体不再被 60s 超时拖着渲染不出来。
  // 只拦这一个具体资源;其它一律放行(返回 undefined 让 Web 走默认)。
  private interceptThirdPartyBlockers(event: OnInterceptRequestEvent): WebResourceResponse | undefined {
    try {
      const url: string = this.safeRequestUrl(event.request);
      if (/^https:\/\/accounts\.google\.com(?::443)?\/gsi\/client(?:[?#]|$)/.test(url) &&
        event.request.isMainFrame() === false && event.request.getRequestMethod() === 'GET') {
        Log.i(`${LOG_TAG} intercept third-party script`);
        const response: WebResourceResponse = new WebResourceResponse();
        response.setResponseCode(204);
        response.setResponseData('');
        response.setResponseMimeType('text/javascript');
        response.setResponseEncoding('utf-8');
        return response;
      }
    } catch (err) {
      Log.i(`${LOG_TAG} intercept failed`);
    }
    return undefined;
  }

  private handleLoadError(event: OnErrorReceiveEvent): void {
    const url = this.safeRequestUrl(event.request);
    const code = this.safeErrorCode(event.error);
    let mainFrame = false;
    try { mainFrame = event.request.isMainFrame(); } catch (_) { /* 未知帧不能触发导航。 */ }
    try {
      const diagnostic = this.resourceDiagnostics.failure(url, mainFrame, code);
      if (diagnostic.length > 0) Log.i(diagnostic);
    } catch (_) { /* 日志失败不影响恢复操作。 */ }
    // ERR_ABORTED 常见于页面自行跳转，此时无需操作。
    if (code === -3 || code === 0) return;
    if (!mainFrame) {
      if (this.isChallengeResource(url)) {
        this.initialDocument = false;
        this.networkHint = '验证资源加载失败，请检查网络';
      }
      return;
    }
    this.resetHistoryOnLoginCommit = false;
    if (!this.initialDocument) {
      this.networkHint = friendlyWebLoadFailure(code);
      return;
    }
    if (code === -101 && url === AppConstants.LOGIN_URL && this.mainFrameRstRetryCount < MAIN_FRAME_RST_RETRY_MAX) {
      let isGet = false;
      try { isGet = event.request.getRequestMethod() === 'GET'; } catch (_) { /* 不确定时保留手动重试。 */ }
      if (isGet) {
        this.mainFrameRstRetryCount++;
        Log.i(`${LOG_TAG} main-frame RST retry #${this.mainFrameRstRetryCount}`);
        this.loadLoginDocument();
        return;
      }
    }
    this.failWeb(friendlyWebLoadFailure(code));
  }

  private loadLoginDocument(): void {
    try {
      this.controller.loadUrl(AppConstants.LOGIN_URL);
    } catch (_) {
      this.failWeb('登录网页无法打开，请重试。');
    }
  }

  private safeRequestUrl(request: WebResourceRequest): string {
    try {
      return request.getRequestUrl();
    } catch (error) {
      return '';
    }
  }

  private safeErrorCode(error: WebResourceError): number {
    try {
      return error.getErrorCode();
    } catch (err) {
      return 0;
    }
  }

  private safeResponseCode(response: WebResourceResponse): number {
    try {
      return response.getResponseCode();
    } catch (error) {
      return 0;
    }
  }

}
