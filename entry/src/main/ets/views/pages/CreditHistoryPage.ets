import { common } from '@kit.AbilityKit';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { CreditEnvelopeSummary, CreditHistoryTab, CreditTransaction } from '../../models/CreditHistory';
import { CreditHistoryController } from '../../services/credit/CreditHistoryController';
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
  @Prop @Watch('onResume') resumeTick: number = 0;
  onBack: () => void = () => {};
  onLogin: () => void = () => {};
  onOpenEnvelope: (id: string) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private topInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottomInset: number = 0;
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
  private bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  private flow?: CreditHistoryController;
  private active: boolean = false;
  private readGeneration: number = 0;
  private hostReady: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.flow = new CreditHistoryController(new CreditHistoryService(this.bridge));
    this.flow.onChange = () => this.sync();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.readGeneration++;
    this.flow?.dispose();
  }

  build() {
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
        Scroll() {
          Column({ space: CARD_GAP }) {
            this.OfficialEntry()
            this.TabBar()
            if (this.checking || this.hostLoading || (this.loading && this.envelopes.length + this.transactions.length === 0)) {
              LoadingProgress().width(36).height(36).color($r('app.color.ld_accent'))
              Text('正在读取红包记录').fontSize(14).fontColor($r('app.color.text_secondary'))
            }
            if (this.tab === CreditHistoryTab.TRANSACTIONS) {
              Text('按创建时间排序。发放支出含手续费；过期退款仅退剩余本金，不退手续费。')
                .fontSize(12).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
              ForEach(this.transactions, (item: CreditTransaction) => {
                this.TransactionRow(item)
              }, (item: CreditTransaction) => item.id)
            } else {
              ForEach(this.envelopes, (item: CreditEnvelopeSummary) => {
                this.EnvelopeRow(item)
              }, (item: CreditEnvelopeSummary) => item.envelope.id)
            }
            if (this.error.length > 0) {
              Text(this.error).fontSize(14).lineHeight(22)
                .fontColor($r('app.color.text_secondary')).width('100%')
              Button(this.needsLogin || this.needsVerification ? '登录 / 完成验证' : '重试')
                .onClick(() => this.needsLogin || this.needsVerification ? this.onLogin() : this.retry())
            } else if (!this.checking && !this.hostLoading && !this.loading) {
              if (this.envelopes.length + this.transactions.length === 0) {
                Text('暂无记录').fontSize(15).fontColor($r('app.color.text_secondary')).padding(24)
              } else if (this.hasMore) {
                Button('加载更多', { type: ButtonType.Normal })
                  .fontColor($r('app.color.ld_accent')).backgroundColor(Color.Transparent)
                  .height(44).onClick(() => this.flow?.load())
              } else {
                Text('已显示全部记录').fontSize(12).fontColor($r('app.color.text_secondary')).padding(12)
              }
            }
          }
          .constraintSize({ maxWidth: 600 }).width('100%')
          .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 16, bottom: Math.max(24, this.bottomInset) })
        }
        .layoutWeight(1).width('100%').scrollBar(BarState.Off)
      }
      .width('100%').height('100%').padding({ top: this.topInset })
      .backgroundColor($r('app.color.page_bg_gray'))
    }
    .width('100%').height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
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
        .height(44).fontColor($r('app.color.ld_accent')).backgroundColor(Color.Transparent)
        .enabled(!this.checking && !this.hostLoading && !this.loading).onClick(() => this.refresh())
    }
    .width('100%').height(56).padding({ right: 12 }).backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private OfficialEntry() {
    Column({ space: 8 }) {
      Button('前往官网发红包', { type: ButtonType.Normal })
        .width('100%').height(44).fontColor($r('app.color.ld_accent'))
        .backgroundColor(Color.Transparent).onClick(() => this.openOfficialTrade())
      Text('官网「活动 → 积分红包 → 发红包」。将打开浏览器或关联应用；外部登录独立，不导入 App 的 Cookie。')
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
    }.width('100%')
  }

  @Builder
  private TabButton(label: string, tab: CreditHistoryTab) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(44).borderRadius(12).fontSize(14)
      .fontColor(this.tab === tab ? Color.White : $r('app.color.text_primary'))
      .backgroundColor(this.tab === tab ? $r('app.color.ld_accent') : $r('app.color.surface_card'))
      .onClick(() => { this.flow?.selectTab(tab); this.flow?.load(); })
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
          .fontSize(12).fontColor($r('app.color.ld_accent'))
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
          .fontColor(item.type === 'red_envelope_send' ? $r('app.color.text_primary') : $r('app.color.ldc_income'))
      }.width('100%')
      Text(this.transactionStatus(item.status)).fontSize(13).fontColor($r('app.color.text_secondary'))
      Text(`创建于 ${this.dateLabel(item.createdAt)}`).fontSize(12).fontColor($r('app.color.text_secondary'))
      Text(`交易时间 ${this.dateLabel(item.tradeTime)}`).fontSize(12).fontColor($r('app.color.text_secondary'))
      Text(`订单号 ${item.orderNo}`).fontSize(12).fontColor($r('app.color.text_secondary'))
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
    if (!this.active || this.checking) { return; }
    const generation: number = this.readGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    this.checking = true;
    const result = await new LdcCreditService(this.bridge).getUserInfo();
    if (!this.active || generation !== this.readGeneration) { return; }
    this.checking = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) { return; }
    const needsLogin: boolean = result.statusCode === 401 && result.challengeState === ChallengeState.NONE;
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
    if (!this.active || !this.flow) { return; }
    this.tab = this.flow.tab;
    this.envelopes = this.flow.envelopes.slice();
    this.transactions = this.flow.transactions.slice();
    this.loading = this.flow.loading;
    this.hasMore = this.flow.hasMore;
    this.error = this.flow.error;
    this.needsLogin = this.flow.needsLogin;
    this.needsVerification = this.flow.needsVerification;
  }

  private invalidateVerification(): void {
    this.readGeneration++;
    this.checking = false;
    this.flow?.setOwner('', this.readGeneration);
  }

  private retry(): void {
    if (this.checking || this.loading || this.hostLoading) { return; }
    if (this.hostReady && !this.needsLogin && !this.needsVerification &&
      this.envelopes.length + this.transactions.length > 0) {
      this.flow?.load();
      return;
    }
    this.refresh();
  }

  private refresh(): void {
    if (this.checking || this.loading || this.hostLoading) { return; }
    if (!this.hostReady) {
      this.hostLoading = this.bridge.reloadHost();
      if (!this.hostLoading) { this.error = '暂时无法连接 Credit，请返回后重试'; }
    } else {
      this.invalidateVerification();
      this.verifyOwner();
    }
  }

  private onResume(): void {
    if (!this.active || !this.hostReady || this.hostLoading) { return; }
    this.invalidateVerification();
    this.verifyOwner();
  }
}
