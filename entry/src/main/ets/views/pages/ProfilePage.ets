import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { GuestLoginCard } from '../components/GuestLoginCard';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { TopicCategory } from '../../models/Topic';
import { TopicMetadataBadges } from '../components/TopicBadges';
import { User } from '../../models/User';
import {
  UserActionType,
  UserActivityItem,
  UserBadgeItem,
  UserProfileDetail,
  UserSummary,
  UserSummaryStats
} from '../../models/UserProfile';
import { AppRouteName, buildLdcCreditRouteParam } from '../../navigation/AppRoutes';
import { LdcUserInfo } from '../../models/LdcCredit';
import { common } from '@kit.AbilityKit';
import { AuthService } from '../../services/auth/AuthService';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { NativeCreditAccess } from '../../services/credit/NativeCreditAccess';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { DohProfiles } from '../../services/network/DohProfiles';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { NativeCreditSessionResult } from '../../services/session/NativeCreditSession';
import { SiteCapabilities } from '../../services/site/SiteCapabilities';
import { formatLdcAmount } from '../../common/utils/LdcFormat';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { UserProfileCache } from '../../services/user/UserProfileCache';
import { UserProfileService } from '../../services/user/UserProfileService';
import { FaIconDefinition, FaIconView, getFaIcon } from '../components/FaIcon';
import { BadgeTile, badgeTypeColor } from '../components/BadgeTile';
import { UserAvatar } from '../components/UserAvatar';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { badgeHeadLabel, badgeRowFillers, badgeRowsOf, daysSince, formatCount, formatTimeRead, trustLabelWithTitleOf } from '../../common/utils/ProfileFormat';
import { BOTTOM_TAB_BAR_HEIGHT, CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { APP_IS_WIDE_STORAGE_KEY } from '../../common/utils/BreakpointManager';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { ACTIVE_FORUM_NAME_KEY, IMAGE_VIEWER_VISIBLE_KEY, PROFILE_DRAFT_COUNT_KEY, PROFILE_SCROLL_TOP_TICK_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { AppConstants } from '../../common/constants/AppConstants';

const LOG_TAG: string = '[ArkDO][Profile]';

// Discourse 信任等级中文名(0-4),user.title 缺省时的兜底展示。

// 鸿蒙设置页式卡片分组:灰底 + 无描边圆角卡片。
// 页面两侧留白 12,卡片圆角 16,卡片内部留白 16,卡片间距 12。
// 统计区固定高度:加载占位与 4×2 数据网格同高,避免数据回来后卡片长高跳动。
const STATS_AREA_HEIGHT: number = 126;
// 用户卡 meta 行(加入天数/最近发帖/浏览量)预留单行高度，允许大字体换行。
const USER_META_HEIGHT: number = 26;

// 昵称后小金标色,与帖子详情楼层作者头的徽章图标同色(TopicPostItem 的 BADGE_GOLD)。
const POST_HEADER_BADGE_GOLD: string = '#E5A50A';

// LDC 入口行的取数状态。credit.linux.do 的会话与 linux.do 各自独立:linux.do 已登录不代表
// credit 也登录,故 ANON 是常态而非异常,要给出「去登录」而不是错误提示。
enum LdcEntryPhase {
  LOADING = 0,
  READY = 1,
  ANON = 2,
  ERROR = 3
}

@Component
export struct ProfilePage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 宽屏(平板横屏 Split 双栏)下底部导航栏隐藏,滚动尾部不再让位(BOTTOM_TAB_BAR_HEIGHT)。
  @StorageProp(APP_IS_WIDE_STORAGE_KEY) private appIsWide: boolean = false;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(PROFILE_DRAFT_COUNT_KEY) private draftCount: number = 0;
  @StorageProp(PROFILE_SCROLL_TOP_TICK_KEY) @Watch('onScrollTopRequested') private scrollTopTick: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onCreditOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onCreditOverlayChanged') private imageViewerVisible: boolean = false;
  // Root 的 tab/栈顶可见态；挂载不代表用户正在看这一页。
  @Prop @Watch('onCreditVisibilityChanged') visible: boolean = false;
  showBackButton: boolean = true;
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  @Prop @Watch('handleArkWebReadyChanged') isArkWebReady: boolean = false;
  // 登录态由 RootTabPage 统一维护(会话事件 + 前台轮询),本页只接收,不再自己查
  // /session/current.json——否则每次 push 进来都闪一次「检查登录状态」。
  @Prop @Watch('handleAccountChanged') accountUser: User = { id: 0, username: '' };
  @Prop @Watch('handleAccountChanged') isLoggedIn: boolean = false;
  @Prop isCheckingSession: boolean = false;
  @Prop hasCheckedSession: boolean = false;
  // 当前论坛名镜像:未登录态要显示「登录哪个论坛」。
  @StorageProp(ACTIVE_FORUM_NAME_KEY) private activeForumName: string = '';
  onLoginClick: () => void = () => {};
  // 打开站内 Web 页(草稿等尚未原生化的入口)与原生帖子详情,由 RootTabPage 注入。
  onOpenWeb: (url: string, title?: string) => void = () => {};
  onOpenTopic: (topicId: number, title: string, postNumber?: number) => void = () => {};
  // 已读帖子列表(/read.json):当前登录用户读过的主题,无需用户名。
  onOpenReadTopics: () => void = () => {};
  // 书签已原生化:进原生书签页而非 Web。
  onOpenBookmarks: (username: string) => void = () => {};
  // 草稿已原生化:进原生草稿页而非 Web。
  onOpenDrafts: (username: string) => void = () => {};
  // 私信入口：进入原生消息中心的私信栏目，不跳转网页。
  // 登出前的系统推送清理(退订 linux.do + 解绑中继)。由 RootTabPage 注入,必须在 logout
  // 请求之前 await 完:登出后没了登录 cookie 就退不掉订阅,本机会继续收到该账号的推送。
  onLogoutCleanup: () => Promise<void> = async () => {};
  // 服务端已确认登出后的本地清态(清 currentUser / 登录态镜像 / 通知轮询 / 推送基准),由 RootTabPage
  // 注入。不靠随后的会话复查:那一次若遇 CF 盾或断网会走「失败保留上一次登录态」兜底,登录态就卡死。
  onLoggedOut: () => void = () => {};
  // 用户动态列表(我的话题/回复/点赞/最近活动全部)已原生化:filter 见 UserActionType。
  onOpenActivity: (username: string, filter: string, title: string) => void = () => {};
  // 全部徽章页已原生化:数据取自 /user-badges/{username}.json。
  onOpenBadges: (username: string, badgeCount: number) => void = () => {};
  // 设置与诊断日志已拆到独立设置页,右上角齿轮入口触发。
  onOpenSettings: () => void = () => {};
  // 点击信任等级标进入原生等级进度页(数据取自 connect.linux.do)。
  onOpenLevelProgress: () => void = () => {};
  // 编辑个人资料(原生表单页):只对登录本人开放(未登录不显示入口)。
  onOpenProfileEdit: () => void = () => {};
  // 本页是从首页头像 push 进来的二级页,返回栏走标准返回按钮。
  onBack: () => void = () => {};
  // 打开**原生**他人主页(USER_PROFILE 路由):个人中心头像/昵称/箭头点击,从网页兜底改走
  // 原生资料页(统计/徽章/赞过/关注/解决方案等全原生)。与首页点头像同一条跳转链路。
  onOpenUserProfile: (username: string, displayName: string, avatarTemplate: string, userId: number) => void = () => {};
  @State private profileDetail?: UserProfileDetail = undefined;
  @State private summaryStats?: UserSummaryStats = undefined;
  @State private detailLoading: boolean = false;
  @State private detailFailed: boolean = false;
  @State private summaryLoading: boolean = false;
  @State private summaryFailed: boolean = false;
  @State private activityLoading: boolean = false;
  @State private activityFailed: boolean = false;
  @State private activityLoaded: boolean = false;
  private profileEpoch: number = 0;
  @State private topBadges: UserBadgeItem[] = [];
  @State private selectedBadge?: UserBadgeItem = undefined;
  @State private showBadgeDetail: boolean = false;
  @State private pressedQuickKey: string = '';
  @State private recentActivity: UserActivityItem[] = [];
  @State private categories: TopicCategory[] = [];
  @State private isLoggingOut: boolean = false;
  // LINUX DO Credit 入口行的状态。
  @State private ldcPhase: LdcEntryPhase = LdcEntryPhase.LOADING;
  @State private ldcInfo?: LdcUserInfo = undefined;
  @State private ldcStale: boolean = false;
  @State private ldcMessage: string = '';
  private ldcActive: boolean = false;
  private ldcGeneration: number = 0;
  private ldcLoading: boolean = false;
  private scroller: Scroller = new Scroller();
  // 当前请求绑定的账号；同账号只重试失败块，切换账号重新加载。
  private loadedProfileUsername: string = '';
  private categoryIndex: CategoryIndex = new CategoryIndex();
  private ldcAccess?: NativeCreditAccess;
  private ldcLifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private unsubscribeLdcChanged?: () => void = undefined;

  aboutToAppear(): void {
    this.ldcActive = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.ldcAccess = new NativeCreditAccess(() => DohProfiles.publicReadDns(context),
      () => this.ldcLifecycle.canRead(), () => this.onCreditAccountRevoked());
    this.handleAccountChanged();
    // 详情页取到新余额后广播,本页压在它下面不会重新 appear,靠这条订阅刷新入口行的数字。
    if (!this.unsubscribeLdcChanged) {
      this.unsubscribeLdcChanged = LdcCreditEventBus.subscribe(() => {
        this.applyLdcCache();
      });
    }
    this.onCreditOverlayChanged();
    this.ldcLifecycle.start(() => this.refreshLdcEntry(), () => this.pauseLdcEntry());
    this.onCreditVisibilityChanged();
  }

  aboutToDisappear(): void {
    this.ldcActive = false;
    this.ldcLifecycle.destroy();
    this.resetLdcEntry();
    this.ldcAccess?.dispose();
    this.ldcAccess = undefined;
    this.profileEpoch++;
    this.loadedProfileUsername = '';
    if (this.unsubscribeLdcChanged) {
      this.unsubscribeLdcChanged();
      this.unsubscribeLdcChanged = undefined;
    }
  }

  private onScrollTopRequested(): void {
    this.scroller.scrollEdge(Edge.Top);
  }

  private onCreditVisibilityChanged(): void {
    this.ldcLifecycle.setShown(this.visible);
  }

  private onCreditOverlayChanged(): void {
    this.ldcLifecycle.setAvailable(!this.searchOverlayVisible && !this.imageViewerVisible);
  }

  private pauseLdcEntry(): void {
    this.ldcGeneration++;
    this.ldcLoading = false;
    this.ldcAccess?.pause();
    this.ldcStale = this.ldcInfo !== undefined;
  }

  private onCreditAccountRevoked(): void {
    this.resetLdcEntry();
    this.ldcPhase = LdcEntryPhase.ERROR;
    this.ldcMessage = '论坛账号已变化，点此验证当前 Credit 账号';
  }

  // 卡片分组容器:无描边,靠灰底衬托。
  @Styles
  cardStyle() {
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.ProfileScrollableContent()
      this.ProfileTitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    .bindSheet(this.showBadgeDetail, this.BadgeDetailSheet(), {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      showClose: true,
      onDisappear: () => {
        this.showBadgeDetail = false;
      }
    })
  }

  @Builder
  private ProfileScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        if (this.isLoggedIn) {
          this.LoggedInContent()
        } else {
          this.AnonymousContent()
        }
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
    // 一级 tab 页底部有飞书式导航栏悬浮覆盖;滚动尾部留出 TabBar 高度,最后一项不被遮。
    // 宽屏双栏下 TabBar 隐藏,不预留封底空档。
    .contentEndOffset(this.appIsWide ? 0 : BOTTOM_TAB_BAR_HEIGHT)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private ProfileTitleBarOverlay() {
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
          mainTitle: '我的'
        },
        backIcon: this.showBackButton ? {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.onBack();
          }
        } : undefined,
        menu: {
          value: [{
            content: {
              icon: $r('sys.symbol.gearshape'),
              label: '设置',
              isEnabled: true,
              action: () => {
                this.onOpenSettings();
              }
            }
          }]
        }
      }
    })
    .bindToScrollable([this.scroller])
    .titleMode(HdsNavigationTitleMode.MINI)
    // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
    // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
    .mode(NavigationMode.Stack)
    .hideBackButton(!this.showBackButton)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  // ==================== 登录态 ====================

  @Builder
  private LoggedInContent() {
    Column() {
      // 卡片 1:身份 + 论坛数据
      Column() {
        // 外层 Row 不挂 onClick:头像/名字/箭头各自跳网页版资料,信任标独立跳等级进度页。
        // 这样信任标的祖先都无 onClick,不会与「打开资料」冒泡冲突(本 SDK 无 stopPropagation)。
        Row() {
          UserAvatar({ user: this.accountUser, avatarSize: 56 })
            .onClick(() => {
              this.openUserProfilePage();
            })
          Column() {
            // 昵称行:名字 + 帖子头小金标(summary 顶层 badges 的 show_in_post_header),
            // 与他人主页(UserProfilePage)昵称行对称。
            Row() {
              Text(this.getDisplayName())
                .fontSize(19)
                .fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.text_primary'))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1)
                .onClick(() => {
                  this.openUserProfilePage();
                })
              ForEach(this.getPostHeaderBadgeDefs(), (def: FaIconDefinition) => {
                FaIconView({ icon: def, color: POST_HEADER_BADGE_GOLD, iconSize: 15 })
                  .margin({ left: 5 })
              }, (def: FaIconDefinition) => def.id)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
            Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
              Text(this.getUsernameLabel())
                .fontSize(13)
                .fontColor($r('app.color.text_secondary'))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '100%' })
                .margin({ right: 6 })
              if (trustLabelWithTitleOf(this.profileDetail).length > 0) {
                // 信任等级标做成可点药丸:tap 进等级进度页。
                // 信任等级本身是 Discourse 标准信息,恒显;但「点进去看升级进度」的数据取自
                // connect.linux.do,是专属能力 —— 非该站时去掉箭头与点击,退化为纯展示标签,
                // 免得点了没反应。
                Row() {
                  Text(trustLabelWithTitleOf(this.profileDetail))
                    .fontSize(13)
                    .flexShrink(1)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.accent.color)
                  if (SiteCapabilities.levelProgress) {
                    SymbolGlyph($r('sys.symbol.chevron_right'))
                      .fontSize(11)
                      .fontColor([this.accent.color])
                      .margin({ left: 1 })
                  }
                }
                .constraintSize({ maxWidth: '100%', minHeight: 28 })
                .padding({ left: 8, right: SiteCapabilities.levelProgress ? 6 : 8, top: 3, bottom: 3 })
                .accessibilityGroup(true)
                .accessibilityText(trustLabelWithTitleOf(this.profileDetail) + (SiteCapabilities.levelProgress ? '，查看等级进度' : ''))
                .backgroundColor($r('app.color.surface_muted'))
                .borderRadius(10)
                .onClick(() => {
                  if (SiteCapabilities.levelProgress) {
                    this.onOpenLevelProgress();
                  }
                })
              }
            }
            .width('100%')
            .margin({ top: 3 })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .margin({ left: 14 })
          // 箭头也可点:扩展为 36×36 触控热区,与头像/昵称同跳原生个人主页。
          // 仍逐个子元素挂 onClick 而非外层 Row——外层无 onClick 才不与信任等级药丸的点击冒泡冲突。
          Row() {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([$r('app.color.text_faint')])
          }
          .width(36)
          .height(36)
          .justifyContent(FlexAlign.End)
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true)
          .accessibilityText('查看个人主页')
          .onClick(() => {
            this.openUserProfilePage();
          })
        }
        .width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: CARD_PADDING, bottom: 6 })

        // 资料未返回时保留单行高度，长内容按需增高。
        Text(this.getUserMetaLine())
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .constraintSize({ minHeight: USER_META_HEIGHT })
          .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 6 })

        this.HairlineInset()

        // 编辑资料行:登录本人专属(未登录没有可编辑的账号)。与「设置/等级进度」同款列表行观感。
        if (this.detailFailed) {
          this.RetryHint('资料加载失败，点此重试', () => this.loadProfileData(this.getUsername()))
        }
        if (this.isLoggedIn && this.getUsername().length > 0) {
          Row() {
            SymbolGlyph($r('sys.symbol.square_and_pencil'))
              .fontSize(16)
              .fontColor([$r('app.color.text_secondary')])
              .renderingStrategy(SymbolRenderingStrategy.SINGLE)
            Text('编辑资料')
              .fontSize(14)
              .fontColor($r('app.color.text_primary'))
              .layoutWeight(1)
              .margin({ left: 10 })
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(13)
              .fontColor([$r('app.color.text_faint')])
              .renderingStrategy(SymbolRenderingStrategy.SINGLE)
          }
          .width('100%')
          .height(44)
          .padding({ left: CARD_PADDING, right: CARD_PADDING })
          .onClick(() => {
            if (this.isLoggedIn && this.getUsername().length > 0) {
              this.onOpenProfileEdit();
            }
          })

          this.HairlineInset()
        }

        // 统计区固定高度:加载占位与数据网格同高。
        if (this.summaryFailed) {
          this.RetryHint('论坛数据加载失败，点此重试', () => this.loadProfileData(this.getUsername()))
        }
        if (this.summaryStats) {
          this.StatsGrid(this.summaryStats)
        } else if (!this.summaryFailed) {
          Row() {
            LoadingProgress()
              .width(16)
              .height(16)
              .color(this.accent.color)
            Text('正在加载论坛数据')
              .fontSize(13)
              .fontColor($r('app.color.text_secondary'))
              .margin({ left: 8 })
          }
          .width('100%')
          .height(STATS_AREA_HEIGHT)
          .justifyContent(FlexAlign.Center)
        }
      }
      .cardStyle()

      // 卡片 2:快捷入口
      Row() {
        this.QuickEntryNative($r('sys.symbol.arrow_counterclockwise_clock'), '浏览历史', false, () => {
          this.onOpenReadTopics();
        })
        this.QuickEntryNative($r('sys.symbol.bookmark'), '我的书签', false, () => {
          if (this.getUsername().length > 0) {
            this.onOpenBookmarks(this.getUsername());
          }
        })
        this.QuickEntryNative($r('sys.symbol.heart'), '我的点赞', true, () => {
          if (this.getUsername().length > 0) {
            this.onOpenActivity(this.getUsername(), '1', '我的点赞');
          }
        })
        this.DraftQuickEntry()
      }
      .padding({ top: CARD_PADDING, bottom: 14 })
      .cardStyle()

      // 卡片 2.5:LINUX DO Credit(credit.linux.do)
      // LDC Credit 是 credit.linux.do 的独立站点与独立会话,别的论坛没有对应物。
      if (SiteCapabilities.ldcCredit) {
        this.LdcEntryCard()
      }

      // 卡片 3:徽章
      Column() {
        this.SectionHead(badgeHeadLabel(this.profileDetail?.badgeCount), '全部 ›', () => {
          if (this.getUsername().length > 0) {
            this.onOpenBadges(this.getUsername(), this.profileDetail?.badgeCount ?? 0);
          }
        })
        if (this.topBadges.length > 0) {
          // 摘要接口最多返回 6 枚,固定 3 列网格等分展示,不做横滑。
          Column() {
            ForEach(badgeRowsOf(this.topBadges), (row: UserBadgeItem[], rowIndex: number) => {
              Row({ space: 8 }) {
                ForEach(row, (badge: UserBadgeItem) => {
                  BadgeTile(badge, (tapped: UserBadgeItem) => {
                    this.selectedBadge = tapped;
                    this.showBadgeDetail = true;
                  })
                }, (badge: UserBadgeItem) => badge.id.toString())
                // 不满 3 枚的行用透明占位补齐,保持等分列宽。
                ForEach(badgeRowFillers(row), (filler: number) => {
                  Column()
                    .layoutWeight(1)
                }, (filler: number) => `filler_${filler}`)
              }
              .width('100%')
              .margin({ top: rowIndex > 0 ? 8 : 0 })
            }, (row: UserBadgeItem[], rowIndex: number) => `row_${rowIndex}_${row.length}`)
          }
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: CARD_PADDING })
        } else if (this.summaryFailed) {
          this.RetryHint('徽章加载失败，点此重试', () => this.loadProfileData(this.getUsername()))
        } else {
          Text(this.summaryStats !== undefined ? '暂无徽章' : '正在加载')
            .fontSize(13)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .padding({ left: CARD_PADDING, top: 10, bottom: CARD_PADDING })
        }
      }
      .cardStyle()

      // 卡片 4:最近活动
      Column() {
        this.SectionHead('最近活动', '全部 ›', () => {
          if (this.getUsername().length > 0) {
            this.onOpenActivity(this.getUsername(), '4,5', '最近活动');
          }
        })
        if (this.activityFailed) {
          this.RetryHint('最近活动加载失败，点此重试', () => this.loadProfileData(this.getUsername()))
        }
        if (this.recentActivity.length > 0) {
          ForEach(this.recentActivity, (item: UserActivityItem, index: number) => {
            Column() {
              if (index > 0) {
                this.HairlineInset()
              }
              this.ActivityRow(item)
            }
            .width('100%')
          }, (item: UserActivityItem, index: number) => `${item.topicId}_${item.postNumber ?? 0}_${index}`)
          this.ActivityFooterLinks()
        } else if (!this.activityFailed) {
          Text(this.activityLoaded ? '最近没有发帖' : '正在加载')
            .fontSize(13)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .padding({ left: CARD_PADDING, top: 10, bottom: CARD_PADDING })
        }
      }
      .cardStyle()

      // 卡片 5:退出登录
      Row() {
        if (this.isLoggingOut) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color($r('app.color.ld_danger'))
            .margin({ right: 8 })
        }
        Text('退出登录')
          .fontSize(15)
          .fontColor($r('app.color.ld_danger'))
      }
      .justifyContent(FlexAlign.Center)
      .padding({ top: 14, bottom: 14 })
      .cardStyle()
      .onClick(() => {
        this.confirmLogout();
      })

      Row()
        .width('100%')
        .height(40)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private StatsGrid(stats: UserSummaryStats) {
    Column() {
      Row() {
        this.StatCell(formatCount(stats.daysVisited), '访问天数')
        this.StatCell(formatTimeRead(stats.timeReadSeconds), '阅读时长')
        this.StatCell(formatCount(stats.likesReceived), '收到的赞')
        this.StatCell(formatCount(stats.likesGiven), '送出的赞')
      }
      .width('100%')
      .padding({ left: 8, right: 8, top: 14 })

      Row() {
        this.StatCell(formatCount(stats.topicCount), '创建话题')
        this.StatCell(formatCount(stats.postCount), '回复')
        this.StatCell(formatCount(stats.topicsEntered), '浏览话题')
        this.StatCell(stats.solvedCount !== undefined ? formatCount(stats.solvedCount) : '—', '解决方案')
      }
      .width('100%')
      .padding({ left: 8, right: 8, top: 16, bottom: CARD_PADDING })
    }
    .width('100%')
    .height(STATS_AREA_HEIGHT)
    .justifyContent(FlexAlign.Start)
  }

  @Builder
  private StatCell(value: string, label: string) {
    Column() {
      Text(value)
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Text(label)
        .fontSize(11)
        .fontColor($r('app.color.text_faint'))
        .margin({ top: 2 })
    }
    .layoutWeight(1)
  }

  // LINUX DO Credit 入口:左侧图标 + 标题,右侧按状态给出余额 / 「去登录」/ 转圈 / 「重试」。
  // 整行可点:已登录 credit 进详情页看最近记录,未登录则进详情页并直接拉起 credit 登录。
  @Builder
  private LdcEntryCard() {
    Row() {
      // 与设置页的列表行同款:20 号系统符号 + 14 间距,不另造药丸/色块。
      // 金币符号本身已表达「余额」,配色沿用徽章金,和右侧的数字各司其职。
      SymbolGlyph($r('sys.symbol.coins'))
        .fontSize(20)
        .fontColor([$r('app.color.ld_gold')])
        .renderingStrategy(SymbolRenderingStrategy.SINGLE)

      Column() {
        Text('LINUX DO Credit')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
        Text(this.getLdcSubtitle())
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .margin({ top: 2 })
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .margin({ left: 14 })

      if (this.ldcPhase === LdcEntryPhase.LOADING && !this.ldcInfo) {
        LoadingProgress()
          .width(16)
          .height(16)
          .color(this.accent.color)
      } else if (this.ldcInfo) {
        Text(formatLdcAmount(this.ldcInfo.availableBalance))
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
      } else {
        Text(this.ldcPhase === LdcEntryPhase.ANON ? '去登录' : '重试')
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.accent.color)
      }

      SymbolGlyph($r('sys.symbol.chevron_right'))
        .fontSize(14)
        .fontColor([$r('app.color.text_faint')])
        .margin({ left: 6 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
    .alignItems(VerticalAlign.Center)
    .cardStyle()
    .onClick(() => {
      this.openLdcPage();
    })
  }

  // 无角标、走自定义点击的快捷入口(书签/点赞等已原生化的入口)。love=true 时图标用点赞粉。
  @Builder
  private QuickEntryNative(symbol: Resource, label: string, love: boolean, onEntryClick: () => void) {
    Column() {
      SymbolGlyph(symbol)
        .fontSize(24)
        .fontColor([love ? $r('app.color.ld_love') : $r('app.color.text_primary')])
      Text(label)
        .fontSize(12)
        .fontColor($r('app.color.text_primary'))
        .margin({ top: 7 })
    }
    .layoutWeight(1)
    .padding({ top: 4, bottom: 4 })
    .borderRadius(10)
    .opacity(this.pressedQuickKey === label ? 0.65 : 1)
    .onTouch((event: TouchEvent) => {
      if (event.type === TouchType.Down) {
        this.pressedQuickKey = label;
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel || event.type === TouchType.Move) {
        if (this.pressedQuickKey === label) {
          this.pressedQuickKey = '';
        }
      }
    })
    .onClick(() => {
      this.pressedQuickKey = '';
      onEntryClick();
    })
  }

  // 草稿角标直接读取组件 @StorageProp。不要把 count 作为 @Builder 普通参数传入：Navigation 复用页面
  // 实例时该参数会保留旧快照，只有销毁页面再进入才更新。
  @Builder
  private DraftQuickEntry() {
    Column() {
      Badge({
        count: this.draftCount,
        maxCount: 99,
        position: BadgePosition.RightTop,
        style: {
          badgeSize: 16,
          fontSize: 10,
          badgeColor: this.accent.fill,
          borderColor: this.accent.fill,
          borderWidth: 0
        }
      }) {
        SymbolGlyph($r('sys.symbol.square_and_pencil'))
          .fontSize(24)
          .fontColor([$r('app.color.text_primary')])
      }
      Text('我的草稿')
        .fontSize(12)
        .fontColor($r('app.color.text_primary'))
        .margin({ top: 7 })
    }
    .layoutWeight(1)
    .padding({ top: 4, bottom: 4 })
    .borderRadius(10)
    .opacity(this.pressedQuickKey === '我的草稿' ? 0.65 : 1)
    .onTouch((event: TouchEvent) => {
      if (event.type === TouchType.Down) {
        this.pressedQuickKey = '我的草稿';
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel || event.type === TouchType.Move) {
        if (this.pressedQuickKey === '我的草稿') {
          this.pressedQuickKey = '';
        }
      }
    })
    .onClick(() => {
      this.pressedQuickKey = '';
      if (this.getUsername().length > 0) {
        this.onOpenDrafts(this.getUsername());
      }
    })
  }

  @Builder
  private BadgeDetailSheet() {
    Column() {
      if (this.selectedBadge) {
        Column() {
          if (this.selectedBadge.imageUrl) {
            Image(this.selectedBadge.imageUrl)
              .width(48)
              .height(48)
              .objectFit(ImageFit.Contain)
              .draggable(false)
          } else {
            FaIconView({
              icon: this.faIcon(this.selectedBadge.icon && this.selectedBadge.icon.length > 0
                ? this.selectedBadge.icon : 'certificate'),
              iconSize: 40,
              color: badgeTypeColor(this.selectedBadge.badgeTypeId)
            })
          }
        }
        .height(48)
        .justifyContent(FlexAlign.Center)

        Text(this.selectedBadge.name)
          .fontSize(18)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
          .textAlign(TextAlign.Center)
          .margin({ top: 14 })

        if (this.selectedBadge.grantedAt && this.selectedBadge.grantedAt.length > 0) {
          Text(`获得于 ${RelativeTime.fromNow(this.selectedBadge.grantedAt)}`)
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .margin({ top: 6 })
        }

        if (this.selectedBadge.description && this.selectedBadge.description.length > 0) {
          Text(this.selectedBadge.description)
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
            .lineHeight(21)
            .textAlign(TextAlign.Center)
            .margin({ top: 14 })
        }

        Button('查看全部徽章')
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.accent.color)
          .backgroundColor(this.accent.surface)
          .height(40)
          .padding({ left: 24, right: 24 })
          .borderRadius(20)
          .margin({ top: 20 })
          .onClick(() => {
            this.showBadgeDetail = false;
            if (this.getUsername().length > 0) {
              this.onOpenBadges(this.getUsername(), this.profileDetail?.badgeCount ?? 0);
            }
          })
      }
    }
    .width('100%')
    .padding({ left: 24, right: 24, top: 20, bottom: 32 })
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  private ActivityRow(item: UserActivityItem) {
    Column() {
      Row() {
        if (item.actionType === UserActionType.REPLY) {
          FaIconView({
            icon: this.faIcon('reply'),
            iconSize: 13,
            color: $r('app.color.text_faint')
          })
            .margin({ top: 3 })
        }
        Text(item.title)
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .margin({ left: item.actionType === UserActionType.REPLY ? 6 : 0 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      // 分类 + 标签与首页帖子列表同款组件;时间固定在最右侧。
      Row() {
        if (this.hasActivityBadges(item)) {
          TopicMetadataBadges({
            category: this.getCategoryFor(item.categoryId),
            parentCategory: this.getParentCategoryFor(item.categoryId),
            tags: item.tags
          })
            .layoutWeight(1)
        } else {
          Blank()
        }
        Text(RelativeTime.fromNow(item.createdAt))
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .margin({ left: 8 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .margin({ top: 5 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 11 })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.onOpenTopic(item.topicId, item.title, item.postNumber);
    })
  }

  @Builder
  private ActivityFooterLinks() {
    Row() {
      Text(this.getTopicsLinkLabel())
        .fontSize(13)
        .fontColor(this.accent.color)
        .onClick(() => {
          if (this.getUsername().length > 0) {
            this.onOpenActivity(this.getUsername(), '4', '我的话题');
          }
        })
      Text('·')
        .fontSize(13)
        .fontColor($r('app.color.text_faint'))
        .margin({ left: 10, right: 10 })
      Text(this.getRepliesLinkLabel())
        .fontSize(13)
        .fontColor(this.accent.color)
        .onClick(() => {
          if (this.getUsername().length > 0) {
            this.onOpenActivity(this.getUsername(), '5', '我的回复');
          }
        })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8, bottom: 14 })
  }

  // ==================== 未登录态 ====================

  @Builder
  private AnonymousContent() {
    GuestLoginCard({
      title: this.getAnonymousTitle(),
      subtitle: this.getAnonymousSubtitle(),
      checking: this.isCheckingSession && !this.hasCheckedSession,
      showBenefits: true,
      onLogin: () => { this.onLoginClick(); }
    })
    Row().width('100%').height(40)
  }

  // ==================== 通用 Builder ====================

  @Builder
  private HairlineInset() {
    Divider()
      .strokeWidth(0.5)
      .color($r('app.color.border'))
      .margin({ left: CARD_PADDING, right: CARD_PADDING })
  }

  @Builder
  private SectionHead(title: string, more: string, onMore: () => void) {
    Row() {
      Text(title)
        .fontSize(15)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Blank()
      Text(more)
        .fontSize(12)
        .fontColor(this.accent.color)
        .onClick(() => {
          onMore();
        })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 4 })
  }

  // ==================== 数据加载 ====================

  @Builder
  private RetryHint(message: string, onRetry: () => void) {
    Text(message)
      .fontSize(13)
      .fontColor(this.accent.color)
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: 10 })
      .onClick(onRetry)
  }

  // 资料/摘要/活动/分类并行加载,各自落地各自的 @State;
  // 完成时校验用户名和代次，避免登出/换号/卸载后旧响应污染界面。
  // stale-while-revalidate:先用内存缓存秒出上次数据(无转圈),后台请求回来再原地更新。
  private loadProfileData(username: string): void {
    if (username.length === 0) return;
    if (this.loadedProfileUsername === username) {
      const service: UserProfileService = new UserProfileService(this.bridge);
      if (this.detailFailed) this.loadDetail(service, username);
      if (this.summaryFailed) this.loadSummary(service, username);
      if (this.activityFailed) this.loadActivity(service, username);
      return;
    }
    this.profileEpoch++;
    this.loadedProfileUsername = username;
    this.detailLoading = false;
    this.detailFailed = false;
    this.summaryLoading = false;
    this.summaryFailed = false;
    this.activityLoading = false;
    this.activityFailed = false;

    const cachedDetail: UserProfileDetail | undefined = UserProfileCache.getDetail(username);
    const cachedSummary: UserSummary | undefined = UserProfileCache.getSummary(username);
    const cachedActivity: UserActivityItem[] | undefined = UserProfileCache.getActivity(username);
    this.profileDetail = cachedDetail;
    this.summaryStats = cachedSummary ? cachedSummary.stats : undefined;
    this.topBadges = cachedSummary ? cachedSummary.topBadges : [];
    this.recentActivity = cachedActivity ? cachedActivity : [];
    this.activityLoaded = cachedActivity !== undefined;

    const service: UserProfileService = new UserProfileService(this.bridge);
    this.loadDetail(service, username);
    this.loadSummary(service, username);
    this.loadActivity(service, username);
    this.loadCategories();
  }

  private resetProfileData(): void {
    this.profileEpoch++;
    this.loadedProfileUsername = '';
    this.profileDetail = undefined;
    this.summaryStats = undefined;
    this.topBadges = [];
    this.recentActivity = [];
    this.detailLoading = false;
    this.detailFailed = false;
    this.summaryLoading = false;
    this.summaryFailed = false;
    this.activityLoading = false;
    this.activityFailed = false;
    this.activityLoaded = false;
  }

  private async loadDetail(service: UserProfileService, username: string): Promise<void> {
    if (this.detailLoading) return;
    const epoch: number = this.profileEpoch;
    this.detailLoading = true;
    this.detailFailed = false;
    try {
      const result: NetworkResult<UserProfileDetail> = await service.getProfileDetail(username);
      if (this.loadedProfileUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.profileDetail = result.data;
        UserProfileCache.setDetail(username, result.data);
        Log.i(`${LOG_TAG} profile detail loaded trustLevel=${result.data.trustLevel ?? -1}`);
      } else {
        this.detailFailed = true;
        Log.i(`${LOG_TAG} profile detail load failed status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.detailFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.detailLoading = false;
    }
  }

  private async loadSummary(service: UserProfileService, username: string): Promise<void> {
    if (this.summaryLoading) return;
    const epoch: number = this.profileEpoch;
    this.summaryLoading = true;
    this.summaryFailed = false;
    try {
      const result: NetworkResult<UserSummary> = await service.getSummary(username);
      if (this.loadedProfileUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.summaryStats = result.data.stats;
        this.topBadges = result.data.topBadges;
        UserProfileCache.setSummary(username, result.data);
        Log.i(`${LOG_TAG} summary loaded badges=${result.data.topBadges.length}`);
      } else {
        this.summaryFailed = true;
        Log.i(`${LOG_TAG} summary load failed status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.summaryFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.summaryLoading = false;
    }
  }

  private async loadActivity(service: UserProfileService, username: string): Promise<void> {
    if (this.activityLoading) return;
    const epoch: number = this.profileEpoch;
    this.activityLoading = true;
    this.activityFailed = false;
    try {
      const result: NetworkResult<UserActivityItem[]> = await service.getRecentActivity(username);
      if (this.loadedProfileUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.recentActivity = result.data;
        this.activityLoaded = true;
        UserProfileCache.setActivity(username, result.data);
        Log.i(`${LOG_TAG} recent activity loaded count=${result.data.length}`);
      } else {
        this.activityFailed = true;
        Log.i(`${LOG_TAG} recent activity load failed status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.activityFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.activityLoading = false;
    }
  }

  private async loadCategories(): Promise<void> {
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge, this.isArkWebReady, this.categories.length > 0, LOG_TAG);
    if (loaded) {
      this.categories = loaded;
    }
  }

  // ==================== LINUX DO Credit ====================

  // 缓存只用于展示；只有实际可见、前台且持有原生论坛身份时才恢复 Credit。
  private refreshLdcEntry(): void {
    if (!this.ldcActive || !this.ldcLifecycle.canRead() || this.ldcLoading || !SiteCapabilities.ldcCredit) { return; }
    if (!this.ldcAccess?.hasAccount()) {
      this.ldcInfo = undefined;
      this.ldcStale = false;
      this.ldcPhase = LdcEntryPhase.ANON;
      this.ldcMessage = '请先登录并验证论坛账号';
      return;
    }
    this.applyLdcCache();
    if (this.ldcAccess.isReady() && LdcCreditSession.isCacheFresh() && this.ldcInfo) { return; }
    this.ldcPhase = this.ldcInfo ? LdcEntryPhase.READY : LdcEntryPhase.LOADING;
    this.loadLdcBalance();
  }

  private resetLdcEntry(): void {
    this.pauseLdcEntry();
    this.ldcStale = false;
    this.ldcMessage = '';
    this.ldcPhase = LdcEntryPhase.LOADING;
    this.ldcInfo = undefined;
  }

  // 详情页刷新过余额后经事件总线叫醒本页,直接读缓存对齐,不再自己发请求。
  private applyLdcCache(): void {
    if (!this.ldcActive) { return; }
    const cached: LdcUserInfo | undefined = this.ldcAccess?.hasAccount() ? LdcCreditSession.getCachedInfo() : undefined;
    this.ldcInfo = cached;
    this.ldcPhase = cached ? LdcEntryPhase.READY : LdcEntryPhase.ANON;
    this.ldcStale = cached !== undefined && !LdcCreditSession.isCacheFresh();
  }

  private async loadLdcBalance(): Promise<void> {
    if (!this.ldcActive || !this.ldcLifecycle.canRead() || !this.ldcAccess || this.ldcLoading) { return; }
    this.ldcLoading = true;
    this.ldcMessage = '';
    const generation: number = this.ldcGeneration;
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    const result: NativeCreditSessionResult = await this.ldcAccess.restore();
    if (!this.ldcActive || !this.ldcLifecycle.canRead() || generation !== this.ldcGeneration) { return; }
    this.ldcLoading = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.ldcAccess.pause();
      this.applyLdcCache();
      return;
    }
    if (result.state === 'ready' && result.info && LdcCreditSession.setCachedInfo(result.info, version, revision)) {
      this.ldcInfo = result.info;
      this.ldcPhase = LdcEntryPhase.READY;
      this.ldcStale = false;
      LdcCreditEventBus.notifyCreditChanged();
      Log.i(`${LOG_TAG} ldc balance loaded`);
      return;
    }

    if (result.state === 'expired' || result.state === 'identity-mismatch') {
      LdcCreditSession.clearCache();
      this.ldcInfo = undefined;
      this.ldcPhase = LdcEntryPhase.ANON;
      this.ldcStale = false;
      this.ldcMessage = result.state === 'identity-mismatch' ? 'Credit 账号不一致，请重新验证' : '';
      LdcCreditEventBus.notifyCreditChanged();
      return;
    }

    this.ldcMessage = result.state === 'challenge' ? '需要访问验证，点此打开 Credit 详情' : '暂时无法获取余额，点此查看或登录';
    this.settleLdcFailure();
  }

  private settleLdcFailure(): void {
    if (!this.ldcActive) { return; }
    this.ldcLoading = false;
    // 有缓存就继续显示旧余额(标注不上新总比整行变成「重试」好);没有才让整行退化成可重试态。
    this.ldcPhase = this.ldcInfo ? LdcEntryPhase.READY : LdcEntryPhase.ERROR;
    this.ldcStale = this.ldcInfo !== undefined;
  }

  private getLdcSubtitle(): string {
    if (this.ldcInfo && this.ldcStale) { return '余额待刷新 · 查看 Credit 详情'; }
    if (this.ldcPhase === LdcEntryPhase.ANON) {
      return this.ldcMessage || '使用 LINUX DO 账号登录后查看';
    }
    if (this.ldcPhase === LdcEntryPhase.ERROR) {
      return this.ldcMessage || '暂时无法获取余额';
    }
    return '查看最近 7 天获取记录';
  }

  // 进 LDC 详情页。未登录 credit 时带上 startLogin,让详情页落地即拉起登录,省一次点击。
  // 这里自取 NavPathStack 而不是让 RootTabPage 注入回调:本页的 NavDestination 分支正被别的改动
  // 占用,少动一处少一次冲突。
  private openLdcPage(): void {
    const info: NavigationInfo | undefined = this.queryNavigationInfo();
    if (!info) {
      Log.i(`${LOG_TAG} ldc navigation unavailable`);
      return;
    }
    const startLogin: boolean = this.ldcPhase === LdcEntryPhase.ANON;
    info.pathStack.pushPath(new NavPathInfo(AppRouteName.LDC_CREDIT, buildLdcCreditRouteParam(startLogin)));
  }

  // ==================== 退出登录 ====================

  private confirmLogout(): void {
    if (this.isLoggingOut) {
      return;
    }
    this.getUIContext().showAlertDialog({
      title: '退出登录',
      message: '确定要退出当前账号吗？',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: '取消',
        action: () => {
        }
      },
      secondaryButton: {
        value: '退出',
        fontColor: $r('app.color.ld_danger'),
        action: () => {
          this.performLogout();
        }
      }
    });
  }

  private async performLogout(): Promise<void> {
    const username: string = this.getUsername();
    if (username.length === 0 || this.isLoggingOut) {
      return;
    }
    this.isLoggingOut = true;
    // 先退推送订阅再登出:顺序不能颠倒——linux.do 退订要带登录 cookie。清理内部已吞掉
    // 所有异常,失败也不该拦住用户登出。
    try {
      await this.onLogoutCleanup();
    } catch (err) {
      Log.i(`${LOG_TAG} logout push cleanup failed error=${JSON.stringify(err)}`);
    }
    const result: NetworkResult<boolean> = await new AuthService(this.bridge).logout(username);
    this.isLoggingOut = false;
    if (!result.success) {
      this.showToast(friendlyFailure(result, { subject: '登录', action: '退出' }));
      Log.i(`${LOG_TAG} logout failed ${rawFailure(result)}`);
      return;
    }
    Log.i(`${LOG_TAG} logout success`);
    this.showToast('已退出登录');
    // 先本地落地未登录,再广播:顺序不能反。先广播的话,复查结果回来时可能把刚清掉的登录态又写回去。
    this.onLoggedOut();
    SessionEventBus.notifySessionChanged();
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  // ==================== 事件 ====================

  // 登录态/账号变化(含登录、登出、切号):按当前 props 重新对齐本页数据。
  private handleAccountChanged(): void {
    if (this.isLoggedIn && this.accountUser.username.length > 0) {
      this.loadProfileData(this.accountUser.username);
      this.refreshLdcEntry();
      return;
    }
    this.resetProfileData();
    this.resetLdcEntry();
  }

  private handleArkWebReadyChanged(): void {
    if (this.isArkWebReady) {
      this.handleAccountChanged();
    }
  }

  // ==================== 展示辅助 ====================

  private faIcon(name: string): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon(name);
    return def ? def : { id: name, rawfilePath: '' };
  }

  private getDisplayName(): string {
    if (!this.isLoggedIn) {
      return '';
    }
    return this.accountUser.displayName && this.accountUser.displayName.length > 0
      ? this.accountUser.displayName
      : this.accountUser.username;
  }

  private getUsername(): string {
    return this.isLoggedIn ? this.accountUser.username : '';
  }

  // 昵称后小金标:精选徽章里 show_in_post_header=true 的,滤掉字库没有的 FA 图标。
  // 与他人主页(UserProfilePage)同源同法,缺失项不再显示。
  private getPostHeaderBadgeDefs(): FaIconDefinition[] {
    const defs: FaIconDefinition[] = [];
    const badges: UserBadgeItem[] = this.topBadges;
    for (let index: number = 0; index < badges.length; index++) {
      const badge: UserBadgeItem = badges[index];
      if (badge.showInPostHeader !== true) {
        continue;
      }
      const iconName: string | undefined = badge.icon;
      if (!iconName || iconName.length === 0) {
        continue;
      }
      const def: FaIconDefinition | undefined = getFaIcon(iconName);
      if (def) {
        defs.push(def);
      }
    }
    return defs;
  }

  private getUsernameLabel(): string {
    const username: string = this.getUsername();
    return username.length > 0 ? `@${username}` : '';
  }

  // 信任等级标签:优先站点头衔(user.title),否则用 TL 默认名;资料未加载完为空。

  private getUserMetaLine(): string {
    const detail: UserProfileDetail | undefined = this.profileDetail;
    if (!detail) {
      return '';
    }
    const parts: string[] = [];
    const joinedDays: number = daysSince(detail.createdAt);
    if (joinedDays > 0) {
      parts.push(`加入 ${joinedDays} 天`);
    }
    const lastPosted: string = RelativeTime.fromNow(detail.lastPostedAt);
    if (lastPosted.length > 0) {
      parts.push(`最近发帖 ${lastPosted}`);
    }
    if (detail.profileViewCount !== undefined && detail.profileViewCount > 0) {
      parts.push(`浏览量 ${formatCount(detail.profileViewCount)}`);
    }
    return parts.join(' · ');
  }

  // 徽章按 3 枚一行分组。

  // 末行不足 3 枚时需要的占位数量([1]、[1,2] 之类,仅用于 ForEach 生成透明格)。


  private getTopicsLinkLabel(): string {
    const count: number | undefined = this.summaryStats?.topicCount;
    return count !== undefined ? `我的话题 ${formatCount(count)} ›` : '我的话题 ›';
  }

  private getRepliesLinkLabel(): string {
    const count: number | undefined = this.summaryStats?.postCount;
    return count !== undefined ? `我的回复 ${formatCount(count)} ›` : '我的回复 ›';
  }

  private getAnonymousTitle(): string {
    if (!this.hasCheckedSession) {
      return '检查登录状态';
    }
    return this.activeForumName.length > 0 ? `登录 ${this.activeForumName}` : '登录论坛';
  }

  // 原先这里放的是某个社区的口号原文 —— 既是他站内容,换站后也完全不成立。
  // 改成中性表述,顺便说清「账号是论坛的、不是本应用的」:登录走的是站点自己的网页
  // 登录页(LoginPage 里装的就是 AppConstants.LOGIN_URL),App 全程不经手密码。
  private getAnonymousSubtitle(): string {
    if (!this.hasCheckedSession) {
      return '正在检查登录状态';
    }
    return `在论坛页面完成登录，${AppConstants.APP_NAME}不经手你的密码。`;
  }

  private getCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.find(this.categories, categoryId);
  }

  private getParentCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.findParent(this.categories, categoryId);
  }

  private hasActivityBadges(item: UserActivityItem): boolean {
    return this.getCategoryFor(item.categoryId) !== undefined || item.tags.length > 0;
  }

  // 千位缩写:与 Discourse 列表一致(1.2k / 12k)。纯整数运算避免浮点尾差。



  private openUserProfilePage(): void {
    const username: string = this.getUsername();
    if (username.length === 0) {
      return;
    }
    // 个人信息中心自带头像 = 登录本人。跳原生他人主页(他人视角:统计/徽章/赞过/关注/解决方案),
    // 比网页兜底体验好。id 为 0 时 UserProfilePage 仍能正常出页(详情接口回来后补齐头像形状)。
    this.onOpenUserProfile(username, this.getDisplayName(), this.accountUser.avatarTemplate ?? '', this.accountUser.id);
  }
}
