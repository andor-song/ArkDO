import { NativeAccountContext, NativeAccountGrant } from '../../services/session/NativeAccountContext';
import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { pasteboard } from '@kit.BasicServicesKit';
import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { Draft, DraftAction, DraftPage, DraftTagRef } from '../../models/Draft';
import { TopicCategory } from '../../models/Topic';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { DraftService } from '../../services/draft/DraftService';
import { PrivateDraftReceiptStore, PrivateDraftStatus } from '../../services/draft/PrivateDraftReceiptStore';
import { PrivateDraftRecovery } from '../../services/draft/PrivateDraftRecovery';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { CreateTopicOutcome, TagSuggestion, TopicService } from '../../services/topic/TopicService';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { ComposerClient } from '../../services/network/MediaTransferClient';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { LoadStateView } from '../components/LoadStateView';
import { ComposerPage } from './ComposerPage';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { submitNewTopic } from '../../services/topic/CreateTopicFlow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { DRAFTS_COMPOSER_BACK_TICK_KEY, DRAFTS_COMPOSER_VISIBLE_KEY, DRAFTS_REFRESH_TICK_KEY } from '../../common/constants/StorageKeys';
import { ListFooter } from '../components/ListFooter';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { LoginGate } from '../../services/session/LoginGate';
import { DraftEventBus } from '../../services/draft/DraftEventBus';

const LOG_TAG: string = '[ArkDO][DraftsPage]';
const PAGE_PADDING: number = 16;
// 草稿变更后延这么久再重拉:给「卸载时补存 / 防抖保存」这类在飞的写请求留出落地时间,
// 顺带错开并发(与写请求同时打请求层容易撞出异常)。略大于关闭动画 220ms。
const DRAFT_REFRESH_DELAY_MS: number = 320;
// 草稿页续写浮层的可见态 + 返回键信号:浮层内联挂在本页根 Stack,不进 Navigation 栈,
// 返回键须由本页所在 NavDestination.onBackPressed 拦截(RootTabPage 里接)。
// 本页重新可见时自增(RootTabPage 在 NavDestination.onShown 里 bump),用于重新拉草稿列表:
// 从帖子详情续写并发表后草稿已在服务端删除,不重拉的话返回时列表里还挂着那条。

@Component
export struct DraftsPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:根列自行避让状态栏(padding 在带背景的根列上,背景填满状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge: ComposerClient | undefined = undefined;
  isArkWebReady: boolean = false;
  username: string = '';
  recoveryUserId: number = 0;
  // 纯透传给续写用的 ComposerPage:它的预览要靠这条委托才播得了站内音视频。
  onResolveMedia: (url: string) => Promise<string> = () => Promise.reject(new Error('媒体下载未接入'));
  onBack: () => void = () => {};
  // 回帖草稿 → 进对应主题的原生详情页。
  onOpenTopic: (topicId: number, title: string) => void = () => {};
  // 回帖草稿续写 → 进主题详情并自动弹回复框、回填草稿正文;发表成功后详情页据 key/序号删该草稿。
  onOpenTopicWithDraft: (topicId: number, title: string, draftReply: string, draftKey: string,
    sequence: number, replyToPostNumber?: number) => void = () => {};
  // 续写编辑草稿:比上面多带被编辑楼 id 与原文基线,详情页据此开成编辑态而不是回复态。
  onOpenTopicWithEditDraft: (topicId: number, title: string, draftReply: string, draftKey: string,
    sequence: number, postId: number, originalText: string) => void = () => {};
  // 只读预览内显式选择「网页草稿箱」时调用。
  onOpenWeb: (url: string, title: string) => void = () => {};

  @State private drafts: Draft[] = [];
  @State private previewDraft: Draft | undefined = undefined;
  private previewGeneration: number = 0;
  @State private isInitialLoading: boolean = false;
  @State private isRefreshing: boolean = false;
  @State private isLoadingMore: boolean = false;
  @State private hasMore: boolean = true;
  @State private loadFailed: boolean = false;
  @State private message: string = '';
  @State private deletingDraftKey: string = '';
  private service?: DraftService = undefined;
  private pageOffset: number = 0;
  private loading: boolean = false;

  // ===== 新主题草稿续写浮层 =====
  @State private showComposer: boolean = false;
  @State private categories: TopicCategory[] = [];
  // 续写带入 ComposerPage 的初始值(点某条草稿时填好)。
  @State private resumeDraftKey: string = '';
  @State private resumeSequence: number = 0;
  @State private resumeTitle: string = '';
  @State private resumeCategoryId: number = -1;
  @State private resumeTags: TagSuggestion[] = [];
  @State private resumeText: string = '';
  // 私信不写入新主题草稿队列。收件人固定，标题与正文保留原值以判断是否改动。
  @State private showPrivateComposer: boolean = false;
  @State private resumePrivateRecipients: string[] = [];
  @State private resumePrivateTitle: string = '';
  @State private resumePrivateKey: string = '';
  @State private resumePrivateSequence: number = 0;
  @State private resumePrivateText: string = '';
  private privateComposerGeneration: number = 0;
  private privateDraftDirty: boolean = false;
  private resumePrivateVersion: string = '';
  private recoveryInit?: Promise<void>;
  private localEditKeys: Set<string> = new Set();
  private privateEdit?: PrivateDraftRecovery;
  private privateConflict?: PrivateDraftRecovery;
  private privateReadFailed: boolean = false;
  private privateChange: number = 0;
  private unsavedTitle?: string;
  private unsavedReply?: string;
  // 返回键信号镜像:RootTabPage 在浮层可见时 bump,本页 @Watch 接住关闭。
  @StorageProp(DRAFTS_COMPOSER_BACK_TICK_KEY) @Watch('onComposerBackTick') private composerBackTick: number = 0;
  // 本页重新可见的信号:每次 onShown 都会 bump。首次显示要跳过(aboutToAppear 已加载过一遍)。
  @StorageProp(DRAFTS_REFRESH_TICK_KEY) @Watch('onRefreshTick') private refreshTick: number = 0;
  private shownOnce: boolean = false;
  // 延迟重拉的计时器句柄(refreshAfterDraftChange 用,重复触发只留最后一次)。
  private refreshTimer: number = -1;
  private categoryIndex: CategoryIndex = new CategoryIndex();
  private scroller: Scroller = new Scroller();

  private owner?: NativeAccountGrant;
  private unsubscribeOwner?: () => void;
  private expired: boolean = false;
  private sending: boolean = false;

  private invalidateAudience(): void {
    this.expired = true;
    this.unsubscribeOwner?.();
    this.unsubscribeOwner = undefined;
    this.service = undefined;
    this.drafts = [];
    this.closePreview();
    this.categories = [];
    this.showComposer = false;
    this.resetPrivateComposer();
    this.resumeTitle = '';
    this.resumeTags = [];
    this.resumeText = '';
    this.resumeDraftKey = '';
    this.resumeSequence = 0;
    this.resumeCategoryId = -1;
    AppStorage.setOrCreate(DRAFTS_COMPOSER_VISIBLE_KEY, false);
  }

  aboutToAppear(): void {
    const owner = NativeAccountContext.get();
    if (!owner || owner.accountId !== String(this.recoveryUserId) || owner.username !== this.username) {
      this.invalidateAudience();
      return;
    }
    this.owner = owner;
    const context = this.getUIContext().getHostContext() as common.Context;
    PrivateDraftReceiptStore.init(context);
    this.recoveryInit = PrivateDraftRecovery.init(context);
    const releaseOwner = NativeAccountContext.subscribe((): void => {
      if (!owner.owns()) this.invalidateAudience();
    });
    const releaseAudience = this.bridge?.watchAudience?.(() => this.invalidateAudience());
    this.unsubscribeOwner = (): void => { releaseOwner(); releaseAudience?.(); };
    if (this.bridge?.bindAudience) this.bridge = this.bridge.bindAudience() as ComposerClient;
    if (this.bridge) {
      this.service = new DraftService(this.bridge);
    }
    this.loadCategories();
    this.loadInitial();
  }

  private resolveDraftMedia(url: string): Promise<string> {
    if (this.expired || !this.owner?.owns()) return Promise.reject(new Error('草稿会话已变化'));
    return this.onResolveMedia(url);
  }

  aboutToDisappear(): void {
    this.expired = true;
    this.closePreview();
    this.resetPrivateComposer();
    this.unsubscribeOwner?.();
    this.unsubscribeOwner = undefined;
    // 清掉未触发的延迟重拉,免得回调在页面已销毁后触碰 @State。
    if (this.refreshTimer !== -1) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = -1;
    }
  }

  build() {
    // 根 Stack:列表在底,续写浮层盖在上面(与首页发帖浮层同路子)。
    Stack({ alignContent: Alignment.TopStart }) {
      this.ListRoot()

      if (this.showComposer) {
        ComposerPage({
          bridge: this.bridge,
          draftOwnerUserId: this.recoveryUserId,
          isArkWebReady: this.isArkWebReady,
          onResolveMedia: (url: string): Promise<string> => this.resolveDraftMedia(url),
          headerTitle: '继续编辑',
          placeholder: '正文（支持 Markdown）',
          minChars: 1,
          composeTopic: true,
          categories: this.categories,
          initialText: this.resumeText,
          initialDraftKey: this.resumeDraftKey,
          initialDraftSequence: this.resumeSequence,
          initialTitle: this.resumeTitle,
          initialCategoryId: this.resumeCategoryId,
          initialTags: this.resumeTags,
          onBack: () => {
            this.closeComposer();
          },
          onSubmitTopic: (title: string, categoryId: number, raw: string, tags: string[], typingMs: number, composerMs: number): Promise<boolean> => {
            return this.submitResumedTopic(title, categoryId, raw, tags, typingMs, composerMs);
          }
        })
          .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
      }

      if (this.showPrivateComposer) {
        this.PrivateComposer(this.privateComposerGeneration)
      }
    }
    .width('100%')
    .height('100%')
    .bindSheet(this.previewDraft !== undefined, this.DraftPreview, {
      height: '85%',
      dragBar: true,
      showClose: true,
      onDisappear: () => {
        this.closePreview();
      }
    })
  }

  @Builder
  private PrivateComposer(generation: number) {
    ComposerPage({
      bridge: this.bridge,
      isArkWebReady: this.isArkWebReady,
      onResolveMedia: (url: string): Promise<string> => this.resolveDraftMedia(url),
      headerTitle: '继续私信',
      placeholder: '写下想说的话…',
      minChars: 1,
      composePrivateMessage: true,
      recipientUsernames: this.resumePrivateRecipients,
      initialTitle: this.resumePrivateTitle,
      initialText: this.resumePrivateText,
      onPrivateDraftChange: (title: string, raw: string) => {
        this.savePrivateEdit(generation, title, raw);
      },
      onBack: () => this.requestPrivateClose(generation),
      onSubmitPrivateMessage: (raw: string, typingMs: number, composerMs: number, title: string): Promise<boolean> => {
        return this.submitResumedPrivateMessage(generation, raw, typingMs, composerMs, title);
      }
    })
      .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
  }

  @Builder
  private ListRoot() {
    HdsNavigation() {
      this.Content()
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle({ enableRefreshOffsetChange: true }),
      content: {
        title: {
          mainTitle: this.drafts.length > 0 ? `我的草稿 · ${this.drafts.length}` : '我的草稿'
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
  }

  @Builder
  private Content() {
    if (this.drafts.length === 0) {
      Column() {
        LoadStateView({
          isLoading: this.isInitialLoading,
          loadingText: '加载中…',
          message: this.message.length > 0 ? this.message : '草稿加载失败',
          showRetry: this.loadFailed,
          emptyIcon: $r('sys.symbol.square_and_pencil'),
          emptyTitle: '还没有草稿',
          emptySubtitle: '编辑帖子时会自动存草稿，没写完也不怕丢',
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
            ForEach(this.drafts, (item: Draft) => {
              ListItem() {
                this.DraftRow(item)
              }
            }, (item: Draft) => `${item.draftKey}_${item.sequence}_${item.createdAt}_${this.actionLabel(item)}`)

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

  @Builder
  private DraftRow(item: Draft) {
    Column() {
      // 类型标签 + 相对时间 + 删除入口。删除放在元信息行末尾,不挤占标题与正文。
      Row() {
        Text(this.actionLabel(item))
          .fontSize(11)
          .fontColor(this.accent.color)
          .backgroundColor(this.accent.surface)
          .borderRadius(4)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })

        Text(RelativeTime.fromNow(item.createdAt))
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .layoutWeight(1)
          .margin({ left: 8 })
          .maxLines(1)

        Button({ type: ButtonType.Circle, stateEffect: true }) {
          if (this.deletingDraftKey === item.draftKey) {
            LoadingProgress()
              .width(18)
              .height(18)
              .color($r('app.color.ld_danger'))
          } else {
            SymbolGlyph($r('sys.symbol.trash'))
              .fontSize(17)
              .fontColor([$r('app.color.ld_danger')])
          }
        }
        .width(32)
        .height(32)
        .backgroundColor(Color.Transparent)
        .enabled(this.deletingDraftKey.length === 0 && item.sequence >= 0)
        .hitTestBehavior(HitTestMode.Block)
        .accessibilityText('删除草稿')
        .onClick(() => {
          this.confirmDelete(item);
        })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      // 标题
      Text(item.displayTitle)
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .margin({ top: 8 })

      // 正文预览
      if (item.excerpt.length > 0) {
        Text(item.excerpt)
          .fontSize(14)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .margin({ top: 4 })
      }
    }
    .width('100%')
    .padding({ left: PAGE_PADDING, right: PAGE_PADDING, top: 12, bottom: 13 })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.openDraft(item);
    })
  }

  private actionLabel(item: Draft): string {
    const action = item.action;
    if (action === DraftAction.NEW_TOPIC) {
      return '主题';
    }
    if (action === DraftAction.REPLY) {
      return '回帖';
    }
    if (action === DraftAction.PRIVATE_MESSAGE) {
      if (item.sequence < 0) return '私信 · 只读';
      const status = this.privateStatus(item);
      if (status === 'sent') return '私信 · 已发送';
      if (status === 'pending') return '私信 · 待审核';
      if (status === 'checking') return '私信 · 待核对';
      if (status === 'busy') return '私信 · 发送中';
      if (status === 'unavailable') return '私信 · 只读';
      if (this.localEditKeys.has(item.draftKey)) return '私信 · 本机有修改';
      return '私信';
    }
    if (action === DraftAction.EDIT) {
      return '编辑';
    }
    return '草稿';
  }

  private confirmDelete(item: Draft): void {
    if (this.expired || !this.owner?.owns() || item.sequence < 0) return;
    if (this.deletingDraftKey.length > 0) {
      return;
    }
    const local = item.action === DraftAction.PRIVATE_MESSAGE ? PrivateDraftRecovery.open(this.recoveryUserId, item) : undefined;
    if (item.action === DraftAction.PRIVATE_MESSAGE && (!local || local.conflict || this.privateStatus(item) === 'busy')) {
      promptToast(this.getUIContext(), '请先打开私信，核对本机和论坛草稿后再删除');
      return;
    }
    this.getUIContext().showAlertDialog({
      title: '删除草稿',
      message: local?.hasEdit ? '将同时删除论坛草稿和本机修改，删除后无法恢复。' : '确定要删除这份草稿吗？删除后无法恢复。',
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
          this.performDelete(item, local);
        }
      }
    });
  }

  private async performDelete(item: Draft, local?: PrivateDraftRecovery): Promise<void> {
    if (this.expired || !this.owner?.owns() || item.sequence < 0) return;
    if (!this.service || this.deletingDraftKey.length > 0) {
      return;
    }
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    if (item.action === DraftAction.PRIVATE_MESSAGE && (!local || !local.current() || this.showPrivateComposer ||
      this.privateStatus(item) === 'busy' || !this.drafts.some((row: Draft) => local.matches(this.recoveryUserId, row)))) {
      promptToast(this.getUIContext(), '私信草稿已变化，请重新核对后删除');
      return;
    }

    this.deletingDraftKey = item.draftKey;
    let result: NetworkResult<boolean> | undefined = undefined;
    try {
      result = await this.service.deleteDraft(item.draftKey, item.sequence);
    } catch (error) {
      Log.i(`${LOG_TAG} delete threw key=${item.draftKey}`);
    } finally {
      this.deletingDraftKey = '';
    }

    if (this.expired || !this.owner?.owns()) return;
    if (result === undefined || !result.success || result.data !== true) {
      // 请求抛异常(result===undefined)时没有 NetworkResult 可分类,只能给一句通用文案;
      // 有失败对象时按结构分类,不再把内部 message 直接弹给用户。
      const errorMessage: string = result !== undefined
        ? friendlyFailure(result, { subject: '草稿', action: '删除' })
        : '草稿删除失败，请稍后重试';
      promptToast(this.getUIContext(), errorMessage);
      Log.i(`${LOG_TAG} delete failed key=${item.draftKey} ${result !== undefined ? rawFailure(result) : 'threw'}`);
      return;
    }

    const remaining: Draft[] = [];
    let removed: boolean = false;
    for (let index: number = 0; index < this.drafts.length; index++) {
      const current: Draft = this.drafts[index];
      if (current.draftKey === item.draftKey && current.sequence === item.sequence && current.createdAt === item.createdAt &&
        (!local || local.matches(this.recoveryUserId, current))) {
        removed = true;
      } else {
        remaining.push(current);
      }
    }
    if (removed) {
      this.drafts = remaining;
      // 服务端删除后后续数据会前移一位；同步 offset，避免加载下一页时跳过一条。
      this.pageOffset = Math.max(0, this.pageOffset - 1);
      DraftEventBus.notifyDeleted(item.draftKey);
    }
    const cleared = !local || (removed && local.discard());
    promptToast(this.getUIContext(), cleared ? '草稿已删除' : '草稿已变化或本机修改未能清理，请刷新核对');
  }

  // 信息完整才允许续写。缺少编辑基线的旧帖子不能当作新回复发送。
  private openDraft(item: Draft): void {
    if (this.expired || !this.owner?.owns()) return;
    if (this.deletingDraftKey === item.draftKey || this.showPrivateComposer || this.showComposer) {
      return;
    }
    if (this.previewDraft) this.closePreview();
    if (item.action === DraftAction.NEW_TOPIC) {
      this.openComposerForDraft(item);
      return;
    }
    if (item.action === DraftAction.PRIVATE_MESSAGE && item.sequence >= 0 && item.recipientUsernames && item.recipientUsernames.length > 0) {
      const status = this.privateStatus(item);
      if (status === 'ready' || status === 'checking') {
        this.openPrivateComposerForDraft(item);
        return;
      }
    }
    if (item.topicId !== undefined && Number.isSafeInteger(item.topicId) && item.topicId > 0 && item.reply.length > 0) {
      if (item.action === DraftAction.EDIT && item.postId !== undefined && Number.isSafeInteger(item.postId) &&
        item.postId > 0 && item.originalText !== undefined && item.originalText.trim().length > 0) {
        this.onOpenTopicWithEditDraft(item.topicId, item.displayTitle, item.reply, item.draftKey,
          item.sequence, item.postId, item.originalText);
        return;
      }
      if (item.action === DraftAction.REPLY) {
        this.onOpenTopicWithDraft(item.topicId, item.displayTitle, item.reply, item.draftKey, item.sequence,
          item.replyToPostNumber);
        return;
      }
    }
    this.previewGeneration++;
    this.previewDraft = item;
  }

  private closePreview(): void {
    this.previewGeneration++;
    this.previewDraft = undefined;
    this.privateConflict = undefined;
    this.privateReadFailed = false;
  }

  // @State 与 @Builder 之间会包装对象，不能用对象引用识别当前草稿。
  // 按钮仅捕获标量快照；关闭、重开或列表内容更新后，旧回调均不能继续操作。
  private previewSnapshot(item: Draft): string {
    return JSON.stringify(item);
  }

  private currentPreview(generation: number, snapshot: string): Draft | undefined {
    const item = this.previewDraft;
    if (this.expired || !this.owner?.owns() || generation !== this.previewGeneration || !item ||
      this.previewSnapshot(item) !== snapshot) return undefined;
    return item;
  }

  private previewReason(item: Draft): string {
    if (item.action === DraftAction.PRIVATE_MESSAGE) {
      if (this.privateReadFailed) return '无法读取本机私信草稿，暂时只能预览论坛版。请稍后重新打开草稿箱。';
      if (item.sequence < 0) return '无法确认草稿版本，请刷新后再试。';
      const status = this.privateStatus(item);
      if (status === 'sent') return '私信已发送，请勿重复发送。';
      if (status === 'pending') return '私信已提交，等待审核，请勿重复发送。';
      if (status === 'busy') return '私信正在发送，请勿重复发送。';
      if (status === 'unavailable') return '无法读取本地存储中的发送状态，暂时只能预览。';
      return '无法完整确认收件人，暂时无法续写私信。';
    }
    if (item.action === DraftAction.EDIT) return '帖子或原文信息不完整，暂时无法继续编辑。';
    if (item.action === DraftAction.REPLY) return '主题或正文信息不完整，暂时无法继续回复。';
    return '暂不支持续写此类草稿。';
  }

  @Builder
  private DraftPreview() {
    Column({ space: 12 }) {
      if (this.previewDraft && this.privateConflict) {
        this.PrivateConflictPreview(this.previewGeneration, this.previewSnapshot(this.previewDraft),
          this.previewDraft, this.privateConflict)
      } else if (this.previewDraft) {
        Text('草稿预览 · 只读')
          .fontSize(18)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .padding({ right: 40 })
        Text(this.previewReason(this.previewDraft))
          .fontSize(14)
          .fontColor($r('app.color.text_secondary'))
        Scroll() {
          Column({ space: 12 }) {
            Text(this.previewDraft.displayTitle)
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary'))
            if (this.previewDraft.reply.length > 0) {
              Text(this.previewDraft.reply)
                .fontSize(16)
                .fontColor($r('app.color.text_primary'))
            } else {
              Text(this.previewDraft.excerpt.length > 0 ? `仅有摘要：${this.previewDraft.excerpt}` : '暂无正文')
                .fontSize(15)
                .fontColor($r('app.color.text_secondary'))
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .layoutWeight(1)
        .align(Alignment.TopStart)
        .scrollBar(BarState.Auto)
        this.PreviewActions(this.previewGeneration, this.previewSnapshot(this.previewDraft),
          this.previewDraft.reply.length > 0, this.previewDraft.excerpt.length > 0)
      }
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: PAGE_PADDING, right: PAGE_PADDING, top: 12, bottom: 20 })
  }

  @Builder
  private PrivateConflictPreview(generation: number, snapshot: string, item: Draft, local: PrivateDraftRecovery) {
    Text('私信草稿有两个版本')
      .fontSize(18)
      .fontWeight(FontWeight.Medium)
      .fontColor($r('app.color.text_primary'))
    Text(local.canRebase ? '请选择要续写的版本。关闭会保留两份，选择不会发送私信。' :
      '收件人、草稿身份或发送状态已变化。为避免误发，本机正文只能手动复制。')
      .fontSize(14)
      .fontColor($r('app.color.text_secondary'))
    Scroll() {
      Column({ space: 12 }) {
        this.PrivateVersion('本机修改', local.recipients.split(','), local.title, local.reply)
        Divider().color($r('app.color.border'))
        this.PrivateVersion('论坛草稿', item.recipientUsernames ?? [], item.title, item.reply)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
    .align(Alignment.TopStart)
    .width('100%')
    .layoutWeight(1)
    if (local.canRebase) {
      Button('继续本机版')
        .width('100%')
        .backgroundColor(this.accent.fill)
        .onClick(() => this.choosePrivateVersion(generation, snapshot, true))
    }
    Row({ space: 12 }) {
      if (local.reply.length > 0) {
        Button('复制本机正文')
          .layoutWeight(1)
          .backgroundColor(this.accent.surface)
          .fontColor(this.accent.color)
          .onClick(() => this.copyPreview(generation, snapshot, true))
      }
      Button('放弃本机版')
        .layoutWeight(1)
        .backgroundColor($r('app.color.page_bg'))
        .fontColor($r('app.color.ld_danger'))
        .onClick(() => this.choosePrivateVersion(generation, snapshot, false))
    }.width('100%')
  }

  @Builder
  private PrivateVersion(label: string, recipients: string[], title: string, reply: string) {
    Text(`${label} · @${recipients.join('  @')}`).fontSize(14).fontColor(this.accent.color)
    Text(title || '（无标题）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
    Text(reply || '（无正文）').fontSize(15).fontColor($r('app.color.text_secondary'))
  }

  @Builder
  private PreviewActions(generation: number, snapshot: string, hasBody: boolean, hasExcerpt: boolean) {
    Row({ space: 12 }) {
      Button('网页草稿箱')
        .backgroundColor(this.accent.surface)
        .fontColor(this.accent.color)
        .layoutWeight(1)
        .onClick(() => {
          if (!this.currentPreview(generation, snapshot)) return;
          this.closePreview();
          const path = this.username.length > 0 ? `/u/${encodeURIComponent(this.username)}` : '/my';
          this.onOpenWeb(`${AppConstants.BASE_URL}${path}/activity/drafts`, '我的草稿');
        })
      if (hasBody || hasExcerpt) {
        Button(hasBody ? '复制正文' : '复制摘要')
          .backgroundColor(this.accent.fill)
          .fontColor(Color.White)
          .layoutWeight(1)
          .onClick(() => {
            this.copyPreview(generation, snapshot);
          })
      }
    }
    .width('100%')
  }

  private copyPreview(generation: number, snapshot: string, local: boolean = false): void {
    const item = this.currentPreview(generation, snapshot);
    if (!item || (local && !this.privateConflict?.current())) return;
    const text = local ? (this.privateConflict?.reply ?? '') : (item.reply || item.excerpt);
    if (text.length === 0) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      const property = data.getProperty();
      property.shareOption = pasteboard.ShareOption.LOCALDEVICE;
      data.setProperty(property);
      pasteboard.getSystemPasteboard().setDataSync(data);
      promptToast(this.getUIContext(), local || item.reply.length > 0 ? '正文已复制' : '摘要已复制');
    } catch (error) {
      promptToast(this.getUIContext(), '复制失败，请重试');
    }
  }

  // ==================== 续写浮层 ====================

  private openComposerForDraft(item: Draft): void {
    this.resumeDraftKey = item.draftKey;
    this.resumeSequence = item.sequence;
    // 回填用真实 title(可能为空),不能用 displayTitle——否则「(无标题草稿)」会被写进标题输入框。
    this.resumeTitle = item.title;
    this.resumeCategoryId = item.categoryId !== undefined ? item.categoryId : -1;
    this.resumeText = item.reply;
    // 草稿里的标签只有 id/name;联想项还要 text/count,这里补齐够用的最小结构。
    this.resumeTags = item.tags.map((t: DraftTagRef): TagSuggestion => {
      const suggestion: TagSuggestion = { id: t.id, name: t.name, text: t.name, count: 0 };
      return suggestion;
    });
    AppStorage.setOrCreate(DRAFTS_COMPOSER_VISIBLE_KEY, true);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showComposer = true;
    });
  }

  private closeComposer(): void {
    if (this.expired || !this.owner?.owns()) return;
    AppStorage.setOrCreate(DRAFTS_COMPOSER_VISIBLE_KEY, false);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showComposer = false;
    });
    // 关闭续写浮层后刷新(草稿可能被自动存过或已发表删除)。
    this.refreshAfterDraftChange();
  }

  // 本页重新可见:重拉列表。首次显示跳过——aboutToAppear 刚加载过,不跳会白拉一次。
  // 主要为了修「从帖子续写发表后返回,已删的草稿还挂在列表里」。
  private onRefreshTick(): void {
    if (!this.shownOnce) {
      this.shownOnce = true;
      return;
    }
    this.refreshAfterDraftChange();
  }

  // 「草稿可能刚变过,重拉一次」的统一入口。两个触发点共用:
  //   ① 关闭本页的续写浮层(浮层在本页内,不产生页面可见性变化,onShown 不会触发)
  //   ② 从帖子详情 pop 回来(NavDestination.onShown)
  // 都要延一小下再拉:两条路都可能有 fire-and-forget 的草稿保存还在飞(ComposerPage 卸载补存 /
  // 详情页的防抖保存),立刻拉既与之并发,拿到的也可能是保存前的旧内容。
  // 重复触发只保留最后一次,避免连点/连续可见变化时叠着拉。
  private refreshAfterDraftChange(): void {
    if (this.expired || !this.owner?.owns()) return;
    if (this.refreshTimer !== -1) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = -1;
      // 静默:不弹下拉转圈(程序驱动 Refresh 收不回来,且关个编辑器却弹刷新动画本身也怪)。
      this.loadInitial(true);
    }, DRAFT_REFRESH_DELAY_MS);
  }

  // 系统返回键(RootTabPage 在本页 NavDestination.onBackPressed 里 bump tick)。
  private onComposerBackTick(): void {
    if (this.showPrivateComposer) {
      this.requestPrivateClose(this.privateComposerGeneration);
      return;
    }
    if (this.showComposer) {
      this.closeComposer();
    }
  }

  // 续写后发表:走与首页发帖同一条 createTopic 链路。草稿由 ComposerPage 在发表成功后自行删除。
  private async submitResumedTopic(title: string, categoryId: number, raw: string, tags: string[],
    typingMs: number, composerMs: number): Promise<boolean> {
    if (!this.bridge || this.expired || !this.owner?.owns() || !this.showComposer) {
      return false;
    }
    return submitNewTopic(
      this.bridge,
      (message: string, duration: number) => { if (!this.expired) promptToast(this.getUIContext(), message, duration); },
      title, categoryId, raw, tags, typingMs, composerMs,
      (topicId: number) => { if (!this.expired && this.owner?.owns()) this.onOpenTopic(topicId, title); });
  }

  private privateStatus(item: Draft): PrivateDraftStatus {
    return PrivateDraftReceiptStore.read(PrivateDraftReceiptStore.key(this.recoveryUserId, item));
  }

  private matchesPrivateDraft(version: string): boolean {
    const local = this.privateEdit;
    return !!local && this.drafts.some((draft: Draft) => local.matches(this.recoveryUserId, draft) &&
      PrivateDraftReceiptStore.key(this.recoveryUserId, draft) === version);
  }

  private openPrivateComposerForDraft(item: Draft): void {
    const local = PrivateDraftRecovery.open(this.recoveryUserId, item);
    if (!local || local.conflict) {
      this.privateReadFailed = !local;
      this.privateConflict = local;
      this.previewGeneration++;
      this.previewDraft = item;
      return;
    }
    this.startPrivateEditor(item, local);
  }

  private choosePrivateVersion(generation: number, snapshot: string, keepLocal: boolean): void {
    const item = this.currentPreview(generation, snapshot);
    const local = this.privateConflict;
    if (!item || !local || this.deletingDraftKey === item.draftKey || this.sending) return;
    const status = this.privateStatus(item);
    if ((status !== 'ready' && status !== 'checking') || !this.drafts.some((row: Draft) => local.matches(this.recoveryUserId, row)) ||
      !(keepLocal ? local.canRebase && local.save(local.title, local.reply) : local.discard())) {
      promptToast(this.getUIContext(), '草稿已变化或本机存储不可用，请重新打开核对');
      return;
    }
    this.closePreview();
    this.startPrivateEditor(item, local);
  }

  private startPrivateEditor(item: Draft, local: PrivateDraftRecovery): void {
    this.privateComposerGeneration++;
    this.privateEdit = local;
    this.privateDraftDirty = local.hasEdit;
    this.resumePrivateVersion = PrivateDraftReceiptStore.key(this.recoveryUserId, item);
    this.resumePrivateRecipients = item.recipientUsernames?.slice() ?? [];
    this.resumePrivateTitle = local.title;
    this.resumePrivateKey = item.draftKey;
    this.resumePrivateSequence = item.sequence;
    this.resumePrivateText = local.reply;
    AppStorage.setOrCreate(DRAFTS_COMPOSER_VISIBLE_KEY, true);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showPrivateComposer = true;
    });
  }

  private currentPrivateComposer(generation: number): boolean {
    return !this.expired && this.owner?.owns() === true && this.showPrivateComposer &&
      generation === this.privateComposerGeneration;
  }

  private savePrivateEdit(generation: number, title: string, reply: string): boolean {
    const local = this.privateEdit;
    if (!local || !this.currentPrivateComposer(generation) || this.sending) return false;
    this.privateChange++;
    const status = PrivateDraftReceiptStore.read(this.resumePrivateVersion);
    if ((status === 'ready' || status === 'checking') && local.save(title, reply)) {
      this.privateDraftDirty = local.hasEdit;
      this.unsavedTitle = undefined;
      this.unsavedReply = undefined;
      return true;
    }
    if (this.unsavedTitle === undefined) {
      promptToast(this.getUIContext(), '本次修改未保存，可能有其他窗口更新了草稿，请勿直接退出', 3200);
    }
    this.privateDraftDirty = true;
    this.unsavedTitle = title;
    this.unsavedReply = reply;
    return false;
  }

  private requestPrivateClose(generation: number): void {
    if (!this.currentPrivateComposer(generation) || this.sending) return;
    if (!this.privateDraftDirty) {
      this.closePrivateComposer(generation);
      return;
    }
    const change = this.privateChange;
    const local = this.privateEdit;
    if (!local) return;
    const active = (): boolean => this.currentPrivateComposer(generation) && !this.sending && change === this.privateChange;
    this.getUIContext().showAlertDialog({
      title: '保留私信修改？',
      message: this.unsavedTitle === undefined ? '修改已加密保存在本机，论坛草稿没有改变。放弃修改会删除本机版。' :
        '最新修改还未保存。可重试保留在本机，或继续编辑。放弃修改会丢失本次编辑。',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      buttons: [
        { value: '保留在本机', action: () => {
          if (!active()) return;
          const saved = this.unsavedTitle === undefined ? local.current() :
            this.savePrivateEdit(generation, this.unsavedTitle, this.unsavedReply ?? '');
          if (saved) this.closePrivateComposer(generation);
          else promptToast(this.getUIContext(), '本次修改未保存，请先保留正文再退出');
        } },
        { value: '继续编辑', action: () => {} },
        { value: '放弃修改', fontColor: $r('app.color.ld_danger'), action: () => {
          if (!active()) return;
          // 保存失败时只放弃未写入的输入，不能删除上一个可恢复版本或别的窗口的修改。
          if (this.unsavedTitle !== undefined || local.discard()) this.closePrivateComposer(generation);
          else promptToast(this.getUIContext(), '本机草稿已变化或无法删除，请重新核对');
        } }
      ]
    });
  }

  private resetPrivateComposer(): void {
    this.privateComposerGeneration++;
    this.showPrivateComposer = false;
    this.privateDraftDirty = false;
    this.privateEdit = undefined;
    this.unsavedTitle = undefined;
    this.unsavedReply = undefined;
    this.resumePrivateKey = '';
    this.resumePrivateVersion = '';
    this.resumePrivateSequence = 0;
    this.resumePrivateRecipients = [];
    this.resumePrivateTitle = '';
    this.resumePrivateText = '';
  }

  private closePrivateComposer(generation: number): void {
    if (!this.currentPrivateComposer(generation) || this.sending) return;
    this.localEditKeys = PrivateDraftRecovery.keys(this.recoveryUserId);
    this.drafts = this.drafts.slice();
    AppStorage.setOrCreate(DRAFTS_COMPOSER_VISIBLE_KEY, false);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.resetPrivateComposer();
    });
    // 关闭后刷新(草稿可能在浮层里被删过)。
    this.refreshAfterDraftChange();
  }

  private reviewPrivateDraft(generation: number, version: string): void {
    const ticket = PrivateDraftReceiptStore.review(version);
    this.getUIContext().showAlertDialog({
      title: '上次发送结果未确认',
      message: '请先检查私信列表。仅在确认未发送、未提交审核时解除保护。解除后仍需手动发送。',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '已核对，未发送', action: () => {
        if (!this.currentPrivateComposer(generation) || this.sending || !this.matchesPrivateDraft(version)) return;
        if (!PrivateDraftReceiptStore.confirmNotSent(version, ticket)) {
          promptToast(this.getUIContext(), '发送状态已变化或本地存储不可用，请重新核对');
          return;
        }
        this.drafts = this.drafts.slice();
        promptToast(this.getUIContext(), '已解除保护，如需发送请再次点击发送');
      } }
    });
  }

  private async submitResumedPrivateMessage(generation: number, raw: string, typingMs: number, composerMs: number,
    title: string): Promise<boolean> {
    if (!this.bridge || !this.currentPrivateComposer(generation) || this.sending) return false;
    const key = this.resumePrivateKey;
    const sequence = this.resumePrivateSequence;
    const version = this.resumePrivateVersion;
    const local = this.privateEdit;
    if (!local || !version || this.deletingDraftKey === key || !this.matchesPrivateDraft(version) || !local.current()) {
      promptToast(this.getUIContext(), '草稿已变化，请返回列表重新打开');
      return false;
    }
    if (this.unsavedTitle !== undefined || (local.hasEdit && (local.title.trim() !== title || local.reply.trim() !== raw))) {
      promptToast(this.getUIContext(), '本机修改未保存或内容已变化，请先核对再发送');
      return false;
    }
    const status = PrivateDraftReceiptStore.read(version);
    if (status === 'checking') {
      this.reviewPrivateDraft(generation, version);
      return false;
    }
    if (status === 'sent' || status === 'pending' || status === 'busy') {
      promptToast(this.getUIContext(), '私信已提交或正在发送，请勿重复发送');
      return false;
    }
    const recipients = this.resumePrivateRecipients.slice();
    const service = new TopicService(this.bridge);
    if (status !== 'ready' || !PrivateDraftReceiptStore.begin(version)) {
      promptToast(this.getUIContext(), '本地存储不可用，暂时不能发送私信');
      return false;
    }
    this.sending = true;
    try {
      let result: NetworkResult<CreateTopicOutcome> | undefined = undefined;
      try {
        result = await service.createPrivateMessage(recipients, raw, title, typingMs, composerMs);
      } catch (_) { /* 请求已发出但没有回执：保留待核对状态。 */ }
      // 先结算旧账号的记录。页面离开或换号只禁止后续 UI 和删稿，不能丢掉回执。
      const rejected = result !== undefined && PrivateDraftReceiptStore.rejected(result.statusCode);
      PrivateDraftReceiptStore.finish(version, result?.success ? (result.data?.pending ? 'pending' : 'sent') :
        (rejected ? 'rejected' : 'checking'));
      const cleared = result?.success && local.discard();
      if (!this.currentPrivateComposer(generation)) return false;
      this.drafts = this.drafts.slice();
      if (!result?.success) {
        const message = rejected && result ? friendlyFailure(result, { subject: '私信', action: '发送' }) :
          '发送结果未能确认，请先检查私信列表，勿重复发送';
        promptToast(this.getUIContext(), message, 3000);
        return false;
      }
      // 发出或送审即锁定这一版。清理失败不能改写回执，也不能按更新后的序号重删。
      const receipt = result.data?.pending ? '私信已提交，等待审核' : '私信已发送';
      this.privateDraftDirty = false;
      let removed = false;
      try {
        if (cleared && this.service && this.matchesPrivateDraft(version)) {
          const deleted = await this.service.deleteDraft(key, sequence);
          removed = deleted.success && deleted.data === true;
        }
      } catch (error) {
        Log.i(`${LOG_TAG} private message draft cleanup interrupted`);
      }
      if (!this.currentPrivateComposer(generation)) return true;
      if (removed) DraftEventBus.notifyDeleted(key);
      promptToast(this.getUIContext(), removed ? receipt : `${receipt}，草稿未能清理，请勿重复发送`, removed ? 1800 : 3200);
      return true;
    } finally {
      this.sending = false;
    }
  }

  private async loadCategories(): Promise<void> {
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge as JsonNetworkClient, this.isArkWebReady, this.categories.length > 0, LOG_TAG);
    if (loaded && !this.expired && this.owner?.owns()) {
      this.categories = loaded;
    }
  }

  // ==================== 数据加载 ====================

  // silent=true:静默重拉,不驱动下拉刷新转圈。
  // 必须区分,因为 Refresh 的 refreshing 是单向绑定:用户手动下拉时组件自己进刷新态、我们置 false 能收住;
  // 但程序主动置 true 让它转,组件并非自己进的态,再置 false 收不回来 → 转圈停不下来。
  // 关编辑器/返回页面这类后台刷新一律走 silent,列表本就有内容,静默换掉即可。
  private async loadInitial(silent: boolean = false): Promise<void> {
    if (this.expired || !this.owner?.owns()) return;
    if (!this.service || this.loading) {
      if (!this.service) {
        this.message = '正在准备请求环境';
      }
      if (!silent) {
        this.isRefreshing = false;
      }
      return;
    }
    const isFirstLoad: boolean = this.drafts.length === 0;
    this.loading = true;
    // 静默模式不动任何转圈标志:列表保持旧内容直到新数据到位。
    this.isInitialLoading = silent ? this.isInitialLoading : isFirstLoad;
    this.isRefreshing = silent ? this.isRefreshing : !isFirstLoad;
    this.loadFailed = false;

    // 复位放 finally:请求层若是 reject(而非返回失败结果),异常会穿出去,
    // 写在后面的复位就一行都执行不到 → 转圈永远停不下来(关闭续写浮层时最容易撞上:
    // 列表请求与卸载时 fire-and-forget 的草稿保存并发)。
    let result: NetworkResult<DraftPage> | undefined = undefined;
    try {
      result = await this.service.getPage(0);
      if (this.recoveryInit) await this.recoveryInit;
    } catch (error) {
      Log.i(`${LOG_TAG} initial load threw`);
    } finally {
      this.loading = false;
      this.isInitialLoading = false;
      this.isRefreshing = false;
    }

    if (this.expired || !this.owner?.owns()) return;
    if (result === undefined) {
      this.loadFailed = true;
      this.message = '草稿加载失败，请重试';
      return;
    }
    if (!result.success || result.data === undefined) {
      this.loadFailed = true;
      this.message = friendlyFailure(result, { subject: '草稿', action: '加载' });
      Log.i(`${LOG_TAG} initial load failed ${rawFailure(result)}`);
      return;
    }

    if (this.recoveryInit) this.localEditKeys = PrivateDraftRecovery.keys(this.recoveryUserId);
    this.drafts = result.data.drafts;
    this.pageOffset = result.data.nextOffset;
    this.hasMore = result.data.hasMore;
    this.message = '';
    Log.i(`${LOG_TAG} initial loaded count=${this.drafts.length} hasMore=${this.hasMore}`);
  }

  private async loadMore(): Promise<void> {
    if (this.expired || !this.owner?.owns()) return;
    if (!this.service || this.loading || !this.hasMore) {
      return;
    }
    this.loading = true;
    this.isLoadingMore = true;

    // 同 loadInitial:复位放 finally,否则请求层抛异常会把 loading 闸永久卡住,之后再也拉不动。
    let result: NetworkResult<DraftPage> | undefined = undefined;
    try {
      result = await this.service.getPage(this.pageOffset);
    } catch (error) {
      Log.i(`${LOG_TAG} load more threw`);
    } finally {
      this.loading = false;
      this.isLoadingMore = false;
    }

    if (this.expired || !this.owner?.owns()) return;
    if (result === undefined || !result.success || result.data === undefined) {
      return;
    }

    if (result.data.drafts.length === 0) {
      this.hasMore = false;
      return;
    }
    this.drafts = this.drafts.concat(result.data.drafts);
    this.pageOffset = result.data.nextOffset;
    this.hasMore = result.data.hasMore;
  }
}
