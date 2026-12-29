import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { APP_IS_DARK_STORAGE_KEY } from '../../common/theme/ThemeManager';
import { APP_IS_WIDE_STORAGE_KEY } from '../../common/utils/BreakpointManager';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { BOTTOM_TAB_BAR_HEIGHT, PAGE_MARGIN } from '../../common/theme/Metrics';
import {
  CATEGORIES_HOST_TICK,
  CATEGORIES_SCROLL_TOP_TICK_KEY,
  CATEGORY_FAVORITES_TICK_KEY
} from '../../common/constants/StorageKeys';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { TopicCategory, TopicTag } from '../../models/Topic';
import { SidebarTag } from '../../models/User';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { CategoryFavoritePrefs } from '../../services/site/CategoryFavoritePrefs';
import { CategorySearchHit, searchCategories } from '../../services/site/CategorySearch';
import { TagSuggestion, TopicService } from '../../services/topic/TopicService';
import { formatCount } from '../../common/utils/ProfileFormat';
import { showToast as promptToast } from '../../common/utils/Toast';
import { FaIconDefinition, FaIconView, getFaIcon } from '../components/FaIcon';
import {
  getCategoryColor,
  getCategoryIcon,
  getCategoryLogo,
  getTagColor,
  getTagIcon,
  resolveBadgeAssetUrl
} from '../components/TopicBadgeUtils';
import { LoadStateView } from '../components/LoadStateView';

const LOG_TAG: string = '[ArkDO][CategoriesPage]';
const RAIL_ID_COMMON: number = -100;
const LEFT_RAIL_WIDTH: number = 96;
const TAG_SEARCH_DEBOUNCE_MS: number = 280;

export interface CategoriesHostState {
  isLoggedIn: boolean;
  isArkWebReady: boolean;
  hostReadyEpoch: number;
  hostLoadFailed: boolean;
  isHostConnecting: boolean;
  sidebarCategoryIds: number[];
  sidebarTags: SidebarTag[];
  activeCategoryId?: number;
  activeTagName?: string;
}

interface SubGridRow {
  key: string;
  items: TopicCategory[];
}

interface SubCardParams {
  category: TopicCategory;
  parent: TopicCategory;
  isParentAll: boolean;
}

interface RailRowParams {
  railId: number;
  label: string;
  colorHex: string;
  isCommon: boolean;
  restricted: boolean;
}

interface TagPillParams {
  name: string;
  id?: number;
  slug?: string;
}

/**
 * 独立「版块」一级页:
 *  · 顶栏:HDS 沉浸式标题 + 页内实时搜版块/标签输入胶囊 + 全站入口
 *  · 主体:左侧顶级大类导览轨(含「⭐ 常用」) + 右侧版块专属微光名片(简介/热度/收藏/+发帖)
 *         + 双列子版块圆角色卡 + 该版块/全站热门标签云
 *  · 交互:点任意版块或标签即刻回到「话题」页加载对应范围,无需二次点确认。
 */
@Component
export struct CategoriesPage {
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  showBackButton: boolean = false;
  readHostState?: () => CategoriesHostState = undefined;
  onBack: () => void = () => {};
  onSelectScope: (category?: TopicCategory, tag?: TopicTag) => void = () => {};
  onComposeInCategory: (category: TopicCategory) => void = () => {};
  onOpenFollowingFeed: () => void = () => {};
  onRetryConnection: () => void = () => {};

  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(APP_IS_DARK_STORAGE_KEY) private appIsDark: boolean = false;
  @StorageProp(APP_IS_WIDE_STORAGE_KEY) private appIsWide: boolean = false;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(CATEGORIES_HOST_TICK) @Watch('syncHostState') private hostTick: number = 0;
  @StorageProp(CATEGORIES_SCROLL_TOP_TICK_KEY) @Watch('onScrollTopRequested') private scrollTopTick: number = 0;
  @StorageProp(CATEGORY_FAVORITES_TICK_KEY) @Watch('reloadFavorites') private favTick: number = 0;

  @State private isLoggedIn: boolean = false;
  @State private isArkWebReady: boolean = false;
  @State private hostReadyEpoch: number = 0;
  @State private hostLoadFailed: boolean = false;
  @State private isHostConnecting: boolean = false;
  @State private sidebarCategoryIds: number[] = [];
  @State private sidebarTags: SidebarTag[] = [];
  @State private activeCategoryId: number = 0;
  @State private activeTagName: string = '';

  @State private categories: TopicCategory[] = [];
  @State private isLoadingCategories: boolean = false;
  @State private categoryLoadFailed: boolean = false;
  @State private favoriteIds: number[] = [];
  @State private selectedRailId: number = RAIL_ID_COMMON;

  // 搜索态:同时匹配版块与站内标签
  @State private searchQuery: string = '';
  @State private categoryHits: CategorySearchHit[] = [];
  @State private tagHits: TagSuggestion[] = [];
  @State private tagSearching: boolean = false;

  // 当前选中大类下的热门标签(无大类/常用栏时展示全站热门标签)
  @State private scopedTags: TopicTag[] = [];
  @State private scopedTagsLoading: boolean = false;

  private categoryIndex: CategoryIndex = new CategoryIndex();
  private rightScroller: Scroller = new Scroller();
  private railScroller: Scroller = new Scroller();
  private searchScroller: Scroller = new Scroller();
  private loadEpoch: number = 0;
  private tagScopeEpoch: number = 0;
  private tagSearchSeq: number = 0;
  private tagSearchTimer: number = -1;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.reloadFavorites();
    this.syncHostState();
    this.ensureCategoriesLoaded();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.loadEpoch++;
    this.tagScopeEpoch++;
    this.tagSearchSeq++;
    if (this.tagSearchTimer >= 0) {
      clearTimeout(this.tagSearchTimer);
      this.tagSearchTimer = -1;
    }
  }

  private hostContext(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  private reloadFavorites(): void {
    try {
      this.favoriteIds = CategoryFavoritePrefs.getIds(this.hostContext());
    } catch (_) {
      this.favoriteIds = CategoryFavoritePrefs.getIds();
    }
  }

  private syncHostState(): void {
    const prevReady: boolean = this.isArkWebReady;
    const prevEpoch: number = this.hostReadyEpoch;
    if (this.readHostState) {
      const state: CategoriesHostState = this.readHostState();
      this.isLoggedIn = state.isLoggedIn;
      this.isArkWebReady = state.isArkWebReady;
      this.hostReadyEpoch = state.hostReadyEpoch;
      this.hostLoadFailed = state.hostLoadFailed;
      this.isHostConnecting = state.isHostConnecting;
      this.sidebarCategoryIds = state.sidebarCategoryIds;
      this.sidebarTags = state.sidebarTags;
      this.activeCategoryId = state.activeCategoryId ?? 0;
      this.activeTagName = state.activeTagName ?? '';
    }
    if ((!prevReady && this.isArkWebReady) || prevEpoch !== this.hostReadyEpoch) {
      this.ensureCategoriesLoaded();
    } else if (this.categories.length > 0) {
      this.syncInitialRailSelection();
    }
  }

  private onScrollTopRequested(): void {
    this.rightScroller.scrollEdge(Edge.Top);
  }

  private async ensureCategoriesLoaded(forceRetry: boolean = false): Promise<void> {
    if (!this.mounted) {
      return;
    }
    if (this.categories.length > 0 && !forceRetry) {
      this.syncInitialRailSelection();
      return;
    }
    if (!this.isArkWebReady) {
      return;
    }
    const epoch: number = ++this.loadEpoch;
    this.isLoadingCategories = true;
    this.categoryLoadFailed = false;
    const loaded: TopicCategory[] | null =
      await this.categoryIndex.loadIfNeeded(this.bridge, this.isArkWebReady, false, LOG_TAG);
    if (!this.mounted || epoch !== this.loadEpoch) {
      return;
    }
    this.isLoadingCategories = false;
    if (loaded && loaded.length > 0) {
      this.categories = loaded;
      this.categoryLoadFailed = false;
      this.syncInitialRailSelection();
      if (this.searchQuery.trim().length > 0) {
        this.categoryHits = searchCategories(this.categories, this.searchQuery);
      }
      this.refreshScopedTags();
    } else {
      this.categoryLoadFailed = true;
    }
  }

  private syncInitialRailSelection(): void {
    const tops: TopicCategory[] = this.topCategories();
    if (tops.length === 0) {
      return;
    }
    // 若首页当前正处于某个版块,优先把左轨定位到它所属的顶级版块,方便查看同级子版块
    if (this.activeCategoryId > 0) {
      const current: TopicCategory | undefined = CategoryIndex.find(this.categories, this.activeCategoryId);
      if (current) {
        const rootId: number = current.parentCategoryId !== undefined ? current.parentCategoryId : current.id;
        if (tops.some((c: TopicCategory) => c.id === rootId)) {
          if (this.selectedRailId !== rootId) {
            this.selectedRailId = rootId;
            this.refreshScopedTags();
          }
          return;
        }
      }
    }
    // 已有合法选中项则保持不动
    if (this.selectedRailId === RAIL_ID_COMMON && this.hasCommonItems()) {
      return;
    }
    if (tops.some((c: TopicCategory) => c.id === this.selectedRailId)) {
      return;
    }
    // 默认:有常用版块/侧栏置顶时落「常用」,否则落第一个顶级大类
    this.selectedRailId = this.hasCommonItems() ? RAIL_ID_COMMON : tops[0].id;
    this.refreshScopedTags();
  }

  private selectRail(railId: number): void {
    if (this.selectedRailId === railId) {
      return;
    }
    this.selectedRailId = railId;
    this.rightScroller.scrollEdge(Edge.Top);
    this.refreshScopedTags();
  }

  private async refreshScopedTags(): Promise<void> {
    const epoch: number = ++this.tagScopeEpoch;
    if (this.selectedRailId === RAIL_ID_COMMON) {
      this.scopedTagsLoading = false;
      this.scopedTags = CategoryIndex.topTags().slice(0, 16);
      return;
    }
    const globalTop: TopicTag[] = CategoryIndex.topTags().slice(0, 12);
    if (!this.isArkWebReady) {
      this.scopedTags = globalTop;
      return;
    }
    this.scopedTagsLoading = true;
    try {
      const res: NetworkResult<TagSuggestion[]> =
        await new TopicService(this.bridge).searchTags(this.selectedRailId, '', []);
      if (!this.mounted || epoch !== this.tagScopeEpoch) {
        return;
      }
      this.scopedTagsLoading = false;
      if (res.success && res.data && res.data.length > 0) {
        const mapped: TopicTag[] = [];
        for (let i: number = 0; i < res.data.length && i < 14; i++) {
          mapped.push({ id: res.data[i].id, name: res.data[i].name });
        }
        this.scopedTags = mapped;
        return;
      }
    } catch (_) {
      if (!this.mounted || epoch !== this.tagScopeEpoch) {
        return;
      }
    }
    this.scopedTagsLoading = false;
    this.scopedTags = globalTop;
  }

  private onSearchInputChanged(value: string): void {
    this.searchQuery = value;
    const trimmed: string = value.trim();
    if (this.tagSearchTimer >= 0) {
      clearTimeout(this.tagSearchTimer);
      this.tagSearchTimer = -1;
    }
    this.tagSearchSeq++;
    if (trimmed.length === 0) {
      this.categoryHits = [];
      this.tagHits = [];
      this.tagSearching = false;
      return;
    }
    this.categoryHits = searchCategories(this.categories, trimmed);
    if (!this.isArkWebReady) {
      this.tagSearching = false;
      return;
    }
    this.tagSearching = true;
    const seq: number = this.tagSearchSeq;
    this.tagSearchTimer = setTimeout(async () => {
      this.tagSearchTimer = -1;
      try {
        const res: NetworkResult<TagSuggestion[]> =
          await new TopicService(this.bridge).searchTagsSiteWide(trimmed, []);
        if (!this.mounted || seq !== this.tagSearchSeq) {
          return;
        }
        this.tagSearching = false;
        this.tagHits = res.success && res.data ? res.data : [];
      } catch (_) {
        if (this.mounted && seq === this.tagSearchSeq) {
          this.tagSearching = false;
          this.tagHits = [];
        }
      }
    }, TAG_SEARCH_DEBOUNCE_MS);
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        this.TopSearchAndQuickBar()

        Column() {
          if (this.categories.length === 0) {
            this.EmptyOrLoadingState()
          } else if (this.searchQuery.trim().length > 0) {
            this.SearchResultsPane()
          } else {
            this.MasterDetailPane()
          }
        }
        .width('100%')
        .layoutWeight(1)
        .clip(true)

        Blank()
          .height(this.sysBottomInset + (this.appIsWide ? 0 : BOTTOM_TAB_BAR_HEIGHT))
      }
      .width('100%')
      .height('100%')

      this.TitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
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
        title: { mainTitle: '版块' },
        backIcon: this.showBackButton ? {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => { this.onBack(); }
        } : undefined,
        menu: (this.activeCategoryId > 0 || this.activeTagName.length > 0) ? {
          value: [{
            content: {
              icon: $r('sys.symbol.arrow_counterclockwise_clock'),
              label: '回到全站',
              isEnabled: true,
              action: () => { this.onSelectScope(undefined, undefined); }
            }
          }]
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
  private TopSearchAndQuickBar() {
    Row({ space: 8 }) {
      Row() {
        SymbolGlyph($r('sys.symbol.magnifyingglass'))
          .fontSize(15)
          .fontColor([$r('app.color.text_tertiary')])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
          .margin({ right: 8 })

        TextInput({ text: $$this.searchQuery, placeholder: '搜索版块或标签…' })
          .layoutWeight(1)
          .backgroundColor(Color.Transparent)
          .borderRadius(0)
          .padding({ left: 0, right: 0, top: 6, bottom: 6 })
          .fontSize(14)
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .onChange((val: string) => {
            this.onSearchInputChanged(val);
          })

        if (this.searchQuery.length > 0) {
          Row() {
            SymbolGlyph($r('sys.symbol.xmark_circle_fill'))
              .fontSize(15)
              .fontColor([$r('app.color.text_tertiary')])
          }
          .width(28)
          .height(28)
          .justifyContent(FlexAlign.Center)
          .onClick(() => {
            this.onSearchInputChanged('');
          })
        }
      }
      .layoutWeight(1)
      .height(38)
      .padding({ left: 12, right: 8 })
      .backgroundColor($r('app.color.surface_muted'))
      .borderRadius(19)
      .alignItems(VerticalAlign.Center)

      if (this.isLoggedIn) {
        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.person_2'))
            .fontSize(14)
            .fontColor([this.accent.color])
          Text('关注动态')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.accent.color)
        }
        .height(38)
        .padding({ left: 12, right: 12 })
        .borderRadius(19)
        .backgroundColor(this.accent.surface)
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText('查看关注动态')
        .onClick(() => {
          this.onOpenFollowingFeed();
        })
      }
    }
    .width('100%')
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 4, bottom: 10 })
    .border({ width: { bottom: 0.5 }, color: $r('app.color.border') })
  }

  @Builder
  private EmptyOrLoadingState() {
    LoadStateView({
      isLoading: this.isLoadingCategories || this.isHostConnecting || (!this.isArkWebReady && !this.hostLoadFailed),
      loadingText: '正在加载版块导览…',
      message: this.hostLoadFailed ? '暂时无法连接 Linux.DO' : '版块加载失败，请重试',
      showRetry: this.categoryLoadFailed || this.hostLoadFailed,
      emptyTitle: '暂无可选版块',
      onRetry: () => {
        if (this.hostLoadFailed) {
          this.onRetryConnection();
        } else {
          this.ensureCategoriesLoaded(true);
        }
      }
    })
  }

  // ==================== 左父右子双栏主体 ====================

  @Builder
  private MasterDetailPane() {
    Row() {
      // 左轨:「常用」 + 顶级大类
      Scroll(this.railScroller) {
        Column() {
          this.RailItem({
            railId: RAIL_ID_COMMON,
            label: '常用',
            colorHex: '',
            isCommon: true,
            restricted: false
          })

          ForEach(this.topCategories(), (cat: TopicCategory) => {
            this.RailItem({
              railId: cat.id,
              label: cat.name,
              colorHex: getCategoryColor(cat),
              isCommon: false,
              restricted: this.isRestricted(cat)
            })
          }, (cat: TopicCategory) => `rail_${cat.id}_${this.selectedRailId === cat.id ? 1 : 0}`)
        }
        .width('100%')
        .padding({ top: 6, bottom: 16 })
      }
      .width(LEFT_RAIL_WIDTH)
      .height('100%')
      .backgroundColor($r('app.color.page_bg_gray'))
      .scrollBar(BarState.Off)
      .align(Alignment.Top)

      // 右栏:版块名片 + 子版块双列宫格 + 热门标签
      Scroll(this.rightScroller) {
        Column({ space: 18 }) {
          if (this.selectedRailId === RAIL_ID_COMMON) {
            this.CommonRightPane()
          } else {
            this.CategoryRightPane()
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 12, bottom: 20 })
        .alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .height('100%')
      .backgroundColor($r('app.color.page_bg'))
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .align(Alignment.Top)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  private RailItem(p: RailRowParams) {
    Stack({ alignContent: Alignment.Start }) {
      Row({ space: 6 }) {
        if (p.isCommon) {
          SymbolGlyph(this.selectedRailId === RAIL_ID_COMMON ? $r('sys.symbol.star_fill') : $r('sys.symbol.star'))
            .fontSize(13)
            .fontColor([this.selectedRailId === RAIL_ID_COMMON ? '#F59E0B' : $r('app.color.text_secondary')])
        } else {
          Circle()
            .width(7)
            .height(7)
            .fill(p.colorHex)
        }

        Text(p.label)
          .fontSize(13)
          .fontWeight(this.selectedRailId === p.railId ? FontWeight.Bold : FontWeight.Regular)
          .fontColor(this.selectedRailId === p.railId ? this.accent.color : $r('app.color.text_body'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .width('100%')
      .height(48)
      .padding({ left: 12, right: 8 })
      .alignItems(VerticalAlign.Center)
      .opacity(p.restricted ? 0.5 : 1)

      if (this.selectedRailId === p.railId) {
        Row()
          .width(3.5)
          .height(20)
          .borderRadius({ topRight: 2, bottomRight: 2 })
          .backgroundColor(this.accent.fill)
      }
    }
    .width('100%')
    .backgroundColor(this.selectedRailId === p.railId ? $r('app.color.page_bg') : Color.Transparent)
    .accessibilityGroup(true)
    .accessibilitySelected(this.selectedRailId === p.railId)
    .accessibilityText(p.label)
    .onClick(() => {
      this.selectRail(p.railId);
    })
  }

  // ==================== 右栏 · 常用模式 ====================

  @Builder
  private CommonRightPane() {
    // 全站直达横幅卡
    Row({ space: 10 }) {
      Column({ space: 4 }) {
        Row({ space: 6 }) {
          FaIconView({ icon: this.iconOf('layer-group'), color: this.accent.color, iconSize: 15 })
          Text('全站最新话题')
            .fontSize(16)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
        }
        Text('浏览 Linux.DO 全站公开版块的最新讨论与热门话题')
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .lineHeight(18)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      Text(this.activeCategoryId === 0 && this.activeTagName.length === 0 ? '当前浏览' : '进入 ›')
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.accent.color)
        .padding({ left: 10, right: 10, top: 5, bottom: 5 })
        .borderRadius(12)
        .backgroundColor($r('app.color.surface_card'))
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.accent.surface)
    .onClick(() => {
      this.onSelectScope(undefined, undefined);
    })

    // 本机收藏 + 账号侧栏常逛版块
    Column({ space: 10 }) {
      Row() {
        Text('我的常逛版块')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))
        Blank()
        Text('点版块名片 ★ 可增删')
          .fontSize(11)
          .fontColor($r('app.color.text_faint'))
      }
      .width('100%')

      if (this.commonCategories().length > 0) {
        ForEach(this.chunkCategories(this.commonCategories()), (row: SubGridRow) => {
          Row({ space: 8 }) {
            ForEach(row.items, (cat: TopicCategory) => {
              this.SubcategoryCard({
                category: cat,
                parent: this.parentOf(cat),
                isParentAll: false
              })
            }, (cat: TopicCategory) => `common_cat_${cat.id}_${this.activeCategoryId === cat.id ? 1 : 0}`)
            if (row.items.length === 1) {
              Column().layoutWeight(1)
            }
          }
          .width('100%')
        }, (row: SubGridRow) => row.key)
      } else {
        Column({ space: 6 }) {
          Text('还没有收藏常用版块')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))
          Text('点击左侧任意版块，在右上角点「★ 收藏」即可钉到这里，支持子版块直达。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor($r('app.color.text_tertiary'))
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 18, bottom: 18 })
        .borderRadius(12)
        .backgroundColor($r('app.color.page_bg_gray'))
        .alignItems(HorizontalAlign.Center)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)

    // 侧栏标签 + 全站热门标签
    if (this.commonTags().length > 0) {
      Column({ space: 10 }) {
        Text(this.sidebarTags.length > 0 ? '常用与热门标签' : '全站热门标签')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))

        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.commonTags(), (tag: TopicTag) => {
            this.TagPill({ name: tag.name, id: tag.id, slug: tag.slug })
          }, (tag: TopicTag) => `ctag_${tag.name}_${this.activeTagName === tag.name ? 1 : 0}`)
        }
        .width('100%')
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
  }

  // ==================== 右栏 · 指定顶级版块模式 ====================

  @Builder
  private CategoryRightPane() {
    ForEach([`${this.selectedRailId}_${this.favoriteIds.length}_${this.activeCategoryId}_${this.activeTagName}`], (_key: string) => {
      Column({ space: 18 }) {
        if (this.selectedParentCategory() !== undefined) {
          this.CategoryHeroCard(this.selectedParentCategory() as TopicCategory)
          this.SubcategoriesSection(this.selectedParentCategory() as TopicCategory)
          this.ScopedTagsSection(this.selectedParentCategory() as TopicCategory)
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }, (key: string) => key)
  }

  @Builder
  private CategoryHeroCard(cat: TopicCategory) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        // 版块图标/Logo/色标
        Row() {
          if (getCategoryIcon(cat, cat)) {
            FaIconView({
              icon: getCategoryIcon(cat, cat) as FaIconDefinition,
              color: getCategoryColor(cat),
              iconSize: 16
            })
          } else if (getCategoryLogo(cat, cat).length > 0) {
            Image(resolveBadgeAssetUrl(getCategoryLogo(cat, cat)))
              .width(18)
              .height(18)
              .objectFit(ImageFit.Contain)
          } else {
            Circle()
              .width(12)
              .height(12)
              .fill(getCategoryColor(cat))
          }
        }
        .width(28)
        .height(28)
        .borderRadius(8)
        .backgroundColor($r('app.color.surface_card'))
        .justifyContent(FlexAlign.Center)

        Text(cat.name)
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        // ★ 收藏到常用
        Row({ space: 3 }) {
          SymbolGlyph(this.isFavorite(cat.id) ? $r('sys.symbol.star_fill') : $r('sys.symbol.star'))
            .fontSize(13)
            .fontColor([this.isFavorite(cat.id) ? '#F59E0B' : $r('app.color.text_secondary')])
          Text(this.isFavorite(cat.id) ? '已藏' : '收藏')
            .fontSize(12)
            .fontColor(this.isFavorite(cat.id) ? '#D97706' : $r('app.color.text_secondary'))
        }
        .height(28)
        .padding({ left: 8, right: 8 })
        .borderRadius(14)
        .backgroundColor($r('app.color.surface_card'))
        .alignItems(VerticalAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText(this.isFavorite(cat.id) ? `取消收藏${cat.name}` : `收藏${cat.name}到常用`)
        .onClick(() => {
          this.handleToggleFavorite(cat);
        })

        // + 在此版块发帖
        if (!this.isRestricted(cat)) {
          Row({ space: 3 }) {
            SymbolGlyph($r('sys.symbol.plus'))
              .fontSize(12)
              .fontColor([Color.White])
            Text('发帖')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(Color.White)
          }
          .height(28)
          .padding({ left: 10, right: 10 })
          .borderRadius(14)
          .backgroundColor(this.accent.fill)
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true)
          .accessibilityText(`在${cat.name}发帖`)
          .onClick(() => {
            this.onComposeInCategory(cat);
          })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (cat.descriptionText !== undefined && cat.descriptionText.length > 0) {
        Text(cat.descriptionText)
          .fontSize(12)
          .lineHeight(18)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }

      Row() {
        if (this.categoryStatsText(cat).length > 0) {
          Text(this.categoryStatsText(cat))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(getCategoryColor(cat))
        }
        Blank()
        Row({ space: 3 }) {
          Text(this.isRestricted(cat) ? '需登录浏览' : `进入${cat.name}`)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.accent.color)
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(12)
            .fontColor([this.accent.color])
        }
        .onClick(() => {
          this.handleCategorySelect(cat);
        })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.categoryTintSurface(cat))
    .border({ width: 0.5, color: this.categoryTintBorder(cat) })
  }

  @Builder
  private SubcategoriesSection(rootCat: TopicCategory) {
    Column({ space: 10 }) {
      Row() {
        Text(this.childrenOf(rootCat.id).length > 0 ? '版块与子版块（点按直达）' : '版块入口')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))
        Blank()
        if (this.childrenOf(rootCat.id).length > 0) {
          Text(`共 ${this.childrenOf(rootCat.id).length} 个子版块`)
            .fontSize(11)
            .fontColor($r('app.color.text_faint'))
        }
      }
      .width('100%')

      ForEach(this.chunkCategories([rootCat].concat(this.childrenOf(rootCat.id))), (row: SubGridRow) => {
        Row({ space: 8 }) {
          ForEach(row.items, (item: TopicCategory) => {
            this.SubcategoryCard({
              category: item,
              parent: rootCat,
              isParentAll: item.id === rootCat.id
            })
          }, (item: TopicCategory) => `sub_${item.id}_${this.activeCategoryId === item.id ? 1 : 0}_${this.isFavorite(item.id) ? 1 : 0}`)
          if (row.items.length === 1) {
            Column().layoutWeight(1)
          }
        }
        .width('100%')
      }, (row: SubGridRow) => row.key)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SubcategoryCard(p: SubCardParams) {
    Row({ space: 7 }) {
      if (getCategoryIcon(p.category, p.parent)) {
        FaIconView({
          icon: getCategoryIcon(p.category, p.parent) as FaIconDefinition,
          color: getCategoryColor(p.category),
          iconSize: 13
        })
      } else {
        Circle()
          .width(8)
          .height(8)
          .fill(getCategoryColor(p.category))
      }

      Column({ space: 2 }) {
        Text(p.isParentAll ? `全部${p.category.name}` : p.category.name)
          .fontSize(13)
          .fontWeight(this.activeCategoryId === p.category.id ? FontWeight.Bold : FontWeight.Medium)
          .fontColor(this.activeCategoryId === p.category.id ? this.accent.color : $r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')

        if (!p.isParentAll && p.category.topicCount !== undefined && p.category.topicCount > 0) {
          Text(`${formatCount(p.category.topicCount)} 话题`)
            .fontSize(10)
            .fontColor($r('app.color.text_faint'))
            .maxLines(1)
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      if (!p.isParentAll) {
        Row() {
          SymbolGlyph(this.isFavorite(p.category.id) ? $r('sys.symbol.star_fill') : $r('sys.symbol.star'))
            .fontSize(12)
            .fontColor([this.isFavorite(p.category.id) ? '#F59E0B' : $r('app.color.icon_muted')])
        }
        .width(26)
        .height(26)
        .justifyContent(FlexAlign.Center)
        .accessibilityText(this.isFavorite(p.category.id) ? `取消收藏${p.category.name}` : `收藏${p.category.name}`)
        .onClick(() => {
          this.handleToggleFavorite(p.category);
        })
      }
    }
    .layoutWeight(1)
    .constraintSize({ minHeight: 48 })
    .padding({ left: 10, right: p.isParentAll ? 10 : 4, top: 8, bottom: 8 })
    .borderRadius(12)
    .backgroundColor(this.activeCategoryId === p.category.id ? this.accent.surface : $r('app.color.page_bg_gray'))
    .border({
      width: this.activeCategoryId === p.category.id ? 1 : 0.5,
      color: this.activeCategoryId === p.category.id ? this.accent.color : $r('app.color.border')
    })
    .opacity(this.isRestricted(p.category) ? 0.5 : 1)
    .onClick(() => {
      this.handleCategorySelect(p.category);
    })
  }

  @Builder
  private ScopedTagsSection(rootCat: TopicCategory) {
    if (this.scopedTagsLoading || this.scopedTags.length > 0) {
      Column({ space: 10 }) {
        Row({ space: 6 }) {
          Text(`${rootCat.name} · 常用标签`)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))
          if (this.scopedTagsLoading) {
            LoadingProgress()
              .width(14)
              .height(14)
              .color(this.accent.color)
          }
        }
        .width('100%')

        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.scopedTags, (tag: TopicTag) => {
            this.TagPill({
              name: tag.name,
              id: tag.id,
              slug: tag.slug
            })
          }, (tag: TopicTag) => `stag_${rootCat.id}_${tag.name}`)
        }
        .width('100%')
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  private TagPill(p: TagPillParams) {
    Row({ space: 4 }) {
      FaIconView({
        icon: this.iconOf(this.tagIconId(p.name)),
        color: this.activeTagName === p.name ? this.accent.color : getTagColor(p.name),
        iconSize: 11
      })
      Text(p.name)
        .fontSize(13)
        .fontWeight(this.activeTagName === p.name ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.activeTagName === p.name ? this.accent.color : $r('app.color.text_body'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .height(32)
    .padding({ left: 11, right: 12 })
    .margin({ right: 8, bottom: 8 })
    .borderRadius(16)
    .backgroundColor(this.activeTagName === p.name ? this.accent.surface : $r('app.color.page_bg_gray'))
    .border({
      width: 0.5,
      color: this.activeTagName === p.name ? this.accent.color : $r('app.color.border')
    })
    .onClick(() => {
      const parent: TopicCategory | undefined =
        this.selectedRailId === RAIL_ID_COMMON ? undefined : this.selectedParentCategory();
      this.onSelectScope(parent, { id: p.id, name: p.name, slug: p.slug });
    })
  }

  // ==================== 搜索结果面板 ====================

  @Builder
  private SearchResultsPane() {
    Scroll(this.searchScroller) {
      Column({ space: 18 }) {
        Column({ space: 8 }) {
          Text(`匹配的版块 (${this.categoryHits.length})`)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_secondary'))

          if (this.categoryHits.length === 0) {
            Text('没有找到匹配的版块')
              .fontSize(13)
              .fontColor($r('app.color.text_tertiary'))
              .padding({ top: 8, bottom: 8 })
          } else {
            ForEach(this.categoryHits, (hit: CategorySearchHit) => {
              Row({ space: 10 }) {
                Circle()
                  .width(9)
                  .height(9)
                  .fill(getCategoryColor(hit.category))

                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(hit.category.name)
                      .fontSize(15)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                    if (hit.breadcrumb.length > 0) {
                      Text(hit.breadcrumb)
                        .fontSize(12)
                        .fontColor($r('app.color.text_tertiary'))
                    }
                  }
                  if (hit.category.descriptionText && hit.category.descriptionText.length > 0) {
                    Text(hit.category.descriptionText)
                      .fontSize(12)
                      .fontColor($r('app.color.text_secondary'))
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)

                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(14)
                  .fontColor([$r('app.color.text_faint')])
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .borderRadius(12)
              .backgroundColor($r('app.color.page_bg_gray'))
              .onClick(() => {
                this.handleCategorySelect(hit.category);
              })
            }, (hit: CategorySearchHit) => `search_cat_${hit.category.id}`)
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        Column({ space: 10 }) {
          Row({ space: 6 }) {
            Text('匹配的标签')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_secondary'))
            if (this.tagSearching) {
              LoadingProgress().width(14).height(14).color(this.accent.color)
            }
          }

          if (!this.tagSearching && this.tagHits.length === 0) {
            Text('没有找到匹配的标签')
              .fontSize(13)
              .fontColor($r('app.color.text_tertiary'))
              .padding({ top: 4, bottom: 8 })
          } else {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.tagHits, (tag: TagSuggestion) => {
                Row({ space: 4 }) {
                  FaIconView({
                    icon: this.iconOf(this.tagIconId(tag.name)),
                    color: getTagColor(tag.name),
                    iconSize: 11
                  })
                  Text(tag.name)
                    .fontSize(13)
                    .fontColor($r('app.color.text_primary'))
                }
                .height(32)
                .padding({ left: 12, right: 12 })
                .margin({ right: 8, bottom: 8 })
                .borderRadius(16)
                .backgroundColor($r('app.color.page_bg_gray'))
                .border({ width: 0.5, color: $r('app.color.border') })
                .onClick(() => {
                  this.onSelectScope(undefined, { id: tag.id, name: tag.name });
                })
              }, (tag: TagSuggestion) => `search_tag_${tag.id}_${tag.name}`)
            }
            .width('100%')
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 12, bottom: 24 })
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .align(Alignment.Top)
  }

  // ==================== 辅助逻辑 ====================

  private handleCategorySelect(category: TopicCategory): void {
    if (this.isRestricted(category)) {
      promptToast(this.getUIContext(), '登录后可查看该版块');
      return;
    }
    this.onSelectScope(category, undefined);
  }

  private handleToggleFavorite(category: TopicCategory): void {
    const added: boolean = CategoryFavoritePrefs.toggle(this.hostContext(), category.id);
    this.favoriteIds = CategoryFavoritePrefs.getIds(this.hostContext());
    promptToast(this.getUIContext(), added ? `已收藏「${category.name}」到常用` : `已从常用移除「${category.name}」`);
  }

  private isFavorite(categoryId: number): boolean {
    return this.favoriteIds.indexOf(categoryId) >= 0;
  }

  private hasCommonItems(): boolean {
    return this.favoriteIds.length > 0 || this.sidebarCategoryIds.length > 0 || this.sidebarTags.length > 0;
  }

  private commonCategories(): TopicCategory[] {
    const result: TopicCategory[] = [];
    const seen: Set<number> = new Set<number>();
    // 1. 本机星标收藏优先(含子版块)
    for (let i: number = 0; i < this.favoriteIds.length; i++) {
      const cat: TopicCategory | undefined = CategoryIndex.find(this.categories, this.favoriteIds[i]);
      if (cat && !CategoryIndex.isUncategorized(cat) && !seen.has(cat.id)) {
        seen.add(cat.id);
        result.push(cat);
      }
    }
    // 2. 网页版侧栏同步版块补齐
    for (let i: number = 0; i < this.sidebarCategoryIds.length; i++) {
      const cat: TopicCategory | undefined = CategoryIndex.find(this.categories, this.sidebarCategoryIds[i]);
      if (cat && !CategoryIndex.isUncategorized(cat) && !seen.has(cat.id)) {
        seen.add(cat.id);
        result.push(cat);
      }
    }
    return result;
  }

  private commonTags(): TopicTag[] {
    const result: TopicTag[] = [];
    const seen: Set<string> = new Set<string>();
    for (let i: number = 0; i < this.sidebarTags.length; i++) {
      const t: SidebarTag = this.sidebarTags[i];
      if (!seen.has(t.name)) {
        seen.add(t.name);
        result.push({ id: t.id, name: t.name, slug: t.slug });
      }
    }
    const top: TopicTag[] = CategoryIndex.topTags();
    for (let i: number = 0; i < top.length && result.length < 16; i++) {
      if (!seen.has(top[i].name)) {
        seen.add(top[i].name);
        result.push(top[i]);
      }
    }
    return result;
  }

  private topCategories(): TopicCategory[] {
    return CategoryIndex.topLevelCategories(this.categories);
  }

  private childrenOf(parentId: number): TopicCategory[] {
    return CategoryIndex.childrenOf(this.categories, parentId);
  }

  private selectedParentCategory(): TopicCategory | undefined {
    return CategoryIndex.find(this.categories, this.selectedRailId);
  }

  private parentOf(cat: TopicCategory): TopicCategory {
    if (cat.parentCategoryId !== undefined) {
      const p: TopicCategory | undefined = CategoryIndex.find(this.categories, cat.parentCategoryId);
      if (p) {
        return p;
      }
    }
    return cat;
  }

  private chunkCategories(list: TopicCategory[]): SubGridRow[] {
    const rows: SubGridRow[] = [];
    for (let i: number = 0; i < list.length; i += 2) {
      const pair: TopicCategory[] = list.slice(i, i + 2);
      const ids: string = pair.map((c: TopicCategory) => `${c.id}`).join('_');
      rows.push({ key: `row_${i}_${ids}`, items: pair });
    }
    return rows;
  }

  private categoryStatsText(cat: TopicCategory): string {
    const parts: string[] = [];
    if (cat.topicCount !== undefined && cat.topicCount > 0) {
      parts.push(`${formatCount(cat.topicCount)} 话题`);
    }
    if (cat.topicsWeek !== undefined && cat.topicsWeek > 0) {
      parts.push(`本周 +${formatCount(cat.topicsWeek)}`);
    }
    return parts.join(' · ');
  }

  // 用分类原色生成柔和微光浅底(浅色 12% 不透明度,深色 22% 不透明度)
  private categoryTintSurface(cat: TopicCategory): string {
    const hex: string = (cat.color ?? '1264C5').replace('#', '').trim();
    if (hex.length === 6) {
      return `#${this.appIsDark ? '33' : '1E'}${hex}`;
    }
    return this.accent.surface;
  }

  private categoryTintBorder(cat: TopicCategory): string {
    const hex: string = (cat.color ?? '1264C5').replace('#', '').trim();
    if (hex.length === 6) {
      return `#${this.appIsDark ? '55' : '38'}${hex}`;
    }
    return this.accent.color;
  }

  private isRestricted(cat: TopicCategory): boolean {
    return cat.readRestricted === true && !this.isLoggedIn;
  }

  private tagIconId(name: string): string {
    const icon: FaIconDefinition | undefined = getTagIcon(name);
    return icon !== undefined ? icon.id : 'tag';
  }

  private iconOf(name: string): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon(name);
    return def !== undefined ? def : { id: name, rawfilePath: `fa_icons/${name}.svg` };
  }
}
