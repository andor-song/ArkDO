import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { WebAddress } from '../../services/content/WebAddress';
import { VisibleWebDns } from '../../platform/web/VisibleWebDns';
import { DohManager, WebEngineResult } from '../../services/network/DohManager';
import { friendlyWebLoadFailure } from '../../services/network/UserFacingError';
import { WebSessionManager } from '../../platform/web/WebSessionManager';

type CreditLoginTarget = 'credit' | 'connect';

/** 仅在用户主动登录/确认验证时挂载；没有取数桥、自动登录探测或后台 Cookie 轮询。 */
@Component
export struct CreditLoginView {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @Prop @Watch('onActiveChanged') active: boolean = true;
  @Prop @Watch('onTargetChanged') target: CreditLoginTarget = 'credit';
  @Prop verifying: boolean = false;
  @Prop verificationMessage: string = '';
  @Prop verificationDnsError: boolean = false;
  // 调用方核对账号归属；每次操作（含失败）都必须结束 Promise。
  onVerify: (header: string) => Promise<void> = async () => {};
  onCancel: () => void = () => {};
  onOpenDoh: () => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private alive: boolean = false;
  @State private webMountSequence: number = 0;
  private mountedTarget: CreditLoginTarget = 'credit';
  private cookiesRestricted: boolean = false;
  @State private attemptPending: boolean = false;
  @State private webReady: boolean = false;
  @State private addressHost: string = 'credit.linux.do';
  @State private progress: number = 0;
  @State private errorMessage: string = '';

  aboutToAppear(): void {
    if (this.target !== 'credit' && this.target !== 'connect') return;
    this.mountedTarget = this.target;
    this.resetNavigation();
    this.alive = true;
    if (this.active) this.prepareWeb();
  }

  aboutToDisappear(): void { this.release(); }

  private onActiveChanged(): void {
    if (!this.active) this.release();
  }

  private onTargetChanged(): void {
    // 一个挂载实例只绑定一个固定目标；切回也不能复活已释放的 Web。
    if (this.target !== this.mountedTarget) this.release();
  }

  private prepareWeb(): void {
    if (!this.alive || !this.active || this.target !== this.mountedTarget) return;
    const context = this.getUIContext().getHostContext() as common.Context;
    const result: WebEngineResult = DohManager.ensureWebEngine(context, new VisibleWebDns());
    if (result !== 'ok') {
      this.failWeb(result === 'engineError' ? '登录网页引擎启动失败，请重试。' :
        'DoH 配置未能应用，尚未打开登录网页。');
      return;
    }
    if (!this.cookiesRestricted) {
      this.cookiesRestricted = WebSessionManager.restrictThirdPartyCookies();
      if (!this.cookiesRestricted) {
        this.failWeb('登录网页隐私设置未能应用，请重试。');
        return;
      }
    }
    if (!this.webReady && !WebSessionManager.prepareVisibleSharedSession()) {
      this.failWeb('登录网页会话准备失败，请重试。');
      return;
    }
    this.errorMessage = '';
    if (this.webReady) {
      try { this.controller.refresh(); } catch (_) { this.failWeb('登录网页重载失败，请重试。'); }
    } else {
      this.webMountSequence++;
      this.webReady = true;
    }
  }

  private release(): void {
    this.alive = false;
    this.attemptPending = false;
    this.resetWeb();
  }

  private failWeb(detail: string): void {
    this.resetWeb();
    this.resetNavigation();
    this.errorMessage = detail;
  }

  private resetNavigation(): void {
    this.addressHost = this.mountedTarget === 'connect' ? 'connect.linux.do' : 'credit.linux.do';
    this.progress = 0;
  }

  private resetWeb(): void {
    this.webMountSequence++;
    this.attemptPending = false;
    if (this.webReady) {
      this.webReady = false;
      try { this.controller.stop(); } catch (_) { /* Web 可能已由 ArkUI 卸载。 */ }
    }
    if (this.cookiesRestricted) {
      this.cookiesRestricted = false;
      WebSessionManager.restoreCookieAccess();
    }
  }

  private cancel(): void {
    if (!this.alive) return;
    this.release();
    this.onCancel();
  }

  // 在按钮绑定时捕获网页代次，迟到的点击不能拿重试后的新文档去核对账号。
  private verifyAction(mount: number): () => Promise<void> {
    return (): Promise<void> => this.verify(mount);
  }

  private async verify(mount: number = this.webMountSequence): Promise<void> {
    if (!this.ownsWeb(mount) || this.verifying || this.attemptPending) return;
    this.attemptPending = true;
    try {
      const header: string | undefined = WebSessionManager.fetchCookieHeader(this.mountedTarget === 'connect' ?
        LinuxDoConstants.CONNECT_URL : LinuxDoConstants.CREDIT_BASE_URL + '/');
      if (!this.ownsWeb(mount)) return;
      if (header === undefined || header.trim().length === 0) {
        this.errorMessage = '暂时无法读取登录会话，请完成网页登录后再次点击验证账号。';
        return;
      }
      this.errorMessage = '';
      // 只在明确点击时交接固定目标同源 Cookie；原生访问层核对当前论坛账号归属。
      await this.onVerify(header);
    } catch (_) {
      if (this.ownsWeb(mount)) this.errorMessage = '账号验证未能完成，请再次点击验证账号重试。';
    } finally {
      if (this.ownsWeb(mount)) this.attemptPending = false;
    }
  }

  private allowNavigation(address: string): boolean {
    return !!WebAddress.absolute(address);
  }

  private canUseWeb(): boolean {
    return this.alive && this.active && this.webReady && this.target === this.mountedTarget;
  }

  private openDoh(): void {
    if (!this.alive || !this.active || this.target !== this.mountedTarget || this.verifying || this.attemptPending) return;
    if (this.errorMessage.length > 0 || this.verificationDnsError) this.onOpenDoh();
  }

  private ownsWeb(mount: number): boolean {
    return this.canUseWeb() && mount === this.webMountSequence;
  }

  private openNewWindow(event: OnWindowNewEvent): void {
    event.handler.setWebController(null);
    if (!this.canUseWeb() || !this.allowNavigation(event.targetUrl)) return;
    try { this.controller.loadUrl(event.targetUrl); } catch (_) { this.errorMessage = '登录网页跳转失败，请重试。'; }
  }

  build() {
    Column({ space: 10 }) {
      Text(`当前网页：${this.addressHost}`)
        .fontSize(12)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .width('100%')
      Text(this.mountedTarget === 'connect' ?
        '请在下方手动完成 Connect 登录 / 访问验证。完成后点击验证账号，仅绑定当前论坛账号的等级会话。' :
        '请在下方完成 Credit 登录。完成后点击验证账号，仅绑定当前论坛账号的积分会话。')
        .fontSize(13)
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
      if (this.errorMessage.length > 0) {
        Text(this.errorMessage).fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
        Row({ space: 12 }) {
          Button('重试连接').onClick(() => this.prepareWeb())
          Button('DoH 设置').enabled(!this.verifying && !this.attemptPending).onClick(() => this.openDoh())
        }
      }
      if (this.canUseWeb()) {
        if (this.progress < 100) {
          Progress({ value: this.progress, total: 100, type: ProgressType.Linear })
            .color(this.accent.color).width('100%').height(2)
        }
        this.LoginWeb(this.webMountSequence)
      } else {
        Blank().layoutWeight(1)
      }
      if (this.verificationMessage.length > 0) {
        Text(this.verificationMessage).fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
        if (this.verificationDnsError && this.errorMessage.length === 0) {
          Button('DoH 设置').enabled(!this.verifying && !this.attemptPending).onClick(() => this.openDoh())
        }
      }
      Button(this.verifying || this.attemptPending ? '正在核对当前账号…' : '我已完成登录，验证账号')
        .width('100%').backgroundColor(this.accent.color)
        .enabled(this.canUseWeb() && !this.verifying && !this.attemptPending)
        .onClick(this.verifyAction(this.webMountSequence))
      Button('取消登录').width('100%').onClick(() => this.cancel())
    }
    .width('100%').height('100%').padding(16)
    .backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private LoginWeb(mount: number) {
    Web({ src: this.mountedTarget === 'connect' ? LinuxDoConstants.CONNECT_URL : LinuxDoConstants.CREDIT_HOME_URL,
      controller: this.controller, incognitoMode: false })
      .javaScriptAccess(true).domStorageAccess(true).databaseAccess(true)
      .onlineImageAccess(true).imageAccess(true).fileAccess(false)
      .mixedMode(MixedMode.Compatible).multiWindowAccess(true)
      .onRenderExited(() => {
        if (this.ownsWeb(mount)) this.failWeb('登录网页已停止运行，请重试。');
      })
      .onOverrideUrlLoading((request: WebResourceRequest) =>
        !this.ownsWeb(mount) || !this.allowNavigation(request.getRequestUrl()))
      .onLoadIntercept((event: OnLoadInterceptEvent) =>
        !this.ownsWeb(mount) || (event.data.isMainFrame() && !this.allowNavigation(event.data.getRequestUrl())))
      .onWindowNew((event: OnWindowNewEvent) => {
        if (this.ownsWeb(mount)) this.openNewWindow(event);
      })
      .onProgressChange((event: OnProgressChangeEvent) => {
        if (this.ownsWeb(mount)) this.progress = event.newProgress;
      })
      .onPageBegin((event: OnPageBeginEvent) => {
        if (!this.ownsWeb(mount)) return;
        const address = WebAddress.absolute(event.url);
        if (address) this.addressHost = WebAddress.host(address);
        this.errorMessage = '';
        this.progress = 0;
      })
      .onPageEnd(() => { if (this.ownsWeb(mount)) this.progress = 100; })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        if (this.ownsWeb(mount) && event.request.isMainFrame()) {
          this.errorMessage = friendlyWebLoadFailure(event.error.getErrorCode());
        }
      })
      .width('100%').layoutWeight(1)
  }
}
