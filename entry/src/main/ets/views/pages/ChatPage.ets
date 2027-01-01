import { KeyboardAvoidMode } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import window from '@ohos.window';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { ChatLink, ChatMessage, ChatMessageReaction, ChatMessageUser } from '../../models/ChatMessage';
import { chatLinks } from '../../services/chat/ChatLinks';
import { User } from '../../models/User';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { NativeAccountContext, NativeAccountGrant } from '../../services/session/NativeAccountContext';
import { RealtimeForumClient } from '../../services/network/RealtimeStreamClient';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import {
  ChatMessageRaw,
  ChatMessagesPage,
  ChatSendResult,
  ChatService,
  parseChatMessage
} from '../../services/chat/ChatService';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { MessageBusData, MessageBusEvent, MessageBusEventBus } from '../../services/message/MessageBusEventBus';
import { UserAvatar } from '../components/UserAvatar';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { showToast } from '../../common/utils/Toast';
import { BRAND_BLUE, ON_DARK_FG } from '../../common/theme/Palette';

const LOG_TAG: string = '[ArkDO][ChatPage]';
// 相邻消息时间差小于该值(ms)不重复显示时间行,微信式。
const TIME_GROUP_GAP_MS: number = 5 * 60 * 1000;

// 未记录来源的行来自历史；POST 只有 id，实时行才可能带显式恢复。
interface ChatRowSource {
  kind: 'post' | 'live';
  restoredAt: number;
}

// 每个实际创建的 ListItem 捕获一份，旧节点的迟到回调不能替新节点报告可见性。
interface ChatRowBinding {
  epoch: number;
  key: string;
  showTime: boolean;
  phase: 'fresh' | 'mounted' | 'gone';
  visible: boolean;
}

interface ChatReadGesture {
  target: number;
  away: boolean;
  towardEnd: boolean;
  expected: ScrollState;
}

interface ChatKeyboardPolicy {
  previous: KeyboardAvoidMode;
  users: number;
}

// 同一窗口的不同 UIContext 包装对象共享避让模式；这里只存计数和进入前的模式。
const keyboardPolicies: Map<number, ChatKeyboardPolicy> = new Map();

// 原生流按频道去重，重叠的两个目的地要等最后一页退出才能退订。
const channelUsers: WeakMap<NativeAccountGrant, Map<number, number>> = new WeakMap();

// 原生聊天页(Discourse Chat 直聊频道)。
//
// 微信式界面:左右气泡(对方左/自己右)+ 对方头像 + 分组时间 + 底部输入条。
// 数据:
//   - 历史:GET /chat/api/channels/{id}/messages?direction=past(上滑加载更早)
//   - 发送:POST /chat/{id}(乐观 UI:本地暂存→服务端确认 message_id→替换)
//   - 实时收:MessageBus 订阅 /chat/{channel_id}(sent 事件带完整消息对象)
//   - 已读:PUT /chat/api/channels/{id}/read?message_id=
@Component
export struct ChatPage {
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  bridge: RealtimeForumClient | undefined = undefined;
  channelId: number = 0;
  title: string = '';
  // 当前登录用户:用于区分「自己/对方」气泡。由宿主(RootTabPage)注入。
  currentUser?: User = undefined;
  owner?: NativeAccountGrant = undefined;
  onBack: () => void = () => {};
  isRouteActive: () => boolean = () => true;
  onOpenLink: (url: string) => void = () => {};

  @State private sessionLost: boolean = false;
  @State private messages: ChatMessage[] = [];
  @State private isInitialLoading: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMorePast: boolean = false;
  @State private pastAction: string = '';
  @State private loadFailed: boolean = false;
  @State private stateMessage: string = '';
  @State private draft: string = '';
  private service?: ChatService = undefined;
  private loading: boolean = false;
  private scroller: Scroller = new Scroller();
  private pageActive: boolean = false;
  private covered: boolean = false;
  private pageEpoch: number = 0;
  private mountEpoch: number = 0;
  private mountedChannel: number = 0;
  private mountedBridge?: RealtimeForumClient = undefined;
  private bottomScrollTimer: number = -1;
  private initialFollowCancelled: boolean = false;
  private lastReadMessageId: number = 0;
  private failedReadId: number = 0;
  private readGesture?: ChatReadGesture = undefined;
  private readRequestInFlight: boolean = false;
  private pendingReadId: number = 0;
  private tailBinding?: ChatRowBinding = undefined;
  private unsubscribeAccount?: () => void = undefined;
  private releaseChannel?: () => void = undefined;
  // 键盘避让:键盘弹出高度(vp)。窗口常驻全屏,须关掉系统整页避让、自己按键盘高度
  // 上移输入条(对齐本工程 CommentInputBar/ComposerPage 的一致范式)。
  @State private keyboardHeight: number = 0;
  private releaseKeyboard?: () => void = undefined;
  private winClass?: window.Window = undefined;
  private onAvoidAreaChange?: (data: window.AvoidAreaOptions) => void = undefined;
  // 历史加载中防止并发。
  private loadingMoreB: boolean = false;
  // 仅由成功返回的历史页推进，不能取已混入离散事件的列表首行。
  private historyBoundary: number = 0;
  // 渲染版本只管 ForEach 失效，不能用来推断数据来源或恢复先后。
  private rowRevisions: Map<number, number> = new Map<number, number>();
  private rowSources: Map<number, ChatRowSource> = new Map<number, ChatRowSource>();
  private peerMessageIds: Set<number> = new Set<number>();
  private restoreSequence: number = 0;
  private stagedSequence: number = Math.floor(Math.random() * 2000000000);

  private ownsChat(rendering: boolean = false): boolean {
    const owner = this.owner;
    return owner !== undefined && (rendering ? owner.owns() : NativeAccountContext.get() === owner) &&
      this.currentUser?.id === Number(owner.accountId) && this.currentUser?.username === owner.username;
  }

  private samePage(epoch: number): boolean {
    return this.pageActive && this.pageEpoch === epoch && this.bridge === this.mountedBridge &&
      this.channelId === this.mountedChannel && Number.isSafeInteger(this.channelId) && this.channelId > 0;
  }

  private isCurrent(epoch: number = this.pageEpoch): boolean {
    return this.samePage(epoch) && this.ownsChat();
  }

  // 被子页覆盖仍接收 MessageBus 和在途回执，但不能替用户发送、打开链接或标已读。
  private canInteract(epoch: number = this.pageEpoch): boolean {
    return this.isCurrent(epoch) && !this.covered && this.isRouteActive();
  }

  // get() 发现失效会同步通知并清空 @State。构建（含延迟行）只读授权，先隐藏，出栈后再通知。
  private canRender(): boolean {
    if (this.sessionLost || !this.pageActive) return false;
    if (this.ownsChat(true)) return true;
    const epoch = this.pageEpoch;
    Promise.resolve().then(() => {
      if (!this.pageActive || this.pageEpoch !== epoch || this.ownsChat()) return;
      // get() 可能已经同步通知该页；否则仍须处理本页的身份不匹配。
      if (this.pageEpoch === epoch) this.closeConversation();
    });
    return false;
  }

  // 在绑定时捕获代次，不能让旧列表/按钮回调用新页面的身份执行。
  private forPage(action: () => void): () => void {
    const epoch: number = this.pageEpoch;
    return () => {
      if (this.isCurrent(epoch)) {
        action();
      }
    };
  }

  // 仅失效界面的返回可跨越延迟清理（pageEpoch 变化），不能跨越离场或重新挂载。
  private backAction(): () => void {
    if (this.ownsChat(true)) return this.forPage(() => { this.onBack(); });
    const mount = this.mountEpoch;
    return () => {
      if (this.pageActive && this.mountEpoch === mount && !this.ownsChat(true)) this.onBack();
    };
  }

  private clearConversation(): void {
    this.rowRevisions.clear();
    this.rowSources.clear();
    this.peerMessageIds.clear();
    this.restoreSequence = 0;
    this.messages = [];
    this.draft = '';
    this.keyboardHeight = 0;
    this.isInitialLoading = false;
    this.isLoadingMore = false;
    this.hasMorePast = false;
    this.pastAction = '';
    this.historyBoundary = 0;
    this.loadFailed = false;
    this.stateMessage = '';
  }

  private closeConversation(): void {
    ++this.pageEpoch;
    this.sessionLost = true;
    this.title = '';
    this.owner = undefined;
    this.currentUser = undefined;
    this.clearConversation();
    this.releaseResources();
  }

  aboutToAppear(): void {
    if (this.pageActive) return;
    this.pageActive = true;
    this.covered = false;
    const epoch: number = ++this.pageEpoch;
    this.mountEpoch = epoch;
    if (!this.ownsChat()) {
      this.closeConversation();
      return;
    }
    this.unsubscribeAccount = NativeAccountContext.subscribe(() => {
      if (this.pageActive && this.pageEpoch === epoch && !this.ownsChat()) this.closeConversation();
    });
    this.sessionLost = false;
    this.clearConversation();
    this.mountedChannel = this.channelId;
    this.mountedBridge = this.bridge;
    this.service = this.bridge ? new ChatService(this.bridge) : undefined;
    // 关掉系统默认整页键盘避让,改为自己按键盘高度上移输入条(背后页面不动,对齐 CommentInputBar)。
    this.acquireKeyboard();
    window.getLastWindow(this.getUIContext().getHostContext() as common.Context).then((win: window.Window) => {
      if (!this.isCurrent(epoch)) return;
      if (!this.covered) this.acquireKeyboard();
      this.winClass = win;
      this.onAvoidAreaChange = (data: window.AvoidAreaOptions) => {
        if (this.canInteract(epoch) && data.type === window.AvoidAreaType.TYPE_KEYBOARD) {
          const height: number = this.getUIContext().px2vp(data.area.bottomRect.height);
          this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, this.forPage(() => {
            if (this.canInteract(epoch)) this.keyboardHeight = height;
          }));
        }
      };
      win.on('avoidAreaChange', this.onAvoidAreaChange);
    }).catch(() => {
      // 拿不到窗口退化为不上移(输入条仍在底部),不影响聊天本身。
    });
    this.subscribeChannel();
    this.loadInitial();
  }

  private setCovered(covered: boolean): void {
    if (this.covered === covered) return;
    this.covered = covered;
    if (covered) {
      this.cancelBottomScroll();
      this.keyboardHeight = 0;
      this.releaseKeyboard?.();
    } else {
      this.acquireKeyboard();
      this.markLatestAtEnd();
    }
  }

  // 首次挂载时窗口可能尚未绑定，getLastWindow 返回后再试一次。
  private acquireKeyboard(): boolean {
    if (this.releaseKeyboard) return true;
    const ui = this.getUIContext();
    const id = ui.getWindowId();
    if (id === undefined) return false;
    let shared = keyboardPolicies.get(id);
    if (!shared) {
      shared = { previous: ui.getKeyboardAvoidMode(), users: 0 };
      ui.setKeyboardAvoidMode(KeyboardAvoidMode.NONE);
      keyboardPolicies.set(id, shared);
    }
    const policy = shared;
    policy.users++;
    this.releaseKeyboard = () => {
      this.releaseKeyboard = undefined;
      if (--policy.users === 0) {
        keyboardPolicies.delete(id);
        ui.setKeyboardAvoidMode(policy.previous);
      }
    };
    return true;
  }

  aboutToDisappear(): void {
    this.pageActive = false;
    ++this.pageEpoch;
    this.releaseResources();
  }

  // 退场只回收非响应式资源，不能写 @State。
  private releaseResources(): void {
    this.unsubscribeAccount?.();
    this.unsubscribeAccount = undefined;
    this.cancelBottomScroll();
    this.loading = false;
    this.loadingMoreB = false;
    this.readRequestInFlight = false;
    this.lastReadMessageId = 0;
    this.failedReadId = 0;
    this.tailBinding = undefined;
    this.releaseChannel?.();
    this.releaseChannel = undefined;
    this.service = undefined;
    if (this.winClass && this.onAvoidAreaChange) {
      this.winClass.off('avoidAreaChange', this.onAvoidAreaChange);
      this.winClass = undefined;
      this.onAvoidAreaChange = undefined;
    }
    this.releaseKeyboard?.();
    this.mountedBridge = undefined;
  }

  // ==================== MessageBus 实时订阅 ====================

  private subscribeChannel(): void {
    const owner = this.owner;
    const bridge = this.mountedBridge;
    if (!this.isCurrent() || !owner || !bridge || this.releaseChannel) return;
    const epoch = this.pageEpoch;
    const channel = this.mountedChannel;
    const users = channelUsers.get(owner) ?? new Map<number, number>();
    const count = users.get(channel) ?? 0;
    users.set(channel, count + 1);
    channelUsers.set(owner, users);
    const unsubscribe = MessageBusEventBus.subscribe((event: MessageBusEvent) => {
      if (this.isCurrent(epoch)) this.handleMessageBusEvent(event);
    });
    this.releaseChannel = () => {
      unsubscribe();
      const remaining = (users.get(channel) ?? 1) - 1;
      if (remaining > 0) {
        users.set(channel, remaining);
      } else {
        users.delete(channel);
        // Root 负责释放旧流；共享 bridge 可能已指向下一代，不能替它退订。
        if (owner.owns()) bridge.unsubscribeChannel(`/chat/${channel}`);
      }
    };
    if (count === 0) bridge.subscribeChannel(`/chat/${channel}`, -1);
  }

  // 只处理本频道的完整消息，不从仅有 id 的事件推断删除或恢复。
  private handleMessageBusEvent(event: MessageBusEvent): void {
    if (!this.isCurrent() || event.type !== 'message' || event.channel !== `/chat/${this.channelId}`) {
      return;
    }
    if (!event.data || typeof event.data !== 'object') {
      return;
    }
    const record: MessageBusData = event.data;
    const chatRaw: ChatMessageRaw | undefined = record.chat_message as ChatMessageRaw | undefined;
    if (!chatRaw) {
      return;
    }
    const parsed: ChatMessage | undefined = parseChatMessage(chatRaw);
    if (!parsed || !Number.isSafeInteger(parsed.id) || (!parsed.deleted_at && !parsed.message)) {
      return;
    }
    this.rememberPeer(parsed);
    const action: string = record.type ?? '';
    const staged: number = record.staged_id ?? 0;
    // staged_id 不是身份证明。只有自己发出的回执才能消除本地行（包括迟到的确认）。
    const local: number = (action === 'sent' || action === '') && staged > 0 && this.isMine(parsed)
      ? this.messages.findIndex((m: ChatMessage) => m.id < 0 && m.stagedId === staged) : -1;
    this.putConfirmed(parsed, local, action);
  }

  // 去重前只记明确属于他人的 id，后续匿名占位不能抹掉冲突，也不为占位推断作者。
  private rememberPeer(message: ChatMessage): void {
    if (message.user?.id !== undefined && !this.isMine(message)) {
      this.peerMessageIds.add(message.id);
    }
  }

  // 删除后的序列化对象仍可能带正文和反应，进入时间线前就丢弃这两项。
  private displayMessage(message: ChatMessage): ChatMessage {
    if (!message.deleted_at) {
      return message;
    }
    return {
      id: message.id, user: message.user, created_at: message.created_at,
      deleted_at: message.deleted_at, message: '该消息已删除'
    };
  }

  private invalidateRow(id: number): void {
    this.rowRevisions.set(id, (this.rowRevisions.get(id) ?? 0) + 1);
  }

  // POST 只确认 id，不能覆盖先到的完整消息；sent 重放也不能回滚后续编辑。
  private putConfirmed(message: ChatMessage, local: number, action?: string): void {
    const rows: ChatMessage[] = this.messages.slice();
    if (local >= 0) {
      rows.splice(local, 1);
    }
    const index: number = rows.findIndex((m: ChatMessage) => m.id < 0 || m.id >= message.id);
    const next: ChatMessage | undefined = index < 0 ? undefined : rows[index];
    const existing: boolean = next?.id === message.id;
    const tail: boolean = !next || next.id < 0;
    const follow: boolean = tail && local < 0 && (action === 'sent' || action === '') &&
      (this.messages.length === 0 || this.atEnd());
    const source: ChatRowSource | undefined = this.rowSources.get(message.id);
    const replay: boolean = action === 'sent' && !message.deleted_at && (source?.kind === 'live' || next?.edited === true);
    const keepDeleted: boolean = !!next?.deleted_at && action !== 'restore' && !message.deleted_at;
    if (!existing || (action !== undefined && !replay && !keepDeleted)) {
      if (existing) {
        this.invalidateRow(message.id);
      }
      if (action === undefined) {
        this.rowSources.set(message.id, { kind: 'post', restoredAt: 0 });
      } else {
        // 后续编辑保留上次明确恢复的顺序，但本身不构成恢复。
        const restoredAt: number = message.deleted_at ? 0 :
          (action === 'restore' ? ++this.restoreSequence : (source?.restoredAt ?? 0));
        this.rowSources.set(message.id, { kind: 'live', restoredAt: restoredAt });
      }
      rows.splice(index < 0 ? rows.length : index, existing ? 1 : 0, this.displayMessage(message));
    } else if (local < 0) {
      return;
    }
    this.messages = rows;
    if (tail && local >= 0) {
      this.markLatestAtEnd();
    } else if (follow) {
      this.scheduleBottomScroll(message.id);
    }
  }

  // ==================== 数据加载 ====================

  // 负 id 按提交顺序留在尾部。完整历史可补全 POST 的临时正文，但不能覆盖实时编辑。
  private mergeHistory(history: ChatMessage[], restoresAtDispatch: number): number {
    const byId: Map<number, ChatMessage> = new Map<number, ChatMessage>();
    let boundary: number = 0;
    for (const item of history) {
      if (!Number.isSafeInteger(item.id) || item.id <= 0) {
        continue;
      }
      this.rememberPeer(item);
      if (!byId.get(item.id)?.deleted_at) {
        byId.set(item.id, this.displayMessage(item));
        boundary = boundary === 0 ? item.id : Math.min(boundary, item.id);
      }
    }
    const locals: ChatMessage[] = [];
    for (const item of this.messages) {
      if (item.id < 0) {
        locals.push(item);
        continue;
      }
      const snapshot: ChatMessage | undefined = byId.get(item.id);
      const source: ChatRowSource | undefined = this.rowSources.get(item.id);
      // 只有本次 GET 发出后才收到的显式恢复能胜过其中的删除。
      const deletion: boolean = !!snapshot?.deleted_at && !item.deleted_at &&
        (source?.restoredAt ?? 0) <= restoresAtDispatch;
      const canonical: boolean = source?.kind === 'post' && snapshot !== undefined &&
        !!snapshot.message && this.isMine(snapshot);
      if (deletion || canonical) {
        this.rowSources.delete(item.id);
        this.invalidateRow(item.id);
      } else {
        byId.set(item.id, item);
      }
    }
    const confirmed: ChatMessage[] = [];
    byId.forEach((item: ChatMessage) => { confirmed.push(item); });
    confirmed.sort((a: ChatMessage, b: ChatMessage) => a.id - b.id);
    this.messages = confirmed.concat(locals);
    return boundary;
  }

  private async loadInitial(): Promise<void> {
    if (!this.isCurrent() || !this.service || this.loading) {
      return;
    }
    this.loading = true;
    this.initialFollowCancelled = false;
    this.isInitialLoading = true;
    this.loadFailed = false;
    this.stateMessage = '';

    const epoch: number = this.pageEpoch;
    const channel: number = this.channelId;
    const restoresAtDispatch: number = this.restoreSequence;
    let result: NetworkResult<ChatMessagesPage>;
    try {
      result = await this.service.fetchMessages(channel);
    } catch (_) {
      if (this.isCurrent(epoch)) {
        this.loading = false;
        this.isInitialLoading = false;
        this.loadFailed = true;
        this.stateMessage = '聊天记录加载失败，请重试';
      }
      return;
    }
    if (!this.isCurrent(epoch)) {
      return;
    }
    this.loading = false;
    this.isInitialLoading = false;

    if (!result.success || result.data === undefined) {
      this.loadFailed = true;
      this.stateMessage = friendlyFailure(result, { subject: '聊天记录', action: '加载' });
      Log.i(`${LOG_TAG} initial load failed ${rawFailure(result)}`);
      return;
    }
    const previousCount: number = this.messages.length;
    const follow: boolean = !this.initialFollowCancelled && (previousCount === 0 || this.atEnd());
    this.historyBoundary = this.mergeHistory(result.data.messages, restoresAtDispatch);
    this.hasMorePast = result.data.hasMorePast && this.historyBoundary > 0;
    Log.i(`${LOG_TAG} initial loaded count=${this.messages.length} hasMore=${this.hasMorePast}`);
    if (follow && this.messages.length > previousCount) {
      const tail: number = this.latestConfirmedIndex();
      this.scheduleBottomScroll(tail >= 0 ? this.messages[tail].id : 0);
    }
  }

  // 上滑到顶加载更早历史:prepend 到列表,保持原首条位置。
  private async loadMorePast(): Promise<void> {
    if (!this.isCurrent() || !this.service || this.loadingMoreB || !this.hasMorePast ||
      this.historyBoundary <= 0 || this.messages.length === 0) {
      return;
    }
    this.loadingMoreB = true;
    this.isLoadingMore = true;
    this.pastAction = '';
    const before: number = this.historyBoundary;
    const anchor: number = this.messages[0].id;
    const epoch: number = this.pageEpoch;
    const channel: number = this.channelId;
    const restoresAtDispatch: number = this.restoreSequence;
    let result: NetworkResult<ChatMessagesPage>;
    try {
      result = await this.service.fetchMessages(channel, before);
    } catch (_) {
      if (this.isCurrent(epoch)) {
        this.pastAction = '更早的消息加载失败，点此重试';
      }
      return;
    } finally {
      if (this.isCurrent(epoch)) {
        this.loadingMoreB = false;
        this.isLoadingMore = false;
      }
    }

    if (!this.isCurrent(epoch)) {
      return;
    }
    if (!result.success || result.data === undefined) {
      this.pastAction = '更早的消息加载失败，点此重试';
      return;
    }
    const previousCount: number = this.messages.length;
    const boundary: number = this.mergeHistory(result.data.messages, restoresAtDispatch);
    if (boundary <= 0 || boundary >= before) {
      this.hasMorePast = false;
      return;
    }
    this.historyBoundary = boundary;
    this.hasMorePast = result.data.hasMorePast;
    if (this.messages.length === previousCount) {
      // 已拉到更早的边界但整页都在实时列表中，避免自动连翻，也保留继续加载的入口。
      this.pastAction = this.hasMorePast ? '点此加载更早的消息' : '';
      return;
    }
    if (this.messages[0].id === anchor) {
      return;
    }
    // 延时内也可能插入新行。按原首条 id 重找锚点，再计入前面两个固定 ListItem。
    setTimeout(this.forPage(() => {
      if (!this.canInteract()) return;
      const index: number = this.messages.findIndex((m: ChatMessage) => m.id === anchor);
      if (index >= 0) {
        this.scroller.scrollToIndex(2 + index, false, ScrollAlign.START);
      }
    }), 50);
  }

  // ==================== 发送(乐观 UI) ====================

  private async submitDraft(epoch: number): Promise<void> {
    if (!this.canInteract(epoch) || !this.service) {
      return;
    }
    const text: string = this.draft.trim();
    if (text.length === 0) {
      return;
    }
    // 同一毫秒的两次提交也有不同的正 staged_id；负值仅作本地行 id。
    do {
      this.stagedSequence = this.stagedSequence % 2000000000 + 1;
    } while (this.messages.some((m: ChatMessage) => m.id === -this.stagedSequence));
    const stagedId: number = this.stagedSequence;
    this.draft = '';
    const stagedUser: ChatMessageUser | undefined = this.currentUser ? {
      id: this.currentUser.id,
      username: this.currentUser.username,
      name: this.currentUser.displayName,
      avatar_template: this.currentUser.avatarTemplate
    } : undefined;
    const optimistic: ChatMessage = {
      id: -stagedId,
      message: text,
      user: stagedUser,
      created_at: new Date().toISOString(),
      pending: true,
      stagedId: stagedId
    };
    this.messages = this.messages.concat([optimistic]);
    this.scheduleBottomScroll();

    let result: NetworkResult<ChatSendResult> | undefined = undefined;
    try {
      result = await this.service.sendMessage(this.channelId, text, stagedId);
    } catch (_) {
      // 请求可能已送达，不能自动重发。
    }
    if (!this.isCurrent(epoch)) {
      return;
    }
    const index: number = this.messages.findIndex((m: ChatMessage) => m.pending === true && m.stagedId === stagedId);
    if (index < 0) {
      // 自己的 sent 回执已先确认，迟到的 POST 失败也不再提示。
      return;
    }
    const settled: ChatMessage = this.cloneMessage(optimistic);
    settled.pending = false;
    const messageId: number = result?.data?.messageId ?? 0;
    if (result?.success && Number.isSafeInteger(messageId) && messageId > 0) {
      const known: ChatMessage | undefined = this.messages.find((m: ChatMessage) => m.id === messageId);
      // POST 已关联这条草稿。匿名删除只保留原占位，不补作者；明确的他人消息仍算冲突。
      if (!known || this.isMine(known) ||
        (known.deleted_at && known.user?.id === undefined && !this.peerMessageIds.has(messageId))) {
        settled.id = messageId;
        settled.stagedId = undefined;
        settled.links = chatLinks(settled.message);
        this.putConfirmed(settled, index);
        return;
      }
    }
    settled.failed = true;
    const rows: ChatMessage[] = this.messages.slice();
    rows[index] = settled;
    this.messages = rows;
    const notice: string = result && result.statusCode >= 400 && result.statusCode < 500 && result.statusCode !== 408
      ? friendlyFailure(result, { subject: '消息', action: '发送' }) : '发送结果未知，请先核对聊天记录';
    showToast(this.getUIContext(), notice, 1800);
  }

  // 复制一条消息对象(ArkTS 不允许 spread 对象字面量,合并字段时用它)。
  private cloneMessage(src: ChatMessage): ChatMessage {
    const dest: ChatMessage = {
      id: src.id,
      message: src.message,
      user: src.user,
      created_at: src.created_at,
      edited: src.edited,
      deleted_at: src.deleted_at,
      in_reply_to_id: src.in_reply_to_id,
      thread_id: src.thread_id,
      reactions: src.reactions,
      id_cursor: src.id_cursor,
      pending: src.pending,
      stagedId: src.stagedId,
      failed: src.failed
    };
    return dest;
  }

  private async markReadTo(messageId: number): Promise<void> {
    if (!this.canInteract() || !this.service || messageId <= this.lastReadMessageId || this.readRequestInFlight) {
      return;
    }
    const epoch: number = this.pageEpoch;
    const channel: number = this.channelId;
    this.readRequestInFlight = true;
    let success: boolean = false;
    try {
      success = await this.service.markRead(channel, messageId);
    } catch (_) {
      // 保留已确认的水位，下次到达底部可重试。
    }
    if (!this.isCurrent(epoch)) {
      return;
    }
    this.readRequestInFlight = false;
    if (this.pendingReadId === messageId) {
      // 请求期间重复到达底部，不得在失败后通过布局回调自动重试。
      this.pendingReadId = 0;
    }
    this.readGesture = undefined;
    this.failedReadId = success ? 0 : messageId;
    if (success) this.lastReadMessageId = messageId;
    // 期间若有新的尾行，仍须核对该行的挂载、曝光和实际位置。
    this.markLatestAtEnd(false);
  }

  private endPosition(): boolean | undefined {
    try {
      return this.scroller.isAtEnd();
    } catch (_) {
      // List 尚未绑定时，既不能证明已到底，也不能证明曾离开底部。
      return undefined;
    }
  }

  private atEnd(): boolean {
    return this.endPosition() === true;
  }

  private latestConfirmedIndex(): number {
    for (let i: number = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].id > 0) {
        return i;
      }
    }
    return -1;
  }

  private setRowMounted(row: ChatRowBinding, mounted: boolean): void {
    if (!this.isCurrent(row.epoch)) {
      return;
    }
    row.phase = mounted ? 'mounted' : 'gone';
    if (!mounted) {
      row.visible = false;
    } else if (row.visible && this.tailBinding === row) {
      this.markLatestAtEnd(false);
    }
  }

  private setRowVisible(row: ChatRowBinding, visible: boolean): void {
    // 首次布局曝光可能早于 onAppear；已离场节点的迟到通知不能带入再次挂载。
    if (!this.isCurrent(row.epoch) || row.phase === 'gone') {
      return;
    }
    row.visible = visible;
    if (visible && row.phase === 'mounted' && this.tailBinding === row) {
      this.markLatestAtEnd(false);
    }
  }

  // 物理底部可能只显示暂存行。到达底部与正 id 行的布局曝光可以先后发生，
  // 但单独的编辑重建、曝光或旧请求完成都不能发起新的已读意图。
  private markLatestAtEnd(request: boolean = true, retryId: number = 0): void {
    if (!this.canInteract()) {
      return;
    }
    const index: number = this.latestConfirmedIndex();
    if (index < 0 || this.messages[index].id <= this.lastReadMessageId) {
      return;
    }
    const latest: ChatMessage = this.messages[index];
    if ((request && latest.id !== this.failedReadId) || retryId === latest.id) {
      this.pendingReadId = latest.id;
    }
    const row: ChatRowBinding | undefined = this.tailBinding;
    if (this.bottomScrollTimer !== -1 || this.pendingReadId !== latest.id || this.readRequestInFlight ||
      !row || row.phase !== 'mounted' || !row.visible || row.key !== this.rowKey(latest, index) || !this.atEnd()) {
      return;
    }
    this.pendingReadId = 0;
    this.markReadTo(latest.id);
  }

  private scheduleBottomScroll(readId: number = 0): void {
    if (!this.canInteract()) {
      return;
    }
    // 合并连续新消息的跟随请求；定时器只核对指定 id，不为期间插入的编辑生成已读。
    if (readId > this.lastReadMessageId && readId !== this.failedReadId) {
      this.pendingReadId = readId;
    }
    if (this.bottomScrollTimer !== -1) {
      return;
    }
    const timer: number = setTimeout(this.forPage(() => {
      if (timer !== this.bottomScrollTimer) {
        return;
      }
      this.bottomScrollTimer = -1;
      if (!this.canInteract()) {
        this.pendingReadId = 0;
        return;
      }
      this.scroller.scrollEdge(Edge.Bottom);
      // 短列表原本就在底部时，scrollEdge 不一定再次触发 onReachEnd。
      this.markLatestAtEnd(false);
    }), 60);
    this.bottomScrollTimer = timer;
  }

  // 只有手势开始前已经失败的目标可重试；onReachEnd 本身也会由布局触发。
  private startScroll(): void {
    this.cancelBottomScroll();
    if (this.failedReadId > 0 && !this.readRequestInFlight) {
      this.readGesture = { target: this.failedReadId, away: false, towardEnd: false, expected: ScrollState.Idle };
    }
  }

  // W 只为下一次 D 提供来源。完成拖动的 W 可能已经到底，此时只认紧邻的上次 D 确认的离底位置。
  private trackBottomDrag(): (offset: number, state: ScrollState, source: ScrollSource) => void {
    const epoch = this.pageEpoch;
    return (offset: number, _state: ScrollState, source: ScrollSource) => {
      if (!this.isCurrent(epoch)) return;
      const gesture = this.readGesture;
      if (!gesture) return;
      const away = gesture.away;
      // 反向拖动只能证明离底，不能作为向底部惯性滚动的起点。
      const continuing = away && gesture.towardEnd && offset > 0;
      gesture.away = false;
      gesture.expected = ScrollState.Idle;
      if (!Number.isFinite(offset) || offset === 0) return;
      if (source !== ScrollSource.DRAG && !(continuing && source === ScrollSource.FLING)) return;
      const end = this.endPosition();
      if (end === false || (end === true && (away || offset < 0))) {
        gesture.towardEnd = offset > 0;
        gesture.expected = source === ScrollSource.DRAG ? ScrollState.Scroll : ScrollState.Fling;
      }
    };
  }

  private appliedScroll(): (offset: number, state: ScrollState) => void {
    const epoch = this.pageEpoch;
    return (offset: number, state: ScrollState) => {
      if (!this.isCurrent(epoch)) return;
      const gesture = this.readGesture;
      if (!gesture) return;
      const expected = gesture.expected;
      gesture.expected = ScrollState.Idle;
      gesture.away = false;
      if (expected === ScrollState.Idle || state !== expected || !Number.isFinite(offset) || offset === 0) return;
      if ((offset > 0) !== gesture.towardEnd) return;
      const end = this.endPosition();
      gesture.away = end === false;
      if (end === true && gesture.towardEnd) {
        this.readGesture = undefined;
        // 只排入这个目标，仍需等待尾行挂载、曝光，不能凭后续布局产生新意图。
        this.markLatestAtEnd(false, gesture.target);
      }
    };
  }

  private cancelBottomScroll(): void {
    this.readGesture = undefined;
    if (this.pendingReadId > 0 || this.bottomScrollTimer !== -1) {
      // onScrollStart 先于位置变化，尚未完成的初页不能立刻把跟随重新排上。
      this.initialFollowCancelled = true;
      this.pendingReadId = 0;
    }
    if (this.bottomScrollTimer !== -1) {
      clearTimeout(this.bottomScrollTimer);
      this.bottomScrollTimer = -1;
    }
  }

  // ==================== UI ====================

  build() {
    NavDestination() {
      this.Conversation()
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onWillHide(this.forPage(() => { this.setCovered(true); }))
    .onShown(this.forPage(() => { this.setCovered(false); }))
  }

  @Builder
  private Conversation() {
    HdsNavigation() {
      Column() {
        if (!this.canRender()) {
          Column() {
            Text('登录状态已变更，请返回后重新打开聊天')
              .fontSize(14)
              .fontColor($r('app.color.text_secondary'))
            Button('返回')
              .margin({ top: 12 })
              .onClick(this.backAction())
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        } else if (this.messages.length === 0) {
          Column() {
            if (this.isInitialLoading) {
              LoadingProgress()
                .width(36)
                .height(36)
            } else if (this.loadFailed) {
              Text(this.stateMessage.length > 0 ? this.stateMessage : '加载失败')
                .fontSize(14)
                .fontColor($r('app.color.text_secondary'))
              Button('重试')
                .margin({ top: 12 })
                .onClick(this.forPage(() => { this.loadInitial(); }))
            } else {
              Text('还没有消息')
                .fontSize(14)
                .fontColor($r('app.color.text_tertiary'))
            }
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
        } else {
          List({ scroller: this.scroller }) {
            // 上滑到顶 → 加载更早历史。
            // 用 ListItem+height(0) 作为顶部探针:到达列表顶点触发 onReachStart。
            // 沉浸式标题栏占位:首项从标题栏下方开始(同 MessageInboxPage 的 TitleBarListHeader)。
            ListItem() {
              Column() {
                Blank()
                  .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
              }
              .width('100%')
            }

            ListItem() {
              Row() {
                if (this.isInitialLoading || this.isLoadingMore) {
                  LoadingProgress()
                    .width(18)
                    .height(18)
                    .margin({ top: 10, bottom: 2 })
                } else if (this.loadFailed) {
                  Button('聊天记录加载失败，点此重试')
                    .fontSize(13)
                    .fontColor($r('app.color.text_secondary'))
                    .backgroundColor(Color.Transparent)
                    .onClick(this.forPage(() => { this.loadInitial(); }))
                } else if (this.pastAction.length > 0) {
                  Button(this.pastAction)
                    .fontSize(13)
                    .fontColor($r('app.color.text_secondary'))
                    .backgroundColor(Color.Transparent)
                    .onClick(this.forPage(() => { this.loadMorePast(); }))
                } else if (this.hasMorePast) {
                  Text('上滑加载更早')
                    .fontSize(12)
                    .fontColor($r('app.color.text_tertiary'))
                    .margin({ top: 8, bottom: 2 })
                }
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
            }

            ForEach(this.messages, (item: ChatMessage, index: number) => {
              this.TimelineItem(item, this.rowBinding(item, index))
            }, (item: ChatMessage, index: number) => this.rowKey(item, index))
          }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .onReachStart(this.forPage(() => {
            if (this.pastAction.length === 0) this.loadMorePast();
          }))
          .onScrollStart(this.forPage(() => { this.startScroll(); }))
          .onWillScroll(this.trackBottomDrag())
          .onDidScroll(this.appliedScroll())
          .onScrollStop(this.forPage(() => { this.readGesture = undefined; }))
          .onReachEnd(this.forPage(() => {
            this.readGesture = undefined;
            this.markLatestAtEnd();
          }))
        }

        if (this.canRender()) {
          this.ChatInput(this.pageEpoch)
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.page_bg_gray'))
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle({}),
      content: {
        title: {
          mainTitle: this.canRender() && this.title.length > 0 ? this.title : '聊天'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: this.backAction()
        }
      }
    })
    .titleMode(HdsNavigationTitleMode.MINI)
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
  }

  // ==================== 底部输入条 ====================

  @Builder
  private ChatInput(epoch: number) {
    Row({ space: 8 }) {
      TextArea({
        text: this.draft,
        placeholder: '发消息…'
      })
        .width('100%')
        .layoutWeight(1)
        .backgroundColor($r('app.color.immersive_input_field_bg'))
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_tertiary'))
        .constraintSize({ minHeight: 40, maxHeight: 110 })
        .enterKeyType(EnterKeyType.NEW_LINE)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .onChange((value: string) => {
          if (this.canInteract(epoch)) {
            this.draft = value;
          }
        })

      Button({ type: ButtonType.Circle, stateEffect: true }) {
        // 发送中态由乐观消息自身表示,这里固定显示发送图标;可发送时高亮,否则降透明。
        SymbolGlyph($r('sys.symbol.paperplane_fill'))
          .fontSize(18)
          .fontColor([ON_DARK_FG])
      }
      .width(40)
      .height(40)
      .backgroundColor(BRAND_BLUE)
      .opacity(this.canSend() ? 1 : 0.5)
      .onClick(() => {
        this.submitDraft(epoch);
      })
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 + (this.keyboardHeight > 0 ? this.keyboardHeight : this.sysBottomInset) })
    .backgroundColor($r('app.color.immersive_input_bar_bg'))
  }

  private canSend(): boolean {
    return this.samePage(this.pageEpoch) && this.canRender() && this.service !== undefined && this.draft.trim().length > 0;
  }

  // ==================== 消息行 ====================

  // ForEach 和曝光校验共用同一个键，只换内容或相邻分组已变的行，不把正文放进 key。
  private rowKey(item: ChatMessage, index: number): string {
    const revision: number = this.rowRevisions.get(item.id) ?? 0;
    const group: number = this.shouldShowTime(index) ? 1 : 0;
    const status: string = item.deleted_at ? 'deleted' : (item.failed ? 'failed' : 'normal');
    return `msg_${this.pageEpoch}_${item.id}_${revision}_${group}_${status}`;
  }

  // 在创建 ListItem 时就捕获分组结果；延迟构建子树时，旧 index 可能已因上翻失效。
  private rowBinding(item: ChatMessage, index: number): ChatRowBinding {
    const row: ChatRowBinding = {
      epoch: this.pageEpoch, key: this.rowKey(item, index), showTime: this.shouldShowTime(index),
      phase: 'fresh', visible: false
    };
    // 在两个回调之前绑定尾行实例，同 key 重建也不沿用旧节点的曝光。
    if (item.id > 0 && index === this.latestConfirmedIndex()) {
      this.tailBinding = row;
    }
    return row;
  }

  @Builder
  private TimelineItem(item: ChatMessage, row: ChatRowBinding) {
    ListItem() {
      if (this.samePage(row.epoch) && this.canRender()) {
        this.MessageRow(item, row)
      }
    }
    .onAppear(() => { this.setRowMounted(row, true); })
    .onDisAppear(() => { this.setRowMounted(row, false); })
    .onVisibleAreaChange([0], (visible: boolean, ratio: number) => {
      this.setRowVisible(row, visible && ratio > 0);
    })
  }

  @Builder
  private MessageRow(item: ChatMessage, row: ChatRowBinding) {
    Column() {
      // 分组时间:与上一条超过 5 分钟才显示。
      if (row.showTime) {
        Text(item.created_at !== undefined ? RelativeTime.fromNow(item.created_at) : '')
          .fontSize(11)
          .fontColor($r('app.color.text_tertiary'))
          .margin({ top: 12, bottom: 4 })
          .textAlign(TextAlign.Center)
          .width('100%')
      }

      Row() {
        // 对方(非自己)消息:左侧头像。
        if (!this.isMine(item)) {
          UserAvatar({ user: this.peerUser(item), avatarSize: 34 })
            .margin({ right: 8 })
        }

        Column() {
          if (this.isMine(item)) {
            this.MineBubble(item, row)
          } else {
            this.PeerBubble(item, row)
          }
        }
        .alignItems(this.isMine(item) ? HorizontalAlign.End : HorizontalAlign.Start)

        // 自己消息:右侧头像。
        if (this.isMine(item)) {
          this.avatarOfSelf()
        }
      }
      .width('100%')
      .justifyContent(this.isMine(item) ? FlexAlign.End : FlexAlign.Start)
      .alignItems(VerticalAlign.Top)
      .margin({ top: 2, bottom: 2 })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
  }

  // 同一个消息 id 可以反复编辑、删除或恢复。点击时重新取当前行，旧按钮不能打开旧目标。
  private openMessageLink(row: ChatRowBinding, id: number, index: number, url: string): void {
    if (!this.canInteract(row.epoch) || row.phase !== 'mounted' || !row.visible || id <= 0) return;
    const position = this.messages.findIndex((message: ChatMessage) => message.id === id);
    const current = this.messages[position];
    if (!current || current.deleted_at || current.pending || current.failed || this.rowKey(current, position) !== row.key ||
      current.links?.[index]?.url !== url) return;
    this.onOpenLink(url);
  }

  @Builder
  private MessageLinks(item: ChatMessage, row: ChatRowBinding) {
    if (item.links && item.links.length > 0) {
      ForEach(item.links, (link: ChatLink, index: number) => {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.link'))
            .fontSize(15)
            .fontColor([this.isMine(item) ? ON_DARK_FG : BRAND_BLUE])
          Text(link.label)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isMine(item) ? ON_DARK_FG : BRAND_BLUE)
        }
        .constraintSize({ minHeight: 40 })
        .padding({ left: 7, right: 7, top: 4, bottom: 4 })
        .backgroundColor(this.isMine(item) ? '#22000000' : '#122879E4')
        .borderRadius(10)
        .accessibilityText(link.label)
        .onClick(() => this.openMessageLink(row, item.id, index, link.url))
      }, (_link: ChatLink, index: number) => `link_${row.key}_${index}`)
    }
  }

  @Builder
  private MineBubble(item: ChatMessage, row: ChatRowBinding) {
    Column({ space: 3 }) {
      Text(item.message)
        .fontSize(15)
        .fontColor(ON_DARK_FG)
        .lineHeight(20)
        .copyOption(CopyOptions.LocalDevice)
      this.MessageLinks(item, row)
      Row() {
        if (item.pending === true) {
          LoadingProgress()
            .width(12)
            .height(12)
            .color(ON_DARK_FG)
            .margin({ right: 4 })
          Text('发送中')
            .fontSize(10)
            .fontColor(ON_DARK_FG)
        } else if (item.failed === true) {
          Text('发送未确认')
            .fontSize(10)
            .fontColor(ON_DARK_FG)
        } else {
          Text(item.created_at !== undefined ? RelativeTime.fromNow(item.created_at) : '')
            .fontSize(10)
            .fontColor(ON_DARK_FG)
        }
      }
    }
    .constraintSize({ maxWidth: '62%' })
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor(BRAND_BLUE)
    .borderRadius(16)
  }

  @Builder
  private PeerBubble(item: ChatMessage, row: ChatRowBinding) {
    Column({ space: 3 }) {
      Text(item.message)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .lineHeight(20)
        .copyOption(CopyOptions.LocalDevice)
      this.MessageLinks(item, row)
      if (item.reactions !== undefined && item.reactions.length > 0) {
        Row({ space: 6 }) {
          ForEach(item.reactions, (r: ChatMessageReaction) => {
            if (r.emoji && r.count) {
              Text(`${r.emoji} ${r.count}`)
                .fontSize(11)
                .fontColor($r('app.color.text_secondary'))
            }
          }, (r: ChatMessageReaction, ri: number) => `react_${item.id}_${ri}`)
        }
      }
    }
    .constraintSize({ maxWidth: '62%' })
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor($r('app.color.card_bg'))
    .borderRadius(16)
  }

  @Builder
  private avatarOfSelf() {
    UserAvatar({ user: this.currentUser, avatarSize: 34 })
      .margin({ left: 8 })
  }

  // 缺少作者的消息（含删除占位）只显示通用占位，不能借用本人的头像。
  private peerUser(item: ChatMessage): User | undefined {
    const u: ChatMessageUser | undefined = item.user;
    if (u && u.id !== undefined && (this.currentUser === undefined || u.id !== this.currentUser.id)) {
      return {
        id: u.id,
        username: u.username ?? '',
        displayName: u.name,
        avatarTemplate: u.avatar_template
      };
    }
    return undefined;
  }

  private isMine(item: ChatMessage): boolean {
    if (item.id < 0 && item.stagedId !== undefined) {
      return true;
    }
    return this.currentUser !== undefined && item.user?.id === this.currentUser.id;
  }

  // 与上一条消息相隔超过 TIME_GROUP_GAP_MS 才显示时间行;首条也显示。
  private shouldShowTime(index: number): boolean {
    const item: ChatMessage = this.messages[index];
    if (!item || !item.created_at) {
      return false;
    }
    if (index <= 0) {
      return true;
    }
    const prev: ChatMessage = this.messages[index - 1];
    if (!prev || !prev.created_at) {
      return true;
    }
    const a: number = new Date(item.created_at).getTime();
    const b: number = new Date(prev.created_at).getTime();
    if (isNaN(a) || isNaN(b)) {
      return false;
    }
    return Math.abs(a - b) >= TIME_GROUP_GAP_MS;
  }
}
