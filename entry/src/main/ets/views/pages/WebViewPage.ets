import { Log } from '../../services/logging/Log';
import webview from '@ohos.web.webview';
import { image } from '@kit.ImageKit';
import { common, OpenLinkOptions } from '@kit.AbilityKit';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { WebSessionManager } from '../../services/web/WebSessionManager';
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

// 通用 WebView 页:承载点击链接后打开的任意网页(外站或站内非帖子页)。
// 复用 App 全局 CookieManager(与 host webview 同源),站内链接可带登录态。
@Component
export struct WebViewPage {
  // 窗口常驻全屏布局:根列自行避让状态栏(padding 在带背景的根列上,背景填满状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  url: string = '';
  pageTitle: string = '';
  onBackReady: (handler: () => boolean) => void = () => {};
  onBack: () => void = () => {};
  // 引擎解析出页面 favicon 时回调。本页不关心它有什么用——是否留存由宿主决定
  // (「我的站点」拿去缓存成站点图标,随手点开的帖子外链则直接丢弃)。
  onFaviconReceived: (favicon: image.PixelMap) => void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('WebViewPage');
  @State private displayTitle: string = '';
  @State private progress: number = 0;
  @State private isLoading: boolean = true;
  // 主框架加载失败:盖一层错误页,否则用户面对的是一片白屏,只会以为 App 坏了。
  // 对「我的站点」尤其要紧——DoH 只治 DNS 污染,遇上 IP 封锁/TLS 阻断照样打不开。
  @State private hasError: boolean = false;
  @State private errorDetail: string = '';

  aboutToAppear(): void {
    this.onBackReady(() => this.consumeBack());
    webview.WebviewController.initializeWebEngine();
    // 第三道防线（组件层兜底）：即使上游路由漏过危险 scheme，Web 组件的 src 也绝不喂给引擎。
    // javascript:/data:/file: 等会被引擎当脚本/数据执行（javaScriptAccess 全开 + mixedMode All）。
    // src 置空让引擎停留在空白页；错误视图提示用户。upload:// 是 App 内部资源协议，也放行。
    if (!WebViewPage.isSafeSrc(this.url)) {
      Log.i(`${LOG_TAG} blocked unsafe src scheme=${this.safeSchemeLabel(this.url)}`);
      this.url = '';
      this.displayTitle = '不支持的链接';
      this.hasError = true;
      this.errorDetail = '仅支持 http/https 链接';
    } else {
      WebSessionManager.configureCookieAccess('WebViewPage');
      this.displayTitle = this.pageTitle.length > 0 ? this.pageTitle : this.hostOf(this.url);
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // ArkWeb 没有可传给 HDS 的 Scroller，网页视口从标题栏下方开始，避免任意网页的
      // 首屏正文被覆盖；顶部按钮和背景材质仍完全由 HdsNavigation 负责。
      Column() {
        if (this.isLoading && this.progress < 100) {
          Progress({ value: this.progress, total: 100, type: ProgressType.Linear })
            .color($r('app.color.brand'))
            .backgroundColor($r('app.color.border'))
            .width('100%')
            .height(2)
        }

        Stack() {
          Web({ src: this.url, controller: this.controller })
            .javaScriptAccess(true)
            .domStorageAccess(true)
            .databaseAccess(true)
            .onlineImageAccess(true)
            .imageAccess(true)
            .mixedMode(MixedMode.All)
            .cacheMode(CacheMode.Default)
            .width('100%')
            .height('100%')
            .onControllerAttached(() => {
              WebSessionManager.applyUserAgent(this.controller, 'WebViewPage');
            })
            .onTitleReceive((event: OnTitleReceiveEvent) => {
              // 仅当外部未指定标题时,用网页自身 title 兜底(避免覆盖 onebox 卡片带来的准确标题)。
              if (this.pageTitle.length === 0 && event && event.title && event.title.length > 0) {
                this.displayTitle = event.title;
              }
            })
            .onProgressChange((event: OnProgressChangeEvent) => {
              this.progress = event.newProgress;
            })
            // 引擎自己下载并解码的 favicon:走 ArkWeb 网络栈(吃 DoH)且不受 CORS 限制,
            // 是被污染站点唯一能拿到图标的路径。同一页面可能回调多次(多个 <link rel=icon>),后到覆盖先到。
            .onFaviconReceived((event: OnFaviconReceivedEvent) => {
              if (event && event.favicon) {
                this.onFaviconReceived(event.favicon);
              }
            })
            // 新一轮导航开始:清掉上一次的错误页(重试成功时靠它把错误页揭掉)。
            .onPageBegin(() => {
              this.resourceDiagnostics.beginNavigation();
              this.hasError = false;
              this.errorDetail = '';
              this.isLoading = true;
              this.progress = 0;
            })
            .onPageEnd(() => {
              this.isLoading = false;
              WebSessionManager.saveCookies('WebViewPage');
            })
            .onErrorReceive((event: OnErrorReceiveEvent) => {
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
              const diagnostic: string = this.resourceDiagnostics.resource(event.url);
              if (diagnostic.length > 0) Log.i(diagnostic);
            })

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
            this.handleBack();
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
        Text(this.displayTitle)
          .fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        Text(this.hostOf(this.currentUrl()))
          .fontSize(12).fontColor($r('app.color.text_secondary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start)
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_clockwise'))
          .fontSize(20).fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('刷新网页')
      .onClick(() => this.reload())
      Button({ type: ButtonType.Circle }) {
        FaIconView({ icon: getFaIcon('ellipsis-vertical'), color: $r('app.color.text_primary'), iconSize: 20 })
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('网页更多操作')
      .bindMenu([
        { value: '复制链接', action: () => { this.copyLink(); } },
        { value: '用浏览器打开', action: () => { this.openInBrowser(); } },
        { value: '关闭网页，返回 App', action: () => { this.onBack(); } }
      ])
    }
    .width('100%').height(56).padding({ left: 16, right: 12 })
  }

  // 加载失败盖在 Web 之上。除了报错,还要替用户回答"为什么打不开、现在能干什么":
  // DoH 治不了封锁,故给「用浏览器打开」当逃生口(有代理的浏览器还有机会)。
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

      Text(this.hostOf(this.currentUrl()))
        .fontSize(13)
        .fontColor($r('app.color.text_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ top: 4 })

      Text('可以重新加载，也可以用系统浏览器打开。')
        .fontSize(12)
        .fontColor($r('app.color.text_faint'))
        .textAlign(TextAlign.Center)
        .margin({ top: 12 })
        .padding({ left: 32, right: 32 })

      Row({ space: 12 }) {
        Button('重试')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor($r('app.color.ld_accent'))
          .height(40)
          .padding({ left: 28, right: 28 })
          .borderRadius(20)
          .onClick(() => {
            this.reload();
          })

        Button('用浏览器打开')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.surface_muted'))
          .height(40)
          .padding({ left: 20, right: 20 })
          .borderRadius(20)
          .onClick(() => {
            this.openInBrowser();
          })
      }
      .margin({ top: 22 })

      if (this.errorDetail.length > 0) {
        Text(this.errorDetail)
          .fontSize(11)
          .fontColor($r('app.color.text_faint'))
          .textAlign(TextAlign.Center)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 18 })
          .padding({ left: 32, right: 32 })
      }
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.page_bg'))
  }

  // 只认主框架错误:子资源(图片、统计脚本、第三方 CDN)失败在真实网页里太常见,
  // 拿它整页报错会把本来能用的页面误伤成错误页。
  private handleErrorReceive(event: OnErrorReceiveEvent): void {
    if (!event || !event.request || !event.request.isMainFrame()) {
      return;
    }
    this.isLoading = false;
    // 引擎给的是 ERR_NAME_NOT_RESOLVED 这类内部串:原文只进日志(排查要靠它),
    // 界面换成说清「下一步能做什么」的用户语言。错误码一并记,免得丢证据。
    const rawInfo: string = event.error ? event.error.getErrorInfo() : '';
    const errorCode: number = event.error ? event.error.getErrorCode() : 0;
    this.errorDetail = friendlyWebLoadFailure(errorCode);
    this.hasError = true;
    Log.i(`${LOG_TAG} main frame error host=${this.hostOf(this.currentUrl())} code=${errorCode} info=${rawInfo}`);
  }

  private reload(): void {
    this.hasError = false;
    this.errorDetail = '';
    this.isLoading = true;
    this.progress = 0;
    try {
      this.controller.refresh();
    } catch (error) {
      // 首次加载就失败时页面无历史可刷,退回按原 url 重新载入。
      Log.i(`${LOG_TAG} refresh failed, fallback to loadUrl: ${JSON.stringify(error)}`);
      try {
        this.controller.loadUrl(this.url);
      } catch (err) {
        Log.i(`${LOG_TAG} loadUrl failed: ${JSON.stringify(err)}`);
      }
    }
  }

  private copyLink(): void {
    this.copyToClipboard(this.currentUrl(), '链接已复制');
  }

  private copyToClipboard(link: string, okMessage: string): void {
    try {
      const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, link);
      pasteboard.getSystemPasteboard().setData(data).then(() => {
        this.showToast(okMessage);
      }).catch((err: BusinessError) => {
        Log.i(`${LOG_TAG} copy link failed code=${err.code}`);
        this.showToast('复制失败');
      });
    } catch (error) {
      Log.i(`${LOG_TAG} copy link threw: ${JSON.stringify(error)}`);
      this.showToast('复制失败');
    }
  }

  // 逃生口:DoH 治不了的封锁交给系统浏览器(用户那边可能有代理)。
  //
  // 走 openLink(API 12 起官方推荐的开链入口):它先试 App Linking(域名已被某 App 认领
  // 就直接进那个 App),没认领再按隐式 Want 交给浏览器。原先直接 startAbility 隐式 Want
  // 只有后半段。两条路在"设备上一个浏览器都没有"时都会失败——系统选择器会自己弹一句
  // 「暂无可用打开方式」(模拟器通常就没有浏览器),此时别让用户走进死胡同,把链接复制走。
  private openInBrowser(): void {
    const link: string = this.currentUrl();
    // 非 http(s) 地址(about:blank、data:、chrome-error:// 等)没有任何浏览器会认领,
    // 送进去只会换来一句「暂无可用打开方式」。加载失败时引擎给的就常是这类地址。
    if (!this.isBrowsableLink(link)) {
      Log.i(`${LOG_TAG} open in browser skipped, not a http(s) link=${link}`);
      this.showToast('当前页面地址无法用浏览器打开');
      return;
    }
    try {
      const options: OpenLinkOptions = { appLinkingOnly: false };
      (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(link, options)
        .catch((err: BusinessError) => {
          Log.i(`${LOG_TAG} open link failed code=${err.code} msg=${err.message}`);
          this.fallbackToCopy(link);
        });
    } catch (error) {
      Log.i(`${LOG_TAG} open link threw: ${JSON.stringify(error)}`);
      this.fallbackToCopy(link);
    }
  }

  // 拉不起浏览器时的兜底:与其只报错,不如把链接塞进剪贴板,用户还能自己找地方粘。
  private fallbackToCopy(link: string): void {
    this.copyToClipboard(link, '未找到可用浏览器,链接已复制');
  }

  private isBrowsableLink(link: string): boolean {
    const lower: string = link.toLowerCase();
    return lower.startsWith('http://') || lower.startsWith('https://');
  }

  // 当前地址:页面可能已经跳转过(OAuth 回跳尤其如此),复制/外开要以引擎的实际地址为准。
  // 引擎在加载失败时会给出 about:blank 之类的占位地址,那种情况退回外部传入的原始 url。
  private currentUrl(): string {
    try {
      const current: string = this.controller.getUrl();
      return this.isBrowsableLink(current) ? current : this.url;
    } catch (error) {
      return this.url;
    }
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  // 系统/侧滑返回优先在网页内回退一级;无历史时才退出本页。
  private handleBack(): void {
    if (!this.consumeBack()) this.onBack();
  }

  private consumeBack(): boolean {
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

  private hostOf(url: string): string {
    const match: RegExpMatchArray | null = url.match(/^https?:\/\/([^\/?#]+)/i);
    return match ? match[1] : url;
  }

  // 组件层最终校验：Web 组件的 src 只放行 http(s) 与 App 内部 upload://；空串（上游已拦）也放行。
  private static isSafeSrc(url: string): boolean {
    const lower: string = url.toLowerCase();
    return lower.length === 0
      || lower.startsWith('http://')
      || lower.startsWith('https://')
      || lower.startsWith('upload://');
  }

  // 用于日志的 scheme 标签：不打印完整 URL（可能带会话参数），只打印协议段。
  private safeSchemeLabel(url: string): string {
    const match: RegExpMatchArray | null = url.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    return match ? match[1] : 'none';
  }
}
