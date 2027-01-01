import { APP_IS_DARK_STORAGE_KEY } from '../../common/theme/ThemeManager';
import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { LengthMetrics } from '@ohos.arkui.node';
import { Log } from '../../services/logging/Log';
import { common } from '@kit.AbilityKit';
import {
  HdsNavigation,
  HdsNavigationTitleMode
} from '@kit.UIDesignKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { SidebarTag, User } from '../../models/User';
import { Topic, TopicCategory, TopicTag } from '../../models/Topic';
import { TopicListItem } from '../components/TopicListItem';
import { ListFooter } from '../components/ListFooter';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { NetworkErrorCode, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { LoadStateView } from '../components/LoadStateView';
import { TopicReadState, TopicReadStateEventBus } from '../../services/session/TopicReadStateEventBus';
import { TopicMetadataChanged, TopicMetadataEventBus } from '../../services/session/TopicMetadataEventBus';
import {
  extractMessageBusCategoryId,
  extractMessageBusCreatedAt,
  extractMessageBusTopicId,
  LATEST_TOPICS_CHANNEL,
  MessageBusEvent,
  MessageBusEventBus,
  NEW_TOPICS_CHANNEL
} from '../../services/message/MessageBusEventBus';
import { TopicPage, TopicService } from '../../services/topic/TopicService';
import { TopicDataSource } from '../../services/topic/TopicDataSource';
import { TopicRowActions } from '../../services/topic/TopicRowActions';
import { partitionPinnedFirst } from '../../services/topic/TopicOrdering';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { FeedDef, FeedKey, FeedPrefs } from '../../services/site/FeedPrefs';
import {
  cloneTopicListQuery,
  createDefaultTopicListQuery,
  DEFAULT_TOP_PERIOD,
  describeTopicListQuery,
  emptyStateForFeed,
  filterRequiresLogin,
  isDefaultTopicListQuery,
  sameTopicListQuery,
  topicListPrimaryTitle,
  TOP_PERIOD_OPTIONS,
  TopPeriodOption,
  TopicListQuery
} from '../../services/topic/TopicListQuery';
import { CategoryDrawer } from '../components/CategoryDrawer';
import { HomeFab } from '../components/HomeFab';
import {
  HomeIncomingTopicsPrompt,
  shouldShowIncomingTopicsPrompt
} from '../components/HomeIncomingTopicsPrompt';
import {
  addIncomingTopicMessage,
  clearHomeIncomingTopics,
  createHomeIncomingTopicsState,
  HomeIncomingTopicsState,
  homeIncomingTopicsCount,
  incomingTopicMatchesCategory,
  removeIncomingTopicsSnapshot,
  snapshotHomeIncomingTopics
} from '../../services/home/HomeIncomingTopicsController';
import { ComposerPage } from './ComposerPage';
import { LoginGate } from '../../services/session/LoginGate';
import { REALTIME_TOPICS_ENABLED_STORAGE_KEY } from '../../services/realtime/RealtimeTopicsPrefs';
import { BADGE_FILTER_ENABLED_STORAGE_KEY } from '../../services/home/BadgeFilterPrefs';
import { FaIconDefinition, FaIconView, getFaIcon } from '../components/FaIcon';
import { ChoiceChip } from '../components/ChoiceChip';
import { getCategoryColor, getCategoryIcon, getCategoryLogo, resolveBadgeAssetUrl } from '../components/TopicBadgeUtils';
import { formatCount } from '../../common/utils/ProfileFormat';
import { SEARCH_ICON_GEOMETRY_ID } from '../components/SearchOverlay';
import {
  ACTIVE_FORUM_TICK,
  CATEGORY_SHEET_VISIBLE_KEY,
  HOME_COMPOSE_CATEGORY_ID_KEY,
  HOME_FILTER_ACTIVE_KEY,
  HOME_PENDING_SCOPE_TICK_KEY,
  HOME_PINS_COLLAPSED_KEY,
  SEARCH_OVERLAY_VISIBLE_KEY
} from '../../common/constants/StorageKeys';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { PostRichContent } from '../components/PostRichContent';
import {
  AnnouncementScanResult,
  VersionAnnouncement,
  VersionAnnouncementService
} from '../../services/announce/VersionAnnouncement';
import { bundleManager } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { FrameCallback } from '@kit.ArkUI';
import { showToast as promptToast } from '../../common/utils/Toast';
import { submitNewTopic } from '../../services/topic/CreateTopicFlow';
import { HOME_COMPOSER_BACK_TICK_KEY, HOME_COMPOSER_REQUEST_KEY, HOME_COMPOSER_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { SCRIM } from '../../common/theme/Palette';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  HDS_TITLE_BAR_MASK_EXTRA_HEIGHT,
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { BOTTOM_TAB_BAR_HEIGHT } from '../../common/theme/Metrics';
import { APP_IS_WIDE_STORAGE_KEY } from '../../common/utils/BreakpointManager';
import {
  SMART_REACH_ANIMATION_DURATION,
  SMART_REACH_LEFT_HAND_STORAGE_KEY,
  smartReachBottomAlignRules
} from '../../common/ui/SmartReachLayout';

const LOG_TAG: string = '[ArkDO][Home]';
const DIAG_TAG: string = '[ARKDO_CF_DIAG]';
// 版本公告弹窗:true=每次启动都弹(调试用);false=同一版本只弹一次(上线值)。
const ANNOUNCE_ALWAYS_SHOW: boolean = false;
// 调试用:把自身 versionCode 减去这个数,好让公告帖里最新那楼变成"更高版本",
// 用来在本地验证新版本提示(本机版本号通常就是帖子里最高的,不减看不到该分支)。上线值必须是 0。
const ANNOUNCE_DEBUG_VERSION_OFFSET: number = 0;
// 诊断关键字:hilog / DevEco Log 里搜 ANNOUNCE_DIAG 看公告全链路日志。
const ANNOUNCE_DIAG: string = '[ArkDO][ANNOUNCE_DIAG]';
// 记「已弹过的 versionCode」的偏好 key(全项目共用 'app_settings' 库)。
const ANNOUNCE_PREFS_NAME: string = 'app_settings';
const ANNOUNCE_SHOWN_CODE_KEY: string = 'announce_shown_version_code';
// 右下角悬浮按钮换成「回到顶部」的滚动阈值,单位=视口高的倍数。
// 浮现/收起取不同值形成滞回区:轻微滑动不该把发帖入口换掉(1.5 屏才浮现),
// 也不能让用户停在临界点时图标反复 morph(退回 1.2 屏才变回发帖)。
const FAB_TOP_SHOW_RATIO: number = 1.5;
const FAB_TOP_HIDE_RATIO: number = 1.2;
// 首页发帖浮层可见态镜像 + 返回键信号:浮层内联挂在首页根 Stack,不进 Navigation 栈。
// 首页坐在 navBar(非 NavDestination),系统返回键须由 @Entry(Index)的 onBackPress 拦截——
// 可见时 bump BACK_TICK,首页监听后关闭。与详情页回帖浮层各用一套 key,互不干扰。
// 回顶动画:只有最后一屏走动画,这是那一屏的时长。
const SCROLL_TOP_MS: number = 460;
// 瞬移落地的重试上限:惯性未停时 scrollTo 可能被"顶回去",逐帧再钉;超过则放弃动画直接到顶,
// 宁可生硬也不能卡在半路。
const SCROLL_TOP_MAX_RETRY: number = 3;
const INCOMING_HIGHLIGHT_MS: number = 1500;
const INCOMING_PROMPT_HEIGHT: number = 44;
const INCOMING_PROMPT_ENTER_MS: number = 240;
const INCOMING_PROMPT_EXIT_MS: number = 180;
const INCOMING_INSERT_MS: number = 360;
// 单条增量行的兜底高度(含分割线)。真机测到实际高度前先用它算揭示距离，避免第一帧跳变。
const INCOMING_INSERT_ROW_ESTIMATE: number = 96;
// 把比例夹到 0~1。跟手手势里到处要用:手指可以拖过头,进度不能。
function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

// 下一帧回调。setTimeout(0) 只是"下一个宏任务",跟"上一帧已渲染"没有任何保证关系,
// 用它串瞬移→动画会时灵时不灵;postFrameCallback 才是真正的帧边界。
class NextFrameTask extends FrameCallback {
  private readonly run: () => void;

  constructor(run: () => void) {
    super();
    this.run = run;
  }

  onFrame(_frameTimeInNano: number): void {
    this.run();
  }
}

@Component({ freezeWhenInactive: true })
export struct HomePage {
  @Prop @Watch('onHomeReselect') homeTopRequest: number = 0;
  @Prop capsuleLeftVp: number = 0;
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(APP_IS_DARK_STORAGE_KEY) private appIsDark: boolean = false;
  @State private topics: Topic[] = [];
  // 完整刷新会替换整批 Topic 实例。版本变化后重建 TopicListItem，避免 @ObjectLink 仍绑定旧实例。
  @State private topicListVersion: number = 0;
  private topicDataSource: TopicDataSource = new TopicDataSource();
  @State private pinnedCount: number = 0;
  @StorageLink(HOME_PINS_COLLAPSED_KEY) private pinnedCollapsed: boolean = false;
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private currentPage: number = 0;
  // 不带「ArkWeb」:那是内部实现词，不该出现在界面上。其余 10 个列表页早就是
  // 『正在准备请求环境』，这两处（known-issues「已修复」里透传问题的固定文案部分）本次一并对齐。
  @State private listMessage: string = '正在准备请求环境';
  @State private footerMessage: string = '上拉加载更多';
  @State private requiresChallenge: boolean = false;
  @State private loadFailed: boolean = false;
  @State private offerNetworkSettings: boolean = false;
  @State private offerLogin: boolean = false;
  @State private offerGuestWebPage: boolean = false;
  @State private categories: TopicCategory[] = [];
  @State private categoryState: string = 'waiting';
  private categoryEpoch: number = 0;
  // 底部筛选面板展开态(由 animateDrawer 翻转;也供主体手势闸判定「面板是否已展开」)。
  @State private showSideBar: boolean = false;
  // 面板内容是否挂载。与 showSideBar 分开:开面板时先于动画置真,关面板时等滑出动画播完才置假,
  // 保证内容的挂载/卸载都发生在面板完全滑出屏幕下沿、看不见的位置。见 build 里面板那段的注释。
  @State private drawerMounted: boolean = false;
  // 版块树的展开态。放在本页而非面板内部:面板内容会随开合挂载/卸载,状态留在里面会被一起丢掉。
  @State private drawerExpandedIds: number[] = [];
  // 面板展开进度 0~1(0=完全在屏下沿外,1=完全贴底展开)。同时驱动面板位移与遮罩浓度,
  // 开合动画期间由 animateTo 插值。位移 = (1 - progress) * 100%,百分比相对面板自身高度。
  @State private drawerProgress: number = 0;
  // 分类筛选底部面板可见态镜像:宿主(RootTabPage)在「分类」tab 被选中时写 true,本页 @Watch
  // 接住后拉面板;本页所有关面板路径统一写 false 回落。底部 tab 栏的让位由宿主读同一 key 决定。
  @StorageProp(CATEGORY_SHEET_VISIBLE_KEY) @Watch('onCategorySheetVisible')
  private categorySheetOpen: boolean = false;
  // 本轮左滑是否已被接管:onActionStart 里判定一次,后续 update/end 据此放行。
  private swipeTracking: boolean = false;
  // 最近一次按下的横坐标(vp,即距屏幕左边的距离)。-1 = 还没按下过。
  // 个人中心手势按位移与方向判定,不依赖按下点;保留这份记录供后续手势/调试读取。
  private touchDownX: number = -1;
  // 当前生效的列表条件:过滤器 × 版块 × 标签三个维度正交(不是互斥的单选),拼装规则见 TopicListQuery。
  @State @Watch('syncActiveFilterIndicator') private listQuery: TopicListQuery = createDefaultTopicListQuery();
  // 面板里正在编辑的那份草稿。放在本页而非面板内部:面板内容随开合挂载/卸载,状态留在里面会被一起丢掉
  // (与 drawerExpandedIds 同理)。开面板时从 listQuery 拷一份,点「查看结果」才提交回 listQuery。
  @State private draftQuery: TopicListQuery = createDefaultTopicListQuery();
  private unsubscribeMessageBus?: () => void = undefined;
  private categoryIndex: CategoryIndex = new CategoryIndex();
  // 帖子列表的 Scroller:回顶按钮要用它跳回顶部,滚动阈值判定也靠它读当前偏移。
  private listScroller: Scroller = new Scroller();
  // 右下角悬浮按钮当前身份:false=发帖,true=回到顶部。由滚动位置驱动。
  @State private showBackToTopFab: boolean = false;
  // MessageBus 接入后写入 topicId；当前长按 FAB 注入模拟 topicId 验证去重计数链路。
  @State private incomingTopicsState: HomeIncomingTopicsState = createHomeIncomingTopicsState();
  @State private isLoadingIncoming: boolean = false;
  @State private incomingHighlightedTopicIds: number[] = [];
  @State private incomingHighlightDeadline: number = 0;
  @State private incomingPromptHeight: number = 0;
  @State private incomingPromptOpacity: number = 0;
  @State private incomingInsertActive: boolean = false;
  @State private incomingInsertProgress: number = 1;
  @State private incomingInsertingTopicIds: number[] = [];
  // 揭示距离 = 本次插入块的总高度。所有非新增行统一按它上移再滑回，方向与幅度都对齐真实布局。
  @State private incomingInsertRevealDistance: number = 0;
  private incomingRequestEpoch: number = 0;
  private incomingHighlightEpoch: number = 0;
  private incomingInsertEpoch: number = 0;
  private incomingInsertTimerId: number = -1;
  // 起播前累计新增行实测高度；起播后冻结，避免中途改距离造成跳变。
  private incomingInsertMeasuredIds: number[] = [];
  private incomingInsertMeasuredHeight: number = 0;
  private incomingInsertPlayed: boolean = false;
  // 「首页新话题提醒」开关。关闭(默认)时忽略事件、隐藏提示；运行中翻转由 @Watch 中和残留态。
  @StorageProp(REALTIME_TOPICS_ENABLED_STORAGE_KEY) @Watch('onRealtimeTopicsEnabledChanged')
  private realtimeTopicsEnabled: boolean = false;
  // 「点分类/标签快速筛选」开关(设置 → 浏览与交互,默认关)。开着时帖子行上的徽章可点。
  // 切站信号。面板的版块树、筛选条件里的版块/标签都是站点级数据,必须整批复位重取。
  @StorageProp(ACTIVE_FORUM_TICK) @Watch('onActiveForumChanged') private activeForumTick: number = 0;
  @StorageProp(BADGE_FILTER_ENABLED_STORAGE_KEY) private badgeFilterEnabled: boolean = false;
  // 传感器只发布明确的左右手结果；本页把结果转成 RelativeContainer 约束，保证换边可平滑插值。
  @StorageProp(SMART_REACH_LEFT_HAND_STORAGE_KEY) @Watch('onSmartReachSideChanged')
  private smartReachLeftHanded: boolean = false;
  @State private fabAlignRules: AlignRuleOption = smartReachBottomAlignRules(false);
  // 列表视口实测高度(vp):把滚动偏移换算成"滑过几屏"的分母,onAreaChange 量得。
  @State private listViewportH: number = 0;
  // 发帖浮层开关与初始分类(从版块名片或当前版块进入时预填分类 id,-1=未指定)。
  @State private showComposer: boolean = false;
  @State private composerInitialCategoryId: number = -1;
  // 返回键信号镜像:Index.onBackPress 在浮层可见时 bump,本页 @Watch 接住关闭。
  @StorageProp(HOME_COMPOSER_BACK_TICK_KEY) @Watch('onComposerBackTick') private composerBackTick: number = 0;
  // 长按图标或「版块」页的「发帖」入口。
  @StorageProp(HOME_COMPOSER_REQUEST_KEY) @Watch('onComposerRequested') private composerRequested: boolean = false;
  // 独立「版块」一级页选定版块/标签后的同步触发信号。
  @StorageProp(HOME_PENDING_SCOPE_TICK_KEY) @Watch('onPendingScopeChanged') private pendingScopeTick: number = 0;
  readPendingScope?: () => TopicListQuery | undefined = undefined;
  onActiveScopeMirror?: (category?: TopicCategory, tag?: TopicTag) => void = undefined;
  onOpenCategories?: () => void = undefined;
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  @Prop @Watch('handleArkWebReadyChanged') isArkWebReady: boolean = false;
  // 宿主真就绪信号:宿主每次真正就绪(onPageEnd,executor 已挂)时宿主自增此计数。
  // 冷启动若越过看门狗才就绪,isArkWebReady 早被失败路径置真、@Watch 不再触发,列表会卡在失败态;
  // 接住此信号在真就绪时补拉一次,把「卡死+手点重试」变成自动自愈。
  @Prop @Watch('handleHostReadyEpoch') hostReadyEpoch: number = 0;
  @Prop hostLoadFailed: boolean = false;
  @Prop nativeGuest: boolean = false;
  @Prop isHostConnecting: boolean = false;
  onRetryConnection: () => void = () => {};
  onOpenLink: (url: string) => void = () => {};
  onOpenPublicReader: () => void = () => {};
  onOpenNetworkSettings: (preferForumDoh?: boolean) => void = () => {};
  @Prop accountUser: User = { id: 0, username: '' };
  @Prop isLoggedIn: boolean = false;
  // 侧栏自选的标签/版块,透传给筛选面板置顶。宿主(RootTabPage)持有:会话检查与通知轮询都会刷新它。
  @Prop sidebarTags: SidebarTag[] = [];
  @Prop sidebarCategoryIds: number[] = [];
  @Prop isCheckingSession: boolean = false;
  @Prop hasCheckedSession: boolean = false;
  onAccountClick: () => void = () => {};
  // 左滑拉出个人中心:手势在本页,导航栈在宿主(RootTabPage)手里,故三个阶段全部上抛。
  onProfileSwipeStart: () => void = () => {};
  onProfileSwipeUpdate: (progress: number) => void = () => {};
  onProfileSwipeEnd: (progress: number, velocity: number) => void = () => {};
  // 主体实测宽度(vp):把手指位移换算成 0~1 进度的分母。
  @State private swipeAreaWidth: number = 0;
  // 下拉刷新时通知宿主补查会话:上次会话检查被 CF 拦截时,右上角状态可能不真实。
  onSessionRecheck: () => void = () => {};
  onOpenNotifications: () => void = () => {};
  onOpenSearch: () => void = () => {};
  // 分类抽屉里的「关注动态」入口:楼层流是另一套数据,页面由宿主 push。
  onOpenFollowingFeed: () => void = () => {};
  // 搜索 Flow 可见态镜像:一镜到底期间隐藏顶栏源图标,把几何交给搜索页里的目标图标(geometryTransition)。
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) private searchOverlayVisible: boolean = false;
  // 窗口常驻全屏布局:主体内容自行避让状态栏(padding 加在带背景的主体列,背景填满状态栏条);
  // 遮罩与面板不加,天然盖满整屏。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  // 列表区 Stack 铺进了底部安全区(expandSafeArea BOTTOM),悬浮按钮得自己躲开手势条,
  // 否则 16vp 的底边距会把它压在导航指示条上。
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  // 宽屏(平板横屏 Split 双栏)下底部导航栏隐藏,列表尾部/FAB 不再让位(BOTTOM_TAB_BAR_HEIGHT)。
  @StorageProp(APP_IS_WIDE_STORAGE_KEY) private appIsWide: boolean = false;
  onTopicClick: (topic: Topic) => void = () => {};
  // 按帖子 ID 直接跳转详情(通用入口,不依赖完整 Topic 对象)。带楼号时落地即定位并高亮该楼。
  onOpenTopicById: (topicId: number, postNumber?: number) => void = () => {};
  // 点未读徽标:带目标楼号打开详情,直接定位到第一条未读楼。
  onOpenTopicAtPost: (topic: Topic, postNumber: number) => void = () => {};
  private handledSessionVersion: number = SessionEventBus.getCurrentVersion();
  // 列表行长按菜单的三个动作(复制链接 / 分享 / 标为已读)。动作本体是三个列表共用的一个类,
  // 这里只把本页的依赖接进去。全部走闭包惰性取:this.bridge 与 UIContext 在字段初始化时还不可用。
  private rowActions: TopicRowActions = new TopicRowActions(
    () => this.bridge,
    (message: string, duration: number) => promptToast(this.getUIContext(), message, duration),
    () => this.getUIContext());
  private unsubscribeSessionChanged?: () => void = undefined;
  private unsubscribeTopicReadState?: () => void = undefined;
  private unsubscribeTopicMetadata?: () => void = undefined;
  // 会话变化撞上在途列表请求时先记账，请求结束后再按最新 Cookie 补拉首页。
  private pendingSessionRefresh: boolean = false;
  // 条件变更立即使旧结果失效；忙时只保留最后一次刷新意图。
  private listQueryEpoch: number = 0;
  private listRequestEpoch: number = 0;
  private pendingListRefresh: boolean = false;
  private pageActive: boolean = false;
  // 用户点 incoming 提示时若列表请求在途，等当前请求结束再做增量加载；成功前不丢 topic ID。
  @State private pendingIncomingRefresh: boolean = false;
  // 版本公告弹层:命中当前 versionCode 的回复后展示其正文。
  @State private announceVisible: boolean = false;
  @State private announceCooked: string = '';
  // 弹层标题:本版更新 or 新版本提示。
  @State private announceTitle: string = '本次更新';
  // >0 表示这是「发现新版本」模式,底部长出跳转按钮,点了去公告帖对应楼层看完整更新内容。
  @State private announceJumpPost: number = 0;
  private announceJumpTopicId: number = 0;
  // 本次页面挂载是否已发起过公告检查(每次冷启动只查一次,不随下拉刷新/切源重复)。
  private announceChecked: boolean = false;

  private unsubscribeAudience?: () => void;
  private audienceRefreshQueued: boolean = false;

  private handleAudienceChanged(): void {
    // Invalidate synchronously. A setter may unbind and immediately install a guest or
    // account; read only after that turn, not on the intermediate empty bridge.
    if (!this.pageActive) return;
    this.listQueryEpoch++;
    this.listRequestEpoch++;
    this.isInitialLoading = false;
    this.isRefreshing = false;
    this.isLoadingMore = false;
    this.pendingListRefresh = false;
    this.pendingSessionRefresh = false;
    this.clearIncomingTopicsState();
    this.topics = [];
    this.topicDataSource.reset([]);
    this.topicListVersion++;
    this.pinnedCount = 0;
    this.currentPage = 0;
    this.hasMore = true;
    this.drawerMounted = false;
    this.categories = [];
    this.categoryEpoch++;
    this.categoryState = 'waiting';
    this.drawerExpandedIds = [];
    this.listQuery = createDefaultTopicListQuery();
    this.draftQuery = createDefaultTopicListQuery();
    this.syncActiveFilterIndicator();
    this.showComposer = false;
    AppStorage.setOrCreate(HOME_COMPOSER_VISIBLE_KEY, false);
    this.loadFailed = false;
    this.listMessage = '';
    if (this.audienceRefreshQueued) return;
    this.audienceRefreshQueued = true;
    Promise.resolve().then((): void => {
      this.audienceRefreshQueued = false;
      if (this.pageActive && this.bridge.canFetch()) this.refreshLatestTopics(true);
    });
  }

  aboutToAppear(): void {
    this.pageActive = true;
    this.unsubscribeAudience = this.bridge.watchAudience?.(() => this.handleAudienceChanged());
    this.syncActiveFilterIndicator();
    this.onPendingScopeChanged();
    // 冷启动快捷入口:根页在本页挂载前就已把请求置真,这里补消费一次。
    this.onComposerRequested();
    // 页面可能在左手状态已生效后才重新挂载，首帧直接使用当前侧，避免先从右侧飞入。
    this.fabAlignRules = smartReachBottomAlignRules(this.smartReachLeftHanded);
    if (!this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged = SessionEventBus.subscribe((version: number) => {
        this.handleSessionChanged(version);
      });
    }
    if (!this.unsubscribeTopicReadState) {
      // 从详情页返回时同步该主题的已读状态(消蓝点、更新未读徽标)。
      this.unsubscribeTopicReadState = TopicReadStateEventBus.subscribe((state: TopicReadState) => {
        this.handleTopicReadStateChanged(state);
      });
    }
    if (!this.unsubscribeTopicMetadata) {
      // 详情页改了标题/分类/标签后,把列表那一行就地更新 —— 否则返回后还是旧标题,像没保存成功。
      this.unsubscribeTopicMetadata = TopicMetadataEventBus.subscribe((event: TopicMetadataChanged) => {
        this.handleTopicMetadataChanged(event);
      });
    }
    if (!this.unsubscribeMessageBus) {
      this.unsubscribeMessageBus = MessageBusEventBus.subscribe((event: MessageBusEvent) => {
        this.handleMessageBusEvent(event);
      });
    }
    this.syncSessionVersion();
    if (this.isArkWebReady && this.topics.length === 0) {
      this.loadSiteMetadataIfNeeded();
      this.refreshLatestTopics();
    }
    this.checkVersionAnnouncement();
  }

  private onSmartReachSideChanged(): void {
    this.getUIContext().animateTo({
      duration: SMART_REACH_ANIMATION_DURATION,
      curve: Curve.EaseInOut
    }, () => {
      this.fabAlignRules = smartReachBottomAlignRules(this.smartReachLeftHanded);
    });
  }

  aboutToDisappear(): void {
    this.unsubscribeAudience?.();
    this.unsubscribeAudience = undefined;
    this.pageActive = false;
    this.listQueryEpoch++;
    this.listRequestEpoch++;
    this.pendingListRefresh = false;
    this.pendingSessionRefresh = false;
    this.isInitialLoading = false;
    this.isRefreshing = false;
    this.isLoadingMore = false;
    this.clearIncomingTopicsState();
    this.incomingInsertEpoch++;
    if (this.incomingInsertTimerId >= 0) {
      clearTimeout(this.incomingInsertTimerId);
      this.incomingInsertTimerId = -1;
    }
    if (this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged();
      this.unsubscribeSessionChanged = undefined;
    }
    if (this.unsubscribeTopicReadState) {
      this.unsubscribeTopicReadState();
      this.unsubscribeTopicReadState = undefined;
    }
    if (this.unsubscribeTopicMetadata) {
      this.unsubscribeTopicMetadata();
      this.unsubscribeTopicMetadata = undefined;
    }
    if (this.unsubscribeMessageBus) {
      this.unsubscribeMessageBus();
      this.unsubscribeMessageBus = undefined;
    }
  }

  // 按当前滚动偏移决定右下角按钮的身份。滞回:滑过 1.5 屏才换成回顶,退回 1.2 屏内才变回发帖。
  private updateFabMode(): void {
    if (this.listViewportH <= 0) {
      return;
    }
    const y: number = this.listScroller.currentOffset().yOffset;
    if (!this.showBackToTopFab && y > this.listViewportH * FAB_TOP_SHOW_RATIO) {
      this.showBackToTopFab = true;
    } else if (this.showBackToTopFab && y < this.listViewportH * FAB_TOP_HIDE_RATIO) {
      this.showBackToTopFab = false;
    }
  }

  // 回到顶部。两难:列表可能已翻几十页,真把几万 vp 滚完既慢又晕;直接跳又太生硬——
  // 人眼没有位移可跟,只看到画面瞬变。故两段式:先无动画瞬移到离顶一屏的"起跑线"
  // (这段本来滚起来也只是一片糊,看不清等于没损失),再把最后一屏用动画滑完,
  // 给出一个跟得住的"到站"过程。观感上花的是一屏的钱,买的是全程动画的感觉。
  private scrollToTop(): void {
    // 立刻换回发帖态:morph 与这段滚动同时进行,按钮和列表一起"到站"。
    this.showBackToTopFab = false;
    const runway: number = this.listViewportH;
    if (runway <= 0) {
      // 视口没量到就别耍花活,老老实实到顶。
      this.listScroller.scrollEdge(Edge.Top);
      return;
    }
    if (this.listScroller.currentOffset().yOffset <= runway) {
      // 本来就在一屏内,直接动画滑完。
      this.animateScrollToTop();
      return;
    }
    this.teleportThenAnimate(runway, 0);
  }

  private onHomeReselect(): void {
    if (!this.drawerMounted && !this.showComposer && this.topics.length > 0 && this.listViewportH > 0) {
      this.scrollToTop();
    }
  }

  // 瞬移到起跑线,并在下一帧确认它真的落地了再起动画。
  // 之所以要"确认":点击时列表可能还在惯性滑行,惯性会把瞬移顶回去,
  // 动画段于是又从几万 vp 外起跑——这正是回顶时灵时不灵的来源。
  // 首页改为 LazyForEach 后,长距离按绝对 yOffset 跳转会触发懒列表估算/补建大量中间项；// 改按 index 直接跳到首个帖子项,再动画补完顶部 spacer,成本稳定。
  private teleportThenAnimate(runway: number, attempt: number): void {
    this.listScroller.scrollToIndex(1, false);
    this.getUIContext().postFrameCallback(new NextFrameTask(() => {
      // 1vp 容差:像素取整/浮点误差,不必较真。
      if (this.listScroller.currentOffset().yOffset <= runway + 1) {
        this.animateScrollToTop();
        return;
      }
      if (attempt + 1 < SCROLL_TOP_MAX_RETRY) {
        this.teleportThenAnimate(runway, attempt + 1);
      } else {
        // 惯性太顽固,放弃动画:生硬到顶也好过卡在半路。
        this.listScroller.scrollEdge(Edge.Top);
      }
    }));
  }

  private animateScrollToTop(): void {
    this.listScroller.scrollTo({
      xOffset: 0,
      yOffset: 0,
      animation: { duration: SCROLL_TOP_MS, curve: Curve.EaseOut }
    });
  }

  private openComposer(presetCategoryId: number = -1): void {
    // 未登录先拦:LoginGate 弹登录页,登录后用户再自行点发帖(不自动续开,避免登录流程里突兀弹编辑器)。
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    const effectiveCatId: number = presetCategoryId > 0
      ? presetCategoryId
      : (this.listQuery.category !== undefined ? this.listQuery.category.id : -1);
    this.composerInitialCategoryId = effectiveCatId;
    AppStorage.setOrCreate(HOME_COMPOSER_VISIBLE_KEY, true);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showComposer = true;
    });
  }

  private closeComposer(): void {
    AppStorage.setOrCreate(HOME_COMPOSER_VISIBLE_KEY, false);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showComposer = false;
    });
  }

  // 系统返回键(Index.onBackPress 在浮层可见时 bump tick):浮层开着就关。
  private onComposerBackTick(): void {
    if (this.showComposer) {
      this.closeComposer();
    }
  }

  /**
   * 接长按图标的「发帖」请求(根页置真,这里消费)。@Watch(热启动)与 aboutToAppear(冷启动)
   * 共用这一个入口 —— 后者必要:请求是根页在本页挂载**之前**发的,而 @Watch 不为初值触发。
   *
   * 值**从 AppStorage 直接读**而不是读下面那个 @StorageProp 字段:@StorageProp 的初值究竟
   * 何时从 AppStorage 取,取决于框架的绑定顺序;而冷启动这条路径正好依赖"挂载时就已看到 true"。
   * 读权威源就不依赖这件事(字段只用来挂 @Watch 接热启动)。
   *
   * **先消费再打开**:openComposer 里有登录闸门,未登录时会弹登录页并直接 return。
   * 请求留着不清的话,用户登录完成后编辑器会自己弹出来 —— 那已经是他点过"登录"之后的另一件事了。
   */
  private onComposerRequested(): void {
    const requested: boolean = (AppStorage.get(HOME_COMPOSER_REQUEST_KEY) as boolean | undefined) ?? false;
    if (!requested) {
      return;
    }
    const presetCat: number = (AppStorage.get(HOME_COMPOSE_CATEGORY_ID_KEY) as number | undefined) ?? -1;
    AppStorage.setOrCreate(HOME_COMPOSER_REQUEST_KEY, false);
    AppStorage.setOrCreate(HOME_COMPOSE_CATEGORY_ID_KEY, -1);
    this.openComposer(presetCat);
  }

  private onPendingScopeChanged(): void {
    if (!this.readPendingScope) {
      return;
    }
    const pending: TopicListQuery | undefined = this.readPendingScope();
    if (!pending) {
      return;
    }
    const next: TopicListQuery = {
      filter: this.listQuery.filter,
      topPeriod: this.listQuery.topPeriod,
      category: pending.category,
      tag: pending.tag
    };
    if (sameTopicListQuery(next, this.listQuery)) {
      return;
    }
    this.listQuery = next;
    this.draftQuery = cloneTopicListQuery(next);
    this.resetAndReload();
  }

  // 发新主题:POST /posts。成功后跳进新帖详情;进审核队列则只提示。返回 true 令浮层关闭。
  private async submitNewTopic(client: ArkWebNetworkBridge, title: string, categoryId: number, raw: string,
    tags: string[], typingMs: number, composerMs: number): Promise<boolean> {
    if (!this.pageActive || !client.audienceCurrent()) return false;
    return submitNewTopic(
      client,
      (message: string, duration: number) => {
        if (this.pageActive && client.audienceCurrent()) promptToast(this.getUIContext(), message, duration);
      },
      title, categoryId, raw, tags, typingMs, composerMs,
      (topicId: number) => { if (this.pageActive && client.audienceCurrent()) this.onOpenTopicById(topicId); });
  }

  // 手指位移(向左为负)换算成 0~1 进度,夹在区间内。
  private swipeProgressOf(offsetX: number): number {
    if (this.swipeAreaWidth <= 0) {
      return 0;
    }
    return clampUnit(-offsetX / this.swipeAreaWidth);
  }

  private challengeActionGuard(): () => boolean {
    const guest: boolean = this.nativeGuest;
    const requestEpoch: number = this.listRequestEpoch;
    return (): boolean => this.pageActive && guest === this.nativeGuest &&
      requestEpoch === this.listRequestEpoch && (this.requiresChallenge ||
        (this.nativeGuest && this.offerGuestWebPage && this.loadFailed));
  }

  build() {
    // 自绘底部面板:Stack 底层为主体,上层为遮罩 + 底部面板(靠 translate 上滑/下滑)。
    // 不用 SideBarContainer——其 overlay 遮罩不拦截点击、内滚也不灵。
    Stack({ alignContent: Alignment.TopStart }) {
      HdsNavigation() {
        this.HomeMainContent()
      }
      .titleBar({
        avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
        enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
        style: buildImmersiveTitleBarStyle({ enableRefreshOffsetChange: true }),
        content: {
          stackBuilder: () => {
            this.HomeTitleBarContent();
          }
        }
      })
      .bindToScrollable([this.listScroller])
      .titleMode(HdsNavigationTitleMode.MINI)
      // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
      // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
      .mode(NavigationMode.Stack)
      .hideBackButton(true)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.page_bg'))

      // 遮罩:面板在场时铺满,拦截并点击关闭,防止点穿到帖子列表。
      // 挂载条件跟面板内容同一个闸(drawerMounted)而非 showSideBar:面板半开时遮罩得同步跟着浓起来;
      // 浓度直接绑 drawerProgress,与开合动画共用同一个源。
      if (this.drawerMounted) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(SCRIM)
          .opacity(this.drawerProgress)
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
          .onClick(() => {
            // 点遮罩落面板:走存储键回落(触发 @Watch → animateDrawer(false) → 滑出后卸载内容)。
            this.closeCategorySheet();
          })
      }

      // 底部筛选面板。容量整层铺满只为定位(justifyContent 靠底),面板本体在外层做 translate:
      //  · 容量 Column 常驻、满屏透明,只管把面板钉到屏幕底部(本仓底部悬浮物统一手法,见
      //    RootTabPage 底部 tab 栏 / TopicDetailPage 底部浮条)。面板在它内部靠 FlexAlign.End 贴底。
      //  · 面板(内层 Column)承载 92% 高度与上下位移:进度 0 时 translate y=100% 整体沉到屏下沿
      //    之外,1 时回贴自然位(屏底)。translate 百分比相对面板自身高度,故屏幕底部位置天然成立,
      //    无需 position 或改根 Stack 对齐方式。
      //  · 面板常驻、内容按需挂载:滑入滑出动画作用在面板身上,animateTo 永远拿得到动画起点——
      //    若把带 translate 的节点本身做成条件渲染,挂载与翻转 showSideBar 落在同一帧,动画起点
      //    缺失,面板会直接闪现在最终位置。内容(CategoryDrawer)只在真正用到时才挂:它内部是
      //    Scroll + 四层嵌套 ForEach,全量构建无回收,几十个节点,常驻会让每次返回首页的转场
      //    每帧预算吃紧。挂载/卸载都发生在面板沉入屏下沿之外时,看不到内容突现/突消。
      Column() {
        Column() {
          if (this.drawerMounted) {
            CategoryDrawer({
              bridge: this.bridge,
              isArkWebReady: this.isArkWebReady,
              categories: this.categories,
              categoryState: this.isHostConnecting ? 'waiting' : (this.hostLoadFailed ? 'failed' : this.categoryState),
              onRetryCategories: () => { this.retryCategories(); },
              isLoggedIn: this.isLoggedIn,
              // 底部面板布局:圆角 / 底部安全区 / 顶部拖拽条由组件内部按此开关切换。
              panelMode: true,
              // 侧栏自选的标签/版块:来自 /session/current.json,会话检查与通知轮询都会更新(不另发请求)。
              // 没登录或没在网页版配置过就是空数组,面板自行退回原来的热门标签。
              myTags: this.sidebarTags,
              myCategoryIds: this.sidebarCategoryIds,
              // 草稿与生效值都提到本页持有:面板内容按需卸载后,编辑中的选择不能跟着一起丢。
              draft: this.draftQuery,
              applied: this.listQuery,
              expandedIds: this.drawerExpandedIds,
              onToggleExpand: (categoryId: number) => {
                this.handleDrawerToggleExpand(categoryId);
              },
              onDraftChange: (next: TopicListQuery) => {
                this.draftQuery = next;
              },
              // 查看结果:先提草稿落生效并重载,再关面板(存储键回落 → @Watch 走动画收尾)。
              onApply: () => {
                this.handleApplyDraftQuery();
                this.closeCategorySheet();
              },
              onClose: () => {
                this.closeCategorySheet();
              },
              onNotice: (message: string) => {
                this.showToast(message);
              },
              onRequireLogin: () => {
                this.handleDrawerRequireLogin();
              },
              onOpenFollowingFeed: () => {
                this.onOpenFollowingFeed();
              },
              onHeaderDragUpdate: (dy: number) => {
                this.handleDrawerDragUpdate(dy);
              },
              onHeaderDragEnd: (dy: number, vy: number) => {
                this.handleDrawerDragEnd(dy, vy);
              }

            })
          }
        }
        .width('100%')
        // 92% 而不是 100%:上方留一条可见的遮罩缝隙,读起来仍是「面板」而不是新页面;
        // 而 78% 时下沿露出的其实是**面板之外**的首页列表 —— 那看起来像布局错位,不像层次。
        .height('92%')
        // 进度 0 时整体在屏幕下沿外,1 时贴底归位;中间值即跟手位置。
        // 百分比相对面板自身高度:关闭态自然沉出屏底,不需要手算 vp。
        .translate({ y: `${(1 - this.drawerProgress) * 100}%` })
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.End)
      // 容量只负责定位,空白区域不可挡列表的手势与点击。
      .hitTestBehavior(HitTestMode.Transparent)

      // 发帖浮层:挂在根 Stack 最顶层,盖住顶栏/列表/面板。不进 Navigation 栈,返回键由 Index 拦截。
      // 淡入淡出(无一镜到底源可配对——首页没有内联输入条,不像详情页从回复条生长)。
      if (this.showComposer) {
        this.HomeComposer(this.bridge.bindAudience())
      }
    }
    .width('100%')
    .height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
    .bindSheet(this.announceVisible, this.AnnouncementSheet(), {
      height: SheetSize.FIT_CONTENT,
      // 顶部拖拽条:下滑即可关闭弹层(内容可滚动时也不冲突,拖拽条是独立手柄)。
      dragBar: true,
      showClose: true,
      onDisappear: () => {
        this.announceVisible = false;
      }
    })
  }

  @Builder
  private HomeComposer(client: ArkWebNetworkBridge) {
    ComposerPage({
      bridge: client,
      draftOwnerUserId: this.accountUser.id,
      isArkWebReady: this.isArkWebReady,
      // 预览里的音视频要经下载委托过盾才拿得到字节(同详情页楼层)。
      onResolveMedia: (url: string): Promise<string> => {
        return client.downloadMedia(url);
      },
      headerTitle: '发帖',
      placeholder: '正文（支持 Markdown）',
      minChars: 1,
      composeTopic: true,
      initialCategoryId: this.composerInitialCategoryId,
      categories: this.categories,
      onBack: () => {
        if (client.audienceCurrent()) this.closeComposer();
      },
      onSubmitTopic: (title: string, categoryId: number, raw: string, tags: string[], typingMs: number, composerMs: number): Promise<boolean> => {
        return this.submitNewTopic(client, title, categoryId, raw, tags, typingMs, composerMs);
      }
    })
      .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
  }

  @Builder
  private FeedRow(topic: Topic, generation: number) {
    TopicListItem({
      topic: topic,
      category: CategoryIndex.find(this.categories, topic.categoryId),
      parentCategory: CategoryIndex.findParent(this.categories, topic.categoryId),
      contentHorizontalPadding: 12,
      cardMode: true,
      incomingHighlightUntil: this.incomingTopicHighlightDeadline(topic.id),
      incomingInsertProgress: this.incomingInsertProgress,
      incomingInsertDistance: this.incomingInsertActive &&
        this.incomingInsertingTopicIds.indexOf(topic.id) < 0 ? this.incomingInsertRevealDistance : 0,
      incomingInsertFadeIn: this.incomingInsertActive &&
        this.incomingInsertingTopicIds.indexOf(topic.id) >= 0,
      onIncomingInsertMeasured: (topicId: number, height: number) => {
        this.handleIncomingInsertMeasured(topicId, height);
      },
      badgesTappable: this.badgeFilterEnabled,
      onTagClick: (tag: TopicTag) => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.handleTagClick(tag);
      },
      onCategoryClick: (category: TopicCategory) => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.handleCategoryClick(category);
      },
      onTopicClick: () => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        // 点击即清除蓝点(乐观已读);未读徽标待返回时由详情页结算的真实未读数同步。
        topic.unseen = false;
        this.onTopicClick(topic);
      },
      onUnreadBadgeClick: () => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.handleUnreadBadgeClick(topic);
      },
      onCopyLink: () => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.rowActions.copyLink(topic);
      },
      onShareTopic: () => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.rowActions.share(topic);
      },
      onMarkRead: () => {
        if (!this.pageActive || generation !== this.listQueryEpoch) return;
        this.rowActions.markRead(topic);
      }
    })
  }

  @Builder
  private HomeMainContent() {
    // BottomEnd 供右下角悬浮按钮定位;Refresh 与空态列都是 100%×100%,不受对齐方式影响。
    Stack({ alignContent: Alignment.BottomEnd }) {
      Refresh({ refreshing: this.isRefreshing, promptText: '刷新中' }) {
        List({ scroller: this.listScroller }) {
          ListItem() {
            Column() {
              Blank()
                .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
            }
            .width('100%')
          }

          ListItem() {
            this.IncomingTopicsPrompt()
          }
          .height(this.incomingPromptHeight)
          .opacity(this.incomingPromptOpacity)
          .clip(true)

          ListItem() {
            this.QuickFeedStrip()
          }

          if (this.listQuery.category !== undefined) {
            ForEach([`${this.listQuery.category.id}_${this.listQuery.tag?.name ?? ''}_${this.categories.length}`], (_k: string) => {
              ListItem() {
                this.CategoryContextHeader(this.listQuery.category as TopicCategory)
              }
            }, (k: string) => k)
          } else if (this.listQuery.tag !== undefined) {
            ListItem() {
              this.ActiveFilterBar()
            }
          }

          if (this.pinnedCount > 0) {
            ListItem() {
              Row({ space: 6 }) {
                Text(`置顶 · ${this.pinnedCount}`)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor($r('app.color.text_secondary'))
                Blank()
                Text(this.pinnedCollapsed ? '展开' : '收起')
                  .fontSize(13)
                  .fontColor(this.accent.color)
                SymbolGlyph($r('sys.symbol.chevron_down'))
                  .fontSize(12)
                  .fontColor([this.accent.color])
                  .rotate({ angle: this.pinnedCollapsed ? 0 : 180 })
              }
              .width('100%')
              .constraintSize({ minHeight: 40 })
              .padding({ left: 4, right: 4 })
              .accessibilityGroup(true)
              .accessibilityText(`${this.pinnedCollapsed ? '展开' : '收起'}${this.pinnedCount} 条置顶话题`)
              .onClick(() => {
                this.pinnedCollapsed = !this.pinnedCollapsed;
                this.topicDataSource.setPinnedCollapsed(this.pinnedCollapsed);
              })
            }
          }

          LazyForEach(this.topicDataSource, (topic: Topic) => {
            this.FeedRow(topic, this.listQueryEpoch)
            // 完整刷新会 new 一批 Topic，版本入 key 后强制重绑 @ObjectLink；同实例上的收藏变化仍靠
            // bookmarked 重建，已读状态则继续走 @Observed 精准更新，不必重建整行。
          }, (topic: Topic) =>
            `${this.topicListVersion}_${topic.id}_${topic.bookmarked === true ? 1 : 0}_` +
              `${this.incomingTopicRenderToken(topic.id)}`)

          if (this.topics.length > 0) {
            ListItem() {
              ListFooter({
                isLoading: this.isLoadingMore,
                hasMore: this.hasMore,
                message: this.footerMessage,
                messageColor: this.requiresChallenge ? $r('app.color.warning') : $r('app.color.text_secondary')
              })
            }
          }
        }
        .width('100%')
        .height(`calc(100% + ${immersiveTitleBarContentTopSpacer(this.sysTopInset)}vp)`)
        .position({ x: 0, y: -immersiveTitleBarContentTopSpacer(this.sysTopInset) })
        .clip(false)
        .scrollBar(BarState.Off)
        .enableScrollInteraction(!this.incomingInsertActive)
        .padding({ left: 10, right: 10, bottom: 0 })
        // 一级 tab 页底部有飞书式导航栏悬浮覆盖;给列表尾部留出 TabBar 高度,
        // 让最后一条帖子能滚到 TabBar 上方,不被遮挡。宽屏下 TabBar 隐藏,不预留封底空档。
        .contentEndOffset(this.appIsWide ? 0 : BOTTOM_TAB_BAR_HEIGHT)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .onReachEnd(() => {
          this.loadMoreTopics();
        })
        .onDidScroll(() => {
          this.updateFabMode();
        })
      }
      .width('100%')
      .height('100%')
      .clip(false)
      // Refresh 会把子 List 裁剪到自身边界;List 与 Refresh 都放开裁剪后内容才能进入标题栏下方。
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .pullToRefresh(true)
      .refreshOffset(64)
      .onRefreshing(() => {
        this.handleManualRefresh();
      })

      ScrollBar({
        scroller: this.listScroller,
        direction: ScrollBarDirection.Vertical,
        state: BarState.Auto
      })
        .height(`calc(100% - ${HDS_TITLE_BAR_MASK_EXTRA_HEIGHT}vp)`)
        .margin({ top: HDS_TITLE_BAR_MASK_EXTRA_HEIGHT })
        .align(Alignment.TopEnd)

      if (this.topics.length === 0) {
        Column() {
          // If 必须读响应式字段。bridge 是普通对象，仅读 canFetch 不会订阅宿主就绪或失败变化。
          // 初始准备结束后显示加载/失败态；看门狗超时也必须给用户可恢复的反馈。
          if (this.hostLoadFailed || this.isHostConnecting) {
            this.HostConnectionState()
          } else if (!this.isArkWebReady && !this.isInitialLoading && !this.loadFailed && this.hostReadyEpoch === 0) {
            Image($r('app.media.app_logo'))
              .width(64)
              .height(64)
              .margin({ bottom: 16 })

            Text('准备环境中...')
              .fontSize(15)
              .fontColor($r('app.color.text_secondary'))
              .textAlign(TextAlign.Center)
          } else {
            // 访客只在站点明确要求验证时提供手动入口。离开页面或切换身份后不再接收旧点击。
            LoadStateView({
              isLoading: this.isInitialLoading,
              message: this.listMessage,
              requiresChallenge: this.requiresChallenge,
              offerManualVerification: this.nativeGuest && this.offerGuestWebPage,
              manualVerificationLabel: this.nativeGuest ? '安全验证' : '手动验证',
              canVerify: this.challengeActionGuard(),
              showRetry: this.loadFailed && !this.isInitialLoading,
              secondaryLabel: !this.nativeGuest ? '' : this.offerNetworkSettings ? '网络设置' :
                this.offerGuestWebPage ? '网页查看' : this.offerLogin ? '去登录' : '',
              onSecondary: () => {
                if (this.offerNetworkSettings) this.onOpenNetworkSettings(true);
                else if (this.offerGuestWebPage) this.onOpenLink('https://linux.do/');
                else if (this.offerLogin) LoginGate.ensureLoggedIn();
              },
              // 空态标题与副标题:副标题只在「列表为空且不是加载/失败/挑战」时才有意义 ——
              // 那三态下 LoadStateView 走的是各自的分支,不读这两个字段。
              emptyTitle: this.listMessage,
              emptySubtitle: this.emptySubtitleForFeed(),
              onRetry: () => {
                this.refreshLatestTopics();
              }
            })
          }
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .hitTestBehavior(HitTestMode.Transparent)
      }

      // 悬浮按钮:发帖 / 回到顶部同占一个坑位,按滚动位置换身份(详见 HomeFab)。
      // 列表为空时(加载中/失败/CF 挑战)不出现——既无从回顶,空态下也不该冒出主动作。
      if (this.topics.length > 0) {
        RelativeContainer() {
          Row() {
            this.HomeFloatingButton()
          }
            .id('smartReachHomeFabCluster')
            .alignRules(this.fabAlignRules)
            // 窄屏底部有 TabBar,把 FAB 抬到它上方;宽屏 TabBar 隐藏,无需让位(避免悬高)。
            // 底边距 32vp(先后从 16→24→32 上调:真机上贴 TabBar 顶时被遮挡,再上移一档留足呼吸)。
            .margin({ left: 16, right: 16, bottom: 32 + (this.appIsWide ? 0 : BOTTOM_TAB_BAR_HEIGHT) + this.sysBottomInset })
            .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .height('100%')
        // 覆盖层空白区域继续把列表滚动手势传下去，只有按钮本身响应点击。
        .hitTestBehavior(HitTestMode.Transparent)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    // 同时记录列表视口和手势宽度,避免同一组件挂两个 onAreaChange 时后者覆盖前者。
    .onAreaChange((_oldArea: Area, newArea: Area) => {
      this.listViewportH = Number(newArea.height);
      this.swipeAreaWidth = newArea.width as number;
    })
    // 记录每次按下的横坐标。个人中心手势按位移与方向判定,不依赖按下点;
    // 保留这份触点记录供后续调试/判定读取。与主体这条 pan 挂在同一个节点上,
    // 坐标系天然一致(根 Stack 铺满窗口,windowX 即本地 X)。
    .onTouch((event: TouchEvent) => {
      if (event.type === TouchType.Down && event.touches.length > 0) {
        this.touchDownX = event.touches[0].windowX;
      }
    })
    // 主体上的横向跟手手势:向左 → 拉出个人中心(位移换算成 0~1 进度上抛,
    // 由宿主驱动 Navigation 的交互式转场)。左边缘右滑拉旧左侧抽屉的分支已随抽屉改版移除。
    // 方向归属在起手时一锤定音,后续 update/end 照它走,中途不改判。起手 10vp 才认,与 List 的
    // 竖向滚动靠方向隔离。面板展开/发帖浮层盖着时不抢手势(面板开合走存储键动画,不走这里)。
    .gesture(
      PanGesture({ direction: PanDirection.Horizontal, distance: 10 })
        .onActionStart((event: GestureEvent) => {
          this.swipeTracking = false;
          if (this.showSideBar || this.drawerMounted || this.showComposer || this.swipeAreaWidth <= 0) {
            return;
          }
          if (event.offsetX < 0) {
            this.swipeTracking = true;
            this.onProfileSwipeStart();
          }
        })
        .onActionUpdate((event: GestureEvent) => {
          if (this.swipeTracking) {
            this.onProfileSwipeUpdate(this.swipeProgressOf(event.offsetX));
          }
        })
        .onActionEnd((event: GestureEvent) => {
          if (this.swipeTracking) {
            this.swipeTracking = false;
            // velocityX 向左为负,取反换成「向左甩得多快」。
            this.onProfileSwipeEnd(this.swipeProgressOf(event.offsetX), -event.velocityX);
          }
        })
        .onActionCancel(() => {
          // 手势被系统打断:当回弹处理,别把个人中心转场悬在半路。
          if (this.swipeTracking) {
            this.swipeTracking = false;
            this.onProfileSwipeEnd(0, 0);
          }
        })
    )
  }

  @Builder
  private HostConnectionState() {
    Column() {
      if (this.isHostConnecting) {
        LoadingProgress()
          .width(30)
          .height(30)
          .color(this.accent.color)
          .margin({ bottom: 12 })
      }

      Text(this.isHostConnecting ? '正在重新连接…' : '暂时无法连接 Linux.DO')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)

      if (!this.isHostConnecting) {
        Text('请检查网络连接，稍后再试。若仍无法连接，可查看网络设置。')
          .fontSize(13)
          .lineHeight(20)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
          .margin({ top: 8 })
        Button('重试')
          .fontSize(15)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .height(44)
          .padding({ left: 44, right: 44 })
          .borderRadius(22)
          .margin({ top: 22 })
          .onClick(() => {
            this.onRetryConnection();
          })
      }

      Button('阅读公开话题')
        .fontSize(15)
        .fontColor(this.accent.color)
        .backgroundColor(Color.Transparent)
        .height(44)
        .margin({ top: 8 })
        .onClick(() => { this.onOpenPublicReader(); })

      Button('网络设置')
        .fontSize(15)
        .fontColor(this.accent.color)
        .backgroundColor(Color.Transparent)
        .height(44)
        .padding({ left: 18, right: 18 })
        .borderRadius(19)
        .margin({ top: 8 })
        .onClick(() => {
          this.onOpenNetworkSettings();
        })
    }
    .width('100%')
    .padding({ left: 24, right: 24 })
  }

  @Builder
  private HomeFloatingButton() {
    HomeFab({
      showBackToTop: this.showBackToTopFab,
      onCompose: () => {
        this.openComposer();
      },
      onBackToTop: () => {
        this.scrollToTop();
      }
    })
      .id('smartReachHomeFab')
  }

  @Builder
  private IncomingTopicsPrompt() {
    if (shouldShowIncomingTopicsPrompt(this.incomingTopicsPromptCount())) {
      HomeIncomingTopicsPrompt({
        count: this.incomingTopicsPromptCount(),
        loading: this.isLoadingIncoming || this.pendingIncomingRefresh,
        onPromptClick: () => {
          this.handleIncomingTopicsPromptClick();
        }
      })
    }
  }

  private incomingTopicsPromptCount(): number {
    return homeIncomingTopicsCount(this.incomingTopicsState);
  }

  // 顶排常驻排序快切条:1 次点击秒切「最新 / 最新发布 / 热门 / 排行榜 / 未读 / 未读新帖」。
  @Builder
  private QuickFeedStrip() {
    Column({ space: 2 }) {
      List() {
        ForEach(this.quickFeeds(), (feed: FeedDef) => {
          ListItem() {
            ChoiceChip({
              label: feed.label,
              compact: true,
              selected: this.listQuery.filter === feed.key,
              chipDisabled: filterRequiresLogin(feed.key) && !this.isLoggedIn,
              onTap: () => {
                this.selectQuickFeed(feed.key);
              },
              onBlockedTap: () => {
                this.showToast('登录后可查看该列表');
              }
            })
          }
        }, (feed: FeedDef) => `qf_${feed.key}_${this.listQuery.filter === feed.key ? 1 : 0}_${this.isLoggedIn ? 1 : 0}`)
      }
      .listDirection(Axis.Horizontal)
      .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(16) })
      .edgeEffect(EdgeEffect.None)
      .scrollBar(BarState.Off)
      .width('100%')
      .height(38)

      if (this.listQuery.filter === FeedKey.TOP) {
        List() {
          ForEach(TOP_PERIOD_OPTIONS, (option: TopPeriodOption) => {
            ListItem() {
              ChoiceChip({
                label: option.label,
                compact: true,
                selected: (this.listQuery.topPeriod ?? DEFAULT_TOP_PERIOD) === option.value,
                onTap: () => {
                  this.selectQuickTopPeriod(option.value);
                }
              })
            }
          }, (option: TopPeriodOption) => `qtp_${option.value}_${(this.listQuery.topPeriod ?? DEFAULT_TOP_PERIOD) === option.value ? 1 : 0}`)
        }
        .listDirection(Axis.Horizontal)
        .edgeEffect(EdgeEffect.None)
        .scrollBar(BarState.Off)
        .width('100%')
        .height(38)
      }
    }
    .width('100%')
    .padding({ left: 2, right: 2, top: 4 })
  }

  // 逛进某个版块时的专属头卡 + 同级兄弟子版块一键横切条。
  @Builder
  private CategoryContextHeader(cat: TopicCategory) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Row() {
          if (getCategoryIcon(cat, this.rootCategoryOf(cat))) {
            FaIconView({
              icon: getCategoryIcon(cat, this.rootCategoryOf(cat)) as FaIconDefinition,
              color: getCategoryColor(cat),
              iconSize: 15
            })
          } else if (getCategoryLogo(cat, this.rootCategoryOf(cat)).length > 0) {
            Image(resolveBadgeAssetUrl(getCategoryLogo(cat, this.rootCategoryOf(cat))))
              .width(16)
              .height(16)
              .objectFit(ImageFit.Contain)
          } else {
            Circle()
              .width(10)
              .height(10)
              .fill(getCategoryColor(cat))
          }
        }
        .width(26)
        .height(26)
        .borderRadius(7)
        .backgroundColor($r('app.color.surface_card'))
        .justifyContent(FlexAlign.Center)

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(this.categoryHeaderTitle(cat))
              .fontSize(14)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.text_primary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.listQuery.tag !== undefined) {
              Text(`#${this.listQuery.tag.name}`)
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.accent.color)
                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                .borderRadius(8)
                .backgroundColor($r('app.color.surface_card'))
                .onClick(() => {
                  this.clearOnlyTag();
                })
            }
          }
          if (this.categoryHeaderSubtitle(cat).length > 0) {
            Text(this.categoryHeaderSubtitle(cat))
              .fontSize(11)
              .fontColor($r('app.color.text_secondary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .onClick(() => {
          if (this.onOpenCategories) {
            this.onOpenCategories();
          } else {
            AppStorage.setOrCreate(CATEGORY_SHEET_VISIBLE_KEY, true);
          }
        })

        Row({ space: 3 }) {
          SymbolGlyph($r('sys.symbol.plus'))
            .fontSize(11)
            .fontColor([this.accent.color])
          Text('发帖')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.accent.color)
        }
        .height(28)
        .padding({ left: 9, right: 9 })
        .borderRadius(14)
        .backgroundColor($r('app.color.surface_card'))
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openComposer(cat.id);
        })

        Row({ space: 3 }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(11)
            .fontColor([$r('app.color.text_secondary')])
          Text('全站')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))
        }
        .height(28)
        .padding({ left: 8, right: 9 })
        .borderRadius(14)
        .backgroundColor($r('app.color.surface_card'))
        .alignItems(VerticalAlign.Center)
        .accessibilityText('退出版块回到全站')
        .onClick(() => {
          this.clearScopeOnly();
        })
      }
      .width('100%')
      .padding({ left: 10, right: 8, top: 9, bottom: 9 })
      .borderRadius(12)
      .backgroundColor(this.bannerTintSurface(cat))
      .border({ width: 0.5, color: this.bannerTintBorder(cat) })

      // 若该版块所属大类有子版块,提供同级兄弟子版块横向一键快切条
      if (this.siblingCategoriesOf(cat).length > 1) {
        List() {
          ForEach(this.siblingCategoriesOf(cat), (sib: TopicCategory) => {
            ListItem() {
              ChoiceChip({
                label: sib.id === this.rootCategoryOf(cat).id ? `全部${sib.name}` : sib.name,
                compact: true,
                selected: cat.id === sib.id,
                onTap: () => {
                  this.handleCategoryClick(sib);
                }
              })
            }
          }, (sib: TopicCategory) => `sib_${sib.id}_${cat.id === sib.id ? 1 : 0}`)
        }
        .listDirection(Axis.Horizontal)
        .edgeEffect(EdgeEffect.None)
        .scrollBar(BarState.Off)
        .width('100%')
        .height(36)
      }
    }
    .width('100%')
    .margin({ top: 2, bottom: 4 })
  }

  // 生效筛选条件状态条:点主体打开版块导览页(无注入时回退筛选面板),点右侧「重置」一键恢复全站最新。
  @Builder
  private ActiveFilterBar() {
    Row({ space: 8 }) {
      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.funnel'))
          .fontSize(14)
          .fontColor([this.accent.color])
        Text(describeTopicListQuery(this.listQuery))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.accent.color)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .layoutWeight(1)
      .height(36)
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true)
      .accessibilityText(`当前筛选：${describeTopicListQuery(this.listQuery)}，点击修改`)
      .onClick(() => {
        if (this.onOpenCategories) {
          this.onOpenCategories();
        } else {
          AppStorage.setOrCreate(CATEGORY_SHEET_VISIBLE_KEY, true);
        }
      })

      Row({ space: 4 }) {
        Text('重置')
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.accent.color)
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(11)
          .fontColor([this.accent.color])
      }
      .height(28)
      .padding({ left: 10, right: 8 })
      .borderRadius(14)
      .backgroundColor($r('app.color.surface_card'))
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true)
      .accessibilityText('重置筛选条件')
      .onClick(() => {
        this.clearActiveFilter();
      })
    }
    .width('100%')
    .padding({ left: 12, right: 6, top: 2, bottom: 2 })
    .margin({ top: 4, bottom: 4 })
    .backgroundColor(this.accent.surface)
    .borderRadius(12)
    .alignItems(VerticalAlign.Center)
  }

  private quickFeeds(): FeedDef[] {
    // 顶排保留最高频 6 项(不含「已读」,「已读」在我的→浏览历史已有独立页)
    const all: FeedDef[] = [FeedPrefs.latestFeed()].concat(FeedPrefs.optionalFeeds());
    return all.filter((item: FeedDef) => item.key !== FeedKey.READ);
  }

  private selectQuickFeed(key: string): void {
    if (this.listQuery.filter === key) {
      return;
    }
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.filter = key;
    next.topPeriod = key === FeedKey.TOP ? (next.topPeriod ?? DEFAULT_TOP_PERIOD) : undefined;
    this.listQuery = next;
    this.draftQuery = cloneTopicListQuery(next);
    this.resetAndReload();
  }

  private selectQuickTopPeriod(period: string): void {
    if ((this.listQuery.topPeriod ?? DEFAULT_TOP_PERIOD) === period) {
      return;
    }
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.topPeriod = period;
    this.listQuery = next;
    this.draftQuery = cloneTopicListQuery(next);
    this.resetAndReload();
  }

  private rootCategoryOf(cat: TopicCategory): TopicCategory {
    if (cat.parentCategoryId !== undefined) {
      const parent: TopicCategory | undefined = CategoryIndex.find(this.categories, cat.parentCategoryId);
      if (parent) {
        return parent;
      }
    }
    return cat;
  }

  private siblingCategoriesOf(cat: TopicCategory): TopicCategory[] {
    const root: TopicCategory = this.rootCategoryOf(cat);
    const children: TopicCategory[] = CategoryIndex.childrenOf(this.categories, root.id);
    if (children.length === 0) {
      return [];
    }
    return [root].concat(children);
  }

  private categoryHeaderTitle(cat: TopicCategory): string {
    const root: TopicCategory = this.rootCategoryOf(cat);
    if (root.id !== cat.id) {
      return `${root.name} · ${cat.name}`;
    }
    return cat.name;
  }

  private categoryHeaderSubtitle(cat: TopicCategory): string {
    const parts: string[] = [];
    if (cat.topicCount !== undefined && cat.topicCount > 0) {
      parts.push(`${formatCount(cat.topicCount)} 话题`);
    }
    if (cat.topicsWeek !== undefined && cat.topicsWeek > 0) {
      parts.push(`本周 +${formatCount(cat.topicsWeek)}`);
    }
    if (cat.descriptionText !== undefined && cat.descriptionText.length > 0) {
      parts.push(cat.descriptionText);
    }
    return parts.join(' · ');
  }

  private bannerTintSurface(cat: TopicCategory): string {
    const hex: string = (cat.color ?? '1264C5').replace('#', '').trim();
    if (hex.length === 6) {
      return `#${this.appIsDark ? '33' : '1E'}${hex}`;
    }
    return this.accent.surface;
  }

  private bannerTintBorder(cat: TopicCategory): string {
    const hex: string = (cat.color ?? '1264C5').replace('#', '').trim();
    if (hex.length === 6) {
      return `#${this.appIsDark ? '55' : '38'}${hex}`;
    }
    return this.accent.color;
  }

  private clearScopeOnly(): void {
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.category = undefined;
    next.tag = undefined;
    this.listQuery = next;
    this.draftQuery = cloneTopicListQuery(next);
    this.resetAndReload();
  }

  private clearOnlyTag(): void {
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.tag = undefined;
    this.listQuery = next;
    this.draftQuery = cloneTopicListQuery(next);
    this.resetAndReload();
  }

  private syncActiveFilterIndicator(): void {
    AppStorage.setOrCreate(HOME_FILTER_ACTIVE_KEY, !isDefaultTopicListQuery(this.listQuery));
    if (this.onActiveScopeMirror) {
      this.onActiveScopeMirror(this.listQuery.category, this.listQuery.tag);
    }
  }

  private clearActiveFilter(): void {
    if (isDefaultTopicListQuery(this.listQuery)) {
      return;
    }
    this.listQuery = createDefaultTopicListQuery();
    this.draftQuery = createDefaultTopicListQuery();
    this.resetAndReload();
  }

  private handleDrawerDragUpdate(dy: number): void {
    if (!this.showSideBar || !this.drawerMounted) {
      return;
    }
    const sheetH: number = Math.max(320, this.listViewportH * 0.92);
    this.drawerProgress = clampUnit(1 - Math.max(0, dy) / sheetH);
  }

  private handleDrawerDragEnd(dy: number, vy: number): void {
    if (!this.drawerMounted) {
      return;
    }
    const sheetH: number = Math.max(320, this.listViewportH * 0.92);
    if (dy > Math.min(110, sheetH * 0.2) || vy > 480) {
      this.closeCategorySheet();
    } else {
      this.animateDrawer(true, 180, Curve.EaseOut);
    }
  }

  // 搜索放大镜图标:FaIcon 统一取图,未注册时回退到内嵌 SVG。
  private searchIcon(): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon('magnifying-glass');
    return def ? def : { id: 'magnifying-glass', rawfilePath: 'fa_icons/magnifying-glass.svg' };
  }

  // 顶栏:仅一条微信式搜索胶囊横条,常驻(未登录 / ArkWeb 未就绪也显示,搜索对匿名开放)。
  @Builder
  private HomeTitleBarContent() {
    Row() {
      // 放大镜沿用一镜到底:搜索 Flow 可见时把源图标 if 掉(几何交给搜索页前导图标),
      // 二者同 geometryTransition id、由同一 animateTo 驱动插值;占位文字不参与,胶囊始终可见。
      if (!this.searchOverlayVisible) {
        FaIconView({
          icon: this.searchIcon(),
          color: $r('app.color.text_tertiary'),
          iconSize: 16
        })
          .geometryTransition(SEARCH_ICON_GEOMETRY_ID, { follow: true })
          .transition(TransitionEffect.OPACITY)
      }

      Text('搜索帖子、用户…')
        .fontSize(15)
        .fontColor($r('app.color.text_tertiary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        // 减去左右留白中的左侧 12、内边距 12、图标 16、文字间距 8 和胶囊前的 8vp。
        .constraintSize({ maxWidth: this.capsuleLeftVp > 0 ? Math.max(0, this.capsuleLeftVp - 56) : '100%' })
        .margin({ left: 8 })
    }
    .width('calc(100% - 24vp)')
    .height(40)
    .padding({ left: 12, right: 12 })
    .backgroundColor($r('app.color.surface_muted'))
    .borderRadius(20)
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText('搜索帖子、用户')
    .onClick(() => {
      this.onOpenSearch();
    })
  }

  // 版本公告弹层:标题 + 命中回复的完整富文本正文(含 [vXXXX] 版本号,超长可滚动)。
  // 「发现新版本」模式下底部多一枚按钮,跳公告帖对应楼层看完整更新内容。
  @Builder
  private AnnouncementSheet() {
    Column() {
      Text(this.announceTitle)
        .fontSize(18)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .margin({ top: 24, bottom: 16 })

      Scroll() {
        Column() {
          PostRichContent({
            cookedHtml: this.announceCooked,
            fallbackText: '',
            polls: [],
            onOpenLink: (url: string) => {
              this.announceVisible = false;
              this.onOpenLink(url);
            }
          })
            .width('100%')
        }
        .width('100%')
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      // 内容滚到顶再下拉时把手势交还弹层,让「按住内容区域下滑」也能关闭(否则 Scroll 独吞垂直手势)。
      .nestedScroll({
        scrollForward: NestedScrollMode.SELF_FIRST,
        scrollBackward: NestedScrollMode.SELF_FIRST
      })

      if (this.announceJumpPost > 0) {
        Button('查看完整更新内容', { type: ButtonType.Capsule, stateEffect: true })
          .width('100%')
          .height(44)
          .fontSize(15)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .margin({ top: 16 })
          .onClick(() => {
            this.openAnnouncePost();
          })
      }
    }
    .width('100%')
    .padding({ left: 20, right: 20, bottom: 24 })
  }

  // 分类 tab 信号回落处理:true → 准备内容 + 滑入;false → 滑出,onFinish 里卸载内容。
  // 全程复用旧抽屉的状态机(drawerMounted / drawerProgress / showSideBar),动画源与旧版同一套。
  private onCategorySheetVisible(): void {
    if (this.categorySheetOpen) {
      if (this.categoryState === 'waiting') {
        this.loadSiteMetadataIfNeeded();
      }
      this.prepareDrawerContent();
      this.animateDrawer(true);
    } else {
      this.animateDrawer(false);
    }
  }

  // 关闭筛选面板:写存储键置假,触发 @Watch → animateDrawer(false) → onFinish 卸载内容。
  // 底部 tab 栏的让位恢复由宿主(RootTabPage)读同一 key 自动完成,本页只管把面板收掉。
  private closeCategorySheet(): void {
    AppStorage.setOrCreate(CATEGORY_SHEET_VISIBLE_KEY, false);
  }

  // 面板登场前的准备:重读配置 + 草稿对齐当前条件 + 同步展开态 + 挂载内容。点汉堡与「分类」tab 共用。
  // 内容此刻还在屏幕下沿外(drawerProgress 仍为 0),挂载过程看不见。
  private prepareDrawerContent(): void {
    // 每次开面板都从生效条件重新拷一份草稿:上次没点确认就滑走的那些改动就此丢弃(等同「取消」)。
    this.draftQuery = cloneTopicListQuery(this.listQuery);
    this.syncDrawerAutoExpand();
    this.drawerProgress = 0;
    this.drawerMounted = true;
  }

  // 若当前看的是某个子版块,自动展开它的父版块,让选中项在树里可见。
  // 原先写在 CategoryDrawer.aboutToAppear 里,而面板是随首页一起构建的、那时还没有任何选中版块,
  // 等于从没生效过;改为按需挂载后放在这里,每次开面板判定一次,才真正起到"让选中项可见"的作用。
  private syncDrawerAutoExpand(): void {
    const selected: TopicCategory | undefined = this.listQuery.category;
    if (!selected || selected.parentCategoryId === undefined) {
      return;
    }
    const parentId: number = selected.parentCategoryId;
    if (this.drawerExpandedIds.indexOf(parentId) >= 0) {
      return;
    }
    const next: number[] = this.drawerExpandedIds.slice();
    next.push(parentId);
    this.drawerExpandedIds = next;
  }

  // 面板里点展开箭头:展开态由本页持有,这里做增删。
  private handleDrawerToggleExpand(categoryId: number): void {
    const next: number[] = this.drawerExpandedIds.slice();
    const index: number = next.indexOf(categoryId);
    if (index >= 0) {
      next.splice(index, 1);
    } else {
      next.push(categoryId);
    }
    this.drawerExpandedIds = next;
  }

  // 宿主 Context 收口。getContext(this) 已废弃,统一从 UIContext 取,免得每个调用点各写一遍 cast。
  private hostContext(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  // 面板开合动画:在 animateTo 里把 drawerProgress 推到 0/1,面板上下位移、遮罩浓淡都跟着走;
  // showSideBar 同步翻转,供遮罩点击、主体手势闸判定「面板是否已展开」。
  // 关闭动画播完才卸载面板内容——否则内容会在滑出途中凭空消失。onFinish 里以当时的 showSideBar
  // 为准而非捕获的 show:关闭动画未播完就被重新打开时,不能把刚挂上的内容又卸掉。
  private animateDrawer(show: boolean, duration: number = 220, curve: Curve = Curve.EaseOut): void {
    this.getUIContext().animateTo({
      duration: duration,
      curve: curve,
      onFinish: () => {
        if (!this.showSideBar) {
          this.drawerMounted = false;
        }
      }
    }, () => {
      this.showSideBar = show;
      this.drawerProgress = show ? 1 : 0;
    });
  }

  // 面板点「查看结果」:提交草稿、整列重载。面板收尾由调用方 onApply 接 closeCategorySheet 完成。
  // 与当前条件无差异时面板侧就不会走到这里。
  private handleApplyDraftQuery(): void {
    if (sameTopicListQuery(this.draftQuery, this.listQuery)) {
      return;
    }
    this.listQuery = cloneTopicListQuery(this.draftQuery);
    this.resetAndReload();
  }

  /**
   * 点帖子行上的分类/标签徽章 = 把它加进当前条件,等同于在面板里选中它再点「查看结果」。
   * 只改被点的那一维,其余原样保留(在「未读」里点分类,得到的是「该分类的未读」)。
   *
   * 已经在按它筛选时静默忽略:列表不会有任何变化,重发一次请求纯属浪费,
   * 弹个「已经在看了」的提示反而像是出了错。
   *
   * 保留其它维度是可证明安全的:被点的这条帖子本身就同时满足新旧两个条件,
   * 所以叠加后的列表至少包含它,不会筛出个空列表。
   */
  private handleTagClick(tag: TopicTag): void {
    if (this.listQuery.tag !== undefined && this.listQuery.tag.name === tag.name) {
      return;
    }
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.tag = tag;
    this.listQuery = next;
    // 顶栏此刻多半已随滚动收起,副行看不见,所以给一句 toast 交代刚发生了什么。
    this.showToast(`已按标签「${tag.name}」筛选`);
    this.resetAndReload();
  }

  // 徽章上写的是帖子自己的(叶子)分类,所以在看父版块时点子版块的徽章就是收窄到子版块 ——
  // 徽章写着「福利羊毛」点了却没反应,只会显得坏掉。
  private handleCategoryClick(category: TopicCategory): void {
    if (this.listQuery.category !== undefined && this.listQuery.category.id === category.id) {
      return;
    }
    const next: TopicListQuery = cloneTopicListQuery(this.listQuery);
    next.category = category;
    this.listQuery = next;
    this.showToast(`已按分类「${category.name}」筛选`);
    this.resetAndReload();
  }

  // 点了受限版块/需登录入口:关面板并提示登录(账号入口在右上角头像)。
  private handleDrawerRequireLogin(): void {
    this.closeCategorySheet();
    this.showToast('登录后可查看该版块');
  }

  // 中和所有 incoming / highlight / insert 运行态并清空提示计数(bump 各 epoch、清定时器、
  // 复位插入与高亮字段、清 incomingTopicsState)。提示条的收起方式由调用方决定：换源整列重建走
  // 瞬时归零；下拉刷新 / 关闭实时开关走动画收起。供 resetAndReload / handleManualRefresh /
  // onRealtimeTopicsEnabledChanged 三处共用。
  private clearIncomingTopicsState(): void {
    this.incomingRequestEpoch++;
    this.incomingHighlightEpoch++;
    this.incomingInsertEpoch++;
    if (this.incomingInsertTimerId >= 0) {
      clearTimeout(this.incomingInsertTimerId);
      this.incomingInsertTimerId = -1;
    }
    this.isLoadingIncoming = false;
    this.pendingIncomingRefresh = false;
    this.incomingHighlightedTopicIds = [];
    this.incomingHighlightDeadline = 0;
    this.incomingInsertActive = false;
    this.incomingInsertProgress = 1;
    this.incomingInsertingTopicIds = [];
    this.incomingInsertRevealDistance = 0;
    this.incomingTopicsState = clearHomeIncomingTopics(this.incomingTopicsState);
  }

  private resetAndReload(): void {
    this.listQueryEpoch++;
    this.pendingListRefresh = true;
    this.clearIncomingTopicsState();
    this.incomingPromptHeight = 0;
    this.incomingPromptOpacity = 0;
    this.topics = [];
    this.pinnedCount = 0;
    this.topicDataSource.reset([]);
    this.currentPage = 0;
    this.hasMore = true;
    this.loadFailed = false;
    this.showBackToTopFab = false;
    this.refreshLatestTopics();
  }

  private handleIncomingTopicsPromptClick(): void {
    this.pendingIncomingRefresh = true;
    this.runPendingIncomingRefresh();
  }

  // 实时开关翻转:关⇒中和所有 incoming 运行态并动画收起提示条(轮询由 ArkWebHost 侧停掉);
  // 开⇒无需动作,事件恢复流入后按既有逻辑自然展示提示。
  /**
   * 切站:把站点级的界面状态整批复位,再重取版块树。
   *
   * 光靠 CategoryIndex.clearCache() 不够 —— loadSiteMetadataIfNeeded 的短路条件是
   * 「this.categories 非空就不加载」,而那份 @State 里还留着旧站的版块,于是根本走不到
   * 缓存那一层。必须先把它清空。
   *
   * 筛选条件也得复位:listQuery / draftQuery 里存的是 TopicCategory 与 TopicTag 对象,
   * 那些 id 在新站上要么不存在、要么指向另一个版块,不清就会拿旧站的版块 id 去新站拉列表。
   */
  private onActiveForumChanged(): void {
    Log.i(`${LOG_TAG} active forum changed, resetting site-scoped state`);
    this.categories = [];
    this.categoryEpoch++;
    this.categoryState = 'waiting';
    this.drawerExpandedIds = [];
    this.listQuery = createDefaultTopicListQuery();
    this.draftQuery = createDefaultTopicListQuery();
    this.listQueryEpoch++;
    this.pendingListRefresh = true;
    this.clearIncomingTopicsState();
    // 列表本身由 RootTabPage 广播的会话变更去刷;这里只补版块树——它不在那条链路上。
    this.loadSiteMetadataIfNeeded();
  }

  private onRealtimeTopicsEnabledChanged(): void {
    if (!this.realtimeTopicsEnabled) {
      this.clearIncomingTopicsState();
      this.collapseIncomingTopicsPrompt();
    }
  }

  private handleMessageBusEvent(event: MessageBusEvent): void {
    // 实时开关关闭时忽略一切事件(防御性：轮询循环此时也已停，订阅仍常驻)。
    if (!this.realtimeTopicsEnabled) {
      return;
    }
    const channel: string | undefined = this.incomingTopicsChannel();
    if (channel === undefined || event.channel !== channel) {
      return;
    }
    const topicId: number | undefined = extractMessageBusTopicId(event);
    if (topicId === undefined) {
      return;
    }
    // 频道是全局的,推来的可能是任何版块的帖子;限定了版块就得按 payload 自己比一次。
    if (!incomingTopicMatchesCategory(
      this.categories, this.listQuery.category, extractMessageBusCategoryId(event))) {
      return;
    }
    // 「最新发布」按建帖时间排,比表头还老的帖子插到表头就是错位,直接丢。
    if (channel === NEW_TOPICS_CHANNEL && !this.isFresherThanListHead(extractMessageBusCreatedAt(event))) {
      Log.i(`${LOG_TAG} incoming topic dropped as stale topicId=${topicId}`);
      return;
    }
    const previousCount: number = this.incomingTopicsPromptCount();
    this.incomingTopicsState = addIncomingTopicMessage(
      this.incomingTopicsState,
      topicId,
      event.messageId === undefined ? 0 : event.messageId
    );
    if (previousCount === 0 && this.incomingTopicsPromptCount() > 0) {
      this.expandIncomingTopicsPrompt();
    }
  }

  /**
   * 当前条件下从哪个频道收实时提示,不收则回 undefined。频道必须与列表的排序键对上,否则提示条
   * 会报一堆不会出现在列表里(或位置不对)的帖子:
   *  · 「最新」    → /latest:publish_latest 推的,含新建 + 被回复顶起来的,与 bumped_at 排序一致
   *  · 「最新发布」→ /new   :publish_new 只在建帖时推一次,回复不进来,与 created_at 排序一致
   *  · 其余(热门/排行榜/未读/未读新帖)→ 不收:各有自己的算法或个人已读状态,这两个频道都对不上
   *
   * 两个频道都由长轮询脚本常驻订阅(MessageBusScriptTemplate),这里只挑当前该听哪一个 ——
   * 不按排序动态增删频道:首页一卸载(进详情页)就会退订,回来没人补订,提示条从此不涨。
   *
   * 另一条限制与频道无关:不能限定标签 —— payload 只给 tag id,而我们手上的标签常常只有名字
   * (列表接口不回 id),比不了。宁可停掉提示,也别拿名字去猜。
   * 版块维度能过:payload 带 category_id,见 incomingTopicMatchesCategory。
   */
  private incomingTopicsChannel(): string | undefined {
    if (this.listQuery.tag !== undefined) {
      return undefined;
    }
    if (this.listQuery.filter === FeedKey.LATEST) {
      return LATEST_TOPICS_CHANNEL;
    }
    return this.listQuery.filter === FeedKey.CREATED ? NEW_TOPICS_CHANNEL : undefined;
  }

  /**
   * 这条建帖时间是否新过列表表头。「最新发布」的兜底闸:/new 上万一混进一条老帖
   * (recover 之类的重新发布路径),按 created_at 直接丢掉,免得它被插到表头。
   * 两边都是 Discourse 回的 ISO8601 UTC 串(带 Z),同格式定长,按字典序比即可。
   * 拿不到时间或列表还空着一律放行:宁可多提示一条,也别静默漏掉真的新帖。
   */
  private isFresherThanListHead(createdAt: string): boolean {
    if (createdAt.length === 0 || this.topics.length === 0) {
      return true;
    }
    const head: string = this.topics[0].createdAt ?? '';
    return head.length === 0 || createdAt >= head;
  }

  private expandIncomingTopicsPrompt(): void {
    this.getUIContext().animateTo({ duration: INCOMING_PROMPT_ENTER_MS, curve: Curve.EaseOut }, () => {
      this.incomingPromptHeight = INCOMING_PROMPT_HEIGHT;
      this.incomingPromptOpacity = 1;
    });
  }

  private collapseIncomingTopicsPrompt(): void {
    this.getUIContext().animateTo({ duration: INCOMING_PROMPT_EXIT_MS, curve: Curve.EaseIn }, () => {
      this.incomingPromptHeight = 0;
      this.incomingPromptOpacity = 0;
    });
  }

  private handleManualRefresh(): void {
    // 下拉刷新代表用户主动查看最新列表。先丢弃这一刻之前的提示；刷新期间的新消息会写入新状态。
    this.clearIncomingTopicsState();
    this.collapseIncomingTopicsPrompt();
    this.refreshLatestTopics();
  }

  // 按当前条件取一页。四种 scope 组合共用一个入口,路径拼装全在 TopicListQuery 里。
  private fetchTopicPage(page: number): Promise<NetworkResult<TopicPage>> {
    return new TopicService(this.bridge).getQueryPage(this.listQuery, page);
  }

  // 当前列表条件的可读标题:版块名 → #标签名 → 过滤器名;全默认时显示应用名。
  // 顶栏已改为搜索胶囊,不再渲染此标题;现仅用于加载文案(listMessage)的插值。
  private currentFeedTitle(): string {
    const title: string = topicListPrimaryTitle(this.listQuery);
    return title.length > 0 ? title : AppConstants.APP_NAME;
  }

  // 空态副标题:只有「列表真的空着」时才该出现,加载中/失败/挑战态一律不给
  // (那几态下说「新回复出现时会回到这里」会显得像在替失败找理由)。
  private emptySubtitleForFeed(): string {
    if (this.loadFailed || this.requiresChallenge || this.isInitialLoading) {
      return '';
    }
    return emptyStateForFeed(this.listQuery.filter).subtitle;
  }


  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  private async refreshLatestTopics(audienceChange: boolean = false): Promise<boolean> {
    if (!this.pageActive) {
      return false;
    }
    // 仅 executor 就绪才能请求。冷启动仍在准备时保留软状态；看门狗结束后给失败/重试反馈，
    // 宿主稍后真就绪(hostReadyEpoch)仍会自动补拉。
    if (!this.bridge.canFetch()) {
      this.loadFailed = this.isArkWebReady;
      this.listMessage = this.loadFailed ? '连接服务器失败，请重试' : '正在连接服务器…';
      return false;
    }

    this.loadSiteMetadataIfNeeded();
    // 顺带补查会话状态:上次 current.json 被 CF 拦截时右上角可能误显示为未登录。
    if (!audienceChange) this.onSessionRecheck();

    if (this.isRefreshing || this.isLoadingMore || this.isInitialLoading || this.isLoadingIncoming) {
      return false;
    }

    this.pendingListRefresh = false;
    this.pendingSessionRefresh = false;
    const queryEpoch: number = this.listQueryEpoch;
    const requestEpoch: number = ++this.listRequestEpoch;
    const requestGuest: boolean = this.nativeGuest;
    const isFirstLoad: boolean = this.topics.length === 0;
    this.isInitialLoading = isFirstLoad;
    this.isRefreshing = !isFirstLoad;
    this.requiresChallenge = false;
    this.loadFailed = false;
    this.offerNetworkSettings = false;
    this.offerLogin = false;
    this.offerGuestWebPage = false;
    this.listMessage = `正在加载${this.currentFeedTitle()}`;
    this.footerMessage = '上拉加载更多';

    if (isFirstLoad) {
      // 计时锚点②:首页帖子列表开始拉取。与应用启动日志配对,测量冷启动到首屏拉取的耗时。
      Log.i(`${LOG_TAG} stage=firstLatestFetchStart ts=${Date.now()}`);
    }
    try {
      const result: NetworkResult<TopicPage> = await this.fetchTopicPage(0);
      if (!this.pageActive || queryEpoch !== this.listQueryEpoch || requestEpoch !== this.listRequestEpoch ||
        requestGuest !== this.nativeGuest) {
        return false;
      }
      if (result.success && result.data) {
        // 置顶在前、其余保持服务端顺序(稳定分区,理由见 TopicOrdering)。
        this.topics = partitionPinnedFirst(result.data.topics);
        this.pinnedCount = this.topicDataSource.reset(this.topics, this.pinnedCollapsed);
        this.topicListVersion++;
        this.currentPage = 0;
        this.hasMore = result.data.hasMore;
        // 空态文案按 filter 分流:在「未读」筛选下说「暂无帖子数据」等于什么都没说 ——
        // 用户要知道的是「读完了」还是「一条未读都没有」。见 emptyStateForFeed。
        this.listMessage = result.data.topics.length > 0 ? '' : emptyStateForFeed(this.listQuery.filter).title;
        this.footerMessage = this.hasMore ? '上拉加载更多' : '没有更多了';
        return true;
      }

      this.requiresChallenge = result.error?.requiresChallenge === true;
      // 文案统一由映射层给:挑战态/断网/请求环境没就绪/主站未就绪/站点限流各有各的引导,
      // 原先这里只分「盾 or 网络」两档,把「主站未就绪」也说成「检查网络」。
      const friendlyMessage: string = friendlyFailure(result, { subject: '内容', action: '加载' });
      if (this.topics.length === 0) {
        this.loadFailed = true;
        this.offerNetworkSettings = result.error?.suggestNetworkSettings === true;
        // 单独区分站点验证和普通禁止访问，保留原生重试与用户主动打开网页的选择。
        this.offerGuestWebPage = this.nativeGuest && result.error?.code === NetworkErrorCode.CHALLENGE_REQUIRED;
        this.offerLogin = result.error?.code !== NetworkErrorCode.CHALLENGE_REQUIRED &&
          (result.statusCode === 401 || result.statusCode === 403);
        this.listMessage = friendlyMessage;
        // 诊断:这块全屏"访问验证/加载失败"提示在什么情形下弹出。它只在列表为空时出现,
        // 关键要靠时间戳配合前后的既有日志(冷启动标志/前后台切换/上一笔 latest.json 是否返回空列表)还原
        // "使用中列表怎么变空的"。这里记本次失败的指纹:是 CF 拦截还是普通网络失败、状态码、错误信息。
        // 统一用 rawFailure:它带着 failureKind,排查时能直接看出是「盾/断网/主站未就绪/环境没就绪」
        // 哪一档,不必再靠 errMsg 的措辞去猜(那正是这次要消灭的做法)。
        Log.i(`${DIAG_TAG} stage=homeEmptyPromptShown isLoggedIn=${this.isLoggedIn} ${rawFailure(result)}`);
      } else {
        this.footerMessage = friendlyMessage;
      }
      return false;
    } catch (_) {
      if (this.pageActive && queryEpoch === this.listQueryEpoch && requestEpoch === this.listRequestEpoch) {
        this.loadFailed = this.topics.length === 0;
        this.listMessage = '内容加载失败，请重试';
        this.footerMessage = this.listMessage;
      }
      return false;
    } finally {
      if (requestEpoch === this.listRequestEpoch) {
        this.isRefreshing = false;
        this.isInitialLoading = false;
        this.runPendingSessionRefresh();
        this.runPendingIncomingRefresh();
      }
    }
  }

  private async loadMoreTopics(): Promise<void> {
    if (!this.pageActive) {
      return;
    }
    // 门卫与 refreshLatestTopics 保持一致:看 bridge.canFetch()(executor 已挂)而非 UI 解锁标志
    // isArkWebReady。看门狗/失败路径会把 isArkWebReady 置真但 executor 仍为空,此时照发请求必被跳过。
    if (!this.bridge.canFetch()) {
      this.footerMessage = '正在准备请求环境';
      return;
    }

    this.loadSiteMetadataIfNeeded();

    if (this.isRefreshing || this.isInitialLoading || this.isLoadingMore || this.isLoadingIncoming ||
      !this.hasMore || this.topics.length === 0) {
      return;
    }

    this.isLoadingMore = true;
    this.requiresChallenge = false;
    this.footerMessage = '正在加载更多';

    const queryEpoch: number = this.listQueryEpoch;
    const requestEpoch: number = ++this.listRequestEpoch;
    const nextPage: number = this.currentPage + 1;
    try {
      const result: NetworkResult<TopicPage> = await this.fetchTopicPage(nextPage);
      if (!this.pageActive || queryEpoch !== this.listQueryEpoch || requestEpoch !== this.listRequestEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.topicDataSource.appendUnique(result.data.topics);
        this.topics = this.topicDataSource.getAll();
        this.currentPage = nextPage;
        this.hasMore = result.data.hasMore && result.data.topics.length > 0;
        this.footerMessage = this.hasMore ? '上拉加载更多' : '没有更多了';
        return;
      }

      this.requiresChallenge = result.error?.requiresChallenge === true;
      // 与首次加载同款:界面只拿映射层给的用户语言,桥层「ArkWeb 请求超时。」这类原文只进日志。
      this.footerMessage = friendlyFailure(result, { subject: '内容', action: '加载' });
      Log.i(`${LOG_TAG} load more failed ${rawFailure(result)}`);
    } catch (_) {
      if (this.pageActive && queryEpoch === this.listQueryEpoch && requestEpoch === this.listRequestEpoch) {
        this.footerMessage = '内容加载失败，请重试';
      }
    } finally {
      if (requestEpoch === this.listRequestEpoch) {
        this.isLoadingMore = false;
        this.runPendingSessionRefresh();
        this.runPendingIncomingRefresh();
      }
    }
  }

  private handleSessionChanged(version: number): void {
    if (version <= this.handledSessionVersion) {
      return;
    }

    this.handledSessionVersion = version;
    if (this.unsubscribeAudience) return;
    this.listQueryEpoch++;
    this.clearIncomingTopicsState();
    Log.i(`${LOG_TAG} session changed version=${version}, refresh latest topics`);
    this.footerMessage = '会话已更新，正在刷新';
    if (!this.bridge.canFetch() || this.isRefreshing || this.isLoadingMore || this.isInitialLoading ||
      this.isLoadingIncoming) {
      this.pendingSessionRefresh = true;
      Log.i(`${LOG_TAG} session refresh queued version=${version}`);
      return;
    }
    this.refreshLatestTopics();
  }

  private runPendingSessionRefresh(): void {
    if (!this.pageActive || (!this.pendingSessionRefresh && !this.pendingListRefresh) || !this.bridge.canFetch() ||
      this.isRefreshing || this.isLoadingMore || this.isInitialLoading || this.isLoadingIncoming) {
      return;
    }
    this.pendingSessionRefresh = false;
    Log.i(`${LOG_TAG} run queued session refresh`);
    this.refreshLatestTopics();
  }

  private runPendingIncomingRefresh(): void {
    if (!this.pageActive || !this.pendingIncomingRefresh || !this.bridge.canFetch() || this.isRefreshing ||
      this.isLoadingMore || this.isInitialLoading || this.isLoadingIncoming) {
      return;
    }
    const snapshot: HomeIncomingTopicsState = snapshotHomeIncomingTopics(this.incomingTopicsState);
    if (snapshot.topicIds.length === 0) {
      this.pendingIncomingRefresh = false;
      return;
    }
    this.pendingIncomingRefresh = false;
    this.loadIncomingTopics(snapshot);
  }

  private async loadIncomingTopics(snapshot: HomeIncomingTopicsState): Promise<void> {
    this.isLoadingIncoming = true;
    const requestEpoch: number = ++this.incomingRequestEpoch;
    Log.i(`${LOG_TAG} incoming topics fetch started count=${snapshot.topicIds.length}`);
    // 「最新发布」按建帖时间排,补拉这一批也得按同一个键排,否则插到表头后批内顺序是乱的。
    const result: NetworkResult<Topic[]> =
      await new TopicService(this.bridge)
        .getLatestTopicsByIds(snapshot.topicIds, this.listQuery.filter === FeedKey.CREATED);
    if (requestEpoch !== this.incomingRequestEpoch) {
      return;
    }

    if (result.success && result.data) {
      const incomingTopics: Topic[] = result.data;
      if (incomingTopics.length === 0) {
        this.isLoadingIncoming = false;
        Log.i(`${LOG_TAG} incoming topics fetch returned empty requested=${snapshot.topicIds.length}`);
        this.showToast('暂未获取到新话题，请稍后重试');
        this.runPendingSessionRefresh();
        return;
      }
      this.stageIncomingTopicsInsert(snapshot, incomingTopics);
      return;
    }

    this.isLoadingIncoming = false;
    Log.i(`${LOG_TAG} incoming topics fetch failed status=${result.statusCode} ` +
      `error=${result.error?.message ?? ''}`);
    this.showToast('加载新话题失败，请重试');
    this.runPendingSessionRefresh();
  }

  private stageIncomingTopicsInsert(snapshot: HomeIncomingTopicsState, incomingTopics: Topic[]): void {
    const insertTopicIds: number[] = [];
    for (let index: number = 0; index < incomingTopics.length; index++) {
      if (insertTopicIds.indexOf(incomingTopics[index].id) < 0) {
        insertTopicIds.push(incomingTopics[index].id);
      }
    }
    const insertEpoch: number = ++this.incomingInsertEpoch;
    this.incomingInsertingTopicIds = insertTopicIds;
    this.incomingInsertMeasuredIds = [];
    this.incomingInsertMeasuredHeight = 0;
    this.incomingInsertPlayed = false;
    // 兜底距离先按条数估算；下一帧起播前若测到真实高度会替换它，两种情况都不跳。
    this.incomingInsertRevealDistance = insertTopicIds.length * INCOMING_INSERT_ROW_ESTIMATE;
    this.incomingInsertActive = true;
    this.incomingInsertProgress = 0;
    this.topicDataSource.prependOrReplace(incomingTopics);
    this.pinnedCount = this.topicDataSource.pinnedCount();
    this.topics = this.topicDataSource.getAll();

    // 先让“新布局 + 负偏移”完整落一帧，下一帧再收提示并归零偏移，方向才稳定为向下。
    this.getUIContext().postFrameCallback(new NextFrameTask(() => {
      if (insertEpoch !== this.incomingInsertEpoch) {
        return;
      }
      this.playIncomingTopicsInsert(snapshot, incomingTopics, insertEpoch);
    }));
  }

  private playIncomingTopicsInsert(
    snapshot: HomeIncomingTopicsState,
    incomingTopics: Topic[],
    insertEpoch: number
  ): void {
    // 冻结揭示距离：起播后再来的测量回调不得改值，否则动画中途会瞬移。
    this.incomingInsertPlayed = true;
    this.getUIContext().animateTo({ duration: INCOMING_INSERT_MS, curve: Curve.EaseOut }, () => {
      this.incomingInsertProgress = 1;
      this.incomingTopicsState = removeIncomingTopicsSnapshot(this.incomingTopicsState, snapshot);
      if (this.incomingTopicsPromptCount() === 0) {
        this.incomingPromptHeight = 0;
        this.incomingPromptOpacity = 0;
      }
    });
    this.incomingInsertTimerId = setTimeout(() => {
      if (insertEpoch !== this.incomingInsertEpoch) {
        return;
      }
      this.incomingInsertTimerId = -1;
      this.startIncomingHighlight(incomingTopics);
      this.incomingInsertActive = false;
      this.incomingInsertingTopicIds = [];
      this.incomingInsertRevealDistance = 0;
      this.isLoadingIncoming = false;
      Log.i(`${LOG_TAG} incoming topics fetch completed requested=${snapshot.topicIds.length} ` +
        `received=${incomingTopics.length} remaining=${this.incomingTopicsPromptCount()}`);
      this.runPendingSessionRefresh();
      this.runPendingIncomingRefresh();
    }, INCOMING_INSERT_MS);
  }

  // 新增行 onAreaChange 上报自身高度。累计到全部到齐即用实测总高度覆盖兜底估算，让旧行整块下滑不留缝。
  private handleIncomingInsertMeasured(topicId: number, height: number): void {
    if (!this.incomingInsertActive || this.incomingInsertPlayed) {
      return;
    }
    if (this.incomingInsertingTopicIds.indexOf(topicId) < 0) {
      return;
    }
    if (this.incomingInsertMeasuredIds.indexOf(topicId) >= 0) {
      return;
    }
    const measured: number = Number(height);
    if (!(measured > 0)) {
      return;
    }
    this.incomingInsertMeasuredIds.push(topicId);
    this.incomingInsertMeasuredHeight += measured;
    if (this.incomingInsertMeasuredIds.length >= this.incomingInsertingTopicIds.length) {
      this.incomingInsertRevealDistance = this.incomingInsertMeasuredHeight;
    }
  }

  private startIncomingHighlight(topics: Topic[]): void {
    const topicIds: number[] = [];
    for (let index: number = 0; index < topics.length; index++) {
      if (topicIds.indexOf(topics[index].id) < 0) {
        topicIds.push(topics[index].id);
      }
    }
    if (topicIds.length === 0) {
      return;
    }

    const highlightEpoch: number = ++this.incomingHighlightEpoch;
    this.incomingHighlightedTopicIds = topicIds;
    this.incomingHighlightDeadline = Date.now() + INCOMING_HIGHLIGHT_MS;
    setTimeout(() => {
      if (highlightEpoch !== this.incomingHighlightEpoch) {
        return;
      }
      this.incomingHighlightedTopicIds = [];
      this.incomingHighlightDeadline = 0;
    }, INCOMING_HIGHLIGHT_MS);
  }

  private incomingTopicHighlightDeadline(topicId: number): number {
    return this.incomingHighlightedTopicIds.indexOf(topicId) >= 0 ? this.incomingHighlightDeadline : 0;
  }

  private incomingTopicRenderToken(topicId: number): string {
    if (this.incomingInsertingTopicIds.indexOf(topicId) >= 0) {
      return `insert_${this.incomingInsertEpoch}`;
    }
    return `highlight_${this.incomingTopicHighlightDeadline(topicId)}`;
  }

  private handleTopicReadStateChanged(state: TopicReadState): void {
    for (let index: number = 0; index < this.topics.length; index++) {
      const topic: Topic = this.topics[index];
      if (topic.id === state.topicId) {
        // @Observed 实例赋值 → 对应 TopicListItem(@ObjectLink)精准重渲染。
        topic.unseen = state.unseen;
        topic.unreadPosts = state.unreadPosts;
        // 同步已读水位(最高楼 − 剩余未读):再点未读徽标时跳转目标才是最新的第一条未读楼。
        if (topic.highestPostNumber !== undefined && topic.highestPostNumber > 0) {
          topic.lastReadPostNumber = Math.max(0, topic.highestPostNumber - state.unreadPosts);
        }
        Log.i(`${LOG_TAG} topic read state synced topicId=${state.topicId} unreadPosts=${state.unreadPosts}`);
        return;
      }
    }
  }

  // 详情页改完主题元数据后,把列表那一行就地更新(标题 / 分类徽章 / 标签)。
  // 只改命中的那一条,@Observed 实例赋值 → 对应 TopicListItem(@ObjectLink)精准重渲染。
  private handleTopicMetadataChanged(event: TopicMetadataChanged): void {
    for (let index: number = 0; index < this.topics.length; index++) {
      const topic: Topic = this.topics[index];
      if (topic.id !== event.topicId) {
        continue;
      }
      topic.title = event.title;
      // undefined = 本次没改这一项,保持原值(别把「没改」当成「清空」)。
      if (event.categoryId !== undefined) {
        topic.categoryId = event.categoryId;
      }
      if (event.tags !== undefined) {
        topic.tags = event.tags;
      }
      Log.i(`${LOG_TAG} topic metadata synced topicId=${event.topicId}`);
      return;
    }
  }

  // 点未读徽标:目标楼 = 已读水位 + 1(封顶最高楼)。字段缺失(匿名/异常数据)退化为普通打开。
  private handleUnreadBadgeClick(topic: Topic): void {
    topic.unseen = false;
    const lastRead: number = topic.lastReadPostNumber ?? 0;
    if (lastRead <= 0) {
      this.onTopicClick(topic);
      return;
    }
    let target: number = lastRead + 1;
    const highest: number = topic.highestPostNumber ?? 0;
    if (highest > 0 && target > highest) {
      target = highest;
    }
    this.onOpenTopicAtPost(topic, target);
  }

  private handleArkWebReadyChanged(): void {
    if (this.isArkWebReady && this.topics.length === 0) {
      this.loadSiteMetadataIfNeeded();
      this.refreshLatestTopics();
    }
    this.checkVersionAnnouncement();
  }

  // 宿主真就绪(executor 已挂):若列表此刻还空/还停在失败态,补拉一次。
  // 这是冷启动越过看门狗场景的自愈点——失败路径先画了「加载失败」,真就绪后由此自动重拉,
  // 无需用户手点重试。列表已有数据则不打扰。refreshLatestTopics 自带在途去重,重复触发无副作用。
  private handleHostReadyEpoch(): void {
    if (this.hostReadyEpoch <= 0 || this.audienceRefreshQueued) {
      return;
    }
    this.loadSiteMetadataIfNeeded();
    if (this.pendingSessionRefresh) {
      this.runPendingSessionRefresh();
    } else if (!this.unsubscribeAudience && (this.topics.length === 0 || this.loadFailed)) {
      this.refreshLatestTopics();
    }
    this.runPendingIncomingRefresh();
    this.checkVersionAnnouncement();
  }

  // 首页就绪后扫版本公告帖,一趟拿两件事:本版更新内容([v当前code] 那楼)、有没有更高版本可升级。
  // 冷启动只查一次;桥是父组件注入的 @Prop,服务必须在此惰性创建(字段初始化器会捕获空壳默认 bridge)。
  private async checkVersionAnnouncement(): Promise<void> {
    Log.i(`${ANNOUNCE_DIAG} 触发检查 isArkWebReady=${this.isArkWebReady} 本次挂载已查过=${this.announceChecked}`);
    if (this.announceChecked || !this.isArkWebReady) {
      return;
    }
    this.announceChecked = true;

    const versionCode: number = this.readVersionCode();
    Log.i(`${ANNOUNCE_DIAG} 当前 versionCode=${versionCode} ALWAYS_SHOW=${ANNOUNCE_ALWAYS_SHOW}`);
    if (versionCode <= 0) {
      Log.w(`${ANNOUNCE_DIAG} versionCode 读取失败,跳过`);
      return;
    }
    // 本版公告已弹过、且不是来找新版本的,才能整趟跳过——新版本检查每次冷启动都要做,
    // 否则装着旧包的用户永远收不到升级提示。
    const currentPending: boolean = ANNOUNCE_ALWAYS_SHOW || !this.announceAlreadyShown(versionCode);

    const service: VersionAnnouncementService = new VersionAnnouncementService(this.bridge);
    const scan: AnnouncementScanResult = await service.scan(versionCode);

    // 新版本提示优先:两个弹层不能同时上,而"有新版可升级"比"本版更新了啥"更该先看到。
    // 不做持久化去重——只要还没升级,每次冷启动都提醒一次(本方法自带的 announceChecked 保证
    // 一次启动内只弹一次,下拉刷新/切源不会重复)。升上去后 newer 自然为 null,提醒随之消失。
    const newer: VersionAnnouncement | null = scan.newer;
    if (newer) {
      Log.i(`${ANNOUNCE_DIAG} 弹出新版本提示 v${newer.versionCode} 楼号=${newer.postNumber}`);
      this.announceTitle = '发现新版本';
      this.announceCooked = newer.cookedHtml;
      this.announceJumpTopicId = newer.topicId;
      this.announceJumpPost = newer.postNumber;
      this.announceVisible = true;
      // 本版公告的已弹标记这次不写:下次冷启动补弹,不会被升级提示吞掉。
      return;
    }

    if (!currentPending) {
      Log.i(`${ANNOUNCE_DIAG} 该版本已弹过且无新版本,跳过(改 ALWAYS_SHOW=true 可强制弹)`);
      return;
    }
    const announcement: VersionAnnouncement | null = scan.current;
    if (!announcement) {
      Log.i(`${ANNOUNCE_DIAG} 无匹配公告,不弹窗`);
      return;
    }
    Log.i(`${ANNOUNCE_DIAG} 弹出公告 楼号=${announcement.postNumber}`);
    this.announceTitle = '本次更新';
    this.announceCooked = announcement.cookedHtml;
    this.announceJumpPost = 0;
    this.announceVisible = true;
    if (!ANNOUNCE_ALWAYS_SHOW) {
      this.markAnnounceShown(versionCode);
    }
  }

  // 新版本提示里的按钮:关掉弹层,跳到公告帖对应楼层看完整更新内容。
  private openAnnouncePost(): void {
    const topicId: number = this.announceJumpTopicId;
    const postNumber: number = this.announceJumpPost;
    if (topicId <= 0 || postNumber <= 0) {
      return;
    }
    this.announceVisible = false;
    this.onOpenTopicById(topicId, postNumber);
  }

  private readVersionCode(): number {
    try {
      const info: bundleManager.BundleInfo =
        bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      // 调试偏移,上线值为 0(见常量注释)。
      return info.versionCode - ANNOUNCE_DEBUG_VERSION_OFFSET;
    } catch (error) {
      Log.w(`${LOG_TAG} 读取 versionCode 失败: ${JSON.stringify(error)}`);
      return 0;
    }
  }

  private announceAlreadyShown(versionCode: number): boolean {
    try {
      const store: preferences.Preferences =
        preferences.getPreferencesSync(this.hostContext(), { name: ANNOUNCE_PREFS_NAME });
      return (store.getSync(ANNOUNCE_SHOWN_CODE_KEY, 0) as number) === versionCode;
    } catch (error) {
      return false;
    }
  }

  private markAnnounceShown(versionCode: number): void {
    try {
      const store: preferences.Preferences =
        preferences.getPreferencesSync(this.hostContext(), { name: ANNOUNCE_PREFS_NAME });
      store.putSync(ANNOUNCE_SHOWN_CODE_KEY, versionCode);
      store.flush();
    } catch (error) {
      Log.w(`${LOG_TAG} 记录已弹版本失败: ${JSON.stringify(error)}`);
    }
  }


  private syncSessionVersion(): void {
    this.handleSessionChanged(SessionEventBus.getCurrentVersion());
  }

  private retryCategories(): void {
    if (this.isHostConnecting) {
      return;
    }
    if (this.hostLoadFailed || !this.bridge.canFetch()) {
      this.onRetryConnection();
      return;
    }
    this.loadSiteMetadataIfNeeded();
  }

  private async loadSiteMetadataIfNeeded(): Promise<void> {
    if (this.categoryState === 'loading' || this.categoryState === 'ready') {
      return;
    }
    if (!this.isArkWebReady || !this.bridge.canFetch()) {
      this.categoryState = this.isArkWebReady ? 'failed' : 'waiting';
      return;
    }
    const epoch: number = this.categoryEpoch;
    this.categoryState = 'loading';
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge, true, false, LOG_TAG);
    if (epoch !== this.categoryEpoch) {
      return;
    }
    if (loaded !== null) {
      this.categories = loaded;
      this.categoryState = 'ready';
    } else {
      this.categoryState = 'failed';
    }
  }

}

