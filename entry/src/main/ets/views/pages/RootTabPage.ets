import { buildUserSectionPath } from '../../navigation/UserSectionRoute';
import { Log } from '../../services/logging/Log';
import { AppConstants } from '../../common/constants/AppConstants';
import { APP_IS_WIDE_STORAGE_KEY, APP_SPLIT_NAV_BAR_WIDTH_STORAGE_KEY, BreakpointManager,
  SPLIT_NAV_BAR_MAX_WIDTH } from '../../common/utils/BreakpointManager';
import { ActivityRouteParam, AppRouteName, BadgesRouteParam, BookmarksRouteParam, buildActivityRouteParam, buildBadgesRouteParam, buildBookmarksRouteParam, buildDraftsRouteParam, buildDohSettingsRouteParam, buildMuteSettingsRouteParam, isMuteSettingsRouteParam, MuteSettingsRouteParam, buildFollowingFeedRouteParam, isFollowingFeedRouteParam, FollowingFeedRouteParam, buildStorageSettingsRouteParam, buildPmComposeRouteParam, isPmComposeRouteParam, PmComposeRouteParam, buildPushSettingsRouteParam, buildNetworkSettingsRouteParam, buildDiagnosticsSettingsRouteParam, buildReadingFontSizeSettingsRouteParam,
  buildTopicListStyleSettingsRouteParam, buildLevelProgressRouteParam, buildCategoriesRouteParam, buildNotificationsRouteParam, buildProfileEditRouteParam, buildProfileRouteParam, buildReadTopicsRouteParam, buildSettingsRouteParam, buildSolvedRouteParam, buildTopicDetailRouteParam, buildTopicDetailDraftRouteParam, buildTopicDetailEditDraftRouteParam, buildUserHistoryRouteParam, buildUserProfileRouteParam, isActivityRouteParam, isBadgesRouteParam, isBookmarksRouteParam, isDraftsRouteParam, DraftsRouteParam, isProfileEditRouteParam, isSolvedRouteParam, isTopicDetailRouteParam, isUserHistoryRouteParam, isUserProfileRouteParam, CategoriesRouteParam, LevelProgressRouteParam, NotificationsRouteParam, ProfileEditRouteParam, ProfileRouteParam, SolvedRouteParam, TopicDetailRouteParam, UserHistoryRouteParam, UserProfileRouteParam, FollowListRouteParam, buildFollowListRouteParam, isFollowListRouteParam, ChatRouteParam, buildChatRouteParam, isChatRouteParam } from '../../navigation/AppRoutes';
import { LinkRouter, LinkTarget, LinkTargetKind } from '../../services/content/LinkRouter';
import { DownloadService } from '../../services/content/DownloadService';
import { DownloadEventBus, DownloadResult } from '../../services/content/DownloadEventBus';
import { common } from '@kit.AbilityKit';
import { connection } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import window from '@ohos.window';
import { APP_IS_DARK_STORAGE_KEY } from '../../common/theme/ThemeManager';
import { ImmersiveWindow } from '../../common/utils/ImmersiveWindow';
import { Topic, TopicCategory, TopicTag } from '../../models/Topic';
import { TopicListQuery, createDefaultTopicListQuery } from '../../services/topic/TopicListQuery';
import { SidebarTag, User } from '../../models/User';
import { ChallengeEventBus, ChallengeRequiredEvent } from '../../services/challenge/ChallengeEventBus';
import { ChallengeRecoveryCoordinator } from '../../services/challenge/ChallengeRecoveryCoordinator';
import { ChallengeRecoveryEventBus } from '../../services/challenge/ChallengeRecoveryEventBus';
import { AuthService, SessionProbe } from '../../services/auth/AuthService';
import { SessionVerdict, nextAnonymousStrikes, shouldApplyAnonymous } from '../../services/auth/SessionVerdict';
import { NotificationService } from '../../services/notification/NotificationService';
import { NotificationEventBus } from '../../services/notification/NotificationEventBus';
import { HarmonyPushTokenProvider } from '../../services/push/HarmonyPushTokenProvider';
import { PushNotificationPermissionResult, PushNotificationPermissionService } from '../../services/push/PushNotificationPermissionService';
import { HttpPushRelayClient } from '../../services/push/PushRelayClient';
import { PushRegistrationResult, PushRelayRegistration, PushRelayUser, PushStatusResult, PushSubscriptionService } from '../../services/push/PushSubscriptionService';
import { PushSubscriptionStore, StoredPushSubscription } from '../../services/push/PushSubscriptionStore';
import { describePushNotificationRoute, PushNotificationRoute } from '../../services/push/PushNotificationNavigation';
import { PushNotificationNavigationEventBus } from '../../services/push/PushNotificationNavigationEventBus';
import { PushTokenUpdateEventBus } from '../../services/push/PushTokenUpdateEventBus';
import { isPushRelayConfigured, PushRelayConfig, resolvePushRelayConfig } from '../../services/push/PushRelayConfig';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { NativeForumClient } from '../../services/network/NativeForumClient';
import { NativeGuestPolicy } from '../../services/session/NativeGuestPolicy';
import { AvatarImageCache } from '../../services/network/AvatarImageCache';
import { ContentImageCache } from '../../services/network/ContentImageCache';
import { DohManager } from '../../services/network/DohManager';
import { DohProfiles, DohResolveMode } from '../../services/network/DohProfiles';
import { NetworkResult, NetworkErrorCode, ChallengeState } from '../../services/network/NetworkTypes';
import { AppStateEventBus } from '../../services/session/AppStateEventBus';
import { IdentitySnapshotData, identitySnapshotKey, parseIdentity, serializeIdentity } from '../../services/session/IdentitySnapshot';
import { AuthTokenStore } from '../../services/session/AuthTokenStore';
import { AppSettingsStore } from '../../common/prefs/AppSettingsStore';
import { SessionEventBus, SessionRejectedEvent } from '../../services/session/SessionEventBus';
import { CurrentUserEventBus } from '../../services/session/CurrentUserEventBus';
import { LoginGate } from '../../services/session/LoginGate';
import { WebSessionManager, AUTH_COOKIE_NAME } from '../../services/web/WebSessionManager';
import { CookiePresence } from '../../services/web/CookieProbe';
import { ArkWebHost } from '../components/ArkWebHost';
import { ImageViewer, ViewerImage } from '../components/ImageViewer';
import { SearchFlow } from '../components/SearchFlow';
import { ensureFaIconsLoaded } from '../components/FaIcon';
import { ensureTagIconsLoaded } from '../components/TagIconRegistry';
import { CfChallengePage } from './CfChallengePage';
import { HomePage } from './HomePage';
import { LoginPage } from './LoginPage';
import { CategoriesHostState, CategoriesPage } from './CategoriesPage';
import { MessageCenterPage, MessageCenterHostState } from './MessageCenterPage';
import { ProfilePage } from './ProfilePage';
import { SettingsPage } from './SettingsPage';
import { DohSettingsPage } from './DohSettingsPage';
import { MuteSettingsPage } from './MuteSettingsPage';
import { FollowingFeedPage } from './FollowingFeedPage';
import { StorageSettingsPage } from './StorageSettingsPage';
import { PrivateMessageComposePage } from './PrivateMessageComposePage';
import { PushSettingsPage } from './PushSettingsPage';
import { PublicReaderPage } from './PublicReaderPage';
import { NetworkSettingsPage } from './NetworkSettingsPage';
import { TopicListStyleSettingsPage } from './TopicListStyleSettingsPage';
import { ReadingFontSizeSettingsPage } from './ReadingFontSizeSettingsPage';
import { DiagnosticsSettingsPage } from './DiagnosticsSettingsPage';
import { CurrentSite } from '../../services/site/CurrentSite';
import { EmojiCatalogService } from '../../services/content/EmojiCatalogService';
import { SiteSwitchCoordinator } from '../../services/site/SiteSwitchCoordinator';
import { LevelProgressPage } from './LevelProgressPage';
import { ProfileEditPage } from './ProfileEditPage';
import { LdcCreditPage } from './LdcCreditPage';
import { RedEnvelopePage } from './RedEnvelopePage';
import { CreditHistoryPage } from './CreditHistoryPage';
import { RedEnvelopeLink } from '../../services/credit/RedEnvelopeLink';
import { buildRedEnvelopeRouteParam, isRedEnvelopeRouteParam, RedEnvelopeRouteParam } from '../../navigation/AppRoutes';
import { buildLdcCreditRouteParam, isLdcCreditRouteParam, LdcCreditRouteParam } from '../../navigation/AppRoutes';
import { BookmarksPage } from './BookmarksPage';
import { DraftsPage } from './DraftsPage';
import { ActivityListPage } from './ActivityListPage';
import { ReadTopicsPage } from './ReadTopicsPage';
import { BadgesPage } from './BadgesPage';
import { UserProfilePage } from './UserProfilePage';
import { SolvedPostsPage } from './SolvedPostsPage';
import { UserHistoryListPage } from './UserHistoryListPage';
import { FollowersListPage } from './FollowersListPage';
import { ChatPage } from './ChatPage';
import { TopicDetailPage } from './TopicDetailPage';
import { QUICK_ACTION_COMPOSE, QUICK_ACTION_NOTIFICATIONS, QUICK_ACTION_SEARCH, quickActionOfToken } from '../../services/quickaction/QuickAction';
import { bumpTick, COMPOSER_OVERLAY_BACK_TICK_KEY, COMPOSER_OVERLAY_VISIBLE_KEY, DRAFTS_COMPOSER_BACK_TICK_KEY,
  DRAFTS_COMPOSER_VISIBLE_KEY, DRAFTS_REFRESH_TICK_KEY, IMAGE_VIEWER_BACK_TICK_KEY, IMAGE_VIEWER_VISIBLE_KEY,
  HOME_COMPOSE_CATEGORY_ID_KEY, HOME_COMPOSER_REQUEST_KEY, HOME_COMPOSER_VISIBLE_KEY, HOME_PENDING_SCOPE_TICK_KEY,
  PROFILE_DRAFT_COUNT_KEY, PROFILE_PM_BACK_TICK_KEY, PROFILE_PM_VISIBLE_KEY,
  PROFILE_SCROLL_TOP_TICK_KEY,
  QUICK_ACTION_KEY, SEARCH_OVERLAY_BACK_TICK_KEY, SEARCH_OVERLAY_VISIBLE_KEY, SETTINGS_DOH_TICK,
  CATEGORIES_HOST_TICK, CATEGORIES_SCROLL_TOP_TICK_KEY, CATEGORY_SHEET_VISIBLE_KEY, MESSAGE_CENTER_HOST_TICK } from '../../common/constants/StorageKeys';
import { DraftEventBus } from '../../services/draft/DraftEventBus';
import { WebAddress } from '../../services/content/WebAddress';
import { buildWebRouteParam, isWebRouteParam, WebRouteParam } from '../../navigation/AppRoutes';
import { WebDestination } from './WebViewPage';
import { showToast as promptToast } from '../../common/utils/Toast';
import { PushCoordinator } from '../../services/push/PushCoordinator';
import { SCRIM } from '../../common/theme/Palette';
import { MessageCutoutCapsule } from '../components/MessageCutoutCapsule';
import { BottomTabBar, BottomTabId } from '../components/BottomTabBar';

const LOG_TAG: string = '[ArkDO][Root]';
const DIAG_TAG: string = '[ARKDO_CF_DIAG]';
// 会话看门狗:误判成匿名后靠它低速自愈(而不是等用户重启)。周期风格对齐 NotificationService,
// 且与之互斥(它在前台跑着就不另起),避免同一接口叠加成双倍轮询。
const SESSION_WATCHDOG_BASE_MS: number = 300000;
// 第一振为「404 待确认」时,立刻补一次复探的延迟:404 已不再一次即清(见 SessionVerdict),
// 若等看门狗(5 分钟)才第二振,真登出会被拖很久;这里 1.5 秒后复探,真登出仍是秒级落地。
const SESSION_CONFIRM_DELAY_MS: number = 1500;
// 登录期间跟进备份的间隔:服务端会轮换 `_t`,只在"检查成功"那一刻备份会很快过期
// (真机实测:14:14 的备份到 15:12 冷启动写回时服务端已不认)。这个定时器**只读 jar + 写本机密钥库**,
// 不发任何网络请求,所以不会给 CF 添乱。备份/恢复/判死标记的规则见 services/session/AuthTokenStore。
const AUTH_STASH_INTERVAL_MS: number = 30000;
const SESSION_WATCHDOG_JITTER_RATIO: number = 0.2;
// 网络恢复触发宿主重载的冷却窗口:地铁出隧道等场景网络会短时间内反复抖动/多次上报,
// 冷却避免每次抖动都重载一次宿主(重载较重)。只在宿主此前确实加载失败时才会触发。
const NET_RECOVERY_RELOAD_COOLDOWN_MS: number = 15000;
// 切网后的会话复查去抖:网络事件会在切换瞬间连发多次,等链路稳定再探,避免探到半通状态。
const NET_SESSION_RECHECK_DEBOUNCE_MS: number = 3000;
// ===== 首页左滑跟手拉出个人中心 =====
// 松手判定阈值:滑过屏宽这个比例即补完,否则回弹。
const SWIPE_COMMIT_RATIO: number = 0.4;
// 松手判定阈值:横向甩速(vp/s)超过即直接补完,不看距离。
const SWIPE_COMMIT_VELOCITY: number = 800;
// ↓↓↓ 手感就调这三个:补完时长、回弹时长、收尾曲线。 ↓↓↓
const SWIPE_COMMIT_MS: number = 280;
const SWIPE_REBOUND_MS: number = 220;
const SWIPE_SETTLE_CURVE: Curve = Curve.Friction;
// 首页视差(对齐系统默认转场的观感):个人中心滑到底时,首页左移自身宽度的这个比例。
// 与个人中心的位移共用同一个 progress,天然同步。0 即关掉视差。
const SWIPE_PARALLAX_RATIO: number = 0.25;
enum RootSheet {
  NONE = 0,
  LOGIN = 1,
  CHALLENGE = 2
}

@Component
export struct RootTabPage {
  // 单一 bindSheet:同一组件链多个 bindSheet 只有最后一个生效,会导致登录 sheet 不显示。
  @State private isSheetVisible: boolean = false;
  @State private activeSheet: RootSheet = RootSheet.NONE;
  // 宽屏标志(平板横屏 / 大屏):驱动 Navigation 双栏 Split;手机、平板竖屏恒为 false 走单栏 Stack。
  // @Watch 在宽<->窄切换(旋转)时同步右栏空占位:进宽屏且空栈时垫占位,回窄屏时移除占位。
  @StorageProp(APP_IS_WIDE_STORAGE_KEY) @Watch('onWideChanged') private appIsWide: boolean = false;
  // 双栏左列表栏宽度(vp)。与 appIsWide 同源:BreakpointManager.applySize 按窗口宽度 + 折叠状态
  // 算好写进 AppStorage,这里只读。首帧尺寸还没进来时是 init 播种的上限值,避免闪一下窄栏。
  @StorageProp(APP_SPLIT_NAV_BAR_WIDTH_STORAGE_KEY) private splitNavBarWidth: number = SPLIT_NAV_BAR_MAX_WIDTH;
  // 图片浏览器提到根级渲染:双栏下必须盖满整窗(否则只占右详情栏),旋转时随根 Stack 重排。
  // 由详情页经 onOpenImages 回调冒泡上来触发,统一在这里开关。
  @State private showImageViewer: boolean = false;
  @State private viewerImages: ViewerImage[] = [];
  @State private viewerStartIndex: number = 0;
  // 底部飞书式导航栏:「栈顶是否一级 tab」信号。仅四个一级 tab 在栈顶时为 true,
  // 由 Navigation interception 的 didShow 按栈顶路由名驱动,切 tab 复用既有 pushPath。
  // 真正的「显示/隐藏」在 build() 里即时合成:本信号 && !宽屏 && !全屏浮层(搜索/图片)
  // && !左滑手势——避免用单一陈旧布尔(宽屏旋转、浮层开关、左滑中途都无法准确反应)。
  @State private showBottomTab: boolean = true;
  @State private bottomTabIndex: number = BottomTabId.HOME;
  @State private homeTopRequest: number = 0;
  // 已注入 interception(避免重复设置)。
  private bottomTabInterceptionSet: boolean = false;
  // 首页分类筛选底部面板可见态镜像:面板打开期间底部 tab 栏让位(逻辑见 build() 合成条件)。
  @StorageProp(CATEGORY_SHEET_VISIBLE_KEY) private categorySheetVisible: boolean = false;
  // 长按图标的快捷入口令牌(EntryAbility 写入)。@Watch 管热启动(onNewWant),aboutToAppear
  // 管冷启动(此刻令牌已写好但 watch 不会为初值触发) —— 两条路都走同一个认领方法,幂等靠
  // "先清令牌再执行"保证。
  @StorageProp(QUICK_ACTION_KEY) @Watch('consumeQuickAction') private quickActionToken: string = '';
  // 预览返回键信号:Index @Entry 拦截后 bump,经 @Param 透传给 ImageViewer(翻回上一张/首图关闭)。
  @StorageProp(IMAGE_VIEWER_BACK_TICK_KEY) private viewerBackTick: number = 0;
  // 主窗口引用:图片预览期间隐藏/恢复状态栏用(打开时获取,关闭后释放)。
  // 窗口常驻全屏布局(ImmersiveWindow):状态栏避让下沉到各页面的顶层内容容器
  // (padding 加在带页面背景色的容器上,背景自然填满状态栏条且颜色逐页正确);
  // 页面内遮罩/浮层留在未加 padding 的层级,天然盖满物理屏。此处 Navigation 不加任何避让。
  private viewerWindow?: window.Window = undefined;
  // 预览期间是否已隐藏状态栏。隐藏/恢复卡在浮层盖满屏的窗口内做(见 openImageViewer 注释),
  // 入场动效没放完就被关掉时压根没隐藏过,靠这个标志决定要不要恢复。
  private viewerBarHidden: boolean = false;
  // 搜索 Flow:根 Stack 覆盖层负责一镜到底;内部自带 Navigation 负责搜索结果 -> 详情 -> Web -> 原路返回。
  @State private searchFlowMounted: boolean = false;
  @State private showSearchFlow: boolean = false;
  // 系统返回键信号:SearchFlow 不进主 Navigation 栈,由 Index @Entry 拦截后 bump,SearchFlow 自己处理。
  @StorageProp(SEARCH_OVERLAY_BACK_TICK_KEY) private searchBackTick: number = 0;
  @State @Watch('onMessageCenterHostChanged') private isArkWebReady: boolean = false;
  // 宿主真就绪信号:仅在 onReady(onPageEnd,executor 已挂)时自增。isArkWebReady 会被看门狗/失败路径
  // 提前置真且烧掉 false→true 跳变,导致真就绪时首页的 @Watch(isArkWebReady) 不再触发、列表卡在失败态;
  // 用这个独立单调计数专门驱动「真就绪后重拉列表」,与 UI 解锁标志解耦。
  @State @Watch('onMessageCenterHostChanged') private hostReadyEpoch: number = 0;
  private hostReadySequence: number = 0;
  // 每个站点代次只写回一次冷启动备份;重连共用完成中的任务,避免旧 session 覆盖新 cookie。
  private authRestoreSiteEpoch: number = -1;
  private authRestoreTask?: Promise<void> = undefined;
  @State @Watch('onMessageCenterHostChanged') private currentUser?: User = undefined;
  // 侧栏自选的标签与版块(current_user.sidebar_tags / sidebar_category_ids),首页筛选抽屉用。
  // 独立于 currentUser 持有,不是图省事:它有两个更新源——会话检查(权威,会改登录态)与通知轮询
  // 的静默快照(绝不能碰登录态)。单独存这两份,轮询那条路就不必去复制/合并整个 User,
  // 也就没有「哪天 User 加了字段忘了同步」的坑。
  @State private sidebarTags: SidebarTag[] = [];
  @State private sidebarCategoryIds: number[] = [];
  @State @Watch('onMessageCenterHostChanged') private isCheckingSession: boolean = false;
  @State @Watch('onMessageCenterHostChanged') private hasCheckedSession: boolean = false;
  private bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  @State private nativeGuest: boolean = false;
  private activeRoot: boolean = false;
  private notificationService: NotificationService = new NotificationService(this.bridge);
  // 推送协调器。三个依赖走闭包:this.bridge 是父注入 prop,字段初始化器里是空壳;
  // context 要 UI 就绪后才取得到。
  private pushCoordinator: PushCoordinator = new PushCoordinator(
    () => this.getUIContext().getHostContext() as common.UIAbilityContext | undefined,
    () => this.currentUser,
    () => this.bridge);
  private navPathStack: NavPathStack = new NavPathStack();
  private pendingHomeScope?: TopicListQuery = undefined;
  private activeHomeCategory?: TopicCategory = undefined;
  private activeHomeTag?: TopicTag = undefined;
  private levelProgressScroller: Scroller = new Scroller();
  // LINUX DO Credit 页的滚动容器:HDS 宿主标题栏必须绑定页面滚动容器才能联动,故在此持有并注入。
  private ldcCreditScroller: Scroller = new Scroller();
  // 手势激活闸:仅此为 true 时 customNavContentTransition 才接管 PROFILE 的 push;
  // 点头像那条路照走系统默认转场,互不干扰。
  @State private profileSwipeActive: boolean = false;
  // 跟手进度 0~1:同时驱动 ProfilePage 的 translate、首页视差、proxy.updateTransition,三者共用一个源。
  @State private profileSwipeProgress: number = 0;
  private profileSwipeProxy?: NavigationTransitionProxy = undefined;
  // 收尾动画进行中:此间不许 onTransitionEnd 重置 active,否则位移表达式短路成 0、页面瞬移归位,
  // 收尾动画等于白播(表现为"一松手就唰一下到位")。
  private profileSwipeSettling: boolean = false;
  private sessionCheckSequence: number = 0;
  // 会话检查进行中又收到登录成功/会话变化时,不能丢掉这次新检查请求。
  // 旧请求返回后会自动启动最新一轮,避免旧的「未登录」结果覆盖刚登录状态。
  private sessionCheckQueued: boolean = false;
  // 上次会话检查是否失败(CF 盾/网络原因,状态可能不真实),下拉刷新/回前台时据此补查。
  @State @Watch('onMessageCenterHostChanged') private lastSessionCheckFailed: boolean = false;
  // 匿名振数(策略 B):只有「404 且 cookie 探测不确定」才累加,第二次才真正清态;
  // 任何登录成功/确认匿名/切站都会清零。见 services/auth/SessionVerdict.ets 与设计文档。
  private anonymousStrikes: number = 0;
  // 会话看门狗计时器(-1 = 未排):把「误判匿名后只能重启」变成分钟级自愈。
  private sessionWatchdogTimer: number = -1;
  // 第一振后的立即复探计时器(-1 = 未排)。
  private sessionConfirmTimer: number = -1;
  // 认证 cookie 跟进备份计时器(-1 = 未排)。只在本机读写,不发请求。
  private authStashTimer: number = -1;
  // NotificationService 是否在跑。看门狗靠它避免与 5 分钟轮询叠加。
  private notificationServiceStarted: boolean = false;
  private unsubscribeAppState?: () => void = undefined;
  // 网络层自愈闸:长时间后台回前台后宿主 webview 连接/DNS 可能僵死(status=0 且非 CF 盾),
  // 首次遇到时重载一次宿主拿新连接并重查;每段失败只自愈一次,成功后复位,避免重载死循环。
  private hasSelfHealedNetwork: boolean = false;
  // 宿主 webview 是否处于「加载失败」态。isArkWebReady 在失败路径也会被置真(为解锁 UI),不可作此判据;
  // 用这个独立闸精确标记:onLoadFailed 置真、真就绪(onReady)复位。仅此态下网络恢复才重载宿主。
  @State private hostLoadFailed: boolean = false;
  @State private isHostConnecting: boolean = false;
  // 网络恢复重载的上一次触发时刻,配合 NET_RECOVERY_RELOAD_COOLDOWN_MS 做冷却去抖。
  private lastNetRecoveryReloadTs: number = 0;
  // 网络状态监听:冷启动即离线时,宿主首屏加载失败后无任何自动重连入口(自愈仅一次、下拉刷新在
  // 桥未就绪时提前返回)。监听网络恢复,失败态下重载一次宿主,把 MessageBus 与全站数据一起救回来。
  private netConnection?: connection.NetConnection = undefined;
  // 切网后的会话复查去抖计时器(-1 = 未排)。与上面的重载冷却各管一条链路,互不干扰。
  private netSessionRecheckTimer: number = -1;
  private handledSessionVersion: number = SessionEventBus.getCurrentVersion();
  private handledRejectedVersion: number = SessionEventBus.getRejectedVersion();
  private unsubscribeSessionRejected?: () => void = undefined;
  private handledChallengeVersion: number = ChallengeEventBus.getCurrentVersion();
  private unsubscribeChallengeRequired?: () => void = undefined;
  private unsubscribeSessionChanged?: () => void = undefined;
  private unsubscribeDownload?: () => void = undefined;
  private unsubscribeDraftDeleted?: () => void = undefined;
  private unsubscribeRequireLogin?: () => void = undefined;
  private unsubscribeManualChallenge?: () => void = undefined;
  private unsubscribePushNavigation?: () => void = undefined;
  private unsubscribePushTokenUpdate?: () => void = undefined;
  private unsubscribeCurrentUser?: () => void = undefined;
  // 切站订阅:本页持有 bridge 与导航栈,是唯一能编排「重载宿主 + 清栈 + 刷列表」的地方。
  private unsubscribeSiteChanged?: () => void = undefined;
  // 挑战恢复协调器:优先后台静默过盾,失败才弹窗。惰性创建(需闭包引用本组件方法)。
  private challengeRecovery?: ChallengeRecoveryCoordinator = undefined;

  // 宿主 Context 收口。getContext(this) 已废弃,统一从 UIContext 取,免得每个调用点各写一遍 cast。
  private hostContext(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  private startGuestClient(): void {
    const context = this.hostContext();
    this.bridge.setPublicClient(new NativeForumClient(() => DohProfiles.publicReadDns(context)));
    // 这里是旧页面共用的“可发请求”信号，并没有创建网页或登录会话。
    this.isArkWebReady = true;
    this.hasCheckedSession = true;
    this.isHostConnecting = false;
    this.hostLoadFailed = false;
  }

  private prepareTransport(): void {
    if (this.currentUser === undefined) this.currentUser = this.loadIdentitySnapshot();
    this.nativeGuest = CurrentSite.isLinuxDo && this.currentUser === undefined && !LoginGate.isLoggedIn() &&
      NativeGuestPolicy.eligible(this.hostContext());
    if (this.nativeGuest) {
      this.startGuestClient();
      EmojiCatalogService.ensureLoaded(this.hostContext(), this.bridge);
    } else {
      DohManager.ensureWebEngine(this.hostContext());
    }
  }

  aboutToAppear(): void {
    this.activeRoot = true;
    this.prepareTransport();
    this.ensureIconSymbolsLoaded();
    this.installBottomTabInterception();
    // 冷启动即在宽屏(平板横屏)时,给空的右详情栏垫上占位(@Watch 只在切换时触发,首值需手动同步)。
    this.syncWidePlaceholder();
    // 头像缓存单例注入 host bridge:UserAvatar 深层嵌套拿不到 bridge,统一经它取图(过 SNI 封锁)。
    AvatarImageCache.getInstance().attachBridge(this.bridge);
    // 正文图缓存同理:原生 Image 直载失败时由它经 host webview 兜底取图(DoH 只对 ArkWeb 内核生效)。
    ContentImageCache.getInstance().attachBridge(this.bridge);
    if (!this.challengeRecovery) {
      this.challengeRecovery = new ChallengeRecoveryCoordinator(
        this.bridge,
        (): boolean => this.bridge.reloadHost(),
        () => {
          // 恢复成功:广播会话刷新——重载 host、复查登录态、刷新列表。
          //
          // 先关门再广播,与登录成功/登出/DoH 变更那三条路保持一致。同一批订阅者里,本页自己的
          // handleSessionChanged → checkCurrentUser 跑在 ArkWebHost 之前,不先关门的话它会抢在
          // loadUrl 之前把 current.json 注进旧文档 —— 那个请求必死于文档销毁,回来是
          // NETWORK_FAILURE,又触发「网络自愈」再重载一次。连环重载会连累所有排队中的请求
          // (真机日志里过盾补发的 timings 就是这么被拖到 15s 超时的)。
          this.bridge.markHostReloading();
          SessionEventBus.notifySessionChanged();
        },
        () => {
          this.openChallengeSheet();
        },
        () => {
          // 过盾窗口开始:临时借用 AUTO,让 challenges.cloudflare.com 回退系统 DNS 解出来(不落盘)。
          DohManager.applyTransientMode(this.hostContext(), DohResolveMode.AUTO);
        },
        () => {
          // 过盾结束:还原用户持久化的 DoH 设置(通常 SECURE_ONLY),不让 AUTO 泄漏到正常浏览。
          DohManager.applyActive(this.hostContext());
        }
      );
    }
    if (!this.unsubscribeChallengeRequired) {
      this.unsubscribeChallengeRequired = ChallengeEventBus.subscribe((event: ChallengeRequiredEvent) => {
        this.handleChallengeRequired(event);
      });
    }
    if (!this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged = SessionEventBus.subscribe((version: number) => {
        this.handleSessionChanged(version);
      });
    }
    if (!this.unsubscribeSessionRejected) {
      this.unsubscribeSessionRejected = SessionEventBus.subscribeRejected((event: SessionRejectedEvent) => {
        this.handleSessionRejected(event).catch(() => {
          Log.i(`${LOG_TAG} rejection handling did not finish version=${event.version}`);
        });
      });
    }
    if (!this.unsubscribeSiteChanged) {
      this.unsubscribeSiteChanged = CurrentSite.subscribe(() => {
        this.handleSiteChanged();
      });
    }
    if (!this.unsubscribeDownload) {
      this.unsubscribeDownload = DownloadEventBus.subscribe((result: DownloadResult) => {
        this.handleDownloadResult(result);
      });
    }
    if (!this.unsubscribeDraftDeleted) {
      this.unsubscribeDraftDeleted = DraftEventBus.subscribeDeleted((draftKey: string) => {
        this.handleDraftDeleted(draftKey);
      });
    }
    // 深层页面/楼层动作在未登录时点写操作,经 LoginGate 请求登录,统一在此弹出登录页。
    if (!this.unsubscribeRequireLogin) {
      this.unsubscribeRequireLogin = LoginGate.subscribe(() => {
        this.openLoginPage();
      });
    }
    // 首页"手动验证"按钮:停后台静默恢复并直接弹可见验证页。
    if (!this.unsubscribeManualChallenge) {
      this.unsubscribeManualChallenge = ChallengeRecoveryEventBus.subscribeManual(() => {
        this.challengeRecovery?.forceEscalate();
      });
    }
    if (!this.unsubscribePushNavigation) {
      this.unsubscribePushNavigation = PushNotificationNavigationEventBus.subscribe((route: PushNotificationRoute) => {
        this.handlePushNotificationRoute(route);
      });
    }
    const pendingPushRoute: PushNotificationRoute | undefined = PushNotificationNavigationEventBus.takePending();
    if (pendingPushRoute) {
      this.handlePushNotificationRoute(pendingPushRoute);
    }
    // 设备 token 轮换:中继里的旧 token 已投不到本机,须重新登记(force 绕开账号去重)。
    if (!this.unsubscribePushTokenUpdate) {
      this.unsubscribePushTokenUpdate = PushTokenUpdateEventBus.subscribe(() => {
        PushTokenUpdateEventBus.clearPending();
        this.pushCoordinator.reconcile(true);
      });
    }
    if (PushTokenUpdateEventBus.takePending()) {
      this.pushCoordinator.reconcile(true);
    }
    // 通知轮询顺路带回来的 current_user 快照。
    if (!this.unsubscribeCurrentUser) {
      this.unsubscribeCurrentUser = CurrentUserEventBus.subscribe((user: User) => {
        this.applyCurrentUserSnapshot(user);
      });
    }
    this.startNetworkRecoveryWatch();
    // 回前台补查:后台期间会话可能已失效,而进程自己不会发现(AppStateEventBus 之前无订阅者)。
    if (!this.unsubscribeAppState) {
      this.unsubscribeAppState = AppStateEventBus.subscribe((isForeground: boolean) => {
        this.handleAppForegroundChanged(isForeground);
      });
    }
    // 游客也需重试上次离线退出留下的清理，只向原登记中继发请求，不借用论坛 Cookie。
    this.pushCoordinator.retryPendingCleanup();
    this.updateSessionWatchdog();
    // 快捷入口的冷启动认领:@Watch 不会为**初值**触发,而 EntryAbility.onCreate 早已把令牌写进
    // AppStorage,所以这里必须主动认领一次(否则"从图标点发帖进 App"什么也不会发生)。
    // 陈旧令牌(例如引导页期间写入、当时根页没挂载所以没人认领)由 quickActionOfToken 的年龄
    // 把关挡掉 —— 它靠的是令牌里自带的时间戳,不靠这里清什么状态。
    this.consumeQuickAction();
  }

  aboutToDisappear(): void {
    this.activeRoot = false;
    if (this.nativeGuest) this.bridge.setPublicClient(undefined);
    this.isArkWebReady = false;
    if (this.showImageViewer) this.closeImageViewer();
    AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, false);
    AppStorage.setOrCreate(SEARCH_OVERLAY_VISIBLE_KEY, false);
    AppStorage.setOrCreate(HOME_COMPOSER_VISIBLE_KEY, false);
    this.sessionCheckSequence++;
    this.sessionCheckQueued = false;
    this.stopNotificationPolling();
    this.stopSessionWatchdog();
    this.stopNetworkRecoveryWatch();
    this.challengeRecovery?.dispose();
    if (this.unsubscribeChallengeRequired) {
      this.unsubscribeChallengeRequired();
      this.unsubscribeChallengeRequired = undefined;
    }
    if (this.unsubscribeCurrentUser) {
      this.unsubscribeCurrentUser();
      this.unsubscribeCurrentUser = undefined;
    }
    if (this.unsubscribeSiteChanged) {
      this.unsubscribeSiteChanged();
      this.unsubscribeSiteChanged = undefined;
    }
    if (this.unsubscribeSessionChanged) {
      this.unsubscribeSessionChanged();
      this.unsubscribeSessionChanged = undefined;
    }
    if (this.unsubscribeSessionRejected) {
      this.unsubscribeSessionRejected();
      this.unsubscribeSessionRejected = undefined;
    }
    if (this.unsubscribeDownload) {
      this.unsubscribeDownload();
      this.unsubscribeDownload = undefined;
    }
    if (this.unsubscribeDraftDeleted) {
      this.unsubscribeDraftDeleted();
      this.unsubscribeDraftDeleted = undefined;
    }
    if (this.unsubscribeRequireLogin) {
      this.unsubscribeRequireLogin();
      this.unsubscribeRequireLogin = undefined;
    }
    if (this.unsubscribeManualChallenge) {
      this.unsubscribeManualChallenge();
      this.unsubscribeManualChallenge = undefined;
    }
    if (this.unsubscribePushNavigation) {
      this.unsubscribePushNavigation();
      this.unsubscribePushNavigation = undefined;
    }
    if (this.unsubscribePushTokenUpdate) {
      this.unsubscribePushTokenUpdate();
      this.unsubscribePushTokenUpdate = undefined;
    }
    if (this.unsubscribeAppState) {
      this.unsubscribeAppState();
      this.unsubscribeAppState = undefined;
    }
  }

  build() {
    Stack() {
      if (!this.nativeGuest) {
        ArkWebHost({
          bridge: this.bridge,
          onReady: () => {
            this.handleArkWebReady();
          },
          onLoadFailed: () => {
            this.handleArkWebLoadFailed();
          }
        })
      }
      this.RootNavigation()

      // 搜索结果和详情共用搜索自己的栈，系统链接返回时保持原栈。
      if (this.searchFlowMounted) {
        SearchFlow({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          currentUser: this.currentUser ?? this.getAnonymousUser(),
          backTick: this.searchBackTick,
          onConsumeOverlayBack: () => {
            return this.consumeTopicDetailBack() || this.consumeProfilePmBack();
          },
          onClose: () => {
            this.closeSearch();
          },
          onOpenChallenge: () => {
            this.challengeRecovery?.forceEscalate();
            this.openChallengeSheet();
          },
          onOpenImages: (images: ViewerImage[], startIndex: number) => {
            this.openImageViewer(images, startIndex);
          },
          onOpenLink: (url: string) => {
            this.handleOpenLink(url);
          },
          onDohApplied: () => { this.reloadHostForDoh(); },
          onOpenUser: (user: User) => {
            this.openUserProfileFor(user);
          }
        })
          .opacity(this.showSearchFlow ? 1 : 0)
          .hitTestBehavior(this.showSearchFlow ? HitTestMode.Default : HitTestMode.None)
          .transition(
            TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut })
          )
      }

      // 图片浏览器:根 Stack 顶层,越过 Navigation 分栏盖满整窗(双栏下也全屏,旋转随根重排)。
      if (this.showImageViewer) {
        ImageViewer({
          images: this.viewerImages,
          startIndex: this.viewerStartIndex,
          backTick: this.viewerBackTick,
          onCovered: () => {
            this.onImageViewerCovered();
          },
          onRevealing: () => {
            this.onImageViewerRevealing();
          },
          onClose: () => {
            this.closeImageViewer();
          }
        })
        // 挂载/卸载不带任何 transition:开关场动效(hero 飞入飞回,或降级的淡入淡出)
        // 全部由 ImageViewer 自己在内部跑完——外层再套一层 opacity 会把飞行中的图一起淡掉。
        // 相应地 onClose 是「动效已播完」的信号,收到就能直接卸载。
      }

      // 前摄挖孔未读胶囊:仅「会话已检查过且确实登录且有未读」时浮在挖孔正下方。
      // 未读计数由组件内部订阅 NotificationEventBus(轮询/实时通道都会发),点按跳通知页。
      // 未登录/未检查时不挂,避免冷启动首帧在状态栏附近闪现。
      if (this.hasCheckedSession && this.currentUser !== undefined) {
        MessageCutoutCapsule({
          onOpen: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.NOTIFICATIONS, buildNotificationsRouteParam('cutoutCapsule')));
          }
        })
          .width('100%')
          .height('100%')
          // 外壳必须不参与命中测试:该组件在根 Stack 里是顶层兄弟,若外壳为默认命中行为
          // (命中树 nodeId 801, [1316x2832], isHit:1),会把下方 Navigation 整棵子树的命中
          // 测试 block 掉——登录后内容区划不动点不动、只有底栏四键能点。
          // HitTestMode.None:self 不命中、不阻挡兄弟,子节点(胶囊)照常命中,依然可点。
          // 与上方 SearchFlow 隐藏时用 None 防挡全屏的做法一致。
          .hitTestBehavior(HitTestMode.None)
      }

      // 底部飞书式导航栏:仅一级 tab 在栈顶时显示,悬浮于根 Stack 底部。
      // 容器整层铺满但 hitTest 透明,按钮以外的区域不挡列表手势;
      // 内容靠 justify-content 钉到屏幕底部(含 HOME 安全区,由 BottomTabBar 内部处理)。
      // 合成有效显隐:一级 tab 在栈顶(showBottomTab),且不是宽屏双栏、没有全屏浮层
      // (搜索 Flow / 图片浏览器)、不在左滑跟手中、分类筛选面板未打开。任一成立都先让出底部——
      // 搜索/图片是整窗覆盖层,tab 在上层会穿帮;左滑跟手中 tab 高亮会闪现/干扰回弹;面板打开时 tab 栏避让。
      if (this.showBottomTab && !this.appIsWide && !this.showImageViewer
        && !this.showSearchFlow && !this.profileSwipeActive && !this.categorySheetVisible) {
        Column() {
          BottomTabBar({
            current: this.bottomTabIndex,
            onHomeReselect: () => {
              if (this.navPathStack.size() === 0) {
                this.homeTopRequest++;
              }
            },
            onTabReselect: (tab: BottomTabId) => {
              if (tab === BottomTabId.CATEGORIES) {
                bumpTick(CATEGORIES_SCROLL_TOP_TICK_KEY);
              } else if (tab === BottomTabId.NOTIFICATIONS) {
                bumpTick(MESSAGE_CENTER_HOST_TICK);
              } else if (tab === BottomTabId.PROFILE) {
                bumpTick(PROFILE_SCROLL_TOP_TICK_KEY);
              }
            },
            onSelect: (tab: BottomTabId) => {
              this.handleBottomTabSelect(tab);
            }
          })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.End)
        .hitTestBehavior(HitTestMode.Transparent)
        .transition(TransitionEffect.OPACITY.animation({ duration: 160, curve: Curve.EaseOut }))
      }

    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    // 根 Stack 铺满整窗,其实测尺寸即窗口尺寸:布局驱动断点,首帧与旋转/分屏/折叠都会触发。
    // 判定规则见 BreakpointManager.applySize(平板横屏 / 折叠屏展开 → 双栏,并一并算好左栏宽)。
    // 比 mediaquery 更可靠。
    .onAreaChange((_oldValue: Area, newValue: Area) => {
      BreakpointManager.applySize(newValue.width as number, newValue.height as number);
    })
    .bindSheet($$this.isSheetVisible, this.RootSheetBuilder, {
      // CF 交互式挑战需要尽量完整的视口(半屏+圆角+露底会被 Turnstile 视作可疑),且过盾中途
      // 不该被误滑关,故 CHALLENGE 用满高全屏、去拖动条。登录 sheet 同样用满高,给登录网页
      // (CF Turnstile / 第三方 SSO 跳转)尽量完整的视口。
      height: '100%',
      dragBar: this.activeSheet !== RootSheet.CHALLENGE,
      // CF 验证弹窗自带「关闭」按钮,隐藏原生右上角 X 避免出现两个关闭入口;其余 sheet 保留原生 X。
      showClose: this.activeSheet !== RootSheet.CHALLENGE,
      maskColor: SCRIM,
      backgroundColor: $r('app.color.surface_card'),
      // bindSheet API 23 尚无 HDS systemMaterialEffect 字段;登录页使用 ArkUI 官方 blur,
      // Cloudflare 验证页保持无 blur,避免材质覆盖影响交互验证。
      blurStyle: this.rootSheetBlurStyle(),
      preferType: SheetType.BOTTOM,
      enableOutsideInteractive: false,
      onDisappear: () => {
        this.activeSheet = RootSheet.NONE;
        // 弹窗以任意方式关闭(X/下滑/关闭按钮),若仍在等待兜底则让协调器复位;已解决则无副作用。
        this.challengeRecovery?.notifySheetDismissed();
      }
    })
  }

  @Builder
  private RootNavigation() {
    Navigation(this.navPathStack) {
      this.HomeRoot()
    }
    .width('100%')
    .height('100%')
    .hideTitleBar(true)
    // 显式驱动分栏:仅宽屏(平板横屏)双栏 Split,手机 / 平板竖屏单栏 Stack。
    // 不用默认 Auto——其 520vp 阈值会把平板竖屏也切成双栏。手机恒 Stack,与现状一致。
    .mode(this.appIsWide ? NavigationMode.Split : NavigationMode.Stack)
    // 左列表栏宽(仅 Split 生效,Stack/手机下忽略):由 BreakpointManager.splitNavBarWidth 按窗口宽度
    // + 折叠状态算好,经 AppStorage 读进来。
    //
    // 这里刻意只设 navBarWidth 一个属性,navBarWidthRange / minContentWidth / enableDragBar
    // 一个都不能加——设了其中任一个,分割线就变成可拖的(enableDragBar 只多给一个可见把手,
    // 不是拖拽的总开关)。而拖拽改宽度走的是「只改宽度、跳过重排」的路径
    //   (HiLog: Text Relayout: No relayout required → generatePaintRegion: paragraph is not formatted),
    // 左栏里的 Text 会留在未重排状态,之后一转屏,绘制阶段拿过期 paragraph 调
    // SPText::ParagraphImpl::GeneratePaintRegion 直接 SIGTRAP 崩溃(四次崩溃栈完全一致)。
    // 这是系统文字引擎的缺陷,ArkTS 侧没有干净的规避手段(拿不到拖拽回调,也无法手动触发重排)。
    // 右栏最小宽度由比例自己保证(左栏最多占一半,折叠屏展开态取满一半时右栏同样有一半),
    // 不必再靠 minContentWidth。
    // 要可调宽度就走设置项 + 状态驱动 navBarWidth 的正常 measure 路径。
    .navBarWidth(this.splitNavBarWidth)
    .navDestination(this.NavDestinationBuilder)
    // 只接管「手势闸打开 + PUSH + 目标是 PROFILE」这一种;其余一律返回 undefined 走系统默认,
    // 不影响其他页面的转场。搜索 Flow 不进主 Navigation,不在这里处理。
    .customNavContentTransition((from: NavContentInfo, to: NavContentInfo, operation: NavigationOperation) => {
      return this.buildProfileSwipeTransition(to, operation);
    })
  }

  private buildProfileSwipeTransition(to: NavContentInfo, operation: NavigationOperation): NavigationAnimatedTransition | undefined {
    if (!this.profileSwipeActive || operation !== NavigationOperation.PUSH || to.name !== AppRouteName.PROFILE) {
      return undefined;
    }
    return {
      // 不开这个,updateTransition / cancelTransition 全是空操作(API 12 起)。
      isInteractive: true,
      // 兜底:手势异常中断没人收尾时超时自动结束,避免转场悬着——挂起期间 Navigation 吞掉所有输入。
      timeout: 3000,
      transition: (proxy: NavigationTransitionProxy) => {
        this.profileSwipeProxy = proxy;
        proxy.updateTransition?.(0);
      },
      // 注:实测每次转场此回调会触发两遍(系统行为),故这里必须保持幂等,别塞非幂等副作用。
      onTransitionEnd: (success: boolean) => {
        this.profileSwipeProxy = undefined;
        // 收尾动画还在播时不要重置——留给动画的 onFinish 收,否则页面当场瞬移。
        if (!this.profileSwipeSettling) {
          this.profileSwipeActive = false;
          this.profileSwipeProgress = 0;
        }
      }
    };
  }

  // 手指按下即 push:跟手要求目标页当场在场,晚了就跟不上手指(实测 push 到转场就绪 ≈15~20ms,一帧内)。
  private handleProfileSwipeStart(): void {
    // 宽屏(平板横屏)是 Split 双栏:首页常驻左栏、个人中心出现在右栏,
    // "把页面从右边拖进来"这个隐喻不成立,视差还会把左栏整个推走。宽屏只留点头像入口。
    if (this.appIsWide || this.profileSwipeActive || this.profileSwipeSettling) {
      return;
    }
    this.profileSwipeActive = true;
    this.profileSwipeProgress = 0;
    this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PROFILE, buildProfileRouteParam('homeSwipe')));
  }

  private handleProfileSwipeUpdate(progress: number): void {
    if (!this.profileSwipeActive) {
      return;
    }
    this.profileSwipeProgress = progress;
    this.profileSwipeProxy?.updateTransition?.(progress);
  }

  // 松手:过阈值或甩速够快就补完,否则回弹。两条路的收尾动画都由自绘 translate 播,
  // 时长/曲线见顶部三个常量。
  private handleProfileSwipeEnd(progress: number, velocity: number): void {
    if (!this.profileSwipeActive || this.profileSwipeSettling) {
      return;
    }
    const commit: boolean = progress >= SWIPE_COMMIT_RATIO || velocity >= SWIPE_COMMIT_VELOCITY;
    this.profileSwipeSettling = true;
    if (commit) {
      // 先自绘把页面推到满屏,推到位了再 finish。
      // 不能一松手就 finish——系统当场判定转场结束并撤掉 NavBar,而自绘动画还要再播 SWIPE_COMMIT_MS,
      // 这期间页面尚未盖满,露出的那条缝背后首页已经没了(表现为"背后首页突然消失")。
      this.settleProfileSwipe(1, SWIPE_COMMIT_MS, () => {
        this.profileSwipeProxy?.finishTransition();
      });
    } else {
      // 回弹走 finish+pop,不走 cancelTransition:
      //   cancelTransition 虽然能把栈回滚干净(栈深归 0),但会把 NavBar 的 eventHub 永久留在禁用态
      //   ——此后首页命中测试恒为空,上下滑/左滑/点击全死,只有渲染还在动(GIF 照转),极难察觉。
      //   系统日志实锤:"NavBar/12 eventHub not enabled" + "Touch test result is empty."
      //   而正常 POP 流程会把 eventHub 收拾干净,故绕道:让 push 落地再补一次 pop。
      // 顺序上先自绘把页面滑回屏外,滑到看不见了再 finish+pop——
      // finish 那一下页面会瞬间归位,把它藏在屏幕外,眼睛看到的全程才是平滑的。
      this.settleProfileSwipe(0, SWIPE_REBOUND_MS, () => {
        this.profileSwipeProxy?.finishTransition();
        this.navPathStack.pop(false);
      });
    }
  }

  // 把进度动画到 target,播完执行 after 并复位。
  // 注意:target 与当前进度相等时 animateTo 无状态变化,onFinish 不会触发——
  // 必须走同步分支,否则 active 永久卡 true、转场悬着不落地(下一次左滑直接失灵)。
  private settleProfileSwipe(target: number, duration: number, after: () => void): void {
    const finishUp: () => void = () => {
      after();
      this.profileSwipeSettling = false;
      this.profileSwipeActive = false;
      this.profileSwipeProgress = 0;
    };
    if (Math.abs(this.profileSwipeProgress - target) < 0.001) {
      finishUp();
      return;
    }
    this.getUIContext().animateTo({
      duration: duration,
      curve: SWIPE_SETTLE_CURVE,
      onFinish: finishUp
    }, () => {
      this.profileSwipeProgress = target;
    });
  }

  @Builder
  private NavDestinationBuilder(name: string, param: Object | undefined) {
    if (name === AppRouteName.TOPIC_DETAIL && isTopicDetailRouteParam(param)) {
      NavDestination() {
        TopicDetailPage({
          param: param as TopicDetailRouteParam,
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          // 待审帖卡片的作者信息:待审帖只有本人可见,服务端不下发作者字段,故用当前登录用户画头像昵称。
          currentUser: this.currentUser ?? this.getAnonymousUser(),
          onBack: () => {
            this.popNavigation();
          },
          // 顶栏过盾快捷入口:直接开验证页,并让恢复协调器停掉后台静默重试、把弹窗交给用户接管
          // (与首页空态「手动验证」同一路径),否则协调器可能正处于 DISMISSED 保持期而把弹窗吞掉。
          onOpenChallenge: () => {
            this.challengeRecovery?.forceEscalate();
            this.openChallengeSheet();
          },
          // 图片预览上抛到根级渲染:双栏下才能盖满整窗、旋转正常。
          onOpenImages: (images: ViewerImage[], startIndex: number) => {
            this.openImageViewer(images, startIndex);
          },
          onOpenLink: (url: string) => {
            this.handleOpenLink(url);
          },
          onOpenUser: (user: User) => {
            this.openUserProfileFor(user);
          }
        })
      }
      .hideTitleBar(true)
      // 详情页返回键优先消费本页内联浮层:全屏编辑器 > 图片预览。二者都从详情页打开、
      // Navigation 栈非空,返回键先到栈顶 NavDestination(轮不到 Index @Entry),不拦会直接弹掉详情页。
      .onBackPressed(() => this.consumeTopicDetailBack())
      // NavDestination 自身会铺满含状态栏区域，必须与详情页根背景使用同一专用资源；
      // 否则页面转场期间会短暂露出默认 page_bg，浅色下形成白色闪边。
      .backgroundColor($r('app.color.topic_detail_page_bg'))
    } else if (name === AppRouteName.CATEGORIES) {
      NavDestination() {
        CategoriesPage({
          bridge: this.bridge,
          showBackButton: ((param as CategoriesRouteParam | undefined)?.source ?? '') !== 'bottomTab',
          readHostState: () => this.readCategoriesHostState(),
          onBack: () => {
            this.popNavigation();
          },
          onSelectScope: (category?: TopicCategory, tag?: TopicTag) => {
            this.applyCategoryScopeFromTab(category, tag);
          },
          onComposeInCategory: (category: TopicCategory) => {
            this.composeInCategoryFromTab(category);
          },
          onOpenFollowingFeed: () => {
            this.openFollowingFeed();
          },
          onRetryConnection: () => {
            this.retryHostConnection();
          }
        })
      }
      .hideTitleBar(true)
      .onShown(() => { bumpTick(CATEGORIES_HOST_TICK); })
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.NOTIFICATIONS) {
      NavDestination() {
        MessageCenterPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          hostReadyEpoch: this.hostReadyEpoch,
          username: this.currentUser?.username ?? '',
          isLoggedIn: this.currentUser !== undefined,
          isCheckingSession: this.isCheckingSession,
          hasCheckedSession: this.hasCheckedSession,
          sessionCheckFailed: this.lastSessionCheckFailed,
          showBackButton: ((param as NotificationsRouteParam | undefined)?.source ?? '') !== 'bottomTab',
          readHostState: () => this.readMessageCenterHostState(),
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, slug: string | undefined, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, slug, title, postNumber, postNumber !== undefined);
          },
          onOpenChat: (channelId: number, title: string) => {
            this.openChat(channelId, title);
          },
          onOpenUser: (username: string) => {
            this.openUserProfile(username, '', '', 0);
          },
          onComposePrivateMessage: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PM_COMPOSE, buildPmComposeRouteParam('')));
          },
          onOpenFollowingFeed: () => {
            this.openFollowingFeed();
          },
          onRetrySession: () => {
            this.checkCurrentUser();
          }
        })
      }
      .hideTitleBar(true)
      .onShown(() => { bumpTick(MESSAGE_CENTER_HOST_TICK); })
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PROFILE) {
      NavDestination() {
        ProfilePage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          accountUser: this.currentUser ?? this.getAnonymousUser(),
          isLoggedIn: this.currentUser !== undefined,
          isCheckingSession: this.isCheckingSession,
          hasCheckedSession: this.hasCheckedSession,
          showBackButton: ((param as ProfileRouteParam | undefined)?.source ?? '') !== 'bottomTab',
          onLoginClick: () => {
            this.openLoginPage();
          },
          onOpenWeb: (url: string, title?: string) => {
            this.openWebPage(url, title);
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          },
          onOpenReadTopics: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.READ_TOPICS, buildReadTopicsRouteParam('profile')));
          },
          onOpenBookmarks: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.BOOKMARKS, buildBookmarksRouteParam(username)));
          },
          onOpenDrafts: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DRAFTS, buildDraftsRouteParam(username)));
          },
          onLogoutCleanup: () => {
            return this.pushCoordinator.disableForLogout();
          },
          onLoggedOut: () => {
            this.applyLoggedOut();
          },
          onOpenActivity: (username: string, filter: string, title: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.ACTIVITY, buildActivityRouteParam(username, filter, title)));
          },
          onOpenBadges: (username: string, badgeCount: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.BADGES, buildBadgesRouteParam(username, badgeCount)));
          },
          onOpenSettings: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.SETTINGS, buildSettingsRouteParam('profile')));
          },
          onOpenLevelProgress: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.LEVEL_PROGRESS,
              buildLevelProgressRouteParam(this.currentUser !== undefined)));
          },
          onOpenProfileEdit: () => {
            if (this.currentUser !== undefined && this.currentUser.username.length > 0) {
              this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PROFILE_EDIT,
                buildProfileEditRouteParam(this.currentUser.username)));
            }
          },
          // 个人中心头像/昵称/箭头 → 原生他人主页(自己看自己的"他人视角":统计/徽章/赞过/关注/解决方案)。
          // 刻意绕过 openUserProfile 的"点自己回 PROFILE"分支:个人中心本身就是我的页,再 redirect 回去
          // 会原地打转;这里的语义是"看别人眼里的我",USER_PROFILE 原生页正好补上个人中心缺的完整视图。
          onOpenUserProfile: (username: string, displayName: string, avatarTemplate: string, userId: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.USER_PROFILE,
              buildUserProfileRouteParam(username, displayName, avatarTemplate, userId)));
          },
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
      // 左滑跟手时本页的位移。百分比相对自身宽度,不必测屏宽:progress=0 整页停在右侧屏外,=1 归位。
      // 手势闸关闭时恒 0,点头像那条路(系统默认转场)不受影响。
      .translate({ x: this.profileSwipeActive ? `${(1 - this.profileSwipeProgress) * 100}%` : 0 })
    } else if (name === AppRouteName.WEB && isWebRouteParam(param)) {
      WebDestination({
        param: param as WebRouteParam,
        onClose: () => { this.popNavigation(); },
        onOpenDoh: () => {
          this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DOH_SETTINGS, buildDohSettingsRouteParam('web')));
        }
      })
    } else if (name === AppRouteName.LEVEL_PROGRESS) {
      NavDestination() {
        LevelProgressPage({
          isLoggedIn: (param as LevelProgressRouteParam).isLoggedIn,
          useHostTitleBar: true,
          scroller: this.levelProgressScroller,
          onBack: () => {
            this.popNavigation();
          },
          onOpenWeb: (url: string, title?: string) => {
            this.openWebPage(url, title);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PROFILE_EDIT && isProfileEditRouteParam(param)) {
      NavDestination() {
        ProfileEditPage({
          bridge: this.bridge,
          username: (param as ProfileEditRouteParam).username,
          isRouteActive: () => this.isTopRouteParam(param),
          onBack: () => {
            this.popOwnedRoute(param);
          },
          onSaved: () => {
            // 更新缓存里已由 ProfileEditPage 写好的 detail;名字改动根页面重查会话,
            // @Prop 会推到 ProfilePage(压在下层)即时刷新,别处读 currentUser 也拿到新名。
            if (this.popOwnedRoute(param)) {
              this.bumpSessionForProfileEdit();
            }
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.SETTINGS) {
      NavDestination() {
        SettingsPage({
          onBack: () => {
            this.popNavigation();
          },
          onOpenPush: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PUSH_SETTINGS, buildPushSettingsRouteParam('settings')));
          },
          onOpenMutes: () => {
            // 静音态按用户存(/u/{username}.json):把当前用户名带过去。未登录时传空串,
            // 页面会给出「登录后才能查看静音设置」而不是打一个必然 403 的请求。
            const username: string = this.currentUser !== undefined ? this.currentUser.username : '';
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.MUTE_SETTINGS,
              buildMuteSettingsRouteParam(username)));
          },
          onOpenNetwork: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.NETWORK_SETTINGS, buildNetworkSettingsRouteParam('settings')));
          },
          onOpenStorage: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.STORAGE_SETTINGS,
              buildStorageSettingsRouteParam('settings')));
          },
          onOpenTopicListStyle: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.TOPIC_LIST_STYLE_SETTINGS,
              buildTopicListStyleSettingsRouteParam('settings')));
          },
          onOpenReadingFontSize: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.READING_FONT_SIZE_SETTINGS,
              buildReadingFontSizeSettingsRouteParam('settings')));
          },
          onOpenDiagnostics: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DIAGNOSTICS_SETTINGS, buildDiagnosticsSettingsRouteParam('settings')));
          },

        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PUSH_SETTINGS) {
      NavDestination() {
        PushSettingsPage({
          currentUser: this.currentUser ?? this.getAnonymousUser(),
          isLoggedIn: this.currentUser !== undefined,
          onBack: () => {
            this.popNavigation();
          },
          onEnablePush: () => {
            return this.pushCoordinator.enable();
          },
          onDisablePush: () => {
            return this.pushCoordinator.disable();
          },
          onRefreshPush: () => {
            return this.pushCoordinator.refreshStatus();
          },
          onSendTestPush: () => {
            return this.pushCoordinator.sendTest();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PUBLIC_TOPICS || name === AppRouteName.PUBLIC_TOPIC ||
      name === AppRouteName.PUBLIC_SEARCH) {
      NavDestination() {
        PublicReaderPage({
          topicId: name === AppRouteName.PUBLIC_TOPIC ? param as number : 0,
          searchTerm: name === AppRouteName.PUBLIC_SEARCH ? param as string : '',
          onSearch: (term: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_SEARCH, term));
          },
          onBack: () => { this.popNavigation(); },
          onTopic: (id: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_TOPIC, id));
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg_gray'))
    } else if (name === AppRouteName.NETWORK_SETTINGS) {
      NavDestination() {
        NetworkSettingsPage({
          nativeGuest: this.nativeGuest,
          onBack: () => {
            this.popNavigation();
          },
          onOpenPublicReader: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_TOPICS, 0));
          },
          onOpenDoh: () => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DOH_SETTINGS, buildDohSettingsRouteParam('settings')));
          },
          onActiveChallenge: () => {
            this.openChallengeSheet(true);
          }
        })
      }
      .hideTitleBar(true)
      // 从 DoH 配置页 pop 回来时本页重新可见,自增 AppStorage 计数,让网络页 @StorageProp 重读
      // DoH 摘要(此刻本页已在前台,变更能可靠触发重渲染;单纯 @Prop 不会流入 NavDestination 子树)。
      .onShown(() => {
        bumpTick(SETTINGS_DOH_TICK);
      })
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.TOPIC_LIST_STYLE_SETTINGS) {
      NavDestination() {
        TopicListStyleSettingsPage({
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.READING_FONT_SIZE_SETTINGS) {
      NavDestination() {
        ReadingFontSizeSettingsPage({
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.DIAGNOSTICS_SETTINGS) {
      NavDestination() {
        DiagnosticsSettingsPage({
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.DOH_SETTINGS) {
      NavDestination() {
        DohSettingsPage({
          onBack: () => {
            this.popNavigation();
          },
          onDohApplied: () => {
            this.reloadHostForDoh();
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.MUTE_SETTINGS && isMuteSettingsRouteParam(param)) {
      NavDestination() {
        MuteSettingsPage({
          bridge: this.bridge,
          username: (param as MuteSettingsRouteParam).username,
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.FOLLOWING_FEED && isFollowingFeedRouteParam(param)) {
      NavDestination() {
        FollowingFeedPage({
          bridge: this.bridge,
          username: (param as FollowingFeedRouteParam).username,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, slug: string | undefined, title: string, postNumber: number) => {
            this.openTopicDetailById(topicId, slug, title, postNumber, true);
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.STORAGE_SETTINGS) {
      NavDestination() {
        StorageSettingsPage({
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PM_COMPOSE && isPmComposeRouteParam(param)) {
      NavDestination() {
        PrivateMessageComposePage({
          bridge: this.bridge,
          initialRecipient: (param as PmComposeRouteParam).recipient,
          isRouteActive: () => this.isTopRouteParam(param),
          onBack: () => {
            this.popOwnedRoute(param);
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.ACTIVITY && isActivityRouteParam(param)) {
      NavDestination() {
        ActivityListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as ActivityRouteParam).username,
          filter: (param as ActivityRouteParam).filter,
          pageTitle: (param as ActivityRouteParam).title,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.READ_TOPICS) {
      NavDestination() {
        ReadTopicsPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          onBack: () => {
            this.popNavigation();
          },
          onTopicClick: (topic: Topic) => {
            this.openTopicDetail(topic);
          },
          onOpenTopicAtPost: (topic: Topic, postNumber: number) => {
            this.openTopicDetailById(topic.id, topic.slug, topic.title, postNumber);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.BOOKMARKS && isBookmarksRouteParam(param)) {
      NavDestination() {
        BookmarksPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as BookmarksRouteParam).username,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.DRAFTS && isDraftsRouteParam(param)) {
      NavDestination() {
        DraftsPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          recoveryUserId: this.currentUser?.id ?? 0,
          // 透传到续写编辑器的预览:站内音视频要经下载委托过盾才拿得到字节。
          onResolveMedia: (url: string): Promise<string> => {
            return this.bridge.downloadMedia(url);
          },
          username: (param as DraftsRouteParam).username,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string) => {
            this.openTopicDetailById(topicId, undefined, title, undefined, false);
          },
          onOpenTopicWithDraft: (topicId: number, title: string, draftReply: string, draftKey: string,
            sequence: number, replyToPostNumber?: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.TOPIC_DETAIL,
              buildTopicDetailDraftRouteParam(topicId, title, draftReply, draftKey, sequence, replyToPostNumber)));
          },
          onOpenTopicWithEditDraft: (topicId: number, title: string, draftReply: string, draftKey: string,
            sequence: number, postId: number, originalText: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.TOPIC_DETAIL,
              buildTopicDetailEditDraftRouteParam(topicId, title, draftReply, draftKey, sequence, postId, originalText)));
          },
          onOpenWeb: (url: string, title?: string) => {
            this.openWebPage(url, title);
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
      // 从帖子详情 pop 回来时本页重新可见:自增计数让草稿页重拉列表。
      // 续写发表后草稿已在服务端删除,不重拉的话返回时那条还挂在列表里(要手动下拉才消失)。
      .onShown(() => {
        bumpTick(DRAFTS_REFRESH_TICK_KEY);
      })
      // 续写浮层开着时返回键先关浮层,不 pop 掉草稿页。
      .onBackPressed(() => this.consumeDraftsBack())
    } else if (name === AppRouteName.BADGES && isBadgesRouteParam(param)) {
      NavDestination() {
        BadgesPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as BadgesRouteParam).username,
          badgeCount: (param as BadgesRouteParam).badgeCount,
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.USER_PROFILE && isUserProfileRouteParam(param)) {
      NavDestination() {
        UserProfilePage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as UserProfileRouteParam).username,
          seedDisplayName: (param as UserProfileRouteParam).displayName ?? '',
          seedAvatarTemplate: (param as UserProfileRouteParam).avatarTemplate ?? '',
          seedUserId: (param as UserProfileRouteParam).userId ?? 0,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          },
          onOpenActivity: (username: string, filter: string, title: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.ACTIVITY, buildActivityRouteParam(username, filter, title)));
          },
          onOpenBadges: (username: string, badgeCount: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.BADGES, buildBadgesRouteParam(username, badgeCount)));
          },
          onOpenSolved: (username: string, solvedCount: number) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.SOLVED, buildSolvedRouteParam(username, solvedCount)));
          },
          // 三个插件页统一走 USER_HISTORY 路由:kind 区分数据源,title 供页头。
          onOpenBoosts: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.USER_HISTORY,
              buildUserHistoryRouteParam(username, 'boosts', `Boost · ${username}`)));
          },
          onOpenReactions: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.USER_HISTORY,
              buildUserHistoryRouteParam(username, 'reactions', `回应 · ${username}`)));
          },
          onOpenVotes: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.USER_HISTORY,
              buildUserHistoryRouteParam(username, 'votes', `投票 · ${username}`)));
          },
          // 关注/粉丝列表:他人主页「关注 N · 粉丝 M」行,discourse-follow 原生列表页。
          onOpenFollowList: (username: string, kind: string, title: string) => {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.FOLLOW_LIST, buildFollowListRouteParam(username, kind, title)));
          },
          // 互动圈头像可点:递归 push 同一路由,栈自然记住来路。
          onOpenUser: (username: string, displayName: string, avatarTemplate: string, userId: number) => {
            this.openUserProfile(username, displayName, avatarTemplate, userId);
          },
          onOpenWeb: (url: string, title?: string) => {
            this.openWebPage(url, title);
          },
          // 简介/网站里的链接:可能是站内帖子、他人主页,也可能是外站,交给统一路由判断。
          onOpenLink: (url: string) => {
            this.handleOpenLink(url);
          }
        })
      }
      .hideTitleBar(true)
      // 私信浮层开着时消费返回键(bump tick 让 UserProfilePage 关浮层);未开则放行默认 pop。
      .onBackPressed(() => this.consumeProfilePmBack())
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.SOLVED && isSolvedRouteParam(param)) {
      NavDestination() {
        SolvedPostsPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as SolvedRouteParam).username,
          solvedCount: (param as SolvedRouteParam).solvedCount,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.USER_HISTORY && isUserHistoryRouteParam(param)) {
      NavDestination() {
        UserHistoryListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as UserHistoryRouteParam).username,
          kind: (param as UserHistoryRouteParam).kind,
          pageTitle: (param as UserHistoryRouteParam).title,
          onBack: () => {
            this.popNavigation();
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.openTopicDetailById(topicId, undefined, title, postNumber, postNumber !== undefined);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.FOLLOW_LIST && isFollowListRouteParam(param)) {
      NavDestination() {
        FollowersListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as FollowListRouteParam).username,
          kind: (param as FollowListRouteParam).kind,
          pageTitle: (param as FollowListRouteParam).title,
          onBack: () => {
            this.popNavigation();
          },
          onOpenUser: (user: User) => {
            this.openUserProfile(user.username, user.displayName ?? '', user.avatarTemplate ?? '', user.id);
          }
        })
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.CHAT && isChatRouteParam(param)) {
      NavDestination() {
        ChatPage({
          bridge: this.bridge,
          channelId: (param as ChatRouteParam).channelId,
          title: (param as ChatRouteParam).title ?? '',
          currentUser: this.chatCurrentUser(),
          onBack: () => {
            this.popNavigation();
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.PLACEHOLDER) {
      // 双栏右详情栏的空占位:仅在宽屏未选帖子时垫在栈底,让右栏显示品牌空态而非系统默认空白。
      NavDestination() {
        Column() {
          Image($r('app.media.app_logo'))
            .width(64)
            .height(64)
            .margin({ bottom: 16 })
            .accessibilityLevel('no')
          Text(AppConstants.APP_NAME)
            .fontSize(30)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_secondary'))
          Text('从左侧选择一个帖子开始阅读')
            .fontSize(15)
            .fontColor($r('app.color.text_tertiary'))
            .margin({ top: 12 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor($r('app.color.page_bg'))
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === AppRouteName.RED_ENVELOPE && isRedEnvelopeRouteParam(param)) {
      RedEnvelopePage({
        envelopeId: (param as RedEnvelopeRouteParam).id,
        onBack: () => { this.popNavigation(); },
        onOpenWeb: (url: string) => { this.openWebPage(url); }
      })
    } else if (name === AppRouteName.CREDIT_HISTORY) {
      CreditHistoryPage({
        onBack: () => { this.popNavigation(); },
        onOpenWeb: (url: string, title: string) => this.openWebPage(url, title),
        onOpenEnvelope: (id: string) => {
          if (RedEnvelopeLink.isValidId(id)) {
            this.navPathStack.pushPath(new NavPathInfo(AppRouteName.RED_ENVELOPE, buildRedEnvelopeRouteParam(id)));
          }
        },
        onLogin: () => {
          this.navPathStack.pushPath(new NavPathInfo(AppRouteName.LDC_CREDIT, buildLdcCreditRouteParam(true)));
        }
      })
    } else if (name === AppRouteName.LDC_CREDIT && isLdcCreditRouteParam(param)) {
      LdcCreditPage({
        startLogin: (param as LdcCreditRouteParam).startLogin,
        scroller: this.ldcCreditScroller,
        onOpenHistory: () => {
          this.navPathStack.pushPath(new NavPathInfo(AppRouteName.CREDIT_HISTORY, undefined));
        },
        onBack: () => {
          this.popNavigation();
        }
      })
    } else {
      NavDestination() {
        Column() {
          Text('页面不存在')
            .fontSize(18)
            .fontColor($r('app.color.text_primary'))
          Button('返回')
            .margin({ top: 16 })
            .onClick(() => {
              this.popNavigation();
            })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor($r('app.color.page_bg'))
      }
      .hideTitleBar(true)
      // NavDestination 自身背景默认铺满含状态栏区域;统一为 page_bg,让各二级页顶部状态栏
      // 与页内头部/导航栏同色(否则暗色下露出默认浅底,与内容不一致)。
      .backgroundColor($r('app.color.page_bg'))
    }
  }

  @Builder
  private RootSheetBuilder() {
    if (this.activeSheet === RootSheet.CHALLENGE) {
      CfChallengePage({
        bridge: this.bridge,
        onClose: () => {
          this.closeChallengePage();
        },
        onChallengeResolved: () => {
          this.handleChallengeResolved();
        }
      })
    } else {
      LoginPage({
        onClose: () => {
          this.closeLoginPage();
        },
        onLoginSuccess: () => {
          this.handleLoginSuccess();
        }
      })
    }
  }

  private rootSheetBlurStyle(): BlurStyle {
    return this.activeSheet === RootSheet.LOGIN ? BlurStyle.Regular : BlurStyle.NONE;
  }

  @Builder
  private HomeRoot() {
    HomePage({
      homeTopRequest: this.homeTopRequest,
      onOpenLink: (url: string) => this.handleOpenLink(url),
      nativeGuest: this.nativeGuest,
      bridge: this.bridge,
      isArkWebReady: this.isArkWebReady,
      hostReadyEpoch: this.hostReadyEpoch,
      hostLoadFailed: this.hostLoadFailed,
      isHostConnecting: this.isHostConnecting,
      onRetryConnection: () => {
        this.retryHostConnection();
      },
      onOpenPublicReader: () => {
        this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_TOPICS, 0));
      },
      onOpenNetworkSettings: () => {
        this.navPathStack.pushPath(new NavPathInfo(AppRouteName.NETWORK_SETTINGS, buildNetworkSettingsRouteParam('homeConnection')));
      },
      accountUser: this.currentUser ?? this.getAnonymousUser(),
      isLoggedIn: this.currentUser !== undefined,
      // 侧栏自选的标签/版块单独传:它们由会话检查与通知轮询两条链路更新,不跟 accountUser 走同一份状态。
      sidebarTags: this.sidebarTags,
      sidebarCategoryIds: this.sidebarCategoryIds,
      isCheckingSession: this.isCheckingSession,
      hasCheckedSession: this.hasCheckedSession,
      onAccountClick: () => {
        this.handleAccountClick();
      },
      // 左滑跟手拉出个人中心:手势在 HomePage,导航栈在这里,故三个阶段由它上抛给宿主驱动。
      onProfileSwipeStart: () => {
        this.handleProfileSwipeStart();
      },
      onProfileSwipeUpdate: (progress: number) => {
        this.handleProfileSwipeUpdate(progress);
      },
      onProfileSwipeEnd: (progress: number, velocity: number) => {
        this.handleProfileSwipeEnd(progress, velocity);
      },
      onSessionRecheck: () => {
        this.recheckSessionIfNeeded();
      },
      onOpenNotifications: () => {
        this.navPathStack.pushPath(new NavPathInfo(AppRouteName.NOTIFICATIONS, buildNotificationsRouteParam('homeBell')));
      },
      onOpenSearch: () => {
        this.openSearch();
      },
      onOpenCategories: () => {
        this.handleBottomTabSelect(BottomTabId.CATEGORIES);
      },
      readPendingScope: () => {
        const pending: TopicListQuery | undefined = this.pendingHomeScope;
        this.pendingHomeScope = undefined;
        return pending;
      },
      onActiveScopeMirror: (category?: TopicCategory, tag?: TopicTag) => {
        this.activeHomeCategory = category;
        this.activeHomeTag = tag;
        bumpTick(CATEGORIES_HOST_TICK);
      },
      onOpenFollowingFeed: () => {
        this.openFollowingFeed();
      },
      onTopicClick: (topic: Topic) => {
        this.selectTopicFromMaster(topic.id, topic.slug, topic.title);
      },
      onOpenTopicById: (topicId: number, postNumber?: number) => {
        this.selectTopicFromMaster(topicId, undefined, undefined, postNumber, postNumber !== undefined);
      },
      onOpenTopicAtPost: (topic: Topic, postNumber: number) => {
        this.selectTopicFromMaster(topic.id, topic.slug, topic.title, postNumber);
      },

    })
    .width('100%')
    .height('100%')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
    // 视差:跟手期间首页左移,补上自绘转场缺失的层次感
    // (系统默认转场自带这层,一旦用 customNavContentTransition 接管就得自己画,否则首页完全静止)。
    // 百分比相对自身宽度,不必测屏宽。手势闸关闭时恒复位,点头像那条路不受影响。
    //
    // 曾经这里还配了一笔 .brightness 压暗(幅度 0.08)。已移除:brightness 是颜色滤镜,即便手势不活动、
    // 值恒为 1,修饰符也常年挂在首页根节点上,让整棵首页子树走离屏合成——每次 pop 回首页的转场都要
    // 为此掉帧(首页列表越长越明显)。而那 8% 压暗只在跟手拖动的几百毫秒内、且首页仅露出左侧 25% 时
    // 可见,实测拿掉后观感无差别。日后若想把压暗找回来,别再用滤镜:改成仅 profileSwipeActive 期间
    // 挂载的半透明黑色浮层(opacity 跟 progress 走),静止态节点根本不在树上,零常驻成本。
    .translate({ x: this.profileSwipeActive ? `${-SWIPE_PARALLAX_RATIO * 100 * this.profileSwipeProgress}%` : 0 })
  }

  private openLoginPage(): void {
    // 弹层已开(CF 挑战/上一轮兜底)时不打断:与 openChallengeSheet/challenge-required 守卫一致。
    // 新接入的全局 LoginGate.requestLogin 可从任意深层页触发,防止覆盖正在进行的静默过盾。
    if (this.isSheetVisible) {
      return;
    }
    if (this.nativeGuest) DohManager.ensureWebEngine(this.hostContext());
    this.activeSheet = RootSheet.LOGIN;
    this.isSheetVisible = true;
  }

  private closeLoginPage(): void {
    this.isSheetVisible = false;
    this.activeSheet = RootSheet.NONE;
  }

  private closeChallengePage(): void {
    this.isSheetVisible = false;
    this.activeSheet = RootSheet.NONE;
  }

  private openTopicDetail(topic: Topic): void {
    this.openTopicDetailById(topic.id, topic.slug, topic.title);
  }

  // 按帖子 ID 跳转详情的通用入口(slug/title 可选,缺省时详情页按 id 加载)。
  // targetPostNumber:定位楼号(未读徽标/通知);highlightTarget:落地后短暂高亮目标楼(通知)。
  private openTopicDetailById(topicId: number, slug?: string, title?: string, targetPostNumber?: number, highlightTarget?: boolean): void {
    Log.i(`${LOG_TAG} open topic detail topicId=${topicId} title=${title ? title : ''} target=${targetPostNumber ?? 0}`);
    this.navPathStack.pushPath(new NavPathInfo(
      AppRouteName.TOPIC_DETAIL,
      buildTopicDetailRouteParam(topicId, slug, title ? title : '', targetPostNumber, highlightTarget)
    ));
  }

  // 左栏(navBar)发起的选帖。宽屏 Split 下左栏与右栏并排常驻、列表一直可点,若沿用 push
  // 就是每点一次往右栏摞一层([占位,详情,详情,…]),返回键要按十几次才退得出,且旧详情页
  // 连同各自的正文和图片缓存都悬着不释放。故宽屏改走「清回占位基座 + 压入新详情」:
  // 栈深恒为 2,点一百次也是 2,返回一次即回占位空态。
  // 窄屏(手机 / 平板竖屏)是 Stack 单栏,详情盖满屏、左栏根本点不到,原样 push,与改前完全一致。
  private selectTopicFromMaster(topicId: number, slug?: string, title?: string, targetPostNumber?: number, highlightTarget?: boolean): void {
    if (!this.appIsWide) {
      this.openTopicDetailById(topicId, slug, title, targetPostNumber, highlightTarget);
      return;
    }
    // 点的就是右栏正显示的那一帖 → 短路。否则白白重建详情页:Web 重载、滚动位置归零。
    if (this.isTopicOnTop(topicId, targetPostNumber)) {
      return;
    }
    Log.i(`${LOG_TAG} master select topicId=${topicId} target=${targetPostNumber ?? 0} depth=${this.navPathStack.size()}`);
    this.resetWideContentToPlaceholder();
    // 两次栈操作同帧合并,占位页拿不到渲染机会,不会闪;分栏换选中项本也不该有推入动效。
    this.navPathStack.pushPath(new NavPathInfo(
      AppRouteName.TOPIC_DETAIL,
      buildTopicDetailRouteParam(topicId, slug, title ? title : '', targetPostNumber, highlightTarget)
    ), false);
  }

  // 把右栏清成只剩占位基座。占位不在栈里(竖屏期间被 removeByName 清掉、转回横屏时 size()≠0
  // 未补垫的遗留栈)则就地重建——反正本就要整个换掉右栏内容,顺手自愈这条路径。
  private resetWideContentToPlaceholder(): void {
    const baseIndex: number = this.navPathStack.getAllPathName().indexOf(AppRouteName.PLACEHOLDER);
    if (baseIndex >= 0) {
      this.navPathStack.popToIndex(baseIndex, false);
    } else {
      this.navPathStack.clear(false);
      this.navPathStack.pushPathByName(AppRouteName.PLACEHOLDER, undefined, false);
    }
  }

  // 右栏栈顶是否已是目标帖。定位楼号也要一致——点未读徽标是要跳到另一楼,不算同一目标。
  private isTopicOnTop(topicId: number, targetPostNumber?: number): boolean {
    const names: string[] = this.navPathStack.getAllPathName();
    const topIndex: number = names.length - 1;
    if (topIndex < 0 || names[topIndex] !== AppRouteName.TOPIC_DETAIL) {
      return false;
    }
    const param: Object | undefined = this.navPathStack.getParamByIndex(topIndex) as Object | undefined;
    if (!isTopicDetailRouteParam(param)) {
      return false;
    }
    const top: TopicDetailRouteParam = param as TopicDetailRouteParam;
    return top.topicId === topicId && top.targetPostNumber === targetPostNumber;
  }

  // 正文链接优先压入当前导航栈，未支持的目标保留原链接。
  private handleOpenLink(url: string): void {
    const target: LinkTarget = LinkRouter.resolve(url);
    if (target.kind === LinkTargetKind.USER_SECTION) {
      this.navPathStack.pushPath(buildUserSectionPath(target));
      return;
    }
    if (target.kind === LinkTargetKind.RED_ENVELOPE && target.redEnvelopeId) {
      this.navPathStack.pushPath(new NavPathInfo(AppRouteName.RED_ENVELOPE, buildRedEnvelopeRouteParam(target.redEnvelopeId)));
      return;
    }
    if (target.kind === LinkTargetKind.TOPIC && target.topicId !== undefined) {
      Log.i(`${LOG_TAG} link -> native topic detail topicId=${target.topicId}`);
      this.openTopicDetailById(target.topicId, undefined, undefined, target.postNumber, target.postNumber !== undefined);
      return;
    }
    if (target.kind === LinkTargetKind.USER && target.username !== undefined) {
      Log.i(`${LOG_TAG} link -> native user profile username=${target.username}`);
      // 资料由主页自己按 username 拉,这里没有 displayName/头像可透传。
      this.openUserProfile(target.username, '', '', 0);
      return;
    }
    if (target.kind === LinkTargetKind.DOWNLOAD) {
      this.startDownload(target.url);
      return;
    }
    this.openWebPage(target.url);
  }

  // 推送/深链只接受主站的 HTTPS 精确来源；普通正文外链仍由 handleOpenLink/openWebPage 处理。
  private redirectPushRouteToItsForum(route: PushNotificationRoute): boolean {
    if (route.siteHost === 'linux.do' && /^https:\/\/linux\.do(?:[/?#]|$)/i.test(route.url)) {
      return false;
    }
    PushNotificationNavigationEventBus.clearPending(route.id);
    this.showToast('已忽略非 Linux.DO HTTPS 来源的通知或链接');
    return true;
  }

  private handlePushNotificationRoute(route: PushNotificationRoute): void {
    if (this.redirectPushRouteToItsForum(route)) {
      return;
    }
    PushNotificationNavigationEventBus.clearPending(route.id);
    const target: LinkTarget = LinkRouter.resolve(route.url);
    Log.i(`${LOG_TAG} push route path=${describePushNotificationRoute(route)} kind=${target.kind}`);
    if (target.kind === LinkTargetKind.USER_SECTION) {
      this.navPathStack.pushPath(buildUserSectionPath(target));
      return;
    }
    if (target.kind === LinkTargetKind.TOPIC && target.topicId !== undefined) {
      // 走 selectTopicFromMaster 而非 openTopicDetailById:宽屏(平板横屏)下它会先清回占位基座
      // 再压栈,栈深恒为 2。否则连点多条推送会把详情页一层层摞上去,要按同样次数返回键才退得出来,
      // 且每层的 Web 引擎都悬着不释放。窄屏时它内部自动回退到 openTopicDetailById。
      this.selectTopicFromMaster(target.topicId, undefined, route.title, target.postNumber, target.postNumber !== undefined);
      // 点推送即视为已看这条通知:把它标为已读并把铃铛未读数减 1。即发即忘,不阻塞打开帖子。
      this.markPushNotificationRead(target.topicId, target.postNumber);
      return;
    }
    if (target.kind === LinkTargetKind.USER && target.username !== undefined) {
      this.openUserProfile(target.username, '', '', 0);
      return;
    }
    const address: string | undefined = WebAddress.absolute(target.url);
    if (!address) return;
    this.getUIContext().showAlertDialog({
      title: '打开 Linux.DO 页面？',
      message: '此网页将在邻度内打开。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '打开', action: () => this.openWebPage(address, route.title) }
    });
  }

  // 点推送即视为看过这条通知:反查该帖对应通知并标记已读,同时把铃铛未读数乐观减 1。
  // 委托给 notificationService(它持有 bridge 与未读数总线)。即发即忘,不阻塞打开帖子。
  private markPushNotificationRead(topicId: number, postNumber?: number): void {
    this.notificationService.markPushNotificationRead(topicId, postNumber);
  }

  // 附件下载:交给 host webview 的原生下载委托(带会话 Cookie、跟随重定向)。结果经 DownloadEventBus 回调。
  private startDownload(url: string): void {
    if (this.nativeGuest) {
      this.openLoginPage();
      return;
    }
    const started: boolean = this.bridge.startDownload(url);
    if (started) {
      this.showToast('开始下载…');
    } else {
      // 「宿主」指常驻的隐藏 WebView，同样是内部词。用户需要的只是「再等一下就能下载」。
      this.showToast('无法下载：请求环境尚未就绪');
    }
  }

  // 下载完成/失败:toast 反馈;成功则拉起系统「打开方式/分享」,弥补文件在沙箱内、系统「文件」App 不可见。
  private handleDownloadResult(result: DownloadResult): void {
    this.showToast(result.message);
    if (!result.success) {
      return;
    }
    const context: common.UIAbilityContext | undefined =
      this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    const onFailure = (): void => { this.showToast('附件已下载，但无法打开文件'); };
    if (context) {
      DownloadService.openWithSystem(context, result.filePath, onFailure);
    } else {
      onFailure();
    }
  }









  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  private openWebPage(url: string, title: string = ''): void {
    const param: WebRouteParam | undefined = buildWebRouteParam(url, title);
    if (param) this.navPathStack.pushPath(new NavPathInfo(AppRouteName.WEB, param));
  }

  // 打开原生聊天页(直聊频道)。channelId 为 /chat/api/me/channels 的直聊频道 id。
  private openChat(channelId: number, title: string): void {
    if (!Number.isFinite(channelId) || channelId <= 0) {
      return;
    }
    Log.i(`${LOG_TAG} open chat channel=${channelId}`);
    const u: User | undefined = this.currentUser;
    this.navPathStack.pushPath(new NavPathInfo(AppRouteName.CHAT, buildChatRouteParam(
      channelId, title,
      u?.id, u?.username, u?.avatarTemplate, u?.displayName
    )));
  }

  // 当前登录者(用于聊天页渲染「自己/对方」气泡)。未登录时回 undefined(聊天页按匿名处理)。
  private chatCurrentUser(): User | undefined {
    return this.currentUser ?? undefined;
  }

  // 每次 push 都由参数工厂创建新对象；仅发起实例仍在栈顶时才允许异步完成关闭。
  // 不用路由名/用户名判等，否则系统返回后新建的同名页面仍会被旧回包弹走。
  private isTopRouteParam(param: Object | undefined): boolean {
    const size: number = this.navPathStack.size();
    return param !== undefined && size > 0 && this.navPathStack.getParamByIndex(size - 1) === param;
  }

  private popOwnedRoute(param: Object | undefined): boolean {
    if (!this.isTopRouteParam(param)) {
      return false;
    }
    this.navPathStack.pop();
    return true;
  }

  private popNavigation(): void {
    this.navPathStack.pop();
  }

  // ===== 底部飞书式导航栏 =====
  // 通过 Navigation interception 的 didShow 跟踪栈顶:一级 tab(话题/板块/消息/我的)
  // 在 navBar 或对应路由在栈顶时显示 TabBar,进详情/Web/设置等二级页隐藏。
  private installBottomTabInterception(): void {
    if (this.bottomTabInterceptionSet) {
      return;
    }
    this.navPathStack.setInterception({
      didShow: (from: NavDestinationContext | NavBar, to: NavDestinationContext | NavBar) => {
        this.syncBottomTabForTop(to);
      }
    });
    this.bottomTabInterceptionSet = true;
  }

  // 据栈顶内容同步 TabBar 显隐与选中态。
  private syncBottomTabForTop(to: NavDestinationContext | NavBar): void {
    // 首页:栈顶就是 navBar(非 NavDestination)。宽屏时 TabBar 是否显示交给 build()
    // 的 !appIsWide 即时合成(旋转/分屏切换无需等一次路由事件)。
    if (to === 'navBar') {
      this.showBottomTab = true;
      this.bottomTabIndex = BottomTabId.HOME;
      return;
    }
    // 一级 tab 的 NavDestination:显示并同步选中。其余一律隐藏。
    const ctx: NavDestinationContext = to as NavDestinationContext;
    const topName: string = ctx.pathInfo.name;
    if (topName === AppRouteName.CATEGORIES) {
      this.showBottomTab = true;
      this.bottomTabIndex = BottomTabId.CATEGORIES;
      return;
    }
    if (topName === AppRouteName.NOTIFICATIONS) {
      this.showBottomTab = true;
      this.bottomTabIndex = BottomTabId.NOTIFICATIONS;
      return;
    }
    if (topName === AppRouteName.PROFILE) {
      this.showBottomTab = true;
      this.bottomTabIndex = BottomTabId.PROFILE;
      return;
    }
    this.showBottomTab = false;
  }

  // Navigation 会保留目的页子树,普通输入属性不能保证跨账号/恢复时更新。
  // 这里只发内存变更信号,中心经 getter 读取根页的实时会话,不使用旧路由携带的用户名。
  private onMessageCenterHostChanged(): void {
    bumpTick(MESSAGE_CENTER_HOST_TICK);
    bumpTick(CATEGORIES_HOST_TICK);
  }

  private readCategoriesHostState(): CategoriesHostState {
    return {
      isLoggedIn: this.currentUser !== undefined,
      isArkWebReady: this.isArkWebReady,
      hostReadyEpoch: this.hostReadyEpoch,
      hostLoadFailed: this.hostLoadFailed,
      isHostConnecting: this.isHostConnecting,
      sidebarCategoryIds: this.sidebarCategoryIds,
      sidebarTags: this.sidebarTags,
      activeCategoryId: this.activeHomeCategory?.id,
      activeTagName: this.activeHomeTag?.name
    };
  }

  private applyCategoryScopeFromTab(category?: TopicCategory, tag?: TopicTag): void {
    const query: TopicListQuery = createDefaultTopicListQuery();
    query.category = category;
    query.tag = tag;
    this.pendingHomeScope = query;
    this.popHomeFromTab();
    bumpTick(HOME_PENDING_SCOPE_TICK_KEY);
  }

  private composeInCategoryFromTab(category: TopicCategory): void {
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    const query: TopicListQuery = createDefaultTopicListQuery();
    query.category = category;
    this.pendingHomeScope = query;
    this.popHomeFromTab();
    bumpTick(HOME_PENDING_SCOPE_TICK_KEY);
    AppStorage.setOrCreate(HOME_COMPOSE_CATEGORY_ID_KEY, category.id);
    AppStorage.setOrCreate(HOME_COMPOSER_REQUEST_KEY, true);
  }

  private readMessageCenterHostState(): MessageCenterHostState {
    return {
      username: this.currentUser?.username ?? '',
      isLoggedIn: this.currentUser !== undefined,
      isCheckingSession: this.isCheckingSession,
      hasCheckedSession: this.hasCheckedSession,
      sessionCheckFailed: this.lastSessionCheckFailed,
      isArkWebReady: this.isArkWebReady,
      hostReadyEpoch: this.hostReadyEpoch
    };
  }

  // 认领并执行长按图标的快捷入口。@Watch(热启动)与 aboutToAppear(冷启动)共用这一个入口。
  //
  // 顺序要紧:**先清令牌再执行**。两个触发点可能连着来(热启动时 @Watch 先触发、用户随后
  // 切回前台又走一遍挂载路径),令牌留着就会把同一个动作执行两遍(编辑器弹两次 / tab 反复跳)。
  private consumeQuickAction(): void {
    const stored: string = (AppStorage.get(QUICK_ACTION_KEY) as string | undefined) ?? '';
    const action: string = quickActionOfToken(stored, Date.now());
    if (action.length === 0) {
      // 没有可执行的动作(无令牌 / 陈旧 / 未知值)。**只在确实存着东西时**才清:
      // 本方法同时挂在 @StorageProp(QUICK_ACTION_KEY) 的 @Watch 上,而自己又会写这个键 ——
      // 若每次都无脑写一遍 '',空值→空值的写入可能再触发一次 @Watch,形成自我回调的空转。
      // 加这一道"变了才写"就把链条断在第二次。
      if (stored.length > 0) {
        AppStorage.setOrCreate(QUICK_ACTION_KEY, '');
      }
      return;
    }
    // 有动作:先清令牌再执行(同上,@Watch 会再进来一次,但那次读到空值走上面的早退分支)。
    AppStorage.setOrCreate(QUICK_ACTION_KEY, '');
    Log.i(`${LOG_TAG} quick action ${action}`);
    if (action === QUICK_ACTION_SEARCH) {
      this.openSearch();
      return;
    }
    if (action === QUICK_ACTION_NOTIFICATIONS) {
      this.navPathStack.pushPath(new NavPathInfo(AppRouteName.NOTIFICATIONS, buildNotificationsRouteParam('quickAction')));
      return;
    }
    if (action === QUICK_ACTION_COMPOSE) {
      // 发帖编辑器长在 HomePage 的 Stack 里:栈顶若压着「我的」/通知，编辑器会开在下一页
      // **下面**看不见。与 CATEGORIES 分支同一处理 —— 先清栈回首页，再请首页开编辑器。
      if (this.navPathStack.size() > 0) {
        this.navPathStack.clear(false);
      }
      // 置真而不是 bump:首页可能还没挂载(冷启动父先于子),要让它挂载时也能看见这个请求。
      AppStorage.setOrCreate(HOME_COMPOSER_REQUEST_KEY, true);
    }
  }

  // TabBar 点击分发:切到对应一级页。已在该 tab 时(首页场景)不重复 push。
  private handleBottomTabSelect(tab: BottomTabId): void {
    switch (tab) {
      case BottomTabId.HOME:
        this.popHomeFromTab();
        break;
      case BottomTabId.CATEGORIES: {
        const names: string[] = this.navPathStack.getAllPathName ? this.navPathStack.getAllPathName() : [];
        const topName: string = names.length > 0 ? names[names.length - 1] : '';
        if (topName === AppRouteName.CATEGORIES) {
          break;
        }
        const info: NavPathInfo = new NavPathInfo(AppRouteName.CATEGORIES, buildCategoriesRouteParam('bottomTab'));
        if ((topName === AppRouteName.NOTIFICATIONS || topName === AppRouteName.PROFILE) && this.navPathStack.replacePath) {
          this.navPathStack.replacePath(info, false);
        } else if (this.navPathStack.size() === 0) {
          this.navPathStack.pushPath(info, false);
        } else {
          this.navPathStack.pushPath(info);
        }
        break;
      }
      case BottomTabId.NOTIFICATIONS: {
        const names: string[] = this.navPathStack.getAllPathName ? this.navPathStack.getAllPathName() : [];
        const topName: string = names.length > 0 ? names[names.length - 1] : '';
        if (topName === AppRouteName.NOTIFICATIONS) {
          break;
        }
        const info: NavPathInfo = new NavPathInfo(AppRouteName.NOTIFICATIONS, buildNotificationsRouteParam('bottomTab'));
        if ((topName === AppRouteName.CATEGORIES || topName === AppRouteName.PROFILE) && this.navPathStack.replacePath) {
          this.navPathStack.replacePath(info, false);
        } else if (this.navPathStack.size() === 0) {
          this.navPathStack.pushPath(info, false);
        } else {
          this.navPathStack.pushPath(info);
        }
        break;
      }
      case BottomTabId.PROFILE: {
        const names: string[] = this.navPathStack.getAllPathName ? this.navPathStack.getAllPathName() : [];
        const topName: string = names.length > 0 ? names[names.length - 1] : '';
        if (topName === AppRouteName.PROFILE) {
          break;
        }
        const info: NavPathInfo = new NavPathInfo(AppRouteName.PROFILE, buildProfileRouteParam('bottomTab'));
        if ((topName === AppRouteName.CATEGORIES || topName === AppRouteName.NOTIFICATIONS) && this.navPathStack.replacePath) {
          this.navPathStack.replacePath(info, false);
        } else if (this.navPathStack.size() === 0) {
          this.navPathStack.pushPath(info, false);
        } else {
          this.navPathStack.pushPath(info);
        }
        break;
      }
    }
  }

  // 回首页:首页是 navBar(不占栈),栈内任何内容都挡住首页。全部清空即回首页。
  // 宽屏双栏的 PLACEHOLDER 占位仅在 TabBar 显示时不存在(TabBar 宽屏隐藏),clear 无副作用。
  private popHomeFromTab(): void {
    if (this.navPathStack.size() > 0) {
      this.navPathStack.clear(false);
    }
    this.bottomTabIndex = BottomTabId.HOME;
  }

  // 宽<->窄切换时的右栏占位同步:
  //  · 宽屏(Split)且内容栈为空 → 垫入 PLACEHOLDER 当栈底,右栏显示品牌空态而非系统空白;
  //    垫在栈底后,后续打开的帖子 push 在其上,返回到底即回到占位,不会退成空白。
  //  · 窄屏(Stack / 手机)→ 移除所有 PLACEHOLDER,保证手机返回栈干净、绝不出现占位页。
  private onWideChanged(): void {
    this.syncWidePlaceholder();
  }

  private syncWidePlaceholder(): void {
    if (this.appIsWide) {
      if (this.navPathStack.size() === 0) {
        // 无动画压入,避免占位页出现时的推入动效。
        this.navPathStack.pushPathByName(AppRouteName.PLACEHOLDER, undefined, false);
      }
    } else {
      this.navPathStack.removeByName(AppRouteName.PLACEHOLDER);
    }
  }

  // 图片浏览器开关:详情页经 onOpenImages 回调冒泡上来触发。开关场动效在 ImageViewer 内部
  // (hero 从列表原位飞入 / 飞回,拿不到源节点几何时降级淡入淡出),这里只负责挂载与卸载。
  // 窗口常驻全屏布局(ImmersiveWindow),浮层在 Navigation 之外天然铺满物理屏——无须切窗口模式、
  // 无须背景补偿。这里只做一件窗口级小事:预览期间隐藏状态栏(时间/电量不印在图上),关闭时恢复。
  //
  // 隐藏/恢复的时机要卡在「浮层已经盖满屏」的窗口内(onCovered / onRevealing),不能跟着
  // 挂载卸载走:详情页标题栏是 HdsNavigation,开了 avoidLayoutSafeArea 会实时读系统安全区,
  // 状态栏一隐藏它就自己往上塌一个状态栏高度——这个重排 suppressInsetSync 管不着
  // (那只冻结喂给内容 spacer 的 AppStorage 镜像),只能靠不透明黑底盖住它发生的那一帧。
  private openImageViewer(images: ViewerImage[], startIndex: number): void {
    this.viewerImages = images;
    this.viewerStartIndex = startIndex;
    // 镜像可见态:预览打开期间系统返回键由 Index @Entry 拦截(翻回上一张/首图关闭)。
    AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, true);
    // 先暂停插图同步,之后隐藏状态栏的归零事件不落到背景 padding 上。
    ImmersiveWindow.suppressInsetSync(true);
    // 窗口引用先拿着(异步),等入场动效放完再真正动系统栏。
    window.getLastWindow(this.hostContext()).then((win: window.Window) => {
      this.viewerWindow = win;
    }).catch(() => {});
    // 直接挂载,不套动画:hero 飞入由 ImageViewer 自己跑(它首帧就渲染成源图大小)。
    this.showImageViewer = true;
  }

  // 入场动效已放完、黑底铺满:此刻才隐藏状态栏,底层标题栏的塌陷藏在黑底底下。
  private onImageViewerCovered(): void {
    const win: window.Window | undefined = this.viewerWindow;
    if (win === undefined || this.viewerBarHidden) {
      return;
    }
    this.viewerBarHidden = true;
    win.setWindowSystemBarEnable(['navigation']).catch(() => {});
    // 底部手势条图标改白,黑底上可见。
    win.setWindowSystemBarProperties({
      navigationBarContentColor: '#FFFFFF'
    }).catch(() => {});
  }

  // 退场动效即将开始、黑底还满着:趁现在把状态栏还回去,标题栏塌回原位那一帧同样被盖住。
  // 入场动效没放完就被关掉时 viewerBarHidden 还是 false,这里什么都不用做。
  private onImageViewerRevealing(): void {
    const win: window.Window | undefined = this.viewerWindow;
    if (win === undefined || !this.viewerBarHidden) {
      return;
    }
    this.viewerBarHidden = false;
    // 恢复状态栏显示;图标色统一走 ImmersiveWindow 按当前主题基线恢复。
    win.setWindowSystemBarEnable(['status', 'navigation']).catch(() => {});
    const dark: boolean = (AppStorage.get(APP_IS_DARK_STORAGE_KEY) as boolean | undefined) ?? false;
    ImmersiveWindow.applyBarContentColor(dark);
  }

  // 他人主页的私信浮层打开时消费返回键(bump tick 让 UserProfilePage 关浮层);未开则放行默认 pop。
  private consumeProfilePmBack(): boolean {
    const visible: boolean = (AppStorage.get(PROFILE_PM_VISIBLE_KEY) as boolean | undefined) ?? false;
    if (visible) {
      bumpTick(PROFILE_PM_BACK_TICK_KEY);
      return true;
    }
    return false;
  }

  // 资料保存成功后触发一次会话重查:名字/昵称等当前用户字段重新拉取,
  // 全局 currentUser(@Prop 下推)与 ProfilePage 一并同步。登出者不在这里(仅登录态有入口)。
  private bumpSessionForProfileEdit(): void {
    if (this.currentUser === undefined) {
      return;
    }
    this.checkCurrentUser();
  }

  // 草稿页的续写浮层打开时消费返回键(bump tick 让 DraftsPage 关浮层);未开则放行默认 pop。
  private consumeDraftsBack(): boolean {
    const visible: boolean = (AppStorage.get(DRAFTS_COMPOSER_VISIBLE_KEY) as boolean | undefined) ?? false;
    if (visible) {
      bumpTick(DRAFTS_COMPOSER_BACK_TICK_KEY);
      return true;
    }
    return false;
  }

  // 详情页返回键统一入口:先看最上层图片预览,再看全屏编辑器浮层(交详情页一镜回落)。
  // 都没开返回 false 放行默认 pop(弹掉详情页)。挂在详情页 NavDestination 的 onBackPressed 上。
  private consumeTopicDetailBack(): boolean {
    if (this.consumeViewerBack()) {
      return true;
    }
    const composerVisible: boolean = (AppStorage.get(COMPOSER_OVERLAY_VISIBLE_KEY) as boolean | undefined) ?? false;
    if (composerVisible) {
      bumpTick(COMPOSER_OVERLAY_BACK_TICK_KEY);
      return true;
    }
    return false;
  }

  // 图片预览打开时消费返回键:bump 信号计数,交 ImageViewer 决定翻回上一张还是关闭;
  // 未打开时返回 false 放行默认 pop。挂在详情页 NavDestination 的 onBackPressed 上。
  private consumeViewerBack(): boolean {
    if (!this.showImageViewer) {
      return false;
    }
    bumpTick(IMAGE_VIEWER_BACK_TICK_KEY);
    return true;
  }

  private closeImageViewer(): void {
    AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, false);
    // 常规路径下状态栏已在 onRevealing 还回去了;这里兜底,防止某条路径没走到那一步就卸载。
    this.onImageViewerRevealing();
    this.viewerWindow = undefined;
    // 恢复插图同步:状态栏重新出现触发的 avoidAreaChange 会把插图写回(与预览前同值,padding 不动)。
    ImmersiveWindow.suppressInsetSync(false);
    // onClose 由 ImageViewer 在退场动效播完后才回调,这里直接卸载即可。
    this.showImageViewer = false;
  }

  // 搜索 Flow 开关:根 Stack 覆盖层负责首页搜索图标 -> 搜索页图标的一镜到底;
  // 搜索结果 -> 详情 -> Web 由 SearchFlow 内部 Navigation 承载,不进入主 Navigation 栈。
  private openSearch(): void {
    if (this.showSearchFlow) {
      return;
    }
    this.getUIContext().animateTo({ duration: 280, curve: Curve.Friction }, () => {
      AppStorage.setOrCreate(SEARCH_OVERLAY_VISIBLE_KEY, true);
      this.searchFlowMounted = true;
      this.showSearchFlow = true;
    });
  }

  // 关注动态:楼层流,按当前登录用户名取(/follow/posts/{username} 只允许看自己)。
  // 未登录时直接把空用户名带过去,页面会显示「登录后即可查看」而不是打一个必然 401 的请求。
  private openFollowingFeed(): void {
    const username: string = this.currentUser !== undefined ? this.currentUser.username : '';
    this.navPathStack.pushPath(new NavPathInfo(AppRouteName.FOLLOWING_FEED,
      buildFollowingFeedRouteParam(username)));
  }

  private closeSearch(): void {
    if (!this.searchFlowMounted) {
      return;
    }
    this.getUIContext().animateTo({
      duration: 260,
      curve: Curve.Friction,
      onFinish: () => {
        if (!this.showSearchFlow) {
          this.searchFlowMounted = false;
        }
      }
    }, () => {
      AppStorage.setOrCreate(SEARCH_OVERLAY_VISIBLE_KEY, false);
      this.showSearchFlow = false;
    });
  }

  private async handleArkWebReady(): Promise<void> {
    if (this.nativeGuest || !this.activeRoot || !CurrentSite.isLinuxDo) return;
    const epoch: number = CurrentSite.epoch;
    const readySequence: number = ++this.hostReadySequence;
    this.isArkWebReady = true;
    // 宿主真就绪:清掉失败态,网络恢复监听回到静默(仅在下次真失败时才再介入)。
    this.hostLoadFailed = false;
    this.isHostConnecting = false;
    // 宿主真就绪:自增信号驱动首页重拉列表。看门狗/失败路径已提前把 isArkWebReady 置真、烧掉了
    // false→true 跳变,单靠 @Watch(isArkWebReady) 无法在真就绪时唤醒列表(会卡在失败态直到手点重试);
    // 这个独立计数专门补上「真就绪 → 自愈列表」这条路径。
    this.hostReadyEpoch++;
    // 注入沙箱上下文,让 host webview 的下载委托知道文件保存目录(filesDir/download)。
    const context: Context | undefined = this.getUIContext().getHostContext();
    if (context) {
      this.bridge.setDownloadContext(context);
    }
    // 冷启动写回认证凭据必须在首次会话检查之前:否则这一次检查一定拿到匿名结论。
    // 密钥库读取是异步的,所以这两步要串起来。
    if (this.authRestoreSiteEpoch !== epoch || this.authRestoreTask === undefined) {
      this.authRestoreSiteEpoch = epoch;
      this.authRestoreTask = this.restoreAuthCookies();
    }
    await this.authRestoreTask;
    if (!this.activeRoot || !CurrentSite.isCurrentEpoch(epoch) ||
      readySequence !== this.hostReadySequence || !this.bridge.canFetch()) return;
    this.checkCurrentUser();
    // 表情表:宿主就绪才发得出请求。命中缓存或已加载时它自己会立刻返回,可安全重复调用。
    // 不 await —— 表情缺失只是暂时看不到图,不该拖慢首屏。
    EmojiCatalogService.ensureLoaded(this.hostContext(), this.bridge);
  }

  // 宿主首屏加载失败(DoH 关 + 无代理导致 linux.do 不可达):强制解锁 UI 进入降级可导航态——
  // 首页跳出"准备环境中"、汉堡菜单出现、头像退化为可点的人像入口,用户得以进设置页开 DoH/代理自救。
  // 不必干等 DNS/连接超时(可长达 30s+)。开启 DoH 后 SessionEventBus 触发宿主重载,成功即走 onReady
  // 正常刷新列表与登录态(reloadBaseUrl 已改判 isControllerAttached,首屏失败后仍能重载)。
  private handleArkWebLoadFailed(): void {
    if (this.nativeGuest || !this.activeRoot || !CurrentSite.isLinuxDo) {
      return;
    }
    this.hostReadySequence++;
    this.isHostConnecting = false;
    Log.i(`${LOG_TAG} ArkWeb host load failed: unblock UI so user can reach DoH settings`);
    this.isArkWebReady = true;
    // 标记失败态:此后网络恢复(netAvailable / netCapabilitiesChange)会触发一次宿主重载自愈。
    this.hostLoadFailed = true;
    this.checkCurrentUser();
  }

  private ensureIconSymbolsLoaded(): void {
    const hostContext: Context | undefined = this.getUIContext().getHostContext();
    if (!hostContext) {
      Log.i(`${LOG_TAG} icon symbols load skipped: no host context`);
      return;
    }

    const iconCount: number = ensureFaIconsLoaded(hostContext.resourceManager);
    const tagIconCount: number = ensureTagIconsLoaded(hostContext.resourceManager);
    Log.i(`${LOG_TAG} icon assets loaded symbols=${iconCount} tagIcons=${tagIconCount}`);
  }

  private handleLoginSuccess(): void {
    NativeGuestPolicy.remember(this.hostContext(), false);
    if (this.nativeGuest) {
      // 新登录已经完成，不能在首次挂载账号宿主时再进行冷启动恢复。
      this.authRestoreSiteEpoch = CurrentSite.epoch;
      this.authRestoreTask = Promise.resolve();
      this.bridge.setPublicClient(undefined);
      this.isArkWebReady = false;
      this.hasCheckedSession = false;
      this.nativeGuest = false;
      SessionEventBus.notifySessionChanged();
      this.closeLoginPage();
      return;
    }
    // 会话变化会触发 host webview 重载,先关闭就绪门闩,确保随后并发的 fetch 排队到重载完成后。
    this.bridge.markHostReloading();
    // RootTabPage 自身订阅了 SessionEventBus,通知后会统一排队检查当前会话。
    SessionEventBus.notifySessionChanged();
    this.closeLoginPage();
  }

  // 只合并用户重复点击。网络设置变更仍可立刻重载,让新的配置接管当前尝试。
  private retryHostConnection(): void {
    if (!this.activeRoot || this.isHostConnecting || !CurrentSite.isLinuxDo) {
      return;
    }
    this.reloadHostForDoh();
  }

  // DoH 变更或连接重试复用会话总线:先关闭请求闸,再等待本次成功/失败回调。
  private reloadHostForDoh(): void {
    if (this.nativeGuest) {
      this.startGuestClient();
      SessionEventBus.notifySessionChanged();
      EmojiCatalogService.ensureLoaded(this.hostContext(), this.bridge);
      return;
    }
    this.hostReadySequence++;
    this.isHostConnecting = true;
    this.hostLoadFailed = false;
    this.bridge.markHostReloading();
    SessionEventBus.notifySessionChanged();
  }

  // 订阅网络状态。netAvailable=连上新网络(飞行模式关/切 Wi-Fi);
  // netCapabilitiesChange=网络能力变化(出隧道后内网校验通过,信号一直在但数据恢复的场景靠它)。
  // 两者都只在宿主处于失败态时才触发重载,故正常在线启动/切网不受影响。
  private startNetworkRecoveryWatch(): void {
    if (this.netConnection) {
      return;
    }
    try {
      const netCon: connection.NetConnection = connection.createNetConnection();
      netCon.on('netAvailable', (_netHandle: connection.NetHandle) => {
        this.handleNetworkRecovered('netAvailable');
      });
      netCon.on('netCapabilitiesChange', (_info: connection.NetCapabilityInfo) => {
        this.handleNetworkRecovered('netCapabilitiesChange');
      });
      netCon.register((error: BusinessError) => {
        if (error) {
          Log.i(`${LOG_TAG} net connection register failed code=${error.code}`);
        }
      });
      this.netConnection = netCon;
    } catch (error) {
      Log.i(`${LOG_TAG} net connection watch start failed error=${JSON.stringify(error)}`);
    }
  }

  private stopNetworkRecoveryWatch(): void {
    if (!this.netConnection) {
      return;
    }
    const netCon: connection.NetConnection = this.netConnection;
    this.netConnection = undefined;
    try {
      netCon.unregister((error: BusinessError) => {
        if (error) {
          Log.i(`${LOG_TAG} net connection unregister failed code=${error.code}`);
        }
      });
    } catch (error) {
      Log.i(`${LOG_TAG} net connection watch stop failed error=${JSON.stringify(error)}`);
    }
  }

  // 网络恢复:仅当宿主此前加载失败(冷启动即离线是唯一无自动重连入口的场景)才重载一次宿主,
  // 一并把 MessageBus 与全站数据救回来。冷却窗口内的重复上报忽略,避免网络抖动反复重载。
  private handleNetworkRecovered(source: string): void {
    // 切网(含 Wi-Fi ⇄ 移动数据)是「掉登录」的高发时刻:cf_clearance 绑 IP、cookie 探测在切网窗口
    // 最不稳。这里排一次**只升不降**的复查:可能把疑似丢失的登录态救回来,但绝不会把它清掉;
    // 真正的降级只能走 checkCurrentUser(带两振)那条路。
    this.scheduleNetworkSessionRecheck(source);
    // 网络换了,允许一次性宿主重载自愈在本段里再次生效(否则切网后的僵死连接没人救)。
    this.hasSelfHealedNetwork = false;
    if (!this.hostLoadFailed) {
      return;
    }
    const now: number = Date.now();
    if (now - this.lastNetRecoveryReloadTs < NET_RECOVERY_RELOAD_COOLDOWN_MS) {
      return;
    }
    this.lastNetRecoveryReloadTs = now;
    // 网络已回,允许启动会话检查那条自愈重载后续再次生效。
    this.hasSelfHealedNetwork = false;
    Log.i(`${LOG_TAG} network recovered (${source}), reload host to recover failed cold start`);
    this.reloadHostForDoh();
  }

  private handleAccountClick(): void {
    // 登录与否都进个人中心:未登录时该页仍有齿轮(设置→DoH)和登录入口,
    // 避免网络不通时点右上角直接弹登录、够不到 DoH 配置而被卡在门外。
    this.openProfilePage();
  }

  private openProfilePage(): void {
    this.navPathStack.pushPath(new NavPathInfo(AppRouteName.PROFILE, buildProfileRouteParam('homeAvatar')));
  }

  // 他人主页:点任意头像(帖子作者、互动圈、通知等)进来。
  // displayName/avatarTemplate 由调用方顺手透传,资料请求回来前先渲染,避免首屏跳动。
  // 点自己的头像不进这里——「我的」页有登出/设置/草稿,是另一个页面。
  private openUserProfile(username: string, displayName: string, avatarTemplate: string, userId: number): void {
    if (username.length === 0) {
      return;
    }
    if (this.currentUser !== undefined && username === this.currentUser.username) {
      this.openProfilePage();
      return;
    }
    this.navPathStack.pushPath(new NavPathInfo(AppRouteName.USER_PROFILE,
      buildUserProfileRouteParam(username, displayName, avatarTemplate, userId)));
  }

  // 从 User 对象开头像入口:各处调用点手里拿的都是 User,省得每处都拆字段。
  private openUserProfileFor(user?: User): void {
    if (!user || user.username.length === 0) {
      return;
    }
    this.openUserProfile(user.username, user.displayName ? user.displayName : '',
      user.avatarTemplate ? user.avatarTemplate : '', user.id);
  }

  private getAnonymousUser(): User {
    return {
      id: 0,
      username: ''
    };
  }

  // 删除接口已确认成功，直接更新唯一的共享角标数；会话接口可能短暂返回删除前的缓存值，
  // 因此这里不立即重查 /session/current.json。
  private handleDraftDeleted(draftKey: string): void {
    const storedCount: number | undefined = AppStorage.get<number>(PROFILE_DRAFT_COUNT_KEY);
    const draftCount: number = storedCount !== undefined ? storedCount : (this.currentUser?.draftCount ?? 0);
    const nextDraftCount: number = Math.max(0, draftCount - 1);
    AppStorage.setOrCreate(PROFILE_DRAFT_COUNT_KEY, nextDraftCount);
    Log.i(`${LOG_TAG} draft count updated key=${draftKey} ${draftCount}->${nextDraftCount}`);
  }

  // 登出已被服务端确认(DELETE /session/{username} 返回 2xx)时的本地清态。
  // 不等随后的 /session/current.json 复查:那一次若撞上 CF 盾或断网会走「失败保留上一次登录态」
  // 的兜底,登录态就卡在已经不存在的会话上。DELETE 成功即事实,本地直接落地。
  // 同时作废进行中的会话检查——它可能是登出前发出的,回来会把旧账号又写回去。
  private applyLoggedOut(): void {
    this.sessionCheckSequence++;
    this.sessionCheckQueued = false;
    this.lastSessionCheckFailed = false;
    this.anonymousStrikes = 0;
    this.stopSessionWatchdog();
    // 真登出要隔离已注销值:钉指纹 + 发 jar 删除指令。加密旧备份保留隔离直到新值覆盖,
    // 不再异步按别名销毁,避免误删重新登录刚保存的有效凭据。
    // 即使旧值仍在密钥库,恢复也会命中其指纹并跳过。
    // 不等密钥库读取:用户主动退出的界面立即落游客态;新登录只解除当前可见值的标记。
    const requestId: number = this.sessionCheckSequence;
    const epoch: number = CurrentSite.epoch;
    AuthTokenStore.revokeLocalSession(this.hostContext(), (): boolean =>
      requestId === this.sessionCheckSequence && CurrentSite.isCurrentEpoch(epoch)).catch(() => {
      Log.i(`${LOG_TAG} credential quarantine after logout did not finish`);
    });
    this.currentUser = undefined;
    this.clearIdentitySnapshot();
    this.applySidebarPrefs(undefined);
    LoginGate.setLoggedIn(false);
    LoginGate.clearUserPrivileges();
    AppStorage.setOrCreate(PROFILE_DRAFT_COUNT_KEY, 0);
    this.stopNotificationPolling();
    // 登出:清掉自愈基准,让下一个账号登录时重新兑现自己的订阅。
    this.pushCoordinator.resetReconcileState();
    Log.i(`${LOG_TAG} logged out locally applied`);
  }

  private async handleSessionRejected(event: SessionRejectedEvent): Promise<void> {
    if (event.version <= this.handledRejectedVersion || !CurrentSite.isCurrentEpoch(event.siteEpoch) ||
      event.sessionVersion !== SessionEventBus.getCurrentVersion()) {
      return;
    }
    this.handledRejectedVersion = event.version;
    Log.i(`${LOG_TAG} session rejection source=${event.source} status=${event.statusCode} confirmed=${event.anonymousConfirmed}`);
    if (event.anonymousConfirmed) {
      if (event.loggedOutByServer === true && !event.tokenDeclaredDead) {
        this.bridge.suspendMessageBus();
      }
      const requestId: number = ++this.sessionCheckSequence;
      this.sessionCheckQueued = false;
      await this.applyConfirmedAnonymous(requestId, event.tokenDeclaredDead);
      return;
    }
    // 非权威提示只触发确认,不凭普通 403/MessageBus 状态销毁凭据或清角标。
    this.bridge.suspendMessageBus();
    this.stopNotificationPolling(false);
    this.stopSessionWatchdog();
    await this.checkCurrentUser();
  }

  private async applyConfirmedAnonymous(requestId: number, tokenDeclaredDead: boolean): Promise<void> {
    const epoch: number = CurrentSite.epoch;
    if (requestId !== this.sessionCheckSequence) {
      return;
    }
    if (tokenDeclaredDead) {
      this.bridge.suspendMessageBus();
    } else {
      this.bridge.stopMessageBus();
    }
    this.stopNotificationPolling();
    this.stopSessionWatchdog();
    // 已确认匿名,界面身份立即清除。密钥库处置可跨帧,不能在等待时重新挂载旧账号面板。
    this.currentUser = undefined;
    this.sessionCheckQueued = false;
    this.anonymousStrikes = 0;
    this.lastSessionCheckFailed = false;
    this.hasSelfHealedNetwork = false;
    this.hasCheckedSession = true;
    this.clearIdentitySnapshot();
    this.applySidebarPrefs(undefined);
    LoginGate.setLoggedIn(false);
    LoginGate.clearUserPrivileges();
    AppStorage.setOrCreate(PROFILE_DRAFT_COUNT_KEY, 0);
    NotificationEventBus.publish({ unread: 0, highPriority: 0 });
    this.pushCoordinator.resetReconcileState();
    // 冷启动快照可能仍持有旧账号 active 登记；确认匿名后立即按原来源清理，不能等下一次前台。
    this.pushCoordinator.retryPendingCleanup();
    if (tokenDeclaredDead) {
      await this.handleDeadToken(requestId);
      if (requestId !== this.sessionCheckSequence || !CurrentSite.isCurrentEpoch(epoch)) {
        return;
      }
    }
    this.updateSessionWatchdog();
    Log.i(`${LOG_TAG} confirmed anonymous applied dead=${tokenDeclaredDead}`);
  }

  private async checkCurrentUser(): Promise<void> {
    if (this.nativeGuest || !this.activeRoot || !this.isArkWebReady || !CurrentSite.isLinuxDo) {
      return;
    }

    const requestId: number = this.sessionCheckSequence + 1;
    this.sessionCheckSequence = requestId;
    if (this.isCheckingSession) {
      // 新的会话事件已经发生:递增后的 requestId 会让旧请求返回时放弃写状态。
      this.sessionCheckQueued = true;
      return;
    }

    this.isCheckingSession = true;
    this.hasCheckedSession = false;
    const result: NetworkResult<SessionProbe> = await new AuthService(this.bridge).probeSession();
    if (requestId !== this.sessionCheckSequence) {
      this.isCheckingSession = false;
      this.startQueuedSessionCheckIfNeeded();
      return;
    }

    // 会话落地判据见 SessionVerdict:服务端正面证据一次即清(2xx 无 current_user,或 404 且
    // 带回 Discourse-Logged-Out),证据不足的 404 降级为 anonymous-unconfirmed 要两振才清。
    const probe: SessionProbe | undefined = result.success ? result.data : undefined;
    const verdict: SessionVerdict | undefined = probe !== undefined ? probe.verdict : undefined;
    const applyAnonymous: boolean = verdict !== undefined &&
      shouldApplyAnonymous(verdict, this.anonymousStrikes);
    if (applyAnonymous && probe !== undefined) {
      if (result.loggedOutByServer === true && probe.tokenDeclaredDead !== true) {
        this.bridge.suspendMessageBus();
      }
      // 直接落地本次证据,不能再发一次请求后丢失原始拒签头。
      const cleanup: Promise<void> = this.applyConfirmedAnonymous(requestId, probe.tokenDeclaredDead === true);
      this.isCheckingSession = false;
      this.hasCheckedSession = true;
      await cleanup;
      this.startQueuedSessionCheckIfNeeded();
      return;
    }
    if (verdict === 'logged-in' && probe !== undefined && probe.user !== undefined) {
      const user: User = probe.user;
      const identityChanged: boolean = this.currentUser?.id !== user.id || this.currentUser?.username !== user.username;
      this.anonymousStrikes = 0;
      this.lastSessionCheckFailed = false;
      this.hasSelfHealedNetwork = false;
      this.currentUser = user;
      this.saveIdentitySnapshot(user);
      AuthTokenStore.clearDeadMarks(this.hostContext());
      this.persistAuthCookies();
      this.applySidebarPrefs(user);
      AppStorage.setOrCreate(PROFILE_DRAFT_COUNT_KEY, user.draftCount !== undefined ? user.draftCount : 0);
      LoginGate.setLoggedIn(true);
      LoginGate.setUserPrivileges(
        user.trustLevel !== undefined ? user.trustLevel : 0, user.admin === true || user.moderator === true);
      // 先提交新身份再放开读者,避免 A→B 时短暂重新挂载 A 的列表。
      this.isCheckingSession = false;
      this.hasCheckedSession = true;
      Log.i(`${LOG_TAG} current user checked loggedIn=true username=${user.username} hasAvatar=${user.avatarTemplate !== undefined}`);
      NotificationEventBus.publish({
        unread: user.unreadNotifications !== undefined ? user.unreadNotifications : 0,
        highPriority: user.unreadHighPriorityNotifications !== undefined ? user.unreadHighPriorityNotifications : 0
      });
      this.startNotificationPolling();
      if (identityChanged) { this.pushCoordinator.resetReconcileState(); }
      // 先入队清旧，再协调新账号；即使新账号未开启推送，也必须清掉旧账号的中继绑定。
      this.pushCoordinator.retryPendingCleanup();
      this.pushCoordinator.reconcile(false);
      WebSessionManager.saveCookies('sessionCheck');
      this.startQueuedSessionCheckIfNeeded();
      return;
    }
    if (result.loggedOutByServer === true && result.challengeState === ChallengeState.NONE) {
      // 明确拒签但尚不能确认令牌死亡(例如 403):停自动请求,保留身份和备份待低频复查。
      this.bridge.suspendMessageBus();
      this.stopNotificationPolling(false);
      this.stopSessionWatchdog();
    }

    // 检查失败(CF 盾/网络抖动),或「探测不确定的第一振」:一律保持上一次登录态与轮询不动;
    // 只有服务端正面证据 + (必要时)第二振才真正落地成未登录。
    const previousStrikes: number = this.anonymousStrikes;
    this.anonymousStrikes = verdict !== undefined ? nextAnonymousStrikes(verdict, this.anonymousStrikes) : 0;
    this.lastSessionCheckFailed = true;
    this.isCheckingSession = false;
    this.hasCheckedSession = true;
    // 第一振(404 待确认)后立刻复探一次:第二振马上到,真登出仍是秒级落地而不是等 5 分钟。
    if (verdict === 'anonymous-unconfirmed' && previousStrikes === 0 && this.sessionConfirmTimer === -1) {
      this.sessionConfirmTimer = setTimeout(() => {
        this.sessionConfirmTimer = -1;
        Log.i(`${LOG_TAG} confirming unconfirmed anonymous (second strike)`);
        this.checkCurrentUser();
      }, SESSION_CONFIRM_DELAY_MS);
    }
    Log.i(`${LOG_TAG} current user check failed status=${result.statusCode} challenge=${result.challengeState} verdict=${verdict ?? 'n/a'} strikes=${this.anonymousStrikes}, keep previous loggedIn=${this.currentUser !== undefined}`);

    // 长时间后台回前台后,宿主 webview 的连接/DNS 解析器可能已僵死:表现为 status=0 的纯网络
    // 失败(error=network_failure),且非 CF 盾(challengeState=NONE)。这条旧连接自己不会恢复,
    // 再怎么用它重查都白搭;重载一次宿主拿一条全新连接(等价于用户手动切 DoH 触发的重载)。
    // reloadHostForDoh 会同步 bump 会话版本 → handleSessionChanged → 宿主重载完再自动重查,
    // 无需在此显式重查。每段失败只自愈一次,重载后仍失败就退回既有兜底,不再循环重载。
    const isNetworkFailure: boolean =
      result.error?.code === NetworkErrorCode.NETWORK_FAILURE &&
      result.challengeState === ChallengeState.NONE;
    if (isNetworkFailure && !this.hasSelfHealedNetwork) {
      this.hasSelfHealedNetwork = true;
      Log.i(`${LOG_TAG} network failure self-heal: reload host and recheck`);
      this.reloadHostForDoh();
    }
    this.updateSessionWatchdog();
    this.startQueuedSessionCheckIfNeeded();
  }

  private startQueuedSessionCheckIfNeeded(): void {
    if (!this.sessionCheckQueued) {
      return;
    }
    this.sessionCheckQueued = false;
    // 让当前响应先完成状态写入,再启动最新检查,避免递归叠加。
    setTimeout(() => {
      this.checkCurrentUser();
    }, 0);
  }

  /**
   * 通知轮询顺路带回来的 current_user 快照。更新侧栏,并跟进刚经鉴权请求轮换的凭据备份。
   *
   * 三条约束,少一条都会踩到会话链路:
   *  · **绝不碰登录态**。轮询是静默链路(不走 checkCurrentUser,否则头像每轮闪一次 loading),
   *    它发现真登出时走 SessionEventBus 让本页重查;这里连 currentUser 都不写。
   *  · 只在本页已认定登录、且账号 id 对得上时采纳。换号瞬间可能收到旧账号的在途快照,
   *    id 一对就挡住了。
   *  · 会话检查在飞时让路:那条链路的结果更权威,不与它抢同一份状态。
   *
   * 未读数不在这里处理:它有自己的总线(NotificationEventBus),轮询早就发过了。
   * 草稿数也不碰:删草稿是本地乐观递减的,服务端那个值可能还是删之前的缓存(见 handleDraftDeleted)。
   */
  private applyCurrentUserSnapshot(user: User): void {
    const current: User | undefined = this.currentUser;
    if (current === undefined || !LoginGate.isLoggedIn() || this.isCheckingSession || current.id !== user.id) {
      return;
    }
    this.applySidebarPrefs(user);
    // 轮询会轮换 `_t`,但 saveCookies 只保存 Chromium 那一份,不会更新密钥库备份。
    // 短暂回前台后立刻退出时,跟进定时器可能一次都没跑;冷启动就会恢复更早的旧令牌。
    // 当前账号已由本次响应确认,在这里立即跟进,不再依赖停留时长。
    this.persistAuthCookies();
  }

  // 侧栏自选数据落地。两条链路(会话检查 / 静默快照)共用,数组整体替换才能触发 @State 更新。
  private applySidebarPrefs(user?: User): void {
    this.sidebarTags = user?.sidebarTags !== undefined ? user.sidebarTags : [];
    this.sidebarCategoryIds = user?.sidebarCategoryIds !== undefined ? user.sidebarCategoryIds : [];
  }

  // 下拉刷新时的会话补查:上次检查失败,或「UI 显示匿名但持久化登录位仍为真」(误判粘住的典型形态)
  // 时重查一次;正常情况零开销。
  private recheckSessionIfNeeded(): void {
    const uiAnonymousButMaybeLoggedIn: boolean = this.currentUser === undefined && LoginGate.isLoggedIn();
    if ((this.lastSessionCheckFailed || uiAnonymousButMaybeLoggedIn) && !this.isCheckingSession) {
      Log.i(`${LOG_TAG} recheck session after previous failure`);
      this.checkCurrentUser();
    }
  }

  private handleAppForegroundChanged(isForeground: boolean): void {
    if (!isForeground) {
      // 只有本次运行已确认登录(已启动通知轮询)才备份。冷启动的 currentUser/LoginGate
      // 可能只是磁盘镜像,此时 jar 还可能是引导页的匿名 session,不能覆盖已确认的备份。
      if (this.notificationServiceStarted && LoginGate.isLoggedIn() && this.currentUser !== undefined) {
        this.persistAuthCookies();
      }
      return;
    }
    this.pushCoordinator.retryPendingCleanup();
    if (this.lastSessionCheckFailed || (this.currentUser === undefined && LoginGate.isLoggedIn())) {
      Log.i(`${LOG_TAG} foreground session recheck`);
      this.checkCurrentUser();
      return;
    }
    this.updateSessionWatchdog();
  }

  // 切网后的延迟复查排程:记下站点代次,到点时若已切站则丢弃(别拿新站的桥查旧站的会话)。
  private scheduleNetworkSessionRecheck(source: string): void {
    if (this.nativeGuest) return;
    if (this.netSessionRecheckTimer !== -1) {
      clearTimeout(this.netSessionRecheckTimer);
    }
    const epoch: number = CurrentSite.epoch;
    this.netSessionRecheckTimer = setTimeout(() => {
      this.netSessionRecheckTimer = -1;
      if (!CurrentSite.isCurrentEpoch(epoch) || !this.isArkWebReady) {
        return;
      }
      Log.i(`${LOG_TAG} network changed (${source}), session recheck (upgrade only)`);
      this.applySessionUpgradeOnly();
    }, NET_SESSION_RECHECK_DEBOUNCE_MS);
  }

  // 只升不降的会话复查:只有拿到 logged-in 才写状态;其它结果一律什么都不做
  // (不写 LoginGate=false、不 stop 轮询)。确认新身份时仍须失效旧推送并清理原来源。
  private async applySessionUpgradeOnly(): Promise<void> {
    // 正在进行的权威检查优先,切网复查不能抢写同一份身份。
    if (this.isCheckingSession) {
      return;
    }
    const requestId: number = this.sessionCheckSequence;
    const epoch: number = CurrentSite.epoch;
    const result: NetworkResult<SessionProbe> = await new AuthService(this.bridge).probeSession();
    // 退出、销毁、切站或更新的权威检查之后,旧成功响应也不能重新启动轮询和凭据备份。
    if (requestId !== this.sessionCheckSequence || !CurrentSite.isCurrentEpoch(epoch)) {
      return;
    }
    if (result.success && result.data?.verdict === 'anonymous-confirmed') {
      if (result.loggedOutByServer === true && result.data.tokenDeclaredDead !== true) {
        this.bridge.suspendMessageBus();
      }
      const anonymousRequestId: number = ++this.sessionCheckSequence;
      await this.applyConfirmedAnonymous(anonymousRequestId, result.data.tokenDeclaredDead === true);
      return;
    }
    if (!result.success || result.data === undefined || result.data.verdict !== 'logged-in') {
      if (result.loggedOutByServer === true && result.challengeState === ChallengeState.NONE) {
        this.bridge.suspendMessageBus();
        this.stopNotificationPolling(false);
        this.stopSessionWatchdog();
        this.lastSessionCheckFailed = true;
      }
      Log.i(`${LOG_TAG} network session recheck kept previous state status=${result.statusCode}`);
      this.updateSessionWatchdog();
      return;
    }
    const user: User | undefined = result.data.user;
    if (user === undefined) {
      return;
    }
    const identityChanged: boolean = this.currentUser?.id !== user.id || this.currentUser?.username !== user.username;
    // 接受新的已确认会话就是一次代次推进,同时使尚在密钥库等待中的旧拒签清理失效。
    this.sessionCheckSequence++;
    Log.i(`${LOG_TAG} network session recheck upgraded to logged-in username=${user.username}`);
    this.anonymousStrikes = 0;
    // 与权威检查一致：先提交新身份，再清除失败门闩，避免读者观察到旧账号。
    this.currentUser = user;
    this.lastSessionCheckFailed = false;
    this.applySidebarPrefs(user);
    AppStorage.setOrCreate(PROFILE_DRAFT_COUNT_KEY, user.draftCount !== undefined ? user.draftCount : 0);
    LoginGate.setLoggedIn(true);
    LoginGate.setUserPrivileges(
      user.trustLevel !== undefined ? user.trustLevel : 0,
      user.admin === true || user.moderator === true);
    NotificationEventBus.publish({
      unread: user.unreadNotifications !== undefined ? user.unreadNotifications : 0,
      highPriority: user.unreadHighPriorityNotifications !== undefined ? user.unreadHighPriorityNotifications : 0
    });
    this.startNotificationPolling();
    if (identityChanged) { this.pushCoordinator.resetReconcileState(); }
    this.pushCoordinator.retryPendingCleanup();
    this.pushCoordinator.reconcile(false);
    WebSessionManager.saveCookies('networkRecheck');
    this.persistAuthCookies();
    this.updateSessionWatchdog();
  }

  // 通知轮询启停的唯一入口:顺带维护 notificationServiceStarted 与看门狗互斥。
  private startNotificationPolling(): void {
    // 两个调用点都在 checkCurrentUser 的成功分支里,且**刚刚**用本次响应广播过未读数
    // (见上面的 NotificationEventBus.publish)。让服务跳过自己的首次 refresh,否则会
    // 立刻再发一次 /session/current.json(真机冷启动实测相隔 27ms)。
    this.notificationService.start(true);
    this.notificationServiceStarted = true;
    // 看见权威登录成功才解除拒签暂停。Gate 原来已为 true 时不会再触发宿主 @Watch,
    // 所以前台在此显式补启(脚本幂等);后台只解除闸,由宿主回前台时起跑。
    this.bridge.resumeMessageBus();
    if (AppStateEventBus.isForeground()) {
      this.bridge.startMessageBus();
    }
    this.updateSessionWatchdog();
  }

  private stopNotificationPolling(clearUnread: boolean = true): void {
    this.notificationService.stop(clearUnread);
    this.notificationServiceStarted = false;
    this.updateSessionWatchdog();
  }

  // 看门狗运行条件:轮询没在跑,且(上次检查失败 或 UI 匿名但 `_t` 可能还在)。
  // 后者正是「误判成匿名」的形态——此时没有任何其它链路会去补查,不补就一直错到重启。
  private shouldRunSessionWatchdog(): boolean {
    if (this.nativeGuest || this.notificationServiceStarted) {
      return false;
    }
    if (this.lastSessionCheckFailed) {
      return true;
    }
    if (this.currentUser !== undefined) {
      return false;
    }
    return WebSessionManager.getCookiePresenceForUrl(AppConstants.BASE_URL, AUTH_COOKIE_NAME) !== CookiePresence.ABSENT;
  }

  private updateSessionWatchdog(): void {
    this.updateAuthStashTimer();
    if (!this.shouldRunSessionWatchdog()) {
      // 仍取消冗余的会话探针/匿名确认/切网排程,但保留刚排好的本机凭据备份。
      // 原来的完整清理会连 authStashTimer 一起取消,使登录期间的 30s 备份从未执行。
      this.stopSessionWatchdog(true);
      return;
    }
    if (this.sessionWatchdogTimer !== -1) {
      return;
    }
    const jitter: number = (Math.random() * 2 - 1) * SESSION_WATCHDOG_JITTER_RATIO;
    this.sessionWatchdogTimer = setTimeout(() => {
      this.sessionWatchdogTimer = -1;
      if (this.shouldRunSessionWatchdog()) {
        Log.i(`${LOG_TAG} session watchdog recheck`);
        this.checkCurrentUser();
      }
      this.updateSessionWatchdog();
    }, Math.round(SESSION_WATCHDOG_BASE_MS * (1 + jitter)));
  }

  // ==================== 身份快照(上次已知身份) ====================
  // 冷启动/进程回收后 currentUser 必然为空,靠这份快照先渲染上次身份,避免闪「立即登录」。
  // 只喂渲染:不写 LoginGate(写操作闸门),不写 trustLevel(等级按站不同,见 LoginGate)。

  private loadIdentitySnapshot(): User | undefined {
    const context: Context | undefined = this.getUIContext().getHostContext();
    if (context === undefined) {
      return undefined;
    }
    const data: IdentitySnapshotData | undefined =
      parseIdentity(AppSettingsStore.getString(context, identitySnapshotKey(CurrentSite.host)));
    if (data === undefined) {
      return undefined;
    }
    return {
      id: data.id,
      username: data.username,
      displayName: data.displayName,
      avatarTemplate: data.avatarTemplate
    };
  }

  private saveIdentitySnapshot(user: User): void {
    const context: Context | undefined = this.getUIContext().getHostContext();
    if (context === undefined) {
      return;
    }
    NativeGuestPolicy.remember(context, false);
    AppSettingsStore.putString(context, identitySnapshotKey(CurrentSite.host), serializeIdentity({
      id: user.id,
      username: user.username,
      displayName: user.displayName !== undefined ? user.displayName : user.username,
      avatarTemplate: user.avatarTemplate
    }));
  }

  private clearIdentitySnapshot(): void {
    const context: Context | undefined = this.getUIContext().getHostContext();
    if (context === undefined) {
      return;
    }
    NativeGuestPolicy.remember(context, true);
    AppSettingsStore.remove(context, identitySnapshotKey(CurrentSite.host));
  }

  // ==================== 认证令牌自备份(冷启动写回) ====================
  //
  // 键名/别名/判死标记的具体规则全在 AuthTokenStore(会话链路与诊断页共用同一份真相,
  // 免得两处各拼一遍键名——拼错不会报错,只会让诊断页显示「没有备份」,而这条链路的全部
  // 价值就在于读得准)。本页只保留**何时**备份与恢复的调度。

  // 本次运行确认登录后跟进备份(见 AUTH_STASH_INTERVAL_MS)。身份快照本身不能授权备份。
  private updateAuthStashTimer(): void {
    if (this.currentUser === undefined || !this.notificationServiceStarted || !LoginGate.isLoggedIn()) {
      if (this.authStashTimer !== -1) {
        clearTimeout(this.authStashTimer);
        this.authStashTimer = -1;
      }
      return;
    }
    if (this.authStashTimer !== -1) {
      return;
    }
    this.authStashTimer = setTimeout(() => {
      this.authStashTimer = -1;
      if (this.currentUser !== undefined && this.notificationServiceStarted && LoginGate.isLoggedIn()) {
        this.persistAuthCookies();
        this.updateAuthStashTimer();
      }
    }, AUTH_STASH_INTERVAL_MS);
  }

  // 登录态确认成功时调用:把当前 jar 里的认证 cookie 各备份一份(值一律不落日志)。
  private persistAuthCookies(): void {
    AuthTokenStore.backupCurrentCookies(this.hostContext());
  }

  /**
   * 服务端宣告令牌作废后的本机处置(判据与三件套各自的必要性都写在 AuthTokenStore.rejectAll)。
   *
   * 这里只负责两件事:核代次、停跟进备份的定时器。
   * 代次核对不能省:处置要读密钥库(异步),期间若有更新的检查跑完(例如用户刚好重登并备份了
   * 新凭据),再继续销毁就是**误删有效凭据** —— 与既有各处「requestId 不匹配即放弃写状态」同规矩。
   */
  private async handleDeadToken(requestId: number): Promise<void> {
    const epoch: number = CurrentSite.epoch;
    const stillCurrent = (): boolean => requestId === this.sessionCheckSequence && CurrentSite.isCurrentEpoch(epoch);
    if (!stillCurrent()) {
      return;
    }
    // 先停备份,再隔离;不能让密钥库等待期间继续备份这轮失效会话。
    if (this.authStashTimer !== -1) {
      clearTimeout(this.authStashTimer);
      this.authStashTimer = -1;
    }
    await AuthTokenStore.rejectAll(this.hostContext(), stillCurrent);
    if (!stillCurrent()) {
      return;
    }
  }

  // 宿主就绪、首次会话检查**之前**调用:把备份写回 cookie 仓(含跳过已判死的那一枚)。
  private async restoreAuthCookies(): Promise<void> {
    await AuthTokenStore.restoreIntoCookieJar(this.hostContext());
  }

  private stopSessionWatchdog(preserveAuthStash: boolean = false): void {
    if (!preserveAuthStash && this.authStashTimer !== -1) {
      clearTimeout(this.authStashTimer);
      this.authStashTimer = -1;
    }
    if (this.sessionConfirmTimer !== -1) {
      clearTimeout(this.sessionConfirmTimer);
      this.sessionConfirmTimer = -1;
    }
    if (this.netSessionRecheckTimer !== -1) {
      clearTimeout(this.netSessionRecheckTimer);
      this.netSessionRecheckTimer = -1;
    }
    if (this.sessionWatchdogTimer === -1) {
      return;
    }
    clearTimeout(this.sessionWatchdogTimer);
    this.sessionWatchdogTimer = -1;
  }

  /**
   * 切站。三件事,顺序不能反:
   *
   * 1. 先清导航栈。栈里可能还压着旧站的帖子详情/用户主页,那些 id 在新站上要么不存在、
   *    要么指向另一篇完全无关的帖子 —— 必须在任何新请求发出前清掉,否则用户返回时会看到
   *    一个用新站数据渲染的旧站页面。
   * 2. 再做切站善后(清缓存、重置登录判断位、重下发 DoH、重载宿主 webview)。
   * 3. 最后广播会话变更,让复查登录态与列表刷新按既有链路跑一遍 —— 与过盾恢复复用同一条路。
   */
  private handleSiteChanged(): void {
    Log.i(`${LOG_TAG} site changed → ${CurrentSite.baseUrl} epoch=${CurrentSite.epoch}`);
    // 先丢弃正在进行的过盾:它在探测旧站,且会把「恢复中」状态带到新站,吞掉新站的第一个
    // 挑战信号。排在最前面还有个好处——它内部会还原持久化的 DoH 模式,之后 afterSwitch
    // 再按新站重下发一次,顺序正好。
    this.challengeRecovery?.resetForSiteSwitch();
    this.navPathStack.clear();
    // 表情表是站点级数据(各站自定义表情组不同):先丢掉旧站那份,新站的随后重新拉。
    EmojiCatalogService.onSiteChanged();
    SiteSwitchCoordinator.afterSwitch(this.hostContext(), (): boolean => this.bridge.reloadHost());
    // 旧状态不是规范的 Linux.DO 地址时，不启动会话或列表请求。
    if (!CurrentSite.isLinuxDo) {
      this.activeRoot = false;
      this.isArkWebReady = false;
      this.sessionCheckSequence++;
      this.sessionCheckQueued = false;
      this.stopNotificationPolling();
      this.stopSessionWatchdog();
      this.stopNetworkRecoveryWatch();
      this.bridge.stopMessageBus();
      return;
    }
    // 立即换成目标站自己的那份快照(各站各存一份):切到另一个已登录论坛也不闪匿名。
    // 旧站的快照不动——切回去时还要用。
    this.currentUser = this.loadIdentitySnapshot();
    SessionEventBus.notifySessionChanged();
    // 若这次切站是被跨论坛的推送点击触发的,pending 里还留着那条跳转 —— 现在地址已指向
    // 目标论坛,把它接上。放在最后:前面刚清过导航栈,更早跳会被一起清掉。
    const pendingPush: PushNotificationRoute | undefined = PushNotificationNavigationEventBus.takePending();
    if (pendingPush) {
      Log.i(`${LOG_TAG} resume push route after forum switch path=${describePushNotificationRoute(pendingPush)}`);
      this.handlePushNotificationRoute(pendingPush);
    }
  }

  private handleSessionChanged(version: number): void {
    if (version <= this.handledSessionVersion) {
      return;
    }

    this.handledSessionVersion = version;
    if (this.nativeGuest) return;
    this.checkCurrentUser();
  }

  private onLocalSettingsPage(): boolean {
    const names: string[] = this.navPathStack.getAllPathName();
    const top: string = names[names.length - 1];
    return top === AppRouteName.PUBLIC_TOPICS || top === AppRouteName.PUBLIC_TOPIC || top === AppRouteName.PUBLIC_SEARCH ||
      top === AppRouteName.SETTINGS || top === AppRouteName.NETWORK_SETTINGS ||
      top === AppRouteName.DOH_SETTINGS || top === AppRouteName.DIAGNOSTICS_SETTINGS ||
      top === AppRouteName.STORAGE_SETTINGS || top === AppRouteName.TOPIC_LIST_STYLE_SETTINGS ||
      top === AppRouteName.READING_FONT_SIZE_SETTINGS;
  }

  private handleChallengeRequired(event: ChallengeRequiredEvent): void {
    if (this.nativeGuest || event.version <= this.handledChallengeVersion) {
      return;
    }

    this.handledChallengeVersion = event.version;
    Log.i(`${LOG_TAG} challenge required version=${event.version} source=${event.source} status=${event.statusCode} state=${event.challengeState}`);
    Log.i(`${DIAG_TAG} stage=rootChallengeRequired version=${event.version} source=${event.source} status=${event.statusCode} state=${event.challengeState} activeSheet=${this.activeSheet} sheetVisible=${this.isSheetVisible}`);
    // 弹窗已开(登录/上一轮兜底)时不再打扰;其余交给协调器决定静默恢复还是升级弹窗。
    if (this.isSheetVisible || this.onLocalSettingsPage()) {
      return;
    }
    this.challengeRecovery?.handleChallengeSignal(event.source);
  }

  // 协调器升级:静默两次失败后才打开交互式挑战弹窗兜底。
  private openChallengeSheet(manual: boolean = false): void {
    if (this.nativeGuest) {
      if (manual) this.openLoginPage();
      return;
    }
    if (this.isSheetVisible) {
      return;
    }
    // 首页请求可能在进入本地设置前已发出。保留待手动验证状态，避免覆盖设置里的说明弹层。
    if (!manual && this.onLocalSettingsPage()) {
      this.challengeRecovery?.notifySheetDismissed();
      return;
    }
    this.activeSheet = RootSheet.CHALLENGE;
    this.isSheetVisible = true;
    Log.i(`${DIAG_TAG} stage=rootChallengeOpen`);
  }

  private handleChallengeResolved(): void {
    Log.i(`${LOG_TAG} challenge resolved`);
    Log.i(`${DIAG_TAG} stage=rootChallengeResolved sheetVisible=${this.isSheetVisible}`);
    // 先进冷却再关窗:onDisappear 的 notifySheetDismissed 在冷却态下即为空操作。
    // 进冷却会广播 COOLDOWN,详情页的 TopicReadController 据此让挂起的 timings 立刻补发;
    // 补发成功后 ReadingTracker 自己会 notifyCleared 收起右上角图标 —— 所以这里不再手动收。
    // 手动收是过去的将就:那时补发遥遥无期,图标只能提前收,代价是「图标没了蓝点还在」的误导。
    // 现在图标显隐完全由真实上报结果驱动:补发又撞盾就该继续亮着。
    this.challengeRecovery?.notifySheetResolved();
    this.closeChallengePage();
    // 反馈:已过盾时验证页会秒关(源站 404 即通过),给个 toast 免得用户以为闪退/没反应。
    this.showToast('已通过 Cloudflare 验证');
  }
}
