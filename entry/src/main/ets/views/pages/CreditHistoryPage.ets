import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { CreditEnvelopeSummary, CreditHistoryTab, CreditTransaction } from '../../models/CreditHistory';
import { CreditHistoryController } from '../../services/credit/CreditHistoryController';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { CreditHistoryService } from '../../services/credit/CreditHistoryService';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { LdcCreditService } from '../../services/credit/LdcCreditService';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { friendlyFailure } from '../../services/network/UserFacingError';
import { ChallengeState } from '../../services/network/NetworkTypes';
import { LdcCreditWebHost } from '../components/LdcCreditWebHost';

/** 历史页只读。发放由官网完成，不接受支付密码、不创建红包、不自动领取。 */
@Component
export struct CreditHistoryPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  onBack: () => void = () => {};
  onLogin: () => void = () => {};
  onOpenEnvelope: (id: string) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private topInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottomInset: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onOverlayChanged') private imageViewerVisible: boolean = false;
  @State private tab: CreditHistoryTab = CreditHistoryTab.SENT;
  @State private envelopes: CreditEnvelopeSummary[] = [];
  @State private transactions: CreditTransaction[] = [];
  @State private loading: boolean = false;
  @State private hasMore: boolean = false;
  @State private checking: boolean = false;
  @State private hostLoading: boolean = true;
  @State private error: string = '';
  @State private externalError: string = '';
  @State private needsLogin: boolean = false;
  @State private needsVerification: boolean = false;
  @State private serviceDisabled: boolean = false;
  private bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private flow?: CreditHistoryController;
  private recordsScroller: Scroller = new Scroller();
  private active: boolean = false;
  private readGeneration: number = 0;
  private hostReady: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.flow = new CreditHistoryController(new CreditHistoryService(this.bridge));
    this.flow.onChange = () => this.sync();
    this.onOverlayChanged();
    this.lifecycle.start(() => {
      // 暂停时只清 controller、不会同步隐藏页面。恢复先接收清空结果，
      // 不能让旧账号记录或已撤销的 loading 残留到下一次验证失败之后。
      this.sync();
      this.verifyOwner();
    }, () => this.invalidateVerification());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.lifecycle.destroy();
    this.readGeneration++;
    this.flow?.dispose();
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.TopStart }) {
      LdcCreditWebHost({
        bridge: this.bridge,
        initialUrl: LinuxDoConstants.CREDIT_BOOTSTRAP_URL,
        onPageStarted: () => {
          this.hostReady = false;
          this.hostLoading = true;
          this.invalidateVerification();
        },
        onReady: () => {
          if (!this.active || this.hostReady) { return; }
          this.hostReady = true;
          this.hostLoading = false;
          this.verifyOwner();
        },
        onLoadFailed: () => {
          if (!this.active) { return; }
          this.hostReady = false;
          this.hostLoading = false;
          this.invalidateVerification();
          this.error = '连接 Credit 失败，请检查网络后重试';
        }
      })
      Column() {
        this.TitleBar()
        this.TabBar()
        Scroll(this.recordsScroller) {
          Column({ space: CARD_GAP }) {
            if (this.tab === CreditHistoryTab.TRANSACTIONS) {
              if (this.transactions.length > 0) {
                Text('按创建时间排序。发放支出含手续费；过期退款仅退剩余本金，不退手续费。')
                  .fontSize(12).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
              }
              ForEach(this.transactions, (item: CreditTransaction) => {
                this.TransactionRow(item)
              }, (item: CreditTransaction) => item.id)
            } else {
              ForEach(this.envelopes, (item: CreditEnvelopeSummary) => {
                this.EnvelopeRow(item)
              }, (item: CreditEnvelopeSummary) => item.envelope.id)
            }
            if (this.checking || this.hostLoading || this.loading) {
              Row({ space: 10 }) {
                LoadingProgress().width(22).height(22).color(this.accent.color)
                Text('正在读取红包记录').fontSize(14).fontColor($r('app.color.text_secondary'))
              }.padding(20)
            } else if (this.serviceDisabled) {
              this.HistoryNotice('红包功能未启用', 'Credit 暂未开放官方红包。积分乐园里的第三方红包仍可从帖子打开。')
            } else if (this.error.length > 0) {
              this.HistoryNotice(this.needsLogin || this.needsVerification ? '需要验证 Credit 账号' : '未能加载红包记录', this.error)
            } else {
              if (this.envelopes.length + this.transactions.length === 0) {
                this.HistoryNotice('暂无记录', '')
              } else if (this.hasMore) {
                Button('加载更多', { type: ButtonType.Normal })
                  .fontColor(this.accent.color).backgroundColor(Color.Transparent)
                  .height(44).onClick(() => this.flow?.load())
              } else {
                Text('已显示全部记录').fontSize(12).fontColor($r('app.color.text_secondary')).padding(12)
              }
              if (this.tab === CreditHistoryTab.SENT) {
                this.OfficialEntry()
              }
            }
          }
          .constraintSize({ maxWidth: 600 }).width('100%')
          .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 16, bottom: Math.max(24, this.bottomInset) })
        }
        .layoutWeight(1).width('100%').scrollBar(BarState.Off).align(Alignment.Top)
      }
      .width('100%').height('100%').padding({ top: this.topInset })
      .backgroundColor($r('app.color.page_bg_gray'))
    }
    .width('100%').height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onShown(() => this.lifecycle.setShown(true))
    .onHidden(() => this.lifecycle.setShown(false))
  }

  @Builder
  private TitleBar() {
    Row() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('返回').onClick(() => this.onBack())
      Text('红包中心').fontSize(18).fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary')).layoutWeight(1)
      Button('刷新', { type: ButtonType.Normal })
        .height(44).fontColor(this.accent.color).backgroundColor(Color.Transparent)
        .enabled(!this.checking && !this.hostLoading && !this.loading).onClick(() => this.refresh())
    }
    .width('100%').height(56).padding({ right: 12 }).backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private HistoryNotice(title: string, detail: string) {
    Column({ space: 10 }) {
      Text(title).fontSize(17).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
      if (detail.length > 0) {
        Text(detail).fontSize(14).lineHeight(22).textAlign(TextAlign.Center)
          .fontColor($r('app.color.text_secondary')).constraintSize({ maxWidth: 360 })
      }
      if (!this.serviceDisabled && this.error.length > 0) {
        Button(this.needsLogin || this.needsVerification ? '登录 / 完成验证' : '重试')
          .height(44).fontSize(15).fontColor(Color.White).backgroundColor(this.accent.fill)
          .padding({ left: 28, right: 28 }).margin({ top: 6 })
          .onClick(() => this.needsLogin || this.needsVerification ? this.onLogin() : this.retry())
      }
    }
    .width('100%').padding({ left: 22, right: 22, top: 28, bottom: 28 })
    .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private OfficialEntry() {
    Column({ space: 8 }) {
      Button('前往官网发红包', { type: ButtonType.Normal })
        .width('100%').height(44).fontColor(this.accent.color)
        .backgroundColor(Color.Transparent).onClick(() => this.openOfficialTrade())
      Text('在外部浏览器或关联应用中打开，需单独登录。')
        .fontSize(12).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
      if (this.externalError.length > 0) {
        Text(this.externalError).fontSize(13).lineHeight(20).fontColor($r('app.color.text_primary')).width('100%')
      }
    }
    .width('100%').padding(CARD_PADDING).borderRadius(CARD_RADIUS)
    .backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private TabBar() {
    Row({ space: 8 }) {
      this.TabButton('已发红包', CreditHistoryTab.SENT)
      this.TabButton('已领红包', CreditHistoryTab.RECEIVED)
      this.TabButton('红包流水', CreditHistoryTab.TRANSACTIONS)
    }
    .width('100%').constraintSize({ maxWidth: 600 })
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: CARD_GAP, bottom: 4 })
  }

  @Builder
  private TabButton(label: string, tab: CreditHistoryTab) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(44).borderRadius(12).fontSize(14)
      .fontColor(this.tab === tab ? Color.White : $r('app.color.text_primary'))
      .backgroundColor(this.tab === tab ? this.accent.fill : $r('app.color.surface_card'))
      .accessibilitySelected(this.tab === tab)
      .enabled(!this.checking && !this.hostLoading && this.flow?.hasVerifiedOwner() === true)
      .onClick(() => {
        // 未验证时保留页面的登录/重试提示，不能让切 tab 的 reset 伪造成功空态。
        if (!this.lifecycle.canRead() || this.checking || this.hostLoading || !this.flow?.hasVerifiedOwner()) { return; }
        if (this.tab === tab) { return; }
        this.recordsScroller.scrollTo({ xOffset: 0, yOffset: 0 });
        this.externalError = '';
        this.flow.selectTab(tab);
        this.flow.load();
      })
  }

  @Builder
  private EnvelopeRow(item: CreditEnvelopeSummary) {
    Column({ space: 8 }) {
      Text(item.envelope.greeting || 'LDC 红包')
        .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(`${item.envelope.creatorUsername} · 红包总额 ${item.envelope.totalAmount} LDC`)
        .fontSize(14).fontColor($r('app.color.text_primary'))
      Text(`剩余 ${item.envelope.remainingCount} / ${item.envelope.totalCount} 个`)
        .fontSize(13).fontColor($r('app.color.text_secondary'))
      Text(`创建于 ${this.dateLabel(item.createdAt)}`)
        .fontSize(12).fontColor($r('app.color.text_secondary'))
      if (this.tab === CreditHistoryTab.RECEIVED) {
        Text('本人到账金额请查看红包详情')
          .fontSize(12).fontColor(this.accent.color)
      }
    }
    .alignItems(HorizontalAlign.Start).width('100%').padding(CARD_PADDING)
    .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
    .accessibilityText(`查看红包详情，红包总额 ${item.envelope.totalAmount} LDC`)
    .onClick(() => this.onOpenEnvelope(item.envelope.id))
  }

  @Builder
  private TransactionRow(item: CreditTransaction) {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        Text(this.transactionTitle(item.type)).fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).layoutWeight(1)
        Text(`${this.transactionAmount(item)} LDC`).fontSize(16).fontWeight(FontWeight.Medium)
          .constraintSize({ maxWidth: '52%' })
          .fontColor(item.type === 'red_envelope_send' ? $r('app.color.text_primary') : $r('app.color.ldc_income'))
      }.width('100%')
      Text(this.transactionStatus(item.status)).fontSize(13).fontColor($r('app.color.text_secondary'))
      Text(`创建于 ${this.dateLabel(item.createdAt)}`).fontSize(12).fontColor($r('app.color.text_secondary'))
      Text(`交易时间 ${this.dateLabel(item.tradeTime)}`).fontSize(12).fontColor($r('app.color.text_secondary'))
      Text(`订单号 ${item.orderNo}`).width('100%').fontSize(12).fontColor($r('app.color.text_secondary'))
    }
    .alignItems(HorizontalAlign.Start).width('100%').padding(CARD_PADDING)
    .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  private transactionTitle(type: string): string {
    if (type === 'red_envelope_send') { return '发放红包（含手续费）'; }
    return type === 'red_envelope_receive' ? '领取红包' : '过期退款（不含手续费）';
  }

  private transactionAmount(item: CreditTransaction): string {
    const magnitude: string = item.amount.replace(/^-/, '');
    return `${item.type === 'red_envelope_send' ? '-' : '+'}${magnitude}`;
  }

  private transactionStatus(status: string): string {
    switch (status) {
      case 'success': return '成功';
      case 'pending': return '处理中';
      case 'failed': return '失败';
      case 'expired': return '已过期';
      case 'disputing': return '争议中';
      case 'refund': return '已退款';
      case 'refused': return '已拒绝';
      default: return '状态待确认';
    }
  }

  private dateLabel(value: string): string {
    if (value.length === 0 || value.startsWith('0001-')) { return '暂无'; }
    const date: Date = new Date(value);
    if (!Number.isFinite(date.getTime())) { return '暂无'; }
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${`${date.getMinutes()}`.padStart(2, '0')}`;
  }

  private async openOfficialTrade(): Promise<void> {
    this.externalError = '';
    try {
      const context: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.openLink('https://credit.linux.do/trade', { appLinkingOnly: false });
    } catch (_) {
      this.externalError = '未能打开官网，请在浏览器访问 https://credit.linux.do/trade';
    }
  }

  private async verifyOwner(): Promise<void> {
    if (!this.lifecycle.canRead() || !this.hostReady || this.checking) { return; }
    const generation: number = this.readGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    this.checking = true;
    const result = await new LdcCreditService(this.bridge).getUserInfo();
    if (!this.lifecycle.canRead() || generation !== this.readGeneration) { return; }
    this.checking = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.flow?.setOwner('', generation);
      this.error = 'Credit 状态已变化，请刷新后继续';
      return;
    }
    const needsLogin: boolean = result.statusCode === 401 && result.challengeState === ChallengeState.NONE && !result.error?.requiresChallenge;
    const needsVerification: boolean = result.error?.requiresChallenge === true;
    if (result.success && result.data && result.data.username.length > 0) {
      if (!LdcCreditSession.setCachedInfo(result.data, version, revision)) { return; }
      LdcCreditEventBus.notifyCreditChanged();
      this.flow?.setOwner(result.data.username, LdcCreditSession.getVersion());
      await this.flow?.refresh();
    } else {
      if (needsLogin) {
        LdcCreditSession.clearCache();
        LdcCreditEventBus.notifyCreditChanged();
      }
      this.flow?.setOwner('', generation);
      this.needsLogin = needsLogin;
      this.needsVerification = needsVerification;
      this.error = friendlyFailure(result, { subject: 'Credit 账号', action: '验证' });
    }
  }

  private sync(): void {
    if (!this.lifecycle.canRead() || !this.flow) { return; }
    this.tab = this.flow.tab;
    this.envelopes = this.flow.envelopes.slice();
    this.transactions = this.flow.transactions.slice();
    this.loading = this.flow.loading;
    this.hasMore = this.flow.hasMore;
    this.error = this.flow.error;
    this.needsLogin = this.flow.needsLogin;
    this.needsVerification = this.flow.needsVerification;
    this.serviceDisabled = this.flow.serviceDisabled;
  }

  private invalidateVerification(): void {
    this.readGeneration++;
    this.checking = false;
    this.flow?.setOwner('', this.readGeneration);
  }

  private retry(): void {
    if (!this.lifecycle.canRead() || this.checking || this.loading || this.hostLoading) { return; }
    if (this.hostReady && !this.needsLogin && !this.needsVerification &&
      this.envelopes.length + this.transactions.length > 0) {
      this.flow?.load();
      return;
    }
    this.refresh();
  }

  private refresh(): void {
    if (!this.lifecycle.canRead() || this.checking || this.loading || this.hostLoading) { return; }
    if (!this.hostReady) {
      this.hostLoading = this.bridge.reloadHost();
      if (!this.hostLoading) { this.error = '暂时无法连接 Credit，请返回后重试'; }
    } else {
      this.invalidateVerification();
      this.verifyOwner();
    }
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.searchOverlayVisible && !this.imageViewerVisible);
  }
}
