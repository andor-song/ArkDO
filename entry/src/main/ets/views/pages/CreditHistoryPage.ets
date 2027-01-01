import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { DohProfiles } from '../../services/network/DohProfiles';
import { NativeCreditAccess } from '../../services/credit/NativeCreditAccess';
import { LoginGate } from '../../services/session/LoginGate';
import { NativeCreditSessionResult } from '../../services/session/NativeCreditSession';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { CreditEnvelopeSummary, CreditHistoryTab, CreditTransaction } from '../../models/CreditHistory';
import { CreditHistoryController } from '../../services/credit/CreditHistoryController';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { CreditHistoryService } from '../../services/credit/CreditHistoryService';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';

/** 历史页只读。发放由官网完成，不接受支付密码、不创建红包、不自动领取。 */
@Component
export struct CreditHistoryPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  onBack: () => void = () => {};
  onLogin: () => void = () => {};
  onOpenWeb: (url: string, title: string) => void = () => {};
  onOpenDoh: () => void = () => {};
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
  @State private hasVerifiedOwner: boolean = false;
  @State private error: string = '';
  @State private dnsError: boolean = false;
  @State private needsLogin: boolean = false;
  @State private needsVerification: boolean = false;
  @State private serviceDisabled: boolean = false;
  @State private hasForumAccount: boolean = false;
  @State private readGeneration: number = 0;
  private access?: NativeCreditAccess;
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private flow?: CreditHistoryController;
  private recordsScroller: Scroller = new Scroller();
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.access = new NativeCreditAccess(() => DohProfiles.publicReadDns(context),
      () => this.lifecycle.canRead(), () => this.onAccountRevoked());
    this.hasForumAccount = this.access.hasAccount();
    this.flow = new CreditHistoryController(new CreditHistoryService(this.access));
    this.onOverlayChanged();
    this.lifecycle.start(() => { this.verifyOwner(); }, () => this.invalidateVerification());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.lifecycle.destroy();
    this.invalidateVerification();
    this.flow?.dispose();
    this.access?.dispose();
    this.access = undefined;
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        // 只重建本次验证的控件，不让 ArkUI 保留的回调借用下一次授权。
        ForEach([this.readGeneration], (generation: number) => {
          this.TitleBar(generation)
          if (this.hasForumAccount) {
            this.TabBar(generation)
          }
        }, (generation: number) => generation.toString())
        Scroll(this.recordsScroller) {
          Column({ space: CARD_GAP }) {
            ForEach([this.readGeneration], (generation: number) => {
              if (this.hasForumAccount) {
                this.Records(generation)
              } else {
                this.HistoryNotice('请先登录论坛账号', '登录后请点“刷新”，验证 Credit 账号并查看红包记录。', generation)
              }
            }, (generation: number) => generation.toString())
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
  private TitleBar(generation: number) {
    Row() {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44).backgroundColor(Color.Transparent)
      .accessibilityText('返回').onClick(() => {
        if (!this.lifecycle.canRead() || generation !== this.readGeneration) return;
        this.lifecycle.setShown(false);
        this.onBack();
      })
      Text('红包中心').fontSize(18).fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary')).layoutWeight(1)
      if (this.hasForumAccount) {
        Button('刷新', { type: ButtonType.Normal })
          .height(44).fontColor(this.accent.color).backgroundColor(Color.Transparent)
          .enabled(!this.checking && !this.loading).onClick(() => {
            if (this.canAct(generation)) this.refresh();
          })
      }
    }
    .width('100%').height(56).padding({ right: 12 }).backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private Records(generation: number) {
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
        this.EnvelopeRow(item, generation)
      }, (item: CreditEnvelopeSummary) => item.envelope.id)
    }
    if (this.checking || this.loading) {
      Row({ space: 10 }) {
        LoadingProgress().width(22).height(22).color(this.accent.color)
        Text('正在读取红包记录').fontSize(14).fontColor($r('app.color.text_secondary'))
      }.padding(20)
    } else if (this.serviceDisabled) {
      this.HistoryNotice('红包功能未启用', 'Credit 暂未开放官方红包。积分乐园里的第三方红包仍可从帖子打开。', generation)
    } else if (this.error.length > 0) {
      this.HistoryNotice(this.needsLogin || this.needsVerification ? '需要验证 Credit 账号' : '未能加载红包记录',
        this.error, generation)
    } else {
      if (this.envelopes.length + this.transactions.length === 0) {
        this.HistoryNotice('暂无记录', '', generation)
      } else if (this.hasMore) {
        Button('加载更多', { type: ButtonType.Normal })
          .fontColor(this.accent.color).backgroundColor(Color.Transparent)
          .height(44).onClick(() => {
            if (this.canAct(generation)) this.flow?.load();
          })
      } else {
        Text('已显示全部记录').fontSize(12).fontColor($r('app.color.text_secondary')).padding(12)
      }
      if (this.tab === CreditHistoryTab.SENT) {
        this.OfficialEntry(generation)
      }
    }
  }

  @Builder
  private NoticeAction(label: string, action: () => void) {
    Button(label)
      .height(44).fontSize(15).fontColor(Color.White).backgroundColor(this.accent.fill)
      .padding({ left: 28, right: 28 }).margin({ top: 6 })
      .onClick(action)
  }

  @Builder
  private HistoryNotice(title: string, detail: string, generation: number) {
    Column({ space: 10 }) {
      Text(title).fontSize(17).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
      if (detail.length > 0) {
        Text(detail).fontSize(14).lineHeight(22).textAlign(TextAlign.Center)
          .fontColor($r('app.color.text_secondary')).constraintSize({ maxWidth: 360 })
      }
      if (!this.hasForumAccount) {
        this.NoticeAction('登录论坛账号', () => {
          if (this.canAct(generation, false)) LoginGate.requestLogin();
        })
      } else if (!this.serviceDisabled && this.error.length > 0) {
        if (this.needsLogin || this.needsVerification) {
          this.NoticeAction('登录 / 完成验证', () => {
            if (this.canAct(generation) && (this.needsLogin || this.needsVerification)) this.onLogin();
          })
        } else {
          this.NoticeAction('重试', () => {
            if (this.canAct(generation)) this.retry();
          })
          if (this.dnsError) {
            Button('DoH 设置', { type: ButtonType.Normal })
              .height(44).fontSize(14).fontColor(this.accent.color).backgroundColor(Color.Transparent)
              .onClick(() => {
                if (this.canAct(generation) && this.dnsError && !this.checking && !this.loading) this.onOpenDoh();
              })
          } else if (!this.flow?.hasVerifiedOwner()) {
            Button('登录 Credit', { type: ButtonType.Normal })
              .height(44).fontSize(14).fontColor(this.accent.color).backgroundColor(Color.Transparent)
              .onClick(() => {
                if (this.canAct(generation) && !this.flow?.hasVerifiedOwner()) this.onLogin();
              })
          }
        }
      }
    }
    .width('100%').padding({ left: 22, right: 22, top: 28, bottom: 28 })
    .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private OfficialEntry(generation: number) {
    Column({ space: 8 }) {
      Button('前往官网发红包', { type: ButtonType.Normal })
        .width('100%').height(44).fontColor(this.accent.color)
        .backgroundColor(Color.Transparent).onClick(() => {
          if (this.canAct(generation) && this.flow?.hasVerifiedOwner()) this.openOfficialTrade();
        })
      Text('在应用内打开 Credit 交易页。')
        .fontSize(12).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
    }
    .width('100%').padding(CARD_PADDING).borderRadius(CARD_RADIUS)
    .backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private TabBar(generation: number) {
    Row({ space: 8 }) {
      this.TabButton('已发红包', CreditHistoryTab.SENT, generation)
      this.TabButton('已领红包', CreditHistoryTab.RECEIVED, generation)
      this.TabButton('红包流水', CreditHistoryTab.TRANSACTIONS, generation)
    }
    .width('100%').constraintSize({ maxWidth: 600 })
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: CARD_GAP, bottom: 4 })
  }

  @Builder
  private TabButton(label: string, tab: CreditHistoryTab, generation: number) {
    Button(label, { type: ButtonType.Normal })
      .layoutWeight(1).height(44).borderRadius(12).fontSize(14)
      .fontColor(this.tab === tab ? Color.White : $r('app.color.text_primary'))
      .backgroundColor(this.tab === tab ? this.accent.fill : $r('app.color.surface_card'))
      .accessibilitySelected(this.tab === tab)
      .enabled(!this.checking && this.hasVerifiedOwner)
      .onClick(() => {
        // 未验证时保留页面的登录/重试提示，不能让切 tab 的 reset 伪造成功空态。
        if (!this.canAct(generation) || this.checking || !this.flow?.hasVerifiedOwner()) { return; }
        if (this.tab === tab) { return; }
        this.recordsScroller.scrollTo({ xOffset: 0, yOffset: 0 });
        // 标签共享验证，但不能共享旧列表中已排队的翻页、重试或导航点击。
        this.observeList(++this.readGeneration);
        this.flow.selectTab(tab);
        this.flow.load();
      })
  }

  @Builder
  private EnvelopeRow(item: CreditEnvelopeSummary, generation: number) {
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
    .onClick(() => {
      if (this.canAct(generation) && this.flow?.hasVerifiedOwner()) this.onOpenEnvelope(item.envelope.id);
    })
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

  private openOfficialTrade(): void {
    this.onOpenWeb('https://credit.linux.do/trade', 'Credit 交易');
  }

  private canAct(generation: number, granted: boolean = true): boolean {
    // 旧读取不能探测新授权；hasAccount 可能同步撤权，返回后再核对代次。
    if (!this.lifecycle.canRead() || generation !== this.readGeneration) return false;
    return this.access?.hasAccount() === granted && generation === this.readGeneration;
  }

  private observeList(generation: number): void {
    if (!this.flow) return;
    this.flow.onChange = () => {
      if (this.canAct(generation)) this.sync();
    };
  }

  private async verifyOwner(): Promise<void> {
    if (!this.lifecycle.canRead() || !this.access || this.checking) return;
    const generation: number = ++this.readGeneration;
    if (!this.access.hasAccount()) return;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    this.checking = true;
    this.error = '';
    this.dnsError = false;
    const result: NativeCreditSessionResult = await this.access.restore();
    if (!this.canAct(generation)) return;
    this.checking = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.access.pause();
      this.flow?.setOwner('', -1);
      this.sync();
      this.error = 'Credit 状态已变化，请刷新后继续';
      return;
    }
    if (result.state === 'ready' && result.info && this.access.isReady() &&
      LdcCreditSession.setCachedInfo(result.info, version, revision)) {
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.flow || !this.canAct(generation)) return;
      // 列表、切换 tab 和翻页共用本次验证；失败也要先确认论坛授权再同步旧行。
      this.observeList(generation);
      this.flow.setOwner(result.info.username, LdcCreditSession.getVersion());
      await this.flow.refresh();
      return;
    }
    if (result.state === 'cancelled') return;
    if (result.state === 'expired' || result.state === 'identity-mismatch') {
      LdcCreditSession.clearCache();
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.canAct(generation)) return;
    }
    this.flow?.setOwner('', -1);
    this.sync();
    this.needsLogin = result.state === 'expired' || result.state === 'identity-mismatch';
    this.needsVerification = result.state === 'challenge';
    this.dnsError = result.state === 'dns-error';
    this.error = this.dnsError ? 'Credit 域名解析失败，请检查 DoH 设置后重试' :
      result.state === 'challenge' ? '请手动完成 Credit 访问验证后重试' :
      result.state === 'identity-mismatch' ? 'Credit 账号与当前论坛账号不一致，请重新登录' :
        result.state === 'expired' ? 'Credit 登录已失效，请重新登录' :
          result.state === 'storage-error' ? '安全会话暂时不可用，请重试' :
            '尚未建立 Credit 会话或连接未完成，请重试或登录 Credit';
  }

  private sync(): void {
    if (!this.flow) { return; }
    this.hasVerifiedOwner = this.flow.hasVerifiedOwner();
    this.tab = this.flow.tab;
    this.envelopes = this.flow.envelopes.slice();
    this.transactions = this.flow.transactions.slice();
    this.loading = this.flow.loading;
    this.hasMore = this.flow.hasMore;
    this.error = this.flow.error;
    this.dnsError = this.flow.dnsError;
    this.needsLogin = this.flow.needsLogin;
    this.needsVerification = this.flow.needsVerification;
    this.serviceDisabled = this.flow.serviceDisabled;
  }

  private invalidateVerification(): void {
    this.readGeneration++;
    this.checking = false;
    this.access?.pause();
    this.flow?.setOwner('', -1);
    // 暂停即清除私有行和 loading，不等待下一次可见或请求返回。
    this.sync();
  }

  private onAccountRevoked(): void {
    this.invalidateVerification();
    this.hasForumAccount = this.access?.hasAccount() === true;
    this.needsVerification = this.hasForumAccount;
    this.error = this.hasForumAccount ? '论坛账号已变化，请刷新并验证当前 Credit 账号' : '';
  }

  private retry(): void {
    if (!this.lifecycle.canRead() || this.checking || this.loading) return;
    if (this.access?.isReady() && this.flow?.hasVerifiedOwner() && !this.needsLogin && !this.needsVerification &&
      this.envelopes.length + this.transactions.length > 0) {
      this.flow.load();
      return;
    }
    this.refresh();
  }

  private refresh(): void {
    if (!this.lifecycle.canRead() || this.checking || this.loading) return;
    this.invalidateVerification();
    this.verifyOwner();
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.searchOverlayVisible && !this.imageViewerVisible);
  }
}
