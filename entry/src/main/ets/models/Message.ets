import { User } from './User';

// 消息中心一行会话。私信(PM 主题)和聊天(Chat 直聊/群聊频道)分别加载、独立展示。
// 私信进入原生主题详情,聊天进入原生 ChatPage。两源共用头像/摘要/未读点样式。
export interface MessageThread {
  // 当前数据源内的唯一键:chat 频道 id 或私信主题 id。不能据此跨数据源合并。
  topicId: number;
  // 会话标题(服务端 fancy_title 优先、回退 title,已解码 HTML 实体;chat 源用对方用户名)。
  title: string;
  // 会话参与者(chat 源为对方头像;PM 源为 participants 精简对象,无 flair;含自己)。
  participants: User[];
  // 最后回复时间(ISO),行内用 RelativeTime 转「N 天前」。
  lastPostedAt?: string;
  // 未读:unseen=true 表示有新消息未读。
  unseen: boolean;
  // 摘要(excerpt,可能为空)。chat 源为最后一则消息的 excerpt。
  excerpt: string;
  // 回复数(posts_count)。chat 源没有该概念,恒 0。
  postsCount: number;
  // chat 源的站点地址(/chat/c/{title}/{id}),用于识别聊天行;点击仍走原生路由。
  chatUrl?: string;
  // 以下为 PM 源专用:我读到的最新楼层 / slug。
  lastReadPostNumber?: number;
  slug?: string;
}

// 一页收件箱内容:会话行 + 是否还有更多。
export interface MessageInboxPage {
  threads: MessageThread[];
  hasMore: boolean;
}
