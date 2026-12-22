import { SiteAccountRoute } from '../../services/site/reader/SiteAccountPagePolicy';
import webview from '@ohos.web.webview';
import { image } from '@kit.ImageKit';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { inputMethod } from '@kit.IMEKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { immersiveTitleBarBottomOffset, immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildStaticImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { NexusBlock, NexusFilter, NexusItem, NexusLink, NexusPage } from '../../services/site/nexus/NexusPage';
import { createNexusActionScript, createNexusMobileLayoutScript, createNexusPageScript } from '../../services/site/nexus/NexusPageScript';
import { NexusReaderSession } from '../../services/site/nexus/NexusReaderSession';
import { NexusSitePolicy } from '../../services/site/nexus/NexusSitePolicy';
import { DiscuzSitePolicy } from '../../services/site/discuz/DiscuzSitePolicy';
import { createDiscuzPageScript, createDiscuzMobileLayoutScript } from '../../services/site/discuz/DiscuzPageScript';
import { NexusDownloadEvent, NexusDownloadSession } from '../../services/site/nexus/NexusDownloadSession';
import { createNexusDownloadLinkScript, NexusDownloadLink } from '../../services/site/nexus/NexusDownloadLink';
import { DownloadService } from '../../services/content/DownloadService';
import { ImageShareService } from '../../services/content/ImageShareService';
import { WebSessionManager } from '../../services/web/WebSessionManager';
import { Log } from '../../services/logging/Log';
import { showToast as promptToast } from '../../common/utils/Toast';
import { FaIconView, getFaIcon } from '../components/FaIcon';
import { ViewerImage } from '../components/ImageViewer';
import { NexusImage } from '../components/NexusImage';
import { SiteLibraryPrefs } from '../../services/site/reader/SiteLibraryPrefs';
import { BOTTOM_TAB_BAR_HEIGHT, CARD_RADIUS, CARD_PADDING, PAGE_MARGIN } from '../../common/theme/Metrics';
import { SiteLibraryPage } from './SiteLibraryPage';
import { createSiteAccountScript } from '../../services/site/reader/SiteAccountScript';
import { SiteAccountSnapshot, SiteAccountStore } from '../../services/site/reader/SiteAccountStore';
import { READING_BODY_FONT_SIZE_KEY, READING_LINE_HEIGHT_RATIO_KEY, READING_FONT_SIZE_DEFAULT,
  READING_LINE_HEIGHT_RATIO_DEFAULT, clampReadingFontSize, readingBodyLineHeight, readingHeadingFontSize,
  readingHeadingLineHeight, readingInlineCodeFontSize } from '../../common/theme/ReadingFontSizePrefs';
import { TOPIC_LIST_TITLE_FONT_SIZE_KEY, TOPIC_LIST_TITLE_FONT_WEIGHT_KEY, TOPIC_LIST_LINE_HEIGHT_RATIO_KEY,
  TOPIC_LIST_ROW_PADDING_KEY, TOPIC_LIST_AVATAR_SIZE_KEY, TITLE_FONT_SIZE_DEFAULT, TITLE_FONT_WEIGHT_DEFAULT,
  LINE_HEIGHT_RATIO_DEFAULT, ROW_PADDING_DEFAULT, AVATAR_SIZE_DEFAULT, clampTitleFontSize, normalizeTitleFontWeight,
  titleLineHeight, secondaryFontSize, clampRowPadding, clampAvatarSize } from '../../common/theme/TopicListStylePrefs';

interface ReaderTextMetrics { fontSize: number; lineHeight: number; }
interface ReaderListMetrics extends ReaderTextMetrics { secondarySize: number; fontWeight: number; padding: number; iconSize: number; }

interface ReaderExtractionRequest {
  token: number;
  serial: number;
  url: string;
  pageEnded: boolean;
  queuedFinal: boolean;
  timer: number;
}

interface NexusActionResult {
  found: boolean;
  url: string;
}

interface ReaderPostSection {
  header: string;
  blocks: NexusBlock[];
}

@Component
export struct NexusSitePage {
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(READING_BODY_FONT_SIZE_KEY) private readingBodySize: number = READING_FONT_SIZE_DEFAULT;
  @StorageProp(READING_LINE_HEIGHT_RATIO_KEY) private readingLineRatio: number = READING_LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private listTitleSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_WEIGHT_KEY) private listTitleWeight: number = TITLE_FONT_WEIGHT_DEFAULT;
  @StorageProp(TOPIC_LIST_LINE_HEIGHT_RATIO_KEY) private listLineRatio: number = LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_ROW_PADDING_KEY) private listRowPadding: number = ROW_PADDING_DEFAULT;
  @StorageProp(TOPIC_LIST_AVATAR_SIZE_KEY) private listAvatarSize: number = AVATAR_SIZE_DEFAULT;
  url: string = 'https://www.tangpt.top/';
  @Prop pageTitle: string = 'TangPT';
  primaryRoot: boolean = false;
  embedded: boolean = false;
  nativeActions: boolean = false;
  accountFlow: boolean = false;
  canReadAccount: () => boolean = () => true;
  onAccountComplete: () => void = () => {};
  onOpenAccountPage?: () => void = undefined;
  onOpenAccountSection: (route: SiteAccountRoute) => void = () => {};
  onOpenReader?: (url: string) => void = undefined;
  onOpenSettings: () => void = () => {};
  onOpenLibrary: () => void = () => {};
  onOpenDrafts: () => void = () => {};
  onOpenSearch: () => void = () => {};
  onCompose: (url: string, title: string) => void = () => {};
  onNavigateReady: (handler: (url: string) => void) => void = () => {};
  onAccountReady: (handler: () => void) => void = () => {};
  onBackReady: (handler: () => boolean) => void = () => {};
  onReloadReady: (handler: () => void) => void = () => {};
  onBack: () => void = () => {};
  onConsumeBack: () => boolean = () => false;
  onFaviconReceived: (favicon: image.PixelMap) => void = () => {};
  onOpenLink: (url: string) => void = () => {};
  onOpenImages: (images: ViewerImage[], startIndex: number) => void = () => {};

  private controller: webview.WebviewController = new webview.WebviewController();
  private session: NexusReaderSession = new NexusReaderSession('https://www.tangpt.top/');
  private scroller: Scroller = new Scroller();
  private active: boolean = false;
  private loadTimer: number = -1;
  private documentTimer: number = -1;
  private earlyProgressStage: number = 0;
  private extractionSerial: number = 0;
  private extractionRequest?: ReaderExtractionRequest = undefined;
  private documentEnded: boolean = false;
  private acceptedExtractionSerial: number = 0;
  private invalidExtractionSerial: number = 0;
  private finalExtractionComplete: boolean = false;
  private finalExtractionRetries: number = 0;
  private pendingDocumentUrl: string = '';
  private terminalDocumentError: boolean = false;
  private downloads?: NexusDownloadSession = undefined;
  private downloadReady: boolean = false;
  private pendingDownloadUrl: string = '';
  private downloadTimer: number = -1;
  private downloadSerial: number = 0;
  private pendingEditorFocus: boolean = false;
  private accountCompleted: boolean = false;
  private bookmarkSaving: boolean = false;
  private scrollPositions: Map<string, number> = new Map<string, number>();
  private pendingScrollOffset: number = -1;
  private progressUrl: string = '';
  private restoreTimer: number = -1;
  private restoreInProgress: boolean = false;
  private restoreLayoutRevision: number = -1;
  private userTouchedReader: boolean = false;
  private forceTopPosition: boolean = false;
  @State private resumeOffset: number = 0;
  @State private page?: NexusPage = undefined;
  @State private pageRenderRevision: number = 0;
  @State private loading: boolean = true;
  @State private refreshing: boolean = false;
  @State private failureTitle: string = '';
  @State private failureDetail: string = '';
  @State private canNavigateBack: boolean = false;
  @State private isBookmarked: boolean = false;
  @State private webMode: boolean = false;
  @State private webFallback: boolean = false;
  @State private interactiveWeb: boolean = false;
  @State private searchText: string = '';
  @State private downloadEvent?: NexusDownloadEvent = undefined;
  @State private savingDownload: boolean = false;
  @State private copyingDownloadLink: boolean = false;
  @State private libraryActive: boolean = false;

  aboutToAppear(): void {
    this.onNavigateReady((url: string) => this.navigateTo(url));
    this.onAccountReady(() => this.openAccount());
    this.onBackReady(() => this.consumeBack());
    this.onReloadReady(() => this.refresh());
    this.active = true;
    if (this.primaryRoot) SiteAccountStore.reset(this.url);
    this.session = new NexusReaderSession(this.url);
    this.resetDocumentFailure(this.url);
    this.searchText = NexusSitePolicy.searchQuery(this.url);
    this.webMode = this.accountFlow;
    this.webFallback = false;
    this.interactiveWeb = false;
    webview.WebviewController.initializeWebEngine();
    WebSessionManager.configureCookieAccess('NexusSitePage');
    this.startLoadWatchdog();
  }

  aboutToDisappear(): void {
    this.rememberReadingPosition();
    this.cancelReadingRestore();
    this.active = false;
    this.refreshing = false;
    this.session.dispose();
    this.clearLoadWatchdog();
    this.clearExtractionRequest();
    this.clearDownloadIntent();
    this.downloads?.dispose();
  }

  build() {
    if (this.primaryRoot || this.embedded) {
      this.ReaderContent()
    } else {
      NavDestination() {
        this.ReaderContent()
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg_gray'))
      .onBackPressed(() => this.consumeBack())
    }
  }

  @Builder
  private ReaderContent() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        Web({ src: this.url, controller: this.controller })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .databaseAccess(true)
          .onlineImageAccess(true)
          .imageAccess(true)
          .mixedMode(MixedMode.All)
          .cacheMode(CacheMode.Default)
          .onControllerAttached(() => {
            WebSessionManager.applyUserAgent(this.controller, 'NexusSitePage');
            this.attachDownloads();
          })
          .onFaviconReceived((event: OnFaviconReceivedEvent) => {
            if (event && event.favicon) this.onFaviconReceived(event.favicon);
          })
          .onLoadIntercept((event: OnLoadInterceptEvent) => {
            return this.interceptNavigation(event);
          })
          .onPageBegin((event: OnPageBeginEvent) => {
            if (!this.active || (event && NexusSitePolicy.isDownloadUrl(event.url))) return;
            if (this.terminalDocumentError && !this.webMode) return;
            if (!event || !this.matchesPendingDocument(event.url)) return;
            this.clearDownloadIntent();
            this.session.invalidate();
            // 保留本次请求的起点，直到最终文档已解析；pageBegin 时控制器仍可能指向旧文档。
            this.resetDocumentFailure(this.pendingDocumentUrl || event.url);
            this.loading = true;
            this.earlyProgressStage = 0;
            this.startLoadWatchdog();
          })
          .onProgressChange((event: OnProgressChangeEvent) => {
            if (!event || !this.active || !this.loading || (!this.accountFlow && (this.webMode || this.webFallback || this.interactiveWeb))) return;
            let url: string = '';
            try { url = this.controller.getUrl(); } catch (_) { return; }
            if (!this.supportsUrl(url)) return;
            const stage: number = event.newProgress >= 70 ? 2 : (event.newProgress >= 35 ? 1 : 0);
            if (stage > this.earlyProgressStage) {
              this.earlyProgressStage = stage;
              this.onDocumentReady(url, false);
            }
          })
          .onPageEnd((event: OnPageEndEvent) => {
            webview.WebCookieManager.saveCookieAsync().catch(() => {});
            this.onDocumentReady(event.url);
            if (this.pendingEditorFocus && NexusSitePolicy.isEditorUrl(event.url)) {
              this.pendingEditorFocus = false;
              this.controller.runJavaScript(createNexusActionScript('reply')).catch(() => {});
            }
          })
          .onPageVisible((event: OnPageVisibleEvent) => {
            if (event && event.url && this.loading && (this.accountFlow || (!this.webMode && !this.webFallback && !this.interactiveWeb))) {
              this.onDocumentReady(event.url, false);
            }
          })
          .onErrorReceive((event: OnErrorReceiveEvent) => {
            this.onMainFrameError(event);
          })
          .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
            this.onMainFrameHttpError(event);
          })
          .width('100%')
          .height('100%')
          .opacity(this.isWebContentVisible() ? 1 : 0.01)
          .hitTestBehavior(this.isWebContentVisible() ? HitTestMode.Default : HitTestMode.None)
      }
      .width('100%')
      .height('100%')
      .padding({ top: immersiveTitleBarBottomOffset(this.sysTopInset), bottom: this.sysBottomInset })
      .accessibilityLevel(this.isWebContentVisible() ? 'auto' : 'no-hide-descendants')

      if (!this.webMode && !this.webFallback && !this.interactiveWeb) {
        this.NativeContent()
      }
      if (this.libraryActive) {
        SiteLibraryPage({
          primaryRoot: true, baseUrl: this.url, siteName: this.siteLabel(),
          onBack: () => { this.libraryActive = false; },
          onOpenSettings: () => { this.pauseReading(); this.onOpenSettings(); },
          onOpenDrafts: () => { this.pauseReading(); this.onOpenDrafts(); },
          onOpenAccount: () => this.openAccount(),
          onOpenAccountSection: (route: SiteAccountRoute) => { this.pauseReading(); this.onOpenAccountSection(route); },
          onRefreshAccount: () => { this.refresh(); promptToast(this.getUIContext(), '正在刷新账号状态'); },
          onOpenPage: (url: string) => {
            if (this.onOpenReader) { this.pauseReading(); this.onOpenReader(url); }
            else { this.libraryActive = false; this.navigateTo(url); }
          }
        })
      }

      if (!this.libraryActive) this.TitleBarOverlay()
      if (this.primaryRoot && (this.libraryActive || (!this.webMode && !this.interactiveWeb && !this.canNavigateBack))) {
        this.BottomNavigation()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private NativeContent() {
    Refresh({ refreshing: this.refreshing, promptText: '刷新中' }) {
      Scroll(this.scroller) {
        Column({ space: 12 }) {
          if (this.loading && !this.refreshing) {
            Row({ space: 8 }) {
              LoadingProgress().width(18).height(18).color($r('app.color.ld_accent'))
              Text('正在加载…').fontSize(13).fontColor($r('app.color.text_secondary'))
            }.width('100%').justifyContent(FlexAlign.Center).padding({ top: 8, bottom: 8 })
          }
          if (!this.loading && this.failureTitle.length > 0 && this.hasReadablePage()) {
            Row({ space: 8 }) {
              Text(`${this.failureTitle}，当前仍显示上次内容`).fontSize(13).lineHeight(20)
                .fontColor($r('app.color.text_secondary')).layoutWeight(1)
              Button('重试').fontSize(13).height(40).backgroundColor(Color.Transparent)
                .fontColor($r('app.color.ld_accent')).onClick(() => this.refresh())
            }.width('100%').padding(12).backgroundColor($r('app.color.surface_card')).borderRadius(CARD_RADIUS)
          }
          if (!this.primaryRoot && !this.nativeActions) this.SiteNavigation()
          if (this.resumeOffset > 0 && this.page?.kind === 'detail' && !this.loading) {
            Row({ space: 8 }) {
              Text('上次读到这里').fontSize(13).fontColor($r('app.color.text_secondary')).layoutWeight(1)
              Button('继续阅读').fontSize(13).height(40).backgroundColor(Color.Transparent)
                .fontColor($r('app.color.ld_accent')).onClick(() => this.resumeReading())
              Button('从头阅读').fontSize(13).height(40).backgroundColor(Color.Transparent)
                .fontColor($r('app.color.text_secondary')).onClick(() => this.startReadingFromTop())
            }.width('100%').padding(8).backgroundColor($r('app.color.surface_card')).borderRadius(CARD_RADIUS)
          }
          if (this.page?.url.includes('/torrents.php') || (!this.isDiscuz() && this.page?.kind === 'listing' && this.page.url.includes('action=viewforum'))) {
            this.SearchBar()
          }
          ForEach(this.downloadEvent === undefined ? [] : [this.downloadEvent], (event: NexusDownloadEvent) => {
            this.DownloadStatus(event)
          }, (event: NexusDownloadEvent) => JSON.stringify(event))
          // 按值传入的 Builder 和内部 ForEach 会保留旧参数。只在投影内容变化时重建，
          // 相同 DOM 探测复用图片；外层 Scroll/Refresh 及其位置始终保留。
          ForEach([this.pageRenderRevision], (revision: number) => {
            Column({ space: 12 }) {
              if (this.page !== undefined && this.page.kind === 'listing') {
                this.ListingContent(this.page)
              } else if (this.page !== undefined && this.page.kind === 'detail') {
                this.DetailContent(this.page)
              } else if (this.page !== undefined && this.page.kind === 'home') {
                this.HomeContent(this.page)
              } else if (this.page !== undefined && this.page.kind === 'login') {
                this.AccessPageContent('请在站点页面完成登录', '继续登录', this.page.meta)
              } else if (this.page !== undefined && this.page.kind === 'challenge') {
                this.AccessPageContent('需要完成安全验证', '继续验证', this.page.meta)
              } else if (!this.loading) {
                this.UnsupportedContent()
              }
            }.width('100%').onAreaChange(() => this.onReaderContentLayout(revision))
          }, (revision: number) => revision.toString())
          Blank().height(this.sysBottomInset + (this.primaryRoot && !this.canNavigateBack ? BOTTOM_TAB_BAR_HEIGHT + 12 : 12))
        }
        .width('100%')
        .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: immersiveTitleBarContentTopSpacer(this.sysTopInset), bottom: 8 })
        .onAreaChange(() => this.restoreReadingPosition())
      }
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .align(Alignment.Top)
      .onScrollStop(() => this.onReadingScrollStop())
      .onTouch((event: TouchEvent) => { if (event.type === TouchType.Down) this.onReaderTouch(); })
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      }
    .width('100%').height('100%').clip(false)
    .pullToRefresh(!this.loading && !this.libraryActive)
    .refreshOffset(64)
    .onRefreshing(() => this.pullRefresh())
    .hitTestBehavior(this.libraryActive ? HitTestMode.None : HitTestMode.Default)
    .accessibilityLevel(this.libraryActive ? 'no-hide-descendants' : 'auto')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private SiteNavigation() {
    Row({ space: 8 }) {
      if (this.isDiscuz()) {
        this.NavigationButton('版块', 'https://www.52pojie.cn/forum.php')
        this.NavigationButton('最新', 'https://www.52pojie.cn/forum.php?mod=guide&view=newthread')
        this.NavigationButton('热门', 'https://www.52pojie.cn/forum.php?mod=guide&view=hot')
      } else {
      this.NavigationButton('首页', 'https://www.tangpt.top/')
      this.NavigationButton('种子', 'https://www.tangpt.top/torrents.php')
      this.NavigationButton('论坛', 'https://www.tangpt.top/forums.php')
      }
    }
    .width('100%')
  }

  @Builder
  private BottomNavigation() {
    Row() {
      this.BottomTab(this.isDiscuz() ? '最新' : '首页', $r('sys.symbol.house'), this.isDiscuz() ?
        'https://www.52pojie.cn/forum.php?mod=guide&view=newthread' : 'https://www.tangpt.top/')
      this.BottomTab(this.isDiscuz() ? '版块' : '种子', $r('sys.symbol.square_grid_2x2'), this.isDiscuz() ?
        'https://www.52pojie.cn/forum.php' : 'https://www.tangpt.top/torrents.php')
      this.BottomTab(this.isDiscuz() ? '热门' : '论坛', $r('sys.symbol.message'), this.isDiscuz() ?
        'https://www.52pojie.cn/forum.php?mod=guide&view=hot' : 'https://www.tangpt.top/forums.php')
      this.BottomTab('我的', $r('sys.symbol.person'), '')
    }.width('100%').height(BOTTOM_TAB_BAR_HEIGHT + this.sysBottomInset)
      .padding({ bottom: this.sysBottomInset })
      .backgroundColor($r('app.color.tab_bar_bg'))
      .border({ width: { top: 0.5 }, color: $r('app.color.tab_bar_sep') })
  }

  @Builder
  private BottomTab(label: string, icon: Resource, target: string) {
    Column({ space: 2 }) {
      Stack() {
        SymbolGlyph(icon).fontSize(24).fontColor([this.isSelectedTab(target) ?
          $r('app.color.tab_fg_on') : $r('app.color.tab_fg_off')])
      }.width(32).height(32)
      Text(label).fontSize(11).fontColor(this.isSelectedTab(target) ?
        $r('app.color.tab_fg_on') : $r('app.color.tab_fg_off'))
        .fontWeight(this.isSelectedTab(target) ? FontWeight.Medium : FontWeight.Regular)
    }.height(BOTTOM_TAB_BAR_HEIGHT).layoutWeight(1).justifyContent(FlexAlign.Center).accessibilityText(label)
      .onClick(() => {
        this.selectTab(target);
      })
  }

  private isSelectedTab(target: string): boolean {
    return target.length === 0 ? this.libraryActive : !this.libraryActive && this.isSelectedSection(target);
  }

  private selectTab(target: string): void {
    if (target.length === 0) { this.pauseReading(); this.libraryActive = true; return; }
    this.libraryActive = false;
    if (!this.isSelectedSection(target)) this.switchSection(target);
  }

  @Builder
  private NavigationButton(label: string, target: string) {
    Button(label)
      .fontSize(14)
      .fontColor($r('app.color.text_primary'))
      .backgroundColor(this.isSelectedSection(target) ? $r('app.color.surface_card') : Color.Transparent)
      .height(40)
      .layoutWeight(1)
      .borderRadius(12)
      .onClick(() => this.navigateTo(target))
  }

  @Builder
  private SearchBar() {
    Row({ space: 8 }) {
      TextInput({ placeholder: this.page?.url.includes('/forums.php') ? '搜索本版主题' : '搜索种子', text: this.searchText })
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_faint'))
        .backgroundColor(Color.Transparent)
        .layoutWeight(1)
        .height(40)
        .enterKeyType(EnterKeyType.Search)
        .onChange((value: string) => { this.searchText = value; })
        .onSubmit(() => this.submitSearch())
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.magnifyingglass'))
          .fontSize(19).fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(40).backgroundColor(Color.Transparent)
      .accessibilityText('搜索')
      .onClick(() => this.submitSearch())
    }
    .width('100%')
    .padding({ left: 10, right: 4 })
    .backgroundColor($r('app.color.surface_muted'))
    .borderRadius(20)
  }

  @Builder
  private ListingContent(page: NexusPage) {
    if (page.meta.length > 0) {
      this.Metadata(page.meta)
    }
    this.ListingFilters(page.categories ?? [], '分类', true)
    this.ListingFilters(page.sorts ?? [], '筛选', false)
    if ((page.featured ?? []).length > 0) {
      Column({ space: 8 }) {
        Text('热门推荐').fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).width('100%')
        Scroll() {
          Row({ space: 10 }) {
            ForEach(page.featured ?? [], (item: NexusItem) => {
              Column() {
                NexusImage({
                  url: item.imageUrl ?? '', label: item.title || '推荐种子', poster: true,
                  onOpen: () => this.navigateTo(item.url)
                })
              }.width(88).onClick(() => this.navigateTo(item.url))
            }, (item: NexusItem) => item.url)
          }.alignItems(VerticalAlign.Top)
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }.width('100%').padding({ top: 4, bottom: 4 })
    }
    this.PageActions(page)
    if (page.items.length > 0) {
      Column({ space: 4 }) {
        ForEach(page.items, (item: NexusItem) => {
          this.ItemRow(item)
        }, (item: NexusItem) => item.url)
      }
      .width('100%')
    } else {
      this.EmptyContent((page.categories ?? []).length > 0 || (page.sorts ?? []).length > 0 ?
        '此筛选下暂无主题，可切换其他分类或筛选' : '当前页面没有可展示的条目')
    }
    this.Pagination(page.pages)
  }

  @Builder
  private ListingFilters(filters: NexusFilter[], label: string, category: boolean) {
    if (filters.length > 0) {
      Column({ space: 8 }) {
        Text(label).fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
        Scroll() {
          Row({ space: 8 }) {
            ForEach(filters, (filter: NexusFilter) => {
              Button(filter.title).fontSize(14).height(44).borderRadius(22)
                .padding({ left: 16, right: 16 })
                .fontColor(filter.selected ? Color.White : $r('app.color.text_primary'))
                .backgroundColor(filter.selected ? $r('app.color.ld_accent') : $r('app.color.surface_card'))
                .enabled(!this.loading)
                .accessibilityText(`${label}：${filter.title}${filter.selected ? '，已选中' : ''}`)
                .onClick(() => this.navigateListingFilter(filter.url, filter.title, category))
            }, (filter: NexusFilter) => `${filter.title}\n${filter.url}`)
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }.width('100%').padding({ bottom: 4 })
    }
  }

  @Builder
  private PageActions(page: NexusPage) {
    if ((page.actions ?? []).length > 0) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach((page.actions ?? []).filter((action: string) => !(page.kind === 'detail' && action === 'download')), (action: string) => {
          Button(this.actionTitle(action))
            .fontSize(13)
            .fontColor($r('app.color.ld_accent'))
            .backgroundColor($r('app.color.surface_card'))
            .height(36).borderRadius(18).margin({ right: 8, bottom: 4 })
            .enabled(!this.loading && !(action === 'download' && (this.downloadEvent?.state === 'starting' || this.downloadEvent?.state === 'downloading')))
            .onClick(() => this.performSiteAction(action))
        }, (action: string) => action)
      }.width('100%')
    }
  }

  @Builder
  private TorrentDownloadActions(page: NexusPage) {
    if (!this.isDiscuz() && page.kind === 'detail' && (page.actions ?? []).includes('download')) {
      Column({ space: 10 }) {
        Divider().color($r('app.color.border'))
        Row() {
          Text('种子下载').fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).layoutWeight(1)
          Text('临时链接').fontSize(12).fontColor($r('app.color.text_secondary'))
        }.width('100%')
        Button(this.copyingDownloadLink ? '正在获取链接' : '复制种子链接')
          .width('100%').height(46).fontSize(15).fontWeight(FontWeight.Medium)
          .backgroundColor($r('app.color.ld_accent')).fontColor(Color.White).borderRadius(23)
          .enabled(!this.loading && !this.copyingDownloadLink)
          .onClick(() => this.copyDownloadLink())
        Text('复制后粘贴到下载器的「添加链接」。链接有时效，失效后请刷新详情重新复制。')
          .fontSize(12).lineHeight(19).fontColor($r('app.color.text_secondary')).width('100%')
        Flex({ wrap: FlexWrap.Wrap }) {
          Button('下载种子文件').fontSize(13).height(44).borderRadius(22)
            .fontColor($r('app.color.ld_accent')).backgroundColor($r('app.color.surface_muted'))
            .margin({ right: 8 })
            .enabled(!this.loading && this.downloadEvent?.state !== 'starting' && this.downloadEvent?.state !== 'downloading')
            .onClick(() => this.performSiteAction('download'))
          Button('下载器说明').fontSize(13).height(44).borderRadius(22)
            .fontColor($r('app.color.text_secondary')).backgroundColor($r('app.color.surface_muted'))
            .onClick(() => this.showDownloaderHelp())
        }.width('100%')
      }.width('100%').padding({ top: 4, bottom: 4 })
    }
  }

  @Builder
  private DownloadStatus(event: NexusDownloadEvent) {
    Column({ space: 8 }) {
      Text(event.message).fontSize(14).fontColor($r('app.color.text_primary')).width('100%')
      if (event.state === 'starting' || event.state === 'downloading') {
        Progress({ value: event.progress, total: 100, type: ProgressType.Linear }).width('100%').color($r('app.color.brand'))
      }
      if (event.state === 'complete') {
        Text(event.fileName).fontSize(12).fontColor($r('app.color.text_secondary')).width('100%').maxLines(2)
        Row({ space: 8 }) {
          Button(this.savingDownload ? '正在保存' : '另存为')
            .fontSize(14).height(42).enabled(!this.savingDownload)
            .onClick(() => this.saveDownload(event))
          Button('打开方式').fontSize(14).height(42).onClick(() => this.openDownload(event))
        }
      }
    }
    .width('100%').padding(14).backgroundColor($r('app.color.surface_card')).borderRadius(6)
  }

  @Builder
  private Pagination(pages: NexusLink[]) {
    if (pages.length > 0) {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Button('上一页').layoutWeight(1).height(44).fontSize(14)
            .backgroundColor($r('app.color.surface_card')).fontColor($r('app.color.ld_accent'))
            .enabled(!this.loading && this.adjacentPage(pages, -1).length > 0)
            .onClick(() => this.navigatePage(this.adjacentPage(pages, -1)))
          Text(`第 ${this.currentPageNumber()} 页`).fontSize(13).fontColor($r('app.color.text_secondary'))
            .textAlign(TextAlign.Center).width(80)
          Button('下一页').layoutWeight(1).height(44).fontSize(14)
            .backgroundColor($r('app.color.ld_accent')).fontColor(Color.White)
            .enabled(!this.loading && this.adjacentPage(pages, 1).length > 0)
            .onClick(() => this.navigatePage(this.adjacentPage(pages, 1)))
        }.width('100%')
        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.pageChoices(pages), (link: NexusLink) => {
              Button(link.title).fontSize(14).height(44).constraintSize({ minWidth: 44 }).borderRadius(12)
                .fontColor(this.pageNumber(link.url) === this.currentPageNumber() ? Color.White : $r('app.color.text_primary'))
                .backgroundColor(this.pageNumber(link.url) === this.currentPageNumber() ?
                  $r('app.color.ld_accent') : $r('app.color.surface_card'))
                .enabled(!this.loading)
                .accessibilityText(`第 ${link.title} 页${this.pageNumber(link.url) === this.currentPageNumber() ? '，当前页' : ''}`)
                .onClick(() => this.navigatePage(link.url))
            }, (link: NexusLink) => link.url)
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }
      .width('100%')
    }
  }

  @Builder
  private ItemRow(item: NexusItem) {
    Row({ space: 12 }) {
      if (this.isBoardItem(item)) {
        Stack() {
          SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(21).fontColor([$r('app.color.ld_accent')])
        }.width(this.listMetrics().iconSize).height(this.listMetrics().iconSize).backgroundColor($r('app.color.info_soft_bg')).borderRadius(12)
      }
      Column({ space: 5 }) {
        Text(item.title)
          .fontSize(this.listMetrics().fontSize).lineHeight(this.listMetrics().lineHeight)
          .fontWeight(this.listMetrics().fontWeight)
          .fontColor($r('app.color.text_body'))
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (item.meta.length > 0) {
          Text(item.meta.replace(/\s+/g, ' ')).fontSize(this.listMetrics().secondarySize).lineHeight(this.listMetrics().secondarySize + 6)
            .fontColor($r('app.color.text_secondary')).width('100%')
            .maxLines(this.isTorrentItem(item) ? 2 : 1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      if (this.isBoardItem(item)) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(12).fontColor([$r('app.color.text_faint')])
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: this.listMetrics().padding + 7, bottom: this.listMetrics().padding + 7 })
    .backgroundColor($r('app.color.card_bg')).borderRadius(12)
    .onClick(() => this.navigateTo(item.url))
  }

  private isBoardItem(item: NexusItem): boolean {
    return /\/forum-\d+-\d+\.html(?:[?#]|$)/.test(item.url) ||
      /[?&](?:mod=forumdisplay|action=viewforum)(?:&|$)/.test(item.url);
  }

  private isTorrentItem(item: NexusItem): boolean {
    return /\/details\.php(?:[?#]|$)/.test(item.url);
  }

  @Builder
  private DetailContent(page: NexusPage) {
    Column({ space: 12 }) {
      if (page.blocks.length > 0) {
        ForEach(this.postSections(page.blocks), (section: ReaderPostSection, index: number) => {
          Column({ space: 12 }) {
            if (index === 0) {
              this.DetailHeader(page)
              this.TorrentDownloadActions(page)
            }
            if (section.header.length > 0) {
              Row({ space: 10 }) {
                Stack() {
                  SymbolGlyph($r('sys.symbol.person')).fontSize(18).fontColor([$r('app.color.text_secondary')])
                }.width(34).height(34).backgroundColor($r('app.color.surface_muted')).borderRadius(17)
                Text(section.header).fontSize(12).lineHeight(19).fontWeight(FontWeight.Medium)
                  .fontColor($r('app.color.text_secondary')).layoutWeight(1)
              }.width('100%')
              Divider().color($r('app.color.border'))
            }
            ForEach(section.blocks, (block: NexusBlock) => this.DetailBlock(block),
              (block: NexusBlock, index: number) => `${block.type}_${index}`)
          }.width('100%').padding(CARD_PADDING)
            .backgroundColor($r('app.color.surface_card')).borderRadius(CARD_RADIUS)
        }, (section: ReaderPostSection, index: number) => `${index}_${section.header}`)
      } else {
        Column() {
          this.DetailHeader(page)
          this.TorrentDownloadActions(page)
        }.width('100%').padding(CARD_PADDING)
          .backgroundColor($r('app.color.surface_card')).borderRadius(CARD_RADIUS)
        this.EmptyContent('此页面没有可提取的正文')
      }
      this.PageActions(page)
      if (this.isDiscuz()) {
        Button('回复主题').fontSize(13).height(36).borderRadius(18)
          .backgroundColor($r('app.color.surface_card')).fontColor($r('app.color.ld_accent'))
          .onClick(() => this.compose('reply'))
      }
      this.Pagination(page.pages)
    }
    .width('100%')
  }

  @Builder
  private DetailHeader(page: NexusPage) {
    Column({ space: 8 }) {
      Text(page.title)
        .fontSize(19).lineHeight(28)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
      if (page.meta.length > 0) {
        this.Metadata(page.meta)
      }
    }.width('100%')
  }

  private postSections(blocks: NexusBlock[]): ReaderPostSection[] {
    const sections: ReaderPostSection[] = [];
    let current: ReaderPostSection = { header: '', blocks: [] };
    for (const block of blocks) {
      if (block.type === 'postHeader') {
        if (current.header || current.blocks.length > 0) sections.push(current);
        current = { header: block.text, blocks: [] };
      } else {
        current.blocks.push(block);
      }
    }
    if (current.header || current.blocks.length > 0) sections.push(current);
    return sections;
  }

  @Builder
  private DetailBlock(block: NexusBlock) {
    if (block.type === 'postHeader') {
      Text(block.text)
        .fontSize(13).lineHeight(21).fontWeight(FontWeight.Medium)
        .copyOption(CopyOptions.LocalDevice)
        .fontColor($r('app.color.text_secondary')).width('100%')
        .padding({ top: 14, bottom: 8 })
        .border({ width: { top: 0.5 }, color: $r('app.color.border') })
    } else if (block.type === 'heading') {
      Text(block.text)
        .fontSize(this.readingMetrics(block.type).fontSize).lineHeight(this.readingMetrics(block.type).lineHeight)
        .fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).width('100%')
        .copyOption(CopyOptions.LocalDevice)
    } else if (block.type === 'image') {
      NexusImage({
        url: block.url, label: block.text,
        imageWidth: block.width ?? 0, imageHeight: block.height ?? 0,
        onOpen: () => this.openImage(block.url),
        onOpenWeb: () => this.openWebMode()
      })
    } else if (block.type === 'quote' || block.type === 'code') {
      Text(block.text)
        .fontSize(this.readingMetrics(block.type).fontSize)
        .fontFamily(block.type === 'code' ? 'monospace' : 'HarmonyOS Sans')
        .lineHeight(this.readingMetrics(block.type).lineHeight)
        .fontColor($r('app.color.text_secondary'))
        .copyOption(CopyOptions.LocalDevice)
        .width('100%').padding(12)
        .backgroundColor($r('app.color.surface_muted'))
        .borderRadius(6)
        .wordBreak(WordBreak.BREAK_WORD)
    } else if (block.type === 'listItem') {
      Row({ space: 8 }) {
        Text('•').fontSize(15).fontColor($r('app.color.text_secondary'))
        Text(block.text).fontSize(this.readingMetrics(block.type).fontSize).lineHeight(this.readingMetrics(block.type).lineHeight)
          .fontColor($r('app.color.text_primary'))
          .copyOption(CopyOptions.LocalDevice)
          .layoutWeight(1).wordBreak(WordBreak.BREAK_WORD)
      }.width('100%').alignItems(VerticalAlign.Top)
    } else if (block.type === 'link') {
      Text(block.text)
        .fontSize(this.readingMetrics(block.type).fontSize).lineHeight(this.readingMetrics(block.type).lineHeight)
        .fontColor($r('app.color.brand')).width('100%')
        .copyOption(CopyOptions.LocalDevice)
        .onClick(() => this.navigateTo(block.url))
    } else if (block.type === 'webLink') {
      Text(block.text)
        .fontSize(this.readingMetrics(block.type).fontSize).lineHeight(this.readingMetrics(block.type).lineHeight)
        .fontColor($r('app.color.brand')).width('100%')
        .copyOption(CopyOptions.LocalDevice)
        .padding({ top: 8, bottom: 8 })
        .onClick(() => {
          if (NexusSitePolicy.isPublicLink(block.url)) { this.pauseReading(); this.onOpenLink(block.url); }
        })
    } else {
      Text(block.text)
        .fontSize(this.readingMetrics(block.type).fontSize)
        .lineHeight(this.readingMetrics(block.type).lineHeight)
        .fontColor($r('app.color.text_primary'))
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')
        .wordBreak(WordBreak.BREAK_WORD)
    }
  }

  @Builder
  private HomeContent(page: NexusPage) {
    if (page.items.length > 0) {
      Text('站点推荐').fontSize(14).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary')).width('100%').padding({ top: 4, bottom: 4 })
      GridRow({ columns: { xs: 3, sm: 3, md: 4, lg: 5 }, gutter: 10 }) {
        ForEach(page.items, (item: NexusItem) => {
          GridCol() {
            Column({ space: 6 }) {
              NexusImage({
                url: item.imageUrl ?? '', label: item.title, poster: true,
                onOpen: () => this.navigateTo(item.url)
              })
              if (item.title !== 'poster') {
                Text(item.title).fontSize(12).lineHeight(18).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .fontColor($r('app.color.text_primary')).width('100%')
              }
            }.width('100%').margin({ bottom: 8 }).onClick(() => this.navigateTo(item.url))
          }
        }, (item: NexusItem) => item.url)
      }.width('100%')
    }
    if (page.blocks.length > 0) {
      Text('站点公告').fontSize(14).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary')).width('100%').padding({ top: 4, bottom: 4 })
      Column({ space: 10 }) {
        ForEach(page.blocks, (block: NexusBlock) => this.DetailBlock(block),
          (block: NexusBlock, index: number) => `${block.type}_${index}`)
      }
      .width('100%')
      .padding(CARD_PADDING)
      .backgroundColor($r('app.color.surface_card'))
      .borderRadius(CARD_RADIUS)
    } else if (page.items.length === 0) {
      this.MessageContent('TangPT')
    }
  }

  @Builder
  private Metadata(meta: string) {
    Flex({ wrap: FlexWrap.Wrap }) {
      ForEach(meta.split(' · '), (part: string) => {
        Text(part.replace(/\s+/g, ' '))
          .fontSize(12).lineHeight(18).fontColor($r('app.color.text_secondary'))
          .padding({ right: 10, top: 2 })
      })
    }.width('100%')
  }

  @Builder
  private MessageContent(message: string) {
    Column() {
      Text(message)
        .fontSize(16)
        .fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)
    }
    .width('100%')
    .padding(20)
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
  }

  @Builder
  private AccessPageContent(message: string, label: string, detail: string = '') {
    Column({ space: 12 }) {
      Text(message).fontSize(16).fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
      if (detail.trim().length > 0) {
        Text(detail).fontSize(14).lineHeight(22).fontColor($r('app.color.text_secondary'))
          .width('100%').textAlign(TextAlign.Center)
      }
      Button(label)
        .fontSize(14).fontColor(Color.White).backgroundColor($r('app.color.ld_accent'))
        .height(42).borderRadius(6).enabled(!this.loading).onClick(() => this.openAccessPage())
      Text(`登录和安全验证由${this.siteLabel()}网页直接处理`)
        .fontSize(12).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
    }
    .width('100%')
    .padding(20)
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
  }

  @Builder
  private EmptyContent(message: string) {
    this.MessageContent(message)
  }

  @Builder
  private UnsupportedContent() {
    Column({ space: 12 }) {
      SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(28).fontColor([$r('app.color.text_faint')])
        .margin({ top: 12, bottom: 4 })
      Text(this.failureTitle || (this.page === undefined ? `连接${this.siteLabel()}失败` : '此页面暂不支持原生阅读'))
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      if (this.failureDetail.length > 0) {
        Text(this.failureDetail).fontSize(14).fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center).width('100%')
      }
      Row({ space: 8 }) {
        Button('重新加载')
          .fontSize(14).fontColor(Color.White).backgroundColor($r('app.color.ld_accent'))
          .height(40).borderRadius(20).onClick(() => this.refresh())
        Button('在网页中打开')
          .fontSize(13).fontColor($r('app.color.text_secondary')).backgroundColor(Color.Transparent)
          .height(40).borderRadius(20).onClick(() => this.openWebMode())
      }
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 24, bottom: 28 })
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
  }

  @Builder
  private TitleBarOverlay() {
    HdsNavigation() {
      Column()
      .width('100%')
      .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildStaticImmersiveTitleBarStyle({ staticBackgroundColor: $r('app.color.topic_detail_page_bg') }),
      content: {
        backIcon: {
          icon: $r('sys.symbol.chevron_left'), label: '返回', action: () => this.handleBack()
        },
        stackBuilder: () => {
          this.TitleContent();
        }
      }
    })
    .bindToScrollable([this.scroller])
    .titleMode(HdsNavigationTitleMode.MINI)
    .mode(NavigationMode.Stack)
    .hideBackButton(this.isRootSurface())
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private TitleContent() {
    Row({ space: 4 }) {
      if (!this.isRootSurface()) Blank().width(40).height(44)
      Column({ space: 2 }) {
        Text(this.isRootSurface() ? this.siteLabel() : this.headerTitle())
          .fontSize(this.isRootSurface() ? 22 : 16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        if (!this.isRootSurface()) {
          Text(this.siteLabel()).fontSize(12).fontColor($r('app.color.text_secondary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        }
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start)
      .accessibilityText(this.webMode || this.webFallback || this.interactiveWeb ? this.headerTitle() :
        `${this.isRootSurface() ? this.siteLabel() : this.headerTitle()}，点按回到顶部`)
      .onClick(() => this.scrollToTop())
      if (this.isDiscuz() && this.primaryRoot) {
        Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(19).fontColor([$r('app.color.text_primary')]) }
          .width(42).height(42).backgroundColor(Color.Transparent).accessibilityText('搜索帖子').onClick(() => { this.pauseReading(); this.onOpenSearch(); })
      }
      Button({ type: ButtonType.Circle }) {
        FaIconView({ icon: getFaIcon('ellipsis-vertical'), color: $r('app.color.text_primary'), iconSize: 19 })
      }
      .width(42).height(42).backgroundColor(Color.Transparent)
      .accessibilityText(`${this.siteLabel()}更多操作`)
      .bindMenu(this.pageMenu())
    }
    .width('100%').height(56).padding({ left: 16, right: 12 })
  }

  private headerTitle(): string {
    if (this.accountFlow) return '登录 / 账号';
    if (this.webMode || this.webFallback) return '网页浏览';
    if (this.interactiveWeb) return this.page?.kind === 'challenge' ? '安全验证' : '网页登录';
    if (this.page?.kind === 'detail') return this.page.url.includes('/details.php') ? '资源详情' : '主题详情';
    return this.page?.title ?? this.pageTitle;
  }

  private readingMetrics(type: string): ReaderTextMetrics {
    if (type === 'heading') return { fontSize: readingHeadingFontSize(this.readingBodySize, 3),
      lineHeight: readingHeadingLineHeight(this.readingBodySize, 3) };
    return { fontSize: type === 'code' ? readingInlineCodeFontSize(this.readingBodySize) : clampReadingFontSize(this.readingBodySize),
      lineHeight: readingBodyLineHeight(this.readingBodySize, this.readingLineRatio) };
  }

  private listMetrics(): ReaderListMetrics {
    return { fontSize: clampTitleFontSize(this.listTitleSize), lineHeight: titleLineHeight(this.listTitleSize, this.listLineRatio),
      secondarySize: secondaryFontSize(this.listTitleSize), fontWeight: normalizeTitleFontWeight(this.listTitleWeight),
      padding: clampRowPadding(this.listRowPadding), iconSize: clampAvatarSize(this.listAvatarSize) };
  }

  private isWebContentVisible(): boolean {
    return !this.libraryActive && (this.webMode || this.webFallback || this.interactiveWeb);
  }

  private openAccessPage(): void {
    if (!this.active || this.loading || this.libraryActive ||
      (this.page?.kind !== 'login' && this.page?.kind !== 'challenge')) return;
    this.refreshing = false;
    this.interactiveWeb = true;
  }

  private hasReadablePage(): boolean {
    return this.page !== undefined && ['home', 'listing', 'detail'].includes(this.page.kind) && this.isReadUrl(this.page.url);
  }

  private pageNumber(url: string): number {
    const path: RegExpMatchArray | null = this.isDiscuz() ? url.match(/\/(?:thread|forum)-\d+-([1-9]\d*)(?:-\d+)?\.html(?:[?#]|$)/) : null;
    const query: RegExpMatchArray | null = url.match(/[?&]page=(\d+)(?:&|#|$)/);
    const value: number = path ? Number(path[1]) : (query ? Number(query[1]) + (this.isDiscuz() ? 0 : 1) : 1);
    return Number.isSafeInteger(value) && value > 0 ? value : 1;
  }

  private currentPageNumber(): number {
    return this.pageNumber(this.page?.url || this.session.targetUrl);
  }

  private pageChoices(pages: NexusLink[]): NexusLink[] {
    const choices: NexusLink[] = [];
    const current: string = this.page?.url ?? '';
    if (this.isReadUrl(current)) choices.push({ title: `${this.pageNumber(current)}`, url: current });
    for (const link of pages) {
      if (!this.isReadUrl(link.url)) continue;
      const number: number = this.pageNumber(link.url);
      if (!choices.some(item => this.pageNumber(item.url) === number)) choices.push({ title: `${number}`, url: link.url });
    }
    return choices.sort((left: NexusLink, right: NexusLink) => this.pageNumber(left.url) - this.pageNumber(right.url));
  }

  private adjacentPage(pages: NexusLink[], direction: number): string {
    const number: number = this.currentPageNumber() + direction;
    return pages.find(link => this.isReadUrl(link.url) && this.pageNumber(link.url) === number)?.url ?? '';
  }

  private navigatePage(url: string): void {
    if (!this.active || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb ||
      !this.page?.pages.some(link => link.url === url) || this.pageNumber(url) === this.currentPageNumber()) return;
    this.navigateTo(url);
  }

  private navigateListingFilter(url: string, title: string, category: boolean): void {
    if (!this.active || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb ||
      !this.isDiscuz() || this.page?.kind !== 'listing') return;
    const filter: NexusFilter | undefined = (category ? this.page.categories : this.page.sorts)?.find(item => item.url === url && item.title === title);
    if (!filter || filter.selected) return;
    this.navigateTo(filter.url);
  }

  private scrollToTop(): void {
    if (!this.active || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb) return;
    this.resumeOffset = 0;
    this.userTouchedReader = false;
    this.cancelReadingRestore();
    this.forceTopPosition = true;
    this.scrollPositions.set(this.session.targetUrl, 0);
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0, animation: { duration: 300, curve: Curve.EaseOut } });
    this.persistReadingPosition(0);
  }

  private pullRefresh(): void {
    if (!this.active || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb) return;
    this.refresh();
  }

  private isRootSurface(): boolean {
    return this.primaryRoot && !this.canNavigateBack && !this.webMode && !this.webFallback && !this.interactiveWeb;
  }

  private pageMenu(): MenuElement[] {
    const items: MenuElement[] = [
      { value: '刷新', action: () => this.refresh() },
      { value: '返回首页', action: () => this.navigateTo(this.isDiscuz() ? 'https://www.52pojie.cn/forum.php' : 'https://www.tangpt.top/') },
      { value: '登录 / 账号', action: () => this.openAccount() },
      { value: this.webMode || this.interactiveWeb ? '返回原生阅读' : '在网页中打开', action: () => this.toggleWebMode() },
      { value: '复制页面链接', action: () => this.copyPageLink() },
      { value: '分享链接', action: () => this.sharePageLink() },
      { value: '在系统浏览器打开', action: () => this.openInBrowser() }
    ];
    if (this.page?.url && this.isReadUrl(this.page.url)) {
      items.unshift({ value: this.isBookmarked ? '取消本机收藏' : '收藏到本机', action: () => this.toggleBookmark() });
      if (!this.webMode && !this.webFallback && !this.interactiveWeb) {
        items.push({ value: '回到顶部', action: () => this.scrollToTop() });
      }
    }
    if (this.isDiscuz() && this.editorUrl('newTopic').length > 0) {
      items.unshift({ value: '发表主题', action: () => this.compose('newTopic') });
    }
    return items;
  }

  private isDiscuz(): boolean {
    return DiscuzSitePolicy.supports(this.url);
  }

  private async toggleBookmark(): Promise<void> {
    if (!this.active || this.bookmarkSaving || !this.page || !this.isReadUrl(this.page.url)) return;
    const pageUrl: string = this.page.url;
    const token: number = this.session.token();
    this.bookmarkSaving = true;
    try {
      const bookmarked: boolean = await SiteLibraryPrefs.toggle(this.getUIContext().getHostContext() as common.Context,
        this.url, pageUrl, this.page.title);
      if (!this.active || !this.session.isCurrent(token) || this.page?.url !== pageUrl) return;
      this.isBookmarked = bookmarked;
      promptToast(this.getUIContext(), this.isBookmarked ? '已收藏到本机' : '已取消收藏');
    } catch (_) {
      if (this.active && this.session.isCurrent(token) && this.page?.url === pageUrl) {
        promptToast(this.getUIContext(), '收藏保存失败，请重试');
      }
    } finally { this.bookmarkSaving = false; }
  }

  private editorUrl(action: string): string {
    const url: string = this.page?.url ?? '';
    if (!this.isReadUrl(url)) return '';
    if (this.isDiscuz()) {
      if (action === 'reply') {
        const id: RegExpMatchArray | null = url.match(/(?:\/thread-|[?&]tid=)([1-9]\d*)/);
        return id ? url : '';
      }
      const id: RegExpMatchArray | null = url.match(/(?:\/forum-|[?&]fid=)([1-9]\d*)/);
      return id ? `https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=${id[1]}` : '';
    }
    const key: string = action === 'reply' ? 'topicid' : 'forumid';
    const id: RegExpMatchArray | null = url.match(new RegExp(`[?&]${key}=([1-9]\\d*)`));
    return id ? `https://www.tangpt.top/forums.php?action=${action === 'reply' ? 'reply' : 'newtopic'}&${key}=${id[1]}` : '';
  }

  private compose(action: string): void {
    const url: string = this.editorUrl(action);
    if (url) { this.pauseReading(); this.onCompose(url, action === 'reply' ? '回复主题' : '发表主题'); }
    else promptToast(this.getUIContext(), '请先进入要发帖的版块或要回复的主题');
  }

  private switchSection(url: string): void {
    this.navigateTo(url, true);
  }

  private siteLabel(): string {
    return this.isDiscuz() ? '吾爱破解' : '不可躺';
  }

  private openAccount(): void {
    if (this.onOpenAccountPage) { this.pauseReading(); this.onOpenAccountPage(); return; }
    this.libraryActive = false;
    this.rememberReadingPosition();
    this.openWebMode();
    const url: string = this.isDiscuz() ? 'https://www.52pojie.cn/member.php?mod=logging&action=login' :
      'https://www.tangpt.top/login.php';
    this.session.invalidate();
    this.resetDocumentFailure(url);
    try {
      this.controller.loadUrl(url);
    } catch (_) { promptToast(this.getUIContext(), '暂时无法打开登录页面'); }
  }

  private supportsUrl(url: string): boolean {
    return this.isDiscuz() ? DiscuzSitePolicy.supports(url) : NexusSitePolicy.supports(url);
  }

  private isReadUrl(url: string): boolean {
    return this.isDiscuz() ? DiscuzSitePolicy.isReadUrl(url) : NexusSitePolicy.isReadUrl(url);
  }

  private isLoginUrl(url: string): boolean {
    return this.isDiscuz() ? DiscuzSitePolicy.isLoginUrl(url) : NexusSitePolicy.isLoginUrl(url);
  }

  private attachDownloads(): void {
    if (this.isDiscuz()) return;
    const context: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.downloads = new NexusDownloadSession(context, this.controller, (event: NexusDownloadEvent) => {
      if (!this.active) return;
      this.clearDownloadIntent();
      this.downloadEvent = event;
      if (event.state === 'complete' || event.state === 'failed') promptToast(this.getUIContext(), event.message);
    });
    this.downloadReady = this.downloads.attach();
  }

  private actionTitle(action: string): string {
    if (action === 'download') return '下载种子';
    if (action === 'bookmark') return '收藏管理';
    if (action === 'reply') return '回复主题';
    return '发表主题';
  }

  private performSiteAction(action: string): void {
    if (!this.active || this.loading || !(this.page?.actions ?? []).includes(action)) return;
    if ((this.primaryRoot || this.nativeActions) && (action === 'reply' || action === 'newTopic')) { this.compose(action); return; }
    const token: number = this.session.token();
    const url: string = this.page?.url ?? '';
    try { if (this.controller.getUrl() !== url) return; } catch (_) { return; }
    if (action === 'download') {
      if (!this.downloadReady) {
        promptToast(this.getUIContext(), '下载服务暂不可用，请从菜单使用系统浏览器');
        return;
      }
      this.clearDownloadIntent();
      this.pendingDownloadUrl = NexusSitePolicy.downloadUrl(url);
      if (!this.pendingDownloadUrl) return;
      this.downloadEvent = { state: 'starting', progress: 0, fileName: '', filePath: '', message: '正在连接下载' };
      this.downloadTimer = setTimeout(() => {
        this.clearDownloadIntent();
        if (!this.active) return;
        this.downloadEvent = { state: 'failed', progress: 0, fileName: '', filePath: '', message: '下载未开始，请在网页中检查权限后重试' };
      }, 20000);
    } else this.openWebMode();
    const downloadSerial: number = this.downloadSerial;
    try {
      this.controller.runJavaScript(createNexusActionScript(action)).then((raw: string) => {
        if (!this.active || !this.session.isCurrent(token) ||
          (action === 'download' && downloadSerial !== this.downloadSerial)) return;
        let value: Object = JSON.parse(raw) as Object;
        if (typeof value === 'string') value = JSON.parse(value as string) as Object;
        const result: NexusActionResult = value as NexusActionResult;
        if (!result || result.found !== true) {
          if (action === 'download') this.clearDownloadIntent();
          this.openWebMode();
          promptToast(this.getUIContext(), '未找到操作入口，请在网页中重试');
          return;
        }
        if (typeof result.url === 'string' && NexusSitePolicy.isEditorUrl(result.url)) {
          this.pendingEditorFocus = true;
          this.controller.loadUrl(result.url);
        }
      }).catch(() => {
        if (this.active && this.session.isCurrent(token) &&
          (action !== 'download' || (downloadSerial === this.downloadSerial && this.pendingDownloadUrl.length > 0))) {
          this.clearDownloadIntent();
          this.openWebMode();
          promptToast(this.getUIContext(), '请在网页中继续操作');
        }
      });
    } catch (_) {
      this.clearDownloadIntent();
      this.openWebMode();
      promptToast(this.getUIContext(), '请在网页中继续操作');
    }
  }

  private clearDownloadIntent(): void {
    this.downloadSerial++;
    if (this.downloadTimer >= 0) clearTimeout(this.downloadTimer);
    this.downloadTimer = -1;
    this.pendingDownloadUrl = '';
    if (this.downloadEvent?.state === 'starting') this.downloadEvent = undefined;
  }

  private async saveDownload(event: NexusDownloadEvent): Promise<void> {
    if (!this.downloads || this.savingDownload) return;
    this.savingDownload = true;
    const result: string = await this.downloads.save(event.filePath, event.fileName);
    if (!this.active) return;
    this.savingDownload = false;
    if (result === 'saved') promptToast(this.getUIContext(), '已保存到所选位置');
    else if (result === 'failed') promptToast(this.getUIContext(), '未能保存文件，请重新选择位置');
  }

  private openDownload(event: NexusDownloadEvent): void {
    DownloadService.openWithSystem(this.getUIContext().getHostContext() as common.UIAbilityContext, event.filePath, () => {
      if (this.active) promptToast(this.getUIContext(), '无法打开文件，可选择另存为');
    });
  }

  private copyPageLink(): void {
    const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.session.targetUrl);
    pasteboard.getSystemPasteboard().setData(data).then(() => {
      if (this.active) promptToast(this.getUIContext(), '链接已复制');
    }).catch(() => { if (this.active) promptToast(this.getUIContext(), '复制失败，请重试'); });
  }

  private async copyDownloadLink(): Promise<void> {
    if (!this.active || !this.canReadAccount() || this.libraryActive || this.webMode || this.webFallback ||
      this.interactiveWeb || this.loading || this.copyingDownloadLink || this.isDiscuz() ||
      this.page?.kind !== 'detail' || !(this.page.actions ?? []).includes('download')) return;
    const documentUrl: string = this.page.url;
    const token: number = this.session.token();
    let timer: number = -1;
    try {
      if (this.controller.getUrl() !== documentUrl) return;
      this.copyingDownloadLink = true;
      const timeout: Promise<string> = new Promise<string>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('copy-timeout')), 10000);
      });
      const raw: string = await Promise.race([this.controller.runJavaScript(createNexusDownloadLinkScript()), timeout]);
      if (!this.active || !this.canReadAccount() || this.libraryActive || this.webMode || this.webFallback ||
        this.interactiveWeb || !this.session.isCurrent(token) || this.page?.url !== documentUrl ||
        this.controller.getUrl() !== documentUrl) return;
      const url: string = NexusDownloadLink.readResult(raw, documentUrl);
      if (!url) {
        promptToast(this.getUIContext(), '未找到可复制的种子链接，请刷新详情重试，或下载种子文件');
        return;
      }
      const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      await pasteboard.getSystemPasteboard().setData(data);
      if (this.active && this.canReadAccount() && !this.libraryActive && !this.webMode && !this.webFallback &&
        !this.interactiveWeb && this.session.isCurrent(token)) promptToast(this.getUIContext(), '种子链接已复制，请尽快粘贴到下载器');
    } catch (_) {
      if (this.active && this.canReadAccount() && !this.libraryActive && !this.webMode && !this.webFallback &&
        !this.interactiveWeb && this.session.isCurrent(token)) promptToast(this.getUIContext(), '复制失败，请重试');
    } finally {
      if (timer >= 0) clearTimeout(timer);
      this.copyingDownloadLink = false;
    }
  }

  private showDownloaderHelp(): void {
    this.getUIContext().showAlertDialog({
      title: '在下载器中使用',
      message: '复制种子链接后，在下载器中选择「添加链接」或「从 URL 打开」，粘贴即可添加。\n\n不可躺仅允许指定的 BT 客户端，常见问题中列有 Transmission。迅雷未列入允许名单；其他客户端与版本请以站点最新规则为准。\n\n临时链接失效后，请刷新详情重新复制。也可以下载 .torrent 文件，再通过「另存为」或「打开方式」导入下载器。\n\n种子链接包含账号下载凭证，请仅用于自己的下载器。',
      confirm: { value: '知道了', action: () => {} }
    });
  }

  private sharePageLink(): void {
    ImageShareService.shareText(this.getUIContext().getHostContext() as common.UIAbilityContext, this.session.targetUrl,
      this.page?.title ?? 'TangPT').then((shown: boolean) => {
      if (this.active && !shown) promptToast(this.getUIContext(), '无法打开分享面板');
    });
  }

  private openInBrowser(): void {
    const context: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
    context.openLink(this.session.targetUrl, { appLinkingOnly: false }).catch(() => {
      if (this.active) promptToast(this.getUIContext(), '无法打开浏览器，可复制链接后打开');
    });
  }

  private openImage(url: string): void {
    const images: ViewerImage[] = (this.page?.blocks ?? []).filter((block: NexusBlock) =>
      block.type === 'image' && NexusSitePolicy.isImageUrl(block.url)).map((block: NexusBlock) => {
        return { url: block.url, fallbackUrl: block.url } as ViewerImage;
      });
    const index: number = images.findIndex((item: ViewerImage) => item.url === url);
    if (index >= 0) { this.pauseReading(); this.onOpenImages(images, index); }
  }

  private isSelectedSection(target: string): boolean {
    const current: string = this.page?.url || this.session.targetUrl || this.url;
    if (this.isDiscuz()) {
      if (target.includes('view=')) return current.includes(target.split('?')[1]);
      return !current.includes('mod=guide');
    }
    if (target.endsWith('/torrents.php')) return current.includes('/torrents.php');
    if (target.endsWith('/forums.php')) return current.includes('/forums.php');
    return !current.includes('/torrents.php') && !current.includes('/forums.php') && !current.includes('/details.php');
  }

  private interceptNavigation(event: OnLoadInterceptEvent): boolean {
    if (!event || !event.data || !event.data.isMainFrame()) return false;
    const target: string = event.data.getRequestUrl();
    if (event.data.getRequestMethod().toUpperCase() === 'GET' && target === this.pendingDownloadUrl && NexusSitePolicy.isDownloadUrl(target)) return false;
    const pageKind: string = this.isWebContentVisible() ? (this.webMode ? 'web' : (this.page?.kind ?? '')) : '';
    const allowed: boolean = this.isDiscuz() ? DiscuzSitePolicy.allowsTopLevelRequest(target, event.data.getRequestMethod(), pageKind) :
      NexusSitePolicy.allowsTopLevelRequest(target, event.data.getRequestMethod(), pageKind);
    if (allowed) return false;
    // 首个文档也可能由服务器重定向到同站验证入口；不能要求先解析出 challenge。
    try {
      if (this.loading && !this.terminalDocumentError && event.data.isRedirect() &&
        event.data.getRequestMethod().toUpperCase() === 'GET' &&
        (this.isDiscuz() ? DiscuzSitePolicy.allowsTopLevelRequest(target, 'GET', 'challenge') :
          NexusSitePolicy.allowsTopLevelRequest(target, 'GET', 'challenge'))) return false;
    } catch (_) {}
    return true;
  }

  private onMainFrameError(event: OnErrorReceiveEvent): void {
    if (this.terminalDocumentError || (!this.loading && this.failureTitle.length === 0) ||
      !event || !this.isCurrentMainFrame(event.request)) return;
    this.finishDocumentError(`连接${this.siteLabel()}失败`, '页面未能加载，请检查网络连接后重试。');
    Log.w('[SiteReader] main document network error');
  }

  private onMainFrameHttpError(event: OnHttpErrorReceiveEvent): void {
    if (!event || !event.response || !this.isCurrentMainFrame(event.request)) return;
    let status: number = 0;
    try {
      status = event.response.getResponseCode();
    } catch (_) { return; }
    if (!Number.isInteger(status) || status < 400 || status > 599) return;
    const detail: string = status >= 500 ? '网站服务暂时不可用，请稍后重新加载。' :
      (status === 404 ? '页面不存在或已被移除，请返回后打开其他内容。' :
        (status === 401 || status === 403 ? '网站拒绝了本次访问，可重新加载或在网页中检查登录与验证。' :
          (status === 429 ? '访问过于频繁，请稍后重新加载。' : '网站未能提供此页面，请稍后重新加载。')));
    this.finishDocumentError(`页面加载失败（HTTP ${status}）`, detail);
    Log.w(`[SiteReader] main document HTTP error status=${status}`);
  }

  private isCurrentMainFrame(request: WebResourceRequest): boolean {
    if (!this.active || !request) return false;
    try {
      if (!request.isMainFrame()) return false;
      const url: string = request.getRequestUrl();
      if (NexusSitePolicy.isDownloadUrl(url)) return false;
      // loadUrl 后控制器可能仍报告旧文档；新导航发出时就锁定目标地址。
      return this.pendingDocumentUrl.length > 0 ? this.matchesPendingDocument(url) : url === this.controller.getUrl();
    } catch (_) { return false; }
  }

  private matchesPendingDocument(url: string): boolean {
    if (this.pendingDocumentUrl.length === 0 || url === this.pendingDocumentUrl) return true;
    try {
      // 服务器可在首次 pageBegin 之前完成 302。由 ArkWeb 的原始请求地址确认跳转链，
      // 不能仅按同域或当前 URL 放行，否则 loadUrl 后仍显示的旧文档会抢占新页面。
      return url === this.controller.getUrl() && this.controller.getOriginalUrl() === this.pendingDocumentUrl;
    } catch (_) { return false; }
  }

  private resetDocumentFailure(expectedUrl: string = ''): void {
    this.clearExtractionRequest();
    this.documentEnded = false;
    this.finalExtractionComplete = false;
    this.finalExtractionRetries = 0;
    this.pendingDocumentUrl = expectedUrl;
    this.terminalDocumentError = false;
    this.failureTitle = '';
    this.failureDetail = '';
    this.extractionSerial++;
    this.invalidExtractionSerial = this.extractionSerial;
  }

  private finishDocumentError(title: string, detail: string): void {
    const keepContent: boolean = (this.refreshing || this.failureTitle.length > 0) && this.hasReadablePage();
    this.clearLoadWatchdog();
    this.clearExtractionRequest();
    this.terminalDocumentError = true;
    this.extractionSerial++;
    this.invalidExtractionSerial = this.extractionSerial;
    this.failureTitle = title;
    this.failureDetail = detail;
    this.loading = false;
    this.refreshing = false;
    this.interactiveWeb = false;
    this.webFallback = false;
    if (!keepContent) this.page = this.makePage('unsupported', title);
  }

  private onDocumentReady(url: string, pageEnded: boolean = true): void {
    if (!this.active || this.terminalDocumentError || !this.matchesPendingDocument(url)) return;
    try { if (url !== this.controller.getUrl()) return; } catch (_) { return; }
    if (!this.supportsUrl(url)) {
      this.clearLoadWatchdog();
      this.loading = false;
      this.refreshing = false;
      this.page = this.makePage('unsupported', '暂不支持此页面');
      return;
    }
    const token: number = this.session.token();
    this.documentEnded = this.documentEnded || pageEnded;
    const current: ReaderExtractionRequest | undefined = this.extractionRequest;
    if (current && current.token === token && current.url === url) {
      if (pageEnded && !current.pageEnded) current.queuedFinal = true;
      return;
    }
    this.clearExtractionRequest();
    const serial: number = ++this.extractionSerial;
    const request: ReaderExtractionRequest = {
      token, serial, url, pageEnded: this.documentEnded, queuedFinal: false, timer: -1
    };
    this.extractionRequest = request;
    // Expiry frees the probe slot, not the response: a slow valid result remains
    // useful until a newer result is accepted or this document is invalidated.
    request.timer = setTimeout(() => {
      if (this.extractionRequest !== request) return;
      this.clearExtractionRequest();
      // Early content may have stopped the ordinary probes. Give final content
      // at most two local DOM retries; never reload the site or submit a request.
      if (this.active && !this.terminalDocumentError && this.session.isCurrent(token) &&
        this.documentEnded && !this.finalExtractionComplete && (this.finalExtractionRetries ?? 0) < 2) {
        this.finalExtractionRetries = (this.finalExtractionRetries ?? 0) + 1;
        this.onDocumentReady(url, true);
      }
    }, 6000);
    try {
      this.controller.runJavaScript(this.isDiscuz() ? createDiscuzMobileLayoutScript() : createNexusMobileLayoutScript())
        .then(() => this.extractDocument(token, url, request.pageEnded, serial))
        .catch(() => this.extractDocument(token, url, request.pageEnded, serial));
    } catch (_) {
      this.extractDocument(token, url, request.pageEnded, serial);
    }
  }

  private clearExtractionRequest(): void {
    if (this.extractionRequest) clearTimeout(this.extractionRequest.timer);
    this.extractionRequest = undefined;
  }

  private completeExtractionRequest(serial: number): void {
    const request: ReaderExtractionRequest | undefined = this.extractionRequest;
    if (!request || request.serial !== serial) return;
    this.clearExtractionRequest();
    if (request.queuedFinal && this.active && !this.terminalDocumentError && this.session.isCurrent(request.token)) {
      this.onDocumentReady(request.url, true);
    }
  }

  private canAcceptExtraction(token: number, serial: number): boolean {
    return this.active && !this.terminalDocumentError && this.session.isCurrent(token) &&
      serial > (this.invalidExtractionSerial ?? 0) && serial > (this.acceptedExtractionSerial ?? 0);
  }

  private extractDocument(token: number, url: string, pageEnded: boolean = true,
    serial: number = ++this.extractionSerial): void {
    if (!this.canAcceptExtraction(token, serial) ||
      !this.matchesPendingDocument(url)) return;
    try {
      this.controller.runJavaScript(this.isDiscuz() ? createDiscuzPageScript() : createNexusPageScript())
        .then((raw: string) => {
          if (!this.canAcceptExtraction(token, serial)) return;
          let liveUrl: string = '';
          try { liveUrl = this.controller.getUrl(); } catch (_) { return; }
          const page: NexusPage | undefined = this.session.decode(token, url, liveUrl, raw);
          if (page === undefined) {
            if (pageEnded && url === liveUrl && serial === this.extractionSerial && !this.finalExtractionComplete) {
              this.finishExtractionFailure(token, 'invalid-result');
            }
            return;
          }
          if (!pageEnded && page.kind === 'unsupported') {
            if (this.accountFlow && this.isReadUrl(url)) this.readAccountSnapshot(token, url);
            return;
          }
          if (this.refreshing && page.kind === 'unsupported') {
            if (serial === this.extractionSerial) this.finishExtractionFailure(token, 'invalid-result');
            return;
          }
          this.acceptedExtractionSerial = serial;
          if (pageEnded) this.finalExtractionComplete = true;
          this.clearLoadWatchdog();
          this.pendingDocumentUrl = '';
          this.failureTitle = '';
          this.failureDetail = '';
          if (JSON.stringify(this.page) !== JSON.stringify(page)) {
            this.preserveReadingPositionForRender(page);
            this.pageRenderRevision++;
            this.page = page;
          }
          this.prepareReadingResume(page);
          if (page.url && (this.primaryRoot || this.nativeActions)) {
            try {
              const context: common.Context = this.getUIContext().getHostContext() as common.Context;
              SiteLibraryPrefs.visit(context, this.url, page.url, page.title).catch(() => {});
              this.isBookmarked = SiteLibraryPrefs.read(context, this.url, true).some(entry => entry.url === page.url);
            } catch (_) {}
          }
          Log.i(`[SiteReader] extracted kind=${page.kind} items=${page.items.length} blocks=${page.blocks.length}`);
          if (page.url.length > 0) this.searchText = NexusSitePolicy.searchQuery(page.url);
          this.loading = false;
          this.refreshing = false;
          this.webFallback = false;
          // 解析到登录/验证页不自动切走原生入口；只保留用户主动打开的认证网页。
          this.interactiveWeb = this.interactiveWeb && (page.kind === 'login' || page.kind === 'challenge');
          this.readAccountSnapshot(token, url);
        })
        .catch(() => {
          if (pageEnded && serial === this.extractionSerial && this.canAcceptExtraction(token, serial) &&
            !this.finalExtractionComplete) this.finishExtractionFailure(token, 'script-rejected');
        }).finally(() => this.completeExtractionRequest(serial));
    } catch (_) {
      if (pageEnded && serial === this.extractionSerial && this.canAcceptExtraction(token, serial) &&
        !this.finalExtractionComplete) this.finishExtractionFailure(token, 'script-threw');
      this.completeExtractionRequest(serial);
    }
  }

  private finishExtractionFailure(token: number, stage: string = 'unknown'): void {
    if (!this.active || this.terminalDocumentError || !this.session.isCurrent(token)) return;
    const keepContent: boolean = this.hasReadablePage();
    this.clearLoadWatchdog();
    this.clearExtractionRequest();
    this.extractionSerial++;
    this.loading = false;
    this.refreshing = false;
    this.interactiveWeb = false;
    this.webFallback = false;
    this.failureTitle = stage === 'watchdog' ? '页面加载超时' : '暂时无法读取页面内容';
    this.failureDetail = stage === 'watchdog' ? '网站响应较慢，可以继续等待或重新加载。' :
      '页面内容未能解析，请重新加载后重试。';
    if (!keepContent) this.page = this.makePage('unsupported', this.failureTitle);
    if (stage === 'watchdog') this.scheduleDocumentProbe(token, 5);
    Log.w(`[SiteReader] native extraction failed stage=${stage}`);
  }

  private makePage(kind: string, title: string): NexusPage {
    return { kind, url: '', title, meta: '', items: [], blocks: [], pages: [] };
  }

  private readAccountSnapshot(token: number, documentUrl: string): void {
    if (!this.active || !this.canReadAccount()) return;
    try {
      const revision: number = SiteAccountStore.beginRead(this.url);
      this.controller.runJavaScript(createSiteAccountScript()).then((raw: string) => {
        if (!this.active || !this.canReadAccount() || this.terminalDocumentError || !this.session.isCurrent(token) ||
          this.controller.getUrl() !== documentUrl) return;
        const snapshot: SiteAccountSnapshot | undefined = SiteAccountStore.update(this.url, raw, revision);
        if (this.accountFlow && !this.accountCompleted && snapshot?.state === 'signedIn' && this.isReadUrl(documentUrl)) {
          this.accountCompleted = true;
          this.onAccountComplete();
        }
      }).catch(() => {});
    } catch (_) {}
  }

  private navigateTo(url: string, resetHistory: boolean = false): void {
    if (!this.isReadUrl(url)) {
      promptToast(this.getUIContext(), '此链接不能在原生阅读模式中打开');
      return;
    }
    this.rememberReadingPosition();
    if (!(resetHistory ? this.session.reset(url) : this.session.navigate(url))) return;
    this.cancelReadingRestore();
    this.progressUrl = '';
    this.forceTopPosition = false;
    this.resumeOffset = 0;
    this.loading = true;
    this.refreshing = false;
    this.canNavigateBack = this.session.canGoBack();
    this.pendingScrollOffset = -1;
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    this.clearDownloadIntent();
    this.searchText = NexusSitePolicy.searchQuery(url);
    this.page = undefined;
    this.resetDocumentFailure(url);
    this.webFallback = false;
    this.interactiveWeb = false;
    this.webMode = false;
    this.loading = true;
    this.startLoadWatchdog();
    try {
      this.controller.loadUrl(url);
    } catch (_) {
      this.finishDocumentError('暂时无法打开此页面', '页面未能加载，请重新加载后重试。');
    }
  }

  private submitSearch(): void {
    const target: string = this.page?.url.includes('/forums.php') ?
      NexusSitePolicy.forumSearchUrl(this.page.url, this.searchText) : NexusSitePolicy.searchUrl(this.searchText);
    if (!target) return;
    try { this.getUIContext().getFocusController().clearFocus(); } catch (_) {}
    try { inputMethod.getController().stopInputSession().catch(() => {}); } catch (_) {}
    this.navigateTo(target);
  }

  private refresh(): void {
    if (!this.active || this.refreshing) return;
    const interruptedRestore: boolean = this.restoreInProgress;
    this.rememberReadingPosition();
    this.cancelReadingRestore();
    if (interruptedRestore) this.progressUrl = '';
    this.refreshing = !this.webMode && !this.webFallback && !this.interactiveWeb && this.hasReadablePage();
    this.clearDownloadIntent();
    this.session.invalidate();
    const visibleWeb: boolean = this.webMode || this.webFallback || this.interactiveWeb;
    let liveUrl: string = '';
    try { liveUrl = this.controller.getUrl(); } catch (_) {}
    const expectedUrl: string = visibleWeb ? (liveUrl || this.session.targetUrl) : this.session.targetUrl;
    this.resetDocumentFailure(expectedUrl);
    this.loading = true;
    this.startLoadWatchdog();
    if (visibleWeb) {
      try { this.controller.refresh(); } catch (_) {}
      return;
    }
    // A failed loadUrl may leave ArkWeb on the old list; retry the native target.
    if (liveUrl !== expectedUrl) {
      try { this.controller.loadUrl(expectedUrl); } catch (_) {
        this.finishDocumentError('暂时无法打开此页面', '页面未能加载，请重新加载后重试。');
      }
      return;
    }
    try { this.controller.refresh(); } catch (_) {
      try { this.controller.loadUrl(this.session.targetUrl); } catch (_) {
        this.finishDocumentError('暂时无法打开此页面', '页面未能加载，请重新加载后重试。');
      }
    }
  }

  private handleBack(): void {
    if (!this.consumeBack()) this.onBack();
  }

  private consumeBack(): boolean {
    if (this.onConsumeBack()) return true;
    if (this.accountFlow) return false;
    if (this.libraryActive) { this.libraryActive = false; return true; }
    this.clearDownloadIntent();
    if (this.webMode || this.webFallback) {
      try {
        if (this.controller.accessBackward()) {
          this.session.invalidate();
          this.resetDocumentFailure();
          this.controller.backward();
          return true;
        }
      } catch (_) {}
      if (this.webMode) {
        this.webMode = false;
        this.interactiveWeb = false;
        this.session.invalidate();
        this.readCurrentDocument();
        return true;
      }
    }
    if (this.interactiveWeb) {
      this.interactiveWeb = false;
      return true;
    }
    this.rememberReadingPosition();
    const target: string = this.session.back();
    this.canNavigateBack = this.session.canGoBack();
    if (target.length > 0) {
      this.cancelReadingRestore();
      this.progressUrl = '';
      this.forceTopPosition = false;
      this.resumeOffset = 0;
      this.refreshing = false;
      this.pendingScrollOffset = this.scrollPositions.get(target) ?? 0;
      this.webFallback = false;
      this.searchText = NexusSitePolicy.searchQuery(target);
      this.loading = true;
      this.page = undefined;
      this.resetDocumentFailure(target);
      this.startLoadWatchdog();
      try { this.controller.loadUrl(target); } catch (_) {
        this.finishDocumentError('暂时无法打开此页面', '页面未能加载，请重新加载后重试。');
      }
      return true;
    }
    return false;
  }

  private openWebMode(): void {
    this.rememberReadingPosition();
    this.cancelReadingRestore();
    this.refreshing = false;
    this.webMode = true;
    this.webFallback = false;
    this.interactiveWeb = false;
  }

  private rememberReadingPosition(): void {
    if (!this.active || !this.canReadAccount() || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb ||
      this.resumeOffset > 0 || this.restoreInProgress) return;
    try {
      const offset: number = this.forceTopPosition ? 0 : this.scroller.currentOffset().yOffset;
      if (!Number.isFinite(offset) || offset < 0 || offset > 10000000) return;
      this.scrollPositions.set(this.session.targetUrl, offset);
      if (this.scrollPositions.size > 100) this.scrollPositions.delete(Array.from(this.scrollPositions.keys())[0]);
      this.persistReadingPosition(offset);
    } catch (_) {}
  }

  private persistReadingPosition(offset: number): void {
    if (!this.active || !this.canReadAccount() || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb ||
      this.resumeOffset > 0 || this.restoreInProgress || this.page?.kind !== 'detail' ||
      this.page.url !== this.session.targetUrl || !Number.isFinite(offset) || offset < 0 || offset > 10000000) return;
    try {
      SiteLibraryPrefs.savePosition(this.getUIContext().getHostContext() as common.Context,
        this.url, this.page.url, offset).catch(() => { Log.w('[SiteReader] reading position save failed'); });
    } catch (_) { Log.w('[SiteReader] reading position unavailable'); }
  }

  private restoreReadingPosition(): void {
    if (!this.active || !this.canReadAccount() || this.loading || this.pendingScrollOffset < 0 || this.libraryActive ||
      this.webMode || this.webFallback || this.interactiveWeb || this.restoreLayoutRevision >= 0) return;
    const target: number = this.pendingScrollOffset;
    this.userTouchedReader = false;
    this.restoreInProgress = true;
    this.startReadingRestoreTimer();
    this.scroller.scrollTo({ xOffset: 0, yOffset: target });
    try {
      if (Math.abs(this.scroller.currentOffset().yOffset - target) <= 2) this.cancelReadingRestore();
    } catch (_) {}
  }

  private preserveReadingPositionForRender(page: NexusPage): void {
    if (!this.active || this.webMode || this.webFallback || this.interactiveWeb ||
      this.resumeOffset > 0 || !this.page || page.url !== this.page.url || page.kind !== this.page.kind ||
      !['home', 'listing', 'detail'].includes(page.kind) || (page.kind === 'detail' && this.progressUrl !== page.url)) return;
    if (!this.canReadAccount() || this.libraryActive) {
      // 预览或“我的”已覆盖阅读页时，迟到投影也会重建图片。只保留覆盖前确认的
      // 同页位置供用户继续，不能读取隐藏布局的临时钳制值或在后台滚动。
      const offset: number = this.pendingScrollOffset >= 0 ? this.pendingScrollOffset : (this.scrollPositions.get(page.url) ?? 0);
      if (page.kind === 'detail' && Number.isFinite(offset) && offset > 0 && offset <= 10000000) {
        this.resumeOffset = offset;
        this.cancelReadingRestore();
      }
      return;
    }
    if (this.userTouchedReader) return;
    try {
      const offset: number = this.pendingScrollOffset >= 0 ? this.pendingScrollOffset :
        (this.forceTopPosition ? 0 : this.scroller.currentOffset().yOffset);
      if (!Number.isFinite(offset) || offset <= 0 || offset > 10000000) return;
      this.pendingScrollOffset = offset;
      this.restoreInProgress = true;
      this.restoreLayoutRevision = this.pageRenderRevision + 1;
      this.scrollPositions.set(page.url, offset);
      // 图片重建可能先缩短内容。等新子树布局后再滚动，避免旧布局已达标而过早清除目标。
      this.startReadingRestoreTimer();
    } catch (_) {}
  }

  private onReaderContentLayout(revision: number): void {
    if (revision !== this.pageRenderRevision ||
      (this.restoreLayoutRevision >= 0 && this.restoreLayoutRevision !== revision)) return;
    this.restoreLayoutRevision = -1;
    this.restoreReadingPosition();
  }

  private startReadingRestoreTimer(): void {
    if (this.restoreTimer < 0) {
      const timer: number = setTimeout(() => {
        if (!this.active || this.restoreTimer !== timer) return;
        this.cancelReadingRestore();
      }, 10000);
      this.restoreTimer = timer;
    }
  }

  private prepareReadingResume(page: NexusPage): void {
    if (page.kind !== 'detail' || !this.isReadUrl(page.url) || this.progressUrl === page.url) return;
    this.progressUrl = page.url;
    this.resumeOffset = 0;
    if (this.pendingScrollOffset >= 0) return;
    try {
      const offset: number = SiteLibraryPrefs.readPosition(this.getUIContext().getHostContext() as common.Context, this.url, page.url);
      if (Number.isFinite(offset) && offset >= 160 && offset <= 10000000) this.resumeOffset = offset;
    } catch (_) {}
  }

  private resumeReading(): void {
    if (!this.active || !this.canReadAccount() || this.loading || this.libraryActive || this.webMode || this.webFallback || this.interactiveWeb ||
      this.page?.kind !== 'detail' || this.resumeOffset <= 0) return;
    this.pendingScrollOffset = this.resumeOffset;
    this.resumeOffset = 0;
    this.restoreReadingPosition();
  }

  private cancelReadingRestore(): void {
    if (this.restoreTimer >= 0) clearTimeout(this.restoreTimer);
    this.restoreTimer = -1;
    this.restoreInProgress = false;
    this.restoreLayoutRevision = -1;
    this.pendingScrollOffset = -1;
  }

  private onReaderTouch(): void {
    this.forceTopPosition = false;
    this.cancelReadingRestore();
    this.userTouchedReader = true;
  }

  private onReadingScrollStop(): void {
    if (!this.canReadAccount()) return;
    try { if (this.scroller.currentOffset().yOffset <= 2) this.forceTopPosition = false; } catch (_) {}
    if (this.userTouchedReader && !this.loading) {
      try { if (this.scroller.currentOffset().yOffset > 0) this.resumeOffset = 0; } catch (_) {}
    }
    this.userTouchedReader = false;
    this.rememberReadingPosition();
  }

  private pauseReading(): void {
    this.rememberReadingPosition();
    if (this.restoreInProgress && this.pendingScrollOffset > 0) this.resumeOffset = this.pendingScrollOffset;
    this.cancelReadingRestore();
    this.userTouchedReader = false;
  }

  private startReadingFromTop(): void {
    this.scrollToTop();
  }

  private toggleWebMode(): void {
    if (this.webMode) {
      this.webMode = false;
      this.interactiveWeb = false;
      this.session.invalidate();
      this.readCurrentDocument();
    } else if (this.interactiveWeb) {
      this.webMode = false;
      this.interactiveWeb = false;
    } else {
      this.openWebMode();
    }
  }

  private readCurrentDocument(): void {
    let url: string = '';
    try { url = this.controller.getUrl(); } catch (_) { return; }
    if (this.supportsUrl(url)) this.onDocumentReady(url);
    else {
      this.page = this.makePage('unsupported', '此页面暂不支持原生阅读');
      this.loading = false;
    }
  }

  private startLoadWatchdog(): void {
    this.clearLoadWatchdog();
    const token: number = this.session.token();
    this.scheduleDocumentProbe(token, 8);
    this.loadTimer = setTimeout(() => {
      this.loadTimer = -1;
      this.finishExtractionFailure(token, 'watchdog');
    }, 20000);
  }

  private clearLoadWatchdog(): void {
    if (this.documentTimer >= 0) clearTimeout(this.documentTimer);
    this.documentTimer = -1;
    if (this.loadTimer >= 0) {
      clearTimeout(this.loadTimer);
      this.loadTimer = -1;
    }
  }

  // 慢图片/脚本可能不再触发进度或 pageEnd；只检查现有 DOM，不刷新或另发页面请求。
  private scheduleDocumentProbe(token: number, remaining: number): void {
    if (remaining <= 0) return;
    this.documentTimer = setTimeout(() => {
      if (!this.active || !this.session.isCurrent(token)) return;
      this.documentTimer = -1;
      if (this.terminalDocumentError || (!this.accountFlow && (this.webMode || this.interactiveWeb)) ||
        (!this.loading && !this.webFallback && this.page?.kind !== 'unsupported')) return;
      let current: string = '';
      try { current = this.controller.getUrl(); } catch (_) {}
      if (this.isReadUrl(current)) this.onDocumentReady(current, false);
      this.scheduleDocumentProbe(token, remaining - 1);
    }, 2000);
  }
}
