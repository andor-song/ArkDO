import { SidebarTag, User } from '../../models/User';
import { NameCollator } from '../../common/utils/NameCollator';
import { ChallengeState, JsonNetworkClient, JsonRequestOptions, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedResponse } from '../network/NetworkResults';
import { CookiePresence } from '../web/CookieProbe';
import { SessionVerdict, isTokenDeclaredDead, judgeSession } from './SessionVerdict';

const CURRENT_SESSION_PATH: string = '/session/current.json';
const AUTH_COOKIE_NAME: string = '_t';

interface DiscourseCurrentSessionResponse {
  current_user?: DiscourseCurrentUser | null;
}

interface DiscourseCurrentUser {
  id?: number;
  username?: string;
  name?: string;
  avatar_template?: string;
  animated_avatar?: string;
  unread_notifications?: number;
  unread_high_priority_notifications?: number;
  // 总未读(含私信等高优先级),对应铃铛角标真值(user.rb all_unread_notifications_count:816)。
  // unread_notifications 只数 high_priority=FALSE,会漏掉私信,不能用于角标。
  all_unread_notifications_count?: number;
  draft_count?: number;
  // 侧栏自选的标签与版块。CurrentUserSerializer 里由 UserSidebarMixin 提供:
  // sidebar_tags = 用户 SidebarSectionLink 里 linkable_type='Tag' 的那些,已按话题数倒序、已按可见性过滤;
  // sidebar_category_ids 同理(且已与用户可见版块求过交集)。tagging_enabled 关掉时前者整个不出现。
  sidebar_tags?: DiscourseSidebarTag[];
  sidebar_category_ids?: number[];
  // 信任等级与管理身份。CurrentUserSerializer 里声明为 :trust_level / :admin? / :moderator?,
  // 序列化后的键名是不带问号的 trust_level / admin / moderator。编辑器用它判能否传附件。
  trust_level?: number;
  admin?: boolean;
  moderator?: boolean;
}

// SidebarTagSerializer:id/name/slug/description/pm_only。description 暂不用(抽屉一行放不下)。
interface DiscourseSidebarTag {
  id?: number;
  name?: string;
  slug?: string;
  pm_only?: boolean;
}

// 会话探测结果：把「这次响应说明什么」原样交给调用方，由上层决定迟滞策略
// （两振在 RootTabPage，见 SessionVerdict.shouldApplyAnonymous）。
export interface SessionProbe {
  verdict: SessionVerdict;
  user?: User;
  // **服务端亲口宣告这枚认证令牌已作废**（404 + `Discourse-Logged-Out`）。
  // 上层据此除「把界面切成游客态」之外，还要做隔离凭据的处置（钉指纹 + 清 cookie 仓）——
  // 见 SessionVerdict 文件头与 RootTabPage.handleDeadToken 的说明。
  // 刻意只在 404 时为真:403 可能来自鉴权、权限或限流,单独状态不能证明永久作废。
  // 不可把暂时拒绝误升级成销毁本机凭据。
  tokenDeclaredDead?: boolean;
}

export class AuthService {
  // Compare the payload with the verified partition before publishing any identity or counts.
  static confirmedLoss(result: NetworkResult<SessionProbe>, expectedId?: number): boolean {
    if (result.challengeState !== ChallengeState.NONE || result.error?.requiresChallenge) return false;
    if (result.loggedOutByServer) return result.statusCode === 401 || result.statusCode === 404;
    const probe = result.success ? result.data : undefined;
    return result.statusCode === 401 || result.notLoggedIn === true || probe?.verdict === 'anonymous-confirmed' ||
      (expectedId !== undefined && probe?.verdict === 'logged-in' && probe.user?.id !== expectedId);
  }

  private bridge: JsonNetworkClient;
  private cookiePresence: (name: string) => CookiePresence;
  // 在途的会话探测。真机日志里出现过同一毫秒发出两次 GET /session/current.json
  // (10:07:22.316 arkdo_123/124,触发点是「回前台补查」与通知轮询/看门狗同时到点)。
  // 探测是无参只读,两个并发调用没有任何理由各发一次请求:合并成同一个 Promise,
  // 后来者直接等这一次的结果。第一次落地后立刻清空,下一次调用仍会重新探测。
  private inFlightProbe?: Promise<NetworkResult<SessionProbe>>;

  constructor(bridge: JsonNetworkClient, cookiePresence?: (name: string) => CookiePresence) {
    this.bridge = bridge;
    this.cookiePresence = cookiePresence !== undefined
      ? cookiePresence
      : (_name: string): CookiePresence => CookiePresence.UNKNOWN;
  }

  // 会话探测：把 /session/current.json 的一次响应翻译成四态，本身不做迟滞决策
  // （「要不要据此清登录态」由上层按 SessionVerdict.shouldApplyAnonymous 记账）。
  //
  // 旧实现在这里内联判断「404 且 hasCookie('_t') 为假 → 确认登出」，而 hasCookie 在
  // fetchCookieSync 抛异常时返回 false：一次 Cookie API 抖动就能把用户掀下线。
  // 现在探测异常 = UNKNOWN = 不下任何结论。
  async probeSession(options?: JsonRequestOptions): Promise<NetworkResult<SessionProbe>> {
    if (this.inFlightProbe !== undefined) {
      return this.inFlightProbe;
    }
    const probe: Promise<NetworkResult<SessionProbe>> = this.probeSessionOnce(options);
    this.inFlightProbe = probe;
    try {
      return await probe;
    } finally {
      // 只清自己那一次:若期间已被替换(理论上不会),别把后来者的在途标记抹掉。
      if (this.inFlightProbe === probe) {
        this.inFlightProbe = undefined;
      }
    }
  }

  private async probeSessionOnce(options?: JsonRequestOptions): Promise<NetworkResult<SessionProbe>> {
    const response: NetworkResult<string> = await this.bridge.getJson(CURRENT_SESSION_PATH, options);
    const cookiePresence: CookiePresence = this.cookiePresence(AUTH_COOKIE_NAME);
    const declaredDead: boolean = isTokenDeclaredDead(response.statusCode, response.loggedOutByServer);
    if (!response.success) {
      const verdict: SessionVerdict = judgeSession({
        transportOk: false,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        cookiePresence: cookiePresence,
        userPayloadPresent: false,
        serverRejectedToken: response.loggedOutByServer
      });
      if (verdict === 'anonymous-confirmed' || verdict === 'anonymous-unconfirmed') {
        return {
          success: true,
          statusCode: response.statusCode,
          challengeState: response.challengeState,
          loggedOutByServer: response.loggedOutByServer,
          data: { verdict: verdict, tokenDeclaredDead: declaredDead }
        };
      }
      return forwardFailure<SessionProbe>(response);
    }

    if (response.data === undefined) {
      return this.unexpectedProbe(response, '站点当前会话响应为空。');
    }
    try {
      const payload: DiscourseCurrentSessionResponse = JSON.parse(response.data) as DiscourseCurrentSessionResponse;
      const sourceUser: DiscourseCurrentUser | null | undefined = payload.current_user;
      if (sourceUser === undefined || sourceUser === null) {
        return {
          success: true,
          statusCode: response.statusCode,
          challengeState: response.challengeState,
          loggedOutByServer: response.loggedOutByServer,
          data: { verdict: 'anonymous-confirmed', tokenDeclaredDead: declaredDead }
        };
      }
      if (!Number.isSafeInteger(sourceUser.id) || (sourceUser.id as number) <= 0 ||
        typeof sourceUser.username !== 'string' || sourceUser.username.trim().length === 0) {
        return this.unexpectedProbe(response, '站点当前用户响应字段无效。');
      }
      if (response.loggedOutByServer === true) {
        // 拒签头不能被 200 或缓存的用户载荷洗掉;交给上层低频确认,不备份此身份。
        return this.unexpectedProbe(response, '站点会话响应包含矛盾的登录与拒签信号。');
      }
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        loggedOutByServer: response.loggedOutByServer,
        data: { verdict: 'logged-in', user: this.mapCurrentUser(sourceUser) }
      };
    } catch (error) {
      return this.unexpectedProbe(response, '站点当前会话响应不是有效 JSON。');
    }
  }

  private unexpectedProbe(response: NetworkResult<string>, message: string): NetworkResult<SessionProbe> {
    const result: NetworkResult<SessionProbe> =
      unexpectedResponse<SessionProbe>(response.statusCode, response.challengeState, message);
    result.loggedOutByServer = response.loggedOutByServer;
    result.notLoggedIn = response.notLoggedIn;
    return result;
  }

  // 兼容只需要 User 的调用方,但原始拒签证据不能在包装中丢失。
  async getCurrentUser(): Promise<NetworkResult<User | undefined>> {
    const probe: NetworkResult<SessionProbe> = await this.probeSession();
    if (!probe.success) {
      return forwardFailure<User | undefined, SessionProbe>(probe);
    }
    const data: SessionProbe | undefined = probe.data;
    if (data !== undefined && (data.verdict === 'logged-in' || data.verdict === 'anonymous-confirmed')) {
      return {
        success: true,
        statusCode: probe.statusCode,
        challengeState: probe.challengeState,
        loggedOutByServer: probe.loggedOutByServer,
        data: data.verdict === 'logged-in' ? data.user : undefined
      };
    }
    const result: NetworkResult<User | undefined> = unexpectedResponse<User | undefined>(
      probe.statusCode, probe.challengeState,
      data === undefined ? '站点当前会话探测响应为空。' : '会话状态不明确(保留上一次登录态)。');
    result.loggedOutByServer = probe.loggedOutByServer;
    return result;
  }

  private validCount(value?: number): number | undefined {
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }

  private mapCurrentUser(sourceUser: DiscourseCurrentUser): User {
    // 新版总数包含高优先级。旧版只有普通未读与私信两个分开的计数。
    const high = this.validCount(sourceUser.unread_high_priority_notifications) ?? 0;
    const normal = this.validCount(sourceUser.unread_notifications) ?? 0;
    const total = this.validCount(sourceUser.all_unread_notifications_count) ?? this.validCount(normal + high) ?? high;
    return {
      id: sourceUser.id as number,
      username: sourceUser.username as string,
      displayName: sourceUser.name,
      avatarTemplate: sourceUser.avatar_template,
      animatedAvatar: sourceUser.animated_avatar ? sourceUser.animated_avatar : undefined,
      unreadNotifications: total,
      unreadHighPriorityNotifications: Math.min(high, total),
      draftCount: typeof sourceUser.draft_count === 'number' ? sourceUser.draft_count : 0,
      sidebarTags: this.mapSidebarTags(sourceUser.sidebar_tags),
      sidebarCategoryIds: this.mapSidebarCategoryIds(sourceUser.sidebar_category_ids),
      trustLevel: typeof sourceUser.trust_level === 'number' ? sourceUser.trust_level : 0,
      admin: sourceUser.admin === true,
      moderator: sourceUser.moderator === true
    };
  }

  // 退出登录:DELETE /session/{username}(CSRF/Cookie 由 bridge 同源自动处理)。
  // 成功后由调用方触发 SessionEventBus,走与登录相同的会话刷新链路。
  async logout(username: string): Promise<NetworkResult<boolean>> {
    const response: NetworkResult<string> = await this.bridge.deleteForm(`/session/${encodeURIComponent(username)}`, '');
    if (!response.success) {
      return {
        success: false,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        error: response.error
      };
    }
    return {
      success: true,
      statusCode: response.statusCode,
      challengeState: response.challengeState,
      data: true
    };
  }

  /**
   * 侧栏自选标签。做三件事:字段校验、丢掉私信专用标签(pm_only 在公开列表里筛不出任何东西,
   * 与标签联想的处理一致)、**按名字排序**。
   *
   * 排序不是我们自己加的规则:服务端给的是话题数倒序(serialize_tags 的 `order(topic_count desc)`),
   * 但网页版在前端把它按名字重排了(frontend/discourse/app/models/user.js 的 sidebarTags getter
   * `sort((a, b) => a.name.localeCompare(b.name))`),侧栏看到的就是名字序。这里跟着排才对得上。
   * 放在这层而不是渲染时排:每次会话检查只排一次,抽屉每帧 build 都排就浪费了。
   */
  private mapSidebarTags(sourceTags?: DiscourseSidebarTag[]): SidebarTag[] {
    if (sourceTags === undefined) {
      return [];
    }
    const tags: SidebarTag[] = [];
    for (let index: number = 0; index < sourceTags.length; index++) {
      const item: DiscourseSidebarTag = sourceTags[index];
      if (item.pm_only === true || typeof item.name !== 'string' || item.name.length === 0) {
        continue;
      }
      tags.push({
        id: typeof item.id === 'number' ? item.id : undefined,
        name: item.name,
        slug: typeof item.slug === 'string' && item.slug.length > 0 ? item.slug : undefined
      });
    }
    tags.sort((left: SidebarTag, right: SidebarTag) => NameCollator.compare(left.name, right.name));
    return tags;
  }

  private mapSidebarCategoryIds(sourceIds?: number[]): number[] {
    if (sourceIds === undefined) {
      return [];
    }
    return sourceIds.filter((id: number) => typeof id === 'number' && id > 0);
  }
}
