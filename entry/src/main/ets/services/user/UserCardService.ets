import { ChallengeState, JsonNetworkClient, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedResponse } from '../network/NetworkResults';
import { HtmlText } from '../content/HtmlText';

/**
 * 用户卡片:点头像弹的小浮层。
 *
 * 数据源是 `GET /u/{username}/card.json`(Discourse 的 UserCardSerializer),不是 /summary.json:
 * 卡片要的简介、统计与「能不能关注 / 已关注没有」都在 card 里;而且 discourse-follow 插件的
 * `can_follow` / `is_followed` 只加在 user_card 序列化器上,summary 里没有。
 *
 * 关注 / 取关走插件引擎路由:`PUT /follow/{username}`、`DELETE /follow/{username}`
 * (config/routes.rb: mount Follow::Engine, at: "follow"; put/delete ":username")。
 */

export interface UserCard {
  username: string;
  name?: string;
  avatarTemplate?: string;
  bioExcerpt: string;
  postCount?: number;
  topicCount?: number;
  likesReceived?: number;
  totalFollowers?: number;
  totalFollowing?: number;
  canFollow: boolean;
  isFollowed: boolean;
  canSendPrivateMessage: boolean;
}

interface RawUserCardFields {
  username?: string;
  name?: string;
  avatar_template?: string;
  bio_excerpt?: string;
  post_count?: number;
  topic_count?: number;
  likes_received?: number;
  total_followers?: number;
  total_following?: number;
  can_follow?: boolean;
  is_followed?: boolean;
  can_send_private_message_to_user?: boolean;
}

interface RawUserCard extends RawUserCardFields {
  user?: RawUserCardFields;
}

function cardCount(value?: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export class UserCardService {
  private bridge: JsonNetworkClient;

  constructor(bridge: JsonNetworkClient) {
    this.bridge = bridge;
  }

  async load(username: string): Promise<NetworkResult<UserCard>> {
    const trimmed: string = username.trim();
    if (trimmed.length === 0) {
      return unexpectedResponse<UserCard>(0, ChallengeState.NONE, '缺少用户名。',
        '没有可展示的用户', NetworkFailureKind.LOCAL_ABORT);
    }
    const response: NetworkResult<string> =
      await this.bridge.getJson(`/u/${encodeURIComponent(trimmed)}/card.json`);
    if (!response.success) {
      return forwardFailure<UserCard>(response);
    }
    if (response.data === undefined) {
      return unexpectedResponse<UserCard>(response.statusCode, response.challengeState, '用户卡片响应为空。');
    }
    try {
      const payload: RawUserCard = JSON.parse(response.data) as RawUserCard;
      // Discourse 通常将卡片字段放在 user 下，旧响应的插件字段也可能在顶层。
      const user: RawUserCardFields = payload.user ?? payload;
      const bio: string | undefined = user.bio_excerpt ?? payload.bio_excerpt;
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: {
          username: typeof user.username === 'string' && user.username.length > 0 ? user.username : trimmed,
          name: typeof user.name === 'string' && user.name.length > 0 ? user.name : undefined,
          avatarTemplate: typeof user.avatar_template === 'string' && user.avatar_template.length > 0
            ? user.avatar_template : undefined,
          bioExcerpt: typeof bio === 'string' ? HtmlText.toPlainText(bio).trim() : '',
          postCount: cardCount(user.post_count ?? payload.post_count),
          topicCount: cardCount(user.topic_count ?? payload.topic_count),
          likesReceived: cardCount(user.likes_received ?? payload.likes_received),
          totalFollowers: cardCount(user.total_followers ?? payload.total_followers),
          totalFollowing: cardCount(user.total_following ?? payload.total_following),
          canFollow: (user.can_follow ?? payload.can_follow) === true,
          isFollowed: (user.is_followed ?? payload.is_followed) === true,
          canSendPrivateMessage: (user.can_send_private_message_to_user ?? payload.can_send_private_message_to_user) === true
        }
      };
    } catch (error) {
      return unexpectedResponse<UserCard>(response.statusCode, response.challengeState,
        '用户卡片响应不是有效 JSON。');
    }
  }

  // 关注 / 取关。插件路由不带 .json,响应 {success:"OK"} 不消费。
  async setFollow(username: string, follow: boolean): Promise<NetworkResult<boolean>> {
    const trimmed: string = username.trim();
    if (trimmed.length === 0) {
      return unexpectedResponse<boolean>(0, ChallengeState.NONE, '缺少用户名。',
        '没有可关注的用户', NetworkFailureKind.LOCAL_ABORT);
    }
    const path: string = `/follow/${encodeURIComponent(trimmed)}`;
    const response: NetworkResult<string> = follow
      ? await this.bridge.putJson(path)
      : await this.bridge.deleteForm(path, '');
    if (!response.success) {
      return forwardFailure<boolean>(response);
    }
    return {
      success: true,
      statusCode: response.statusCode,
      challengeState: response.challengeState,
      data: true
    };
  }
}
