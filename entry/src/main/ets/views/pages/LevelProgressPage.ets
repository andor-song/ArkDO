import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { LinuxDoConstants } from '../../common/constants/AppConstants';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { NativeConnectAccess } from '../../services/connect/NativeConnectAccess';
import { NativeConnectSessionResult } from '../../services/session/NativeConnectSession';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { DohProfiles } from '../../services/network/DohProfiles';
import { CreditLoginView } from '../components/CreditLoginView';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import {
  ConnectBarItem,
  ConnectLevelData,
  ConnectQuotaItem,
  ConnectRingItem,
  ConnectVetoItem
} from '../../models/ConnectLevel';
import { PageHeader } from '../components/PageHeader';
import { CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';

// 页面布局:两侧留白 12,卡片圆角/内距对齐 connect(--radius-lg 16 / --sp-4 16)。
const SECTION_TOP: number = 20;
const SECTION_BOTTOM: number = 16;

// connect 的半透明描边/图标底(rgba → #AARRGGBB)。0.2≈0x33,0.15≈0x26。
const BORDER_SUCCESS: string = '#3322C55E';
const BORDER_DANGER: string = '#33EF4444';
const ICONBG_SUCCESS: string = '#2622C55E';
const ICONBG_DANGER: string = '#26EF4444';

// connect 进度条填充渐变(met 绿 #22c55e→#4ade80 / unmet 橙 #f59e0b→#fbbf24)。
const BAR_GRADIENT_MET: Array<[ResourceColor, number]> = [['#22C55E', 0.0], ['#4ADE80', 1.0]];
const BAR_GRADIENT_UNMET: Array<[ResourceColor, number]> = [['#F59E0B', 0.0], ['#FBBF24', 1.0]];

// 页面也有总等待上限；原生取消或迟到的完成都不能改变下一次读取。
const READY_TIMEOUT_MS: number = 20000;

enum LoadPhase {
  LOADING = 0,
  READY = 1,
  ERROR = 2,
  ANON = 3,
  LOGGING_IN = 4
}

/** 原生 Connect 等级卡片；仅明确点击登录时短暂挂载共享的可见登录网页。 */
@Component
export struct LevelProgressPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onOverlayChanged') private imageViewerVisible: boolean = false;
  // 兼容路由显示提示；是否授权只由 NativeConnectAccess 的已验证论坛账号决定。
  @Prop isLoggedIn: boolean = false;
  @Prop useHostTitleBar: boolean = false;
  scroller: Scroller = new Scroller();
  isRouteActive: () => boolean = () => true;
  onBack: () => void = () => {};
  onOpenWeb: (url: string, title?: string) => void = () => {};
  onOpenDoh: () => void = () => {};

  @State private phase: LoadPhase = LoadPhase.LOADING;
  @State private data?: ConnectLevelData = undefined;
  @State private isLoading: boolean = false;
  @State private errorTitle: string = '';
  @State private errorMessage: string = '';
  @State private dnsError: boolean = false;
  @State private readGeneration: number = 0;
  @State private loginGeneration: number = 0;
  private access?: NativeConnectAccess;
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private active: boolean = false;
  private readyTimer: number = -1;
  private cancelPending?: () => void;

  aboutToAppear(): void {
    if (this.active) return;
    this.active = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.access = new NativeConnectAccess(() => DohProfiles.publicReadDns(context),
      () => this.canRead(), () => this.onAccountRevoked());
    this.onOverlayChanged();
    this.lifecycle.start(() => this.onResume(), () => this.onPause());
  }

  aboutToDisappear(): void {
    if (!this.active) return;
    this.active = false;
    this.lifecycle.destroy();
    this.invalidateReads();
    this.loginGeneration++;
    this.access?.dispose();
    this.access = undefined;
  }

  build() {
    NavDestination() {
    Stack() {
      if (this.phase === LoadPhase.LOGGING_IN && this.canDisplay() && this.access?.hasAccountForDisplay() === true) {
        // 验证失败可以在同一登录页再试，只有新一轮显式登录才换实例。
        ForEach([this.loginGeneration], (login: number) => {
          this.VisibleLogin(login)
        }, (login: number) => login.toString())
      } else if (this.useHostTitleBar) {
        this.HostNavigation()
      } else {
        this.LegacyPageContent()
      }
    }
    .width('100%')
    .height('100%')
    .alignContent(Alignment.TopStart)
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onShown(() => this.onShown())
    .onHidden(() => this.lifecycle.setShown(false))
  }

  @Builder
  private VisibleLogin(login: number) {
    Column() {
      CreditLoginView({
        target: 'connect',
        active: this.canDisplay(),
        verifying: this.isLoading,
        verificationMessage: this.errorMessage,
        verificationDnsError: this.dnsError,
        onVerify: async (header: string): Promise<void> => { await this.verifyVisibleLogin(header, login); },
        onCancel: () => this.cancelLogin(login),
        onOpenDoh: () => {
          if (this.ownsLogin(login)) this.onOpenDoh();
        }
      })
    }
    .width('100%')
    .height('100%')
    .padding({ top: this.sysTopInset, bottom: this.sysBottomInset })
  }

  // ==================== 顶栏 ====================

  @Builder
  private HostNavigation() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.HostScrollableContent()
      this.HostTitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private HostTitleBarOverlay() {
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
          mainTitle: '等级进度'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.goBack();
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

  @Builder
  private LegacyPageContent() {
    Column() {
      this.TitleBar()
      this.LegacyScrollableContent()
    }
    .width('100%')
    .height('100%')
    .padding({ top: this.sysTopInset })
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private TitleBar() {
    PageHeader({
      title: '等级进度',
      paddingRight: 12,
      onBack: () => {
        this.goBack();
      }
    })
  }

  @Builder
  private HostScrollableContent() {
    Scroll(this.scroller) {
      this.LevelProgressContent(true)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .align(Alignment.Top)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private LegacyScrollableContent() {
    Scroll(this.scroller) {
      this.LevelProgressContent(false)
    }
    .layoutWeight(1)
    .width('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .align(Alignment.Top)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
  }

  @Builder
  private LevelProgressContent(useTitleBarSpacer: boolean) {
    Column() {
      if (useTitleBarSpacer) {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
      }

      // 两个账号可能同处 ERROR；按读取代次重建内容，不能沿用旧按钮闭包或卡片。
      ForEach([this.readGeneration], (generation: number) => {
        if (this.phase === LoadPhase.ANON || this.access?.hasAccountForDisplay() !== true) {
          this.MessageState('请先登录论坛账号', '请返回「我的」登录论坛账号，再查看等级进度。', false, generation)
        } else if (this.phase === LoadPhase.READY && this.data && this.canDisplay()) {
          this.LevelCard(this.data)
          this.PoweredByFooter()
        } else if (this.phase === LoadPhase.LOADING) {
          this.LoadingState()
        } else if (this.phase === LoadPhase.ERROR && this.canDisplay()) {
          this.MessageState(this.errorTitle, this.errorMessage, true, generation)
        }
      }, (generation: number) => generation.toString())
    }
    .width('100%')
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN })
    .alignItems(HorizontalAlign.Start)
  }

  // ==================== 主卡片 ====================

  @Builder
  private LevelCard(data: ConnectLevelData) {
    Column() {
      // 头部:标题 + 达标状态药丸
      Row() {
        Text(data.title.length > 0 ? data.title : '信任级别要求')
          .fontSize(16)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.connect_text_primary'))
          .layoutWeight(1)
        if (data.statusLabel.length > 0) {
          Text(data.statusLabel)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(data.statusIsMet ? $r('app.color.connect_success') : $r('app.color.connect_danger'))
            .backgroundColor(data.statusIsMet ? $r('app.color.connect_success_bg') : $r('app.color.connect_danger_bg'))
            .padding({ left: 10, right: 10, top: 3, bottom: 3 })
            .borderRadius(999)
            .margin({ left: 8 })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (data.subtitle.length > 0) {
        Text(data.subtitle)
          .fontSize(13)
          .fontColor($r('app.color.connect_text_tertiary'))
          .width('100%')
          .margin({ top: 6 })
      }

      // 活跃程度(环形)
      if (data.rings.length > 0) {
        this.SectionTitle('活跃程度', true)
        Row() {
          ForEach(data.rings, (ring: ConnectRingItem) => {
            this.RingItem(ring)
          }, (ring: ConnectRingItem, index: number) => `ring_${index}_${ring.label}`)
        }
        .width('100%')
        .margin({ bottom: SECTION_BOTTOM })
      }

      // 互动参与(进度条)
      if (data.bars.length > 0) {
        this.SectionTitle('互动参与', data.rings.length === 0)
        ForEach(data.bars, (bar: ConnectBarItem, index: number) => {
          this.BarItem(bar, index > 0)
        }, (bar: ConnectBarItem, index: number) => `bar_${index}_${bar.label}`)
      }

      // 合规记录(配额卡 + 否决项)
      if (data.quotas.length > 0 || data.vetos.length > 0) {
        this.SectionTitle('合规记录', data.rings.length === 0 && data.bars.length === 0)
        ForEach(data.quotas, (quota: ConnectQuotaItem, index: number) => {
          this.QuotaCard(quota, index > 0)
        }, (quota: ConnectQuotaItem, index: number) => `quota_${index}_${quota.label}`)
        ForEach(data.vetos, (veto: ConnectVetoItem, index: number) => {
          this.VetoCard(veto, index > 0 || data.quotas.length > 0)
        }, (veto: ConnectVetoItem, index: number) => `veto_${index}_${veto.label}`)
      }

      // 结论区
      Divider()
        .strokeWidth(1)
        .color($r('app.color.connect_border'))
        .margin({ top: SECTION_TOP, bottom: 14 })
      if (data.hint.length > 0) {
        Text(data.hint)
          .fontSize(12)
          .fontColor($r('app.color.connect_text_tertiary'))
          .width('100%')
      }
      if (data.conclusion.length > 0) {
        Text(data.conclusion)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(data.conclusionIsMet ? $r('app.color.connect_success') : $r('app.color.connect_danger'))
          .width('100%')
          .margin({ top: 8 })
      }
    }
    .width('100%')
    .padding(CARD_PADDING)
    .backgroundColor($r('app.color.connect_card'))
    .borderRadius(CARD_RADIUS)
    .border({ width: 1, color: $r('app.color.connect_border') })
    .margin({ top: PAGE_MARGIN })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SectionTitle(title: string, first: boolean) {
    Text(title)
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.connect_text_tertiary'))
      .letterSpacing(0.5)
      .width('100%')
      .margin({ top: first ? SECTION_BOTTOM : SECTION_TOP, bottom: SECTION_BOTTOM })
  }

  // 活跃程度环:Progress 环 + 中心当前值/目标值 + 底部标签。met 绿 / unmet 橙。
  @Builder
  private RingItem(ring: ConnectRingItem) {
    Column() {
      Stack() {
        Progress({ value: this.ringPercent(ring), total: 100, type: ProgressType.Ring })
          .width(74)
          .height(74)
          .color(ring.met ? $r('app.color.connect_success') : $r('app.color.connect_warning'))
          .backgroundColor($r('app.color.connect_track'))
          .style({ strokeWidth: 6, enableSmoothEffect: true })
        Column() {
          Text(ring.current)
            .fontSize(13)
            .fontWeight(FontWeight.Bold)
            .fontColor(ring.met ? $r('app.color.connect_success') : $r('app.color.connect_warning'))
          Text(ring.target)
            .fontSize(11)
            .fontColor($r('app.color.connect_text_tertiary'))
        }
      }
      .width(74)
      .height(74)

      Text(ring.label)
        .fontSize(12)
        .fontColor($r('app.color.connect_text_secondary'))
        .margin({ top: 8 })
    }
    .layoutWeight(1)
  }

  // 互动参与进度条:标签 + 数值(met 绿/unmet 橙) + 轨道/渐变填充。
  @Builder
  private BarItem(bar: ConnectBarItem, spaced: boolean) {
    Column() {
      Row() {
        Text(bar.label)
          .fontSize(13)
          .fontColor($r('app.color.connect_text_secondary'))
          .layoutWeight(1)
        Text(bar.nums)
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(bar.met ? $r('app.color.connect_success') : $r('app.color.connect_warning'))
      }
      .width('100%')

      Stack({ alignContent: Alignment.Start }) {
        Column()
          .width('100%')
          .height(8)
          .borderRadius(4)
          .backgroundColor($r('app.color.connect_track'))
        Column()
          .width(this.barWidth(bar))
          .height(8)
          .borderRadius(4)
          .linearGradient({
            angle: 90,
            colors: bar.met ? BAR_GRADIENT_MET : BAR_GRADIENT_UNMET
          })
      }
      .width('100%')
      .margin({ top: 6 })
    }
    .width('100%')
    .margin({ top: spaced ? 14 : 0 })
  }

  // 合规配额卡:标签 + N/总 + 分段格(前 used 段红,其余淡绿)。unmet 时卡片红底红边。
  @Builder
  private QuotaCard(quota: ConnectQuotaItem, spaced: boolean) {
    Column() {
      Row() {
        Text(quota.label)
          .fontSize(13)
          .fontColor($r('app.color.connect_text_secondary'))
          .layoutWeight(1)
        Text(quota.nums)
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(quota.met ? $r('app.color.connect_text_tertiary') : $r('app.color.connect_danger'))
      }
      .width('100%')

      Row({ space: 5 }) {
        ForEach(this.range(quota.slots), (slot: number) => {
          Column()
            .layoutWeight(1)
            .height(6)
            .borderRadius(3)
            .backgroundColor(slot < quota.used ? $r('app.color.connect_danger') : $r('app.color.connect_success'))
            .opacity(slot < quota.used ? 0.8 : 0.25)
        }, (slot: number) => `slot_${slot}`)
      }
      .width('100%')
      .margin({ top: 10 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
    .borderRadius(10)
    .backgroundColor(quota.met ? $r('app.color.connect_card') : $r('app.color.connect_danger_bg'))
    .border({ width: 1, color: quota.met ? $r('app.color.connect_border') : BORDER_DANGER })
    .margin({ top: spaced ? 12 : 0 })
  }

  // 否决项卡:圆形勾/叉图标 + 标签/说明 + 次数。met 绿底绿字勾 / unmet 红底红字叉。
  @Builder
  private VetoCard(veto: ConnectVetoItem, spaced: boolean) {
    Row({ space: 12 }) {
      Stack() {
        SymbolGlyph(veto.met ? $r('sys.symbol.checkmark') : $r('sys.symbol.xmark'))
          .fontSize(15)
          .fontColor([veto.met ? $r('app.color.connect_success') : $r('app.color.connect_danger')])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }
      .width(28)
      .height(28)
      .borderRadius(14)
      .backgroundColor(veto.met ? ICONBG_SUCCESS : ICONBG_DANGER)

      Column() {
        Text(veto.label)
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.connect_text_primary'))
          .width('100%')
        if (veto.desc.length > 0) {
          Text(veto.desc)
            .fontSize(12)
            .fontColor($r('app.color.connect_text_secondary'))
            .width('100%')
            .margin({ top: 2 })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      Text(veto.value)
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor(veto.met ? $r('app.color.connect_success') : $r('app.color.connect_danger'))
    }
    .width('100%')
    .height(64)
    .padding({ left: CARD_PADDING, right: CARD_PADDING })
    .borderRadius(10)
    .backgroundColor(veto.met ? $r('app.color.connect_success_bg') : $r('app.color.connect_danger_bg'))
    .border({ width: 1, color: veto.met ? BORDER_SUCCESS : BORDER_DANGER })
    .margin({ top: spaced ? 12 : 0 })
  }

  @Builder
  private PoweredByFooter() {
    Row() {
      Text('Powered by ')
        .fontSize(12)
        .fontColor($r('app.color.connect_text_tertiary'))
      Text('LINUX DO')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.connect_text_secondary'))
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .padding({ top: 18, bottom: 30 })
  }

  // ==================== 加载 / 消息态 ====================

  @Builder
  private LoadingState() {
    Column() {
      LoadingProgress()
        .width(32)
        .height(32)
        .color(this.accent.color)
      Text('正在加载等级数据')
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .margin({ top: 14 })
    }
    .width('100%')
    .height(280)
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  private MessageState(title: string, subtitle: string, retryable: boolean, generation: number) {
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
      if (retryable) {
        Row({ space: 10 }) {
          Button('重试')
            .fontSize(15)
            .fontColor(Color.White)
            .backgroundColor(this.accent.fill)
            .height(42)
            .padding({ left: 28, right: 28 })
            .borderRadius(21)
            .onClick(() => {
              this.retry(generation);
            })
          if (!this.dnsError) {
            Button('在应用内打开网页')
              .fontSize(15)
              .fontColor(this.accent.color)
              .backgroundColor($r('app.color.surface_card'))
              .height(42)
              .padding({ left: 20, right: 20 })
              .borderRadius(21)
              .onClick(() => {
                if (this.canAct(generation)) this.onOpenWeb(LinuxDoConstants.CONNECT_URL, '等级进度');
              })
          }
        }
        .margin({ top: 22 })
        if (!this.dnsError) {
          Button('登录 / 验证 Connect')
            .fontSize(15).height(44).fontColor(this.accent.color)
            .backgroundColor($r('app.color.surface_card'))
            .margin({ top: 12 })
            .onClick(() => this.beginLogin(generation))
        }
        Button('DoH 设置')
          .fontSize(14).height(44).fontColor(this.accent.color)
          .backgroundColor(Color.Transparent)
          .onClick(() => {
            if (this.canAct(generation)) this.onOpenDoh();
          })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 320 })
    .justifyContent(FlexAlign.Center)
  }

  // ==================== 原生读取与显式登录 ====================

  // build 期间只读；暂停和撤权都可能同步通知订阅者，留在事件及 I/O 边界处理。
  private canDisplay(): boolean {
    return this.active && this.lifecycle.canRead() && this.isRouteActive();
  }

  private canRead(): boolean {
    if (!this.active) return false;
    if (!this.isRouteActive()) {
      this.lifecycle.setShown(false);
      return false;
    }
    return this.lifecycle.canRead();
  }

  private canAct(generation: number): boolean {
    if (generation !== this.readGeneration || this.phase !== LoadPhase.ERROR || !this.canRead()) return false;
    return this.access?.hasAccount() === true && generation === this.readGeneration;
  }

  private onShown(): void {
    if (this.active) this.lifecycle.setShown(this.isRouteActive());
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.searchOverlayVisible && !this.imageViewerVisible);
  }

  private onResume(): void {
    if (this.canRead()) this.loadAll();
  }

  private onPause(): void {
    this.invalidateReads();
    this.loginGeneration++;
    this.access?.pause();
    this.phase = LoadPhase.ERROR;
    this.errorTitle = '读取已暂停';
    this.errorMessage = '返回页面后将使用原生连接重试；Connect 登录需手动重新开始。';
  }

  private onAccountRevoked(): void {
    if (!this.active) return;
    this.invalidateReads();
    this.loginGeneration++;
    this.access?.pause();
    this.phase = this.access?.hasAccount() === true ? LoadPhase.ERROR : LoadPhase.ANON;
    this.errorTitle = '论坛账号已变化';
    this.errorMessage = '请先登录并验证当前论坛账号，再重试或手动登录 / 验证 Connect。';
  }

  private invalidateReads(): void {
    this.readGeneration++;
    this.data = undefined;
    this.isLoading = false;
    this.dnsError = false;
    this.clearReadTimer();
    const cancel = this.cancelPending;
    this.cancelPending = undefined;
    cancel?.();
  }

  private clearReadTimer(): void {
    if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
    this.readyTimer = -1;
  }

  private async loadAll(header?: string, visibleLogin: boolean = false): Promise<void> {
    if (!this.canRead() || !this.access || this.isLoading) return;
    if (!this.access.hasAccount()) {
      this.data = undefined;
      this.phase = LoadPhase.ANON;
      return;
    }
    const access: NativeConnectAccess = this.access;
    const generation: number = ++this.readGeneration;
    this.data = undefined;
    this.isLoading = true;
    this.dnsError = false;
    this.errorTitle = '';
    this.errorMessage = '';
    if (!visibleLogin) this.phase = LoadPhase.LOADING;
    // 取消也结束父组件的验证 Promise；不依赖底层 I/O 及时响应取消。
    const deadline: Promise<NativeConnectSessionResult> = new Promise((resolve) => {
      this.cancelPending = () => resolve({ state: 'cancelled' });
      this.readyTimer = setTimeout(() => {
        if (generation !== this.readGeneration || !this.canRead()) return;
        this.invalidateReads();
        access.pause();
        this.errorTitle = '连接超时';
        this.errorMessage = 'Connect 原生读取超时，请重试；也可手动登录 / 验证或检查 DoH 设置。';
        if (!visibleLogin) this.phase = LoadPhase.ERROR;
      }, READY_TIMEOUT_MS);
    });
    let result: NativeConnectSessionResult = { state: 'unavailable' };
    try {
      result = await Promise.race([visibleLogin ? access.adoptVisibleLogin(header) : access.restore(), deadline]);
    } catch (_) {
      // 不显示原始错误、Cookie 或服务端正文。
    }
    if (generation !== this.readGeneration || !this.canRead() || this.access !== access) return;
    this.clearReadTimer();
    this.cancelPending = undefined;
    this.isLoading = false;
    const granted: boolean = access.hasAccount();
    if (generation !== this.readGeneration) return;
    if (!granted) { this.data = undefined; this.phase = LoadPhase.ANON; return; }
    if (result.state === 'ready' && result.data && access.isReady()) {
      this.data = result.data;
      this.loginGeneration++;
      this.phase = LoadPhase.READY;
      return;
    }
    this.data = undefined;
    if (result.state === 'unavailable' && result.dnsError === true) {
      this.dnsError = true;
      this.errorTitle = '无法连接 Connect';
      this.errorMessage = 'Connect 域名解析失败，请检查 DoH 设置后重试。';
      if (!visibleLogin) this.phase = LoadPhase.ERROR;
      return;
    }
    this.errorTitle = result.state === 'expired' ? 'Connect 登录已失效' :
      result.state === 'identity-mismatch' ? 'Connect 账号不一致' :
        result.state === 'challenge' ? '需要 Connect 访问验证' :
          result.state === 'storage-error' ? '安全会话存储不可用' :
            result.state === 'cancelled' ? '读取已取消' : '尚未获取 Connect 等级';
    this.errorMessage = result.state === 'expired' ? 'Connect 登录已失效，请手动重新登录并验证当前账号。' :
      result.state === 'identity-mismatch' ? 'Connect 账号与当前论坛账号不一致，请手动重新登录。' :
        result.state === 'challenge' ? '请手动完成 Connect 访问验证，再点击验证账号；原生重试不会打开网页。' :
          result.state === 'storage-error' ? '安全会话存储暂时不可用，请重试；凭据尚未恢复或保存。' :
            result.state === 'cancelled' ? 'Connect 读取已取消，请重试；登录需手动开始。' :
              '尚未建立 Connect 会话、连接失败或等级数据无法解析。请原生重试，或手动打开网页检查。';
    if (!visibleLogin) this.phase = LoadPhase.ERROR;
  }

  private retry(generation: number = this.readGeneration): void {
    if (this.canAct(generation) && !this.isLoading) this.loadAll();
  }

  private beginLogin(generation: number): void {
    if (!this.canAct(generation) || !this.access || this.dnsError) return;
    this.invalidateReads();
    this.access.pause();
    this.loginGeneration++;
    this.errorMessage = '';
    this.phase = LoadPhase.LOGGING_IN;
  }

  private ownsLogin(login: number): boolean {
    if (login !== this.loginGeneration || this.phase !== LoadPhase.LOGGING_IN || !this.canRead()) return false;
    return this.access?.hasAccount() === true && login === this.loginGeneration;
  }

  private async verifyVisibleLogin(header: string | undefined, login: number): Promise<void> {
    if (this.ownsLogin(login)) await this.loadAll(header, true);
  }

  private cancelLogin(login: number): void {
    if (!this.ownsLogin(login)) return;
    this.invalidateReads();
    this.loginGeneration++;
    this.access?.pause();
    this.errorTitle = 'Connect 登录已取消';
    this.errorMessage = '尚未验证 Connect 等级会话；可原生重试或手动重新登录。';
    this.phase = LoadPhase.ERROR;
  }

  private goBack(): void {
    if (this.canRead()) this.onBack();
  }

  // ==================== 计算辅助 ====================

  private ringPercent(ring: ConnectRingItem): number {
    if (ring.max > 0) {
      const pct: number = (ring.val / ring.max) * 100;
      return pct > 100 ? 100 : pct;
    }
    return ring.met ? 100 : 0;
  }

  private barWidth(bar: ConnectBarItem): string {
    let pct: number = 0;
    if (bar.max > 0) {
      pct = (bar.val / bar.max) * 100;
      if (pct > 100) {
        pct = 100;
      }
    } else if (bar.met) {
      pct = 100;
    }
    return `${Math.round(pct * 10) / 10}%`;
  }

  private range(count: number): number[] {
    const result: number[] = [];
    const safe: number = count > 0 ? count : 0;
    for (let index: number = 0; index < safe; index++) {
      result.push(index);
    }
    return result;
  }
}
