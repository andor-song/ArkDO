import { Log } from '../logging/Log';
import { User } from '../../models/User';
import { AuthService, SessionProbe } from '../auth/AuthService';
import { CurrentSite } from '../site/CurrentSite';
import { ChallengeState, JsonNetworkClient, NetworkResult } from '../network/NetworkTypes';
import { AppStateEventBus } from '../session/AppStateEventBus';
import { SessionEventBus } from '../session/SessionEventBus';
import { CurrentUserEventBus } from '../session/CurrentUserEventBus';
import { NativeAccountContext, NativeAccountGrant } from '../session/NativeAccountContext';
import { NotificationEventBus } from './NotificationEventBus';
import { NotificationApi } from './NotificationApi';
import { MessageBusData, MessageBusEvent, MessageBusEventBus } from '../message/MessageBusEventBus';

const LOG_TAG: string = '[ArkDO][Notification]';
// 前台轮询基准周期与抖动幅度。实时通道(MessageBus /notification/<id>)是主路径,轮询只作校正兜底:
// 补齐后台漏掉的事件、纠正乐观递减的漂移,故降到 5 分钟基准(±20% 抖动打散节拍,避开 CF 行为分析),
// 用 setTimeout 链而非 setInterval。实时通道到达时会即时刷新,无须等这个周期。
const POLL_INTERVAL_BASE_MS: number = 300000;
const POLL_JITTER_RATIO: number = 0.2;
// 通知频道到事件后合并突发的去抖窗口:一批通知(如连续几条回复)只触发一次权威 refresh。
const MESSAGE_BUS_REFRESH_DEBOUNCE_MS: number = 1500;
// MessageBus 通知频道前缀:/notification/<userId>。仅接受当前授权用户的完整频道名。
const NOTIFICATION_CHANNEL_PREFIX: string = '/notification/';

// 头像未读数轮询服务:登录后由 RootTabPage start(),前台时每 POLL_INTERVAL_MS 拉一次
// /session/current.json(复用 AuthService),解析未读并发到 NotificationEventBus。
// 特意"静默":不经过 RootTabPage.checkCurrentUser 那条会更新 isCheckingSession 的路径,
// 否则头像会每 45s 闪一下 loading。后台自动停表,回前台再拉一次+续表。
export class NotificationService {
  private pollRevision: number = -1;
  private pendingPoll?: Promise<void>;
  private readsInFlight: Map<string, NativeAccountGrant> = new Map();
  private started: boolean = false;
  private accountId?: number;
  private accountGrant?: NativeAccountGrant;
  private bridge: JsonNetworkClient;
  private intervalId: number = -1;
  private unsubscribeAppState?: () => void = undefined;
  private unsubscribeMessageBus?: () => void = undefined;
  // 通知频道去抖计时器:!== -1 表示已排定一次待触发的 refresh,期间的后续事件被合并。
  private messageBusRefreshTimer: number = -1;
  // 身份确认代次。角标变化不使同一代次的服务端拒签证据失效。
  private refreshSequence: number = 0;

  constructor(bridge: JsonNetworkClient) {
    this.bridge = bridge;
  }

  // 点系统推送打开帖子时调用:把该帖对应楼层那条未读通知标记已读,并乐观地把铃铛未读数减 1。
  // 即发即忘,失败静默——标不上(找不到匹配/网络失败)就维持现状,等下次轮询用服务端值覆盖,
  // 绝不擅自改动铃铛(见 NotificationEventBus.decrementUnread 的 0/空窗保护)。
  async markPushNotificationRead(topicId: number, postNumber?: number): Promise<void> {
    const grant = this.accountGrant;
    if (!grant || !this.currentOwner()) return;
    const key = `${topicId}:${postNumber ?? 0}`;
    const reads = this.readsInFlight;
    if (reads.get(key) === grant) return;
    reads.set(key, grant);
    try {
      // 固定本次启动的账号与桥。列表返回后、预检后和写入回包时都可能已经换号。
      const bridge = this.bridge.bindAudience?.() ?? this.bridge;
      const owns = (): boolean => this.started && this.readsInFlight === reads && grant.owns() &&
        (!bridge.audienceCurrent || bridge.audienceCurrent());
      const version = NotificationEventBus.authoritativeVersion();
      const result = await new NotificationApi(bridge).markReadByTopic(topicId, postNumber, owns);
      if (!result.marked || !owns() || version !== NotificationEventBus.authoritativeVersion()) {
        return;
      }
      NotificationEventBus.decrementUnread(result.highPriority === true, result.notificationId);
    } catch (err) {
      Log.i(`${LOG_TAG} markPushNotificationRead failed topicId=${topicId} error=${JSON.stringify(err)}`);
    } finally {
      if (reads.get(key) === grant) reads.delete(key);
    }
  }

  // 登录成功/会话确认后调用。重复调用安全:已启动则只补拉一次。
  //
  // snapshotFresh=true 表示调用方**刚刚**用 /session/current.json 的响应广播过未读数
  // (RootTabPage.checkCurrentUser 的成功分支就是如此)。此时再 refresh() 会立刻发出
  // 第二个一模一样的会话请求 —— 真机 1.0.16 冷启动日志:arkdo_3 在 16:48:23.888 返回、
  // arkdo_4 在 23.915 又发出,相隔 27ms、同一个 8KB 响应。跳过这一次,等下一个轮询周期。
  start(snapshotFresh: boolean = false, accountId?: number): void {
    // 即使账号 ID 相同，重新授权也不能复用上一次的请求或延迟回调。
    const grant = NativeAccountContext.get();
    this.cancelMessageRefresh();
    if (!this.started || accountId !== this.accountId || this.accountGrant !== grant) {
      this.accountGrant = grant;
      this.readsInFlight = new Map();
      this.pendingPoll = undefined;
      this.accountId = accountId;
      this.refreshSequence++;
    }
    if (snapshotFresh) {
      this.pendingPoll = undefined;
      // 根页刚确认了更新的身份/凭据,此前的轮询(尤其迟到拒签)不能再盖过这份快照。
      this.refreshSequence++;
    }
    if (this.started) {
      if (!snapshotFresh) {
        this.refresh();
      }
      return;
    }
    this.started = true;
    this.unsubscribeAppState = AppStateEventBus.subscribe((isForeground: boolean) => {
      this.handleForegroundChanged(isForeground);
    });
    // 订阅实时通知频道:/notification/<id> 有消息即去抖后拉一次权威未读数。
    this.unsubscribeMessageBus = MessageBusEventBus.subscribe((event: MessageBusEvent) => {
      this.handleMessageBusEvent(event);
    });
    Log.i(`${LOG_TAG} start foreground=${AppStateEventBus.isForeground()} snapshotFresh=${snapshotFresh}`);
    if (AppStateEventBus.isForeground()) {
      if (!snapshotFresh) {
        this.refresh();
      }
      this.startInterval();
    }
  }

  // 登出时清角标;仅暂停鉴权确认时保留上次未读数,不把未知会话误当登出。
  stop(clearUnread: boolean = true): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.accountGrant = undefined;
    this.stopInterval();
    if (this.unsubscribeAppState) {
      this.unsubscribeAppState();
      this.unsubscribeAppState = undefined;
    }
    if (this.unsubscribeMessageBus) {
      this.unsubscribeMessageBus();
      this.unsubscribeMessageBus = undefined;
    }
    this.cancelMessageRefresh();
    this.pendingPoll = undefined;
    this.refreshSequence++; // 作废进行中的请求
    Log.i(`${LOG_TAG} stop`);
    if (clearUnread) {
      NotificationEventBus.publish({ unread: 0, highPriority: 0 });
    }
  }

  private currentOwner(): boolean {
    const grant = this.accountGrant;
    return this.started && grant !== undefined && Number(grant.accountId) === this.accountId && grant.owns();
  }

  private cancelMessageRefresh(): void {
    if (this.messageBusRefreshTimer === -1) return;
    clearTimeout(this.messageBusRefreshTimer);
    this.messageBusRefreshTimer = -1;
  }

  // 拉一次未读数并广播。网络/验证失败时保留上次值(不清零),仅登出才清零。
  async refresh(): Promise<void> {
    if (!AppStateEventBus.isForeground() || !this.currentOwner()) return;
    this.cancelMessageRefresh();
    const revision = NotificationEventBus.revision();
    const seq = this.refreshSequence;
    const pending = this.pendingPoll;
    if (pending) {
      // 相同快照复用在途请求。已有本地已读或实时更新时等旧轮询处理完失权证据，
      // 再按最新快照补一次，不把旧响应当成新请求的结果。
      if (revision === this.pollRevision) return pending;
      await pending;
      if (seq === this.refreshSequence && revision === NotificationEventBus.revision()) await this.refresh();
      return;
    }
    this.pollRevision = revision;
    const poll = this.poll(seq, revision);
    this.pendingPoll = poll;
    try {
      await poll;
    } finally {
      if (this.pendingPoll === poll) this.pendingPoll = undefined;
    }
  }

  private async poll(seq: number, revision: number): Promise<void> {
    const expectedId = this.accountId;
    const siteEpoch: number = CurrentSite.epoch;
    const sessionVersion: number = SessionEventBus.getCurrentVersion();
    const result: NetworkResult<SessionProbe> = await new AuthService(this.bridge).probeSession();
    if (seq !== this.refreshSequence || !this.started || !CurrentSite.isCurrentEpoch(siteEpoch) ||
      sessionVersion !== SessionEventBus.getCurrentVersion()) {
      return;
    }
    const probe: SessionProbe | undefined = result.success ? result.data : undefined;
    const confirmed: boolean = AuthService.confirmedLoss(result, expectedId);
    const rejected: boolean = result.loggedOutByServer === true && result.challengeState === ChallengeState.NONE;
    if (confirmed || rejected) {
      // 原生传输在拒签时可能已经撤权，此时仍须交付证据；已有新授权则不能误伤。
      const current = NativeAccountContext.get();
      if (current && current !== this.accountGrant) return;
      // 先停排程再交原证据,不能重载宿主/请求一次后丢失最初的 404 + 拒签头。
      this.stop(confirmed);
      SessionEventBus.notifySessionRejected({
        source: 'notification-poll', statusCode: result.statusCode,
        siteEpoch: siteEpoch, sessionVersion: sessionVersion,
        anonymousConfirmed: confirmed, tokenDeclaredDead: probe?.tokenDeclaredDead === true,
        loggedOutByServer: result.loggedOutByServer
      });
      return;
    }
    // 仍处理服务器明确的拒签；过期的成功快照则不能覆盖新身份或已读后的角标。
    if (!this.currentOwner() || !AppStateEventBus.isForeground() ||
      revision !== this.pollRevision || revision !== NotificationEventBus.revision()) return;
    if (probe?.verdict !== 'logged-in' || probe.user === undefined) {
      Log.i(`${LOG_TAG} refresh failed status=${result.statusCode} challenge=${result.challengeState}`);
      return;
    }
    const user: User = probe.user;
    NotificationEventBus.publish({
      unread: user.unreadNotifications !== undefined ? user.unreadNotifications : 0,
      highPriority: user.unreadHighPriorityNotifications !== undefined ? user.unreadHighPriorityNotifications : 0
    });
    // 角标监听器本身也可能同步触发登出或换号。
    if (seq === this.refreshSequence && this.currentOwner()) CurrentUserEventBus.publish(user);
  }

  private handleForegroundChanged(isForeground: boolean): void {
    if (!this.started) {
      return;
    }
    if (isForeground) {
      this.refresh();
      this.startInterval();
    } else {
      // 已在途的结果仍能证明失权，但不能充当回前台后的新未读数。
      this.pollRevision = -1;
      this.cancelMessageRefresh();
      this.stopInterval();
    }
  }

  // 实时通知频道事件:只认 /notification/<id> 上的 message。payload 直接带权威未读数——
  // 角标取 all_unread_notifications_count(总未读,含私信;已核 user.rb:816/930),
  // 不能用 unread_notifications(只含 high_priority=FALSE,会漏私信,曾导致私信不跳角标)。
  // 有就即时广播,零额外请求、无延迟;缺字段(异常/旧版)才退回去抖 refresh 兜底。挑战/状态类事件忽略。
  private handleMessageBusEvent(event: MessageBusEvent): void {
    if (event.type !== 'message' || !AppStateEventBus.isForeground() || !this.currentOwner() ||
      event.channel !== `${NOTIFICATION_CHANNEL_PREFIX}${this.accountId}` || event.siteEpoch !== CurrentSite.epoch ||
      event.sessionVersion !== SessionEventBus.getCurrentVersion()) return;
    const data: MessageBusData | undefined = event.data;
    const unread = data?.all_unread_notifications_count;
    const high = data?.unread_high_priority_notifications;
    const highPriority = high === undefined ? 0 : high;
    if (unread !== undefined && Number.isSafeInteger(unread) && unread >= 0 &&
      Number.isSafeInteger(highPriority) && highPriority >= 0 && highPriority <= unread) {
      this.cancelMessageRefresh();
      NotificationEventBus.publish({ unread: unread, highPriority: highPriority });
      return;
    }
    // 缺数或值不合法时保留旧角标。只在本轮前台授权仍有效时合并校正一次。
    if (this.messageBusRefreshTimer !== -1) return;
    const version = NotificationEventBus.authoritativeVersion();
    const timer: number = setTimeout(() => {
      if (this.messageBusRefreshTimer !== timer) return;
      this.messageBusRefreshTimer = -1;
      if (version === NotificationEventBus.authoritativeVersion()) this.refresh();
    }, MESSAGE_BUS_REFRESH_DEBOUNCE_MS);
    this.messageBusRefreshTimer = timer;
  }

  // setTimeout 链自调度:每次刷新后按抖动后的间隔再排下一次,避免固定节拍。
  private startInterval(): void {
    if (this.intervalId !== -1) {
      return;
    }
    this.scheduleNextPoll();
  }

  private scheduleNextPoll(): void {
    this.intervalId = setTimeout(() => {
      this.refresh();
      // stop()/后台会置 -1;仅在仍处于计时态时续排下一次。
      if (this.intervalId !== -1) {
        this.intervalId = -1;
        this.scheduleNextPoll();
      }
    }, this.nextPollDelayMs());
  }

  private nextPollDelayMs(): number {
    const jitter: number = (Math.random() * 2 - 1) * POLL_JITTER_RATIO;
    return Math.round(POLL_INTERVAL_BASE_MS * (1 + jitter));
  }

  private stopInterval(): void {
    if (this.intervalId === -1) {
      return;
    }
    clearTimeout(this.intervalId);
    this.intervalId = -1;
  }
}
