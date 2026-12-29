import { GuestLoginCard } from '../components/GuestLoginCard';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { APP_IS_WIDE_STORAGE_KEY } from '../../common/utils/BreakpointManager';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { MESSAGE_CENTER_HOST_TICK } from '../../common/constants/StorageKeys';
import { BOTTOM_TAB_BAR_HEIGHT, PAGE_MARGIN } from '../../common/theme/Metrics';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea, requiresHdsComponentSafeArea, requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { User } from '../../models/User';
import { JsonNetworkClient } from '../../services/network/NetworkTypes';
import { NotificationEventBus, NotificationSnapshot } from '../../services/notification/NotificationEventBus';
import { LoginGate } from '../../services/session/LoginGate';
import { ChoiceChip } from '../components/ChoiceChip';
import { LoadStateView } from '../components/LoadStateView';
import { NotificationPage } from './NotificationPage';
import { MessageInboxPage } from './MessageInboxPage';
import { FollowersListPage } from './FollowersListPage';

export enum MessageCenterSection {
  REMINDERS = 0,
  PRIVATE = 1,
  CHAT = 2,
  FOLLOWING = 3
}

export interface MessageCenterHostState {
  username: string;
  isLoggedIn: boolean;
  isCheckingSession: boolean;
  hasCheckedSession: boolean;
  sessionCheckFailed: boolean;
  isArkWebReady: boolean;
  hostReadyEpoch: number;
}

// 提醒、传统私信和 Discourse Chat 各用独立原生数据源;佬友只指「我关注的人」。
// 仅挂载当前面板,账号/来源变化时销毁旧读者,避免异步结果串到另一个账号或频道。
@Component
export struct MessageCenterPage {
  bridge: JsonNetworkClient | undefined = undefined;
  @Prop username: string = '';
  @Prop isLoggedIn: boolean = false;
  @Prop isCheckingSession: boolean = false;
  @Prop hasCheckedSession: boolean = false;
  @Prop sessionCheckFailed: boolean = false;
  @Prop isArkWebReady: boolean = false;
  @Prop hostReadyEpoch: number = 0;
  showBackButton: boolean = true;
  readHostState?: () => MessageCenterHostState = undefined;
  onBack: () => void = () => {};
  onOpenTopic: (id: number, slug: string | undefined, title: string, postNumber?: number) => void = () => {};
  onOpenChat: (id: number, title: string) => void = () => {};
  onOpenUser: (username: string) => void = () => {};
  onComposePrivateMessage: () => void = () => {};
  onOpenFollowingFeed: () => void = () => {};
  onRetrySession: () => void = () => {};

  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(APP_IS_WIDE_STORAGE_KEY) private appIsWide: boolean = false;
  @StorageProp(MESSAGE_CENTER_HOST_TICK) @Watch('syncHostState') private hostTick: number = 0;
  @State private activeSection: MessageCenterSection = MessageCenterSection.REMINDERS;
  @State private refreshVersion: number = 0;
  @State private markAllVersion: number = 0;
  @State private unreadReminders: number = 0;
  private unsubscribeUnread?: () => void = undefined;

  aboutToAppear(): void {
    // @Watch 不对初值触发,首次挂载也须读一次权威状态。
    this.syncHostState();
    this.unreadReminders = NotificationEventBus.current().unread;
    if (!this.unsubscribeUnread) {
      this.unsubscribeUnread = NotificationEventBus.subscribe((snapshot: NotificationSnapshot) => {
        this.unreadReminders = snapshot.unread;
      });
    }
  }

  aboutToDisappear(): void {
    if (this.unsubscribeUnread) {
      this.unsubscribeUnread();
      this.unsubscribeUnread = undefined;
    }
  }

  private syncHostState(): void {
    if (this.readHostState) {
      const state: MessageCenterHostState = this.readHostState();
      this.username = state.username;
      this.isLoggedIn = state.isLoggedIn;
      this.isCheckingSession = state.isCheckingSession;
      this.hasCheckedSession = state.hasCheckedSession;
      this.sessionCheckFailed = state.sessionCheckFailed;
      this.isArkWebReady = state.isArkWebReady;
      this.hostReadyEpoch = state.hostReadyEpoch;
    }
    this.refreshVersion++;
  }

  private canRead(): boolean {
    return this.isArkWebReady && this.hasCheckedSession && !this.isCheckingSession && !this.sessionCheckFailed
      && this.isLoggedIn && this.username.trim().length > 0;
  }

  private panelKey(): string {
    // 刷新不销毁当前列表,保留提醒筛选与 Scroller;身份、来源或宿主代次改变才重建。
    return `${this.username}_${this.activeSection}_${this.hostReadyEpoch}`;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
        this.SectionChips()
        Column() {
          if (!this.isArkWebReady || this.isCheckingSession || !this.hasCheckedSession) {
            LoadStateView({ isLoading: true, loadingText: '正在确认会话…' })
          } else if (this.sessionCheckFailed) {
            LoadStateView({ message: '暂时无法确认账号，请重试', showRetry: true,
              onRetry: () => { this.onRetrySession(); } })
          } else if (!this.isLoggedIn) {
            this.LoginGuide()
          } else if (this.username.trim().length === 0) {
            LoadStateView({ isLoading: true, loadingText: '正在确认账号…' })
          } else {
            ForEach([this.panelKey()], (key: string) => {
              this.ActivePanel()
            }, (key: string) => key)
          }
        }
        .width('100%')
        .layoutWeight(1)
        .clip(true)
        // 此处统一避让底栏和手势区;嵌入列表不再各自重复留白。
        Blank()
          .height(this.sysBottomInset + (this.appIsWide ? 0 : BOTTOM_TAB_BAR_HEIGHT))
      }
      .width('100%')
      .height('100%')
      this.TitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private SectionChips() {
    Row({ space: 4 }) {
      ChoiceChip({ label: '提醒', segment: true, selected: this.activeSection === MessageCenterSection.REMINDERS,
        onTap: () => { this.activeSection = MessageCenterSection.REMINDERS; } })
        .layoutWeight(1)
      ChoiceChip({ label: '私信', segment: true, selected: this.activeSection === MessageCenterSection.PRIVATE,
        onTap: () => { this.activeSection = MessageCenterSection.PRIVATE; } })
        .layoutWeight(1)
      ChoiceChip({ label: '聊天', segment: true, selected: this.activeSection === MessageCenterSection.CHAT,
        onTap: () => { this.activeSection = MessageCenterSection.CHAT; } })
        .layoutWeight(1)
      ChoiceChip({ label: '佬友', segment: true, selected: this.activeSection === MessageCenterSection.FOLLOWING,
        onTap: () => { this.activeSection = MessageCenterSection.FOLLOWING; } })
        .layoutWeight(1)
    }
    .padding(4)
    .borderRadius(16)
    .backgroundColor($r('app.color.surface_card'))
    .margin({ left: PAGE_MARGIN, right: PAGE_MARGIN, bottom: 8 })
  }

  @Builder
  private ActivePanel() {
    if (this.activeSection === MessageCenterSection.REMINDERS) {
      NotificationPage({
        embedded: true, bridge: this.bridge, isArkWebReady: this.isArkWebReady, username: this.username,
        refreshVersion: this.refreshVersion,
        markAllVersion: this.markAllVersion,
        onOpenTopic: (id: number, slug: string | undefined, title: string, postNumber?: number) => {
          this.onOpenTopic(id, slug, title, postNumber);
        },
        onOpenChat: (id: number, title: string) => { this.onOpenChat(id, title); },
        onOpenUser: (username: string) => { this.onOpenUser(username); }
      })
    } else if (this.activeSection === MessageCenterSection.PRIVATE || this.activeSection === MessageCenterSection.CHAT) {
      MessageInboxPage({
        embedded: true, bridge: this.bridge, isArkWebReady: this.isArkWebReady, username: this.username,
        refreshVersion: this.refreshVersion,
        inboxKind: this.activeSection === MessageCenterSection.CHAT ? 'chat' : 'private',
        onOpenTopic: (id: number, title: string) => { this.onOpenTopic(id, undefined, title); },
        onOpenChat: (id: number, title: string) => { this.onOpenChat(id, title); }
      })
    } else if (this.activeSection === MessageCenterSection.FOLLOWING) {
      FollowersListPage({
        embedded: true, bridge: this.bridge, isArkWebReady: this.isArkWebReady, username: this.username,
        refreshVersion: this.refreshVersion,
        kind: 'following', pageTitle: '佬友',
        onOpenUser: (user: User) => { this.onOpenUser(user.username); }
      })
    }
  }

  @Builder
  private TitleBarOverlay() {
    HdsNavigation() {
      Column().width('100%').height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle(),
      content: {
        title: { mainTitle: '消息' },
        backIcon: this.showBackButton ? { icon: $r('sys.symbol.chevron_left'), label: '返回', action: () => { this.onBack(); } } : undefined,
        menu: this.canRead() && this.activeSection === MessageCenterSection.REMINDERS && this.unreadReminders > 0 ? {
          value: [{ content: { icon: $r('sys.symbol.checkmark'), label: '全部已读', isEnabled: true,
            action: () => { this.markAllVersion++; } } },
            { content: { icon: $r('sys.symbol.arrow_clockwise'), label: '刷新消息', isEnabled: true,
              action: () => { this.refreshVersion++; } } }]
        } : this.canRead() && this.activeSection === MessageCenterSection.PRIVATE ? {
          value: [{ content: { icon: $r('sys.symbol.plus'), label: '新建私信', isEnabled: true,
            action: () => { this.onComposePrivateMessage(); } } },
            { content: { icon: $r('sys.symbol.arrow_clockwise'), label: '刷新消息', isEnabled: true,
              action: () => { this.refreshVersion++; } } }]
        } : this.canRead() && this.activeSection === MessageCenterSection.FOLLOWING ? {
          value: [{ content: { icon: $r('sys.symbol.person_2'), label: '关注动态', isEnabled: true,
            action: () => { this.onOpenFollowingFeed(); } } },
            { content: { icon: $r('sys.symbol.arrow_clockwise'), label: '刷新消息', isEnabled: true,
              action: () => { this.refreshVersion++; } } }]
        } : this.canRead() ? {
          value: [{ content: { icon: $r('sys.symbol.arrow_clockwise'), label: '刷新消息', isEnabled: true,
            action: () => { this.refreshVersion++; } } }]
        } : undefined
      }
    })
    .titleMode(HdsNavigationTitleMode.MINI)
    .mode(NavigationMode.Stack)
    .hideBackButton(!this.showBackButton)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private LoginGuide() {
    Scroll() {
      Column() {
        GuestLoginCard({
          icon: $r('sys.symbol.message'),
          title: '登录后查看消息',
          subtitle: '查看回复、提及和私信，参与聊天，了解你关注的佬友动态。',
          onLogin: () => { LoginGate.requestLogin(); }
        })
      }
      .width('100%')
      .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, bottom: PAGE_MARGIN })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
  }
}
