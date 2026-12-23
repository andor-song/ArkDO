// 个人中心数据模型:字段分别来自
// /u/{username}.json(资料)、/u/{username}/summary.json(统计+徽章)、/user_actions.json(最近活动)。
import { TopicTag } from './Topic';
import { User } from './User';
import { RichInlineNode } from '../services/content/RichContentTypes';

export interface UserProfileDetail {
  id: number;
  username: string;
  displayName?: string;
  // 用户头衔(Discourse user.title,如「活跃用户」),站点可自定义。
  title?: string;
  trustLevel?: number;
  createdAt?: string;
  lastPostedAt?: string;
  badgeCount?: number;
  profileViewCount?: number;
  // 头像与 flair:他人主页要自己渲染身份区,不像「我的」页能拿现成的 accountUser。
  // 字段语义同 models/User.ets,取自 /u/{username}.json 的 user 对象。
  avatarTemplate?: string;
  animatedAvatar?: string;
  flairUrl?: string;
  flairBgColor?: string;
  flairColor?: string;
  flairName?: string;
  // 个人简介纯文本(bio_excerpt):度量/兜底用。
  bioExcerpt?: string;
  // 简介的行内节点(同一段 bio_excerpt 解析而来)。简介里的 <a> 是用户自己在资料里设的链接,
  // 官网卡片渲染成蓝色可点;只留纯文本会把它抹成灰字,故保留 href 交给身份区渲染成 Span。
  bioInlines?: RichInlineNode[];
  // 资料设置里的「网站」(user_profile.website)。websiteName 是服务端算好的展示名(host+path),
  // 缺省时退回完整 url。两者都属 untrusted_attributes:新号/低信任用户服务端不下发。
  website?: string;
  websiteName?: string;
  // discourse-follow 插件(站点已启用)。canFollow 决定关注按钮显不显示——
  // 看自己、或对方 allow_people_to_follow_me=false 时服务端给 false。
  // isFollowed 是当前登录者是否已关注 TA,决定按钮文案与配色。
  canFollow?: boolean;
  isFollowed?: boolean;
  totalFollowers?: number;
  totalFollowing?: number;
  // discourse-category-experts 插件。字段在 payload 里存在(哪怕空数组)= 插件启用 = 显示「认可」按钮。
  // 值是当前登录者已认可 TA 的分类 id 列表,长度决定「在 N 个类别中得到认可」文案。
  endorsementAvailable?: boolean;
  endorsedCategoryIds?: number[];
  // 昵称后的状态表情短名(user.status.emoji,如 nerd_face),经 EmojiUrlRegistry 查 url,与帖子详情同源。
  // 昵称后的徽章小金标见 UserSummary.topBadges 的 showInPostHeader(summary 顶层 badges 定义带该字段)。
  statusEmoji?: string;
  // 当前登录者与 TA 的关系(UserCardSerializer 的 ignored / muted 两个独立布尔)。
  // 上游保证两者互斥(ignore 会先删 muted、mute 会先删 ignored),但序列化时是两个字段,
  // 故由 userRelationStateOf() 收敛成一个状态值再给 UI,不让每个调用点各判一遍。
  ignored?: boolean;
  muted?: boolean;
  // 服务端判定的"能不能对 TA 做这件事"(guardian:静音要 TL1+;忽略默认只给管理员/版主/TL2,
  // 且两者都不能对自己、不能对管理组成员用)。**入口显不显示完全由这两个字段决定** ——
  // 权限组是站点可配置的,客户端自己猜必错。
  canIgnoreUser?: boolean;
  canMuteUser?: boolean;
}

// 「认可」弹窗里可勾选的一个分类(discourse-category-experts 的 endorsable-categories)。
export interface EndorsableCategory {
  id: number;
  name: string;
  // 分类色点用,前面加个圆点与 App 其余分类展示一致。
  color?: string;
}

export interface EndorsableCategoriesResult {
  categories: EndorsableCategory[];
  // 「今天还剩 N 个认可」:服务端每日限额,0 时认可按钮置灰。
  remainingEndorsements: number;
}

// 他人主页身份区要把 UserProfileDetail 喂给 UserAvatar(它只吃 User)。
export function toAvatarUser(detail: UserProfileDetail): User {
  return {
    id: detail.id,
    username: detail.username,
    displayName: detail.displayName,
    avatarTemplate: detail.avatarTemplate,
    animatedAvatar: detail.animatedAvatar,
    flairUrl: detail.flairUrl,
    flairBgColor: detail.flairBgColor,
    flairColor: detail.flairColor,
    flairName: detail.flairName
  };
}

export interface UserSummaryStats {
  daysVisited: number;
  // 阅读时长,秒。
  timeReadSeconds: number;
  likesGiven: number;
  likesReceived: number;
  topicCount: number;
  postCount: number;
  topicsEntered: number;
  // solved 插件的被采纳数,站点未启用时为 undefined。
  solvedCount?: number;
}

// Discourse badge_type_id:1=金 2=银 3=铜。
// 图标二选一:imageUrl(站点上传的图片徽章,CDN 直链)优先,否则 icon(FontAwesome 名,
// 与 rawfile/fa_icons 的文件名一致,按徽章等级色染色)。
export interface UserBadgeItem {
  id: number;
  name: string;
  badgeTypeId: number;
  icon?: string;
  imageUrl?: string;
  // 本用户获得该徽章的次数(可重复获得的徽章 >1 时展示 ×N)。
  grantCount?: number;
  // 「全部徽章」页额外字段(summary 精简版不含):徽章说明与授予时间。
  description?: string;
  grantedAt?: string;
  // 是否显示在帖子作者头(user_badges 里发过帖的楼层)。Discourse 顶层 badges 定义的
  // show_in_post_header 字段;个人中心昵称后的小金标只认它,与帖子详情完全同一套徽章。
  showInPostHeader?: boolean;
}

// 「全部徽章」页按等级(金/银/铜)分组。
export interface UserBadgeGroup {
  typeId: number;
  // 分组标题:优先服务端 badge_types.name,否则金牌/银牌/铜牌兜底。
  typeName: string;
  badges: UserBadgeItem[];
}

// summary.json 的 user_summary.topics:按获赞排序的热门话题。
export interface UserTopTopic {
  topicId: number;
  slug?: string;
  title: string;
  likeCount: number;
  createdAt?: string;
  categoryId?: number;
}

// user_summary.replies:按获赞排序的热门回复,指向具体楼层(postNumber)。
export interface UserTopReply {
  topicId: number;
  postNumber: number;
  topicTitle: string;
  slug?: string;
  likeCount: number;
  createdAt?: string;
  categoryId?: number;
}

// 互动圈一格:某人 + 互动次数。来自 most_replied_to_users / most_liked_users / most_liked_by_users。
export interface UserInteraction {
  user: User;
  count: number;
}

// 他人主页要的比「我的」页多:官网「热门回复/热门话题/最多回复至/被谁赞得最多/赞最多」
// 全部来自这一个 summary.json,此前只映射了 stats + badges,其余字段被丢弃。
export interface UserSummary {
  stats: UserSummaryStats;
  topBadges: UserBadgeItem[];
  topTopics: UserTopTopic[];
  topReplies: UserTopReply[];
  // 互动圈三行:他常回复谁 / 他赞过谁 / 谁赞他。
  mostRepliedToUsers: UserInteraction[];
  mostLikedUsers: UserInteraction[];
  mostLikedByUsers: UserInteraction[];
}

// /solution/by_user.json 一条:他被采纳为解决方案的回复。
// 是四个插件页里唯一保留的——被采纳的答案是能力硬证据,入口挂在统计格「解决方案」上。
export interface SolvedPostItem {
  postId: number;
  topicId: number;
  postNumber: number;
  topicTitle: string;
  slug?: string;
  // 他那条答案的正文摘要(纯文本)。
  excerpt: string;
  categoryId?: number;
  createdAt?: string;
}

export interface SolvedPostPage {
  items: SolvedPostItem[];
  hasMore: boolean;
}

// 用户历史列表(插件页)的统一行:discourse-boosts(送出的 boost)/ discourse-reactions(给出的
// 回应)/ discourse-topic-voting(投过票的主题)三个插件页数据形态各异,统一压成一行结构后由
// 同一个列表页渲染——标题 + 摘要(纯文本)+ 分类 + 时间,点击跳对应主题。
export interface UserHistoryItem {
  // 行内展示用标题:boost 取所回主题标题、reactions 取所回应主题标题、votes 取投票主题标题。
  title: string;
  // 正文摘要(纯文本);boost 泛化了(它只有一句 boost 内容,取它当摘要)。
  excerpt: string;
  topicId?: number;
  slug?: string;
  postNumber?: number;
  categoryId?: number;
  createdAt?: string;
  // 来源类型(文案与图标由页面按 kind 区分)。
  kind: string;
  // boost:是谁收到了这条 boost(所回楼层作者);reactions/votes 无此字段。
  targetUsername?: string;
  // 互动方向:boosts/reactions 给「给出的」与「收到的」都留字段;目前他人主页只走「给出的」。
  received?: boolean;
  // 分页游标:boost/reaction 走游标分页(before_boost_id / before_reaction_user_id),
  // 这里存「本条 id」作为下一页游标;投票走 topic list 页码,不需要。
  cursor?: number;
}

// 一页用户历史(discourse 插件页各不相同:boost/reaction 用游标、votes 用 page,统一成 hasMore)。
export interface UserHistoryPage {
  items: UserHistoryItem[];
  hasMore: boolean;
}

// /user_actions.json 的 action_type:4=发布话题 5=回复。
export enum UserActionType {
  NEW_TOPIC = 4,
  REPLY = 5
}

export interface UserActivityItem {
  actionType: number;
  topicId: number;
  postNumber?: number;
  title: string;
  // 该动作对应楼层的正文摘要(纯文本);列表页用,个人中心预览不显示。
  excerpt: string;
  categoryId?: number;
  tags: TopicTag[];
  createdAt?: string;
  // 该动作对应楼层的作者(user_actions 的 avatar_template/username/name);列表左侧出头像。
  // 接口不返回 flair 字段,故头像无右下角标。
  author?: User;
}

// 一页用户动态 + 是否还有更多(user_actions 按 offset 翻页)。
export interface UserActivityPage {
  items: UserActivityItem[];
  hasMore: boolean;
}

// 列表用户 + 当前登录者是否已关注 TA。BasicUserSerializer 通常不提供关系,未知时不允许行内 toggle。
export interface FollowUserItem {
  user: User;
  isFollowed?: boolean;
}

// discourse-follow /u/{username}/follow/{followers|following}.json 返回完整列表,hasMore 为 false。
export interface FollowListPage {
  items: FollowUserItem[];
  hasMore: boolean;
}

// 资料编辑页的可编辑字段(来自 /u/{username}.json 的 user + user.user_profile)。
export interface ProfileEditableData {
  // 昵称(显示名),对应 form user[name]。
  name: string;
  // 头衔,对应 form user[title]。
  title: string;
  // 网站 URL,对应 form user[website]。
  website: string;
  // 所在地,对应 form user[location](存于 user.user_profile.location)。
  location: string;
  // 简介原文 markdown,对应 form user[bio_raw](存于 user.user_profile.bio_raw)。
  bioRaw: string;
  // 登录名(不可编辑,仅展示)。
  username: string;
  // 头像模板(/u/{u}.json 的 user.avatar_template,{size} 占位)。仅用于编辑页展示当前头像。
  avatarTemplate?: string;
}
