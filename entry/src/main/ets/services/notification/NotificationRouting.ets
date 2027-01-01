/**
 * 通知行的点击目标判定(纯函数,本地 harness 可跑)。
 *
 * 为什么要抽出来:此前点击一律「有 topicId 就开帖子,没有就什么都不做」,
 * 于是聊天通知被当普通帖子打开、「有人关注了你」(discourse-follow 的 800-802)点了没反应。
 * 分流规则只有这一处,页面按 kind 执行,不再在 UI 里堆 if。
 */
import { LinkRouter, LinkTargetKind } from '../content/LinkRouter';
import { NotificationItem } from '../../models/Notification';

export enum NotificationTargetKind {
  CHAT = 'chat',
  TOPIC = 'topic',
  USER = 'user',
  LINK = 'link',
  NONE = 'none'
}

export interface NotificationTarget {
  kind: NotificationTargetKind;
  topicId?: number;
  postNumber?: number;
  channelId?: number;
  username?: string;
  privateMessage?: boolean;
  url?: string;
}

// discourse-follow 插件的三个类型:关注了你 / 发布了新主题 / 回复了主题。
// 后两个带 topic_id,走 TOPIC;只有「关注了你」没有帖子,该跳发起人主页。
const T_FOLLOWING: number = 800;
const T_FOLLOWING_CREATED_TOPIC: number = 801;
const T_FOLLOWING_REPLIED: number = 802;

// 只在主站的完整路径上识别通知目标，不能把外站或查询参数里的 /chat/c/ 当作频道。
function notificationPath(raw?: string): string {
  if (typeof raw !== 'string' || /[\\\s\u0000-\u001f\u007f]/.test(raw)) return '';
  const match = raw.match(/^(?:https:\/\/linux\.do(?::443)?)?(\/(?!\/).*)$/i);
  return match ? match[1] : '';
}

export function chatChannelIdFromUrl(url: string | undefined): number {
  const path = notificationPath(url).split(/[?#]/)[0];
  const match = path.match(/^\/chat\/c\/[^/]+\/(\d+)(?:\/\d+)?\/?$/);
  const id = match ? Number(match[1]) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function isFollowingType(type: number): boolean {
  return type === T_FOLLOWING || type === T_FOLLOWING_CREATED_TOPIC || type === T_FOLLOWING_REPLIED;
}

/**
 * 判定优先级:频道 > 帖子（含私信） > 发起人 > 主站链接。
 *
 * 频道排在最前是因为它更具体:聊天通知可能同时带 topic_id(每条聊天消息背后都有一句
 * 占位主题),那种帖子打开是空的、也读不出上下文,而频道 id 直接落到聊天页。
 * 判据用「有没有频道 id」而不是通知类型编号:类型编号(29/30)是 Chat 侧的约定,
 * 而 data.chat_channel_id / url 是这条通知自己给出的证据,站点装了与否都不影响正确性。
 */
export function resolveNotificationTarget(item: NotificationItem): NotificationTarget {
  const fromData = item.chatChannelId ?? 0;
  const channelId = Number.isSafeInteger(fromData) && fromData > 0 ? fromData : chatChannelIdFromUrl(item.url);
  if (channelId > 0) {
    return { kind: NotificationTargetKind.CHAT, channelId: channelId };
  }
  const privateMessage = item.type === 6 || item.type === 7;
  if (item.topicId !== undefined && Number.isSafeInteger(item.topicId) && item.topicId > 0) {
    const floor = item.postNumber ?? 0;
    return { kind: NotificationTargetKind.TOPIC, topicId: item.topicId, privateMessage: privateMessage,
      postNumber: Number.isSafeInteger(floor) && floor > 0 ? floor : undefined };
  }
  if (isFollowingType(item.type) && typeof item.actorUsername === 'string' &&
    /^[A-Za-z0-9_.-]{1,60}$/.test(item.actorUsername) && item.actorUsername !== '.' && item.actorUsername !== '..') {
    return { kind: NotificationTargetKind.USER, username: item.actorUsername };
  }
  // 仅有 URL 的提醒也能定位楼层。私信标记必须保留，不能作为普通帖子残留在历史栈里。
  const path = notificationPath(item.url);
  if (path.startsWith('/t/')) {
    const link = LinkRouter.resolve(path);
    if (link.kind === LinkTargetKind.TOPIC) {
      return { kind: NotificationTargetKind.TOPIC, topicId: link.topicId, postNumber: link.postNumber,
        privateMessage: privateMessage };
    }
  }
  if (!privateMessage && /^\/(?:u|badges)\//.test(path)) {
    return { kind: NotificationTargetKind.LINK, url: path };
  }
  return { kind: NotificationTargetKind.NONE };
}
