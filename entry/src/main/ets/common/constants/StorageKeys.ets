// 根级浮层的 AppStorage key 集中处。
//
// 为什么要集中:这些 key 原先各自定义在拥有该浮层的页面/组件文件里(HomePage、SearchOverlay、
// ImageViewer、ComposerPage、DraftsPage…),导致 pages/Index.ets 这个 @Entry 仅仅为了拿三个
// 字符串常量,就被迫 import 了 SearchOverlay / ImageViewer / HomePage 三个重型 UI 组件——
// 一个只做返回键分发的入口页因此拖进了整棵首页依赖树。集中到这里后依赖方向恢复正常:
// 常量在底层,UI 在上层,谁都可以引而不产生反向边。
//
// 命名约定:
//   *_VISIBLE_KEY   —— 根级浮层可见态镜像(boolean),或跨组件动画状态镜像。
//                      根级浮层不进 Navigation 栈,系统返回键要靠它判断该谁消费。
//   *_BACK_TICK_KEY —— 返回键信号(number,单调自增)。Index/宿主 bump,浮层 @Watch 接住后自行关闭。
//   *_TICK          —— 通用变更信号(number,单调自增),用于跨页通知「数据变了,重新读」。
//
// 值本身只在内存中存活(AppStorage 非持久化),故字符串内容可自由调整;
// 但 SETTINGS_DOH_TICK 沿用了历史上的 snake_case 值,未做改动以免与既有日志对不上。

// 搜索 Flow(根级覆盖层):可见态用于一镜到底源图标隐藏与返回键分发。
export const SEARCH_OVERLAY_VISIBLE_KEY: string = 'searchOverlayVisible';
export const SEARCH_OVERLAY_BACK_TICK_KEY: string = 'searchOverlayBackTick';

// 首页分类筛选底部面板可见态。分类 tab 点击后置 true,面板打开期间隐藏底部 tab 栏;
// 面板本体在 HomePage(后续任务实现),这里只负责信号,与 SEARCH_OVERLAY 同一套 AppStorage 机制。
export const CATEGORY_SHEET_VISIBLE_KEY: string = 'categorySheetVisible';
// 首页是否有非默认筛选条件生效,供底栏「版块」图标展示轻量激活指示点。
export const HOME_FILTER_ACTIVE_KEY: string = 'homeFilterActive';
// 本机常用版块收藏变更信号。
export const CATEGORY_FAVORITES_TICK_KEY: string = 'categoryFavoritesTick';
// 独立「版块」一级页状态同步信号與重按回顶信号。
export const CATEGORIES_HOST_TICK: string = 'categoriesHostTick';
export const CATEGORIES_SCROLL_TOP_TICK_KEY: string = 'categoriesScrollTopTick';
// 从「版块」页选中版块或标签回灌给首页的待消费请求,以及带预填版块打开发帖编辑器的请求。
export const HOME_PENDING_SCOPE_TICK_KEY: string = 'homePendingScopeTick';
export const HOME_COMPOSE_CATEGORY_ID_KEY: string = 'homeComposeCategoryId';
// 仅保存本机的列表显示偏好，不写入帖子或账号数据。
export const HOME_PINS_COLLAPSED_KEY: string = 'homePinsCollapsed';

// 图片预览(根级,层级最高,返回键优先消费)。
export const IMAGE_VIEWER_VISIBLE_KEY: string = 'imageViewerVisible';
export const IMAGE_VIEWER_BACK_TICK_KEY: string = 'imageViewerBackTick';

// 首页发帖浮层。首页坐在 navBar(非 NavDestination),其返回键须由 @Entry 拦截。
export const HOME_COMPOSER_VISIBLE_KEY: string = 'homeComposerVisible';
export const HOME_COMPOSER_BACK_TICK_KEY: string = 'homeComposerBackTick';

// 帖子详情页的回帖浮层(与首页发帖浮层各用一套,互不干扰)。
export const COMPOSER_OVERLAY_VISIBLE_KEY: string = 'composerOverlayVisible';
export const COMPOSER_OVERLAY_BACK_TICK_KEY: string = 'composerOverlayBackTick';

// 草稿页的续写浮层 + 草稿列表刷新信号。
export const DRAFTS_COMPOSER_VISIBLE_KEY: string = 'draftsComposerVisible';
export const DRAFTS_COMPOSER_BACK_TICK_KEY: string = 'draftsComposerBackTick';

// 他人主页的私信浮层(独立一套 key:UserProfilePage 是栈内 NavDestination,返回键由
// RootTabPage 在其 USER_PROFILE 分支消费,不能复用详情页的 COMPOSER_OVERLAY)。
export const PROFILE_PM_VISIBLE_KEY: string = 'profilePmComposerVisible';
export const PROFILE_PM_BACK_TICK_KEY: string = 'profilePmComposerBackTick';
export const DRAFTS_REFRESH_TICK_KEY: string = 'draftsRefreshTick';
// 「我的」页草稿角标。单独绑定 AppStorage，避免页面藏在 Navigation 栈中时 @Prop 对象停留在旧快照。
export const PROFILE_DRAFT_COUNT_KEY: string = 'profileDraftCount';
// 底栏重按「我的」滚回顶部信号。
export const PROFILE_SCROLL_TOP_TICK_KEY: string = 'profileScrollTopTick';

// 根页账号/会话及宿主就绪状态变更,或消息中心重新可见。中心通过实时 getter 重读状态,
// 不依赖 Navigation 保留子树中可能停在旧快照的输入属性,也不持久化私有账号数据。
export const MESSAGE_CENTER_HOST_TICK: string = 'messageCenterHostTick';

// 长按图标快捷入口(发帖 / 搜索 / 通知)。
//
// QUICK_ACTION_KEY 是 EntryAbility 写入、RootTabPage 消费的**令牌**:快捷入口要在冷启动就生效,
// 而 EntryAbility.onCreate 早于任何页面 aboutToAppear,直接调方法没有接收方;写进 AppStorage
// 等根页就绪来认领,与推送/深链那套 pending 同一思路。
//
// 只有**一个**消费者(根页),不让首页自己认领发帖:发帖编辑器长在 HomePage 的 Stack 里,
// 若当前栈顶压着「我的」/通知,编辑器会开在下一页**下面**看不见(分类面板正是为此先清栈,
// 见 RootTabPage.handleBottomTabSelect 的 CATEGORIES 分支)。所以根页统一负责"清栈回首页",
// 再用下面这个请求让首页开编辑器。
export const QUICK_ACTION_KEY: string = 'quickAction';
// 根页 → 首页的"请打开发帖编辑器"请求。
//
// 为什么是**布尔请求**而不是 bumpTick 计数器:父(RootTabPage)的 aboutToAppear 早于子
// (HomePage)挂载,冷启动时根页在这里发信号,首页还没订阅 —— @Watch 不会为**初值**触发,
// tick 就此被吃掉,表现为"从图标点发帖进 App 什么也没发生"。布尔请求让首页**挂载时也查一次**
// (aboutToAppear 里消费),两个时机都能接上,消费即置 false 保证只开一次。
export const HOME_COMPOSER_REQUEST_KEY: string = 'homeComposerRequest';

// 当前论坛的根地址镜像。由 CurrentSite 在选定/切换时写入,是 UI 侧判断「有没有可用论坛」
// 的唯一依据:Index 据此决定渲染引导页还是主界面。空串 = 尚未配置任何论坛。
// 之所以要这层镜像:CurrentSite 是普通静态类,ArkUI 的 @StorageProp 只认 AppStorage。
export const ACTIVE_FORUM_URL_KEY: string = 'activeForumUrl';
// 当前论坛的展示名镜像。首页标题直接绑它:切站后标题自动跟着变,不用页面自己订阅。
// 用户没给名字时 ForumPrefs 已用域名兜底,所以这里恒非空(未配置论坛时为空串)。
export const ACTIVE_FORUM_NAME_KEY: string = 'activeForumName';
// 切站信号。地址镜像只在「换到不同地址」时变,而删掉再加回同一个站也需要各页重读,
// 故另给一个自增 tick。
export const ACTIVE_FORUM_TICK: string = 'activeForumTick';

// DoH 设置变更信号(DoH 设置页改动后通知设置页刷新摘要)。
export const SETTINGS_DOH_TICK: string = 'settings_doh_tick';

// 自增一个 tick 信号,唤醒所有 @StorageProp/@StorageLink 到该 key 的监听方。
// 原先「读旧值 ?? 0 → +1 → setOrCreate」这三行在 Index 与 RootTabPage 里重复了 9 次。
export function bumpTick(key: string): void {
  const prev: number = (AppStorage.get(key) as number | undefined) ?? 0;
  AppStorage.setOrCreate(key, prev + 1);
}
