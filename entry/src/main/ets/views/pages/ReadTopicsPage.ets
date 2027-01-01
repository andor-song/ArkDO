import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { Topic, TopicCategory } from '../../models/Topic';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { showToast as promptToast } from '../../common/utils/Toast';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { TopicPage, TopicService } from '../../services/topic/TopicService';
import { emptyStateForFeed } from '../../services/topic/TopicListQuery';
import { TopicRowActions } from '../../services/topic/TopicRowActions';
import { FeedKey } from '../../services/site/FeedPrefs';
import { TopicListItem } from '../components/TopicListItem';
import { LoadStateView } from '../components/LoadStateView';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { ListFooter } from '../components/ListFooter';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { TopicReadState, TopicReadStateEventBus } from '../../services/session/TopicReadStateEventBus';
import { TopicMetadataChanged, TopicMetadataEventBus } from '../../services/session/TopicMetadataEventBus';

const LOG_TAG: string = '[ArkDO][ReadTopicsPage]';

// 已读帖子列表:数据源 /read.json(Discourse core 的 read 过滤器,即网页版 /u/{用户名}/activity/read),
// 只回当前登录用户读过的主题、按最近阅读排序。响应是标准 topic_list,整行复用首页 TopicListItem。
@Component
export struct ReadTopicsPage {
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge: JsonNetworkClient | undefined = undefined;
  isArkWebReady: boolean = false;
  onBack: () => void = () => {};
  onTopicClick: (topic: Topic) => void = () => {};
  // 有未读回复时跳到第一条未读楼(不高亮,只留红线),与首页未读徽标行为一致。
  onOpenTopicAtPost: (topic: Topic, postNumber: number) => void = () => {};

  @State private topics: Topic[] = [];
  // 首屏替换时让 TopicListItem 绑定新的 Topic 实例,续页保留已有行。
  @State private rowGeneration: number = 0;
  @State private categories: TopicCategory[] = [];
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private loadFailed: boolean = false;
  @State private message: string = '';
  private service?: TopicService = undefined;
  private categoryIndex: CategoryIndex = new CategoryIndex();
  // 已取到的最后一页页码,翻页时自增重拼路径(服务端只给 more_topics_url 的有无)。
  private currentPage: number = 0;
  private loading: boolean = false;
  private scroller: Scroller = new Scroller();
  // 列表行长按菜单的动作。本页 bridge 是可空的(宿主还没就绪时就是 undefined),
  // 所以桥走闭包交给 TopicRowActions 自己判空;toast 挂本页 UI 实例(多窗口下不会弹到另一半屏)。
  private rowActions: TopicRowActions = new TopicRowActions(
    () => this.bridge,
    (message: string, duration: number) => promptToast(this.getUIContext(), message, duration),
    () => this.getUIContext());
  // 已读状态回传的订阅句柄(详情页离开时结算一次)。与首页同一条链路,
  // 否则在详情页读完后返回这里,未读徽标还停在旧值 —— 用户会以为没读进去。
  private unsubscribeReadState: (() => void) | undefined = undefined;
  private unsubscribeMetadata: (() => void) | undefined = undefined;

  aboutToAppear(): void {
    if (this.bridge) {
      this.service = new TopicService(this.bridge);
    }
    // 幂等:aboutToAppear 理论上只跑一次,但订阅泄漏的代价是整页持有旧引用,
    // 与首页保持同一种写法(先判空)。
    if (this.unsubscribeReadState === undefined) {
      this.unsubscribeReadState = TopicReadStateEventBus.subscribe(
        (state: TopicReadState): void => {
          this.handleTopicReadStateChanged(state);
        });
    }
    if (this.unsubscribeMetadata === undefined) {
      this.unsubscribeMetadata = TopicMetadataEventBus.subscribe(
        (event: TopicMetadataChanged): void => {
          this.handleTopicMetadataChanged(event);
        });
    }
    this.loadCategories();
    this.loadInitial();
  }

  aboutToDisappear(): void {
    if (this.unsubscribeReadState !== undefined) {
      this.unsubscribeReadState();
      this.unsubscribeReadState = undefined;
    }
    if (this.unsubscribeMetadata !== undefined) {
      this.unsubscribeMetadata();
      this.unsubscribeMetadata = undefined;
    }
  }

  // 与 HomePage.handleTopicReadStateChanged 同构:只改命中的那一条,靠 @Observed 精准重渲染。
  // 与首页同构:详情页改标题/分类/标签后,已读列表那一行就地更新。
  private handleTopicMetadataChanged(event: TopicMetadataChanged): void {
    for (let index: number = 0; index < this.topics.length; index++) {
      const topic: Topic = this.topics[index];
      if (topic.id !== event.topicId) {
        continue;
      }
      topic.title = event.title;
      if (event.categoryId !== undefined) {
        topic.categoryId = event.categoryId;
      }
      if (event.tags !== undefined) {
        topic.tags = event.tags;
      }
      return;
    }
  }

  private handleTopicReadStateChanged(state: TopicReadState): void {
    for (let index: number = 0; index < this.topics.length; index++) {
      const topic: Topic = this.topics[index];
      if (topic.id !== state.topicId) {
        continue;
      }
      topic.unseen = state.unseen;
      topic.unreadPosts = state.unreadPosts;
      // 同步已读水位:再点未读徽标时,跳转目标才是最新的第一条未读楼。
      if (topic.highestPostNumber !== undefined && topic.highestPostNumber > 0) {
        topic.lastReadPostNumber = Math.max(0, topic.highestPostNumber - state.unreadPosts);
      }
      return;
    }
  }

  build() {
    HdsNavigation() {
      this.Content()
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle({ enableRefreshOffsetChange: true }),
      content: {
        title: {
          mainTitle: '浏览历史'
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
    // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
    // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
  }

  @Builder
  private Content() {
    if (this.topics.length === 0) {
      Column() {
        LoadStateView({
          isLoading: this.isInitialLoading,
          loadingText: '加载中…',
          message: this.message.length > 0 ? this.message : '加载失败',
          showRetry: this.loadFailed,
          // 直接取「已读」筛选那一档的空态文案,不再另写一份 —— 两处各写一句迟早会漂,
          // 而这个页与「已读」筛选本来就是同一件事的两个入口。
          emptyTitle: emptyStateForFeed(FeedKey.READ).title,
          emptySubtitle: emptyStateForFeed(FeedKey.READ).subtitle,
          emptyIcon: $r('sys.symbol.arrow_counterclockwise_clock'),
          onRetry: () => {
            this.loadInitial();
          }
        })
      }
      .width('100%')
      .height('100%')
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    } else {
      Refresh({ refreshing: this.isRefreshing, promptText: '刷新中' }) {
        List({ scroller: this.scroller }) {
          ListItem() {
            Column() {
              Blank()
                .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
            }
            .width('100%')
          }

          ForEach(this.topics, (topic: Topic) => {
            TopicListItem({
              topic: topic,
              category: CategoryIndex.find(this.categories, topic.categoryId),
              parentCategory: CategoryIndex.findParent(this.categories, topic.categoryId),
              contentHorizontalPadding: 12,
              cardMode: true,
              onTopicClick: (selectedTopic: Topic) => {
                selectedTopic.unseen = false;
                this.onTopicClick(selectedTopic);
              },
              onUnreadBadgeClick: (selectedTopic: Topic) => {
                this.handleUnreadBadgeClick(selectedTopic);
              },
              onCopyLink: (selectedTopic: Topic) => {
                this.rowActions.copyLink(selectedTopic);
              },
              onShareTopic: (selectedTopic: Topic) => {
                this.rowActions.share(selectedTopic);
              },
              onMarkRead: (selectedTopic: Topic) => {
                this.rowActions.markRead(selectedTopic);
              }
            })
            // key 纳入 bookmarked:与首页同理,收藏态变化时强制重建该行绑新实例。
          }, (topic: Topic) => `${this.rowGeneration}_${topic.id}_${topic.bookmarked === true ? 1 : 0}`)

          ListItem() {
            ListFooter({ isLoading: this.isLoadingMore, hasMore: this.hasMore })
          }
        }
        .width('100%')
        .height(`calc(100% + ${immersiveTitleBarContentTopSpacer(this.sysTopInset)}vp)`)
        .position({ x: 0, y: -immersiveTitleBarContentTopSpacer(this.sysTopInset) })
        .clip(false)
        .scrollBar(BarState.Off)
        // 左右留白对齐首页帖子列表:TopicListItem 只带上下 padding,横向留白由 List 给。
        // 分隔线不用 List.divider:TopicListItem 自带底部 1px 边框,再加会画成两条。
        .padding({ left: 12, right: 12 })
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .onReachEnd(() => {
          this.loadMore();
        })
      }
      .width('100%')
      .height('100%')
      .clip(false)
      // Refresh 会把子 List 裁剪到自身边界:子 List 的 expandSafeArea 穿不透,需在此同样声明。
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .pullToRefresh(true)
      .refreshOffset(64)
      .onRefreshing(() => {
        this.loadInitial();
      })
    }
  }

  // ==================== 数据加载 ====================

  private async loadInitial(): Promise<void> {
    if (!this.service || this.loading) {
      if (!this.service) {
        this.message = '正在准备请求环境';
        this.loadFailed = true;
      }
      this.isRefreshing = false;
      return;
    }
    const isFirstLoad: boolean = this.topics.length === 0;
    this.loading = true;
    this.isInitialLoading = isFirstLoad;
    this.isRefreshing = !isFirstLoad;
    this.loadFailed = false;

    const result: NetworkResult<TopicPage> = await this.service.getReadTopicsPage(0);
    this.loading = false;
    this.isInitialLoading = false;
    this.isRefreshing = false;

    if (!result.success || result.data === undefined) {
      this.loadFailed = true;
      // 界面只说用户语言;原始 message 只进日志(下方一行),诊断快照据此仍可回溯。
      this.message = friendlyFailure(result, { subject: '内容', action: '加载' });
      Log.i(`${LOG_TAG} initial load failed ${rawFailure(result)}`);
      return;
    }

    this.topics = result.data.topics;
    this.rowGeneration++;
    this.currentPage = 0;
    this.hasMore = result.data.hasMore;
    this.message = '';
    Log.i(`${LOG_TAG} initial loaded count=${this.topics.length} hasMore=${this.hasMore}`);
  }

  private async loadMore(): Promise<void> {
    if (!this.service || this.loading || !this.hasMore || this.topics.length === 0) {
      return;
    }
    this.loading = true;
    this.isLoadingMore = true;

    const nextPage: number = this.currentPage + 1;
    const result: NetworkResult<TopicPage> = await this.service.getReadTopicsPage(nextPage);
    this.loading = false;
    this.isLoadingMore = false;

    if (!result.success || result.data === undefined) {
      Log.i(`${LOG_TAG} load more failed page=${nextPage} status=${result.statusCode}`);
      return;
    }

    this.topics = this.mergeTopics(this.topics, result.data.topics);
    this.currentPage = nextPage;
    this.hasMore = result.data.hasMore && result.data.topics.length > 0;
  }

  private async loadCategories(): Promise<void> {
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge as JsonNetworkClient, this.isArkWebReady, this.categories.length > 0, LOG_TAG);
    if (loaded) {
      this.categories = loaded;
    }
  }

  // ==================== 交互 ====================

  // 与首页同逻辑:跳到最后已读的下一楼(不越过最高楼号);无已读记录则从头打开。
  private handleUnreadBadgeClick(topic: Topic): void {
    topic.unseen = false;
    const lastRead: number = topic.lastReadPostNumber ?? 0;
    if (lastRead <= 0) {
      this.onTopicClick(topic);
      return;
    }
    let target: number = lastRead + 1;
    const highest: number = topic.highestPostNumber ?? 0;
    if (highest > 0 && target > highest) {
      target = highest;
    }
    this.onOpenTopicAtPost(topic, target);
  }

  // 按 id 去重后拼接:阅读顺序会随翻页变动,跨页可能重复回同一帖。
  private mergeTopics(existingTopics: Topic[], nextTopics: Topic[]): Topic[] {
    const seenTopicIds: Map<number, boolean> = new Map();
    const mergedTopics: Topic[] = [];

    for (let index: number = 0; index < existingTopics.length; index++) {
      const topic: Topic = existingTopics[index];
      seenTopicIds.set(topic.id, true);
      mergedTopics.push(topic);
    }

    for (let index: number = 0; index < nextTopics.length; index++) {
      const topic: Topic = nextTopics[index];
      if (!seenTopicIds.has(topic.id)) {
        seenTopicIds.set(topic.id, true);
        mergedTopics.push(topic);
      }
    }

    return mergedTopics;
  }
}
