import { Log } from '../logging/Log';
import { User } from '../../models/User';
import { AuthService, SessionProbe } from '../auth/AuthService';
import { CurrentSite } from '../site/CurrentSite';
import { WebSessionManager } from '../web/WebSessionManager';
import { ChallengeState, JsonNetworkClient, NetworkResult } from '../network/NetworkTypes';
import { AppStateEventBus } from '../session/AppStateEventBus';
import { SessionEventBus } from '../session/SessionEventBus';
import { CurrentUserEventBus } from '../session/CurrentUserEventBus';
import { NotificationEventBus } from './NotificationEventBus';
import { MarkReadByTopicResult, NotificationApi } from './NotificationApi';
import { MessageBusData, MessageBusEvent, MessageBusEventBus } from '../message/MessageBusEventBus';

// 私信/邀请进私信属高优先级未读(highPriority),标记已读时要连带把 highPriority 也减 1。
const HIGH_PRIORITY_TYPES: number[] = [6, 7];

const LOG_TAG: string = '[ArkDO][Notification]';
// 前台轮询基准周期与抖动幅度。实时通道(MessageBus /notification/<id>)是主路径,轮询只作校正兜底:
// 补齐后台漏掉的事件、纠正乐观递减的漂移,故降到 5 分钟基准(±20% 抖动打散节拍,避开 CF 行为分析),
// 用 setTimeout 链而非 setInterval。实时通道到达时会即时刷新,无须等这个周期。
const POLL_INTERVAL_BASE_MS: number = 300000;
const POLL_JITTER_RATIO: number = 0.2;
// 通知频道到事件后合并突发的去抖窗口:一批通知(如连续几条回复)只触发一次权威 refresh。
const MESSAGE_BUS_REFRESH_DEBOUNCE_MS: number = 1500;
// MessageBus 通知频道前缀:/notification/<userId>。收到该前缀的任意消息即视作"未读态变化,去刷新"。
const NOTIFICATION_CHANNEL_PREFIX: string = '/notification/';

// 头像未读数轮询服务:登录后由 RootTabPage start(),前台时每 POLL_INTERVAL_MS 拉一次
// /session/current.json(复用 AuthService),解析未读并发到 NotificationEventBus。
// 特意"静默":不经过 RootTabPage.checkCurrentUser 那条会更新 isCheckingSession 的路径,
// 否则头像会每 45s 闪一下 loading。后台自动停表,回前台再拉一次+续表。
export class NotificationService {
  private authService: AuthService;
  private api: NotificationApi;
  private started: boolean = false;
  private intervalId: number = -1;
  private unsubscribeAppState?: () => void = undefined;
  private unsubscribeMessageBus?: () => void = undefined;
  // 通知频道去抖计时器:!== -1 表示已排定一次待触发的 refresh,期间的后续事件被合并。
  private messageBusRefreshTimer: number = -1;
  // 请求序号:丢弃过期/stop 后返回的响应,避免旧结果覆盖新状态。
  private refreshSequence: number = 0;

  constructor(bridge: JsonNetworkClient) {
    this.authService = new AuthService(bridge);
    this.api = new NotificationApi(bridge);
  }

  // 点系统推送打开帖子时调用:把该帖对应楼层那条未读通知标记已读,并乐观地把铃铛未读数减 1。
  // 即发即忘,失败静默——标不上(找不到匹配/网络失败)就维持现状,等下次轮询用服务端值覆盖,
  // 绝不擅自改动铃铛(见 NotificationEventBus.decrementUnread 的 0/空窗保护)。
  async markPushNotificationRead(topicId: number, postNumber?: number): Promise<void> {
    try {
      const result: MarkReadByTopicResult = await this.api.markReadByTopic(topicId, postNumber);
      if (!result.marked) {
        return;
      }
      const highPriority: boolean = HIGH_PRIORITY_TYPES.indexOf(result.notificationType) >= 0;
      NotificationEventBus.decrementUnread(highPriority);
    } catch (err) {
      Log.i(`${LOG_TAG} markPushNotificationRead failed topicId=${topicId} error=${JSON.stringify(err)}`);
    }
  }

  // 登录成功/会话确认后调用。重复调用安全:已启动则只补拉一次。
  //
  // snapshotFresh=true 表示调用方**刚刚**用 /session/current.json 的响应广播过未读数
  // (RootTabPage.checkCurrentUser 的成功分支就是如此)。此时再 refresh() 会立刻发出
  // 第二个一模一样的会话请求 —— 真机 1.0.16 冷启动日志:arkdo_3 在 16:48:23.888 返回、
  // arkdo_4 在 23.915 又发出,相隔 27ms、同一个 8KB 响应。跳过这一次,等下一个轮询周期。
  start(snapshotFresh: boolean = false): void {
    if (snapshotFresh) {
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
    this.stopInterval();
    if (this.unsubscribeAppState) {
      this.unsubscribeAppState();
      this.unsubscribeAppState = undefined;
    }
    if (this.unsubscribeMessageBus) {
      this.unsubscribeMessageBus();
      this.unsubscribeMessageBus = undefined;
    }
    if (this.messageBusRefreshTimer !== -1) {
      clearTimeout(this.messageBusRefreshTimer);
      this.messageBusRefreshTimer = -1;
    }
    this.refreshSequence++; // 作废进行中的请求
    Log.i(`${LOG_TAG} stop`);
    if (clearUnread) {
      NotificationEventBus.publish({ unread: 0, highPriority: 0 });
    }
  }

  // 拉一次未读数并广播。网络/验证失败时保留上次值(不清零),仅登出才清零。
  async refresh(): Promise<void> {
    const seq: number = this.refreshSequence + 1;
    this.refreshSequence = seq;
    const siteEpoch: number = CurrentSite.epoch;
    const sessionVersion: number = SessionEventBus.getCurrentVersion();
    const result: NetworkResult<SessionProbe> = await this.authService.probeSession();
    if (seq !== this.refreshSequence || !this.started || !CurrentSite.isCurrentEpoch(siteEpoch) ||
      sessionVersion !== SessionEventBus.getCurrentVersion()) {
      return;
    }
    const probe: SessionProbe | undefined = result.success ? result.data : undefined;
    const confirmed: boolean = probe?.verdict === 'anonymous-confirmed';
    const rejected: boolean = result.loggedOutByServer === true && result.challengeState === ChallengeState.NONE;
    if (confirmed || rejected) {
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
    if (probe?.verdict !== 'logged-in' || probe.user === undefined) {
      Log.i(`${LOG_TAG} refresh failed status=${result.statusCode} challenge=${result.challengeState}`);
      return;
    }
    const user: User = probe.user;
    WebSessionManager.saveCookies('pollRefresh');
    NotificationEventBus.publish({
      unread: user.unreadNotifications !== undefined ? user.unreadNotifications : 0,
      highPriority: user.unreadHighPriorityNotifications !== undefined ? user.unreadHighPriorityNotifications : 0
    });
    CurrentUserEventBus.publish(user);
  }

  private handleForegroundChanged(isForeground: boolean): void {
    if (!this.started) {
      return;
    }
    if (isForeground) {
      this.refresh();
      this.startInterval();
    } else {
      this.stopInterval();
    }
  }

  // 实时通知频道事件:只认 /notification/<id> 上的 message。payload 直接带权威未读数——
  // 角标取 all_unread_notifications_count(总未读,含私信;已核 user.rb:816/930),
  // 不能用 unread_notifications(只含 high_priority=FALSE,会漏私信,曾导致私信不跳角标)。
  // 有就即时广播,零额外请求、无延迟;缺字段(异常/旧版)才退回去抖 refresh 兜底。挑战/状态类事件忽略。
  private handleMessageBusEvent(event: MessageBusEvent): void {
    if (!this.started || event.type !== 'message' || event.channel === undefined) {
      return;
    }
    if (!event.channel.startsWith(NOTIFICATION_CHANNEL_PREFIX)) {
      return;
    }
    const data: MessageBusData | undefined = event.data;
    if (data !== undefined && data !== null && typeof data.all_unread_notifications_count === 'number') {
      // 直接采信 payload:作废任何在途的轮询响应(避免其带旧值回来覆盖),再广播权威值。
      const highPriority: number = typeof data.unread_high_priority_notifications === 'number'
        ? data.unread_high_priority_notifications : 0;
      this.refreshSequence++;
      NotificationEventBus.publish({ unread: data.all_unread_notifications_count, highPriority: highPriority });
      Log.i(`${LOG_TAG} messageBus notification unread=${data.all_unread_notifications_count} highPriority=${highPriority}`);
      return;
    }
    // payload 缺总未读字段(异常/旧版):退回去抖后拉一次权威计数。已排定则合并,不重复排。
    Log.i(`${LOG_TAG} messageBus notification without counts, fallback to refresh channel=${event.channel}`);
    if (this.messageBusRefreshTimer !== -1) {
      return;
    }
    this.messageBusRefreshTimer = setTimeout(() => {
      this.messageBusRefreshTimer = -1;
      this.refresh();
    }, MESSAGE_BUS_REFRESH_DEBOUNCE_MS);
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
