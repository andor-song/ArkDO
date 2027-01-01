import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { LoginGate } from '../../services/session/LoginGate';
import { Bookmark, BookmarkPage } from '../../models/Bookmark';
import { TopicCategory } from '../../models/Topic';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { BookmarkService } from '../../services/bookmark/BookmarkService';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { UserAvatar } from '../components/UserAvatar';
import { LoadStateView } from '../components/LoadStateView';
import { TopicMetadataBadges } from '../components/TopicBadges';
import { FaIconDefinition, FaIconView, getFaIcon } from '../components/FaIcon';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { ListFooter } from '../components/ListFooter';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';

const LOG_TAG: string = '[ArkDO][BookmarksPage]';
const PAGE_PADDING: number = 16;

@Component
export struct BookmarksPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:根列自行避让状态栏(padding 在带背景的根列上,背景填满状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge: JsonNetworkClient | undefined = undefined;
  isArkWebReady: boolean = false;
  username: string = '';
  onBack: () => void = () => {};
  // 点书签 → 进原生详情页并定位到收藏的楼层。
  onOpenTopic: (topicId: number, title: string, postNumber?: number) => void = () => {};

  @State private bookmarks: Bookmark[] = [];
  // 首屏替换时重绑整批书签;本地置顶和备注只换对应行的 key。
  @State private rowGeneration: number = 0;
  @State private pinningIds: number[] = [];
  @State private categories: TopicCategory[] = [];
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private loadFailed: boolean = false;
  @State private message: string = '';
  // 书签备注编辑态:非空表示弹窗开着,记录正在改哪一条。
  @State private renamingBookmark?: Bookmark = undefined;
  @State private renameInput: string = '';
  @State private renameSaving: boolean = false;
  // bindSheet 的 $$ 双向绑定需要纯 boolean 状态(不能用表达式),单独开一个开关。
  @State private showRenameSheet: boolean = false;
  // 只存版本号,随 bookmarks 数组更新,不把备注放进 key。
  private remarkRevisions: Map<number, number> = new Map<number, number>();
  private service?: BookmarkService = undefined;
  private categoryIndex: CategoryIndex = new CategoryIndex();
  private moreUrl: string = '';
  private loading: boolean = false;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    if (this.bridge) {
      this.service = new BookmarkService(this.bridge);
    }
    this.loadCategories();
    this.loadInitial();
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
          mainTitle: this.bookmarks.length > 0 ? `书签 · ${this.bookmarks.length}` : '书签'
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
    .backgroundColor($r('app.color.page_bg'))
    .bindSheet($$this.showRenameSheet, this.RenameSheet(), {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      showClose: true,
      title: { title: '书签备注' }
    })
  }

  @Builder
  private Content() {
    if (this.bookmarks.length === 0) {
      Column() {
        LoadStateView({
          isLoading: this.isInitialLoading,
          loadingText: '加载中…',
          message: this.message.length > 0 ? this.message : '书签加载失败',
          showRetry: this.loadFailed,
          emptyIcon: $r('sys.symbol.bookmark'),
          emptyTitle: '还没有书签',
          emptySubtitle: '在帖子里点书签图标，就能把它存到这里随时回看',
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
          ListItemGroup({ header: this.TitleBarListHeader }) {
            ForEach(this.bookmarks, (item: Bookmark) => {
              ListItem() {
                this.BookmarkRow(item)
              }
            }, (item: Bookmark) =>
              `${this.rowGeneration}_${item.id}_${item.pinned}_${this.remarkRevisions.get(item.id) ?? 0}`)

            ListItem() {
              ListFooter({ isLoading: this.isLoadingMore, hasMore: this.hasMore })
            }
          }
          .divider({ strokeWidth: 1, color: $r('app.color.border'), startMargin: 0, endMargin: 0 })
        }
        .width('100%')
        .height(`calc(100% + ${immersiveTitleBarContentTopSpacer(this.sysTopInset)}vp)`)
        .position({ x: 0, y: -immersiveTitleBarContentTopSpacer(this.sysTopInset) })
        .clip(false)
        .scrollBar(BarState.Off)
        // 分割线由 List 统一管理:一条 1vp 实线,不受单条背景色与滚动像素对齐影响
        // (旧的每条 0.5vp 底边框在滚动时会被像素对齐抹掉、且在置顶行底色上几乎不可见)。
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .onReachEnd(() => {
          this.loadMore();
        })
      }
      .width('100%')
      .height('100%')
      .clip(false)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .onRefreshing(() => {
        this.loadInitial();
      })
    }
  }

  @Builder
  private TitleBarListHeader() {
    Column() {
      Blank()
        .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
    }
    .width('100%')
  }

  // 单条书签:上半部分对齐首页帖子行(头像 + 标题 + 分类/标签徽标),
  // 下半部分是被收藏楼层的纯文本摘要,从头像左边缘起通栏铺开。
  @Builder
  private BookmarkRow(item: Bookmark) {
    Column() {
      // 头像 + 标题/徽标
      Row() {
        UserAvatar({ user: item.author, avatarSize: 46 })
          .margin({ right: 10 })

        Column() {
          Row() {
            if (item.pinned) {
              SymbolGlyph($r('sys.symbol.bookmark_fill'))
                .fontSize(13)
                .fontColor([$r('app.color.ld_gold')])
                .margin({ right: 4, top: 2 })
            }
            Text(this.displayTitleOf(item))
              .fontSize(17)
              .fontColor($r('app.color.text_primary'))
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
          .width('100%')
          .alignItems(VerticalAlign.Top)

          // 分类 + 标签:与首页帖子列表同一组件、同样式。
          if (this.hasBadges(item)) {
            TopicMetadataBadges({
              category: this.getCategoryFor(item.categoryId),
              parentCategory: this.getParentCategoryFor(item.categoryId),
              tags: item.tags
            })
              .width('100%')
              .margin({ top: 4 })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      // 摘录:纯文本、无背景,从头像左边缘起通栏铺开,2 行截断。
      if (item.excerpt.length > 0) {
        Text() {
          if (item.linkedPostNumber > 1) {
            Span(`#${item.linkedPostNumber} · `)
              .fontSize(13)
              .fontColor($r('app.color.text_faint'))
          }
          Span(item.excerpt)
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .lineHeight(21)
        .margin({ top: 8 })
      }

      // 元信息:回复数 · 收藏时间 · 三点菜单(置顶/删除)
      Row() {
        Text(`${this.getReplyCount(item)} 回复`)
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
        Blank()
        if (this.getBookmarkTime(item).length > 0) {
          Text(this.getBookmarkTime(item))
            .fontSize(13)
            .fontColor($r('app.color.text_faint'))
        }
        // 三点菜单:热区外扩,Block 阻止点击穿透到整行(否则会跳转帖子)。
        Row() {
          FaIconView({
            icon: this.faIcon('ellipsis'),
            iconSize: 16,
            color: $r('app.color.text_faint')
          })
        }
        .height(28)
        .padding({ left: 12 })
        .hitTestBehavior(HitTestMode.Block)
        .enabled(!this.pinningIds.includes(item.id))
        .accessibilityText('书签操作')
        .bindMenu([
          {
            value: item.pinned ? '取消置顶' : '置顶',
            action: (): void => {
              this.togglePin(item);
            }
          },
          {
            value: item.name && item.name.length > 0 ? '修改备注' : '添加备注',
            action: (): void => {
              this.openRename(item);
            }
          },
          {
            value: '删除',
            action: (): void => {
              this.confirmDelete(item);
            }
          }
        ])
      }
      .width('100%')
      .margin({ top: 6 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: PAGE_PADDING, right: PAGE_PADDING, top: 12, bottom: 13 })
    .backgroundColor(item.pinned ? $r('app.color.surface_band') : $r('app.color.page_bg'))
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.onOpenTopic(item.topicId, item.title,
        item.linkedPostNumber > 1 ? item.linkedPostNumber : undefined);
    })
  }

  // ==================== 数据加载 ====================

  private async loadInitial(): Promise<void> {
    if (!this.service || this.loading) {
      if (!this.service) {
        this.message = '正在准备请求环境';
      }
      this.isRefreshing = false;
      return;
    }
    const isFirstLoad: boolean = this.bookmarks.length === 0;
    this.loading = true;
    this.isInitialLoading = isFirstLoad;
    this.isRefreshing = !isFirstLoad;
    this.loadFailed = false;

    const result: NetworkResult<BookmarkPage> = await this.service.getFirstPage(this.username);
    this.loading = false;
    this.isInitialLoading = false;
    this.isRefreshing = false;

    if (!result.success || result.data === undefined) {
      this.loadFailed = true;
      this.message = friendlyFailure(result, { subject: '书签', action: '加载' });
      Log.i(`${LOG_TAG} initial load failed ${rawFailure(result)}`);
      return;
    }

    this.remarkRevisions.clear();
    this.bookmarks = this.sortPinnedFirst(result.data.bookmarks);
    this.rowGeneration++;
    this.moreUrl = result.data.moreUrl ? result.data.moreUrl : '';
    this.hasMore = this.moreUrl.length > 0;
    this.message = '';
    Log.i(`${LOG_TAG} initial loaded count=${this.bookmarks.length} hasMore=${this.hasMore}`);
  }

  private async loadMore(): Promise<void> {
    if (!this.service || this.loading || !this.hasMore || this.moreUrl.length === 0) {
      return;
    }
    this.loading = true;
    this.isLoadingMore = true;

    const result: NetworkResult<BookmarkPage> = await this.service.getNextPage(this.moreUrl);
    this.loading = false;
    this.isLoadingMore = false;

    if (!result.success || result.data === undefined) {
      Log.i(`${LOG_TAG} load more failed status=${result.statusCode}`);
      return;
    }

    if (result.data.bookmarks.length === 0) {
      this.hasMore = false;
      this.moreUrl = '';
      return;
    }
    this.bookmarks = this.sortPinnedFirst(this.bookmarks.concat(result.data.bookmarks));
    this.moreUrl = result.data.moreUrl ? result.data.moreUrl : '';
    this.hasMore = this.moreUrl.length > 0;
  }

  private async loadCategories(): Promise<void> {
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge as JsonNetworkClient, this.isArkWebReady, this.categories.length > 0, LOG_TAG);
    if (loaded) {
      this.categories = loaded;
    }
  }

  // 置顶排最前,组内保持服务端顺序(稳定分区)。
  private sortPinnedFirst(list: Bookmark[]): Bookmark[] {
    const pinned: Bookmark[] = [];
    const rest: Bookmark[] = [];
    for (let index: number = 0; index < list.length; index++) {
      if (list[index].pinned) {
        pinned.push(list[index]);
      } else {
        rest.push(list[index]);
      }
    }
    return pinned.concat(rest);
  }

  // ==================== 置顶 / 删除 ====================

  private async togglePin(item: Bookmark): Promise<void> {
    if (!this.service || this.pinningIds.includes(item.id)) {
      return;
    }
    // 未登录:拦截并弹登录页,不发请求(书签置顶)。
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    // 后端为翻转操作，同一条书签连点两次会抵消第一次请求。
    this.pinningIds = this.pinningIds.concat(item.id);
    let result: NetworkResult<boolean>;
    try {
      result = await this.service.togglePin(item.id);
    } catch {
      this.showToast('置顶状态未确认，请刷新书签');
      return;
    } finally {
      this.pinningIds = this.pinningIds.filter((id: number) => id !== item.id);
    }
    if (!result.success) {
      this.showToast(friendlyFailure(result, { subject: '书签置顶', action: '设置' }));
      Log.i(`${LOG_TAG} toggle pin failed id=${item.id} ${rawFailure(result)}`);
      return;
    }
    // 本地翻转 pinned 并重排，避免整页重拉。
    const nextPinned: boolean = !item.pinned;
    const next: Bookmark[] = [];
    for (let index: number = 0; index < this.bookmarks.length; index++) {
      const cur: Bookmark = this.bookmarks[index];
      next.push(cur.id === item.id ? this.withPinned(cur, nextPinned) : cur);
    }
    this.bookmarks = this.sortPinnedFirst(next);
    this.showToast(nextPinned ? '已置顶' : '已取消置顶');
  }

  private confirmDelete(item: Bookmark): void {
    this.getUIContext().showAlertDialog({
      title: '删除书签',
      message: '确定要删除这个书签吗？',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: '取消',
        action: () => {
        }
      },
      secondaryButton: {
        value: '删除',
        fontColor: $r('app.color.ld_danger'),
        action: () => {
          this.performDelete(item);
        }
      }
    });
  }

  private async performDelete(item: Bookmark): Promise<void> {
    if (!this.service) {
      return;
    }
    // 未登录:拦截并弹登录页,不发请求(删除书签)。
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    const result: NetworkResult<boolean> = await this.service.deleteBookmark(item.id);
    if (!result.success) {
      this.showToast(friendlyFailure(result, { subject: '书签', action: '删除' }));
      Log.i(`${LOG_TAG} delete failed id=${item.id} ${rawFailure(result)}`);
      return;
    }
    const next: Bookmark[] = [];
    for (let index: number = 0; index < this.bookmarks.length; index++) {
      if (this.bookmarks[index].id !== item.id) {
        next.push(this.bookmarks[index]);
      }
    }
    this.remarkRevisions.delete(item.id);
    this.bookmarks = next;
    this.showToast('已删除');
  }

  // ==================== 备注重命名 ====================

  // 显示标题:有用户备注名(name)优先用备注,否则退回服务端标题。
  private displayTitleOf(item: Bookmark): string {
    return item.name && item.name.length > 0 ? item.name : item.title;
  }

  private openRename(item: Bookmark): void {
    this.renameInput = item.name ?? '';
    this.renamingBookmark = item;
    this.showRenameSheet = true;
  }

  @Builder
  private RenameSheet() {
    Column() {
      Text('给这条书签起个备注名')
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .margin({ bottom: 4 })

      Text('列表里优先显示备注名；留空则恢复默认标题。')
        .fontSize(13)
        .fontColor($r('app.color.text_faint'))
        .width('100%')
        .margin({ bottom: 14 })

      TextInput({ text: this.renameInput, placeholder: '输入备注名（可选）' })
        .height(46)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_faint'))
        .backgroundColor($r('app.color.surface_card'))
        .borderRadius(10)
        .borderWidth(1)
        .borderColor($r('app.color.border'))
        .padding({ left: 12, right: 12 })
        .maxLength(60)
        .onChange((value: string) => {
          this.renameInput = value;
        })

      Row() {
        Button('取消', { type: ButtonType.Capsule, stateEffect: true })
          .fontSize(15)
          .fontColor($r('app.color.text_secondary'))
          .backgroundColor($r('app.color.surface_band'))
          .layoutWeight(1)
          .height(44)
          .onClick(() => {
            this.showRenameSheet = false;
            this.renamingBookmark = undefined;
          })
        Button(this.renameSaving ? '保存中…' : '保存', { type: ButtonType.Capsule, stateEffect: true })
          .fontSize(15)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .layoutWeight(1)
          .height(44)
          .enabled(!this.renameSaving)
          .opacity(this.renameSaving ? 0.6 : 1)
          .margin({ left: 12 })
          .onClick(() => {
            this.performRename();
          })
      }
      .width('100%')
      .margin({ top: 20 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 8, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }

  private async performRename(): Promise<void> {
    if (!this.service || !this.renamingBookmark || this.renameSaving) {
      return;
    }
    // 未登录:拦截并弹登录页,不发请求(书签改备注)。
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    const id: number = this.renamingBookmark.id;
    const name: string = this.renameInput.trim();
    this.renameSaving = true;
    const result: NetworkResult<boolean> = await this.service.updateBookmarkName(id, name);
    this.renameSaving = false;
    if (!result.success) {
      this.showToast(friendlyFailure(result, { subject: '书签备注', action: '保存' }));
      Log.i(`${LOG_TAG} rename bookmark failed id=${id} ${rawFailure(result)}`);
      return;
    }
    // 本地更新 name 并关闭弹窗:空串表示清除备注(退回默认标题)。
    const next: Bookmark[] = [];
    for (let index: number = 0; index < this.bookmarks.length; index++) {
      const cur: Bookmark = this.bookmarks[index];
      if (cur.id !== id || (cur.name ?? '') === name) {
        next.push(cur);
        continue;
      }
      this.remarkRevisions.set(id, (this.remarkRevisions.get(id) ?? 0) + 1);
      next.push(this.withName(cur, name));
    }
    this.bookmarks = next;
    this.showRenameSheet = false;
    this.renamingBookmark = undefined;
    this.showToast(name.length > 0 ? '已保存备注' : '已清除备注');
  }

  // 复制一份并改 name(Bookmark 是接口/值对象,重建以触发列表刷新)。
  private withName(src: Bookmark, name: string): Bookmark {
    return {
      id: src.id, topicId: src.topicId, title: src.title,
      name: name.length > 0 ? name : undefined,
      excerpt: src.excerpt, linkedPostNumber: src.linkedPostNumber,
      pinned: src.pinned, categoryId: src.categoryId, tags: src.tags,
      author: src.author, highestPostNumber: src.highestPostNumber,
      createdAt: src.createdAt
    };
  }

  // 复制一份并改 pinned(Bookmark 是接口/值对象,重建以触发列表刷新)。
  private withPinned(src: Bookmark, pinned: boolean): Bookmark {
    return {
      id: src.id, topicId: src.topicId, title: src.title, name: src.name,
      excerpt: src.excerpt, linkedPostNumber: src.linkedPostNumber, pinned: pinned,
      categoryId: src.categoryId, tags: src.tags, author: src.author,
      highestPostNumber: src.highestPostNumber, createdAt: src.createdAt
    };
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  private faIcon(name: string): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon(name);
    return def ? def : { id: name, rawfilePath: '' };
  }

  // ==================== 展示辅助 ====================

  private hasBadges(item: Bookmark): boolean {
    return this.getCategoryFor(item.categoryId) !== undefined || item.tags.length > 0;
  }

  private getCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.find(this.categories, categoryId);
  }

  private getParentCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.findParent(this.categories, categoryId);
  }

  // 回复数口径与首页一致:总楼数 - 1;缺 highest_post_number 时返回 0。
  private getReplyCount(item: Bookmark): number {
    if (item.highestPostNumber !== undefined && item.highestPostNumber > 0) {
      return item.highestPostNumber - 1;
    }
    return 0;
  }

  private getBookmarkTime(item: Bookmark): string {
    const rel: string = RelativeTime.fromNow(item.createdAt);
    return rel.length > 0 ? `收藏于 ${rel}` : '';
  }
}
