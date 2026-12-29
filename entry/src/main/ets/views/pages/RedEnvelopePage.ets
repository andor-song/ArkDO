import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { RedEnvelopeClaim, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { ChallengeState } from '../../services/network/NetworkTypes';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { RedEnvelopeController, RedEnvelopePhase } from '../../services/credit/RedEnvelopeController';
import { RedEnvelopeLink } from '../../services/credit/RedEnvelopeLink';
import { RedEnvelopeService } from '../../services/credit/RedEnvelopeService';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { LdcCreditService } from '../../services/credit/LdcCreditService';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';
import { LdcCreditWebHost } from '../components/LdcCreditWebHost';

@Component
export struct RedEnvelopePage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  envelopeId: string = '';
  // 由搜索独立 Navigation 创建时，只有搜索浮层可见才读取；不依赖导航子树中的动态 Prop。
  searchHost: boolean = false;
  onBack: () => void = () => {};
  onOpenWeb: (url: string) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private topInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottomInset: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onOverlayChanged') private imageViewerVisible: boolean = false;
  @State private phase: RedEnvelopePhase = RedEnvelopePhase.LOADING;
  @State private detail?: RedEnvelopeDetail = undefined;
  @State private amount: string = '';
  @State private status: string = 'unknown';
  @State private message: string = '';
  @State private loading: boolean = false;
  @State private claiming: boolean = false;
  @State private needsVerification: boolean = false;
  @State private recordsStale: boolean = false;
  @State private interactive: boolean = false;
  @State private hostLoading: boolean = true;
  @State private hostError: string = '';
  @State private navTarget: string = '';
  @State private visibleClaims: number = 20;
  private bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private flow?: RedEnvelopeController;
  private currentDocument: string = '';
  private active: boolean = false;
  private hostReady: boolean = false;
  private loginTimer: number = -1;
  private statusTimer: number = -1;
  private loginPolls: number = 0;
  private loginChecking: boolean = false;
  private loginGeneration: number = 0;
  private navigationSequence: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.flow = new RedEnvelopeController(this.envelopeId, new RedEnvelopeService(this.bridge));
    this.flow.onChange = () => this.sync();
    this.onOverlayChanged();
    this.lifecycle.start(() => this.onResume(), () => this.onPause());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.lifecycle.destroy();
    this.onPause();
    this.flow?.dispose();
  }

  private onPause(): void {
    this.loginGeneration++;
    this.loginChecking = false;
    this.stopLoginPolling();
    if (this.statusTimer >= 0) {
      clearInterval(this.statusTimer);
      this.statusTimer = -1;
    }
    // 不取消已发出的 POST 的全局落盘结果，只撤销本页的读结果和领取资格。
    this.flow?.invalidateRead();
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.TopStart }) {
      // Web 必须在底层；登录时才接受触摸。顶部和底部给导航/手势栏留出空间。
      Column() {
        LdcCreditWebHost({
          bridge: this.bridge,
          initialUrl: LinuxDoConstants.CREDIT_BOOTSTRAP_URL,
          navTarget: this.navTarget,
          interactive: this.interactive,
          onPageStarted: () => { this.onDocumentStarted(); },
          onPageSettled: (url: string) => { this.onDocumentReady(url); },
          onReady: () => {
            if (!this.active || this.hostReady) { return; }
            this.hostReady = true;
            this.hostLoading = false;
            this.hostError = '';
            this.checkLogin();
          },
          onLoadFailed: () => {
            if (this.active) {
              this.onDocumentStarted();
              this.hostLoading = false;
              this.hostError = '连接 Credit 失败，请检查网络后重试';
            }
          }
        })
      }
      .width('100%')
      .height('100%')
      .padding({ top: this.topInset + 56, bottom: this.bottomInset })

      Column() {
        this.TitleBar()
        if (this.interactive) {
          if (this.hostError.length > 0) {
            Text(this.hostError)
              .fontSize(14)
              .fontColor($r('app.color.text_primary'))
              .padding(16)
              .width('100%')
              .backgroundColor($r('app.color.page_bg'))
          }
          Blank().layoutWeight(1).hitTestBehavior(HitTestMode.None)
        } else {
          Scroll() {
            Column({ space: 16 }) {
              if (this.detail) {
                this.EnvelopeCard(this.detail)
                this.ClaimsCard(this.detail)
              } else {
                this.EmptyState()
              }
              if (this.hostError.length > 0 || this.message.length > 0) {
                Text(this.hostError || this.message)
                  .fontSize(14)
                  .fontColor($r('app.color.text_secondary'))
                  .lineHeight(21)
                  .textAlign(TextAlign.Center)
                  .width('100%')
                  .accessibilityText(this.hostError || this.message)
              }
              Button('在应用内查看网页', { type: ButtonType.Normal })
                .fontSize(14)
                .fontColor(this.accent.color)
                .backgroundColor(Color.Transparent)
                .height(44)
                .enabled(!this.claiming)
                .onClick(() => this.onOpenWeb(RedEnvelopeLink.url(this.envelopeId)))
            }
            .constraintSize({ maxWidth: 600 })
            .width('100%')
            .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 16, bottom: 20 })
          }
          .layoutWeight(1)
          .width('100%')
          .scrollBar(BarState.Off)
          .backgroundColor($r('app.color.page_bg_gray'))
          this.ActionBar()
        }
      }
      .width('100%')
      .height('100%')
      .padding({ top: this.topInset })
      .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onShown(() => this.lifecycle.setShown(true))
    .onHidden(() => this.lifecycle.setShown(false))
  }

  @Builder
  private TitleBar() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left'))
          .fontSize(20)
          .fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44)
      .backgroundColor(Color.Transparent)
      .accessibilityText(this.interactive ? '返回红包' : '返回')
      .onClick(() => this.interactive ? this.returnFromLogin() : this.onBack())
      Column({ space: 2 }) {
        Text(this.interactive ? '登录与验证' : 'LDC 红包')
          .fontSize(17).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
        Text('LINUX DO Credit')
          .fontSize(12).fontColor($r('app.color.text_secondary'))
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Button(this.interactive ? '返回红包' : (this.loading ? '刷新中' : '刷新'), { type: ButtonType.Normal })
        .fontSize(14)
        .fontColor(this.accent.color)
        .backgroundColor(Color.Transparent)
        .height(44)
        .enabled(!this.claiming && !this.loading)
        .onClick(() => this.interactive ? this.returnFromLogin() : this.refresh())
    }
    .width('100%').height(56)
    .padding({ left: 8, right: 12 })
    .backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private EnvelopeCard(detail: RedEnvelopeDetail) {
    Column({ space: 12 }) {
      Text(detail.envelope.type === 'random' ? '拼手气红包' : '普通红包')
        .fontSize(13).fontColor('#FFE3BD')
      Text(detail.envelope.creatorUsername.length > 0 ? `${detail.envelope.creatorUsername} 的红包` : 'LDC 红包')
        .fontSize(16).fontColor(Color.White)
        .textAlign(TextAlign.Center).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(detail.envelope.greeting || '祝你好运')
        .fontSize(24).fontWeight(FontWeight.Bold).fontColor(Color.White)
        .textAlign(TextAlign.Center).width('100%')
      if (this.amount.length > 0) {
        Text(`${this.amount} LDC`)
          .fontSize(32).fontWeight(FontWeight.Bold).fontColor('#FFE3BD')
          .textAlign(TextAlign.Center).width('100%')
        Text('已存入你的 Credit 余额')
          .fontSize(14).fontColor('#FFE3BD')
      } else {
        Text(this.statusLabel())
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor('#FFE3BD')
          .textAlign(TextAlign.Center)
      }
      Text(`剩余 ${detail.envelope.remainingCount} / ${detail.envelope.totalCount} 个 · 共 ${detail.envelope.totalAmount} LDC`)
        .fontSize(13).fontColor('#FFE3BD').textAlign(TextAlign.Center)
      Text(`有效期至 ${this.dateLabel(detail.envelope.expiresAt)}`)
        .fontSize(12).fontColor('#FFE3BD').textAlign(TextAlign.Center)
    }
    .width('100%')
    .padding({ left: 24, right: 24, top: 28, bottom: 28 })
    .backgroundColor('#A93330')
    .borderRadius(CARD_RADIUS + 4)
  }

  @Builder
  private ClaimsCard(detail: RedEnvelopeDetail) {
    Column({ space: 14 }) {
      Text(`领取记录 · ${detail.claims.length}`)
        .fontSize(16).fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary')).width('100%')
      if (this.recordsStale) {
        Text('到账已确认，以下记录可能尚未更新')
          .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
        Button('重试记录（仅查询）', { type: ButtonType.Normal })
          .fontColor(this.accent.fill).backgroundColor(Color.Transparent)
          .enabled(!this.loading && !this.claiming).onClick(() => this.flow?.load())
      }
      if (detail.claims.length === 0) {
        Text('还没有领取记录')
          .fontSize(14).fontColor($r('app.color.text_secondary')).width('100%')
      }
      ForEach(detail.claims.slice(0, this.visibleClaims), (claim: RedEnvelopeClaim) => {
        Row({ space: 12 }) {
          Column({ space: 4 }) {
            Text(claim.username || '社区用户')
              .fontSize(14).fontColor($r('app.color.text_primary'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.dateLabel(claim.claimedAt))
              .fontSize(12).fontColor($r('app.color.text_secondary'))
          }
          .layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(`${claim.amount} LDC`)
            .fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.ldc_income'))
        }
        .width('100%')
      }, (claim: RedEnvelopeClaim) => claim.id)
      if (detail.claims.length > this.visibleClaims) {
        Button('查看更多记录', { type: ButtonType.Normal })
          .fontSize(14).fontColor(this.accent.color)
          .backgroundColor(Color.Transparent).height(44)
          .onClick(() => { this.visibleClaims += 20; })
      }
    }
    .width('100%').padding(20)
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private EmptyState() {
    Column({ space: 16 }) {
      if (this.hostLoading || this.loading) {
        LoadingProgress().width(36).height(36).color(this.accent.color)
      } else {
        Text('福').fontSize(40).fontWeight(FontWeight.Bold).fontColor('#A93330')
      }
      Text(this.hostLoading || this.loading ? '正在打开红包' :
        (this.phase === RedEnvelopePhase.LOGIN ? '登录后查看这个红包' : '暂时无法打开红包'))
        .fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)
      if (this.phase === RedEnvelopePhase.LOGIN) {
        Text('使用 LINUX DO 账号登录 Credit，完成后会回到这里')
          .fontSize(14).fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center).lineHeight(22)
      }
    }
    .width('100%').padding({ left: 24, right: 24, top: 56, bottom: 40 })
  }

  @Builder
  private ActionBar() {
    Column({ space: 8 }) {
      Button(this.actionLabel())
        .width('100%').height(48)
        .fontSize(16).fontWeight(FontWeight.Medium)
        .fontColor(Color.White).backgroundColor('#A93330')
        .enabled(this.actionEnabled())
        .onClick(() => this.performAction())
      if (this.status === 'active' && this.phase === RedEnvelopePhase.READY) {
        Text('点击领取后查看到账金额')
          .fontSize(12).fontColor($r('app.color.text_secondary'))
      }
    }
    .width('100%')
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 12, bottom: Math.max(12, this.bottomInset) })
    .backgroundColor($r('app.color.page_bg'))
  }

  private statusLabel(): string {
    if (this.status === 'expired') { return '红包已过期'; }
    if (this.status === 'finished') { return '红包已领完'; }
    if (this.status === 'uncertain') { return '领取结果待确认'; }
    return '打开红包，看看你的手气';
  }

  private actionLabel(): string {
    if (this.claiming) { return this.amount.length > 0 ? '已领取，正在更新记录' : '正在领取…'; }
    if (this.loading || this.hostLoading) { return '正在加载…'; }
    if (this.needsVerification) { return '完成访问验证'; }
    if (this.phase === RedEnvelopePhase.LOGIN) { return '登录 Credit'; }
    if (this.hostError.length > 0 || this.phase === RedEnvelopePhase.ERROR) { return '重新加载'; }
    if (this.status === 'uncertain') { return '查询领取结果'; }
    if (this.status === 'claimed') { return '已领取'; }
    if (this.status === 'expired') { return '已过期'; }
    if (this.status === 'finished') { return '已领完'; }
    if (!this.flow?.canClaim()) { return '仅查看红包'; }
    return '领取红包';
  }

  private actionEnabled(): boolean {
    return !this.hostLoading && !this.loading && !this.claiming &&
      (this.phase !== RedEnvelopePhase.READY || this.needsVerification || this.hostError.length > 0 ||
        (this.status === 'active' && this.flow?.canClaim() === true) || this.status === 'uncertain');
  }

  private performAction(): void {
    if (!this.lifecycle.canRead()) { return; }
    if (this.needsVerification || this.phase === RedEnvelopePhase.LOGIN) {
      this.beginLogin();
    } else if (this.hostError.length > 0 || this.phase === RedEnvelopePhase.ERROR || this.status === 'uncertain') {
      this.refresh();
    } else {
      this.flow?.claim();
    }
  }

  private sync(): void {
    if (!this.lifecycle.canRead() || !this.flow) { return; }
    this.phase = this.flow.phase;
    this.detail = this.flow.detail;
    this.amount = this.flow.amount();
    this.status = this.flow.status();
    this.message = this.flow.message;
    this.loading = this.flow.loading;
    this.claiming = this.flow.claiming;
    this.needsVerification = this.flow.needsVerification;
    this.recordsStale = this.flow.recordsStale;
  }

  private refresh(): void {
    if (!this.lifecycle.canRead() || this.claiming || this.loading) { return; }
    if (this.hostError.length > 0 || !this.hostReady) {
      this.navigate(LinuxDoConstants.CREDIT_BOOTSTRAP_URL);
    } else {
      this.loginGeneration++;
      this.loginChecking = false;
      this.flow?.invalidateRead();
      this.checkLogin();
    }
  }

  private navigate(url: string): void {
    this.hostError = '';
    this.onDocumentStarted();
    this.hostLoading = true;
    this.navigationSequence++;
    this.navTarget = `${url}?arkdo_view=${this.navigationSequence}`;
  }

  private beginLogin(): void {
    this.interactive = true;
    this.navigate(LinuxDoConstants.CREDIT_HOME_URL);
    this.stopLoginPolling();
    this.loginPolls = 0;
    this.startLoginPolling();
  }

  private startLoginPolling(): void {
    if (!this.lifecycle.canRead() || this.loginTimer >= 0 || this.loginPolls >= 90) { return; }
    this.loginTimer = setInterval(() => {
      this.loginPolls++;
      this.checkLogin();
      if (this.loginPolls >= 90) { this.stopLoginPolling(); }
    }, 2000);
  }

  private returnFromLogin(): void {
    this.interactive = false;
    this.stopLoginPolling();
    // 重回最轻的同源文档；不依赖残留 Cookie 或 OAuth 页是否触发 SPA 导航事件。
    this.navigate(LinuxDoConstants.CREDIT_BOOTSTRAP_URL);
  }

  private onDocumentReady(url: string): void {
    if (!this.active) { return; }
    this.currentDocument = url;
    // URL 通知不是完整同源文档验证。只有宿主 onReady 才能启动账号/红包读取。
    if (!RedEnvelopeLink.isCreditDocument(url) && !this.interactive) {
      this.hostError = '请登录 Credit 后继续查看红包';
      this.phase = RedEnvelopePhase.LOGIN;
    }
  }

  private async checkLogin(): Promise<void> {
    if (!this.lifecycle.canRead() || !this.hostReady || !this.bridge.canFetch() || this.loginChecking) { return; }
    this.loginChecking = true;
    const generation: number = this.loginGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    // 登录是否完成由账号接口证实，红包 404/关闭/领完都不能把用户困在登录页。
    const result = await new LdcCreditService(this.bridge).getUserInfo();
    if (!this.lifecycle.canRead() || generation !== this.loginGeneration) { return; }
    this.loginChecking = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.hostError = 'Credit 状态已变化，请刷新后继续';
      return;
    }
    if (result.success && result.data && result.data.username.length > 0 &&
      LdcCreditSession.setCachedInfo(result.data, version, revision)) {
      LdcCreditEventBus.notifyCreditChanged();
      this.interactive = false;
      this.stopLoginPolling();
      this.flow?.setOwner(result.data.username, LdcCreditSession.getVersion());
      await this.flow?.load();
    } else {
      if (result.statusCode === 401 && result.challengeState === ChallengeState.NONE && !result.error?.requiresChallenge) {
        LdcCreditSession.clearCache();
        LdcCreditEventBus.notifyCreditChanged();
      }
      this.flow?.setOwner('', LdcCreditSession.getVersion());
      this.needsVerification = result.error?.requiresChallenge === true;
      this.phase = result.statusCode === 401 ? RedEnvelopePhase.LOGIN : RedEnvelopePhase.ERROR;
      this.message = result.statusCode === 401 ? '登录 Credit 后继续查看红包' : '暂时无法验证 Credit 账号，请刷新后重试';
    }
  }

  private onDocumentStarted(): void {
    this.currentDocument = '';
    this.hostReady = false;
    this.hostLoading = true;
    this.loginGeneration++;
    this.loginChecking = false;
    this.flow?.invalidateRead();
  }

  private onResume(): void {
    // 只刷新本地有效期展示，不轮询抢红包。暂停/恢复从不调用 claim。
    if (this.statusTimer < 0) {
      this.statusTimer = setInterval(() => {
        // 账号验证失败由页面持有恢复入口；有效期时钟不能用 controller 的重置态覆盖它。
        if (this.lifecycle.canRead() && this.flow) { this.status = this.flow.status(); }
      }, 1000);
    }
    if (this.interactive) { this.startLoginPolling(); }
    this.checkLogin();
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.imageViewerVisible &&
      (this.searchHost ? this.searchOverlayVisible : !this.searchOverlayVisible));
  }

  private stopLoginPolling(): void {
    if (this.loginTimer >= 0) { clearInterval(this.loginTimer); }
    this.loginTimer = -1;
  }

  private dateLabel(value: string): string {
    const date: Date = new Date(value);
    const minute: string = `${date.getMinutes()}`.padStart(2, '0');
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${minute}`;
  }
}
