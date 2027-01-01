import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { MessageInboxPage as MessageInboxData, MessageThread } from '../../models/Message';
import { User } from '../../models/User';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { MessageService } from '../../services/message/MessageService';
import { LoginGate } from '../../services/session/LoginGate';
import { LoadStateView } from '../components/LoadStateView';
import { UserAvatar } from '../components/UserAvatar';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { ListFooter } from '../components/ListFooter';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { CARD_RADIUS } from '../../common/theme/Metrics';

const LOG_TAG: string = '[ArkDO][MessageInboxPage]';
const PAGE_PADDING: number = 16;
const AVATAR_SIZE: number = 44;
// 私信/聊天列表页。由宿主显式选定数据源,两类消息互不覆盖。
// 行 = 参与者头像 + 会话标题 + 副行(参与者/@回复数/时间) + 未读蓝点。
// 点行进目的地按行类型:chat 会话(channelId 有效) → 原生聊天页;否则原生主题详情页。
@Component
export struct MessageInboxPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge: JsonNetworkClient | undefined = undefined;
  isArkWebReady: boolean = false;
  username: string = '';
  embedded: boolean = false;
  @Prop @Watch('onRefreshRequested') refreshVersion: number = 0;
  inboxKind: 'private' | 'chat' = 'private';
  onBack: () => void = () => {};
  onOpenTopic: (topicId: number, title: string) => void = () => {};
  // 打开原生聊天页(带直聊频道 id 与标题)。chat 会话走它,代替旧 WebView /chat/c/...。
  onOpenChat: (channelId: number, title: string) => void = () => {};
  // 新建私信(可多人):push 由 RootTabPage 注入。
  onComposePrivateMessage: () => void = () => {};

  @State private threads: MessageThread[] = [];
  // ForEach 会保留旧行捕获的 item。只在整批数据被采纳时换代,翻页和按压都保留原行。
  @State private rowGeneration: number = 0;
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private loadFailed: boolean = false;
  @State private notLoggedIn: boolean = false;
  @State private message: string = '';
  private service?: MessageService = undefined;
  private loading: boolean = false;
  private mounted: boolean = false;
  private requestVersion: number = 0;
  private nextPage: number = 2;
  private retryInitial: boolean = true;
  private pendingReload: boolean = false;
  private scroller: Scroller = new Scroller();
  // 当前按下的会话行(topicId,0 = 无)。ThreadRow 是 @Builder,不能自带 @State,
  // 所以按下态由页面持有:按下时记 id、抬起/取消时清空。
  @State private pressedThreadId: number = 0;

  private unsubscribeAudience?: () => void;

  aboutToAppear(): void {
    if (this.bridge?.bindAudience) this.bridge = this.bridge.bindAudience();
    this.unsubscribeAudience = this.bridge?.watchAudience?.(() => {
      this.threads = [];
      this.mounted = false;
      this.requestVersion++;
    });
    this.mounted = true;
    if (this.bridge) {
      this.service = new MessageService(this.bridge);
    }
    this.loadInitial();
  }

  aboutToDisappear(): void {
    this.unsubscribeAudience?.();
    this.unsubscribeAudience = undefined;
    this.mounted = false;
    this.requestVersion++;
    this.pendingReload = false;
    this.loading = false;
  }

  private onRefreshRequested(): void {
    this.loadInitial();
  }

  build() {
    if (this.embedded) {
      this.Content()
    } else {
      HdsNavigation() {
        this.Content()
      }
      .titleBar({
        avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
        enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
        style: buildImmersiveTitleBarStyle({ enableRefreshOffsetChange: true }),
        content: {
          title: {
            mainTitle: this.inboxLabel()
          },
          backIcon: {
            icon: $r('sys.symbol.chevron_left'),
            label: '返回',
            action: () => {
              this.onBack();
            }
          },
          // 「＋」新建私信:收件人自己填、可多人。放在标题栏而不是列表里 ——
          // 空收件箱时列表里没有可依附的位置,而新建恰恰是空态下最想要的动作。
          menu: this.inboxKind === 'private' ? {
            value: [{
              content: {
                icon: $r('sys.symbol.plus'),
                label: '新建私信',
                isEnabled: true,
                action: () => {
                  this.onComposePrivateMessage();
                }
              }
            }]
          } : undefined
        }
      })
      .bindToScrollable([this.scroller])
      .titleMode(HdsNavigationTitleMode.MINI)
      .mode(NavigationMode.Stack)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.page_bg_gray'))
    }
  }

  @Builder
  private Content() {
    if (this.threads.length === 0) {
      Column() {
        if (this.notLoggedIn) {
          Text(`登录后即可查看${this.inboxLabel()}`)
            .fontSize(15)
            .fontColor($r('app.color.text_secondary'))
          Button('立即登录')
            .margin({ top: 16 })
            .onClick(() => { LoginGate.requestLogin(); })
        } else {
          LoadStateView({
            isLoading: this.isInitialLoading,
            loadingText: '加载中…',
            message: this.message.length > 0 ? this.message : '加载失败',
            showRetry: this.loadFailed,
            emptyTitle: this.inboxKind === 'chat' ? '还没有聊天' : '还没有私信',
            onRetry: () => {
              this.loadInitial();
            }
          })
        }
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
    } else {
      Refresh({ refreshing: this.isRefreshing, promptText: '刷新中' }) {
        List({ scroller: this.scroller }) {
          ListItemGroup({ header: this.TitleBarListHeader }) {
            ForEach(this.threads, (item: MessageThread, index: number) => {
              ListItem() {
                this.ThreadRow(item, index)
              }
            }, (item: MessageThread, index: number) => `msg_${this.rowGeneration}_${item.topicId}_${index}`)

            ListItem() {
              if (this.loadFailed) {
                Column({ space: 8 }) {
                  Text(this.message)
                    .fontSize(13)
                    .fontColor($r('app.color.text_secondary'))
                  Button('重试加载')
                    .onClick(() => { this.retryLoad(); })
                }
                .width('100%')
                .padding(16)
              } else {
                ListFooter({ isLoading: this.isLoadingMore, hasMore: this.hasMore })
              }
            }
          }
        }
        .width('100%')
        .height(this.embedded ? '100%' : `calc(100% + ${immersiveTitleBarContentTopSpacer(this.sysTopInset)}vp)`)
        .position({ x: 0, y: this.embedded ? 0 : -immersiveTitleBarContentTopSpacer(this.sysTopInset) })
        .clip(false)
        .scrollBar(BarState.Off)
        .onReachEnd(() => {
          this.loadMore();
        })
      }
      .width('100%')
      .height('100%')
      .clip(false)
      .onRefreshing(() => {
        this.loadInitial();
      })
    }
  }

  @Builder
  private TitleBarListHeader() {
    Column() {
      if (!this.embedded) {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
      }
    }
    .width('100%')
  }

  // 单行:头像 + 标题/副行 + 未读点。头像取第一个参与者(通常即对方)。
  @Builder
  private ThreadRow(item: MessageThread, index: number) {
    Row() {
      Stack({ alignContent: Alignment.TopEnd }) {
        UserAvatar({ user: this.avatarUserOf(item), avatarSize: AVATAR_SIZE })
        // 未读蓝点:右上角小圆点,与首页未读角标同色系。
        if (item.unseen) {
          Circle()
            .width(10)
            .height(10)
            .fill(this.accent.color)
            .margin({ top: -2, right: -2 })
        }
      }
      .margin({ right: 12 })

      Column() {
        Text(item.title)
          .width('100%')
          .fontSize(16)
          .fontWeight(item.unseen ? FontWeight.Bold : FontWeight.Normal)
          .fontColor($r('app.color.text_primary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        Text(this.subtitleOf(item))
          .width('100%')
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 4 })
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    // 卡片模式(飞书/微信式浅灰底+白卡):与帖子列表卡片一致,贴边圆角卡、卡间留缝。
    // 内部 padding 走 PAGE_PADDING(16),保持原有排版比例。
    .padding({ left: PAGE_PADDING, right: PAGE_PADDING, top: 14, bottom: 14 })
    .alignItems(VerticalAlign.Center)
    .backgroundColor($r('app.color.card_bg'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: 6, bottom: 6 })
    // 按下态只驱动 opacity;若写入行 key,Down 就会销毁等待 onClick 的目标。
    .opacity(this.pressedThreadId === item.topicId ? 0.7 : 1)
    .onTouch((event: TouchEvent) => {
      if (event.type === TouchType.Down) {
        this.pressedThreadId = item.topicId;
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.pressedThreadId = 0;
      }
    })
    .onClick(() => {
      // 兜底清按下态(见 TopicListItem 同处注释):滚动抢走手势时 Cancel 不一定到。
      if (!this.mounted || this.bridge?.audienceCurrent?.() === false) return;
      this.pressedThreadId = 0;
      // 聊天会话(chat 源)走原生聊天页;传统私信主题走原生详情页。
      if (item.chatUrl !== undefined) {
        this.onOpenChat(item.topicId, item.title);
      } else {
        this.onOpenTopic(item.topicId, item.title);
      }
    })
  }

  // 副行:参与者(或 @某用户) · N 回复 · 相对时间。
  private subtitleOf(item: MessageThread): string {
    const parts: string[] = [];
    const participants: string = this.participantsLabel(item);
    if (participants.length > 0) {
      parts.push(participants);
    }
    if (item.postsCount > 0) {
      parts.push(`${item.postsCount} 条消息`);
    }
    const time: string = RelativeTime.fromNow(item.lastPostedAt);
    if (time.length > 0) {
      parts.push(time);
    }
    return parts.join(' · ');
  }

  // 参与者摘要:取前两人名字(「我」是当前登录者,列表接口不标注,直接取前两个名额),
  // 单人会话显示对方 @username。
  private participantsLabel(item: MessageThread): string {
    const users: User[] = item.participants;
    if (users.length === 0) {
      return '';
    }
    if (users.length === 1) {
      const only: User = users[0];
      return only.displayName && only.displayName.length > 0 ? only.displayName : `@${only.username}`;
    }
    const names: string[] = [];
    for (let idx: number = 0; idx < Math.min(2, users.length); idx++) {
      const u: User = users[idx];
      names.push(u.displayName && u.displayName.length > 0 ? u.displayName : u.username);
    }
    return names.join('、');
  }

  // 头像:取第一个参与者;列表接口没给参与者时退回白板头像(带占位名)。
  private avatarUserOf(item: MessageThread): User {
    if (item.participants.length > 0) {
      return item.participants[0];
    }
    return {
      id: 0,
      username: 'unknown',
      displayName: this.inboxLabel()
    };
  }

  // ==================== 数据加载 ====================

  private inboxLabel(): string {
    return this.inboxKind === 'chat' ? '聊天' : '私信';
  }

  private readPage(page: number): Promise<NetworkResult<MessageInboxData>> {
    const service: MessageService = this.service as MessageService;
    return this.inboxKind === 'chat' ? service.getChatInbox() : service.getPrivateInbox(this.username, page);
  }

  private async loadInitial(): Promise<void> {
    if (!this.mounted) {
      return;
    }
    if (!this.service || !this.isArkWebReady) {
      this.message = '正在准备请求环境';
      this.isRefreshing = false;
      return;
    }
    if (this.loading) {
      this.pendingReload = true;
      return;
    }
    const isFirstLoad: boolean = this.threads.length === 0;
    this.loading = true;
    this.isInitialLoading = isFirstLoad;
    this.isRefreshing = !isFirstLoad;
    this.loadFailed = false;
    this.retryInitial = true;
    const version: number = ++this.requestVersion;
    try {
      const result: NetworkResult<MessageInboxData> = await this.readPage(1);
      if (!this.mounted || version !== this.requestVersion) {
        return;
      }
      if (!result.success || result.data === undefined) {
        this.applyFailure(result);
        return;
      }
      this.notLoggedIn = false;
      this.threads = this.mergeThreads([], result.data.threads);
      this.rowGeneration++;
      this.pressedThreadId = 0;
      this.nextPage = 2;
      this.hasMore = this.inboxKind === 'private' && result.data.hasMore;
      this.message = '';
    } finally {
      if (this.mounted && version === this.requestVersion) {
        this.loading = false;
        this.isInitialLoading = false;
        this.isRefreshing = false;
        this.drainPendingReload();
      }
    }
  }

  private async loadMore(): Promise<void> {
    if (!this.mounted || !this.service || this.inboxKind === 'chat' || this.loading || this.loadFailed
      || !this.hasMore || this.threads.length === 0) {
      return;
    }
    this.loading = true;
    this.isLoadingMore = true;
    this.retryInitial = false;
    const page: number = this.nextPage;
    const version: number = ++this.requestVersion;
    try {
      const result: NetworkResult<MessageInboxData> = await this.readPage(page);
      if (!this.mounted || version !== this.requestVersion) {
        return;
      }
      if (!result.success || result.data === undefined) {
        this.applyFailure(result);
        return;
      }
      this.threads = this.mergeThreads(this.threads, result.data.threads);
      this.nextPage = page + 1;
      this.hasMore = result.data.hasMore;
      this.message = '';
    } finally {
      if (this.mounted && version === this.requestVersion) {
        this.loading = false;
        this.isLoadingMore = false;
        this.drainPendingReload();
      }
    }
  }

  private applyFailure(result: NetworkResult<MessageInboxData>): void {
    if (result.notLoggedIn) {
      this.threads = [];
      this.hasMore = false;
      this.notLoggedIn = true;
      this.loadFailed = false;
      return;
    }
    this.loadFailed = true;
    this.message = friendlyFailure(result, { subject: this.inboxLabel(), action: '加载' });
    Log.i(`${LOG_TAG} load failed ${rawFailure(result)}`);
  }

  private mergeThreads(current: MessageThread[], incoming: MessageThread[]): MessageThread[] {
    const seen: Set<number> = new Set<number>();
    const next: MessageThread[] = [];
    for (const item of current.concat(incoming)) {
      if (!seen.has(item.topicId)) {
        seen.add(item.topicId);
        next.push(item);
      }
    }
    return next;
  }

  private retryLoad(): void {
    this.loadFailed = false;
    if (this.retryInitial) {
      this.loadInitial();
    } else {
      this.loadMore();
    }
  }

  private drainPendingReload(): void {
    if (this.pendingReload) {
      this.pendingReload = false;
      this.loadInitial();
    }
  }
}
