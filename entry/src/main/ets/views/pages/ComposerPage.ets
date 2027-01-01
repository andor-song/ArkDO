import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { curves, KeyboardAvoidMode } from '@kit.ArkUI';
import {
  HdsNavigation,
  HdsNavigationTitleMode,
  SystemMaterialParams
} from '@kit.UIDesignKit';
import window from '@ohos.window';
import { inputMethod } from '@kit.IMEKit';
import { Log } from '../../services/logging/Log';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { ComposerClient } from '../../services/network/MediaTransferClient';
import { MAX_PICK_FILES, MAX_PICK_IMAGES, UploadedFile, UploadOutcome, UploadService } from '../../services/upload/UploadService';
import { VideoTranscodeHooks, VideoTranscodePlan } from '../../services/upload/VideoTranscoder';
import { SiteSettingsService, SiteUploadSettings } from '../../services/site/SiteSettingsService';
import { SiteCapabilities } from '../../services/site/SiteCapabilities';
import { LoginGate } from '../../services/session/LoginGate';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { CurrentSite } from '../../services/site/CurrentSite';
import { MarkdownRenderService } from '../../services/content/MarkdownRenderService';
import { EmojiPreviewHtml } from '../../services/content/EmojiPreviewHtml';
import { MarkdownToolbar, ToolbarSpecial } from '../components/MarkdownToolbar';
import { getEmojiUrl } from '../components/EmojiUrlRegistry';
import { TopicCategory } from '../../models/Topic';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { getCategoryColor, getCategoryIcon, getCategoryLogo, getTagColor, getTagIcon, resolveBadgeAssetUrl } from '../components/TopicBadgeUtils';
import { FaIconDefinition, FaIconView } from '../components/FaIcon';
import { TagSuggestion, TopicService } from '../../services/topic/TopicService';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { DraftService, SaveTopicDraftInput } from '../../services/draft/DraftService';
import { DraftEventBus } from '../../services/draft/DraftEventBus';
import { DraftPublishRaceGuard } from '../../services/draft/DraftPublishRaceGuard';
import { DraftTagRef } from '../../models/Draft';
import { DraftRecoveryOwner, DraftRecoveryReadResult, DraftRecoveryStore } from '../../services/draft/DraftRecoveryStore';
import { PostRichContent } from '../components/PostRichContent';
import { applyAction, EditState, MdAction } from '../../utils/markdownInsert';
import { showToast as promptToast, TOAST_SHORT_MS } from '../../common/utils/Toast';
import { SCRIM, SCRIM_STRONG, SHADOW_CARD } from '../../common/theme/Palette';
import {
  adaptiveSystemMaterialEffect,
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { EmojiDeleteResult, EmojiShortcodeEdit } from '../../utils/EmojiShortcodeEdit';

const LOG_TAG: string = '[ArkDO][Composer]';
// 发帖最多可选标签数(对齐站点 max_tags_per_topic)。
const MAX_TAGS: number = 8;
// 自动存草稿防抖:停止输入这么久才真发一次(对齐官方 composer 的「边写边存」节奏)。
const DRAFT_SAVE_DEBOUNCE_MS: number = 2000;
// 编辑区焦点 id:内联挂载时 defaultFocus 不可靠(展开前内联输入条卸载会收键盘),挂载后
// 主动 requestFocus 把键盘弹回来,焦点无缝落到全屏编辑区。
const EDIT_FOCUS_ID: string = 'arkdoComposerInput';
// 标题输入焦点 id(仅发帖模式):发帖从标题写起,键盘首帧就弹给它。
const TITLE_FOCUS_ID: string = 'arkdoComposerTitle';
// 一镜到底共享元素 id:详情页底部输入条(源)与本页主面板(目标)标同一 id,展开时由同一
// animateTo 插值——输入条几何生长铺满全屏(对齐首页搜索的 geometryTransition 手法)。
export const COMPOSER_GEOMETRY_ID: string = 'arkdo-composer-surface';
// 一镜到底转场时长(ms):展开/回落 + 主面板淡入统一用它,详情页的 openFullComposer/
// closeFullComposer 也读它。调试想看慢动作把这个数临时调大(如 1200),看完改回 280。
export const COMPOSER_ANIM_MS: number = 280;
// 全屏编辑器浮层可见态镜像 + 系统返回键信号:浮层内联挂在详情页根 Stack,不进 Navigation 栈,
// 返回键须由详情页所在 NavDestination.onBackPressed 拦截——可见时 bump BACK_TICK,详情页监听后关闭。

// 分类选择器一行的入参(@Builder 单对象约束)。
interface PickerRowParams {
  category: TopicCategory;
  parent: TopicCategory;
  isChild: boolean;
}

// 编辑器两种模式:源码编辑 / 只读预览。切换走同页 animateTo 交叉过渡(不跳路由)。
enum ComposerMode {
  Edit = 'edit',
  Preview = 'preview'
}

// 新主题编辑器跨离页实例共用保存队列；失败快照同时按站点和账号保存在本机。
class ComposerDraftState {
  draftKey: string = '';
  entryKey: string = '';
  sequence: number = 0;
  pending?: SaveTopicDraftInput;
  recovery?: SaveTopicDraftInput;
  recoveryOwner?: DraftRecoveryOwner;
  inFlight: Promise<void> | null = null;
  published: boolean = false;
  publishPending: boolean = false;
  guard: DraftPublishRaceGuard = new DraftPublishRaceGuard();

  // 首页与草稿箱续写入口共用真实 key；发布后的新输入也按同一规则分配独立 key。
  ensureKey(prefix: string): void {
    if (this.draftKey.length === 0) {
      do {
        composerDraftTimestamp = Math.max(Date.now(), composerDraftTimestamp + 1);
        this.draftKey = `new_topic_${composerDraftTimestamp}`;
      } while (composerDraftStates.has(`${prefix}${this.draftKey}`));
    }
    composerDraftStates.set(`${prefix}${this.draftKey}`, this);
  }
}
// states 只按真实服务器 key 定位；entries 只选择某入口当前应恢复的未保存内容。
// 发表中的 state 永不被替换，否则旧清理仍可能删除同 key 的新输入。
const composerDraftStates: Map<string, ComposerDraftState> = new Map();
const composerDraftEntries: Map<string, ComposerDraftState> = new Map();
let composerDraftTimestamp: number = 0;

// 全屏 Markdown 编辑页:TextArea 源码 + 工具栏 + 图片上传 + 编辑/预览「一境到底」切换 + 发送。
// 只产出 markdown 文本经 onSubmit 交回上层提交(复用详情页现有 createReply 链路);
// 图片上传与预览编译各自内聚在本页(TaskPool 编译 Markdown、UploadService 走原会话传图)。
@Component
export struct ComposerPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏:根列自行避让状态栏 + 底部手势条(统一读 ImmersiveWindow 冻结的 inset,
  // 沉浸式全屏下 TYPE_SYSTEM 底部为 0,须用按 TYPE_NAVIGATION_INDICATOR 算的底部 inset)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  bridge: ComposerClient | undefined = undefined;
  isArkWebReady: boolean = false;
  // 预览所需的音视频由页面提供下载委托。
  onResolveMedia: (url: string) => Promise<string> = () => Promise.reject(new Error('媒体下载未接入'));
  // 顶栏标题(回复/发帖)。
  headerTitle: string = '回复';
  placeholder: string = '写下你的回复…';
  // 初始正文(草稿恢复/编辑已发帖时带入)。
  initialText: string = '';
  // 最短字数(回帖 16;发帖可更小)。低于则发送置灰。
  minChars: number = 1;
  // 展开瞬间的键盘高度(vp):由内联输入条经详情页传入,做 keyboardHeight 初值,让首帧就按
  // 「有键盘」布局(工具栏直接在键盘上方),避免从 0 起跳的二次布局跳变(观感「回缩一下」)。
  initialKeyboardHeight: number = 0;
  onBack: () => void = () => {};
  // 正文变化时上抛(回帖模式用):详情页据此暂存未发出的内容并存服务端草稿——
  // 本页一关就卸载,不上抛内容就没了。发帖模式自己存草稿,不需要它。
  onTextChange: (text: string) => void = () => {};
  // 返回 true 表示提交成功(随即返回);false 保留内容供重试。typing/composer 时长对齐官方遥测。
  onSubmit: (raw: string, typingMs: number, composerMs: number) => Promise<boolean> =
    (raw: string, typingMs: number, composerMs: number) => Promise.resolve(false);

  // ===== 发新主题模式 =====
  // true=发新帖(多出标题输入 + 分类选择,走 onSubmitTopic);false=回帖(原样走 onSubmit)。
  // 用开关而非改 onSubmit 签名:回帖没有标题/分类,硬塞进同一个回调会让详情页那条链路凭空
  // 多两个恒为空的参数。
  composeTopic: boolean = false;
  // 全量分类(未筛)。选择器内部走 CategoryIndex 与侧边栏共用筛选/树,不在外部预筛。
  categories: TopicCategory[] = [];
  onSubmitTopic: (title: string, categoryId: number, raw: string, tags: string[], typingMs: number, composerMs: number) => Promise<boolean> =
    (title: string, categoryId: number, raw: string, tags: string[], typingMs: number, composerMs: number) => Promise.resolve(false);

  // ===== 私信模式 =====
  // 私信保留固定的完整收件人名单及可编辑标题，不写入公开主题的草稿队列。
  composePrivateMessage: boolean = false;
  recipientUsernames: string[] = [];
  onPrivateDraftChange: (title: string, raw: string) => void = () => {};
  onSubmitPrivateMessage: (raw: string, typingMs: number, composerMs: number, title: string) => Promise<boolean> =
    () => Promise.resolve(false);

  // ===== 草稿续写(从草稿页点进来时带入) =====
  // 非空=续写该草稿(自动存沿用同一 key/序号);空=新开一篇,首次保存时现生成 new_topic_<ts>。
  initialDraftKey: string = '';
  initialDraftSequence: number = 0;
  initialTitle: string = '';
  initialCategoryId: number = -1;
  initialTags: TagSuggestion[] = [];

  @State private title: string = '';
  // 已选分类 id;-1=未选(发送置灰)。
  @State private categoryId: number = -1;
  // 分类选择器(底部弹窗)开关。
  @State private categoryPickerVisible: boolean = false;
  // 树形选择器里当前展开的父版块 id;-1=全收起。单展开,与侧边栏手感一致。
  @State private expandedParentId: number = -1;
  // 底部浮层向下拖拽位移(vp);自绘浮层没有 bindSheet 的下拉关闭,靠这个跟手 + 松手判阈值。
  // 同时只开一个浮层,故两个面板共用此值。
  @State private sheetDragY: number = 0;

  // 选中分类的前导图标三件套,存 @State 直接驱动 chip 渲染。
  // 图标不用 FaIconView 而是内联 Image:FaIconView 是自定义组件、icon 是普通属性,chip 里复用同一
  // 实例时普通属性不随父级更新(只有 @Prop/@Link 才同步),换分类图标刷不上屏。内置 Image 直接读
  // @State 字符串则可靠重绘。selCatIconPath 空=无图标,退到 logo→兜底色点。
  @State private selCatIconPath: string = '';
  @State private selCatLogo: string = '';
  @State private selCatColor: string = '#999999';

  // 已选标签(发帖必选≥1)。标签隶属分类:换分类后清空重选。
  @State private selectedTags: TagSuggestion[] = [];
  // 标签选择器(底部弹窗)开关 + 搜索词 + 联想结果 + 加载态。
  @State private tagPickerVisible: boolean = false;
  @State private tagQuery: string = '';
  @State private tagResults: TagSuggestion[] = [];
  @State private tagLoading: boolean = false;
  // 联想请求防抖计时器句柄;输入停顿后才发一次,避免逐字打字狂发请求。
  private tagDebounceTimer: number = -1;
  // 本轮联想请求的序号:异步返回乱序时只认最后一发,防旧结果盖新结果。
  private tagQuerySeq: number = 0;

  // ===== 自动存草稿运行态 =====
  private draftService?: DraftService = undefined;
  // 当前草稿 key/序号。key 首次保存时惰性生成(new_topic_<ts>),续写时用带入的。
  private draftKey: string = '';
  private draftSequence: number = 0;
  private draftDebounceTimer: number = -1;
  // 有未落盘的改动。关闭时据此决定要不要补存一次。
  private draftDirty: boolean = false;
  // 一次只允许一个保存在途,避免并发把 sequence 写乱。
  private draftSaving: boolean = false;
  // 这里**不再**自己记「服务端有没有这条草稿」(原来是 draftPersisted)。它只在保存请求成功回包
  // 时置真,而某次保存被我们自己的 15s 超时判死、服务端却写成了的那种行它看不见 —— 于是删除会被
  // 本地判据跳过,草稿箱留下一条内容等于已发主题的僵尸。现在删除先问服务端现状,角标也按
  // 「真的删掉了一行」递减,这份记账没有读者。
  // 发表成功后置真:阻止收尾的补存把已删的草稿又写回来。
  private draftPublished: boolean = false;
  private composerActive: boolean = false;
  // 发表与草稿保存的时序判定(与 TopicDetailPage 同一个坑:POST /drafts 在途 ∩ 用户点发送)。
  private draftRaceGuard: DraftPublishRaceGuard = new DraftPublishRaceGuard();
  // 在途的那次草稿保存。发表成功后先把它收干,删除才可能命中最新序号。
  private draftSaveInFlight: Promise<void> | null = null;
  private draftOwnerEpoch: number = -1;
  private draftOwnerSession: number = -1;
  private sharedDraftState?: ComposerDraftState;
  @Prop draftOwnerUserId: number = 0;
  private localDraftWarningShown: boolean = false;
  @State private localDraftReadFailed: boolean = false;

  @State private text: string = '';
  @State private mode: ComposerMode = ComposerMode.Edit;
  @State private previewHtml: string = '';
  @State private isPreviewLoading: boolean = false;
  @State private isSubmitting: boolean = false;
  @State private isUploading: boolean = false;
  // 上传进度:本批总个数 / 已完成个数,驱动上传中浮层的「上传中 x/N」。
  @State private uploadTotal: number = 0;
  @State private uploadDone: number = 0;
  // 浮层文案里的名词(图片/文件/视频),按本批传的是什么变。
  @State private uploadLabel: string = '图片';
  // 视频压缩进度:-1=没在压;0~100=百分比。压缩可能几十秒,必须给真进度和取消口子。
  @State private compressPercent: number = -1;
  // 第几遍压(超了会降档重来)。>1 时显示出来,否则进度条倒回 0 会像是卡住了。
  @State private compressPass: number = 1;
  // 附件按钮是否显示:站点允许至少一个非图片扩展名才有意义。设置拉回来前先按 false,
  // 避免闪现一个点开发现空空如也的选择器。
  @State private canUploadAttachment: boolean = false;
  // 编辑内容区透明度:编辑↔预览切换时做交叉淡入(配合 animateTo)。
  @State private contentOpacity: number = 1;
  // 当前键盘高度(vp);0=键盘收起。窗口常驻全屏,不能用 RESIZE(避让区与 expandSafeArea 打架、
  // 工具栏被键盘盖住),改手动监听 avoidAreaChange 把底部按键盘高度上移(同 CommentInputBar)。
  @State private keyboardHeight: number = 0;
  private winClass?: window.Window = undefined;
  // 绑定 this 便于 off 注销。键盘避让区变化即键盘高度(本项目已验证有效)。
  private onAvoidAreaChange: (data: window.AvoidAreaOptions) => void = (data: window.AvoidAreaOptions) => {
    if (data.type === window.AvoidAreaType.TYPE_KEYBOARD) {
      const height: number = this.getUIContext().px2vp(data.area.bottomRect.height);
      // 用系统输入法面板同款弹簧曲线驱动上移,与键盘逐帧同步(不挂 .animation 于图标父容器)。
      this.getUIContext().animateTo({ curve: curves.interpolatingSpring(0, 1, 342, 38) }, () => {
        this.keyboardHeight = height;
      });
    }
  };

  // 当前选区(不驱动 UI,故非 @State);onTextSelectionChange 实时更新,工具栏插入据此包裹/定位。
  private selStart: number = 0;
  private selEnd: number = 0;
  private textController: TextAreaController = new TextAreaController();
  private previewSeq: number = 0;
  private mdService: MarkdownRenderService = new MarkdownRenderService();
  private uploadService?: UploadService;
  // 遥测:入页时刻 / 首次输入时刻。
  private appearTimeMs: number = 0;
  private firstTypeTimeMs: number = 0;
  // $$ 可能先于 onChange 回写 @State。单独记住预填或上次已同步的值，跨预览重挂保留。
  private lastTitle: string = '';
  private lastText: string = '';

  private audienceExpired: boolean = false;
  private unsubscribeAudience?: () => void;

  aboutToAppear(): void {
    if (this.bridge?.bindAudience) this.bridge = this.bridge.bindAudience() as ComposerClient;
    this.unsubscribeAudience = this.bridge?.watchAudience?.(() => {
      if (this.audienceExpired) return;
      this.audienceExpired = true;
      this.composerActive = false;
      this.previewHtml = '';
      this.recipientUsernames = [];
      this.initialText = '';
      this.initialTitle = '';
      this.tagQuerySeq++;
      this.previewSeq++;
      this.text = '';
      this.title = '';
      this.lastText = '';
      this.lastTitle = '';
      this.selectedTags = [];
      this.onBack();
    });
    this.composerActive = true;
    this.draftOwnerEpoch = CurrentSite.epoch;
    this.draftOwnerSession = SessionEventBus.getCurrentVersion();
    this.appearTimeMs = Date.now();
    this.text = this.initialText;
    this.lastText = this.text;
    // 首帧就按「有键盘」布局:用展开瞬间传入的键盘高度做初值,工具栏直接落在键盘上方,
    // 不再从 0 起跳后被 avoidAreaChange 二次上移(消除「回缩一下」)。
    this.keyboardHeight = this.initialKeyboardHeight;
    if (this.bridge) {
      // context 给「选文件」的 DocumentViewPicker 用(选图/选视频走相册,不需要它)。
      this.uploadService = new UploadService(this.bridge, this.getUIContext().getHostContext() as common.Context);
      this.draftService = new DraftService(this.bridge);
      this.loadUploadSettings();
    }
    // 带入正文里若有 upload:// 短码(草稿续写/编辑旧帖的老图片),挂载即后台解析真实直链。
    // 不 await:用户此刻多半在打字,等他点预览时映射早已就绪,省掉点预览那一下的网络等待
    // (经 ArkWeb 桥的请求实测可达数秒)。解析失败无害,预览时还会再试一次。
    if (this.initialText.length > 0 && this.uploadService) {
      this.uploadService.prefetchShortUrls(this.initialText);
    }
    // 草稿续写:把带入的标题/分类/标签灌进 @State,并沿用原草稿的 key/序号继续自动存。
    if (this.composePrivateMessage) {
      this.title = this.initialTitle;
      this.lastTitle = this.title;
    } else if (this.composeTopic) {
      this.title = this.initialTitle;
      this.categoryId = this.initialCategoryId;
      this.selectedTags = this.initialTags.slice();
      this.draftKey = this.initialDraftKey;
      this.draftSequence = this.initialDraftSequence;
      this.bindDraftState();
      if (this.categoryId >= 0) {
        this.refreshSelectedCategoryVisual();
      }
    }
    // 关掉系统整页避让,自己按键盘高度上移底部工具栏(内容区随之收缩),背后不整页跳动。
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.NONE);
    window.getLastWindow(this.getUIContext().getHostContext() as common.Context).then((win: window.Window) => {
      if (!this.composerActive) return;
      win.on('avoidAreaChange', this.onAvoidAreaChange);
      this.winClass = win;
    }).catch(() => {
      // 拿不到 window 时退化为不上移(工具栏仍在底部),不影响编辑本身。
    });
    // 焦点抓取不在这里做:aboutToAppear 时 TextArea 尚未挂载,requestFocus 会落空、键盘先收后弹
    // (出现"收起键盘"的多余动作)。改到编辑区 TextArea 的 onAppear 里挂载即抢焦点,让焦点从
    // 内联输入条无缝转到全屏编辑区,输入法会话不断开、键盘全程不收。
  }

  aboutToDisappear(): void {
    this.unsubscribeAudience?.();
    this.unsubscribeAudience = undefined;
    this.composerActive = false;
    this.tagQuerySeq++;
    this.previewSeq++;
    this.mdService.detach();
    // 卸载时清掉未触发的防抖计时器,免得回调在页面已销毁后触碰 @State。
    if (this.tagDebounceTimer !== -1) {
      clearTimeout(this.tagDebounceTimer);
      this.tagDebounceTimer = -1;
    }
    // 关闭时补存一次:防抖还没到点就被关掉的话,这一下把内容兜住(「点左上角内容没了」的根治点)。
    // 已发表则不补(草稿刚被删,补存会把它又写回来)。请求不 await——页面这就销毁了,发出去即可。
    if (this.draftDebounceTimer !== -1) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = -1;
    }
    if (this.composeTopic && this.draftDirty && !this.draftPublished) {
      this.saveDraftNow();
    }
    // 关闭前主动收键盘:否则键盘残留 + 还原 OFFSET 会把背后详情页整页顶起(实测"整个页面往上跑")。
    try {
      inputMethod.getController().stopInputSession();
    } catch (err) {
      // 收键盘失败不影响关闭。
    }
    if (this.winClass) {
      try {
        this.winClass.off('avoidAreaChange', this.onAvoidAreaChange);
      } catch (error) {
        // 窗口已销毁时也要还原避让模式。
      }
      this.winClass = undefined;
    }
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.OFFSET);
  }

  private trimmedLength(): number {
    return this.text.trim().length;
  }

  private canSubmit(): boolean {
    if (this.localDraftReadFailed || this.isSubmitting || this.isUploading || this.draftPublished || this.trimmedLength() < this.minChars) {
      return false;
    }
    // 发帖还得有标题、选了分类、至少一个标签。标题的长度下限不在本地猜(站点 min_topic_title_length
    // 未知,猜严了会误伤合法标题),只拦空;真不够长由服务端报错原文告知。
    // 私信:收件人是发起方带入的固定值,只需正文够长,无标题/分类/标签门槛。
    if (this.composeTopic) {
      return this.title.trim().length > 0 && this.categoryId >= 0 && this.selectedTags.length > 0;
    }
    return true;
  }

  // 发送按钮置灰时点它:说清楚缺什么,而不是毫无反应。
  private explainBlockedSubmit(): void {
    if (this.localDraftReadFailed) {
      this.showToast('请先重新读取本机草稿，原始内容已保留');
      return;
    }
    if (this.composeTopic && this.title.trim().length === 0) {
      this.showToast('还没写标题');
      return;
    }
    if (this.composeTopic && this.categoryId < 0) {
      this.showToast('还没选分类');
      return;
    }
    if (this.composeTopic && this.selectedTags.length === 0) {
      this.showToast('至少选一个标签');
      return;
    }
    if (this.trimmedLength() < this.minChars) {
      this.showToast(`至少还需 ${this.minChars - this.trimmedLength()} 个字`);
    }
  }

  private selectedCategoryName(): string {
    const hit: TopicCategory | undefined = this.categories.find((c: TopicCategory) => c.id === this.categoryId);
    return hit ? hit.name : '选择分类';
  }

  // 选中分类变化后,把前导图标三件套算好写进 @State(与选择器/侧边栏同一套 TopicBadgeUtils)。
  // 走 @State 而非 chip 里方法调用:见 selCatIcon 字段处注释(方法调用藏依赖,图标不更新)。
  private refreshSelectedCategoryVisual(): void {
    const cat: TopicCategory | undefined = this.categories.find((c: TopicCategory) => c.id === this.categoryId);
    if (!cat) {
      this.selCatIconPath = '';
      this.selCatLogo = '';
      this.selCatColor = '#999999';
      return;
    }
    const parent: TopicCategory | undefined = cat.parentCategoryId !== undefined
      ? this.categories.find((c: TopicCategory) => c.id === cat.parentCategoryId)
      : undefined;
    const icon: FaIconDefinition | undefined = getCategoryIcon(cat, parent);
    this.selCatIconPath = icon ? icon.rawfilePath : '';
    this.selCatLogo = getCategoryLogo(cat, parent);
    this.selCatColor = getCategoryColor(cat);
  }

  private isTagSelected(id: number): boolean {
    return this.selectedTags.some((t: TagSuggestion) => t.id === id);
  }

  // ==================== 自动存草稿 ====================
  // 对齐官方 composer:边写边存,关闭不提示也不丢;下次从「我的草稿」点回来继续写。

  // 内容有实质东西才值得存,免得开一下就关也留一条空草稿。
  private draftHasContent(): boolean {
    return this.title.trim().length > 0 || this.text.trim().length > 0;
  }

  // 任一可存字段变化时调用:标脏 + 防抖排一次保存(停止输入 DRAFT_SAVE_DEBOUNCE_MS 后才真发)。
  private scheduleDraftSave(): void {
    if (this.localDraftReadFailed || !this.composeTopic || this.draftPublished || !this.isDraftOwnerCurrent()) {
      return;
    }
    this.draftDirty = true;
    if (this.sharedDraftState) {
      const owner = this.sharedDraftState.recoveryOwner;
      if (this.draftHasContent()) {
        const snapshot = this.captureDraftInput();
        this.sharedDraftState.recovery = snapshot;
        if (owner && !DraftRecoveryStore.save(owner, snapshot) && !this.localDraftWarningShown) {
          this.localDraftWarningShown = true;
          promptToast(this.getUIContext(), '本机草稿保存失败，请先保留编辑器中的内容', TOAST_SHORT_MS);
        }
      } else {
        const previous = this.sharedDraftState.recovery;
        if (owner && previous) DraftRecoveryStore.clear(owner, previous);
        this.sharedDraftState.recovery = undefined;
        this.sharedDraftState.pending = undefined;
      }
    }
    if (this.draftDebounceTimer !== -1) {
      clearTimeout(this.draftDebounceTimer);
    }
    if (this.draftHasContent() && !this.sharedDraftState?.publishPending) {
      // 用户又改了内容:那是还没发出去的另一个草稿,恢复保存能力(submit 起点会抑制)。
      this.draftRaceGuard.noteUserEdit();
    }
    this.draftDebounceTimer = setTimeout(() => {
      this.draftDebounceTimer = -1;
      this.saveDraftNow();
    }, DRAFT_SAVE_DEBOUNCE_MS);
  }

  private bindDraftState(): void {
    const recoverySlot: string = this.initialDraftKey || 'new_topic_recovery_slot';
    const prefix: string = `${this.draftOwnerEpoch}:${this.draftOwnerSession}:${this.draftOwnerUserId}:`;
    const key: string = `${prefix}${recoverySlot}`;
    let state: ComposerDraftState | undefined = composerDraftEntries.get(key);
    if (state === undefined) {
      // 新内容先恢复；它保存成功后，较早的失败发布仍能从原入口恢复，不能被新槽覆盖丢失。
      composerDraftStates.forEach((candidate: ComposerDraftState) => {
        if (candidate.entryKey === key && candidate.recovery !== undefined &&
          !candidate.publishPending && !candidate.published) state = candidate;
      });
      if (state === undefined && this.initialDraftKey.length > 0) state = composerDraftStates.get(key);
    }
    const needsSeparateKey: boolean = state !== undefined && (state.publishPending || state.published);
    if (state === undefined || needsSeparateKey || (this.initialDraftKey.length === 0 &&
      !state.recovery && !state.inFlight)) {
      state = new ComposerDraftState();
      state.entryKey = key;
      // 任何入口在发布/清理期间重新编辑都使用新服务器 key，旧 DELETE 只能命中旧草稿。
      state.draftKey = needsSeparateKey ? '' : this.draftKey;
      state.sequence = needsSeparateKey ? 0 : this.draftSequence;
      if (state.draftKey.length > 0) composerDraftStates.set(`${prefix}${state.draftKey}`, state);
    }
    composerDraftEntries.set(key, state);
    if (this.initialDraftKey.length > 0 && state.draftKey === this.initialDraftKey &&
      !state.inFlight && !state.pending && !state.recovery) {
      state.sequence = Math.max(state.sequence, this.draftSequence);
    }
    this.sharedDraftState = state;
    this.draftRaceGuard = state.guard;
    const owner: DraftRecoveryOwner = { baseUrl: AppConstants.BASE_URL, userId: this.draftOwnerUserId, draftKey: recoverySlot };
    if (!state.recoveryOwner) state.recoveryOwner = owner;
    const recovery: DraftRecoveryReadResult | undefined = !state.recovery && !needsSeparateKey
      ? DraftRecoveryStore.readStatus(owner) : undefined;
    this.localDraftReadFailed = recovery?.status === 'unavailable';
    const recovered: SaveTopicDraftInput | undefined = recovery?.record?.input;
    if (recovered) {
      state.draftKey = recovered.draftKey;
      state.sequence = recovered.sequence;
      composerDraftStates.set(`${prefix}${state.draftKey}`, state);
      state.recovery = recovered;
    }
    this.draftKey = state.draftKey;
    this.draftSequence = state.sequence;
    const saved: SaveTopicDraftInput | undefined = state.publishPending ? undefined : state.recovery;
    if (saved !== undefined) {
      this.title = saved.title;
      this.text = saved.reply;
      this.categoryId = saved.categoryId;
      this.selectedTags = saved.tags.map((tag: DraftTagRef): TagSuggestion =>
        ({ id: tag.id, name: tag.name, text: tag.name, count: 0 }));
      this.draftDirty = true;
    }
    // 首次挂载和读取失败后重试都以实际恢复出的内容为准，不改变恢复快照的脏标记。
    this.lastTitle = this.title;
    this.lastText = this.text;
  }

  private retryDraftRecovery(): void {
    if (!this.composerActive || !this.composeTopic || !this.localDraftReadFailed || !this.isDraftOwnerCurrent()) return;
    DraftRecoveryStore.init(this.getUIContext().getHostContext() as common.Context);
    this.bindDraftState();
    if (!this.localDraftReadFailed && this.categoryId >= 0) this.refreshSelectedCategoryVisual();
  }

  private isDraftOwnerCurrent(): boolean {
    return !this.audienceExpired && this.bridge?.audienceCurrent?.() !== false && CurrentSite.isCurrentEpoch(this.draftOwnerEpoch) &&
      SessionEventBus.getCurrentVersion() === this.draftOwnerSession &&
      this.sharedDraftState?.recoveryOwner?.userId === this.draftOwnerUserId;
  }

  private captureDraftInput(): SaveTopicDraftInput {
    const state: ComposerDraftState = this.sharedDraftState!;
    state.ensureKey(`${this.draftOwnerEpoch}:${this.draftOwnerSession}:${this.draftOwnerUserId}:`);
    this.draftKey = state.draftKey;
    return {
      draftKey: state.draftKey,
      sequence: state.sequence,
      title: this.title.trim(),
      categoryId: this.categoryId,
      tags: this.selectedTags.map((tag: TagSuggestion): DraftTagRef => ({ id: tag.id, name: tag.name })),
      reply: this.text,
      composerTimeMs: this.appearTimeMs > 0 ? Date.now() - this.appearTimeMs : 0,
      typingTimeMs: this.firstTypeTimeMs > 0 ? Date.now() - this.firstTypeTimeMs : 0
    };
  }

  private saveDraftNow(): Promise<void> {
    const state: ComposerDraftState | undefined = this.sharedDraftState;
    if (this.localDraftReadFailed || !this.draftService || !this.composeTopic || !state || state.published ||
      !this.isDraftOwnerCurrent() || !this.draftHasContent()) {
      return Promise.resolve();
    }
    // 先拍完整快照再排队；关闭时不得因为前一笔正在保存而吞掉这次输入。
    const snapshot: SaveTopicDraftInput = this.captureDraftInput();
    state.recovery = snapshot;
    if (state.recoveryOwner) DraftRecoveryStore.save(state.recoveryOwner, snapshot);
    if (state.guard.isSuppressed()) return state.inFlight ?? Promise.resolve();
    state.pending = snapshot;
    this.draftDirty = false;
    if (state.inFlight !== null) return state.inFlight;
    const pending: Promise<void> = this.drainDraftSaves(state).finally(() => {
      if (state.inFlight === pending) state.inFlight = null;
      if (this.draftSaveInFlight === pending) this.draftSaveInFlight = null;
      if (!state.recovery && !state.pending && !state.publishPending) {
        composerDraftEntries.forEach((entry: ComposerDraftState, key: string) => {
          if (entry === state) composerDraftEntries.delete(key);
        });
      }
    });
    state.inFlight = pending;
    this.draftSaveInFlight = pending;
    return pending;
  }

  private async drainDraftSaves(state: ComposerDraftState): Promise<void> {
    while (state.pending !== undefined && this.isDraftOwnerCurrent() &&
      !state.published && !state.guard.isSuppressed()) {
      const input: SaveTopicDraftInput = state.pending;
      state.pending = undefined;
      input.sequence = state.sequence;
      this.draftSaving = true;
      let result: NetworkResult<number>;
      try {
        result = await this.draftService!.saveTopicDraft(input);
      } catch (_) {
        this.draftDirty = true;
        this.draftSaving = false;
        return; // 保留最新恢复快照，下次显式保存再试，不能无限重试。
      }
      this.draftSaving = false;
      if (!this.isDraftOwnerCurrent()) return;
      if (!result.success || result.data === undefined) {
        this.draftDirty = true;
        return;
      }
      state.sequence = result.data;
      this.draftSequence = result.data;
      // 旧保存只能释放自己的快照，不能抹掉另一实例刚输入/排队的内容。
      if (state.recovery === input && !state.publishPending) {
        state.recovery = undefined;
        if (state.recoveryOwner) DraftRecoveryStore.clear(state.recoveryOwner, input);
      }
    }
  }

  // 只清除提交时的快照。后续输入可能尚未成功落盘，内容以本次编辑器最后接受的快照为准。
  private finishPublishedRecovery(state: ComposerDraftState, sent: SaveTopicDraftInput): ComposerDraftState | undefined {
    const owner = state.recoveryOwner;
    if (!owner || !DraftRecoveryStore.clear(owner, sent)) return undefined;
    const latest = state.recovery;
    if (!latest || latest === sent || !this.isDraftOwnerCurrent()) return undefined;
    // 改回已发表内容不算新草稿，忽略输入时长和保存序号的变化。
    if (latest.title === sent.title && latest.reply === sent.reply && latest.categoryId === sent.categoryId &&
      JSON.stringify(latest.tags) === JSON.stringify(sent.tags)) return undefined;

    // 不抢占另一编辑器的恢复槽。旧 key 仍归 DELETE，新草稿只保存在本机。
    const entry = composerDraftEntries.get(state.entryKey);
    if (entry && entry !== state) return undefined;
    const saved = DraftRecoveryStore.readStatus(owner);
    if (saved.status === 'unavailable' || (saved.record && saved.record.input.draftKey !== sent.draftKey)) return undefined;
    const next = new ComposerDraftState();
    next.entryKey = state.entryKey;
    next.recoveryOwner = owner;
    next.ensureKey(`${this.draftOwnerEpoch}:${this.draftOwnerSession}:${this.draftOwnerUserId}:`);
    latest.draftKey = next.draftKey;
    latest.sequence = 0;
    next.recovery = latest;
    DraftRecoveryStore.save(owner, latest);
    return next;
  }

  // 发表成功后删掉对应草稿,否则已发出的帖子还会在草稿列表里挂着。
  private async deleteDraftAfterPublish(submitted?: SaveTopicDraftInput): Promise<void> {
    this.draftPublished = true;
    const state: ComposerDraftState | undefined = this.sharedDraftState;
    if (state !== undefined) {
      const sent = submitted ?? state.recovery;
      const next = sent ? this.finishPublishedRecovery(state, sent) : undefined;
      state.published = true;
      state.publishPending = false;
      state.pending = undefined;
      state.recovery = undefined;
      composerDraftEntries.forEach((entry: ComposerDraftState, key: string) => {
        if (entry !== state) return;
        if (next) composerDraftEntries.set(key, next);
        else composerDraftEntries.delete(key);
      });
    }
    if (this.draftDebounceTimer !== -1) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = -1;
    }
    // 先把在途的那次保存收干:不等就会出现真机日志里那种次序 —— DELETE 拿旧序号先走
    // (Discourse 对不匹配序号静默 no-op 却回 OK),POST /drafts 后落地,草稿箱留下已发布的内容。
    const pending: Promise<void> | null = state?.inFlight ?? this.draftSaveInFlight;
    if (pending !== null) {
      this.draftSaveInFlight = null;
      try {
        await pending;
      } catch (err) {
        // 草稿是兜底能力,收尾失败不拖累发表。
      }
    }
    if (!this.draftService || this.draftKey.length === 0 || !this.isDraftOwnerCurrent()) {
      return;
    }
    // 先问服务端现状、再按权威序号删:本地这个序号可能因为一次「被我们 15s 超时判死、服务端
    // 却写成了」的保存而过期,拿过期序号直接删会**静默落空**却回 OK(见 DraftService 那段注释)。
    // 现状说没有行就连 DELETE 都不发。
    const result: NetworkResult<boolean> = await this.draftService.deleteDraftByServerState(this.draftKey);
    if (result.success && this.isDraftOwnerCurrent()) {
      const deletedRow: boolean = result.data === true;
      this.draftSequence = 0;
      if (deletedRow) {
        DraftEventBus.notifyDeleted(this.draftKey);
        Log.i(`${LOG_TAG} draft deleted after publish key=${this.draftKey}`);
      }
    }
  }

  // 打开标签选择器:清空搜索词,立刻拉一遍热门标签(q 为空)。
  private openTagPicker(): void {
    this.tagQuery = '';
    this.tagResults = [];
    this.sheetDragY = 0;
    this.tagPickerVisible = true;
    this.fetchTags('');
  }

  // 搜索词变化:防抖 250ms 再查(输入停顿才发一次,避免逐字狂发)。
  private onTagQueryChanged(value: string): void {
    if (this.tagDebounceTimer !== -1) {
      clearTimeout(this.tagDebounceTimer);
    }
    this.tagDebounceTimer = setTimeout(() => {
      this.tagDebounceTimer = -1;
      this.fetchTags(value.trim());
    }, 250);
  }

  private async fetchTags(query: string): Promise<void> {
    if (!this.bridge || this.categoryId < 0) {
      return;
    }
    const seq: number = ++this.tagQuerySeq;
    this.tagLoading = true;
    const selectedIds: number[] = this.selectedTags.map((t: TagSuggestion) => t.id);
    const result: NetworkResult<TagSuggestion[]> = await new TopicService(this.bridge)
      .searchTags(this.categoryId, query, selectedIds);
    // 只认最后一发:防慢请求的旧结果盖掉新结果。
    if (seq !== this.tagQuerySeq) {
      return;
    }
    this.tagLoading = false;
    this.tagResults = result.success && result.data ? result.data : [];
  }

  // 选/取消一个标签。选中后重查(带上新 selected_tag_ids,把已选项从联想里排除并 refine)。
  private toggleTag(tag: TagSuggestion): void {
    if (this.isTagSelected(tag.id)) {
      this.selectedTags = this.selectedTags.filter((t: TagSuggestion) => t.id !== tag.id);
    } else {
      // 已达上限:不再加,提示。取消已选不受限,故只在新增分支拦。
      if (this.selectedTags.length >= MAX_TAGS) {
        this.showToast(`最多选 ${MAX_TAGS} 个标签`);
        return;
      }
      this.selectedTags = this.selectedTags.concat(tag);
    }
    this.scheduleDraftSave();
    this.fetchTags(this.tagQuery.trim());
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message, TOAST_SHORT_MS);
  }

  // 回复/编辑在提交期间仍可输入，不能用 isSubmitting 屏蔽后续编辑。
  private canApplyEditorChange(): boolean {
    if (!this.composerActive || this.localDraftReadFailed || this.draftPublished) return false;
    return this.composeTopic ? this.isDraftOwnerCurrent() :
      CurrentSite.isCurrentEpoch(this.draftOwnerEpoch) && SessionEventBus.getCurrentVersion() === this.draftOwnerSession;
  }

  // 同值不重复通知，但工具仍可调整选区；只有拒绝编辑时返回 false。
  private applyEditorChange(value: string, source: 'title' | 'body' | 'tool'): boolean {
    if (!this.canApplyEditorChange()) return false;
    const isTitle: boolean = source === 'title';
    if (value === (isTitle ? this.lastTitle : this.lastText)) return true;
    if (isTitle) {
      this.lastTitle = value;
      if (this.title !== value) this.title = value;
    } else {
      this.lastText = value;
      if (this.text !== value) this.text = value;
    }
    if (source !== 'tool' && this.firstTypeTimeMs === 0 && value.length > 0) {
      this.firstTypeTimeMs = Date.now();
    }
    if (!isTitle) this.onTextChange(value);
    if (this.composePrivateMessage) this.onPrivateDraftChange(this.title, this.text);
    this.scheduleDraftSave();
    return true;
  }

  // 应用一次工具栏格式动作:纯函数算出新文本与选区,回写并把光标/选区还原到期望位置。
  private applyToolbarAction(action: MdAction): void {
    const current: EditState = { text: this.text, selectionStart: this.selStart, selectionEnd: this.selEnd };
    const next: EditState = applyAction(current, action);
    if (!this.applyEditorChange(next.text, 'tool')) return;
    this.selStart = next.selectionStart;
    this.selEnd = next.selectionEnd;
    // 下一帧再定位(等 TextArea 收到新文本),避免旧长度下 setTextSelection 越界。
    setTimeout(() => {
      if (this.canApplyEditorChange()) this.textController.setTextSelection(next.selectionStart, next.selectionEnd);
    }, 0);
  }

  /**
   * 把裸 HTML 片段垫成一个独立的 markdown 块:前后各保证有一个空行,**但只补缺的部分**。
   *
   * 空行是必须的:预览用的 markdown-it 开着 breaks:true,片段前没空行时 <video> 会被当作
   * 行内 HTML,标签之间的换行统统变成 <br> 塞进标签内部,播放器就解析不出来了。
   *
   * 但无脑写死 `\n\n…\n\n` 会在光标本来就已经空了一行的地方再堆两行,正文里凭空多出
   * 大片空白 —— 所以这里按上下文实际缺多少补多少。
   */
  private padAsBlock(snippet: string): string {
    const head: string = this.text.substring(0, this.selStart);
    const tail: string = this.text.substring(this.selEnd);
    return `${ComposerPage.gapBefore(head)}${snippet}${ComposerPage.gapAfter(tail)}`;
  }

  // 片段之前还差几个换行才能凑出一个空行。开头即插入点时不需要垫。
  private static gapBefore(head: string): string {
    if (head.length === 0) {
      return '';
    }
    if (head.endsWith('\n\n')) {
      return '';
    }
    return head.endsWith('\n') ? '\n' : '\n\n';
  }

  // 片段之后同理。末尾即插入点时不需要垫(文末天然终结这个块)。
  private static gapAfter(tail: string): string {
    if (tail.length === 0) {
      return '';
    }
    if (tail.startsWith('\n\n')) {
      return '';
    }
    return tail.startsWith('\n') ? '\n' : '\n\n';
  }

  // 上传中浮层的一行字。压缩阶段优先(它才是耗时的那段),否则显示上传进度。
  private overlayLabel(): string {
    if (this.compressPercent >= 0) {
      const round: string = this.compressPass > 1 ? `（第 ${this.compressPass} 遍）` : '';
      return `视频压缩中${round} ${Math.round(this.compressPercent)}%`;
    }
    if (this.uploadTotal > 1) {
      return `${this.uploadLabel}上传中 ${this.uploadDone}/${this.uploadTotal}`;
    }
    return `${this.uploadLabel}上传中…`;
  }

  // 拉一次站点上传设置,决定附件按钮显不显示。失败时 SiteSettingsService 回落到 Discourse
  // 出厂默认(纯图片白名单),附件按钮自然不出现,与「这个站没开附件」的表现一致。
  private async loadUploadSettings(): Promise<void> {
    if (!this.bridge) {
      return;
    }
    const settings: SiteUploadSettings = await SiteSettingsService.load(this.bridge);
    this.canUploadAttachment = UploadService.nonImageExtensions(settings).length > 0;
  }

  // 工具栏上传类按钮的统一入口。三条路的差别只在「选什么」和「插什么」,
  // 选取→逐个上传→插入正文的骨架是同一套,见 runUploadBatch。
  private handleUpload(kind: ToolbarSpecial): void {
    switch (kind) {
      case ToolbarSpecial.Image:
        this.pickAndUploadImages();
        break;
      case ToolbarSpecial.Attachment:
        this.pickAndUploadAttachments();
        break;
      case ToolbarSpecial.Media:
        this.pickAndUploadMedia();
        break;
      default:
        break;
    }
  }

  private async pickAndUploadImages(): Promise<void> {
    const service: UploadService | undefined = this.uploadService;
    if (!service || this.isUploading) {
      return;
    }
    const uris: string[] = await service.pickImages(MAX_PICK_IMAGES);
    await this.runUploadBatch(uris, '图片',
      (uri: string): Promise<UploadOutcome> => service.uploadImageUri(uri),
      (file: UploadedFile): string => `\n${UploadService.buildImageMarkdown(file)}\n`);
  }

  private async pickAndUploadAttachments(): Promise<void> {
    const service: UploadService | undefined = this.uploadService;
    if (!service || this.isUploading) {
      return;
    }
    // 等级门前置:Discourse 对非 TL1+ 的附件数上限是 newuser_max_attachments(默认 0),
    // 拦在这里免得用户传完整个文件才在发帖时吃 422。等级未知时放行,由服务端裁决。
    const settings: SiteUploadSettings = await SiteSettingsService.load(this.bridge!);
    if (!this.canContinueEditing()) return;
    if (!LoginGate.canUploadAttachment(settings.newuserMaxAttachments)) {
      this.showToast('本站不允许新用户上传附件');
      return;
    }
    const uris: string[] = await service.pickFiles(MAX_PICK_FILES);
    await this.runUploadBatch(uris, '文件',
      (uri: string): Promise<UploadOutcome> => service.uploadFileUri(uri),
      (file: UploadedFile): string => `\n${UploadService.buildAttachmentMarkdown(file)}\n`);
  }

  // 音视频(仅 linux.do)。改名 .xz 上传 + 插裸 <video> 标签,详见 UploadService 的
  // DISGUISE_EXTENSION 与 SiteCapabilities.mediaUpload。
  private async pickAndUploadMedia(): Promise<void> {
    const service: UploadService | undefined = this.uploadService;
    if (!service || this.isUploading) {
      return;
    }
    const uris: string[] = await service.pickVideos(1);
    // 超过站点上限时 UploadService 会先压缩,这两个钩子把过程显示出来:
    // onPlan 在探测完、真正开压前来一次(此时才知道要不要预警画质),onProgress 给百分比。
    const hooks: VideoTranscodeHooks = {
      onPlan: (plan: VideoTranscodePlan): void => {
        if (!this.canContinueEditing()) return;
        this.compressPercent = 0;
        this.compressPass = 1;
        if (plan.willDegrade) {
          this.showToast('视频较长，压缩后画质会明显下降');
        }
      },
      onProgress: (percent: number, pass: number): void => {
        if (!this.canContinueEditing()) return;
        this.compressPercent = percent;
        this.compressPass = pass;
      },
      onCompressed: (): void => {
        if (!this.canContinueEditing()) return;
        this.compressPercent = -1;
      }
    };
    await this.runUploadBatch(uris, '视频',
      (uri: string): Promise<UploadOutcome> => service.uploadMediaUri(uri, hooks),
      (file: UploadedFile, uri: string): string => {
        // type 要写**真实**媒体类型而不是 .xz 的类型——播放器认这个属性,伪装才生效。
        // 服务端回显的 original_filename 已经是 .xz 了,只能从原始 uri 上取真后缀。
        const mime: string = UploadService.mimeFor(UploadService.extensionOf(UploadService.fileNameFromUri(uri)));
        const mediaMime: string = mime.startsWith('video/') || mime.startsWith('audio/') ? mime : 'video/mp4';
        return this.padAsBlock(UploadService.buildVideoHtml(file, mediaMime));
      });
  }

  private canContinueEditing(): boolean {
    return this.composerActive && !this.isSubmitting && !this.draftPublished &&
      CurrentSite.isCurrentEpoch(this.draftOwnerEpoch) && SessionEventBus.getCurrentVersion() === this.draftOwnerSession;
  }

  /**
   * 逐个上传并在光标处插入结果。上传中置灰工具栏上传按钮 + 盖遮罩。
   *
   * 串行而非并发:站点有 max_uploads_per_minute(默认 10)限流,并发发出去反而更容易被拒;
   * 而且插入位置按 selStart 算,乱序返回会让正文顺序与用户选的顺序对不上。
   */
  private async runUploadBatch(uris: string[], label: string,
    upload: (uri: string) => Promise<UploadOutcome>,
    snippetOf: (file: UploadedFile, uri: string) => string): Promise<void> {
    if (uris.length === 0 || this.isUploading || !this.canContinueEditing()) {
      return;
    }
    this.isUploading = true;
    this.uploadLabel = label;
    this.uploadTotal = uris.length;
    this.uploadDone = 0;
    // 一批里可能只坏一个(比如其中一张 GIF 超了 4 MB)。逐条记原因,批量结束后一次性告知,
    // 避免连弹好几个 toast 互相盖掉。
    let firstError: string = '';
    // 收尾必须放 finally:isUploading 既驱动上传遮罩,也是三个上传入口的重入闸
    // (pickAndUpload* 开头都是 `if (this.isUploading) return`)。upload() 万一抛出来,
    // 不兜的话遮罩永远挂着、上传入口全部失效,用户只能关掉编辑器重开。
    // 这里的 upload() 目前各条路都在内部 catch 了,但那是靠「每个被调方都不抛」维持的约定,
    // 不该由本函数去赌。
    try {
      for (let i: number = 0; i < uris.length; i++) {
        const outcome: UploadOutcome = await upload(uris[i]);
        if (!this.canContinueEditing()) return;
        const file: UploadedFile | undefined = outcome.file;
        if (file) {
          const snippet: string = snippetOf(file, uris[i]);
          const head: string = this.text.substring(0, this.selStart);
          const tail: string = this.text.substring(this.selEnd);
          const caret: number = head.length + snippet.length;
          if (!this.applyEditorChange(head + snippet + tail, 'tool')) return;
          this.selStart = caret;
          this.selEnd = caret;
        } else {
          const reason: string = outcome.error !== undefined ? outcome.error : `${label}上传失败`;
          // 空串是「用户自己取消的」约定信号:不提示,也不再继续这一批。
          if (reason.length === 0) {
            break;
          }
          if (firstError.length === 0) {
            firstError = reason;
          }
        }
        this.uploadDone = i + 1;
        this.compressPercent = -1;
      }
    } catch (error) {
      Log.i(`${LOG_TAG} upload batch threw, aborting label=${label}`);
      if (firstError.length === 0) {
        firstError = `${label}上传失败`;
      }
    } finally {
      if (this.composerActive) {
        this.isUploading = false;
        this.uploadTotal = 0;
        this.uploadDone = 0;
        this.compressPercent = -1;
      }
    }
    if (firstError.length > 0 && this.canContinueEditing()) {
      this.showToast(firstError);
    }
  }

  // 仅把本次正文快照交给后台编译。用户继续输入、离开或切换账号时不再展示旧结果。
  private async enterPreview(): Promise<void> {
    if (this.mode === ComposerMode.Preview || this.contentOpacity === 0 || this.isPreviewLoading ||
      this.isUploading || !this.canContinueEditing()) {
      return;
    }
    const seq = ++this.previewSeq;
    const source = this.text;
    const isCurrent = (): boolean => seq === this.previewSeq && this.canContinueEditing() &&
      !this.isUploading && this.text === source;
    this.isPreviewLoading = true;
    try {
      if (this.uploadService) {
        await this.uploadService.prefetchShortUrls(source);
        if (!isCurrent()) return;
      }
      const html = await this.mdService.render(source);
      if (!isCurrent()) return;
      const resolvedUploads = this.uploadService ? this.uploadService.resolvePreviewHtml(html) : html;
      this.previewHtml = EmojiPreviewHtml.render(resolvedUploads, getEmojiUrl);
      this.crossFadeTo(ComposerMode.Preview);
    } catch (_) {
      if (isCurrent()) {
        Log.i(`${LOG_TAG} preview render failed`);
        this.showToast('预览生成失败，正文已保留，请重试');
      }
    } finally {
      if (this.composerActive && seq === this.previewSeq) this.isPreviewLoading = false;
    }
  }

  private enterEdit(): void {
    this.previewSeq++;
    this.mdService.detach();
    this.isPreviewLoading = false;
    if (this.mode === ComposerMode.Edit) {
      this.contentOpacity = 1;
      return;
    }
    this.crossFadeTo(ComposerMode.Edit);
  }

  private onWillDeleteText(value: DeleteValue): boolean {
    if (this.selStart !== this.selEnd) {
      return true;
    }
    const result: EmojiDeleteResult | undefined = value.direction === TextDeleteDirection.BACKWARD
      ? EmojiShortcodeEdit.deleteBackward(this.text, this.selStart,
        (name: string): boolean => getEmojiUrl(name) !== undefined)
      : EmojiShortcodeEdit.deleteForward(this.text, this.selStart,
        (name: string): boolean => getEmojiUrl(name) !== undefined);
    if (!result) {
      return true;
    }
    if (!this.applyEditorChange(result.text, 'tool')) return false;
    this.selStart = result.caret;
    this.selEnd = result.caret;
    setTimeout(() => {
      if (this.canApplyEditorChange()) this.textController.caretPosition(result.caret);
    }, 0);
    return false;
  }

  // 内容区交叉淡入:淡出→切模式→淡入,一次连续过渡(不跳路由)。
  private crossFadeTo(target: ComposerMode): void {
    const seq = this.previewSeq;
    const source = this.text;
    this.getUIContext().animateTo({ duration: 120, curve: Curve.EaseIn }, () => {
      this.contentOpacity = 0;
    });
    setTimeout(() => {
      if (!this.composerActive || this.previewSeq !== seq) return;
      if (target === ComposerMode.Preview && (this.text !== source || !this.canContinueEditing() || this.isUploading)) {
        this.contentOpacity = 1;
        return;
      }
      this.mode = target;
      this.getUIContext().animateTo({ duration: 160, curve: Curve.EaseOut }, () => {
        this.contentOpacity = 1;
      });
    }, 120);
  }

  private async submit(): Promise<void> {
    if (this.audienceExpired || this.bridge?.audienceCurrent?.() === false) return;
    if (!this.canSubmit()) {
      this.explainBlockedSubmit();
      return;
    }
    this.isSubmitting = true;
    const submittedText: string = this.text.trim();
    let submittedDraft: SaveTopicDraftInput | undefined = undefined;
    const typingMs: number = this.firstTypeTimeMs > 0 ? Date.now() - this.firstTypeTimeMs : 0;
    const composerMs: number = this.appearTimeMs > 0 ? Date.now() - this.appearTimeMs : 0;
    // 起点立在请求之前:在途的草稿保存回包时能认出自己跨过了发表,新的保存也先挡一手。
    if (this.composeTopic) {
      if (!this.isDraftOwnerCurrent() || this.sharedDraftState?.publishPending) {
        this.isSubmitting = false;
        return;
      }
      if (this.sharedDraftState) {
        submittedDraft = this.captureDraftInput();
        this.sharedDraftState.recovery = submittedDraft;
        if (this.sharedDraftState.recoveryOwner) DraftRecoveryStore.save(this.sharedDraftState.recoveryOwner, submittedDraft);
        this.sharedDraftState.publishPending = true;
      }
      this.draftRaceGuard.beginPublish();
    }
    let ok: boolean = false;
    try {
      ok = this.composeTopic
        ? await this.onSubmitTopic(this.title.trim(), this.categoryId, submittedText, this.selectedTags.map((t: TagSuggestion) => t.name), typingMs, composerMs)
        : (this.composePrivateMessage
          ? await this.onSubmitPrivateMessage(submittedText, typingMs, composerMs, this.title.trim())
          : await this.onSubmit(submittedText, typingMs, composerMs));
    } catch (error) {
      ok = false;
    }
    if (this.audienceExpired || this.bridge?.audienceCurrent?.() === false) {
      if (this.sharedDraftState) this.sharedDraftState.publishPending = false;
      return;
    }
    if (!ok && this.composeTopic) {
      // 没发出去:内容仍在框里等重试,草稿能力恢复。
      this.draftRaceGuard.noteUserEdit();
      if (this.sharedDraftState) this.sharedDraftState.publishPending = false;
      this.draftDirty = true;
    }
    if (ok && this.composeTopic) {
      // 已确认发表。清理期间保持提交锁，删除失败也不能让用户误以为需要再次发表。
      try {
        await this.deleteDraftAfterPublish(submittedDraft);
      } catch (error) {
        Log.i(`${LOG_TAG} published topic draft cleanup interrupted`);
      }
    }
    if (!this.composerActive) return;
    if (ok && this.composePrivateMessage) this.draftPublished = true;
    this.isSubmitting = false;
    if (ok && (this.composeTopic || this.composePrivateMessage || this.text.trim() === submittedText)) {
      this.onBack();
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        // HDS 标题栏以覆盖层绘制，不参与正文 Column 布局；保留原来的 56vp 占位，
        // 让标题/分类/正文首帧位置与改造前完全一致，也避免被原生按钮盖住。
        Blank()
          .height(56)
        if (this.localDraftReadFailed) {
          this.DraftRecoveryError()
        } else {
          // 发帖模式:标题 + 分类;私信模式:收件人行。预览态都藏起来——预览是看正文成品的,
          // 元信息行杵在那儿只是干扰。
          if ((this.composeTopic || this.composePrivateMessage) && this.mode === ComposerMode.Edit) {
            this.TopicMetaBar()
          }
          this.ContentArea()
          if (this.mode === ComposerMode.Edit) {
            MarkdownToolbar({
              disabled: this.isUploading,
              showAttachment: this.canUploadAttachment,
              showMedia: SiteCapabilities.mediaUpload,
              onAction: (action: MdAction): void => {
                this.applyToolbarAction(action);
              },
              onUpload: (kind: ToolbarSpecial): void => {
                this.handleUpload(kind);
              }
            })
          }
        }
      }
      .width('100%')
      .height('100%')
      .enabled(!this.isSubmitting || (!this.composeTopic && !this.composePrivateMessage))
      // 键盘弹起:底部留键盘高度让工具栏贴键盘上沿;收起:留底部安全区贴 Home 条之上。
      .padding({ top: this.sysTopInset, bottom: this.keyboardHeight > 0 ? this.keyboardHeight : this.sysBottomInset })
      .backgroundColor($r('app.color.page_bg'))
      // 一镜到底主体:与详情页底部输入条同 id,展开时从输入条几何生长铺满全屏;clip 裁掉
      // 生长中溢出的子内容;OPACITY 让配对元素交叉淡入(对齐搜索页手法)。
      .geometryTransition(COMPOSER_GEOMETRY_ID, { follow: true })
      .clip(true)
      .transition(TransitionEffect.OPACITY.animation({ duration: COMPOSER_ANIM_MS, curve: Curve.EaseOut }))

      this.ComposerTitleBarOverlay()

      // 上传中浮层:半透明遮罩 + 居中「上传中 x/N」胶囊。Block 拦截交互,避免上传期间移动光标
      // 打乱插入位置(片段在 await 后按 selStart 插入)。多个时显示进度。
      if (this.isUploading) {
        Column() {
          Column({ space: 12 }) {
            Row({ space: 10 }) {
              LoadingProgress()
                .width(22)
                .height(22)
                .color(this.accent.color)
              Text(this.overlayLabel())
                .fontSize(15)
                .fontColor($r('app.color.text_primary'))
            }
            // 压缩阶段才给取消:一段 1080p 压下来可能几十秒,不给口子只能干等。
            // 上传阶段不给——请求已经发出去了,取消也收不回来。
            if (this.compressPercent >= 0) {
              Button('取消', { type: ButtonType.Normal })
                .fontSize(14)
                .fontColor($r('app.color.text_secondary'))
                .backgroundColor(Color.Transparent)
                .padding({ left: 12, right: 12, top: 4, bottom: 4 })
                .onClick(() => {
                  this.uploadService?.cancelTranscode();
                })
            }
          }
          .padding({ left: 20, right: 20, top: 14, bottom: 14 })
          .backgroundColor($r('app.color.surface_card'))
          .borderRadius(12)
          .shadow({ radius: 16, color: SHADOW_CARD, offsetY: 4 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor(SCRIM)
        .hitTestBehavior(HitTestMode.Block)
      }

      // 分类 / 标签选择器:自绘底部浮层,不用 bindSheet。
      // 原因:bindSheet 的入场动画会被本页手动键盘避让触发的全局 animateTo 打断(收键盘那一下),
      // 表现为「弹窗一闪就没、键盘收了又弹」。自绘浮层由 if + transition 驱动,不吃这套竞态。
      // 内容必须直接调用无参 @Builder(读 this.xxx)——@Builder 按值参数传 content 不随 @State 重绘,
      // 标签联想结果会刷不上屏,故两个浮层各自展开写,不抽 content 参数。
      if (this.categoryPickerVisible) {
        Stack({ alignContent: Alignment.Bottom }) {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(SCRIM_STRONG)
            .onClick(() => { this.closeSheet(1); })

          Column() {
            this.SheetHeader('选择分类', 1)
            Column() {
              this.CategoryPickerSheet()
            }
            .layoutWeight(1)
            .width('100%')
          }
          .width('100%')
          .height('66%')
          .backgroundColor($r('app.color.page_bg'))
          .borderRadius({ topLeft: 20, topRight: 20 })
          .padding({ bottom: this.sysBottomInset })
          .clip(true)
          .translate({ y: this.sheetDragY })
          .transition(TransitionEffect.move(TransitionEdge.BOTTOM).combine(TransitionEffect.OPACITY)
            .animation({ duration: 240, curve: Curve.EaseOut }))
        }
        .width('100%')
        .height('100%')
        .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
      }

      if (this.tagPickerVisible) {
        Stack({ alignContent: Alignment.Bottom }) {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(SCRIM_STRONG)
            .onClick(() => { this.closeSheet(2); })

          Column() {
            this.SheetHeader('选择标签', 2)
            Column() {
              this.TagPickerSheet()
            }
            .layoutWeight(1)
            .width('100%')
          }
          .width('100%')
          .height('80%')
          .backgroundColor($r('app.color.page_bg'))
          .borderRadius({ topLeft: 20, topRight: 20 })
          .padding({ bottom: this.sysBottomInset })
          .clip(true)
          .translate({ y: this.sheetDragY })
          .transition(TransitionEffect.move(TransitionEdge.BOTTOM).combine(TransitionEffect.OPACITY)
            .animation({ duration: 240, curve: Curve.EaseOut }))
        }
        .width('100%')
        .height('100%')
        .transition(TransitionEffect.OPACITY.animation({ duration: 200, curve: Curve.EaseOut }))
      }
    }
    .width('100%')
    .height('100%')
    // 根 Stack 透明:一镜到底期间生长面板之外露出背后详情页(面板全开时自身 page_bg 盖满)。
  }

  // 关闭指定浮层并复位拖拽位移。which:1=分类 2=标签。
  private closeSheet(which: number): void {
    if (which === 1) {
      this.categoryPickerVisible = false;
    } else {
      this.tagPickerVisible = false;
    }
    this.sheetDragY = 0;
  }

  // 浮层顶部:抓手条 + 标题 + 关闭按钮。which:1=分类 2=标签(值参数静态,不涉重绘)。
  // 整个头部区域可竖向拖拽关闭(bindSheet 自带的下拉关闭在自绘浮层里没有,手动补):
  // 手势只挂头部、不挂内容,避免跟内部列表滚动抢竖向手势。
  @Builder
  private SheetHeader(title: string, which: number) {
    Column() {
      Row()
        .width(36)
        .height(4)
        .borderRadius(2)
        .backgroundColor($r('app.color.border'))
        .margin({ top: 8, bottom: 4 })

      Row() {
        Text(title)
          .fontSize(16)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        Button({ type: ButtonType.Circle, stateEffect: true }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(16)
            .fontColor([$r('app.color.text_secondary')])
            .renderingStrategy(SymbolRenderingStrategy.SINGLE)
        }
        .width(40)
        .height(40)
        .backgroundColor($r('app.color.surface_muted'))
        .onClick(() => {
          this.closeSheet(which);
        })
      }
      .width('100%')
      .padding({ left: 16, right: 12, top: 4, bottom: 8 })
    }
    .width('100%')
    .gesture(
      PanGesture({ direction: PanDirection.Vertical, distance: 5 })
        .onActionUpdate((event: GestureEvent) => {
          // 只跟向下拖(≥0),向上不拉伸。
          this.sheetDragY = Math.max(0, event.offsetY);
        })
        .onActionEnd((event: GestureEvent) => {
          // 拖过 90vp 或向下甩得够快就关,否则弹回原位。
          if (this.sheetDragY > 90 || event.velocityY > 800) {
            this.closeSheet(which);
          } else {
            this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, () => {
              this.sheetDragY = 0;
            });
          }
        })
        .onActionCancel(() => {
          this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, () => {
            this.sheetDragY = 0;
          });
        })
    )
  }

  @Builder
  private ComposerTitleBarContent() {
    Row() {
      // 左侧透明占位:给 HDS 原生关闭键(xmark)留出它要绘制的位置。
      Blank()
        .width(40)
        .height(40)

      // 中部:编辑/预览分段切换。
      Row() {
        this.SegmentTab('编辑', ComposerMode.Edit)
        this.SegmentTab('预览', ComposerMode.Preview)
      }
      .layoutWeight(1)
      .justifyContent(FlexAlign.Center)

      // 右侧发送按钮:**自绘**,不走 HdsNavigation.menu。原生菜单项与 stackBuilder 抢的是
      // 同一段标题栏右侧空间,挤不下就直接不渲染、也不给「还有 N 项被收起」的痕迹(真机 1.0.14
      // 在详情页实测:3 项只出 1 项,另一帖 2 项一项不出)。发送是本页唯一的提交入口,
      // 不渲染就等于「写了半天发不出去」,不能把它押在宽度竞争上。自绘按钮拿固定 40vp,
      // 与中部 layoutWeight(1) 各要各的(详情页顶栏那排自绘按钮就是这么在手机上一直可点的)。
      Button({ type: ButtonType.Normal, stateEffect: true }) {
        if (this.isSubmitting) {
          LoadingProgress()
            .width(20)
            .height(20)
            .color(this.accent.color)
        } else {
          // 沿用原发送按钮的「可发送=品牌色、不可发送=弱化色」反馈。内容不完整时仍可点击,
          // 由 submit() 给出缺标题/分类/标签/字数的具体提示。
          SymbolGlyph($r('sys.symbol.paperplane_fill'))
            .fontSize(19)
            .fontColor([this.canSubmit() ? this.accent.color : $r('app.color.text_faint')])
        }
      }
      .width(40)
      .height(40)
      .padding(0)
      .backgroundColor(Color.Transparent)
      .borderRadius(10)
      .enabled(!this.isSubmitting && !this.isUploading && !this.draftPublished)
      .onClick(() => {
        this.submit();
      })
    }
    .width('100%')
    .height(56)
    .padding({ left: 12, right: 12 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private DraftRecoveryError() {
    Column({ space: 16 }) {
      Text('本机草稿暂时无法读取')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text('原始内容已保留。重新读取成功前不会保存或发布，请勿清除应用数据。')
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
      Button('重新读取草稿')
        .onClick(() => { this.retryDraftRecovery(); })
    }
    .padding(24)
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  private ComposerTitleBarOverlay() {
    HdsNavigation() {
      Column()
        .width('100%')
        .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: {
        systemMaterialEffect: adaptiveSystemMaterialEffect() as SystemMaterialParams
      },
      content: {
        // 这里使用 backIcon 的原生按钮容器，但图标沿用编辑器语义的“关闭”，不改成返回箭头。
        backIcon: {
          icon: $r('sys.symbol.xmark'),
          label: '关闭',
          action: () => {
            this.onBack();
          }
        },
        // 故意不给 HdsNavigation 挂原生 menu:发送入口已改由 ComposerTitleBarContent 自绘
        // (原生菜单项会被标题栏宽度静默挤掉,见那里的注释)。
        stackBuilder: () => {
          this.ComposerTitleBarContent();
        }
      }
    })
    .titleMode(HdsNavigationTitleMode.MINI)
    // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
    // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  // 顶栏下的元信息行:发帖=标题输入 + 分类 + 标签;私信=固定收件人行(不可编辑)。
  // 都无描边卡片,通栏发丝线与正文分组(对齐项目的鸿蒙清爽风)。
  @Builder
  private TopicMetaBar() {
    Column() {
      if (this.composePrivateMessage) {
        Row() {
          Text(this.recipientUsernames.length > 1 ? `收件人 (${this.recipientUsernames.length})` : '发给')
            .fontSize(13)
            .fontColor($r('app.color.text_secondary'))
          Scroll() {
            Text(`@${this.recipientUsernames.join('  @')}`)
              .width('100%')
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.accent.color)
          }
          .layoutWeight(1)
          .constraintSize({ maxHeight: 72 })
          .scrollBar(BarState.Auto)
          .margin({ left: 8 })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .padding({ left: 16, right: 16, top: 10, bottom: 4 })
        TextInput({ text: $$this.title, placeholder: '私信标题（可选）' })
          .width('100%')
          .backgroundColor(Color.Transparent)
          .fontSize(17)
          .fontColor($r('app.color.text_primary'))
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .onChange((value: string) => {
            this.applyEditorChange(value, 'title');
          })
      } else {
        // 不硬设 height:TextInput 自身 padding 被外层固定高压死会把光标上下切掉(项目既有坑),
        // 故只给上下 padding 撑开。
        TextInput({ text: $$this.title, placeholder: '标题' })
          .id(TITLE_FOCUS_ID)
          .width('100%')
          .backgroundColor(Color.Transparent)
          .borderRadius(0)
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .fontSize(18)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .enterKeyType(EnterKeyType.Next)
          .onChange((value: string) => {
            this.applyEditorChange(value, 'title');
          })
          // 挂载即抢焦点:发帖从标题写起,键盘直接弹给标题。
          .onAppear(() => {
            this.getUIContext().getFocusController().requestFocus(TITLE_FOCUS_ID);
          })

        // 分类 chip + 已选标签 chips + 「加标签」按钮,一行放不下自动换行。
        // 间距一律用右边距+下边距(不用左边距):首列无前导边距→换行后各行左对齐;下边距→撑出行间距。
        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
          this.CategoryChip()

          ForEach(this.selectedTags, (tag: TagSuggestion) => {
            this.SelectedTagChip(tag)
          }, (tag: TagSuggestion) => `t${tag.id}`)

          this.AddTagChip()
        }
        .width('100%')
        // 底 padding 调小:每个 chip 自带 bottom:8,末行已有下缝,这里只补一点点。
        .padding({ left: 16, right: 16, bottom: 2 })
      }

      Divider()
        .strokeWidth(0.5)
        .color($r('app.color.border'))
    }
    .width('100%')
  }

  // 已选标签 chip:点 × 移除。
  @Builder
  private SelectedTagChip(tag: TagSuggestion) {
    Row() {
      // 有映射图标的标签带上图标(与首页/联想列表一致)。
      if (getTagIcon(tag.name)) {
        FaIconView({ icon: getTagIcon(tag.name) as FaIconDefinition, color: getTagColor(tag.name), iconSize: 12 })
          .margin({ right: 5 })
      }
      Text(tag.name)
        .fontSize(13)
        .fontColor(this.accent.color)

      SymbolGlyph($r('sys.symbol.xmark'))
        .fontSize(11)
        .fontColor([this.accent.color])
        .renderingStrategy(SymbolRenderingStrategy.SINGLE)
        .margin({ left: 5 })
    }
    .padding({ left: 10, right: 9, top: 6, bottom: 6 })
    .backgroundColor(this.accent.surface)
    .borderRadius(14)
    .margin({ right: 8, bottom: 8 })
    .onClick(() => {
      this.selectedTags = this.selectedTags.filter((t: TagSuggestion) => t.id !== tag.id);
      this.scheduleDraftSave();
    })
  }

  // 「加标签」按钮:未选分类时禁用(标签隶属分类,没分类无从查起)。
  @Builder
  private AddTagChip() {
    Row() {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(12)
        .fontColor([this.categoryId >= 0 ? $r('app.color.text_body') : $r('app.color.text_tertiary')])
        .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      Text(this.selectedTags.length > 0 ? '标签' : '添加标签')
        .fontSize(13)
        .fontColor(this.categoryId >= 0 ? $r('app.color.text_body') : $r('app.color.text_tertiary'))
        .margin({ left: 4 })
    }
    .padding({ left: 10, right: 12, top: 6, bottom: 6 })
    .backgroundColor($r('app.color.surface_muted'))
    .borderRadius(14)
    .margin({ right: 8, bottom: 8 })
    .onClick(() => {
      if (this.categoryId < 0) {
        this.showToast('请先选择分类');
        return;
      }
      if (this.selectedTags.length >= MAX_TAGS) {
        this.showToast(`最多选 ${MAX_TAGS} 个标签`);
        return;
      }
      try {
        inputMethod.getController().stopInputSession();
      } catch (err) {
      }
      this.openTagPicker();
    })
  }

  @Builder
  private CategoryChip() {
    Row() {
      // 选中后带上该分类图标(图标→上传 logo→兜底色点),与选择器/侧边栏一致。
      // 图标内联 Image(而非 FaIconView),内置组件直接读 @State 才会随换分类重绘,见字段处注释。
      if (this.categoryId >= 0) {
        if (this.selCatIconPath.length > 0) {
          Image($rawfile(this.selCatIconPath))
            .objectFit(ImageFit.Contain)
            .renderMode(ImageRenderMode.Template)
            .fillColor(this.selCatColor)
            .draggable(false)
            .width(13)
            .height(13)
            .margin({ right: 6 })
        } else if (this.selCatLogo.length > 0) {
          Image(resolveBadgeAssetUrl(this.selCatLogo))
            .width(13)
            .height(13)
            .objectFit(ImageFit.Contain)
            .margin({ right: 6 })
        } else {
          Circle()
            .width(9)
            .height(9)
            .fill(this.selCatColor)
            .margin({ right: 6 })
        }
      }

      Text(this.selectedCategoryName())
        .fontSize(13)
        .fontColor(this.categoryId >= 0 ? $r('app.color.text_body') : $r('app.color.text_tertiary'))

      SymbolGlyph($r('sys.symbol.chevron_down'))
        .fontSize(11)
        .fontColor([$r('app.color.icon_secondary')])
        .renderingStrategy(SymbolRenderingStrategy.SINGLE)
        .margin({ left: 5 })
    }
    .padding({ left: 12, right: 10, top: 6, bottom: 6 })
    .backgroundColor($r('app.color.surface_muted'))
    .borderRadius(14)
    .margin({ right: 8, bottom: 8 })
    .onClick(() => {
      // 开选择器前先收键盘:底部弹窗与键盘抢占底部空间,不收会打架。
      try {
        inputMethod.getController().stopInputSession();
      } catch (err) {
      }
      // 弹窗一开就展开相关父级:选中的是子版块→展开其父;选中的是有子版块的父→展开它自身
      // (方便直接改选到它的子版块);否则收起。
      const selected: TopicCategory | undefined = this.categories.find((c: TopicCategory) => c.id === this.categoryId);
      if (selected && selected.parentCategoryId !== undefined) {
        this.expandedParentId = selected.parentCategoryId;
      } else if (selected && CategoryIndex.hasChildren(this.categories, selected.id)) {
        this.expandedParentId = selected.id;
      } else {
        this.expandedParentId = -1;
      }
      this.sheetDragY = 0;
      this.categoryPickerVisible = true;
    })
  }

  // 分类选择器:与侧边栏共用 CategoryIndex 的筛选与父子树,看到的版块集合、层级、图标全一致。
  // 用底部弹窗承载(发帖是全屏浮层,再嵌树用 bindSheet 最稳);选中即关。
  // 标题/关闭由外层 SheetHeader 承担,这里只出内容。
  @Builder
  private CategoryPickerSheet() {
    Column() {
      Scroll() {
        Column() {
          ForEach(CategoryIndex.topLevelCategories(this.categories), (top: TopicCategory) => {
            this.PickerRow({ category: top, parent: top, isChild: false })
            if (this.expandedParentId === top.id) {
              ForEach(CategoryIndex.childrenOf(this.categories, top.id), (child: TopicCategory) => {
                this.PickerRow({ category: child, parent: top, isChild: true })
              }, (child: TopicCategory) => `c${child.id}`)
            }
          }, (top: TopicCategory) => `p${top.id}`)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      // Scroll 内容不足一屏时默认竖直居中——版块少时会飘到中间,强制顶对齐。
      .align(Alignment.Top)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 4, right: 4 })
  }

  // 标签选择器:搜索框 + 联想列表(多选,点行加/减)。标签隶属分类,查询必带 categoryId。
  // 逐次选择都重查(带 selected_tag_ids refine),对齐官方 composer。
  // 标题/关闭由外层 SheetHeader 承担,这里只出内容。
  @Builder
  private TagPickerSheet() {
    Column() {
      // 搜索框:输入即防抖联想。
      Row() {
        SymbolGlyph($r('sys.symbol.magnifyingglass'))
          .fontSize(15)
          .fontColor([$r('app.color.text_tertiary')])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
          .margin({ right: 8 })
        TextInput({ text: $$this.tagQuery, placeholder: '搜索标签' })
          .layoutWeight(1)
          .backgroundColor(Color.Transparent)
          .borderRadius(0)
          // TextInput 默认自带较大左内边距,会把文字推离放大镜;显式清零让文字紧贴图标。
          .padding({ left: 0, right: 0, top: 8, bottom: 8 })
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .onChange((value: string) => {
            this.onTagQueryChanged(value);
          })
      }
      .width('100%')
      .padding({ left: 12, right: 14 })
      .backgroundColor($r('app.color.surface_muted'))
      .borderRadius(10)
      .margin({ bottom: 8 })

      Scroll() {
        Column() {
          if (this.tagLoading && this.tagResults.length === 0) {
            Row() {
              LoadingProgress().width(20).height(20).color(this.accent.color)
            }
            .width('100%')
            .height(80)
            .justifyContent(FlexAlign.Center)
          } else if (this.tagResults.length === 0) {
            Text(this.tagQuery.length > 0 ? '没有匹配的标签' : '该分类下暂无可选标签')
              .fontSize(14)
              .fontColor($r('app.color.text_tertiary'))
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding({ top: 28, bottom: 28 })
          } else {
            ForEach(this.tagResults, (tag: TagSuggestion) => {
              this.TagResultRow(tag)
            }, (tag: TagSuggestion) => `r${tag.id}`)
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .align(Alignment.Top)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12 })
  }

  @Builder
  private TagResultRow(tag: TagSuggestion) {
    Row() {
      // 标签图标:按标签名映射(getTagIcon,与首页帖子列表标签同一套);无映射的标签不出图标。
      if (getTagIcon(tag.name)) {
        FaIconView({ icon: getTagIcon(tag.name) as FaIconDefinition, color: getTagColor(tag.name), iconSize: 14 })
          .margin({ right: 8 })
      }
      Column() {
        Row() {
          Text(tag.name)
            .fontSize(15)
            .fontColor(this.isTagSelected(tag.id) ? this.accent.color : $r('app.color.text_primary'))
            .fontWeight(this.isTagSelected(tag.id) ? FontWeight.Medium : FontWeight.Regular)
          Text(`×${tag.count}`)
            .fontSize(12)
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 8 })
        }
        if (tag.description !== undefined && tag.description.length > 0) {
          Text(tag.description)
            .fontSize(12)
            .fontColor($r('app.color.text_tertiary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: 2 })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      if (this.isTagSelected(tag.id)) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(16)
          .fontColor([this.accent.color])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
      }
    }
    .width('100%')
    .padding({ left: 4, right: 4, top: 11, bottom: 11 })
    .onClick(() => {
      this.toggleTag(tag);
    })
  }

  // 选择器里的一行版块。有子版块的父行:点箭头只展开/收起,点名字才选中该父版块
  // (对齐侧边栏——父版块本身也可发帖,箭头是独立热区)。
  // @Builder 只接单个对象参数(多位置参数会报 Argument name clash),故走 PickerRowParams。
  @Builder
  private PickerRow(p: PickerRowParams) {
    Row() {
      Row() {
        if (getCategoryIcon(p.category, p.parent)) {
          FaIconView({ icon: getCategoryIcon(p.category, p.parent) as FaIconDefinition, color: getCategoryColor(p.category), iconSize: 15 })
        } else if (getCategoryLogo(p.category, p.parent).length > 0) {
          Image(resolveBadgeAssetUrl(getCategoryLogo(p.category, p.parent)))
            .width(15)
            .height(15)
            .objectFit(ImageFit.Contain)
        } else {
          Circle().width(11).height(11).fill(getCategoryColor(p.category))
        }
      }
      .width(18)
      .justifyContent(FlexAlign.Center)
      .margin({ right: 10 })

      Text(p.category.name)
        .fontSize(p.isChild ? 14 : 15)
        .fontWeight(this.categoryId === p.category.id ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.categoryId === p.category.id ? this.accent.color : $r('app.color.text_primary'))
        .layoutWeight(1)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      // 选中打勾;箭头独立于选中态——父版块被选中后仍能展开去改选它的子版块(勾与箭头可并存)。
      if (this.categoryId === p.category.id) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(16)
          .fontColor([this.accent.color])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
          .margin({ left: 6, right: p.isChild || !CategoryIndex.hasChildren(this.categories, p.category.id) ? 4 : 0 })
      }
      if (!p.isChild && CategoryIndex.hasChildren(this.categories, p.category.id)) {
        Row() {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(16)
            .fontColor([$r('app.color.text_faint')])
            .rotate({ angle: this.expandedParentId === p.category.id ? 90 : 0 })
        }
        .height('100%')
        .width(52)
        .margin({ right: -12 })
        .justifyContent(FlexAlign.Center)
        .onClick(() => {
          // 单展开:点已展开的父收起,否则切到它。
          this.expandedParentId = this.expandedParentId === p.category.id ? -1 : p.category.id;
        })
      }
    }
    .width('100%')
    .height(48)
    .padding({ left: p.isChild ? 30 : 14, right: 14 })
    .backgroundColor(this.categoryId === p.category.id ? $r('app.color.surface_muted') : Color.Transparent)
    .onClick(() => {
      // 换了分类:已选标签隶属旧分类,清空重选(标签集随分类变)。
      if (this.categoryId !== p.category.id) {
        this.selectedTags = [];
      }
      this.categoryId = p.category.id;
      this.refreshSelectedCategoryVisual();
      this.categoryPickerVisible = false;
      this.scheduleDraftSave();
    })
  }

  @Builder
  private SegmentTab(label: string, target: ComposerMode) {
    Text(label)
      .fontSize(15)
      .fontColor(this.mode === target ? $r('app.color.text_primary') : $r('app.color.text_tertiary'))
      .fontWeight(this.mode === target ? FontWeight.Medium : FontWeight.Normal)
      .padding({ left: 14, right: 14, top: 6, bottom: 6 })
      .onClick(() => {
        if (target === ComposerMode.Preview) {
          this.enterPreview();
        } else {
          this.enterEdit();
        }
      })
  }

  @Builder
  private ContentArea() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.mode === ComposerMode.Edit) {
        TextArea({ text: $$this.text, placeholder: this.placeholder, controller: this.textController })
          .id(EDIT_FOCUS_ID)
          .width('100%')
          .height('100%')
          .backgroundColor(Color.Transparent)
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .fontSize(16)
          .lineHeight(24)
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .defaultFocus(true)
          .enterKeyType(EnterKeyType.NEW_LINE)
          .onChange((value: string) => {
            this.applyEditorChange(value, 'body');
          })
          .onTextSelectionChange((start: number, end: number) => {
            if (!this.canApplyEditorChange()) return;
            this.selStart = start;
            this.selEnd = end;
          })
          .onWillDelete((value: DeleteValue): boolean => {
            return this.onWillDeleteText(value);
          })
          // 挂载即抢焦点:与内联输入条卸载几乎同帧,焦点无缝转移,键盘不收(消除"收起再弹起")。
          .onAppear(() => {
            // 再拨回 NONE:内联输入条 aboutToDisappear 可能刚把避让模式还原成 OFFSET,交接错位会让
            // 系统整页避让把全屏内容顶一下(观感"回缩一点再弹回")。这里盖掉它,统一走手动 margin 避让。
            this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.NONE);
            // 发帖模式焦点归标题(先写标题才顺),这里让开——否则正文会把标题刚抢到的焦点夺走。
            if (this.composeTopic) {
              return;
            }
            this.getUIContext().getFocusController().requestFocus(EDIT_FOCUS_ID);
            // 普通应用由 TextArea 获焦触发键盘，不调用仅系统应用可用的 IME 显示接口。
          })
      } else {
        Scroll() {
          Column() {
            if (this.previewHtml.length > 0) {
              PostRichContent({
                cookedHtml: this.previewHtml,
                fallbackText: this.text,
                onResolveMedia: this.onResolveMedia
              })
            } else {
              Text('（无内容可预览）')
                .fontSize(15)
                .fontColor($r('app.color.text_tertiary'))
                .padding(16)
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        }
        .width('100%')
        .height('100%')
        .align(Alignment.TopStart)
      }

      // 预览准备中的指示:切到预览前要解析图片短码 + 编译 markdown,老图片未预取时可能等上几秒。
      // 没有这层反馈,用户点了预览会觉得「界面僵住没反应」。Block 拦交互,避免等待期间重复点。
      if (this.isPreviewLoading) {
        Column() {
          Row({ space: 10 }) {
            LoadingProgress()
              .width(20)
              .height(20)
              .color(this.accent.color)
            Text('正在生成预览…')
              .fontSize(14)
              .fontColor($r('app.color.text_secondary'))
          }
          .padding({ left: 18, right: 18, top: 12, bottom: 12 })
          .backgroundColor($r('app.color.surface_card'))
          .borderRadius(12)
          .shadow({ radius: 16, color: SHADOW_CARD, offsetY: 4 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .hitTestBehavior(HitTestMode.Block)
      }
    }
    .layoutWeight(1)
    .width('100%')
    .opacity(this.contentOpacity)
  }
}
