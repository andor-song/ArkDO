import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import webview from '@ohos.web.webview';
import { common, OpenLinkOptions } from '@kit.AbilityKit';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { WebFlowVisibility, WebRouteParam } from '../../navigation/AppRoutes';
import { WebAddress } from '../../services/content/WebAddress';
import { VisibleWebDns } from '../../platform/web/VisibleWebDns';
import { DohManager, WebEngineResult } from '../../services/network/DohManager';
import { DohResolveMode } from '../../services/network/DohProfiles';
import { WebSessionManager } from '../../platform/web/WebSessionManager';
import { WebResourceDiagnostics } from '../../services/web/WebResourceDiagnostics';
import { friendlyWebLoadFailure } from '../../services/network/UserFacingError';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { immersiveTitleBarBottomOffset } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildStaticImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { FaIconView, getFaIcon } from '../components/FaIcon';

const LOG_TAG: string = '[ArkDO][WebViewPage]';

@Component
export struct WebViewPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  url: string = '';
  waitForShown: boolean = false;
  pageTitle: string = '';
  onBackReady: (handler: () => boolean) => void = () => {};
  onHiddenReady: (handler: () => void) => void = () => {};
  onShownReady: (handler: () => void) => void = () => {};
  onBack: () => void = () => {};
  onOpenDoh: () => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('WebViewPage');
  private readonly dnsOwner: Object = new Object();
  private temporaryDns: boolean = false;
  private alive: boolean = false;
  @State private webMountSequence: number = 0;
  private appeared: boolean = false;
  private rendererInterrupted: boolean = false;
  private cookiesRestricted: boolean = false;
  private privateSession: boolean = false;
  private initialAddress: string = '';
  private incognito: boolean = true;
  private failedAddress: string = '';
  @State private webReady: boolean = false;
  @State private currentAddress: string = '';
  @State private addressHost: string = '';
  @State private displayTitle: string = '';
  @State private progress: number = 0;
  @State private isLoading: boolean = false;
  @State private hasError: boolean = false;
  @State private errorDetail: string = '';
  @State private canTryAutomaticDns: boolean = false;

  aboutToAppear(): void {
    this.appeared = true;
    this.onBackReady(() => this.consumeBack());
    this.onHiddenReady(() => this.hideWeb());
    this.onShownReady(() => this.resumeWeb());
    if (!this.waitForShown) this.resumeWeb();
  }

  aboutToDisappear(): void {
    this.appeared = false;
    this.hideWeb();
  }

  private hideWeb(): void {
    this.alive = false;
    this.releaseWeb();
  }

  private resumeWeb(): void {
    if (!this.appeared || this.alive) return;
    this.alive = true;
    // 进程异常退出后，往返设置页不能自动重开刚才的网页。
    if (!this.rendererInterrupted) this.prepareWeb();
  }

  private releaseWeb(): void {
    this.webMountSequence++;
    const wasReady: boolean = this.webReady;
    const stoppedForDns: boolean = this.temporaryDns;
    this.webReady = false;
    this.isLoading = false;
    this.restoreDns();
    if (wasReady && !stoppedForDns) {
      try { this.controller.stop(); } catch (_) { /* The controller may already be detached. */ }
    }
    if (this.privateSession) {
      this.privateSession = false;
      WebSessionManager.endPrivateSession();
    }
    if (this.cookiesRestricted) {
      this.cookiesRestricted = false;
      WebSessionManager.restoreCookieAccess();
    }
  }

  private ownsWeb(mount: number): boolean {
    return this.alive && this.webReady && mount === this.webMountSequence;
  }

  // 菜单可能晚于页面隐藏、重新挂载或重定向才收到点击。只操作用户当时看到的地址。
  // 初始化失败时也需要能重试和返回，不能以 webReady 作为工具栏的前提。
  private pageAction(action: () => void): () => void {
    const mount = this.webMountSequence;
    const address = this.currentAddress;
    return (): void => {
      if (this.alive && mount === this.webMountSequence && address === this.currentAddress) action();
    };
  }

  private context(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  private prepareWeb(): boolean {
    if (!this.alive) return false;
    const address: string | undefined = WebAddress.absolute(this.url);
    if (!address) {
      this.failWeb('仅支持有效的 HTTP 或 HTTPS 链接。');
      return false;
    }
    if (!this.webReady) {
      // A failed re-entry must retain the validated target, not the last main-frame error.
      // The original route, never a redirect, chooses the storage partition.
      this.initialAddress = WebAddress.absolute(this.currentAddress) ?? address;
      this.updateAddress(this.initialAddress);
      this.displayTitle = this.pageTitle || this.addressHost;
      this.incognito = !WebAddress.isTrustedEcosystemHost(WebAddress.host(address));
      this.failedAddress = '';
    }
    const result: WebEngineResult = DohManager.ensureWebEngine(this.context(), new VisibleWebDns());
    if (result !== 'ok') {
      this.failWeb(result === 'engineError' ? '网页引擎启动失败，请重试。' :
        '网络解析配置未能应用。请检查 DoH 设置后重试。');
      return false;
    }
    if (!this.cookiesRestricted) {
      this.cookiesRestricted = WebSessionManager.restrictThirdPartyCookies();
      if (!this.cookiesRestricted) {
        this.failWeb('网页隐私设置未能应用，请重试。');
        return false;
      }
    }
    if (!this.incognito && !this.webReady && !WebSessionManager.prepareVisibleSharedSession()) {
      this.failWeb('网页会话准备失败，请重试。');
      return false;
    }
    if (this.incognito && !this.privateSession) {
      this.privateSession = WebSessionManager.beginPrivateSession();
      if (!this.privateSession) {
        this.failWeb('网页临时会话未能准备，请重试。');
        return false;
      }
    }
    this.hasError = false;
    this.rendererInterrupted = false;
    this.canTryAutomaticDns = false;
    this.errorDetail = '';
    this.progress = 0;
    this.isLoading = true;
    if (!this.webReady) this.webMountSequence++;
    this.webReady = true;
    return true;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // ArkWeb 没有可传给 HDS 的 Scroller，网页视口从标题栏下方开始，避免任意网页的
      // 首屏正文被覆盖；顶部按钮和背景材质仍完全由 HdsNavigation 负责。
      Column() {
        if (this.isLoading && this.progress < 100) {
          Progress({ value: this.progress, total: 100, type: ProgressType.Linear })
            .color(this.accent.color)
            .backgroundColor($r('app.color.border'))
            .width('100%')
            .height(2)
        }

        Stack() {
          if (this.webReady) {
            this.WebContent(this.webMountSequence)
          }

          if (this.hasError) {
            this.ErrorView()
          }
        }
        .layoutWeight(1)
        .width('100%')
      }
      .width('100%')
      .height('100%')
      .padding({ top: immersiveTitleBarBottomOffset(this.sysTopInset) })
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])

      this.WebTitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private WebContent(mount: number) {
    Web({ src: this.initialAddress, controller: this.controller, incognitoMode: this.incognito })
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .onlineImageAccess(true)
      .imageAccess(true)
      .fileAccess(false)
      .mixedMode(MixedMode.Compatible)
      .multiWindowAccess(true)
      .onOverrideUrlLoading((request: WebResourceRequest) =>
        !this.ownsWeb(mount) || !this.allowNavigation(request.getRequestUrl()))
      .onLoadIntercept((event: OnLoadInterceptEvent) =>
        !this.ownsWeb(mount) || (event.data.isMainFrame() && !this.allowNavigation(event.data.getRequestUrl())))
      .onWindowNew((event: OnWindowNewEvent) => {
        if (!this.ownsWeb(mount)) return;
        this.openNewWindow(event, mount);
      })
      .onNavigationEntryCommitted((event: LoadCommittedDetails) => {
        if (!this.ownsWeb(mount)) return;
        if (event.isMainFrame) this.updateAddress(event.url);
      })
      .cacheMode(CacheMode.Default)
      .width('100%')
      .height('100%')
      .onTitleReceive((event: OnTitleReceiveEvent) => {
        if (!this.ownsWeb(mount)) return;
        if (event.title.length > 0) {
          this.displayTitle = event.title;
        }
      })
      .onProgressChange((event: OnProgressChangeEvent) => {
        if (!this.ownsWeb(mount)) return;
        this.progress = event.newProgress;
      })
      // 新一轮导航开始:清掉上一次的错误页(重试成功时靠它把错误页揭掉)。
      .onPageBegin((event: OnPageBeginEvent) => {
        if (!this.ownsWeb(mount)) return;
        this.updateAddress(event.url);
        this.canTryAutomaticDns = false;
        this.resourceDiagnostics.beginNavigation();
        this.hasError = false;
        this.errorDetail = '';
        this.isLoading = true;
        this.progress = 0;
      })
      .onPageEnd(() => {
        if (!this.ownsWeb(mount)) return;
        this.isLoading = false;
        if (!this.incognito) WebSessionManager.saveCookies('WebViewPage');
      })
      .onRenderExited(() => {
        if (!this.ownsWeb(mount)) return;
        this.rendererInterrupted = true;
        this.displayTitle = this.addressHost;
        this.failWeb('网页已停止运行，请重试。');
      })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        if (!this.ownsWeb(mount)) return;
        try {
          const diagnostic: string = this.resourceDiagnostics.failure(
            event.request.getRequestUrl(), event.request.isMainFrame(), event.error.getErrorCode());
          if (diagnostic.length > 0) Log.i(diagnostic);
        } catch (_) {
          // 诊断是旁路,读取失败仍交给原有错误页处理。
        }
        this.handleErrorReceive(event);
      })
      .onResourceLoad((event: OnResourceLoadEvent) => {
        if (!this.ownsWeb(mount)) return;
        const diagnostic: string = this.resourceDiagnostics.resource(event.url);
        if (diagnostic.length > 0) Log.i(diagnostic);
      })
  }

  @Builder
  private WebTitleBarOverlay() {
    HdsNavigation() {
      Column()
        .width('100%')
        .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      // 通用页面背景在浅色模式为 #F2F3F5，避免标题栏叠在白底上后看起来接近纯白；
      // 暗色资源仍是项目统一的 #17191D。
      style: buildStaticImmersiveTitleBarStyle({
        staticBackgroundColor: $r('app.color.topic_detail_page_bg')
      }),
      content: {
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            // 返回属于整个目的地，即使连续两次未能挂载网页也要能退出。
            if (this.alive) this.handleBack();
          }
        },
        stackBuilder: () => {
          this.WebTitleContent();
        }
      }
    })
    .titleMode(HdsNavigationTitleMode.MINI)
    // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
    // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private WebTitleContent() {
    Row({ space: 4 }) {
      Blank().width(40).height(44)
      Column({ space: 2 }) {
        if (this.displayTitle.trim().length > 0 && this.displayTitle.trim().toLowerCase() !== this.addressHost) {
          Text(this.displayTitle)
            .fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.addressHost)
            .fontSize(12).fontColor($r('app.color.text_secondary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        } else {
          Text(this.addressHost)
            .fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start).justifyContent(FlexAlign.Center)
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_clockwise'))
          .fontSize(20).fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('刷新网页')
      .onClick(this.pageAction(() => this.reload()))
      Button({ type: ButtonType.Circle }) {
        FaIconView({ icon: getFaIcon('ellipsis-vertical'), color: $r('app.color.text_primary'), iconSize: 20 })
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('网页更多操作')
      .bindMenu([
        { value: '复制链接', action: this.pageAction(() => { this.copyLink(); }) },
        { value: '关闭网页', action: this.pageAction(() => { this.restoreDns(); this.onBack(); }) },
        { value: '用系统浏览器打开', action: this.pageAction(() => { this.openInBrowser(); }) }
      ])
    }
    .width('100%').height(56).padding({ left: 16, right: 12 })
  }

  @Builder
  private ErrorView() {
    Column() {
      SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
        .fontSize(44)
        .fontColor([$r('app.color.text_faint')])

      Text('无法打开此页面')
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .margin({ top: 14 })

      Text(this.errorDetail)
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 10 })
        .padding({ left: 24, right: 24 })

      Row({ space: 12 }) {
        Button('重试')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .height(40)
          .padding({ left: 28, right: 28 })
          .borderRadius(20)
          .onClick(this.pageAction(() => {
            this.reload();
          }))

        Button('DoH 设置')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.surface_muted'))
          .height(40)
          .padding({ left: 20, right: 20 })
          .borderRadius(20)
          .onClick(this.pageAction(() => {
            this.restoreDns();
            this.onOpenDoh();
          }))
      }
      .margin({ top: 22 })

      if (this.canTryAutomaticDns) {
        Button('本次临时借用自动解析重试')
          .fontSize(14)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.surface_muted'))
          .height(40)
          .margin({ top: 12 })
          .onClick(this.pageAction(() => this.tryAutomaticDns()))
      }
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.page_bg'))
  }

  private updateAddress(address: string): void {
    if (!WebAddress.absolute(address)) return;
    const host: string = WebAddress.host(address);
    if (host !== this.addressHost) this.displayTitle = host;
    this.currentAddress = address;
    this.addressHost = host;
  }

  private allowNavigation(address: string): boolean {
    return typeof address === 'string' && WebAddress.absolute(address) !== undefined;
  }

  private openNewWindow(event: OnWindowNewEvent, mount: number): void {
    const target = event.targetUrl;
    try {
      event.handler.setWebController(null);
    } catch (_) {
      Log.i(`${LOG_TAG} popup handler unavailable`);
      return;
    }
    if (this.ownsWeb(mount)) this.loadAddress(target);
  }

  private handleErrorReceive(event: OnErrorReceiveEvent): void {
    let code: number = 0;
    try {
      if (!event.request.isMainFrame()) return;
    } catch (_) {
      // Without a frame classification, do not replace a working page with a subresource error.
      return;
    }
    try {
      code = event.error.getErrorCode();
    } catch (_) {
      // A confirmed main-frame failure can still show the generic error.
    }
    let address: string = this.currentAddress;
    try {
      address = WebAddress.absolute(event.request.getRequestUrl()) ?? address;
    } catch (_) {
      // 部分引擎错误没有可读的请求 URL。
    }
    this.updateAddress(address);
    this.failedAddress = address;
    this.showLoadError(friendlyWebLoadFailure(code));
    this.canTryAutomaticDns = code === -105 && !this.temporaryDns &&
      !WebAddress.isForumHost(this.addressHost) && DohManager.canUseAutomaticForExternalPage(this.context());
    if (this.canTryAutomaticDns) this.errorDetail = '当前的论坛专用 DoH 严格模式无法解析此外站域名。';
    Log.i(`${LOG_TAG} main frame error host=${this.addressHost} code=${code}`);
  }

  private reload(): void {
    if (!this.alive) return;
    const alreadyMounted: boolean = this.webReady;
    const failed: string = this.hasError ? this.failedAddress : '';
    this.restoreDns();
    if (!this.prepareWeb()) return;
    if (!alreadyMounted) return;
    if (failed.length > 0) {
      this.loadAddress(failed);
      return;
    }
    try {
      this.controller.refresh();
    } catch (_) {
      this.loadAddress(this.currentAddress);
    }
  }

  private tryAutomaticDns(): void {
    if (!this.alive || !this.webReady || !this.canTryAutomaticDns ||
      !DohManager.canUseAutomaticForExternalPage(this.context())) return;
    if (!DohManager.applyTransientMode(this.context(), DohResolveMode.AUTO, this.dnsOwner)) {
      this.showLoadError('临时解析设置未能应用，请检查 DoH 设置。');
      return;
    }
    this.temporaryDns = true;
    this.canTryAutomaticDns = false;
    this.loadAddress(this.failedAddress);
  }

  private restoreDns(): void {
    if (!this.temporaryDns) return;
    this.temporaryDns = false;
    try {
      this.controller.stop();
    } catch (_) {
      Log.i(`${LOG_TAG} stop before DNS restore failed`);
    }
    DohManager.restoreTransientMode(this.context(), this.dnsOwner);
  }

  private loadAddress(address: string): void {
    if (!this.alive || !this.webReady || !this.allowNavigation(address)) return;
    const mount = this.webMountSequence;
    try {
      this.controller.loadUrl(address);
    } catch (_) {
      if (!this.ownsWeb(mount)) return;
      // 同步失败没有 onPageBegin。重试应打开目标链接，不能刷新上一份文档。
      this.updateAddress(address);
      this.failedAddress = address;
      this.showLoadError('网页未能开始加载，请重试。');
    }
  }

  private showLoadError(detail: string): void {
    this.isLoading = false;
    this.hasError = true;
    this.canTryAutomaticDns = false;
    this.errorDetail = detail;
  }

  private failWeb(detail: string): void {
    this.releaseWeb();
    this.showLoadError(detail);
  }

  private copyLink(): void {
    if (this.currentAddress.length > 0) this.copyToClipboard(this.currentAddress, '链接已复制');
  }

  private copyToClipboard(link: string, okMessage: string): void {
    const success = this.pageAction(() => this.showToast(okMessage));
    const failure = this.pageAction(() => this.showToast('复制失败'));
    try {
      const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, link);
      pasteboard.getSystemPasteboard().setData(data).then(success).catch((err: BusinessError) => {
        Log.i(`${LOG_TAG} copy link failed code=${err.code}`);
        failure();
      });
    } catch (_) {
      Log.i(`${LOG_TAG} copy link unavailable`);
      failure();
    }
  }

  private openInBrowser(): void {
    const link: string = this.currentAddress;
    if (!this.allowNavigation(link)) {
      this.showToast('当前页面地址无法用浏览器打开');
      return;
    }
    const fallback = this.pageAction(() => this.fallbackToCopy(link));
    this.restoreDns();
    try {
      const options: OpenLinkOptions = { appLinkingOnly: false };
      (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(link, options)
        .catch((err: BusinessError) => {
          Log.i(`${LOG_TAG} open link failed code=${err.code}`);
          fallback();
        });
    } catch (_) {
      Log.i(`${LOG_TAG} open link unavailable`);
      fallback();
    }
  }

  // 拉不起浏览器时的兜底:与其只报错,不如把链接塞进剪贴板,用户还能自己找地方粘。
  private fallbackToCopy(link: string): void {
    this.copyToClipboard(link, '未找到可用浏览器,链接已复制');
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  // 系统/侧滑返回优先在网页内回退一级;无历史时才退出本页。
  private handleBack(): void {
    if (!this.consumeBack()) {
      this.restoreDns();
      this.onBack();
    }
  }

  private consumeBack(): boolean {
    if (!this.alive || !this.webReady) return false;
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (error) {
      Log.i(`${LOG_TAG} accessBackward failed: ${JSON.stringify(error)}`);
    }
    return false;
  }

}

@Component
export struct WebDestination {
  param: WebRouteParam = { url: '', title: '' };
  onClose: () => void = () => {};
  onBackReady: (handler: () => boolean) => void = () => {};
  onOpenDoh: () => void = () => {};
  flow: WebFlowVisibility = new WebFlowVisibility();
  onConsumeOverlayBack: () => boolean = () => false;
  isTop: () => boolean = () => true;
  private visible: boolean = false;
  private webBack: () => boolean = () => false;
  private webHidden: () => void = () => {};
  private webShown: () => void = () => {};

  aboutToDisappear(): void {
    this.flow.hidden(this);
  }

  build() {
    NavDestination() {
      WebViewPage({
        waitForShown: true,
        url: this.param.url,
        pageTitle: this.param.title,
        onBackReady: (handler: () => boolean) => {
          this.webBack = handler;
          if (this.visible) this.onBackReady(handler);
        },
        onHiddenReady: (handler: () => void) => { this.webHidden = handler; },
        onShownReady: (handler: () => void) => {
          this.webShown = handler;
          if (this.visible && this.isTop()) handler();
        },
        onBack: () => { this.onClose(); },
        onOpenDoh: () => { this.onOpenDoh(); }
      })
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onBackPressed(() => this.onConsumeOverlayBack() || this.webBack())
    .onHidden(() => { this.flow.hidden(this); })
    .onShown(() => {
      if (!this.isTop()) return;
      this.flow.shown(this, (active: boolean): void => {
        this.visible = active && this.isTop();
        if (this.visible) {
          this.onBackReady(this.webBack);
          this.webShown();
        } else {
          this.webHidden();
        }
      });
    })
  }
}
