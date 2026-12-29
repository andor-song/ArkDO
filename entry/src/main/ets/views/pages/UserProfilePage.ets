import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { RelativeTime } from '../../common/utils/RelativeTime';
import { TopicCategory } from '../../models/Topic';
import { TopicMetadataBadges } from '../components/TopicBadges';
import { User } from '../../models/User';
import {
  EndorsableCategoriesResult,
  EndorsableCategory,
  toAvatarUser,
  UserActionType,
  UserActivityItem,
  UserActivityPage,
  UserBadgeItem,
  UserInteraction,
  UserProfileDetail,
  UserSummary,
  UserSummaryStats,
  UserTopReply,
  UserTopTopic
} from '../../models/UserProfile';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure, rawFailure } from '../../services/network/UserFacingError';
import { RichInlineNode, RichInlineType } from '../../services/content/RichContentTypes';
import { CategoryIndex } from '../../services/site/CategoryIndex';
import { UserProfileCache } from '../../services/user/UserProfileCache';
import { UserProfileService } from '../../services/user/UserProfileService';
import {
  USER_RELATION_IGNORED,
  USER_RELATION_MUTED,
  USER_RELATION_NORMAL,
  UserRelationOption,
  UserRelationService,
  buildUserRelationOptions,
  expiringAtFromNow,
  userRelationStateOf
} from '../../services/user/UserRelationService';
import { FaIconDefinition, FaIconView, getFaIcon } from '../components/FaIcon';
import { getEmojiUrl } from '../components/EmojiUrlRegistry';
import { HolographicText } from '../components/HolographicText';
import { BadgeTile } from '../components/BadgeTile';
import { UserAvatar } from '../components/UserAvatar';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { badgeHeadLabel, badgeRowFillers, badgeRowsOf, formatCount, formatJoinDate, formatTimeRead, trustLabelOf } from '../../common/utils/ProfileFormat';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { LIKE_RED, SCRIM_STRONG } from '../../common/theme/Palette';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { LoginGate } from '../../services/session/LoginGate';
import { CreateTopicOutcome, TopicService } from '../../services/topic/TopicService';
import { ComposerPage } from './ComposerPage';
import { bumpTick, PROFILE_PM_BACK_TICK_KEY, PROFILE_PM_VISIBLE_KEY } from '../../common/constants/StorageKeys';

const LOG_TAG: string = '[ArkDO][UserProfile]';
// 同时存活的资料页可能各有私信浮层；只有最后打开者可以清理全局返回标记。
let privateComposerOwnerSequence: number = 0;
let privateComposerOwner: number = 0;

// Discourse 信任等级中文名(0-4),user.title 缺省时的兜底展示。与「我的」页同源。

// 带全息闪动特效的称号(与 TopicPostItem 的 HOLOGRAPHIC_TITLES 保持一致)。
const HOLOGRAPHIC_TITLES: Set<string> = new Set<string>(['Premium', '种子用户', '破界者']);
// 昵称后小金标色,与帖子详情楼层作者头的徽章图标同色(TopicPostItem 的 BADGE_GOLD)。
const POST_HEADER_BADGE_GOLD: string = '#E5A50A';
// 点赞心形红,与帖子详情楼层的实心 heart 一致(TopicPostItem 的 LIKE_RED)。

// 与「我的」页(ProfilePage)完全同一套卡片度量:两页是孪生页面,视觉必须对称。
// 统计区固定高度:加载占位与 4×2 数据网格同高,避免数据回来后卡片长高跳动。
const STATS_AREA_HEIGHT: number = 126;
// meta 行(加入天数/最近发帖/浏览量)固定高度,同理防跳动。
const USER_META_HEIGHT: number = 26;
// 标题栏名字浮现的滚动阈值:身份区大名字划出视野后,标题栏才接管。
const TITLE_REVEAL_OFFSET: number = 64;

// 内容区分段。三者都是「话题行」列表,平铺会读起来像同一段重复三遍,故共用一块区域。
const SEGMENT_TOP_TOPICS: number = 0;
const SEGMENT_TOP_REPLIES: number = 1;
const SEGMENT_RECENT: number = 2;
// 第四段「赞过」:user_actions filter=1。与前三段共用行渲染,惰性拉取(切到才请求)。
const SEGMENT_LIKED: number = 3;

// 他人主页:点任意头像进来。只回答四件事——他是谁 / 靠不靠谱 / 说过什么 / 怎么找他。
// 不做的:等级进度(connect 只认当前登录者)、已读(/read.json 固定返回自己)、
// 书签(私有 403)、草稿/设置/登出(他人视角无意义)。故不复用「我的」页而单独成页。
@Component
export struct UserProfilePage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  // 底部安全区（手势条）高度：自绘浮层要按它垫底，否则最后一行被系统条压住。
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  @Prop @Watch('handleArkWebReadyChanged') isArkWebReady: boolean = false;
  username: string = '';
  // 点击来源(帖子作者、互动圈头像等)顺手透传的名字与头像:资料请求回来前先拿它渲染,
  // 避免首屏从空白跳到有内容。资料回来后以 profileDetail 为准(它才有 flair)。
  seedDisplayName: string = '';
  seedAvatarTemplate: string = '';
  // 点击来源的 user id:头像形状按 id 决定(id===1 方形),种子缺 id 会先圆后方闪一下。
  seedUserId: number = 0;
  onBack: () => void = () => {};
  onOpenTopic: (topicId: number, title: string, postNumber?: number) => void = () => {};
  onOpenActivity: (username: string, filter: string, title: string) => void = () => {};
  onOpenBadges: (username: string, badgeCount: number) => void = () => {};
  // 被采纳的答案列表:四个插件页里唯一保留的,因为它是「靠不靠谱」的硬证据。
  onOpenSolved: (username: string, solvedCount: number) => void = () => {};
  // 其余三个插件页入口:Boost(discourse-boosts 送的)/ 回应(discourse-reactions 给的)/
  // 投票(discourse-topic-voting 投过的)。宿主 push 通用的 USER_HISTORY 路由。
  onOpenBoosts: (username: string) => void = () => {};
  onOpenReactions: (username: string) => void = () => {};
  onOpenVotes: (username: string) => void = () => {};
  // 关注/粉丝列表入口(followers/following):宿主 push FOLLOW_LIST 路由。
  onOpenFollowList: (username: string, kind: string, title: string) => void = () => {};
  // 互动圈头像可点:递归进目标用户的本页(带上 id 以免头像形状先圆后方闪)。
  onOpenUser: (username: string, displayName: string, avatarTemplate: string, userId: number) => void = () => {};
  onOpenWeb: (url: string, title?: string) => void = () => {};
  // 简介/网站里的链接:交给宿主页经 LinkRouter 判断跳原生页还是 WebView(与正文链接同一入口)。
  onOpenLink: (url: string) => void = () => {};

  @State private profileDetail?: UserProfileDetail = undefined;
  @State private summary?: UserSummary = undefined;
  @State private recentActivity: UserActivityItem[] = [];
  // 「赞过」段内容(user_actions filter=1):惰性加载,切到该分段才请求一次。
  @State private likedActivity: UserActivityItem[] = [];
  @State private likedLoaded: boolean = false;
  @State private likedLoading: boolean = false;
  @State private likedFailed: boolean = false;
  @State private detailLoading: boolean = false;
  @State private detailFailed: boolean = false;
  @State private summaryLoading: boolean = false;
  @State private summaryFailed: boolean = false;
  @State private activityLoading: boolean = false;
  @State private activityFailed: boolean = false;
  @State private activityLoaded: boolean = false;
  private profileEpoch: number = 0;
  private privateComposerOwnerId: number = 0;
  @State private categories: TopicCategory[] = [];
  @State private selectedSegment: number = SEGMENT_TOP_TOPICS;
  @State private isTitleShown: boolean = false;
  // 关注态:先取 detail.isFollowed,乐观切换时本地翻转,请求失败回滚。
  // 用独立 @State 而非直接读 detail:detail 是整体替换的对象,细粒度翻转它不可靠(投票撤销 BUG 同因)。
  @State private isFollowing: boolean = false;
  @State private followPending: boolean = false;
  // 已认可 TA 的分类数(决定「认可」还是「在 N 个类别中得到认可」)。
  @State private endorsedCount: number = 0;
  // 认可弹窗。
  @State private showEndorseSheet: boolean = false;
  @State private endorsableCategories: EndorsableCategory[] = [];
  @State private remainingEndorsements: number = 0;
  @State private endorseLoading: boolean = false;
  @State private endorseSubmitting: boolean = false;
  @State private endorseSelectedIds: number[] = [];
  // 静音/忽略面板与写入态。面板是**自绘浮层**而不是第二个 bindSheet:本页已有一个 bindSheet
  // 给「认可」弹窗，同一条组件链上第二个 bindSheet 只会让前一个失效（RootTabPage 里同样记着
  // 这条约束）。自绘那套的做法与理由见 ComposerPage 的分类/标签浮层注释。
  @State private showRelationSheet: boolean = false;
  @State private relationPending: boolean = false;
  // 当前关系(normal / mute / ignore)的独立驱动状态位。
  // 不直接读 profileDetail:detail 是**整体替换**的对象，改它不可靠（同 isFollowing 的理由），
  // 而且写操作成功后我们手上只有"刚发出去的那个值"，没有新的 detail。
  @State private relationState: string = USER_RELATION_NORMAL;
  // 私信浮层可见态:发私信走原生 ComposerPage 全屏编辑,不再跳 WebView。
  // 返回键由 RootTabPage 的 USER_PROFILE 分支经 PROFILE_PM_BACK_TICK_KEY 消费。
  @State private showPrivateComposer: boolean = false;
  @StorageProp(PROFILE_PM_BACK_TICK_KEY) @Watch('onPrivateComposerBackTick') private pmBackTick: number = 0;
  // 当前请求绑定的用户；同一用户只重试失败块，成功块继续显示。
  private loadedUsername: string = '';
  private categoryIndex: CategoryIndex = new CategoryIndex();
  private scroller: Scroller = new Scroller();
  private profileService?: UserProfileService = undefined;
  private relationService?: UserRelationService = undefined;

  aboutToAppear(): void {
    this.loadProfileData();
  }

  aboutToDisappear(): void {
    this.profileEpoch++;
    this.loadedUsername = '';
    this.releasePrivateComposerOwner();
    this.showPrivateComposer = false;
  }

  // 卡片分组容器:与「我的」页同款,灰底衬白卡,无描边。
  @Styles
  cardStyle() {
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.UserProfileScrollableContent()
      this.UserProfileTitleBarOverlay()

      // 私信全屏编辑器浮层:盖在内容之上,不进 Navigation 栈,返回键由栈内 NavDestination 拦截。
      if (this.showPrivateComposer) {
        ComposerPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          // 预览里的音视频要经下载委托过盾才拿得到字节(同详情页楼层)。
          onResolveMedia: (url: string): Promise<string> => {
            return this.bridge.downloadMedia(url);
          },
          headerTitle: '私信',
          placeholder: '写下想对 TA 说的话…',
          minChars: 1,
          composePrivateMessage: true,
          recipientUsername: this.username,
          onBack: () => {
            this.closePrivateComposer();
          },
          onSubmitPrivateMessage: (raw: string, typingMs: number, composerMs: number): Promise<boolean> => {
            return this.submitPrivateMessage(raw, typingMs, composerMs);
          }
        })
          .transition(TransitionEffect.OPACITY.animation({ duration: 220, curve: Curve.EaseOut }))
      }

      // 静音 / 忽略面板:自绘底部浮层(本页 bindSheet 已被「认可」占用，同链第二个会互相失效)。
      if (this.showRelationSheet) {
        Stack({ alignContent: Alignment.Bottom }) {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(SCRIM_STRONG)
            .onClick(() => {
              this.closeRelationSheet();
            })

          Column() {
            Text(`对 @${this.username}`)
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary'))
              .width('100%')
              .padding({ left: 20, right: 20, top: 18, bottom: 6 })

            // 内容必须直接调**无参** @Builder 读 this.xxx:带值参的 @Builder 按值捕获一次,
            // relationPending 翻了也不会重绘(表现就是"转圈不出现")。故列表展开写在这里。
            ForEach(this.relationOptions(), (option: UserRelationOption) => {
              Row() {
                Column() {
                  Text(option.label)
                    .fontSize(15)
                    .fontColor(option.current
                      ? this.accent.color : $r('app.color.text_primary'))
                    .width('100%')
                  Text(option.hint)
                    .fontSize(12)
                    .fontColor($r('app.color.text_faint'))
                    .width('100%')
                    .margin({ top: 2 })
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)

                if (option.current) {
                  SymbolGlyph($r('sys.symbol.checkmark'))
                    .fontSize(16)
                    .fontColor([this.accent.color])
                }
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 12, bottom: 12 })
              .enabled(!this.relationPending)
              .opacity(this.relationPending ? 0.5 : 1)
              .onClick(() => {
                this.applyUserRelation(option);
              })
            }, (option: UserRelationOption): string => {
              // key 必须带上勾选态与保存态:relationOptions() 的数组是按常量顺序生成的，
              // 只用 relation:days 当 key 时，档位变了 key 不变 → ForEach 不重建这些行，
              // 勾选会赖在原来那一行上（本仓 TopicDetailPage 的通知面板同一处坑）。
              return `${option.relation}:${option.days}:${option.current ? 1 : 0}:${this.relationPending ? 1 : 0}`;
            })

            Row()
              .width('100%')
              .height(8)
          }
          .width('100%')
          .backgroundColor($r('app.color.page_bg'))
          .borderRadius({ topLeft: 20, topRight: 20 })
          .padding({ bottom: this.sysBottomInset + 8 })
          .clip(true)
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
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    .bindSheet($$this.showEndorseSheet, this.EndorseSheet(), {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      showClose: true,
      title: { title: '认可用户' }
    })
  }

  @Builder
  private UserProfileScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        // 顺序:身份 → 徽章 → 互动圈 → 内容(热门话题/回复/最近)。内容区列表最长,放最后。
        this.IdentityCard()
        this.BadgesCard()
        this.CircleCard()
        this.ContentCard()
        Row()
          .width('100%')
          .height(40)
      }
      .width('100%')
      .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .align(Alignment.Top)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    .onDidScroll(() => {
      this.updateTitleVisibility();
    })
  }

  @Builder
  private UserProfileTitleBarOverlay() {
    HdsNavigation() {
      Column()
        .width('100%')
        .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle(),
      content: {
        title: {
          mainTitle: this.isTitleShown ? this.getDisplayName() : '个人资料'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.onBack();
          }
        },
        menu: {
          value: this.canManageRelation() ? [{
            content: {
              icon: $r('sys.symbol.eye_slash'),
              // 标题直接说出当前状态：入口若只写"静音或忽略"，用户得点开才知道自己是不是已经
              // 静音过 TA —— 而"以为没设过、其实设过"正是这类开关最容易踩的空洞。
              label: this.relationState === USER_RELATION_MUTED ? '已静音 · 点按修改'
                : (this.relationState === USER_RELATION_IGNORED ? '已忽略 · 点按修改' : '静音或忽略'),
              isEnabled: true,
              action: () => {
                this.openRelationSheet();
              }
            }
          }, {
            content: {
              icon: $r('sys.symbol.arrow_right_up_and_square'),
              label: '在应用内打开网页',
              isEnabled: true,
              action: () => {
                this.openUserWebPage();
              }
            }
          }] : [{
            content: {
              icon: $r('sys.symbol.arrow_right_up_and_square'),
              label: '在应用内打开网页',
              isEnabled: true,
              action: () => {
                this.openUserWebPage();
              }
            }
          }]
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
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  // ==================== 操作按钮 ====================

  // 认可 + 关注 同一行,各半宽。私信已移到头像行右侧。两者都按插件字段条件显示;
  // 只有一个可用时它独占整行,都不可用则整行不渲染。
  // 两个子按钮做成无参 @Builder、内部直接读 @State——不能像旧 GhostButton 那样把
  // isFollowing/endorsedCount 当参数传:值参 @Builder 捕获初值不随 @State 重绘,
  // 会出现「toast 已关注但按钮不变」(与之前「一直正在加载」同一病根)。
  @Builder
  private ActionButtons() {
    if (this.hasEndorse() || this.hasFollow()) {
      Row({ space: 10 }) {
        if (this.hasEndorse()) {
          this.EndorseButton()
        }
        if (this.hasFollow()) {
          this.FollowButton()
        }
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 2, bottom: 14 })
    } else {
      // 无操作可显示时留一点底部间距,避免统计区贴着 meta 行。
      Row()
        .width('100%')
        .height(8)
    }
  }

  // 关注按钮:请求中显示 loading,完成后按 isFollowing 切「关注/已关注」+ 图标。
  // 文字/图标用 text_body(明≈官网 #434343,暗 #C9CED7 可见);已关注用主题蓝 ld_accent。
  @Builder
  private FollowButton() {
    Button({ type: ButtonType.Capsule, stateEffect: true }) {
      Row() {
        if (this.followPending) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.isFollowing ? this.accent.color : $r('app.color.text_body'))
            .margin({ right: 7 })
        } else {
          FaIconView({
            icon: this.faIcon(this.isFollowing ? 'user-check' : 'user-plus'),
            iconSize: 15,
            color: this.isFollowing ? this.accent.color : $r('app.color.text_body')
          })
            .margin({ right: 7 })
        }
        Text(this.isFollowing ? '已关注' : '关注')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isFollowing ? this.accent.color : $r('app.color.text_body'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .justifyContent(FlexAlign.Center)
    }
    .layoutWeight(1)
    .height(38)
    .backgroundColor($r('app.color.surface_card'))
    .borderWidth(1)
    .borderColor($r('app.color.border'))
    .onClick(() => {
      this.toggleFollow();
    })
  }

  // 认可按钮:已认可显示「已认可 · N」+ 勾图标(主题蓝),否则普通「认可」;点开弹窗。
  @Builder
  private EndorseButton() {
    Button({ type: ButtonType.Capsule, stateEffect: true }) {
      Row() {
        if (this.endorsedCount > 0) {
          FaIconView({
            icon: this.faIcon('circle-check'),
            iconSize: 15,
            color: this.accent.color
          })
            .margin({ right: 7 })
        }
        Text(this.endorsedCount > 0 ? `已认可 · ${this.endorsedCount}` : '认可')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.endorsedCount > 0 ? this.accent.color : $r('app.color.text_body'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .justifyContent(FlexAlign.Center)
    }
    .layoutWeight(1)
    .height(38)
    .backgroundColor($r('app.color.surface_card'))
    .borderWidth(1)
    .borderColor($r('app.color.border'))
    .onClick(() => {
      this.openEndorseSheet();
    })
  }

  // 认可弹窗:「kevin 的优点是什么?」+ 分类多选 + 今天还剩 N 个认可 + 认可按钮。
  @Builder
  private EndorseSheet() {
    Column() {
      Text(`${this.getDisplayName()} 的优点是什么？`)
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .margin({ bottom: 8 })

      if (this.endorseLoading) {
        Row() {
          LoadingProgress()
            .width(20)
            .height(20)
            .color(this.accent.color)
          Text('加载可认可的类别')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
            .margin({ left: 8 })
        }
        .width('100%')
        .height(120)
        .justifyContent(FlexAlign.Center)
      } else if (this.endorsableCategories.length === 0) {
        Text('暂无可认可的类别')
          .fontSize(14)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .height(120)
          .textAlign(TextAlign.Center)
      } else {
        Column() {
          ForEach(this.endorsableCategories, (category: EndorsableCategory) => {
            Row() {
              Checkbox()
                .select(this.endorseSelectedIds.includes(category.id))
                .selectedColor(this.accent.color)
                .onChange((checked: boolean) => {
                  this.toggleEndorseSelection(category.id, checked);
                })
              Text(category.name)
                .fontSize(15)
                .fontColor($r('app.color.text_primary'))
                .margin({ left: 4 })
            }
            .width('100%')
            .padding({ top: 6, bottom: 6 })
            .alignItems(VerticalAlign.Center)
            .onClick(() => {
              this.toggleEndorseSelection(category.id, !this.endorseSelectedIds.includes(category.id));
            })
          }, (category: EndorsableCategory) => `endorse_${category.id}`)
        }
        .width('100%')

        Row() {
          Button('认可', { type: ButtonType.Capsule, stateEffect: true })
            .fontSize(15)
            .fontColor(Color.White)
            .backgroundColor(this.accent.fill)
            .enabled(this.endorseSelectedIds.length > 0 && !this.endorseSubmitting)
            .opacity(this.endorseSelectedIds.length > 0 && !this.endorseSubmitting ? 1 : 0.5)
            .padding({ left: 28, right: 28 })
            .onClick(() => {
              this.submitEndorse();
            })
          Text(`今天还剩 ${this.remainingEndorsements} 个认可`)
            .fontSize(13)
            .fontColor($r('app.color.text_faint'))
            .margin({ left: 14 })
        }
        .width('100%')
        .margin({ top: 14 })
        .alignItems(VerticalAlign.Center)
      }
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 8, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }

  // ==================== 卡片 1:身份 + 操作 + 统计 ====================

  @Builder
  private IdentityCard() {
    Column() {
      // 头像行:头像 + 名字/昵称列 + 右侧私信小按钮(与头像垂直居中平齐)。
      Row() {
        // 用 if 分支强制重建 UserAvatar:它的 user 是普通属性,构造后不随父更新
        // (无 @Prop/@Watch)。种子 user 只有静态 avatarTemplate、无动图无 flair;
        // detail 回来后分支翻转 → 销毁旧头像、以完整 user 重新挂载 → 动图与 flair 才出现。
        if (this.profileDetail !== undefined) {
          UserAvatar({ user: toAvatarUser(this.profileDetail), avatarSize: 64 })
        } else {
          UserAvatar({ user: this.getAvatarUser(), avatarSize: 64 })
        }
        Column() {
          // 昵称行:名字 + 状态表情 + 精选徽章图标(与帖子详情楼层作者头一致)。
          Row() {
            Text(this.getDisplayName())
              .fontSize(21)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.text_primary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)

            // 状态表情(user.status.emoji):与帖子详情同源,保留。
            if (this.getStatusEmojiUrl().length > 0) {
              Image(this.getStatusEmojiUrl())
                .width(18)
                .height(18)
                .objectFit(ImageFit.Contain)
                .draggable(false)
                .margin({ left: 6 })
            }

            // 昵称后小金标:summary 顶层 badges 里 show_in_post_header=true 的徽章,
            // 与帖子详情楼层作者头完全同一套(FA 图标单色染金),不再缺失。
            ForEach(this.getPostHeaderBadgeDefs(), (def: FaIconDefinition) => {
              FaIconView({ icon: def, color: POST_HEADER_BADGE_GOLD, iconSize: 15 })
                .margin({ left: 5 })
            }, (def: FaIconDefinition) => def.id)
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          // @username + 称号(命中全息名单用闪动渐变,否则灰字),与帖子详情一致。
          Row() {
            Text(`@${this.username}`)
              .fontSize(13)
              .fontColor($r('app.color.text_tertiary'))
              .flexShrink(0)
            if (this.getUserTitle().length > 0) {
              if (this.isHolographicTitle()) {
                HolographicText({ text: this.getUserTitle(), fontSize: 13 })
                  .margin({ left: 6 })
              } else {
                Text(this.getUserTitle())
                  .fontSize(13)
                  .fontColor($r('app.color.text_tertiary'))
                  .margin({ left: 6 })
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .flexShrink(1)
              }
            }
          }
          .width('100%')
          .margin({ top: 3 })
          .alignItems(VerticalAlign.Center)

          // 信任等级单独一行(他人页只是标签,不可点)。
          if (trustLabelOf(this.profileDetail).length > 0) {
            Text(trustLabelOf(this.profileDetail))
              .fontSize(12)
              .fontColor($r('app.color.text_secondary'))
              .backgroundColor($r('app.color.surface_muted'))
              .borderRadius(4)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .margin({ top: 6 })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .margin({ left: 14, right: 10 })

        // 私信小按钮:与头像垂直居中。图标 + 文字胶囊,右对齐。
        Button({ type: ButtonType.Capsule, stateEffect: true }) {
          Row() {
            FaIconView({ icon: this.faIcon('envelope'), iconSize: 13, color: Color.White })
            Text('私信')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(Color.White)
              .margin({ left: 5 })
          }
        }
        .height(32)
        .backgroundColor(this.accent.fill)
        .padding({ left: 14, right: 14 })
        .onClick(() => {
          this.openPrivateMessage();
        })
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: CARD_PADDING, bottom: 6 })
      .alignItems(VerticalAlign.Center)

      if (this.hasBio()) {
        Text() {
          ForEach(this.getBioInlines(), (token: RichInlineNode) => {
            this.BioToken(token)
          }, (token: RichInlineNode, index: number) => `${index}-${token.type}-${token.text}`)
        }
        .fontSize(13)
        .fontColor($r('app.color.text_body'))
        .lineHeight(20)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 2, bottom: 6 })
      }

      // 资料设置里的「网站」:官网用户卡片单独一行,App 此前整个字段都没取。
      if (this.getWebsiteName().length > 0) {
        Row() {
          FaIconView({ icon: this.faIcon('link'), iconSize: 12, color: this.accent.color })
          Text(this.getWebsiteName())
            .fontSize(13)
            .fontColor(this.accent.color)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ left: 6 })
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 6 })
        .onClick(() => {
          this.openProfileLink(this.profileDetail?.website ?? '');
        })
      }

      // meta 行固定高度:资料回来前后卡片不跳动。
      Text(this.getUserMetaLine())
        .fontSize(12)
        .fontColor($r('app.color.text_faint'))
        .width('100%')
        .height(USER_META_HEIGHT)
        .padding({ left: CARD_PADDING, right: CARD_PADDING })

      // 操作区:认可 + 关注同一行(私信已移到头像右侧)。按插件字段条件显示。
      if (this.detailFailed) {
        this.RetryHint('资料加载失败，点此重试', () => this.loadProfileData())
      }
      this.ActionButtons()

      // 关注/粉丝计数行(discourse-follow):detail 给了 total 才显示,可点进原生列表页。
      if (this.hasFollowCounts()) {
        this.FollowCountRow()
      }

      this.HairlineInset()

      // 统计区固定高度:加载占位与数据网格同高。
      if (this.summaryFailed) {
        this.RetryHint('论坛数据加载失败，点此重试', () => this.loadProfileData())
      }
      if (this.summary) {
        this.StatsGrid(this.summary.stats)
      } else if (!this.summaryFailed) {
        Row() {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.accent.color)
          Text('正在加载论坛数据')
            .fontSize(13)
            .fontColor($r('app.color.text_secondary'))
            .margin({ left: 8 })
        }
        .width('100%')
        .height(STATS_AREA_HEIGHT)
        .justifyContent(FlexAlign.Center)
      }
    }
    .cardStyle()
  }

  // 简介里的一个行内节点。链接渲染成可点蓝字,表情走 ImageSpan;
  // 换行退化成空格——身份区只给两行,真换行会把第二行整行占掉。
  @Builder
  private BioToken(token: RichInlineNode) {
    if (token.type === RichInlineType.IMAGE && token.src && token.src.length > 0) {
      ImageSpan(token.src)
        .width(16)
        .height(16)
        .margin({ left: 1, right: 1 })
        .verticalAlign(ImageSpanAlignment.CENTER)
    } else if (token.type === RichInlineType.LINE_BREAK) {
      Span(' ')
    } else if (token.type === RichInlineType.LINK && token.href && token.href.length > 0) {
      Span(token.text)
        .fontColor(this.accent.color)
        .onClick(() => {
          this.openProfileLink(token.href as string);
        })
    } else {
      Span(token.text)
        .fontColor($r('app.color.text_body'))
        .fontWeight(token.bold ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(token.italic ? FontStyle.Italic : FontStyle.Normal)
    }
  }

  // 关注/粉丝计数行:两个等宽可点格(跟随/ActionButtons 的 8px 左右内边距对齐)。
  // 点进 discourse-follow 原生列表页(FOLLOW_LIST 路由);detail 没给 total 就不渲染整行。
  @Builder
  private FollowCountRow() {
    Row() {
      this.FollowCountCell(this.followCountLabel('following'), '关注', 'following')
      this.FollowCountCell(this.followCountLabel('followers'), '粉丝', 'followers')
    }
    .width('100%')
    .padding({ left: 8, right: 8, top: 14, bottom: 12 })
  }

  @Builder
  private FollowCountCell(value: string, label: string, kind: string) {
    Column() {
      Text(value)
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Text(label)
        .fontSize(11)
        .fontColor($r('app.color.text_faint'))
        .margin({ top: 2 })
    }
    .layoutWeight(1)
    .onClick(() => {
      this.openFollowList(kind);
    })
  }

  @Builder
  private StatsGrid(stats: UserSummaryStats) {
    Column() {
      Row() {
        this.StatCell(formatCount(stats.daysVisited), '访问天数')
        this.StatCell(formatTimeRead(stats.timeReadSeconds), '阅读时长')
        this.StatCell(formatCount(stats.likesReceived), '收到的赞')
        this.StatCell(formatCount(stats.likesGiven), '送出的赞')
      }
      .width('100%')
      .padding({ left: 8, right: 8, top: 14 })

      Row() {
        this.StatCell(formatCount(stats.topicCount), '创建话题')
        this.StatCell(formatCount(stats.postCount), '回复')
        this.StatCell(formatCount(stats.topicsEntered), '浏览话题')
        this.StatCell(stats.solvedCount !== undefined ? formatCount(stats.solvedCount) : '—', '解决方案')
      }
      .width('100%')
      .padding({ left: 8, right: 8, top: 16, bottom: 4 })

      // 记录入口行:解决方案 / Boost / 回应 / 投票,插件页统一入口。
      this.PluginEntryRow()
    }
    .width('100%')
    .justifyContent(FlexAlign.Start)
  }

  // 记录入口行:四个插件页(解决方案 / Boost / 回应 / 投票)各自可点。与统计格分离——
  // 数字格保持纯展示,入口行统一带图标+文字+箭头,视觉节奏更清晰。
  @Builder
  private PluginEntryRow() {
    Row() {
      this.PluginEntry('check-to-slot', '解决方案', 'solved', this.getSolvedCount() > 0)
      this.PluginEntry('rocket', 'Boost', 'boosts', true)
      this.PluginEntry('thumbs-up', '回应', 'reactions', true)
      this.PluginEntry('check-to-slot', '投票', 'votes', true)
    }
    .width('100%')
    .padding({ left: 8, right: 8, top: 4, bottom: CARD_PADDING })
  }

  @Builder
  private StatCell(value: string, label: string) {
    Column() {
      Text(value)
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Text(label)
        .fontSize(11)
        .fontColor($r('app.color.text_faint'))
        .margin({ top: 2 })
    }
    .layoutWeight(1)
  }

  // 插件入口格:图标 + 文字 + 箭头。图标染品牌色,文字次要色,整格可点。
  // iconId(全部用可用 FA 图标)与点击分流(四个 kind)统一在这里,调用点只传参数。
  @Builder
  private PluginEntry(iconId: string, label: string, kind: string, available: boolean) {
    Column() {
      Row({ space: 5 }) {
        FaIconView({ icon: this.faIcon(iconId), color: kind === 'solved' ? $r('app.color.ld_success') : this.accent.color, iconSize: 13 })
        Text(label)
          .fontSize(14)
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([$r('app.color.text_faint')])
      }
      .alignItems(VerticalAlign.Center)
      .opacity(available ? 1 : 0.5)
    }
    .layoutWeight(1)
    .padding({ top: 9, bottom: 9 })
    .onClick(() => {
      if (!available) {
        return;
      }
      if (kind === 'boosts') {
        this.onOpenBoosts(this.username);
      } else if (kind === 'reactions') {
        this.onOpenReactions(this.username);
      } else if (kind === 'votes') {
        this.onOpenVotes(this.username);
      } else {
        this.onOpenSolved(this.username, this.getSolvedCount());
      }
    })
  }

  // ==================== 卡片 2:内容(分段) ====================

  @Builder
  private ContentCard() {
    Column() {
      Row() {
        this.SegmentTab('热门话题', SEGMENT_TOP_TOPICS)
        this.SegmentTab('热门回复', SEGMENT_TOP_REPLIES)
        this.SegmentTab('最近', SEGMENT_RECENT)
        this.SegmentTab('赞过', SEGMENT_LIKED)
        Blank()
        // 与 tab 文字对齐:tab 列是「文字 + 下方 7px(margin5+线2)下划线」,文字被顶到列上半。
        // 给「全部」补同样 7px 下内边距,让它的盒子高度与 tab 列相等,Center 下两者文字(都在盒顶)才齐平。
        // 左右/下内边距同时把点击热区做大(原先只有文字那点大小,太难点)。
        Text('全部 ›')
          .fontSize(13)
          .fontColor(this.accent.color)
          .padding({ left: 14, right: 2, bottom: 7 })
          .onClick(() => {
            this.openSegmentAll();
          })
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 0 })
      .alignItems(VerticalAlign.Center)

      this.HairlineInset()
      this.SegmentList()
    }
    .cardStyle()
  }

  @Builder
  private SegmentTab(label: string, index: number) {
    Column() {
      Text(label)
        .fontSize(15)
        .fontWeight(this.selectedSegment === index ? FontWeight.Bold : FontWeight.Normal)
        .fontColor(this.selectedSegment === index ? $r('app.color.text_primary') : $r('app.color.text_faint'))
      // 选中下划线:未选中时同色透明占位,保证三个 tab 基线一致。
      Divider()
        .strokeWidth(2)
        .color(this.selectedSegment === index ? this.accent.color : Color.Transparent)
        .width(label.length * 15)
        .margin({ top: 5 })
    }
    .margin({ right: 18 })
    .onClick(() => {
      this.selectedSegment = index;
      if (index === SEGMENT_LIKED) {
        this.ensureLikedLoaded();
      }
    })
  }

  // 无参 @Builder:分段内容随 @State selectedSegment 重绘。
  // 不做成按值传参的 Builder——那样切分段时内容不跟着换。
  @Builder
  private SegmentList() {
    Column() {
      if (this.selectedSegment === SEGMENT_TOP_TOPICS) {
        if (this.getTopTopics().length > 0) {
          ForEach(this.getTopTopics(), (item: UserTopTopic, index: number) => {
            Column() {
              if (index > 0) {
                this.HairlineInset()
              }
              this.TopTopicRow(item)
            }
            .width('100%')
          }, (item: UserTopTopic) => `topic_${item.topicId}`)
        } else if (this.summary !== undefined) {
          // 直接内联 if 读 this.summary,不经带参 @Builder——值参捕获初值不随 @State 重绘,
          // 会卡在「正在加载」直到手动切分段重建子树(用户反馈的 BUG)。
          this.EmptyHint('还没有发过话题')
        } else if (this.summaryFailed) {
          this.RetryHint('话题数据加载失败，点此重试', () => this.loadProfileData())
        } else {
          this.EmptyHint('正在加载')
        }
      } else if (this.selectedSegment === SEGMENT_TOP_REPLIES) {
        if (this.getTopReplies().length > 0) {
          ForEach(this.getTopReplies(), (item: UserTopReply, index: number) => {
            Column() {
              if (index > 0) {
                this.HairlineInset()
              }
              this.TopReplyRow(item)
            }
            .width('100%')
          }, (item: UserTopReply) => `reply_${item.topicId}_${item.postNumber}`)
        } else if (this.summary !== undefined) {
          this.EmptyHint('还没有回复过')
        } else if (this.summaryFailed) {
          this.RetryHint('回复数据加载失败，点此重试', () => this.loadProfileData())
        } else {
          this.EmptyHint('正在加载')
        }
      } else if (this.selectedSegment === SEGMENT_RECENT) {
        if (this.activityFailed) {
          this.RetryHint('最近动态加载失败，点此重试', () => this.loadProfileData())
        }
        if (this.recentActivity.length > 0) {
          ForEach(this.recentActivity, (item: UserActivityItem, index: number) => {
            Column() {
              if (index > 0) {
                this.HairlineInset()
              }
              this.ActivityRow(item)
            }
            .width('100%')
          }, (item: UserActivityItem, index: number) => `act_${item.topicId}_${item.postNumber ?? 0}_${index}`)
        } else if (!this.activityFailed && this.activityLoaded) {
          this.EmptyHint('最近没有动态')
        } else if (!this.activityFailed) {
          this.EmptyHint('正在加载')
        }
      } else {
        // 「赞过」:惰性拉取(filter=1),未加载完成显示加载中,加载完为空显示空态。
        if (this.likedActivity.length > 0) {
          ForEach(this.likedActivity, (item: UserActivityItem, index: number) => {
            Column() {
              if (index > 0) {
                this.HairlineInset()
              }
              this.ActivityRow(item)
            }
            .width('100%')
          }, (item: UserActivityItem, index: number) => `liked_${item.topicId}_${item.postNumber ?? 0}_${index}`)
        } else if (this.likedFailed) {
          this.RetryHint('赞过内容加载失败，点此重试', () => this.ensureLikedLoaded())
        } else if (this.likedLoaded) {
          this.EmptyHint('还没有赞过')
        } else {
          this.EmptyHint('正在加载')
        }
      }
    }
    .width('100%')
  }

  // 点赞数:实心 heart(与帖子详情同款 FA 图标 + 红)+ 数字。count 是静态数据非 @State,值参安全。
  @Builder
  private LikeBadge(count: number) {
    Row() {
      FaIconView({ icon: this.faIcon('heart'), iconSize: 12, color: LIKE_RED })
        .margin({ right: 3 })
      Text(formatCount(count))
        .fontSize(12)
        .fontColor($r('app.color.text_faint'))
    }
    .alignItems(VerticalAlign.Center)
    .margin({ left: 8 })
  }

  @Builder
  private TopTopicRow(item: UserTopTopic) {
    Column() {
      Text(item.title)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')

      Row() {
        if (this.getCategoryFor(item.categoryId)) {
          TopicMetadataBadges({
            category: this.getCategoryFor(item.categoryId),
            parentCategory: this.getParentCategoryFor(item.categoryId),
            tags: []
          })
            .layoutWeight(1)
        } else {
          Blank()
        }
        if (item.likeCount > 0) {
          this.LikeBadge(item.likeCount)
        }
        Text(RelativeTime.fromNow(item.createdAt))
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .margin({ left: 8 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .margin({ top: 5 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 11 })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.onOpenTopic(item.topicId, item.title);
    })
  }

  @Builder
  private TopReplyRow(item: UserTopReply) {
    Column() {
      Row() {
        FaIconView({
          icon: this.faIcon('reply'),
          iconSize: 13,
          color: $r('app.color.text_faint')
        })
          .margin({ top: 3 })
        Text(item.topicTitle)
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .margin({ left: 6 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      Row() {
        if (this.getCategoryFor(item.categoryId)) {
          TopicMetadataBadges({
            category: this.getCategoryFor(item.categoryId),
            parentCategory: this.getParentCategoryFor(item.categoryId),
            tags: []
          })
            .layoutWeight(1)
        } else {
          Blank()
        }
        if (item.likeCount > 0) {
          this.LikeBadge(item.likeCount)
        }
        Text(RelativeTime.fromNow(item.createdAt))
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .margin({ left: 8 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .margin({ top: 5 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 11 })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      // 热门回复指向具体楼层,不是话题首楼。
      this.onOpenTopic(item.topicId, item.topicTitle, item.postNumber);
    })
  }

  @Builder
  private ActivityRow(item: UserActivityItem) {
    Column() {
      Row() {
        if (item.actionType === UserActionType.REPLY) {
          FaIconView({
            icon: this.faIcon('reply'),
            iconSize: 13,
            color: $r('app.color.text_faint')
          })
            .margin({ top: 3 })
        }
        Text(item.title)
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .margin({ left: item.actionType === UserActionType.REPLY ? 6 : 0 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      Row() {
        if (this.hasActivityBadges(item)) {
          TopicMetadataBadges({
            category: this.getCategoryFor(item.categoryId),
            parentCategory: this.getParentCategoryFor(item.categoryId),
            tags: item.tags
          })
            .layoutWeight(1)
        } else {
          Blank()
        }
        Text(RelativeTime.fromNow(item.createdAt))
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .margin({ left: 8 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .margin({ top: 5 })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 11 })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.onOpenTopic(item.topicId, item.title, item.postNumber);
    })
  }

  // ==================== 卡片 3:互动圈 ====================

  // Discourse 最有辨识度的部分:回答「这人跟谁混」。
  // 官网用三张各占半屏的长列表,手机上压成三行头像——一眼扫完三种关系。
  @Builder
  private CircleCard() {
    if (this.hasInteractions()) {
      Column() {
        Row() {
          Text('互动圈')
            .fontSize(15)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
        }
        .width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 10 })

        this.CircleRow('常回复', this.getMostRepliedTo())
        this.CircleRow('赞过', this.getMostLiked())
        this.CircleRow('被赞自', this.getMostLikedBy())
      }
      .cardStyle()
    }
  }

  @Builder
  private CircleRow(label: string, items: UserInteraction[]) {
    if (items.length > 0) {
      Row() {
        Text(label)
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .width(52)
        Row() {
          ForEach(items, (item: UserInteraction) => {
            // 次数挂头像右下角;顺序本身已表达强弱(服务端按次数降序)。
            Stack({ alignContent: Alignment.BottomEnd }) {
              UserAvatar({ user: item.user, avatarSize: 30 })
              if (item.count > 1) {
                Text(`${item.count}`)
                  .fontSize(10)
                  .fontWeight(FontWeight.Bold)
                  .fontColor($r('app.color.text_secondary'))
                  .backgroundColor($r('app.color.surface_card'))
                  .borderRadius(8)
                  .borderWidth(0.5)
                  .borderColor($r('app.color.border'))
                  .padding({ left: 3, right: 3 })
                  .constraintSize({ minWidth: 15 })
                  .height(15)
                  .textAlign(TextAlign.Center)
                  .offset({ x: 3, y: 3 })
              }
            }
            .margin({ right: 8 })
            .onClick(() => {
              this.openUser(item.user);
            })
          }, (item: UserInteraction) => `${label}_${item.user.id}_${item.user.username}`)
        }
        .layoutWeight(1)
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8, bottom: 8 })
      .alignItems(VerticalAlign.Center)
    }
  }

  // ==================== 卡片 4:徽章 ====================

  @Builder
  private BadgesCard() {
    Column() {
      this.SectionHead(badgeHeadLabel(this.profileDetail?.badgeCount), '全部 ›', () => {
        this.onOpenBadges(this.username, this.profileDetail?.badgeCount ?? 0);
      })
      if (this.getTopBadges().length > 0) {
        // 摘要接口最多返回几枚,固定 3 列网格等分展示,不做横滑。与「我的」页一致。
        Column() {
          ForEach(badgeRowsOf(this.getTopBadges()), (row: UserBadgeItem[], rowIndex: number) => {
            Row({ space: 8 }) {
              ForEach(row, (badge: UserBadgeItem) => {
                BadgeTile(badge, (tapped: UserBadgeItem) => {})
              }, (badge: UserBadgeItem) => badge.id.toString())
              // 不满 3 枚的行用透明占位补齐,保持等分列宽。
              ForEach(badgeRowFillers(row), (filler: number) => {
                Column()
                  .layoutWeight(1)
              }, (filler: number) => `filler_${filler}`)
            }
            .width('100%')
            .margin({ top: rowIndex > 0 ? 8 : 0 })
          }, (row: UserBadgeItem[], rowIndex: number) => `row_${rowIndex}_${row.length}`)
        }
        .width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: CARD_PADDING })
      } else if (this.summary !== undefined) {
        this.EmptyHint('暂无徽章')
      } else if (this.summaryFailed) {
        this.RetryHint('徽章加载失败，点此重试', () => this.loadProfileData())
      } else {
        this.EmptyHint('正在加载')
      }
    }
    .cardStyle()
  }

  // ==================== 通用 ====================

  @Builder
  private RetryHint(message: string, onRetry: () => void) {
    Text(message)
      .fontSize(13)
      .fontColor(this.accent.color)
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: 10 })
      .onClick(onRetry)
  }

  @Builder
  private SectionHead(title: string, more: string, onMore: () => void) {
    Row() {
      Text(title)
        .fontSize(15)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
      Blank()
      Text(more)
        .fontSize(12)
        .fontColor(this.accent.color)
        .onClick(() => {
          onMore();
        })
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 4 })
  }

  @Builder
  private HairlineInset() {
    Divider()
      .strokeWidth(0.5)
      .color($r('app.color.border'))
      .margin({ left: CARD_PADDING, right: CARD_PADDING })
  }

  @Builder
  private EmptyHint(text: string) {
    Text(text)
      .fontSize(13)
      .fontColor($r('app.color.text_faint'))
      .width('100%')
      .padding({ left: CARD_PADDING, top: 14, bottom: CARD_PADDING })
  }

  // ==================== 数据加载 ====================

  // 资料/摘要/活动/分类并行加载。用户名和代次一起校验，避免换人/卸载后旧响应污染新页面。
  // stale-while-revalidate:缓存已按 username 分键,先秒出上次数据,请求回来再原地更新。
  private loadProfileData(): void {
    if (this.username.length === 0) {
      return;
    }
    if (this.loadedUsername === this.username) {
      if (this.profileService) {
        if (this.detailFailed) this.loadDetail(this.profileService, this.username);
        if (this.summaryFailed) this.loadSummary(this.profileService, this.username);
        if (this.activityFailed) this.loadActivity(this.profileService, this.username);
      }
      return;
    }
    this.profileEpoch++;
    this.loadedUsername = this.username;
    this.detailLoading = false;
    this.detailFailed = false;
    this.summaryLoading = false;
    this.summaryFailed = false;
    this.activityLoading = false;
    this.activityFailed = false;
    this.likedActivity = [];
    this.likedLoaded = false;
    this.likedLoading = false;
    this.likedFailed = false;

    const cachedDetail: UserProfileDetail | undefined = UserProfileCache.getDetail(this.username);
    const cachedSummary: UserSummary | undefined = UserProfileCache.getSummary(this.username);
    const cachedActivity: UserActivityItem[] | undefined = UserProfileCache.getActivity(this.username);
    this.profileDetail = cachedDetail;
    this.summary = cachedSummary;
    this.recentActivity = cachedActivity ? cachedActivity : [];
    this.activityLoaded = cachedActivity !== undefined;
    this.syncRelationState(cachedDetail);

    // 服务不在字段初始化器里 new:那时父注入的 bridge 还是空壳默认值(惰性注入)。
    const service: UserProfileService = new UserProfileService(this.bridge);
    this.profileService = service;
    this.relationService = new UserRelationService(this.bridge);
    this.loadDetail(service, this.username);
    this.loadSummary(service, this.username);
    this.loadActivity(service, this.username);
    this.loadCategories();
  }

  private async loadDetail(service: UserProfileService, username: string): Promise<void> {
    if (this.detailLoading) return;
    const epoch: number = this.profileEpoch;
    this.detailLoading = true;
    this.detailFailed = false;
    try {
      const result: NetworkResult<UserProfileDetail> = await service.getProfileDetail(username);
      if (this.loadedUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.profileDetail = result.data;
        this.syncRelationState(result.data);
        UserProfileCache.setDetail(username, result.data);
        Log.i(`${LOG_TAG} detail loaded user=${username} trustLevel=${result.data.trustLevel ?? -1} ` +
          `canFollow=${result.data.canFollow ?? false} isFollowed=${result.data.isFollowed ?? false}`);
      } else {
        this.detailFailed = true;
        Log.i(`${LOG_TAG} detail load failed user=${username} status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.detailFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.detailLoading = false;
    }
  }

  // 关注/认可态从 detail 落到独立 @State:细粒度翻转不能直接改整体替换的 detail 对象。
  // ==================== 静音 / 忽略 ====================

  /**
   * 入口该不该出现。**完全由服务端的两个权限位决定**，不自己算：
   * 上游 guardian 里「能不能静音/忽略」取决于信任等级与可配置的用户组（忽略默认只给
   * 管理员/版主/TL2），且都不能作用于自己或管理组成员。客户端猜一遍必错，而且错的方向是
   * "给了入口、点了被服务端拒"。
   *
   * 字段缺失（undefined）也算"不能"：detail 走缓存，旧缓存里没这两个字段时，与其摆一个
   * 大概率失败的入口，不如等下一次真拿到 detail。
   *
   * 这里**不**再叠一次 LoginGate.isLoggedIn()：上游对游客本来就把两个权限位算成 false
   * （guardian 的 can_mute_users?/can_ignore_users? 遇 anonymous? 直接 return false），
   * 而那个静态读法不响应式，菜单不会因登录翻转重绘。真被旧缓存带出一个入口也不要紧：
   * openRelationSheet 里还有登录闸门兜着（与「俺也一样」按钮同一条先例）。
   */
  private canManageRelation(): boolean {
    return this.profileDetail?.canMuteUser === true || this.profileDetail?.canIgnoreUser === true;
  }

  private relationOptions(): UserRelationOption[] {
    return buildUserRelationOptions(this.relationState,
      this.profileDetail?.canMuteUser === true, this.profileDetail?.canIgnoreUser === true);
  }

  private openRelationSheet(): void {
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    this.showRelationSheet = true;
  }

  private closeRelationSheet(): void {
    this.showRelationSheet = false;
  }

  /**
   * 应用某一档关系。**不做乐观更新**：静音/忽略是「以为生效了其实没生效」代价很高的事
   * （继续被吵，或从此看不到 TA 的话还以为自己刷丢了），所以等服务端回成功再翻状态位。
   *
   * 三态互斥由服务端保证（ignore 先删 muted、mute 先删 ignored、normal 两个都删），
   * 客户端**不**自己串「先取消 A 再设 B」—— 那是两个请求，中间态会暴露给用户且可能一半失败。
   */
  private async applyUserRelation(option: UserRelationOption): Promise<void> {
    if (this.relationPending || this.relationService === undefined) {
      return;
    }
    // 「忽略」永远可重选：服务端不告诉我们剩余天数，无法判断"当前选的是哪一档时长"，
    // 所以对 ignore 不做"同档即返回"的短路（否则点「忽略·3天」会被当成没变化而什么都不发）。
    if (option.relation === this.relationState && option.relation !== USER_RELATION_IGNORED) {
      this.closeRelationSheet();
      return;
    }
    this.relationPending = true;
    // 忽略要带到期时间（上游那列 NOT NULL，缺了服务端直接抛）；其余两档传空串。
    const expiringAt: string = option.days > 0 ? expiringAtFromNow(Date.now(), option.days) : '';
    const result: NetworkResult<boolean> =
      await this.relationService.setUserRelation(this.username, option.relation, expiringAt);
    this.relationPending = false;
    if (!result.success) {
      Log.i(`${LOG_TAG} relation set failed user=${this.username} target=${option.relation} status=${result.statusCode}`);
      this.showToast(friendlyFailure(result, { subject: '用户关系', action: '设置' }));
      return;
    }
    this.relationState = option.relation;
    this.applyRelationToDetail(option);
    Log.i(`${LOG_TAG} relation set user=${this.username} target=${option.relation} days=${option.days}`);
    this.showToast(this.relationToastOf(option));
    this.closeRelationSheet();
  }

  /** 写回 detail 与缓存：否则退出再进这页会读到旧状态，看起来像没生效。 */
  private applyRelationToDetail(option: UserRelationOption): void {
    const detail: UserProfileDetail | undefined = this.profileDetail;
    if (detail === undefined) {
      return;
    }
    detail.ignored = option.relation === USER_RELATION_IGNORED;
    detail.muted = option.relation === USER_RELATION_MUTED;
    UserProfileCache.setDetail(this.username, detail);
  }

  private relationToastOf(option: UserRelationOption): string {
    if (option.relation === USER_RELATION_MUTED) {
      return '已静音 TA';
    }
    if (option.relation === USER_RELATION_IGNORED) {
      return option.days >= 3650 ? '已一直忽略 TA' : `已忽略 TA · ${option.days} 天`;
    }
    return '已恢复正常';
  }

  private syncRelationState(detail?: UserProfileDetail): void {
    this.isFollowing = detail?.isFollowed === true;
    this.endorsedCount = detail?.endorsedCategoryIds ? detail.endorsedCategoryIds.length : 0;
    this.relationState = userRelationStateOf(detail?.ignored, detail?.muted);
  }

  private async loadSummary(service: UserProfileService, username: string): Promise<void> {
    if (this.summaryLoading) return;
    const epoch: number = this.profileEpoch;
    this.summaryLoading = true;
    this.summaryFailed = false;
    try {
      const result: NetworkResult<UserSummary> = await service.getSummary(username);
      if (this.loadedUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.summary = result.data;
        UserProfileCache.setSummary(username, result.data);
        Log.i(`${LOG_TAG} summary loaded user=${username} topics=${result.data.topTopics.length} ` +
          `replies=${result.data.topReplies.length} circle=${result.data.mostRepliedToUsers.length}`);
      } else {
        this.summaryFailed = true;
        Log.i(`${LOG_TAG} summary load failed user=${username} status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.summaryFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.summaryLoading = false;
    }
  }

  private async loadActivity(service: UserProfileService, username: string): Promise<void> {
    if (this.activityLoading) return;
    const epoch: number = this.profileEpoch;
    this.activityLoading = true;
    this.activityFailed = false;
    try {
      const result: NetworkResult<UserActivityItem[]> = await service.getRecentActivity(username);
      if (this.loadedUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.recentActivity = result.data;
        this.activityLoaded = true;
        UserProfileCache.setActivity(username, result.data);
      } else {
        this.activityFailed = true;
        Log.i(`${LOG_TAG} recent activity load failed user=${username} status=${result.statusCode}`);
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.activityFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.activityLoading = false;
    }
  }

  private async loadCategories(): Promise<void> {
    const loaded: TopicCategory[] | null = await this.categoryIndex.loadIfNeeded(
      this.bridge, this.isArkWebReady, this.categories.length > 0, LOG_TAG);
    if (loaded) {
      this.categories = loaded;
    }
  }

  private handleArkWebReadyChanged(): void {
    if (this.isArkWebReady) {
      this.loadProfileData();
    }
  }

  // 「赞过」独立区分在途、成功为空与失败；仅成功后记为已加载。
  private async ensureLikedLoaded(): Promise<void> {
    if (this.likedLoaded || this.likedLoading || !this.profileService) {
      return;
    }
    const username: string = this.username;
    const epoch: number = this.profileEpoch;
    this.likedLoading = true;
    this.likedFailed = false;
    try {
      const result: NetworkResult<UserActivityPage> =
        await this.profileService.getActivity(username, '1', 0);
      if (this.loadedUsername !== username || epoch !== this.profileEpoch) {
        return;
      }
      if (result.success && result.data) {
        this.likedActivity = result.data.items;
        this.likedLoaded = true;
      } else {
        this.likedFailed = true;
      }
    } catch (_) {
      if (epoch === this.profileEpoch) this.likedFailed = true;
    } finally {
      if (epoch === this.profileEpoch) this.likedLoading = false;
    }
  }

  // ==================== 事件 ====================

  private updateTitleVisibility(): void {
    const shown: boolean = this.scroller.currentOffset().yOffset > TITLE_REVEAL_OFFSET;
    // 仅在跨阈值时写 @State,避免每帧重绘。
    if (shown !== this.isTitleShown) {
      this.isTitleShown = shown;
    }
  }

  private openSegmentAll(): void {
    if (this.selectedSegment === SEGMENT_LIKED) {
      this.onOpenActivity(this.username, '1', `${this.getDisplayName()} 的赞过`);
      return;
    }
    if (this.selectedSegment === SEGMENT_TOP_TOPICS) {
      this.onOpenActivity(this.username, '4', `${this.getDisplayName()} 的话题`);
      return;
    }
    if (this.selectedSegment === SEGMENT_TOP_REPLIES) {
      this.onOpenActivity(this.username, '5', `${this.getDisplayName()} 的回复`);
      return;
    }
    this.onOpenActivity(this.username, '4,5', `${this.getDisplayName()} 的动态`);
  }

  private openUser(user: User): void {
    if (user.username.length === 0 || user.username === this.username) {
      return;
    }
    this.onOpenUser(user.username, user.displayName ? user.displayName : '',
      user.avatarTemplate ? user.avatarTemplate : '', user.id);
  }

  // 原生私信:打全屏编辑器浮层,成功即关不跳转(私信是私聊,发送成功留在原页即可)。
  private openPrivateMessage(): void {
    if (!LoginGate.ensureLoggedIn()) {
      return;
    }
    this.privateComposerOwnerId = ++privateComposerOwnerSequence;
    privateComposerOwner = this.privateComposerOwnerId;
    AppStorage.setOrCreate(PROFILE_PM_VISIBLE_KEY, true);
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showPrivateComposer = true;
    });
  }

  private closePrivateComposer(): void {
    this.releasePrivateComposerOwner();
    this.getUIContext().animateTo({ duration: 220, curve: Curve.EaseOut }, () => {
      this.showPrivateComposer = false;
    });
  }

  private releasePrivateComposerOwner(): void {
    if (this.privateComposerOwnerId > 0 && privateComposerOwner === this.privateComposerOwnerId) {
      AppStorage.setOrCreate(PROFILE_PM_VISIBLE_KEY, false);
      privateComposerOwner = 0;
    }
    this.privateComposerOwnerId = 0;
  }

  // 系统返回键(RootTabPage 在 USER_PROFILE 分支 onBackPressed 里 bump tick):浮层开着就关。
  private onPrivateComposerBackTick(): void {
    if (this.showPrivateComposer) {
      this.closePrivateComposer();
    }
  }

  // 发私信:POST /posts(archetype=private_message)。成功 toast 并关浮层;失败 toast 原文留内容重试。
  private async submitPrivateMessage(raw: string, typingMs: number, composerMs: number): Promise<boolean> {
    const service: TopicService = new TopicService(this.bridge);
    const result: NetworkResult<CreateTopicOutcome> = await service.createPrivateMessage(
      [this.username], raw, '', typingMs, composerMs);
    if (result.success) {
      promptToast(this.getUIContext(), '私信已发送', 1500);
      // 返回 true 令 ComposerPage 自行关闭(其内部 ok 后自调 onBack)。
      return true;
    }
    promptToast(this.getUIContext(), friendlyFailure(result, { subject: '私信', action: '发送' }), 2500);
    Log.i(`${LOG_TAG} private message failed user=${this.username} ${rawFailure(result)}`);
    return false;
  }

  private openUserWebPage(): void {
    this.onOpenWeb(`${AppConstants.BASE_URL}/u/${encodeURIComponent(this.username)}`, this.getDisplayName());
  }

  // ==================== 关注 ====================

  // 点按钮:未关注直接关注;已关注先弹确认框,避免误触取消关注。
  private toggleFollow(): void {
    if (this.followPending || !this.relationService) {
      return;
    }
    if (this.isFollowing) {
      this.confirmUnfollow();
    } else {
      this.performFollow(true);
    }
  }

  // 取消关注二次确认。「取消关注」用 ld_danger 警示色;系统对话框自带明暗适配。
  private confirmUnfollow(): void {
    this.getUIContext().showAlertDialog({
      title: '取消关注',
      message: `确定不再关注 ${this.getDisplayName()} 吗？`,
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: '再想想',
        action: () => {
        }
      },
      secondaryButton: {
        value: '取消关注',
        fontColor: $r('app.color.ld_danger'),
        action: () => {
          this.performFollow(false);
        }
      }
    });
  }

  // 保守更新:请求期间只转 loading、文字保持不变;服务端确认成功后才翻状态。
  // followPending 兼作在途锁(防抖):请求飞行中再点直接忽略,不会重复提交。
  private async performFollow(target: boolean): Promise<void> {
    if (this.followPending || !this.relationService) {
      return;
    }
    this.followPending = true;

    const result: NetworkResult<boolean> = target
      ? await this.relationService.followUser(this.username)
      : await this.relationService.unfollowUser(this.username);
    this.followPending = false;

    if (!result.success) {
      // 没做乐观翻转,失败无需回滚,只提示。
      this.showToast(friendlyFailure(result, { subject: target ? '关注' : '取消关注', action: '设置' }));
      Log.i(`${LOG_TAG} follow toggle failed user=${this.username} target=${target} ${rawFailure(result)}`);
      return;
    }
    this.isFollowing = target;
    this.showToast(target ? '已关注' : '已取消关注');
  }

  // ==================== 认可 ====================

  private openEndorseSheet(): void {
    this.showEndorseSheet = true;
    this.loadEndorsableCategories();
  }

  private async loadEndorsableCategories(): Promise<void> {
    if (!this.relationService || this.endorseLoading) {
      return;
    }
    this.endorseLoading = true;
    // 编辑态:预选已认可的分类,让弹窗打开就反映当前状态。
    this.endorseSelectedIds = this.profileDetail?.endorsedCategoryIds
      ? this.profileDetail.endorsedCategoryIds.slice()
      : [];
    const result: NetworkResult<EndorsableCategoriesResult> =
      await this.relationService.getEndorsableCategories(this.username);
    this.endorseLoading = false;
    if (!result.success || result.data === undefined) {
      this.endorsableCategories = [];
      this.remainingEndorsements = 0;
      Log.i(`${LOG_TAG} endorsable categories load failed user=${this.username} status=${result.statusCode}`);
      return;
    }
    this.endorsableCategories = result.data.categories;
    this.remainingEndorsements = result.data.remainingEndorsements;
  }

  private toggleEndorseSelection(categoryId: number, checked: boolean): void {
    const index: number = this.endorseSelectedIds.indexOf(categoryId);
    if (checked && index < 0) {
      this.endorseSelectedIds = this.endorseSelectedIds.concat([categoryId]);
    } else if (!checked && index >= 0) {
      this.endorseSelectedIds = this.endorseSelectedIds.filter((id: number) => id !== categoryId);
    }
  }

  private async submitEndorse(): Promise<void> {
    if (this.endorseSubmitting || !this.relationService || this.endorseSelectedIds.length === 0) {
      return;
    }
    this.endorseSubmitting = true;
    const selected: number[] = this.endorseSelectedIds.slice();
    const result: NetworkResult<boolean> =
      await this.relationService.endorseCategories(this.username, selected);
    this.endorseSubmitting = false;
    if (!result.success) {
      this.showToast(friendlyFailure(result, { subject: '认可', action: '提交' }));
      Log.i(`${LOG_TAG} endorse failed user=${this.username} ${rawFailure(result)}`);
      return;
    }
    // 认可后更新计数与 detail 缓存里的已认可分类,并关闭弹窗。
    this.endorsedCount = selected.length;
    if (this.profileDetail) {
      this.profileDetail.endorsedCategoryIds = selected;
      UserProfileCache.setDetail(this.username, this.profileDetail);
    }
    this.showEndorseSheet = false;
    this.showToast('已认可');
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }

  // ==================== 展示辅助 ====================

  private faIcon(name: string): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon(name);
    return def ? def : { id: name, rawfilePath: '' };
  }

  // 头像与名字:资料回来前用点击来源透传的种子值,回来后以 detail 为准(它才有 flair)。
  private getAvatarUser(): User {
    if (this.profileDetail) {
      return toAvatarUser(this.profileDetail);
    }
    const seed: User = {
      // 用点击来源透传的 id:决定头像形状(id===1 方形),避免种子先圆后方闪。
      id: this.seedUserId,
      username: this.username
    };
    if (this.seedDisplayName.length > 0) {
      seed.displayName = this.seedDisplayName;
    }
    if (this.seedAvatarTemplate.length > 0) {
      seed.avatarTemplate = this.seedAvatarTemplate;
    }
    return seed;
  }

  private getDisplayName(): string {
    const detailName: string | undefined = this.profileDetail?.displayName;
    if (detailName && detailName.length > 0) {
      return detailName;
    }
    if (this.seedDisplayName.length > 0) {
      return this.seedDisplayName;
    }
    return this.username;
  }

  private getUserTitle(): string {
    const title: string | undefined = this.profileDetail?.title;
    return title && title.length > 0 ? title : '';
  }

  // 认可/关注按钮是否显示:各自插件字段决定。
  private hasEndorse(): boolean {
    return this.profileDetail?.endorsementAvailable === true;
  }

  private hasFollow(): boolean {
    return this.profileDetail?.canFollow === true;
  }

  // 关注/粉丝计数:detail 里 total_followers/total_following,没给返回 0。
  private followCountOf(kind: string): number {
    const detail: UserProfileDetail | undefined = this.profileDetail;
    if (!detail) {
      return 0;
    }
    return kind === 'followers'
      ? (detail.totalFollowers ?? 0)
      : (detail.totalFollowing ?? 0);
  }

  private followCountLabel(kind: string): string {
    const count: number = this.followCountOf(kind);
    return count > 0 ? formatCount(count) : '—';
  }

  // 关注/粉丝计数行的显示开关:任意一侧有数就显示整行(两侧通常同时有)。
  private hasFollowCounts(): boolean {
    return this.followCountOf('followers') > 0 || this.followCountOf('following') > 0;
  }

  // 计数行点击:push 原生关注/粉丝列表页(FOLLOW_LIST 路由)。
  private openFollowList(kind: string): void {
    const title: string = kind === 'followers'
      ? `${this.getDisplayName()} 的粉丝`
      : `${this.getDisplayName()} 的关注`;
    this.onOpenFollowList(this.username, kind, title);
  }

  // 称号是否走全息闪动特效(与帖子详情一致)。
  private isHolographicTitle(): boolean {
    return HOLOGRAPHIC_TITLES.has(this.getUserTitle());
  }

  // 状态表情短名 → CDN url(经 EmojiUrlRegistry,含站点自定义表情)。
  private getStatusEmojiUrl(): string {
    const url: string | undefined = getEmojiUrl(this.profileDetail?.statusEmoji);
    return url ? url : '';
  }

  private getBio(): string {
    const bio: string | undefined = this.profileDetail?.bioExcerpt;
    return bio && bio.length > 0 ? bio : '';
  }

  private hasBio(): boolean {
    return this.getBioInlines().length > 0;
  }

  // 简介的行内节点。缓存里的老资料只有纯文本(没有 bioInlines),退回单个文本节点。
  private getBioInlines(): RichInlineNode[] {
    const inlines: RichInlineNode[] | undefined = this.profileDetail?.bioInlines;
    if (inlines && inlines.length > 0) {
      return inlines;
    }
    const bio: string = this.getBio();
    if (bio.length === 0) {
      return [];
    }
    const fallback: RichInlineNode = { type: RichInlineType.TEXT, text: bio };
    return [fallback];
  }

  private getWebsiteName(): string {
    const name: string | undefined = this.profileDetail?.websiteName;
    return name && name.length > 0 ? name : '';
  }

  // 简介 / 网站里的链接:上抛给统一路由(站内帖子 → 原生详情页,/u/x → 他人主页,
  // /uploads/ → 原生下载,其余 → 内置 WebView),和正文链接同一条通路。
  private openProfileLink(url: string): void {
    if (url.length === 0) {
      return;
    }
    Log.i(`${LOG_TAG} profile link tapped`);
    this.onOpenLink(url);
  }

  // 信任等级标签:优先站点头衔(user.title),否则用 TL 默认名。与「我的」页同格式。

  private getUserMetaLine(): string {
    const detail: UserProfileDetail | undefined = this.profileDetail;
    if (!detail) {
      return '';
    }
    const parts: string[] = [];
    const joinDate: string = formatJoinDate(detail.createdAt);
    if (joinDate.length > 0) {
      parts.push(`加入于 ${joinDate}`);
    }
    const lastPosted: string = RelativeTime.fromNow(detail.lastPostedAt);
    if (lastPosted.length > 0) {
      parts.push(`最近发帖 ${lastPosted}`);
    }
    if (detail.profileViewCount !== undefined && detail.profileViewCount > 0) {
      parts.push(`浏览量 ${formatCount(detail.profileViewCount)}`);
    }
    return parts.join(' · ');
  }

  private getSolvedCount(): number {
    const count: number | undefined = this.summary?.stats.solvedCount;
    return count !== undefined ? count : 0;
  }

  private getTopTopics(): UserTopTopic[] {
    return this.summary ? this.summary.topTopics : [];
  }

  private getTopReplies(): UserTopReply[] {
    return this.summary ? this.summary.topReplies : [];
  }

  private getMostRepliedTo(): UserInteraction[] {
    return this.summary ? this.summary.mostRepliedToUsers : [];
  }

  private getMostLiked(): UserInteraction[] {
    return this.summary ? this.summary.mostLikedUsers : [];
  }

  private getMostLikedBy(): UserInteraction[] {
    return this.summary ? this.summary.mostLikedByUsers : [];
  }

  private hasInteractions(): boolean {
    return this.getMostRepliedTo().length > 0 || this.getMostLiked().length > 0 || this.getMostLikedBy().length > 0;
  }

  private getTopBadges(): UserBadgeItem[] {
    return this.summary ? this.summary.topBadges : [];
  }

  // 昵称后小金标:精选徽章里 show_in_post_header=true 的,滤掉字库没有的 FA 图标。
  // 与帖子详情楼层作者头同一集合(服务端 user_badges 只发这个),缺失项不再显示。
  private getPostHeaderBadgeDefs(): FaIconDefinition[] {
    const defs: FaIconDefinition[] = [];
    const badges: UserBadgeItem[] = this.getTopBadges();
    for (let index: number = 0; index < badges.length; index++) {
      const badge: UserBadgeItem = badges[index];
      if (badge.showInPostHeader !== true) {
        continue;
      }
      const iconName: string | undefined = badge.icon;
      if (!iconName || iconName.length === 0) {
        continue;
      }
      const def: FaIconDefinition | undefined = getFaIcon(iconName);
      if (def) {
        defs.push(def);
      }
    }
    return defs;
  }

  // 徽章按 3 枚一行分组。

  // 末行不足 3 枚时需要的占位数量。


  private getCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.find(this.categories, categoryId);
  }

  private getParentCategoryFor(categoryId?: number): TopicCategory | undefined {
    return CategoryIndex.findParent(this.categories, categoryId);
  }

  private hasActivityBadges(item: UserActivityItem): boolean {
    return this.getCategoryFor(item.categoryId) !== undefined || item.tags.length > 0;
  }

  // 千位缩写:与 Discourse 列表一致(1.2k / 12k)。纯整数运算避免浮点尾差。


  // 加入日期:createdAt 形如 2024-01-18T… → 「2024年1月18日」。前导零去掉。
}
