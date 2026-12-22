import webview from '@ohos.web.webview';
import { inputMethod } from '@kit.IMEKit';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { TOPIC_LIST_TITLE_FONT_SIZE_KEY, TOPIC_LIST_TITLE_FONT_WEIGHT_KEY, TOPIC_LIST_LINE_HEIGHT_RATIO_KEY,
  TOPIC_LIST_ROW_PADDING_KEY, TITLE_FONT_SIZE_DEFAULT, TITLE_FONT_WEIGHT_DEFAULT, LINE_HEIGHT_RATIO_DEFAULT,
  ROW_PADDING_DEFAULT, clampTitleFontSize, normalizeTitleFontWeight, titleLineHeight, secondaryFontSize,
  clampRowPadding } from '../../common/theme/TopicListStylePrefs';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { DiscuzSitePolicy } from '../../services/site/discuz/DiscuzSitePolicy';
import { createDiscuzSearchScript } from '../../services/site/discuz/DiscuzSearchScript';
import { NexusItem, NexusLink } from '../../services/site/nexus/NexusPage';
import { WebSessionManager } from '../../services/web/WebSessionManager';

interface SearchDocument { state: string; title: string; items: NexusItem[]; pages: NexusLink[]; emptyReason?: string; }

@Component
export struct SiteSearchPage {
  onBack: () => void = () => {};
  onOpenPage: (url: string) => void = () => {};
  onLogin: () => void = () => {};
  onReloadReady: (handler: () => void) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private top: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottom: number = 0;
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private listTitleSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_WEIGHT_KEY) private listTitleWeight: number = TITLE_FONT_WEIGHT_DEFAULT;
  @StorageProp(TOPIC_LIST_LINE_HEIGHT_RATIO_KEY) private listLineRatio: number = LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_ROW_PADDING_KEY) private listRowPadding: number = ROW_PADDING_DEFAULT;
  @State private query: string = '';
  @State private phase: string = 'idle';
  @State private items: NexusItem[] = [];
  @State private pages: NexusLink[] = [];
  @State private errorMessage: string = '';
  @State private emptyReason: string = '';
  private scroller: Scroller = new Scroller();
  private controller: webview.WebviewController = new webview.WebviewController();
  private active: boolean = false;
  private generation: number = 0;
  private timer: number = -1;
  private searchTerm: string = '';
  private target: string = '';
  private correctedQuery: boolean = false;
  private probeTimer: number = -1;
  private extractionSerial: number = 0;
  private terminalError: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.onReloadReady(() => { if (this.active && this.target) this.retry(); });
    WebSessionManager.configureCookieAccess('SiteSearch');
  }
  aboutToDisappear(): void { this.active = false; this.generation++; this.clearTimers(); }

  build() {
    Stack() {
      Web({ src: 'about:blank', controller: this.controller })
        .javaScriptAccess(true).domStorageAccess(true)
        .onControllerAttached(() => WebSessionManager.applyUserAgent(this.controller, 'SiteSearch'))
        .onLoadIntercept((event: OnLoadInterceptEvent) => {
          return this.interceptNavigation(event);
        })
        .onPageEnd((event: OnPageEndEvent) => { if (event?.url) this.documentReady(event.url); })
        .onPageVisible((event: OnPageVisibleEvent) => { if (event?.url) this.documentReady(event.url, false); })
        .onErrorReceive((event: OnErrorReceiveEvent) => {
          if ((this.phase === 'loading' || this.phase === 'timeout') && this.isCurrentRequest(event?.request)) {
            this.fail('无法连接搜索服务，请检查网络后重试。');
          }
        })
        .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
          if (!this.isCurrentRequest(event?.request)) return;
          try {
            const status: number = event.response.getResponseCode();
            if (Number.isInteger(status) && status >= 400 && status <= 599) {
              this.fail(`搜索服务返回 HTTP ${status}，请稍后重试。`);
            }
          } catch (_) {}
        })
        .width('100%').height('100%').opacity(0.01).hitTestBehavior(HitTestMode.None)
        .accessibilityLevel('no-hide-descendants')
      Column() {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([$r('app.color.text_primary')])
          }
            .width(44).height(44).backgroundColor(Color.Transparent).accessibilityText('返回')
            .onClick(() => { this.hideKeyboard(); this.onBack(); })
          Row() {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(17).fontColor([$r('app.color.text_secondary')])
            TextInput({ text: this.query, placeholder: '搜索吾爱破解' }).layoutWeight(1).height(40).fontSize(15).maxLength(120)
              .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_secondary'))
              .backgroundColor(Color.Transparent).padding({ left: 8, right: 12 }).cancelButton({ style: CancelButtonStyle.INPUT })
              .enterKeyType(EnterKeyType.Search).onChange((value: string) => { this.query = value; }).onSubmit(() => this.search())
          }.layoutWeight(1).height(40).padding({ left: 12 }).borderRadius(20).backgroundColor($r('app.color.surface_card'))
          Button('搜索', { type: ButtonType.Normal }).width(48).height(44).fontSize(15).fontWeight(FontWeight.Medium)
            .padding({ left: 0, right: 0 })
            .backgroundColor(Color.Transparent).fontColor($r('app.color.ld_accent'))
            .enabled(this.query.trim().length > 0).onClick(() => this.search())
        }.width('100%').height(56).padding({ left: 4, right: PAGE_MARGIN })
        Scroll(this.scroller) {
          Column({ space: CARD_GAP }) {
            if (this.phase === 'idle') {
              this.Message($r('sys.symbol.magnifyingglass'), '搜索吾爱破解', '输入关键词，查找教程、工具与交流帖')
            }
            if (this.phase === 'loading') {
              Column({ space: 12 }) {
                LoadingProgress().width(28).height(28).color($r('app.color.ld_accent'))
                Text('正在搜索…').fontSize(14).fontColor($r('app.color.text_secondary'))
              }.width('100%').padding({ top: 24, bottom: 24 }).borderRadius(CARD_RADIUS)
                .backgroundColor($r('app.color.surface_card'))
            }
            if (this.phase === 'ready' && this.items.length === 0) {
              this.Message($r('sys.symbol.magnifyingglass'), this.emptyTitle(), this.emptyDescription())
            }
            if (this.phase === 'login') {
              this.Message($r('sys.symbol.person'), '登录后继续搜索', '请先登录吾爱破解，再回来搜索')
            }
            if (['error', 'timeout', 'unsupported', 'challenge'].includes(this.phase)) {
              this.Message($r('sys.symbol.exclamationmark_circle'),
                this.phase === 'challenge' ? '搜索需要验证' : (this.phase === 'timeout' ? '搜索响应较慢' : '搜索暂时不可用'),
                this.errorMessage || (this.phase === 'challenge' ? '搜索服务需要验证，请稍后重试' : '暂时无法获取搜索结果，请稍后重试'))
            }
            if (this.items.length > 0) {
              Row() {
                Text('吾爱破解 · 站内帖子').fontSize(13).fontColor($r('app.color.text_secondary')).layoutWeight(1)
                Text(`本页 ${this.items.length} 条`).fontSize(12).fontColor($r('app.color.text_faint'))
              }.width('100%').padding({ left: 4, right: 4, top: 4 })
            }
            if (this.items.length > 0) {
              Column({ space: 4 }) {
                ForEach(this.items, (item: NexusItem) => {
                  Column({ space: 8 }) {
                    Text(item.title).fontSize(clampTitleFontSize(this.listTitleSize))
                      .lineHeight(titleLineHeight(this.listTitleSize, this.listLineRatio))
                      .fontWeight(normalizeTitleFontWeight(this.listTitleWeight)).fontColor($r('app.color.text_primary'))
                      .width('100%').maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (item.meta) {
                      Text(item.meta).fontSize(secondaryFontSize(this.listTitleSize))
                        .lineHeight(secondaryFontSize(this.listTitleSize) + 6).fontColor($r('app.color.text_secondary'))
                        .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.width('100%').padding({ left: CARD_PADDING, right: CARD_PADDING,
                    top: Math.max(8, clampRowPadding(this.listRowPadding)), bottom: Math.max(8, clampRowPadding(this.listRowPadding)) })
                    .borderRadius(12).backgroundColor($r('app.color.surface_card'))
                    .onClick(() => this.onOpenPage(item.url))
                }, (item: NexusItem) => item.url)
              }.width('100%')
            }
            if (this.pages.length > 0) {
              Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
                ForEach(this.pages, (link: NexusLink) => {
                  Button(link.title, { type: ButtonType.Normal }).height(38).margin(4).fontSize(14)
                    .padding({ left: 16, right: 16 }).borderRadius(10).fontColor($r('app.color.ld_accent'))
                    .backgroundColor($r('app.color.surface_card')).onClick(() => this.load(link.url))
                }, (link: NexusLink) => link.url)
              }
            }
          }.width('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: CARD_GAP, bottom: 24 })
        }.width('100%').layoutWeight(1).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring).align(Alignment.Top)
      }.width('100%').height('100%').padding({ top: this.top, bottom: this.bottom }).backgroundColor($r('app.color.page_bg_gray'))
    }.width('100%').height('100%').expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private Message(icon: Resource, title: string, description: string) {
    Column({ space: 10 }) {
      SymbolGlyph(icon).fontSize(30).fontColor([$r('app.color.text_faint')]).margin({ bottom: 4 })
      Text(title).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      Text(description).fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
      if (this.phase === 'login' || ['error', 'timeout', 'unsupported', 'challenge'].includes(this.phase) ||
        (this.phase === 'ready' && this.items.length === 0)) {
        Button(this.phase === 'login' ? '登录吾爱破解' : '重试').height(38).fontSize(14)
          .padding({ left: 24, right: 24 }).margin({ top: 8 }).borderRadius(19)
          .backgroundColor($r('app.color.ld_accent')).fontColor(Color.White)
          .onClick(() => { if (this.phase === 'login') this.onLogin(); else this.retry(); })
      }
    }.width('100%').padding({ left: 24, right: 24, top: 24, bottom: 24 })
      .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  private search(): void {
    const url: string = DiscuzSitePolicy.searchUrl(this.query);
    if (!this.active || !url) return;
    this.hideKeyboard();
    this.searchTerm = DiscuzSitePolicy.searchQuery(url);
    this.query = this.searchTerm;
    this.correctedQuery = false;
    this.load(url);
  }

  private emptyTitle(): string {
    return this.emptyReason === 'no_topics' ? '本页没有吾爱破解帖子' : '没有找到相关帖子';
  }

  private emptyDescription(): string {
    if (this.emptyReason !== 'no_topics') return '换个关键词，或减少搜索词再试试';
    return this.pages.length > 0
      ? '搜索服务本页未返回可阅读的吾爱破解帖子，可以切换页码、换词或重试。'
      : '搜索服务本页未返回可阅读的吾爱破解帖子，可以换个关键词或稍后重试。';
  }

  private hideKeyboard(): void {
    try { this.getUIContext().getFocusController().clearFocus(); } catch (_) {}
    try { inputMethod.getController().stopInputSession().catch(() => {}); } catch (_) {}
  }

  private retry(): void {
    this.hideKeyboard();
    if (this.target) this.load(this.target);
    else this.search();
  }

  private load(url: string): void {
    if (!this.active || !DiscuzSitePolicy.isSearchDocumentUrl(url)) return;
    const query: string = DiscuzSitePolicy.searchQuery(url);
    if (query && query !== this.searchTerm) return;
    if (!query && url !== this.target && !this.pages.some((page: NexusLink) => page.url === url)) return;
    this.generation++;
    this.extractionSerial++;
    this.terminalError = false;
    this.target = url;
    this.errorMessage = '';
    this.emptyReason = '';
    this.phase = 'loading'; this.items = []; this.pages = [];
    this.clearTimers();
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    const token: number = this.generation;
    this.timer = setTimeout(() => {
      if (!this.active || this.generation !== token || this.phase !== 'loading') return;
      this.timer = -1;
      this.phase = 'timeout';
      this.errorMessage = '搜索服务响应较慢，可以继续等待或重试。';
      this.extract(false);
    }, 20000);
    this.scheduleProbe(token, 14);
    try { this.controller.loadUrl(url); } catch (_) { this.fail('搜索页面未能打开，请重试。'); }
  }

  private interceptNavigation(event: OnLoadInterceptEvent): boolean {
    if (!this.active) return true;
    try {
      if (!event || !event.data || !event.data.isMainFrame()) return false;
      const url: string = event.data.getRequestUrl();
      if (url === 'about:blank') return false;
      if (!this.target || this.terminalError || event.data.getRequestMethod().toUpperCase() !== 'GET') return true;
      const candidate: string = DiscuzSitePolicy.searchQuery(url);
      const redirect: boolean = event.data.isRedirect();
      // 先允许论坛声明的搜索跳转；只有提交后的原始URL证实本次请求，才纠正GBK乱码。
      if (redirect && DiscuzSitePolicy.isExternalSearchUrl(url) && !this.correctedQuery &&
        DiscuzSitePolicy.isSearchUrl(this.target) && DiscuzSitePolicy.searchQuery(this.target)) return false;
      if (DiscuzSitePolicy.isSearchDocumentUrl(url) &&
        (candidate ? candidate === this.searchTerm : (url === this.target || redirect || this.sameSearch(url, this.target)))) return false;
      if (DiscuzSitePolicy.isLoginUrl(url) && redirect && this.belongsToTarget(this.controller.getUrl())) {
        this.finishState('login');
      }
      return true;
    } catch (_) { return true; }
  }

  private belongsToTarget(url: string): boolean {
    if (!this.target || !url || url === 'about:blank') return false;
    if (url === this.target) return true;
    try { return url === this.controller.getUrl() && this.controller.getOriginalUrl() === this.target; }
    catch (_) { return false; }
  }

  private isCurrentRequest(request: WebResourceRequest): boolean {
    if (!this.active || !request) return false;
    try { return request.isMainFrame() && this.belongsToTarget(request.getRequestUrl()); }
    catch (_) { return false; }
  }

  private documentReady(url: string, complete: boolean = true): void {
    if (!this.active || this.terminalError || !this.belongsToTarget(url)) return;
    try { if (url !== this.controller.getUrl()) return; } catch (_) { return; }
    const query: string = DiscuzSitePolicy.searchQuery(url);
    if (DiscuzSitePolicy.isExternalSearchUrl(url) && query !== this.searchTerm && !this.correctedQuery &&
      DiscuzSitePolicy.isSearchUrl(this.target)) {
      this.correctedQuery = true;
      this.load(DiscuzSitePolicy.externalSearchUrl(this.searchTerm));
      return;
    }
    this.extract(complete);
  }

  private extract(complete: boolean = true): void {
    if (!this.active || !this.target || this.terminalError) return;
    const token: number = this.generation;
    let url: string = '';
    try { url = this.controller.getUrl(); } catch (_) { return; }
    if (!DiscuzSitePolicy.isSearchDocumentUrl(url) || !this.belongsToTarget(url)) return;
    const query: string = DiscuzSitePolicy.searchQuery(url);
    if (query && query !== this.searchTerm) return;
    const serial: number = ++this.extractionSerial;
    try { this.controller.runJavaScript(createDiscuzSearchScript()).then((raw: string) => {
      if (!this.isCurrentExtraction(token, serial, url)) return;
      if (raw.length > 2000000) throw new Error('Search document too large');
      let value: Object = JSON.parse(raw) as Object;
      if (typeof value === 'string') value = JSON.parse(value as string) as Object;
      const data: SearchDocument = value as SearchDocument;
      if (!data || !['ready', 'login', 'challenge', 'unsupported'].includes(data.state) || !Array.isArray(data.items) ||
        !Array.isArray(data.pages) || data.items.length > 100 || data.pages.length > 20) throw new Error('Invalid search document');
      if (!complete && (data.state === 'unsupported' || (data.state === 'ready' && data.items.length === 0))) return;
      if (data.state !== 'ready') { this.finishState(data.state); return; }
      this.items = data.items.filter((item: NexusItem) => !!item && typeof item.title === 'string' && item.title.length > 0 &&
        item.title.length <= 500 && typeof item.meta === 'string' && item.meta.length <= 800 &&
        typeof item.url === 'string' && DiscuzSitePolicy.isReadUrl(item.url) &&
        (/\/thread-\d+-\d+-\d+\.html(?:#|$)/.test(item.url) || /[?&]mod=viewthread(?:&|$)/.test(item.url)))
        .filter((item: NexusItem, index: number, items: NexusItem[]) => items.findIndex((entry: NexusItem) => entry.url === item.url) === index).slice(0, 50);
      this.pages = data.pages.filter((item: NexusLink) => !!item && typeof item.title === 'string' && typeof item.url === 'string' &&
        item.title.length > 0 && item.title.length <= 40 && item.url !== url && this.sameSearch(item.url, url))
        .filter((item: NexusLink, index: number, items: NexusLink[]) => items.findIndex((entry: NexusLink) => entry.url === item.url) === index);
      this.target = url;
      this.emptyReason = this.items.length === 0 && (data.emptyReason === 'no_topics' || data.emptyReason === 'no_results')
        ? data.emptyReason : '';
      this.phase = 'ready'; this.errorMessage = '';
      this.clearTimers();
    }).catch(() => {
      if (complete && this.isCurrentExtraction(token, serial, url)) {
        this.fail('搜索结果未能解析，请重试。');
      }
    }); } catch (_) {
      if (complete) this.fail('搜索结果未能读取，请重试。');
    }
  }

  private isCurrentExtraction(token: number, serial: number, url: string): boolean {
    if (!this.active || this.terminalError || token !== this.generation || serial !== this.extractionSerial) return false;
    try { return url === this.controller.getUrl() && this.belongsToTarget(url); } catch (_) { return false; }
  }

  private clearTimers(): void {
    clearTimeout(this.timer); clearTimeout(this.probeTimer);
    this.timer = -1; this.probeTimer = -1;
  }

  private finishState(phase: string): void {
    this.clearTimers();
    this.extractionSerial++;
    this.terminalError = true;
    this.phase = phase;
    this.emptyReason = '';
    this.items = []; this.pages = []; this.errorMessage = '';
  }

  private fail(message: string): void {
    this.finishState('error');
    this.errorMessage = message;
  }

  private scheduleProbe(token: number, remaining: number): void {
    if (remaining <= 0) return;
    this.probeTimer = setTimeout(() => {
      if (!this.active || token !== this.generation || this.terminalError || !['loading', 'timeout'].includes(this.phase)) return;
      this.probeTimer = -1;
      try { this.documentReady(this.controller.getUrl(), false); } catch (_) {}
      if (token === this.generation && !this.terminalError) this.scheduleProbe(token, remaining - 1);
    }, 2000);
  }

  private sameSearch(candidate: string, current: string): boolean {
    if (!DiscuzSitePolicy.isSearchDocumentUrl(candidate)) return false;
    const query: string = DiscuzSitePolicy.searchQuery(candidate);
    if (query) return query === this.searchTerm;
    const id: RegExpMatchArray | null = current.match(/[?&]searchid=([1-9]\d*)/);
    const targetId: RegExpMatchArray | null = candidate.match(/[?&]searchid=([1-9]\d*)/);
    return id !== null && targetId !== null && id[1] === targetId[1];
  }
}
