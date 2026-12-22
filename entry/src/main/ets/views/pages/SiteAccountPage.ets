import { NexusImage } from '../components/NexusImage';
import webview from '@ohos.web.webview';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { ForumProvider } from '../../services/site/ForumProvider';
import { NexusBlock, NexusLink } from '../../services/site/nexus/NexusPage';
import { NexusSitePolicy } from '../../services/site/nexus/NexusSitePolicy';
import { DiscuzSitePolicy } from '../../services/site/discuz/DiscuzSitePolicy';
import { SiteAccountClassification, SiteAccountPagePolicy, SiteAccountRoute } from '../../services/site/reader/SiteAccountPagePolicy';
import { SiteAccountDocument, SiteAccountField, SiteAccountItem, SiteAccountPageSession } from '../../services/site/reader/SiteAccountPageSession';
import { SiteAccountSnapshot, SiteAccountStore } from '../../services/site/reader/SiteAccountStore';
import { createSiteAccountPageScript } from '../../services/site/reader/SiteAccountPageScript';
import { WebSessionManager } from '../../services/web/WebSessionManager';

@Component
export struct SiteAccountPage {
  baseUrl: string = '';
  @Prop siteName: string = '';
  route: SiteAccountRoute = { kind: 'profile', url: '', explicit: false };
  onBack: () => void = () => {};
  onOpenAccountPage: () => void = () => {};
  onOpenAccountSection: (route: SiteAccountRoute) => void = () => {};
  onOpenPage: (url: string) => void = () => {};
  onOpenImages: (urls: string[], index: number) => void = () => {};
  onOpenWeb: (url: string) => void = () => {};
  onReloadReady: (handler: () => void) => void = () => {};
  canReadAccount: () => boolean = () => true;
  @StorageProp(SYS_TOP_INSET_KEY) private top: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottom: number = 0;
  @State private phase: string = 'idle';
  @State private document: SiteAccountDocument | undefined = undefined;
  @State private error: string = '';
  private controller: webview.WebviewController = new webview.WebviewController();
  private scroller: Scroller = new Scroller();
  private session: SiteAccountPageSession = new SiteAccountPageSession('');
  private active: boolean = false;
  private attached: boolean = false;
  private started: boolean = false;
  private target: string = '';
  private serial: number = 0;
  private timer: number = -1;
  private loadingToken: number = -1;
  private navigationPending: boolean = false;
  private stopAccount?: () => void = undefined;

  aboutToAppear(): void {
    this.active = true;
    this.session = new SiteAccountPageSession(this.baseUrl);
    this.stopAccount = SiteAccountStore.subscribe(this.baseUrl, () => this.accountChanged());
    this.onReloadReady(() => this.loginReturned());
    WebSessionManager.configureCookieAccess('SiteAccount');
    if (this.attached && !this.started) this.start(this.route.explicit);
  }

  aboutToDisappear(): void {
    this.active = false;
    this.stopAccount?.(); this.stopAccount = undefined;
    this.clearPending(); this.session.dispose(); this.document = undefined;
  }

  build() {
    Stack() {
      Web({ src: 'about:blank', controller: this.controller })
        .javaScriptAccess(true).domStorageAccess(true)
        .onControllerAttached(() => {
          this.attached = true;
          WebSessionManager.applyUserAgent(this.controller, 'SiteAccount');
          if (this.active && !this.started) this.start(this.route.explicit);
        })
        .onLoadIntercept((event: OnLoadInterceptEvent) => this.interceptNavigation(event))
        .onInterceptRequest((event: OnInterceptRequestEvent) => {
          if (this.allowsResource(event?.request)) return undefined;
          const response: WebResourceResponse = new WebResourceResponse();
          response.setResponseCode(204); response.setResponseData('');
          response.setResponseMimeType('text/plain'); response.setResponseEncoding('utf-8');
          return response;
        })
        .onPageEnd((event: OnPageEndEvent) => { if (event?.url) this.documentReady(event.url); })
        .onErrorReceive((event: OnErrorReceiveEvent) => {
          if (this.isCurrentRequest(event?.request)) this.fail('页面加载失败，请检查网络后手动重试。');
        })
        .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
          if (!this.isCurrentRequest(event?.request)) return;
          try { if (event.response.getResponseCode() >= 400) this.fail('站点暂时无法提供此页面，请稍后手动重试。'); } catch (_) {}
        })
        .width('100%').height('100%').opacity(0.01).hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
      Column() {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([$r('app.color.text_primary')])
          }.width(44).height(44).backgroundColor(Color.Transparent).accessibilityText('返回').onClick(() => this.onBack())
          Text(this.document?.title || this.sectionTitle()).fontSize(18).fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Button('刷新').height(44).fontSize(14).backgroundColor(Color.Transparent).fontColor($r('app.color.ld_accent'))
            .enabled(this.phase !== 'loading').onClick(() => this.start(true))
        }.width('100%').height(56).padding({ right: PAGE_MARGIN })
        Scroll(this.scroller) {
          Column({ space: CARD_GAP }) {
            if (this.route.kind === 'favorites' && ForumProvider.kind(this.baseUrl) === 'discuz' &&
              ForumProvider.kind(this.route.url) === 'discuz' && SiteAccountPagePolicy.classify(this.route.url)?.kind === 'favorites') {
              Row({ space: 4 }) {
                this.FavoriteType('主题', 'thread')
                this.FavoriteType('版块', 'forum')
              }.width('100%').padding(4).borderRadius(12).backgroundColor($r('app.color.surface_muted'))
            }
            if (SiteAccountPagePolicy.classify(this.route.url)?.interaction === 'explicit') {
              Text('打开、翻页或刷新后，站点可能将消息或通知标为已读，并清除提醒。')
                .fontSize(12).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
            }
            if (this.phase === 'loading') {
              LoadingProgress().width(30).height(30).color($r('app.color.ld_accent')).margin(24)
            } else if (this.phase !== 'ready') {
              Column({ space: 12 }) {
                Text(this.stateTitle()).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
                Text(this.error || this.document?.meta || this.stateDescription()).fontSize(14).lineHeight(22)
                  .fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
                if (this.phase === 'login' || this.phase === 'unsupported' || this.phase === 'forbidden') {
                  Button('登录或确认账号').height(40).backgroundColor($r('app.color.ld_accent')).fontColor(Color.White)
                    .onClick(() => this.onOpenAccountPage())
                }
                if (this.phase === 'continue' || this.phase === 'error' || this.phase === 'unsupported') {
                  Button(this.phase === 'continue' ? '继续加载' : '重试')
                    .height(40).backgroundColor($r('app.color.ld_accent')).fontColor(Color.White)
                    .onClick(() => this.start(true))
                }
              }.width('100%').padding(24).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
            }
            if (this.document && this.phase === 'ready') {
              if (this.document.meta) {
                Text(this.document.meta).fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary')).width('100%')
              }
              if (this.document.fields.length > 0) {
                Column() {
                  ForEach(this.document.fields, (field: SiteAccountField, index: number) => {
                    Row({ space: 12 }) {
                      Text(field.label).fontSize(14).lineHeight(22).fontColor($r('app.color.text_secondary')).width(92)
                      Text(field.value).fontSize(15).lineHeight(22).fontColor($r('app.color.text_primary')).layoutWeight(1)
                    }.width('100%').padding({ top: 14, bottom: 14 })
                      .border({ width: { bottom: index < (this.document?.fields.length ?? 0) - 1 ? 0.5 : 0 },
                        color: $r('app.color.border') })
                  }, (field: SiteAccountField) => field.label)
                }.width('100%').padding({ left: CARD_PADDING, right: CARD_PADDING })
                  .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
              }
              if (this.document.blocks.length > 0) {
                Column({ space: 12 }) {
                  ForEach(this.document.blocks, (block: NexusBlock, index: number) => {
                    if (block.type === 'image') {
                      NexusImage({ url: block.url, label: block.text, imageWidth: block.width ?? 0, imageHeight: block.height ?? 0,
                        onOpen: () => this.openImage(block.url), onOpenWeb: () => this.openImage(block.url) })
                    } else {
                      Text(block.text).fontSize(block.type === 'postHeader' ? 13 : 16).lineHeight(26)
                        .fontColor(block.type === 'link' || block.type === 'webLink' ? $r('app.color.ld_accent') : $r('app.color.text_primary'))
                        .copyOption(CopyOptions.InApp).width('100%')
                        .onClick(() => this.openBlock(block))
                    }
                  }, (block: NexusBlock, index: number) => `${index}_${block.type}`)
                }.width('100%').padding(CARD_PADDING)
                  .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
              }
              ForEach(this.document.items, (item: SiteAccountItem) => {
                Column({ space: 7 }) {
                  Row({ space: 8 }) {
                    Text(item.title).fontSize(16).lineHeight(24).fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary')).layoutWeight(1)
                    if (item.hasUnread) {
                      Text(item.unreadCount === undefined ? '未读' : `${item.unreadCount} 条未读`).fontSize(11).fontColor($r('app.color.ld_accent'))
                    }
                  }.width('100%')
                  if (item.summary && item.summary !== item.title) {
                    Text(item.summary).fontSize(14).lineHeight(22).fontColor($r('app.color.text_secondary')).width('100%')
                  }
                  if (item.meta) { Text(item.meta).fontSize(12).fontColor($r('app.color.text_faint')).width('100%') }
                }.width('100%').padding(CARD_PADDING).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
                  .onClick(() => this.openItem(item))
              }, (item: SiteAccountItem) => `${item.id}_${item.url}`)
            }
            if (this.document && this.document.pages.length > 0) {
              Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center }) {
                ForEach(this.document.pages, (link: NexusLink) => {
                  Button(link.title).height(38).margin(4).fontSize(14).fontColor($r('app.color.ld_accent'))
                    .backgroundColor($r('app.color.surface_card')).onClick(() => this.openPage(link.url))
                }, (link: NexusLink) => link.url)
              }
            }
          }.width('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: CARD_GAP, bottom: 24 })
        }.layoutWeight(1).width('100%').scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring).align(Alignment.Top)
      }.width('100%').height('100%').padding({ top: this.top, bottom: this.bottom }).backgroundColor($r('app.color.page_bg_gray'))
    }.width('100%').height('100%').expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private FavoriteType(label: string, type: 'thread' | 'forum') {
    Button(label, { type: ButtonType.Normal }).layoutWeight(1).height(36).fontSize(14)
      .fontWeight(this.route.url.includes(`type=${type}`) ? FontWeight.Medium : FontWeight.Regular)
      .backgroundColor(this.route.url.includes(`type=${type}`) ? $r('app.color.surface_card') : Color.Transparent)
      .fontColor(this.route.url.includes(`type=${type}`) ? $r('app.color.ld_accent') : $r('app.color.text_secondary'))
      .borderRadius(10).enabled(this.phase !== 'loading').accessibilityText(`${label}收藏`)
      .onClick(() => this.openFavoriteType(type))
  }

  private start(explicit: boolean): void {
    if (!this.active || !this.attached || !this.canReadAccount()) return;
    this.started = true;
    this.clearPending(); this.document = undefined; this.error = '';
    const account: SiteAccountSnapshot = SiteAccountStore.read(this.baseUrl);
    if (account.state !== 'signedIn' || !account.uid) { this.session.invalidate(); this.phase = 'login'; return; }
    const classification: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(this.route.url);
    if (classification?.interaction === 'explicit' && !explicit) { this.session.invalidate(); this.phase = 'continue'; return; }
    const token: number | undefined = this.session.begin({ kind: this.route.kind, url: this.route.url, explicit });
    if (token === undefined) { this.phase = 'unsupported'; return; }
    this.loadingToken = token; this.target = this.route.url; this.phase = 'loading'; this.navigationPending = true;
    this.scroller.scrollTo({ xOffset: 0, yOffset: 0 });
    this.timer = setTimeout(() => {
      if (this.active && this.canReadAccount() && this.phase === 'loading' && this.session.current(token, this.target))
        this.fail('页面响应较慢，请稍后手动重试。');
    }, 20000);
    try { this.controller.loadUrl(this.target); } catch (_) { this.fail('页面未能打开，请手动重试。'); }
  }

  private openFavoriteType(type: 'thread' | 'forum'): void {
    if (!this.active || !this.canReadAccount() || this.route.kind !== 'favorites' ||
      ForumProvider.kind(this.baseUrl) !== 'discuz' || ForumProvider.kind(this.route.url) !== 'discuz' ||
      SiteAccountPagePolicy.classify(this.route.url)?.kind !== 'favorites') return;
    const account: SiteAccountSnapshot = SiteAccountStore.read(this.baseUrl);
    const routeUid: string = SiteAccountPagePolicy.accountUid(this.route.url);
    if (account.state !== 'signedIn' || !account.uid || (routeUid && routeUid !== account.uid) ||
      this.session.accountUid() !== account.uid || this.session.identityRevision() !== SiteAccountStore.identityRevision(this.baseUrl)) return;
    const url: string = `${ForumProvider.normalize(this.baseUrl)}/home.php?mod=space&uid=${account.uid}&do=favorite&type=${type}`;
    if (SiteAccountPagePolicy.classify(url)?.kind !== 'favorites') return;
    this.route = { kind: 'favorites', url, explicit: true };
    this.start(true);
  }

  private loginReturned(): void {
    if (!this.active || !this.canReadAccount()) return;
    this.clearPending(); this.session.invalidate(); this.document = undefined;
    if (SiteAccountPagePolicy.classify(this.route.url)?.interaction === 'explicit') { this.phase = 'continue'; return; }
    this.start(false);
  }

  private accountChanged(): void {
    if (!this.active || this.session.identityRevision() < 0 ||
      this.session.identityRevision() === SiteAccountStore.identityRevision(this.baseUrl)) return;
    this.clearPending(); this.session.invalidate(); this.document = undefined; this.error = '';
    this.phase = SiteAccountStore.read(this.baseUrl).state === 'signedIn' ? 'continue' : 'login';
  }

  private clearPending(): void {
    clearTimeout(this.timer); this.timer = -1; this.serial++; this.navigationPending = false;
    try { this.controller.stop(); } catch (_) {}
  }

  private interceptNavigation(event: OnLoadInterceptEvent): boolean {
    if (!this.active || !this.canReadAccount()) return true;
    try {
      if (!event?.data) return true;
      const request: WebResourceRequest = event.data;
      if (request.getRequestMethod().toUpperCase() !== 'GET') return true;
      if (!request.isMainFrame()) return false;
      const url: string = request.getRequestUrl();
      if (url === 'about:blank') return false;
      if (this.phase !== 'loading') return true;
      if ((DiscuzSitePolicy.isLoginUrl(url) || NexusSitePolicy.isLoginUrl(url)) && request.isRedirect()) {
        this.clearPending(); this.session.invalidate(); this.phase = 'login'; return true;
      }
      if (this.navigationPending && this.session.current(this.loadingToken, url)) { this.navigationPending = false; return false; }
      return true;
    } catch (_) { return true; }
  }

  private allowsResource(request: WebResourceRequest): boolean {
    if (!this.active || !this.canReadAccount()) return false;
    try {
      if (!request || request.getRequestMethod().toUpperCase() !== 'GET') return false;
      const url: string = request.getRequestUrl();
      if (url === 'about:blank') return true;
      if (request.isMainFrame()) return this.phase === 'loading' && this.session.current(this.loadingToken, url);
      // Account pages are static DOM readers. Scripts, XHR, iframe documents and dynamic GET endpoints cannot refresh reminders.
      if (ForumProvider.kind(url) !== ForumProvider.kind(this.baseUrl) || /[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
      return /^https:\/\/(?:www\.)?(?:tangpt\.top|52pojie\.cn)(?::443)?\/[a-z0-9_./-]+\.(?:css|png|jpe?g|gif|webp|avif|bmp|woff2?|ttf)(?:\?[a-z0-9_=&.-]{0,120})?$/i.test(url) &&
        !/(?:passkey|password|token|auth|csrf|response|download|announce)/i.test(url);
    } catch (_) { return false; }
  }

  private isCurrentRequest(request: WebResourceRequest): boolean {
    if (!this.active || !this.canReadAccount() || this.phase !== 'loading') return false;
    try { return !!request && request.isMainFrame() && this.session.current(this.loadingToken, request.getRequestUrl()); } catch (_) { return false; }
  }

  private documentReady(url: string): void {
    if (!this.active || !this.canReadAccount() || this.phase !== 'loading' || !this.session.current(this.loadingToken, url)) return;
    try { if (!SiteAccountPagePolicy.sameDocument(this.controller.getUrl(), url)) return; } catch (_) { return; }
    const token: number = this.loadingToken;
    const serial: number = ++this.serial;
    this.navigationPending = false;
    try { this.controller.runJavaScript(createSiteAccountPageScript(this.route.kind, this.session.accountUid(), this.session.identityRevision()))
      .then((raw: string) => {
        if (!this.active || !this.canReadAccount() || serial !== this.serial || this.phase !== 'loading' || !this.session.current(token, url)) return;
        try { if (!SiteAccountPagePolicy.sameDocument(url, this.controller.getUrl())) return; } catch (_) { return; }
        const document: SiteAccountDocument | undefined = this.session.accept(raw, token, url);
        if (!document) { this.fail('此页面暂时无法识别，请手动重试。'); return; }
        this.clearPending(); this.document = document; this.phase = document.state;
      }).catch(() => { if (this.active && this.canReadAccount() && serial === this.serial && this.session.current(token, url)) this.fail('页面未能读取，请手动重试。'); });
    } catch (_) { this.fail('页面未能读取，请手动重试。'); }
  }

  private fail(message: string): void {
    this.clearPending(); this.session.invalidate(); this.document = undefined; this.phase = 'error'; this.error = message;
  }

  private openPage(url: string): void {
    if (!this.active || !this.canReadAccount()) return;
    const route: SiteAccountRoute | undefined = this.session.page(url);
    if (route) { this.route = route; this.start(true); }
  }

  private openItem(item: SiteAccountItem): void {
    if (!this.active || !this.canReadAccount() || !this.document?.items.some((value: SiteAccountItem) => value.id === item.id && value.url === item.url)) return;
    if (item.target === 'reader') this.onOpenPage(item.url);
    else if (item.target === 'web') this.onOpenWeb(item.url);
    else {
      const next: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(item.url);
      if (next) this.onOpenAccountSection({ kind: next.kind, url: item.url, explicit: true });
    }
  }

  private openImage(url: string): void {
    if (!this.active || !this.canReadAccount() || !this.document) return;
    const urls: string[] = this.document.blocks.filter((block: NexusBlock) => block.type === 'image').map((block: NexusBlock) => block.url);
    const index: number = urls.indexOf(url);
    if (index >= 0) this.onOpenImages(urls, index);
  }

  private openBlock(block: NexusBlock): void {
    if (!this.active || !this.canReadAccount() || !this.document?.blocks.some((value: NexusBlock) => value.url === block.url && value.type === block.type)) return;
    if (block.type === 'webLink') this.onOpenWeb(block.url);
    if (block.type === 'link') {
      const next: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(block.url);
      if (next) this.onOpenAccountSection({ kind: next.kind, url: block.url, explicit: true }); else this.onOpenPage(block.url);
    }
  }

  private sectionTitle(): string {
    if (this.route.kind === 'profile') return '账号资料';
    if (this.route.kind === 'topics') return '我的主题';
    if (this.route.kind === 'replies') return '我的回复';
    if (this.route.kind === 'notifications') return '通知';
    if (this.route.kind === 'favorites') return '账号收藏';
    return this.route.kind === 'message' ? '消息详情' : (ForumProvider.kind(this.baseUrl) === 'tangpt' ? '站内消息' : '私信');
  }

  private stateTitle(): string {
    if (this.phase === 'login') return '请先确认本站账号';
    if (this.phase === 'continue') return '点此继续加载';
    if (this.phase === 'empty') return '本页没有内容';
    if (this.phase === 'forbidden') return '暂时没有访问权限';
    if (this.phase === 'error') return '页面加载失败';
    return '暂不支持此页面';
  }

  private stateDescription(): string {
    if (this.phase === 'login') return '登录或确认当前账号后返回此页。';
    if (this.phase === 'continue') return '账号状态已变化，请主动继续或刷新。';
    if (this.phase === 'empty') return '站点显示此页暂无内容。';
    if (this.phase === 'forbidden') return '站点限制了此账号访问当前内容。';
    return '页面结构尚未识别，当前结果不代表没有数据。';
  }
}
