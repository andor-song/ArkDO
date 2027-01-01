import { ChatMessage, ChatMessageReaction, ChatMessageUser } from '../../models/ChatMessage';
import { AppConstants } from '../../common/constants/AppConstants';
import { ChallengeState, JsonNetworkClient, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedFrom, unexpectedResponse } from '../network/NetworkResults';
import { HtmlText } from '../content/HtmlText';
import { chatLinks } from './ChatLinks';

// 私信聊天服务(Discourse Chat 原生消息)。
//
// 数据链路(全部纯 HTTP,官方 chat 插件接口,已核源码 routes.rb/MessageSerializer):
//   - 拉历史:  GET  /chat/api/channels/{id}/messages?page_size=50&target_message_id=&direction=
//   - 发消息:  POST /chat/{channel_id}           body { message, staged_id }
//   - 标记已读: PUT  /chat/api/channels/{id}/read?message_id={mid}
// 实时收新消息不在这里:走 MessageBus 订阅 /chat/{channel_id}(sent 事件带完整消息对象,
// 由原生 MessageBus 长轮询回传,聊天页在 MessageBusEventBus 上监听过滤)。
//
// 发送是「乐观 UI」:先本地暂存 + 后台上传;成功等 MessageBus 的 sent 事件(staged_id 匹配)
// 或 POST 确认的正式 id 替换暂存消息；无确认时仍保留「发送未确认」状态。

// 一页聊天消息(含历史方向游标)。
export interface ChatMessagesPage {
  messages: ChatMessage[];
  hasMorePast: boolean;
}

// 发送结果:服务端确认的正式消息 id + 本端暂存 id(MessageBus sent 事件据此对齐)。
export interface ChatSendResult {
  messageId: number;
  stagedId: number;
}

interface ChatReply {
  success?: boolean | string;
  error?: Object;
  errors?: Object[];
}

interface ChatSendResponse extends ChatReply {
  message_id?: number;
}

// meta 游标(单独声明接口,ArkTS 不允许对象字面量作为类型声明)。
interface ChatMessagesMeta {
  can_load_more_past?: boolean;
  can_load_more_future?: boolean;
}

interface ChatMessagesEnvelope extends ChatReply {
  messages?: ChatMessageRaw[];
  meta?: ChatMessagesMeta;
}

// 服务端消息对象(MessageSerializer 精简字段)。导出供 MessageBus 事件("chat_message"
// 原样对象)复用同一套解析。
export interface ChatMessageRaw {
  id?: number;
  message?: string;
  cooked?: string;
  created_at?: string;
  edited?: boolean;
  deleted_at?: string;
  in_reply_to_id?: number;
  thread_id?: number | null;
  user?: ChatMessageUser;
  reactions?: ChatMessageReactionRaw[];
}

export interface ChatMessageReactionRaw {
  emoji?: string;
  count?: number;
  usernames?: string[];
}

function validMessageId(id: number | undefined): boolean {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function acceptedReply(reply: ChatReply): boolean {
  return !!reply && typeof reply === 'object' && !Array.isArray(reply) && !reply.error &&
    (reply.errors === undefined || (Array.isArray(reply.errors) && reply.errors.length === 0)) &&
    (reply.success === undefined || reply.success === true || reply.success === 'OK');
}

function parseMessageUser(user?: ChatMessageUser): ChatMessageUser | undefined {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return undefined;
  return {
    id: typeof user.id === 'number' && Number.isSafeInteger(user.id) && user.id !== 0 ? user.id : undefined,
    username: typeof user.username === 'string' ? user.username : undefined,
    name: typeof user.name === 'string' ? user.name : undefined,
    avatar_template: typeof user.avatar_template === 'string' ? user.avatar_template : undefined
  };
}

// 解析一条服务端消息对象 → 本地 ChatMessage。可用于 GET messages（逐条）与
// MessageBus sent 事件的 data.chat_message。删除占位允许缺正文。
export function parseChatMessage(raw: ChatMessageRaw): ChatMessage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const id = raw.id;
  if (id === undefined || !validMessageId(id)) return undefined;
  const text: string = typeof raw.message === 'string' && raw.message.trim().length > 0
    ? raw.message : (typeof raw.cooked === 'string' ? HtmlText.toPlainText(raw.cooked) : '');
  const deletedAt = typeof raw.deleted_at === 'string' && raw.deleted_at.trim().length > 0 ? raw.deleted_at : undefined;
  const links = deletedAt ? [] : chatLinks(text, raw.cooked);
  if (!deletedAt && text.trim().length === 0 && !links.length) return undefined;
  const reactions: ChatMessageReaction[] = [];
  if (Array.isArray(raw.reactions)) {
    for (const reaction of raw.reactions) {
      if (!reaction || typeof reaction.emoji !== 'string' || reaction.emoji.trim().length === 0) continue;
      const count = reaction.count;
      reactions.push({
        emoji: reaction.emoji,
        count: typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined,
        usernames: Array.isArray(reaction.usernames) ? reaction.usernames.filter((value: string): boolean =>
          typeof value === 'string') : undefined
      });
    }
  }
  return {
    id: id,
    message: text || links[0]?.url || '',
    links: links,
    user: parseMessageUser(raw.user),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : undefined,
    edited: raw.edited === true,
    deleted_at: deletedAt,
    in_reply_to_id: validMessageId(raw.in_reply_to_id) ? raw.in_reply_to_id : undefined,
    thread_id: typeof raw.thread_id === 'number' && validMessageId(raw.thread_id) ? raw.thread_id : undefined,
    reactions: reactions
  };
}

export class ChatService {
  private bridge: JsonNetworkClient;

  constructor(bridge: JsonNetworkClient) {
    this.bridge = bridge;
  }

  // 拉一页消息。before 缺省=最新一页;带 before=往更早翻(历史)。
  async fetchMessages(channelId: number, before?: number): Promise<NetworkResult<ChatMessagesPage>> {
    if (!validMessageId(channelId) || (before !== undefined && !validMessageId(before))) {
      return unexpectedResponse<ChatMessagesPage>(0, ChallengeState.NONE, '聊天频道或历史游标无效。',
        undefined, NetworkFailureKind.LOCAL_ABORT);
    }
    const params: string[] = ['page_size=50'];
    if (before !== undefined) {
      params.push(`target_message_id=${before}`);
      params.push('direction=past');
    }
    const path: string = `/chat/api/channels/${channelId}/messages?${params.join('&')}`;
    const response: NetworkResult<string> = await this.bridge.getJson(path);
    if (!response.success) {
      return forwardFailure<ChatMessagesPage>(response);
    }
    if (response.data === undefined || response.data.length === 0) {
      return unexpectedResponse<ChatMessagesPage>(response.statusCode, response.challengeState,
        '站点聊天消息响应为空。');
    }
    try {
      const payload: ChatMessagesEnvelope = JSON.parse(response.data) as ChatMessagesEnvelope;
      if (!acceptedReply(payload) || !Array.isArray(payload.messages)) {
        return unexpectedFrom<ChatMessagesPage>(response, '站点聊天响应缺少有效的消息列表。');
      }
      const raws: ChatMessageRaw[] = payload.messages;
      const messages: ChatMessage[] = [];
      for (let index: number = 0; index < raws.length; index++) {
        const parsed: ChatMessage | undefined = parseChatMessage(raws[index]);
        if (parsed !== undefined) {
          messages.push(parsed);
        }
      }
      if (raws.length > 0 && messages.length === 0) {
        return unexpectedFrom<ChatMessagesPage>(response, '站点返回的聊天消息无法读取。');
      }
      // 按消息 id 升序(旧→新)排好再交回页面:UI 统一「历史在上、最新在下」。
      // 服务端可能按 created_at DESC(最新在前)或 ASC 返回,初载/历史页两种方向都有,
      // 这里不看返回顺序、一律按 id 升序,页面再决定 append/prepend,顺序永不依赖端点。
      messages.sort((a: ChatMessage, b: ChatMessage) => a.id - b.id);
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: {
          messages: messages,
          hasMorePast: payload.meta?.can_load_more_past === true
        }
      };
    } catch (error) {
      return unexpectedResponse<ChatMessagesPage>(response.statusCode, response.challengeState,
        '站点聊天消息响应不是有效 JSON。');
    }
  }

  // 发一条消息(乐观 UI):本端先生成 stagedId 暂存气泡,服务端/MessageBus 通过
  // sent 事件里的 staged_id 与本端对齐替换为正式消息。返回 { messageId, stagedId }。
  // stagedId 由调用方(聊天页)传入:乐观气泡与发往服务端的 staged_id 必须同一个,
  // MessageBus sent 事件回传的 staged_id 才能对齐本地暂存消息。缺省回退内部生成。
  async sendMessage(channelId: number, text: string, stagedId?: number): Promise<NetworkResult<ChatSendResult>> {
    if (!validMessageId(channelId) || text.trim().length === 0) {
      return unexpectedResponse<ChatSendResult>(0, ChallengeState.NONE, '聊天频道或消息正文无效。',
        undefined, NetworkFailureKind.LOCAL_ABORT);
    }
    const sid: number = stagedId !== undefined && validMessageId(stagedId)
      ? stagedId : Math.max(1, Math.floor(Date.now() % 2000000000));
    // POST /chat/{channelId} 的请求体(官方前端同构:message + staged_id)。
    interface ChatSendBody {
      message: string;
      staged_id: number;
    }
    const payload: ChatSendBody = {
      message: text,
      staged_id: sid
    };
    const body: string = JSON.stringify(payload);
    // 聊天页作 Referer,同源带 cookie + CSRF。
    const referrer: string = `${AppConstants.BASE_URL}/chat/c/${channelId}`;
    const response: NetworkResult<string> = await this.bridge.postJson(`/chat/${channelId}`, body, {
      notifyChallenge: true,
      referrer: referrer
    });
    if (!response.success) {
      return forwardFailure<ChatSendResult>(response);
    }
    if (response.data === undefined || response.data.length === 0) {
      return unexpectedResponse<ChatSendResult>(response.statusCode, response.challengeState,
        '站点发送消息响应为空。');
    }
    try {
      const parsed: ChatSendResponse = JSON.parse(response.data) as ChatSendResponse;
      if (!acceptedReply(parsed)) {
        return unexpectedFrom<ChatSendResult>(response, '站点未确认发送结果。');
      }
      const messageId = parsed.message_id;
      if (messageId === undefined || !validMessageId(messageId)) {
        return unexpectedFrom<ChatSendResult>(response, '站点发送消息响应缺少有效的 message_id。');
      }
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: { messageId: messageId, stagedId: sid }
      };
    } catch (error) {
      return unexpectedResponse<ChatSendResult>(response.statusCode, response.challengeState, '站点发送消息响应不是有效 JSON。');
    }
  }

  // 标记已读：聊天页确认最新消息已到视口时调用。
  async markRead(channelId: number, messageId: number): Promise<boolean> {
    if (!validMessageId(channelId) || !validMessageId(messageId)) {
      return false;
    }
    const path: string = `/chat/api/channels/${channelId}/read?message_id=${messageId}`;
    const response: NetworkResult<string> = await this.bridge.putJson(path, {
      referrer: `${AppConstants.BASE_URL}/chat/c/${channelId}`
    });
    if (!response.success) return false;
    if (response.statusCode === 204 || response.statusCode === 205) return true;
    try {
      return acceptedReply(JSON.parse(response.data ?? '') as ChatReply);
    } catch (_) {
      return false;
    }
  }
}
