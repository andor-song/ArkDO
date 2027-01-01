import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { LdcDailyStat, LdcUserInfo } from '../../models/LdcCredit';
import { common } from '@kit.AbilityKit';
import { DohProfiles } from '../../services/network/DohProfiles';
import { NativeCreditAccess } from '../../services/credit/NativeCreditAccess';
import { LoginGate } from '../../services/session/LoginGate';
import { NativeCreditSessionResult } from '../../services/session/NativeCreditSession';
import { ChallengeState, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure } from '../../services/network/UserFacingError';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';
import { LdcCreditService } from '../../services/credit/LdcCreditService';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { CreditLoginView } from '../components/CreditLoginView';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { formatLdcAmount, ldcAmountValue, ldcDayLabel } from '../../common/utils/LdcFormat';

// 最近记录的天数。接口以 days 参数控制,7 天正好一屏放得下,不做分页。
const RECENT_DAYS: number = 7;
// 收支条的最小可见宽度:非零金额哪怕很小也画出一点,避免看起来像 0。
const BAR_MIN_PERCENT: number = 4;

enum LdcPhase {
  LOADING = 0,
  READY = 1,
  // credit 未登录:显示「去登录」。与 linux.do 的登录态无关——两边是各自独立的会话。
  ANON = 2,
  ERROR = 3,
  // 登录进行中:credit 页面全屏可见,用户在里面走 LinuxDO OAuth。
  LOGGING_IN = 4
}

/** 原生余额与七日统计。仅显式登录时短暂挂载可见网页；缓存不授予身份。 */
@Component
export struct LdcCreditPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onOverlayChanged') private imageViewerVisible: boolean = false;
  // 进入即拉起登录(个人中心点「去登录」时为真)。
  @Prop startLogin: boolean = false;
  scroller: Scroller = new Scroller();
  onBack: () => void = () => {};
  onOpenHistory: () => void = () => {};
  onOpenDoh: () => void = () => {};

  @State private phase: LdcPhase = LdcPhase.LOADING;
  @State private hasForumAccount: boolean = false;
  @State private actionEpoch: number = 0;
  @State private info?: LdcUserInfo = undefined;
  @State private dailyStats: LdcDailyStat[] = [];
  @State private errorMessage: string = '';
  @State private infoStale: boolean = true;
  @State private needsVerification: boolean = false;
  @State private dnsError: boolean = false;
  @State private dailyLoading: boolean = false;
  @State private dailyLoaded: boolean = false;
  @State private dailyError: string = '';
  private access?: NativeCreditAccess;
  @State private isLoading: boolean = false;
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private active: boolean = false;
  private readGeneration: number = 0;
  private dailyOwner: string = '';
  private pendingStartLogin: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.access = new NativeCreditAccess(() => DohProfiles.publicReadDns(context),
      () => this.lifecycle.canRead(), () => this.onAccountRevoked());
    this.hasForumAccount = this.access.hasAccount();
    this.pendingStartLogin = this.hasForumAccount && this.startLogin;
    this.applyCachedInfo();
    this.onOverlayChanged();
    this.lifecycle.start(() => this.onResume(), () => this.onPause());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.lifecycle.destroy();
    this.onPause();
    this.access?.dispose();
    this.access = undefined;
  }

  private onPause(): void {
    this.invalidateReads();
    this.access?.pause();
    // 覆盖/后台/离开后不自动重开登录网页，也不接受迟到的手动验证。
    if (this.phase === LdcPhase.LOGGING_IN) {
      this.applyCachedInfo();
      this.phase = this.info ? LdcPhase.READY : LdcPhase.ANON;
    }
  }

  private onAccountRevoked(): void {
    this.pendingStartLogin = false;
    this.dnsError = false;
    this.actionEpoch++;
    this.invalidateReads();
    this.applyCachedInfo(false);
    this.hasForumAccount = this.access?.hasAccount() === true;
    this.phase = this.hasForumAccount ? LdcPhase.ERROR : LdcPhase.ANON;
    this.errorMessage = this.hasForumAccount ? '论坛账号已变化，请点“重试”验证当前 Credit 账号' : '';
    this.needsVerification = this.hasForumAccount;
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.hasForumAccount && this.phase === LdcPhase.LOGGING_IN && this.lifecycle.canRead()) {
        // 一次显式登录只挂载一个网页；手动核对可重试，不随读取代次重建。
        ForEach([this.actionEpoch], (epoch: number) => {
          CreditLoginView({
            active: this.active && this.lifecycle.canRead(),
            verifying: this.isLoading,
            verificationMessage: this.errorMessage,
            verificationDnsError: this.dnsError,
            onVerify: async (header: string | undefined): Promise<void> => {
              if (this.ownsLogin(epoch)) await this.loadAll(header, true);
            },
            onCancel: () => { if (this.ownsLogin(epoch)) this.cancelLogin(); },
            onOpenDoh: () => { if (this.ownsLogin(epoch)) this.onOpenDoh(); }
          })
        }, (epoch: number) => epoch.toString())
      } else {
        this.ScrollableContent()
        ForEach([this.actionEpoch], (epoch: number) => {
          this.TitleBarOverlay(epoch)
        }, (epoch: number) => epoch.toString())
      }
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

  // ==================== 顶栏 ====================

  @Builder
  private TitleBarOverlay(epoch: number) {
    HdsNavigation() {
      Column()
        .width('100%')
        .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle(),
      content: {
        title: {
          mainTitle: 'LINUX DO Credit'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            if (!this.lifecycle.canRead() || epoch !== this.actionEpoch) return;
            this.lifecycle.setShown(false);
            this.onBack();
          }
        }
      }
    })
    .bindToScrollable([this.scroller])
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

  // ==================== 内容 ====================

  @Builder
  private ScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        ForEach([this.actionEpoch], (epoch: number) => {
          if (!this.hasForumAccount) {
            this.MessageState('请先登录论坛账号', '登录后请点“重试”，验证 Credit 账号并查看余额。', epoch)
          } else if (this.phase === LdcPhase.READY && this.info) {
            this.BalanceCard(epoch)
            this.HistoryEntry(epoch)
            this.DailyCard(epoch)
            this.PoweredByFooter()
          } else if (this.phase === LdcPhase.ANON) {
            this.MessageState('未登录 LINUX DO Credit', this.errorMessage || '使用 LINUX DO 账号登录后，即可查看余额与获取记录', epoch)
          } else if (this.phase === LdcPhase.ERROR) {
            this.MessageState('暂时无法获取', this.errorMessage || '可能是网络问题或需要完成人机验证', epoch)
          } else if (this.phase === LdcPhase.LOADING) {
            this.LoadingState()
          }
        }, (epoch: number) => epoch.toString())

        Row()
          .width('100%')
          .height(40)
      }
      .width('100%')
      .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .align(Alignment.Top)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private HistoryEntry(epoch: number) {
    Button('红包中心', { type: ButtonType.Normal })
      .width('100%').height(48)
      .fontSize(16).fontColor(this.accent.color)
      .backgroundColor($r('app.color.surface_card'))
      .borderRadius(CARD_RADIUS)
      .margin({ bottom: CARD_GAP })
      .onClick(() => {
        if (this.canAct(epoch) && this.phase === LdcPhase.READY) this.onOpenHistory();
      })
  }

  @Builder
  private BalanceAction(epoch: number, verify: boolean) {
    Button(verify ? '完成访问验证' : '刷新余额', { type: ButtonType.Normal })
      .fontSize(14).height(44).fontColor(this.accent.color).backgroundColor(Color.Transparent)
      .padding({ left: 12, right: 12 })
      .enabled(!this.isLoading)
      .onClick(() => {
        if (!this.canAct(epoch) || this.phase !== LdcPhase.READY || this.isLoading || verify !== this.needsVerification) return;
        if (verify) this.beginLogin();
        else this.retry();
      })
  }

  // @Builder 按值传参：操作保留渲染时的 epoch，金额则在 Text 中读取当前的 this.info。
  @Builder
  private BalanceCard(epoch: number) {
    Column() {
      Row() {
        Text('可用余额')
          .fontSize(14).fontColor($r('app.color.text_secondary')).layoutWeight(1)
        if (this.needsVerification) {
          this.BalanceAction(epoch, true)
        } else {
          this.BalanceAction(epoch, false)
        }
      }
      .width('100%')
      Row() {
        Text(this.info ? formatLdcAmount(this.info.availableBalance) : '')
          .fontSize(34)
          .flexShrink(1)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
        Text('LDC')
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_faint'))
          .margin({ left: 6, bottom: 4 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Bottom)
      if (this.infoStale || this.isLoading || this.errorMessage.length > 0) {
        Text(this.errorMessage || (this.isLoading ? '正在刷新余额' : '余额待刷新，当前显示上次记录'))
          .fontSize(13).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
          .margin({ top: 8 })
      }
      // 保留刷新与上次余额；缓存不能隐藏原生会话不可用时的显式登录入口。
      if (this.dnsError) {
        this.DohRecovery(epoch)
      } else if (!this.isLoading && !this.needsVerification && this.access?.isReady() === false) {
        Button('去登录', { type: ButtonType.Normal })
          .fontSize(14).height(44).fontColor(this.accent.color).backgroundColor(Color.Transparent)
          .padding({ left: 12, right: 12 }).margin({ top: 8 })
          .onClick(() => {
            if (this.canAct(epoch) && this.phase === LdcPhase.READY && !this.isLoading && !this.access?.isReady()) {
              this.beginLogin();
            }
          })
      }

      Divider()
        .strokeWidth(0.5)
        .color($r('app.color.border'))
        .margin({ top: 14, bottom: 14 })

      Row() {
        this.MetricCell('社区余额', (info: LdcUserInfo) => info.communityBalance)
        this.MetricCell('待结算', (info: LdcUserInfo) => info.pendingBalance)
      }
      .width('100%')

      Row() {
        this.MetricCell('剩余额度', (info: LdcUserInfo) => info.remainQuota)
        this.MetricCell('每日限额', (info: LdcUserInfo) => info.dailyLimit)
      }
      .width('100%')
      .margin({ top: 14 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 4, bottom: CARD_PADDING })
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP, bottom: CARD_GAP })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private MetricCell(label: string, amount: (info: LdcUserInfo) => string) {
    Column() {
      Text(this.info ? formatLdcAmount(amount(this.info)) : '')
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
      Text(label)
        .fontSize(12)
        .fontColor($r('app.color.text_faint'))
        .width('100%')
        .margin({ top: 2 })
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private DailyCard(epoch: number) {
    Column() {
      Row() {
        Text(`最近 ${RECENT_DAYS} 天`)
          .fontSize(15)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        if (this.dailyLoaded && !this.dailyLoading && this.dailyError.length === 0) {
          Text(`共 +${formatLdcAmount(this.totalIncome())}`)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.ldc_income'))
        }
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 6 })

      if (this.dailyLoading) {
        Text('正在更新统计').fontSize(13).fontColor($r('app.color.text_secondary')).padding(CARD_PADDING)
      }
      if (this.dailyError.length > 0) {
        Text(this.dailyError).fontSize(13).lineHeight(20)
          .fontColor($r('app.color.text_secondary')).width('100%').padding(CARD_PADDING)
        if (this.dailyStats.length > 0) {
          Text('以下为上次记录，尚未更新').fontSize(12).fontColor($r('app.color.text_faint')).padding(CARD_PADDING)
        }
        Button('重试统计', { type: ButtonType.Normal })
          .height(44).fontColor(this.accent.fill).backgroundColor(Color.Transparent)
          .enabled(!this.dailyLoading && !this.isLoading).onClick(() => {
            if (this.canAct(epoch)) this.retryDailyStats();
          })
      }
      if (this.dailyStats.length > 0) {
        // 同日收支变化时替换该行；复用行的条宽仍由 incomeBarWidth 读取当期最大值。
        ForEach(this.dailyStats, (stat: LdcDailyStat) => {
          this.DailyRow(stat)
        }, (stat: LdcDailyStat) => `${stat.date}:${stat.income}:${stat.expense}`)
      } else if (this.dailyLoaded && !this.dailyLoading && this.dailyError.length === 0) {
        Text('最近没有获取记录')
          .fontSize(13)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: CARD_PADDING })
      }
    }
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private DailyRow(stat: LdcDailyStat) {
    Column() {
      Row() {
        Text(ldcDayLabel(stat.date))
          .fontSize(14)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        if (ldcAmountValue(stat.expense) > 0) {
          Text(`-${formatLdcAmount(stat.expense)}`)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.ld_danger'))
            .margin({ right: 10 })
        }
        Text(ldcAmountValue(stat.income) > 0 ? `+${formatLdcAmount(stat.income)}` : '—')
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(ldcAmountValue(stat.income) > 0 ? $r('app.color.ldc_income') : $r('app.color.text_faint'))
      }
      .width('100%')

      // 收入条:按当期最大值等比,给 7 天的多寡一个一眼可辨的形状。
      Stack({ alignContent: Alignment.Start }) {
        Column()
          .width('100%')
          .height(5)
          .borderRadius(2.5)
          .backgroundColor($r('app.color.surface_muted'))
        Column()
          .width(this.incomeBarWidth(stat))
          .height(5)
          .borderRadius(2.5)
          .backgroundColor($r('app.color.ldc_income'))
      }
      .width('100%')
      .margin({ top: 8 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 11, bottom: 11 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private PoweredByFooter() {
    Row() {
      Text('数据来自 ')
        .fontSize(12)
        .fontColor($r('app.color.text_faint'))
      Text('credit.linux.do')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_secondary'))
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: 18, bottom: 10 })
  }

  @Builder
  private LoadingState() {
    Column() {
      LoadingProgress()
        .width(32)
        .height(32)
        .color(this.accent.color)
      Text('正在获取 Credit 数据')
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .margin({ top: 14 })
    }
    .width('100%')
    .height(280)
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  private MessageButton(label: string, action: () => void) {
    Button(label)
      .fontSize(15).fontWeight(FontWeight.Medium)
      .fontColor(Color.White).backgroundColor(this.accent.fill)
      .height(44).padding({ left: 40, right: 40 }).borderRadius(22)
      .margin({ top: 22 }).onClick(action)
  }

  @Builder
  private DohRecovery(epoch: number) {
    Button('DoH 设置', { type: ButtonType.Normal })
      .fontSize(14).height(44).fontColor(this.accent.color).backgroundColor(Color.Transparent)
      .onClick(() => {
        if (this.canAct(epoch) && this.dnsError && !this.dailyLoading && !this.isLoading) this.onOpenDoh();
      })
  }

  @Builder
  private MessageState(title: string, subtitle: string, epoch: number) {
    Column() {
      SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
        .fontSize(40)
        .fontColor([$r('app.color.text_faint')])
        .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      Text(title)
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .margin({ top: 16 })
      Text(subtitle)
        .fontSize(13)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 6 })
        .padding({ left: 24, right: 24 })
      if (!this.hasForumAccount) {
        this.MessageButton('登录论坛账号', () => {
          if (this.canAct(epoch, false)) LoginGate.requestLogin();
        })
      } else {
        if (this.dnsError) {
          this.DohRecovery(epoch)
        } else {
          this.MessageButton('去登录', () => {
            if (this.canAct(epoch) && !this.dnsError && (this.phase === LdcPhase.ANON || this.phase === LdcPhase.ERROR)) {
              this.beginLogin();
            }
          })
        }
        if (this.phase === LdcPhase.ERROR) {
          this.MessageButton('重试', () => {
            if (this.canAct(epoch) && this.phase === LdcPhase.ERROR) this.retry();
          })
        }
      }
    }
    .width('100%')
    .height(320)
    .justifyContent(FlexAlign.Center)
  }

  // ==================== 原生会话与数据加载 ====================

  private canApplyRead(generation: number): boolean {
    // 旧读取不能探测新授权；hasAccount 可能同步撤权，返回后再核对代次。
    if (!this.lifecycle.canRead() || generation !== this.readGeneration) return false;
    return this.access?.hasAccount() === true && generation === this.readGeneration;
  }

  private async loadAll(header?: string, visibleLogin: boolean = false): Promise<void> {
    if (!this.lifecycle.canRead() || !this.access || this.isLoading) return;
    if (!this.access.hasAccount()) return;
    const generation: number = ++this.readGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    this.isLoading = true;
    this.dnsError = false;
    this.dailyLoading = false;
    this.errorMessage = '';
    const result: NativeCreditSessionResult = visibleLogin ? await this.access.adoptVisibleLogin(header) :
      await this.access.restore();
    if (!this.canApplyRead(generation)) return;
    this.isLoading = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.access.pause();
      this.settleChangedState();
      return;
    }
    this.needsVerification = result.state === 'challenge' || result.state === 'identity-mismatch';
    if (result.state === 'ready' && result.info && this.access.isReady()) {
      if (!LdcCreditSession.setCachedInfo(result.info, version, revision)) { this.settleChangedState(); return; }
      this.info = result.info;
      this.infoStale = false;
      this.phase = LdcPhase.READY;
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.canApplyRead(generation)) return;
      await this.loadDailyStats(new LdcCreditService(this.access));
      return;
    }
    if (result.state === 'cancelled') return;
    if (result.state === 'expired' || result.state === 'identity-mismatch') {
      LdcCreditSession.clearCache();
      this.applyCachedInfo();
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.canApplyRead(generation)) return;
    }
    this.infoStale = true;
    this.dnsError = result.state === 'dns-error';
    this.errorMessage = this.dnsError ? 'Credit 域名解析失败，请检查 DoH 设置后重试' :
      result.state === 'challenge' ? '请点击登录，手动完成 Credit 访问验证后再验证账号' :
      result.state === 'identity-mismatch' ? 'Credit 账号与当前论坛账号不一致，请重新登录' :
        result.state === 'storage-error' ? '安全会话暂时不可用，请重试；登录凭据尚未恢复' :
          result.state === 'expired' ? 'Credit 登录已失效，请重新登录' : '尚未建立 Credit 会话或连接未完成，请重试或登录 Credit';
    if (!visibleLogin) this.phase = this.info ? LdcPhase.READY :
      (result.state === 'expired' ? LdcPhase.ANON : LdcPhase.ERROR);
  }

  private async loadDailyStats(service: LdcCreditService): Promise<void> {
    if (!this.lifecycle.canRead() || !this.access?.isReady() || this.dailyLoading || !this.info ||
      this.info.username.toLowerCase() !== LdcCreditSession.getVerifiedUsername().toLowerCase()) { return; }
    const generation: number = this.readGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    if (this.dailyOwner !== this.info.username.toLowerCase()) {
      this.dailyStats = [];
      this.dailyLoaded = false;
      this.dailyOwner = this.info.username.toLowerCase();
    }
    this.dailyLoading = true;
    this.dnsError = false;
    this.dailyError = '';
    const result: NetworkResult<LdcDailyStat[]> = await service.getDailyStats(RECENT_DAYS);
    if (!this.canApplyRead(generation)) return;
    this.dailyLoading = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.settleChangedState();
      this.dailyError = 'Credit 状态已变化，请重试统计';
      return;
    }
    if (result.success && result.data) {
      this.dailyStats = LdcCreditPage.sortNewestFirst(result.data);
      this.dailyLoaded = true;
    } else if ((result.notLoggedIn || result.statusCode === 401) && result.challengeState === ChallengeState.NONE &&
      !result.error?.requiresChallenge) {
      this.settleLoggedOut();
    } else {
      this.dailyError = friendlyFailure(result, { subject: '最近七日统计', action: '加载' });
      this.dnsError = result.error?.suggestNetworkSettings === true;
      this.needsVerification = result.error?.requiresChallenge === true;
    }
  }

  private retryDailyStats(): void {
    if (this.lifecycle.canRead() && !this.isLoading && this.phase === LdcPhase.READY) {
      if (this.access?.isReady()) this.loadDailyStats(new LdcCreditService(this.access));
      else this.retry();
    }
  }

  private applyCachedInfo(allowCache: boolean = true): void {
    this.info = allowCache && this.access?.hasAccount() ? LdcCreditSession.getCachedInfo() : undefined;
    this.infoStale = !LdcCreditSession.isCacheFresh();
    if (this.dailyOwner !== (this.info?.username || '').toLowerCase()) {
      this.dailyStats = [];
      this.dailyLoaded = false;
      this.dailyError = '';
      this.dailyOwner = (this.info?.username || '').toLowerCase();
    }
  }

  private settleChangedState(): void {
    this.applyCachedInfo();
    this.infoStale = true;
    this.errorMessage = 'Credit 状态已变化，请刷新后继续';
    if (this.phase !== LdcPhase.LOGGING_IN) { this.phase = this.info ? LdcPhase.READY : LdcPhase.ERROR; }
  }

  private settleLoggedOut(): void {
    this.access?.pause();
    LdcCreditSession.clearCache();
    this.applyCachedInfo();
    this.phase = LdcPhase.ANON;
    this.errorMessage = 'Credit 登录已失效，请重新登录';
    LdcCreditEventBus.notifyCreditChanged();
  }

  private invalidateReads(): void {
    this.readGeneration++;
    this.isLoading = false;
    this.dailyLoading = false;
    this.infoStale = true;
  }

  // 官方界面是最新的一天在最上面。接口给的顺序不保证,故按日期串倒序自己排一遍——
  // 日期是 'YYYY-MM-DD' 定长格式,字典序即时间序,不必解析成 Date。
  private static sortNewestFirst(stats: LdcDailyStat[]): LdcDailyStat[] {
    const sorted: LdcDailyStat[] = stats.slice();
    sorted.sort((left: LdcDailyStat, right: LdcDailyStat) => right.date.localeCompare(left.date));
    return sorted;
  }

  private retry(): void {
    if (!this.lifecycle.canRead() || this.isLoading) return;
    this.phase = this.info ? LdcPhase.READY : LdcPhase.LOADING;
    this.loadAll();
  }

  private beginLogin(): void {
    if (!this.lifecycle.canRead() || !this.access?.hasAccount()) return;
    this.actionEpoch++;
    this.invalidateReads();
    this.access.pause();
    this.dnsError = false;
    this.errorMessage = '';
    this.phase = LdcPhase.LOGGING_IN;
  }

  private canAct(epoch: number, granted: boolean = true): boolean {
    // hasAccount 可能同步触发撤权通知，最后再核对控件代次。
    if (epoch !== this.actionEpoch || !this.lifecycle.canRead()) return false;
    return this.access?.hasAccount() === granted && epoch === this.actionEpoch;
  }

  private ownsLogin(epoch: number): boolean {
    return this.canAct(epoch) && this.phase === LdcPhase.LOGGING_IN;
  }

  private cancelLogin(): void {
    this.actionEpoch++;
    this.invalidateReads();
    this.access?.pause();
    this.applyCachedInfo();
    this.dnsError = false;
    this.errorMessage = '';
    this.phase = this.info ? LdcPhase.READY : LdcPhase.ANON;
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.searchOverlayVisible && !this.imageViewerVisible);
  }

  private onResume(): void {
    this.actionEpoch++;
    this.applyCachedInfo();
    if (!this.hasForumAccount) return;
    if (this.pendingStartLogin) {
      this.pendingStartLogin = false;
      this.beginLogin();
      if (this.phase === LdcPhase.LOGGING_IN) return;
    }
    this.phase = this.info ? LdcPhase.READY : LdcPhase.LOADING;
    this.loadAll();
  }

  // ==================== 计算辅助 ====================

  private totalIncome(): string {
    let total: number = 0;
    for (let index: number = 0; index < this.dailyStats.length; index++) {
      total += ldcAmountValue(this.dailyStats[index].income);
    }
    // 合计是派生的展示值,这里才允许落到数值域;逐日金额本身始终保持字符串原样。
    return `${Math.round(total * 100) / 100}`;
  }

  private incomeBarWidth(stat: LdcDailyStat): string {
    const value: number = ldcAmountValue(stat.income);
    if (value <= 0) {
      return '0%';
    }
    let max: number = 0;
    for (let index: number = 0; index < this.dailyStats.length; index++) {
      const current: number = ldcAmountValue(this.dailyStats[index].income);
      if (current > max) {
        max = current;
      }
    }
    if (max <= 0) {
      return '0%';
    }
    const percent: number = (value / max) * 100;
    return `${percent < BAR_MIN_PERCENT ? BAR_MIN_PERCENT : Math.round(percent * 10) / 10}%`;
  }
}
