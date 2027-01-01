import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { FollowListPage, FollowUserItem } from '../../models/UserProfile';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { UserProfileService } from '../../services/user/UserProfileService';
import { UserRelationService } from '../../services/user/UserRelationService';
import { LoginGate } from '../../services/session/LoginGate';
import { User } from '../../models/User';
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
import { FaIconView, getFaIcon } from '../components/FaIcon';

const LOG_TAG: string = '[ArkDO][FollowersListPage]';
const PAGE_PADDING: number = 16;
const AVATAR_SIZE: number = 44;

// discourse-follow /u/{username}/follow/{followers|following}.json 一次返回完整列表。
// 每行 = 头像 + 昵称/用户名;仅关系已知且非嵌入模式时提供关注按钮。
@Component
export struct FollowersListPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge: JsonNetworkClient | undefined = undefined;
  isArkWebReady: boolean = false;
  username: string = '';
  // 消息中心只展示「我关注的人」,关注管理仍在原生用户主页完成。
  embedded: boolean = false;
  @Prop @Watch('onRefreshRequested') refreshVersion: number = 0;
  // 'followers' | 'following':决定端点与文案("粉丝"/"关注")。
  kind: string = 'followers';
  pageTitle: string = '关注列表';
  onBack: () => void = () => {};
  onOpenUser: (user: User) => void = () => {};

  @State private items: FollowUserItem[] = [];
  // 整批替换时更新 ForEach 捕获的用户;本地关注确认只更新对应行。
  @State private rowGeneration: number = 0;
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private loadFailed: boolean = false;
  @State private notLoggedIn: boolean = false;
  @State private message: string = '';
  private profileService?: UserProfileService = undefined;
  private relationService?: UserRelationService = undefined;
  // 同名不同 id 的在途请求独立持锁;值为本次操作的目标关注状态。
  @State private followPendingByUser: Map<string, boolean> = new Map();
  private loading: boolean = false;
  private mounted: boolean = false;
  private requestVersion: number = 0;
  private nextPage: number = 1;
  private retryInitial: boolean = true;
  private pendingReload: boolean = false;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    // 每次挂载启用新锁表,旧请求不能跨挂载生效;销毁时不写 @State。
    this.followPendingByUser = new Map<string, boolean>();
    this.mounted = true;
    if (this.bridge) {
      this.profileService = new UserProfileService(this.bridge);
      if (!this.embedded) {
        this.relationService = new UserRelationService(this.bridge);
      }
    }
    this.loadInitial();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.requestVersion++;
    this.loading = false;
    this.pendingReload = false;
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
            mainTitle: this.pageTitle
          },
          backIcon: {
            icon: $r('sys.symbol.chevron_left'),
            label: '返回',
            action: () => {
              this.onBack();
            }
          }
        }
      })
      .bindToScrollable([this.scroller])
      .titleMode(HdsNavigationTitleMode.MINI)
      .mode(NavigationMode.Stack)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.page_bg'))
    }
  }

  @Builder
  private Content() {
    if (this.items.length === 0) {
      Column() {
        if (this.notLoggedIn) {
          Text('登录后即可查看用户列表')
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
            emptyTitle: this.kind === 'followers' ? '还没有粉丝' : '还没有关注任何人',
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
            ForEach(this.items, (item: FollowUserItem, index: number) => {
              ListItem() {
                this.FollowRow(item, index)
              }
            }, (item: FollowUserItem, index: number) =>
              `${this.rowGeneration}_${item.user.id}_${index}_${item.isFollowed}`)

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
          .divider({ strokeWidth: 1, color: $r('app.color.border'), startMargin: 0, endMargin: 0 })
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

  // 单行:头像 + 昵称/用户名 + 右侧关注按钮。头像/昵称点击进对方主页,按钮点击 toggle 关注。
  @Builder
  private FollowRow(item: FollowUserItem, index: number) {
    Row() {
      UserAvatar({ user: item.user, avatarSize: AVATAR_SIZE })
        .margin({ right: 12 })

      Column() {
        Text(this.displayNameOf(item))
          .width('100%')
          .fontSize(16)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        Text(`@${item.user.username}`)
          .width('100%')
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 3 })
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      .margin({ right: 10 })

      if (!this.embedded && item.isFollowed !== undefined) {
        this.FollowButton(item, index)
      }
    }
    .width('100%')
    .padding({ left: PAGE_PADDING, right: PAGE_PADDING, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.onOpenUser(item.user);
    })
  }

  // 关注按钮:请求中转圈;已关注 = user-check + 主题蓝 +「已关注」,未关注 = user-plus + 主文字色 +「关注」。
  // 不弹确认框(关注是低风险正向操作;列表里确认框也太吵),点一下即翻转。
  @Builder
  private FollowButton(item: FollowUserItem, index: number) {
    Button({ type: ButtonType.Capsule, stateEffect: true }) {
      if (this.followPendingByUser.has(this.followLockKey(item.user))) {
        LoadingProgress()
          .width(14)
          .height(14)
          .color(item.isFollowed ? this.accent.color : $r('app.color.text_body'))
      } else {
        Row({ space: 4 }) {
          FaIconView({
            icon: getFaIcon(item.isFollowed ? 'user-check' : 'user-plus'),
            iconSize: 12,
            color: item.isFollowed ? this.accent.color : $r('app.color.text_body')
          })
          Text(item.isFollowed ? '已关注' : '关注')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(item.isFollowed ? this.accent.color : $r('app.color.text_body'))
        }
        .alignItems(VerticalAlign.Center)
      }
    }
    .height(30)
    .padding({ left: 13, right: 13 })
    .backgroundColor(item.isFollowed ? $r('app.color.surface_muted') : this.accent.fill)
    .borderRadius(15)
    .border(item.isFollowed ? { width: 1, color: $r('app.color.border') } : { width: 0 })
    .onClick(() => {
      this.toggleFollow(item, index);
    })
  }

  private displayNameOf(item: FollowUserItem): string {
    return item.user.displayName && item.user.displayName.length > 0 ? item.user.displayName : item.user.username;
  }

  // ==================== 数据加载 ====================

  private async loadInitial(): Promise<void> {
    if (!this.mounted) {
      return;
    }
    if (!this.profileService || !this.isArkWebReady) {
      this.message = '正在准备请求环境';
      this.isRefreshing = false;
      return;
    }
    if (this.loading) {
      this.pendingReload = true;
      return;
    }
    const isFirstLoad: boolean = this.items.length === 0;
    this.loading = true;
    this.isInitialLoading = isFirstLoad;
    this.isRefreshing = !isFirstLoad;
    this.loadFailed = false;
    this.retryInitial = true;
    const version: number = ++this.requestVersion;
    try {
      const result: NetworkResult<FollowListPage> =
        await this.profileService.getFollowList(this.username, this.kind as 'followers' | 'following', 0);
      if (!this.mounted || version !== this.requestVersion) {
        return;
      }
      if (!result.success || result.data === undefined) {
        this.applyFailure(result);
        return;
      }
      this.notLoggedIn = false;
      this.items = this.mergeUsers([], result.data.items);
      this.rowGeneration++;
      this.nextPage = 1;
      this.hasMore = result.data.hasMore;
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
    if (!this.mounted || !this.profileService || this.loading || this.loadFailed
      || !this.hasMore || this.items.length === 0) {
      return;
    }
    this.loading = true;
    this.isLoadingMore = true;
    this.retryInitial = false;
    const page: number = this.nextPage;
    const version: number = ++this.requestVersion;
    try {
      const result: NetworkResult<FollowListPage> =
        await this.profileService.getFollowList(this.username, this.kind as 'followers' | 'following', page);
      if (!this.mounted || version !== this.requestVersion) {
        return;
      }
      if (!result.success || result.data === undefined) {
        this.applyFailure(result);
        return;
      }
      this.items = this.mergeUsers(this.items, result.data.items);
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

  private applyFailure(result: NetworkResult<FollowListPage>): void {
    if (result.notLoggedIn) {
      this.items = [];
      this.followPendingByUser = new Map<string, boolean>();
      this.hasMore = false;
      this.notLoggedIn = true;
      this.loadFailed = false;
      return;
    }
    this.loadFailed = true;
    this.message = friendlyFailure(result, { subject: '用户列表', action: '加载' });
    Log.i(`${LOG_TAG} load failed kind=${this.kind} ${rawFailure(result)}`);
  }

  private mergeUsers(current: FollowUserItem[], incoming: FollowUserItem[]): FollowUserItem[] {
    const seen: Set<string> = new Set<string>();
    const next: FollowUserItem[] = [];
    for (const item of current.concat(incoming)) {
      const key: string = item.user.username.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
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

  // ==================== 关注 toggle ====================

  // 仅用于内存中的请求锁,不作为 ForEach 行 key。
  private followLockKey(user: User): string {
    return `${user.id}:${user.username}`;
  }

  private async toggleFollow(item: FollowUserItem, index: number): Promise<void> {
    const user: User = item.user;
    const current: FollowUserItem | undefined = this.items[index];
    const pending: Map<string, boolean> = this.followPendingByUser;
    const lockKey: string = this.followLockKey(user);
    if (!this.mounted || this.embedded || !this.relationService || typeof item.isFollowed !== 'boolean'
      || !current || current.user.id !== user.id || current.user.username !== user.username
      || current.isFollowed !== item.isFollowed || pending.has(lockKey)) {
      return;
    }
    const wouldFollow: boolean = !item.isFollowed;
    pending.set(lockKey, wouldFollow);
    let ok: boolean = false;
    try {
      const result: NetworkResult<boolean> = wouldFollow
        ? await this.relationService.followUser(user.username)
        : await this.relationService.unfollowUser(user.username);
      ok = result.success;
    } catch (_) {
      ok = false;
    }
    // 离开页面或失去登录态后旧请求不能释放新锁,也不能改新列表。
    if (!this.mounted || this.followPendingByUser !== pending || pending.get(lockKey) !== wouldFollow) {
      return;
    }
    pending.delete(lockKey);
    if (!ok) {
      return;
    }
    // 刷新可能已改名片或重排;只合并关注结果,不用旧 user 覆盖新资料。
    const target: number = this.items.findIndex((row: FollowUserItem) =>
      row.user.id === user.id && row.user.username === user.username);
    if (target < 0) {
      return;
    }
    const updated: FollowUserItem[] = this.items.slice();
    updated[target] = { user: updated[target].user, isFollowed: wouldFollow };
    this.items = updated;
  }
}
