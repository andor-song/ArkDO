import { RedEnvelopeLink } from '../services/credit/RedEnvelopeLink';

export enum AppRouteName {
  TOPIC_DETAIL = 'topicDetail',
  PROFILE = 'profile',
  SETTINGS = 'settings',
  DOH_SETTINGS = 'dohSettings',
  // 设置页拆出的分类子页:通知 / 网络与安全 / 诊断日志。
  PUSH_SETTINGS = 'pushSettings',
  NETWORK_SETTINGS = 'networkSettings',
  DIAGNOSTICS_SETTINGS = 'diagnosticsSettings',
  // 静音的版块与标签(设置 → 通知组)。只读写当前用户的通知档位,不改列表可见性。
  MUTE_SETTINGS = 'muteSettings',
  // 关注动态(关注的人最近发的楼层,discourse-follow 的 /follow/posts/{username})。
  FOLLOWING_FEED = 'followingFeed',
  // 存储与缓存(图片缓存 / 已下载附件),入口在设置页「网络与连接」下方。
  STORAGE_SETTINGS = 'storageSettings',
  // 新建私信(可多人)。收件人由用户自己填,与个人主页的一对一快捷入口互补。
  PM_COMPOSE = 'pmCompose',
  // 帖子列表样式(字号/字重/行高/行间距/头像),入口在设置页「外观」组。
  TOPIC_LIST_STYLE_SETTINGS = 'topicListStyleSettings',
  // 阅读字号(正文基准字号/行高),入口在设置页「外观」组。
  READING_FONT_SIZE_SETTINGS = 'readingFontSizeSettings',
  LEVEL_PROGRESS = 'levelProgress',
  // 个人资料编辑页:登录本人编辑姓名/头衔/网站/所在地/简介,入口在个人中心身份卡。
  PROFILE_EDIT = 'profileEdit',
  WEB = 'web',
  NOTIFICATIONS = 'notifications',
  BOOKMARKS = 'bookmarks',
  DRAFTS = 'drafts',
  MESSAGES = 'messages',
  // 原生聊天页(私信直聊频道):气泡列表+输入条,代替 WebView 打开 /chat/c/{title}/{id}。
  CHAT = 'chat',
  ACTIVITY = 'activity',
  BADGES = 'badges',
  READ_TOPICS = 'readTopics',
  SITES = 'sites',
  // 论坛管理页:添加/切换/删除 App 原生浏览的 Discourse 论坛。与 SITES(生态站点快捷方式)
  // 不是一回事——切换这里的论坛,全 app 的接口地址会跟着换,读的也是那个论坛的登录态。
  // 注意「换」不等于「退出」:cookie 由系统按域名分开存,切走不会清掉原论坛的登录,切回来还在。
  FORUMS = 'forums',
  // 他人主页:点任意头像进这里。PROFILE 是「我的」页,与本页无关(那页混着登出/设置/草稿)。
  USER_PROFILE = 'userProfile',
  // 他被采纳为解决方案的回复列表,入口是他人主页统计格里的「解决方案」。
  SOLVED = 'solved',
  // 他人主页统计格的三个插件页(Boost / 回应 / 投票)共用列表:kinds 见 UserHistoryRouteParam。
  USER_HISTORY = 'userHistory',
  // 关注/粉丝列表(discourse-follow),入口是他人主页的「关注 N · 粉丝 M」行。
  FOLLOW_LIST = 'followList',
  // 双栏(平板横屏)下右详情栏的空占位:未选帖子时垫在栈底,让右栏不空白。仅宽屏使用。
  PLACEHOLDER = 'placeholder',
  // LINUX DO Credit 页(credit.linux.do):余额与最近 7 天获取记录,入口在个人中心。
  LDC_CREDIT = 'ldcCredit',
  CREDIT_HISTORY = 'creditHistory',
  RED_ENVELOPE = 'redEnvelope'
}

export interface TopicDetailRouteParam {
  topicId: number;
  slug?: string;
  title: string;
  // 目标楼号:未读徽标/通知/引用跳转的定位锚,详情页以该楼为窗口中心加载。缺省从头加载。
  targetPostNumber?: number;
  // 落地后是否短暂高亮目标楼:通知跳转 true(对齐官网 anchor 高亮);未读徽标跳转 false(只有红线)。
  highlightTarget?: boolean;
  // 从草稿页续写回帖时带入:草稿正文(详情页加载完自动弹回复框并回填)+ 草稿 key/序号
  // (发表成功后据此删掉该草稿,免得已发出的回帖还挂在草稿列表)。
  draftReply?: string;
  draftKey?: string;
  draftSequence?: number;
  // 草稿的定向回复楼号，不用作 targetPostNumber 阅读定位。
  replyToPostNumber?: number;
  // 续写的是**编辑草稿**时带上:要改回哪一楼 + 开始编辑时的服务端原文(作 409 比对基线)。
  // 两者齐备详情页才会开成编辑态;缺任一律按普通回帖草稿处理,绝不会把编辑内容发成新楼。
  draftEditPostId?: number;
  draftEditOriginalText?: string;
}

export interface ProfileRouteParam {
  source: string;
}

export interface SettingsRouteParam {
  source: string;
}

export function buildSettingsRouteParam(source: string): SettingsRouteParam {
  return {
    source: source
  };
}

export interface DohSettingsRouteParam {
  source: string;
}

export function buildDohSettingsRouteParam(source: string): DohSettingsRouteParam {
  return {
    source: source
  };
}

// 静音设置页参数:用户名是唯一取数 key(静音态存在用户偏好里,/u/{username}.json)。
export interface MuteSettingsRouteParam {
  username: string;
}

export function buildMuteSettingsRouteParam(username: string): MuteSettingsRouteParam {
  return {
    username: username
  };
}

export function isMuteSettingsRouteParam(param: Object | undefined): boolean {
  if (param === undefined) {
    return false;
  }
  const typed: MuteSettingsRouteParam = param as MuteSettingsRouteParam;
  return typeof typed.username === 'string';
}

export interface FollowingFeedRouteParam {
  username: string;
}

export function buildFollowingFeedRouteParam(username: string): FollowingFeedRouteParam {
  return {
    username: username
  };
}

export function isFollowingFeedRouteParam(param: Object | undefined): boolean {
  if (param === undefined) {
    return false;
  }
  const typed: FollowingFeedRouteParam = param as FollowingFeedRouteParam;
  return typeof typed.username === 'string';
}

export interface StorageSettingsRouteParam {
  source: string;
}

export function buildStorageSettingsRouteParam(source: string): StorageSettingsRouteParam {
  return {
    source: source
  };
}

export interface PmComposeRouteParam {
  // 预填收件人(从用户主页/卡片进入时带上);空串=全新私信。
  recipient: string;
}

export function buildPmComposeRouteParam(recipient: string): PmComposeRouteParam {
  return {
    recipient: recipient
  };
}

export function isPmComposeRouteParam(param: Object | undefined): boolean {
  if (param === undefined) {
    return false;
  }
  const typed: PmComposeRouteParam = param as PmComposeRouteParam;
  return typeof typed.recipient === 'string';
}

// 设置分类子页参数:均只留来源标记,页面数据各自从 prefs/服务读取。
export interface PushSettingsRouteParam {
  source: string;
}

export function buildPushSettingsRouteParam(source: string): PushSettingsRouteParam {
  return {
    source: source
  };
}

export interface NetworkSettingsRouteParam {
  source: string;
}

export function buildNetworkSettingsRouteParam(source: string): NetworkSettingsRouteParam {
  return {
    source: source
  };
}

export interface TopicListStyleSettingsRouteParam {
  source: string;
}

export function buildTopicListStyleSettingsRouteParam(source: string): TopicListStyleSettingsRouteParam {
  return {
    source: source
  };
}

export interface ReadingFontSizeSettingsRouteParam {
  source: string;
}

export function buildReadingFontSizeSettingsRouteParam(source: string): ReadingFontSizeSettingsRouteParam {
  return {
    source: source
  };
}

export interface DiagnosticsSettingsRouteParam {
  source: string;
}

export function buildDiagnosticsSettingsRouteParam(source: string): DiagnosticsSettingsRouteParam {
  return {
    source: source
  };
}

// 站点管理页参数:站点全存在本地 preferences,页面自己读,只留来源标记。
export interface SitesRouteParam {
  source: string;
}

export function buildSitesRouteParam(source: string): SitesRouteParam {
  return {
    source: source
  };
}

// 论坛管理页参数:与站点管理页同理,论坛列表全在本地 preferences,只留来源标记。
export interface ForumsRouteParam {
  source: string;
}

export function buildForumsRouteParam(source: string): ForumsRouteParam {
  return {
    source: source
  };
}

export interface LevelProgressRouteParam {
  isLoggedIn: boolean;
}

export function buildLevelProgressRouteParam(isLoggedIn: boolean): LevelProgressRouteParam {
  return {
    isLoggedIn: isLoggedIn
  };
}

// 个人资料编辑页参数:username 是编辑对象(恒为登录本人),数据预填在页内现取。
export interface ProfileEditRouteParam {
  username: string;
}

export function buildProfileEditRouteParam(username: string): ProfileEditRouteParam {
  return {
    username: username
  };
}

export function isProfileEditRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: ProfileEditRouteParam = param as ProfileEditRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

export interface NotificationsRouteParam {
  source: string;
}

// 已读帖子列表参数:/read.json 取的就是当前登录用户,无需用户名,只留来源标记。
export interface ReadTopicsRouteParam {
  source: string;
}

export function buildReadTopicsRouteParam(source: string): ReadTopicsRouteParam {
  return {
    source: source
  };
}

export interface BookmarksRouteParam {
  username: string;
}

export function buildBookmarksRouteParam(username: string): BookmarksRouteParam {
  return {
    username: username
  };
}

export function isBookmarksRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: BookmarksRouteParam = param as BookmarksRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

// 草稿页:草稿走 /drafts.json(当前用户,不需 username);username 仅用于私信/新主题草稿
// 兜底跳 webview(/u/{username}/activity/drafts)。
export interface DraftsRouteParam {
  username: string;
}

export function buildDraftsRouteParam(username: string): DraftsRouteParam {
  return {
    username: username
  };
}

export function isDraftsRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: DraftsRouteParam = param as DraftsRouteParam;
  return typeof candidate.username === 'string';
}

// 兼容私信入口参数：进入消息中心的私信栏目；请求身份以根页面实时登录态为准。
export interface MessagesRouteParam {
  username: string;
}

export function buildMessagesRouteParam(username: string): MessagesRouteParam {
  return {
    username: username
  };
}

export function isMessagesRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: MessagesRouteParam = param as MessagesRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

// 原生聊天页参数:直聊频道 id + 标题 + 当前登录者。channelId 是打开目的地的唯一 key;
// currentUser 用于渲染时区分「自己/对方」气泡(不完全依赖每条消息的 user.id,乐观气泡需要)。
export interface ChatRouteParam {
  channelId: number;
  title: string;
  currentUserId?: number;
  currentUsername?: string;
  currentAvatarTemplate?: string;
  currentDisplayName?: string;
}

export function buildChatRouteParam(channelId: number, title: string,
  currentUserId?: number, currentUsername?: string, currentAvatarTemplate?: string,
  currentDisplayName?: string): ChatRouteParam {
  return {
    channelId: channelId,
    title: title,
    currentUserId: currentUserId,
    currentUsername: currentUsername,
    currentAvatarTemplate: currentAvatarTemplate,
    currentDisplayName: currentDisplayName
  };
}

export function isChatRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: ChatRouteParam = param as ChatRouteParam;
  return typeof candidate.channelId === 'number' &&
    (candidate.title === undefined || typeof candidate.title === 'string');
}

// 全部徽章页参数:目标用户名 + 徽章总数(用于标题「徽章 · N」,0 表示未知)。
export interface BadgesRouteParam {
  username: string;
  badgeCount: number;
}

export function buildBadgesRouteParam(username: string, badgeCount: number): BadgesRouteParam {
  return {
    username: username,
    badgeCount: badgeCount
  };
}

export function isBadgesRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: BadgesRouteParam = param as BadgesRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

// 他人主页参数:username 是取数的唯一 key(/u/{username}.json 等全按它取)。
// displayName/avatarTemplate 由点击来源(帖子作者、互动圈头像等)顺手透传:
// 资料请求回来前身份区就能先画出名字和头像,避免首屏跳动。缺省则等 detail。
export interface UserProfileRouteParam {
  username: string;
  displayName?: string;
  avatarTemplate?: string;
  // 点击来源的用户 id 一并透传:头像形状按 id 决定(id===1 方形圆角,其余圆形),
  // 种子缺 id 会先以 0 渲染成圆形、detail 回来再变方形,导致 Neo(id=1)头像圆→方闪一下。
  userId?: number;
}

export function buildUserProfileRouteParam(username: string, displayName?: string, avatarTemplate?: string, userId?: number): UserProfileRouteParam {
  return {
    username: username,
    displayName: displayName,
    avatarTemplate: avatarTemplate,
    userId: userId
  };
}

export function isUserProfileRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: UserProfileRouteParam = param as UserProfileRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

// 解决方案列表参数:目标用户名 + 总数(用于标题「解决方案 · N」,0 表示未知)。
export interface SolvedRouteParam {
  username: string;
  solvedCount: number;
}

export function buildSolvedRouteParam(username: string, solvedCount: number): SolvedRouteParam {
  return {
    username: username,
    solvedCount: solvedCount
  };
}

export function isSolvedRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: SolvedRouteParam = param as SolvedRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0;
}

// 用户历史列表(插件页)参数:kind 取 'boosts' | 'reactions' | 'votes',title 供页头显示。
export interface UserHistoryRouteParam {
  username: string;
  kind: string;
  title: string;
}

export function buildUserHistoryRouteParam(username: string, kind: string, title: string): UserHistoryRouteParam {
  return {
    username: username,
    kind: kind,
    title: title
  };
}

export function isUserHistoryRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: UserHistoryRouteParam = param as UserHistoryRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0 &&
    (candidate.kind === 'boosts' || candidate.kind === 'reactions' || candidate.kind === 'votes') &&
    typeof candidate.title === 'string';
}


// 关注/粉丝列表参数:kind 取 'followers' | 'following'。
export interface FollowListRouteParam {
  username: string;
  kind: string;
  title: string;
}

export function buildFollowListRouteParam(username: string, kind: string, title: string): FollowListRouteParam {
  return {
    username: username,
    kind: kind,
    title: title
  };
}

export function isFollowListRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: FollowListRouteParam = param as FollowListRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0 &&
    (candidate.kind === 'followers' || candidate.kind === 'following') &&
    typeof candidate.title === 'string';
}

// 用户动态列表参数:filter 见 UserActionType(4=话题 5=回复 1=点赞,可逗号组合)。
export interface ActivityRouteParam {
  username: string;
  filter: string;
  title: string;
}

export function buildActivityRouteParam(username: string, filter: string, title: string): ActivityRouteParam {
  return {
    username: username,
    filter: filter,
    title: title
  };
}

export function isActivityRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: ActivityRouteParam = param as ActivityRouteParam;
  return typeof candidate.username === 'string' && candidate.username.length > 0 &&
    typeof candidate.filter === 'string' && candidate.filter.length > 0 &&
    typeof candidate.title === 'string';
}

export function buildNotificationsRouteParam(source: string): NotificationsRouteParam {
  return {
    source: source
  };
}

// 通用 WebView 页参数:要打开的 URL 与可选标题(缺省时页面用域名兜底)。
// siteId:从「我的站点」打开时带上,WEB 页据此把引擎交出的 favicon 缓存为该站点图标;
// 帖子外链不带,favicon 直接丢弃(不给随手点开的外链留缓存文件)。
export interface WebRouteParam {
  url: string;
  title?: string;
  siteId?: string;
  // TangPT 等可选原生站点页可显式要求走普通网页；默认仍按站点策略分流。
  native?: boolean;
}

export function buildTopicDetailRouteParam(topicId: number, slug: string | undefined, title: string, targetPostNumber?: number, highlightTarget?: boolean): TopicDetailRouteParam {
  return {
    topicId: topicId,
    slug: slug,
    title: title,
    targetPostNumber: targetPostNumber,
    highlightTarget: highlightTarget
  };
}

// 从草稿页续写回帖:除定位主题外还带草稿正文与 key/序号。单开一个构造器,免得主构造器参数堆到八个。
export function buildTopicDetailDraftRouteParam(topicId: number, title: string,
  draftReply: string, draftKey: string, draftSequence: number, replyToPostNumber?: number): TopicDetailRouteParam {
  return {
    topicId: topicId,
    title: title,
    draftReply: draftReply,
    draftKey: draftKey,
    draftSequence: draftSequence,
    replyToPostNumber: replyToPostNumber
  };
}

// 续写编辑草稿:比回帖草稿多带被编辑楼 id 与原文基线。
export function buildTopicDetailEditDraftRouteParam(topicId: number, title: string,
  draftReply: string, draftKey: string, draftSequence: number,
  postId: number, originalText: string): TopicDetailRouteParam {
  return {
    topicId: topicId,
    title: title,
    draftReply: draftReply,
    draftKey: draftKey,
    draftSequence: draftSequence,
    draftEditPostId: postId,
    draftEditOriginalText: originalText
  };
}

export function buildProfileRouteParam(source: string): ProfileRouteParam {
  return {
    source: source
  };
}

export function buildWebRouteParam(url: string, title?: string, siteId?: string, native?: boolean): WebRouteParam {
  return {
    url: url,
    title: title,
    siteId: siteId,
    native: native
  };
}

export function isWebRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }

  const candidate: WebRouteParam = param as WebRouteParam;
  return typeof candidate.url === 'string' && candidate.url.length > 0 &&
    (candidate.title === undefined || typeof candidate.title === 'string') &&
    (candidate.native === undefined || typeof candidate.native === 'boolean');
}

// LINUX DO Credit 页参数:数据全从 credit.linux.do 现取,无需带用户名。
// startLogin=true 表示从个人中心的「去登录」进来,落地即拉起 credit 的 LinuxDO OAuth 登录。
export interface LdcCreditRouteParam {
  startLogin: boolean;
}

export interface RedEnvelopeRouteParam {
  id: string;
}

export function buildRedEnvelopeRouteParam(id: string): RedEnvelopeRouteParam {
  return { id: id };
}

export function isRedEnvelopeRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: RedEnvelopeRouteParam = param as RedEnvelopeRouteParam;
  return RedEnvelopeLink.isValidId(candidate.id);
}

export function buildLdcCreditRouteParam(startLogin: boolean): LdcCreditRouteParam {
  return {
    startLogin: startLogin
  };
}

export function isLdcCreditRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }
  const candidate: LdcCreditRouteParam = param as LdcCreditRouteParam;
  return typeof candidate.startLogin === 'boolean';
}

export function isTopicDetailRouteParam(param: Object | undefined): boolean {
  if (!param) {
    return false;
  }

  const candidate: TopicDetailRouteParam = param as TopicDetailRouteParam;
  return typeof candidate.topicId === 'number' &&
    typeof candidate.title === 'string' &&
    (candidate.slug === undefined || typeof candidate.slug === 'string') &&
    (candidate.targetPostNumber === undefined || typeof candidate.targetPostNumber === 'number');
}
