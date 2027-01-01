import { WebDestination } from '../pages/WebViewPage';
import { DohSettingsPage } from '../pages/DohSettingsPage';
import { buildUserSectionPath } from '../../navigation/UserSectionRoute';
import { Topic } from '../../models/Topic';
import { User } from '../../models/User';
import {
  ActivityRouteParam,
  AppRouteName,
  BadgesRouteParam,
  buildActivityRouteParam,
  buildBadgesRouteParam,
  buildDohSettingsRouteParam,
  buildFollowListRouteParam,
  buildSolvedRouteParam,
  buildTopicDetailRouteParam,
  buildUserHistoryRouteParam,
  buildUserProfileRouteParam,
  buildWebRouteParam,
  isActivityRouteParam,
  isBadgesRouteParam,
  isFollowListRouteParam,
  isSolvedRouteParam,
  isTopicDetailRouteParam,
  isUserHistoryRouteParam,
  isUserProfileRouteParam,
  isWebRouteParam,
  FollowListRouteParam,
  SolvedRouteParam,
  TopicDetailRouteParam,
  UserHistoryRouteParam,
  UserProfileRouteParam,
  RouteOverlayBack, WebFlowVisibility, WebRouteParam
} from '../../navigation/AppRoutes';
import { LinkRouter, LinkTarget, LinkTargetKind } from '../../services/content/LinkRouter';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { SearchOverlay } from './SearchOverlay';
import { ViewerImage } from './ImageViewer';
import { ActivityListPage } from '../pages/ActivityListPage';
import { BadgesPage } from '../pages/BadgesPage';
import { FollowersListPage } from '../pages/FollowersListPage';
import { SolvedPostsPage } from '../pages/SolvedPostsPage';
import { TopicAudiencePage } from '../pages/TopicDetailPage';
import { UserHistoryListPage } from '../pages/UserHistoryListPage';
import { UserProfilePage } from '../pages/UserProfilePage';
import { RedEnvelopePage } from '../pages/RedEnvelopePage';
import { buildRedEnvelopeRouteParam, isRedEnvelopeRouteParam, RedEnvelopeRouteParam } from '../../navigation/AppRoutes';

const SEARCH_FLOW_TOPIC_DETAIL: string = 'searchTopicDetail';
const SEARCH_FLOW_RED_ENVELOPE: string = 'searchRedEnvelope';
// 个人主页及其下级页面都在搜索自己的栈里打开:点搜索结果里的用户不再关掉搜索页,
// 与「点帖子进详情」一致,返回即回到原来的搜索结果。
const SEARCH_FLOW_USER_PROFILE: string = 'searchUserProfile';
const SEARCH_FLOW_ACTIVITY: string = AppRouteName.ACTIVITY;
const SEARCH_FLOW_BADGES: string = AppRouteName.BADGES;
const SEARCH_FLOW_SOLVED: string = 'searchUserSolved';
const SEARCH_FLOW_USER_HISTORY: string = 'searchUserHistory';
const SEARCH_FLOW_FOLLOW_LIST: string = AppRouteName.FOLLOW_LIST;

@Component
export struct SearchFlow {
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  @Prop isArkWebReady: boolean = false;
  @Prop currentUser: User = { id: 0, username: '' };
  @Prop @Watch('handleBackTickChanged') backTick: number = 0;
  // 宿主只处理全窗图片。页内浮层由搜索自己的栈顶实例处理。
  currentFlow: () => number = () => 0;
  onConsumeOverlayBack: () => boolean = () => false;
  onClose: () => void = () => {};
  onOpenChallenge: () => void = () => {};
  onOpenImages: (images: ViewerImage[], startIndex: number) => void = () => {};
  onOpenLink: (url: string) => void = () => {};
  onDohApplied: () => void = () => {};
  onOpenUser: (user: User) => void = () => {};

  webFlow: WebFlowVisibility = new WebFlowVisibility();
  onTopicShown: (param: TopicDetailRouteParam) => void = () => {};
  onTopicHidden: (param: TopicDetailRouteParam) => void = () => {};
  navPathStack: NavPathStack = new NavPathStack();
  private overlayBack: RouteOverlayBack = new RouteOverlayBack();
  private webBackRoute?: WebRouteParam;
  private webBack?: () => boolean;

  build() {
    Navigation(this.navPathStack) {
      SearchOverlay({
        bridge: this.bridge,
        isArkWebReady: this.isArkWebReady,
        onClose: () => {
          // 结果页的取消不能越过新打开的详情或编辑器。
          if (this.navPathStack.size() === 0) this.closeSearchFlow();
        },
        onOpenTopic: (topic: Topic) => {
          this.openTopic(topic);
        },
        // 未读徽标:在搜索自己的栈里 push 带楼号的详情页,与首页的未读跳转语义一致。
        onOpenTopicAtPost: (topic: Topic, postNumber: number) => {
          this.openTopicAtPost(topic, postNumber);
        },
        // 「用户」类型的搜索结果:在搜索自己的栈里 push 个人主页,不关搜索页。
        onOpenUser: (user: User) => {
          this.openUserProfile(user.username, user.displayName ?? '', user.avatarTemplate ?? '', user.id);
        }
      })
    }
    .width('100%')
    .height('100%')
    .hideTitleBar(true)
    .mode(NavigationMode.Stack)
    .navDestination(this.NavDestinationBuilder)
  }

  @Builder
  private NavDestinationBuilder(name: string, param: Object | undefined) {
    if ((name === SEARCH_FLOW_TOPIC_DETAIL || name === AppRouteName.TOPIC_DETAIL) && isTopicDetailRouteParam(param)) {
      NavDestination() {
        TopicAudiencePage({
          param: param as TopicDetailRouteParam,
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          readUser: () => this.currentUser,
          registerOverlayBack: (handler: () => boolean) => this.overlayBack.bind(param as TopicDetailRouteParam, handler),
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenChallenge: () => {
            this.onOpenChallenge();
          },
          onOpenImages: (images: ViewerImage[], startIndex: number) => {
            this.onOpenImages(images, startIndex);
          },
          onOpenLink: (url: string) => {
            this.handleOpenLink(url);
          },
          onOpenUser: (user: User) => {
            this.openUserProfile(user.username, user.displayName ?? '', user.avatarTemplate ?? '', user.id);
          }
        })
      }
      .hideTitleBar(true)
      .onBackPressed(() => this.consumeBack(param))
      .onShown(() => { this.onTopicShown(param as TopicDetailRouteParam); })
      .onHidden(() => { this.onTopicHidden(param as TopicDetailRouteParam); })
      .backgroundColor($r('app.color.topic_detail_page_bg'))
    } else if ((name === SEARCH_FLOW_USER_PROFILE || name === AppRouteName.USER_PROFILE) && isUserProfileRouteParam(param)) {
      NavDestination() {
        UserProfilePage({
          bridge: this.bridge,
          isRouteActive: () => this.isCurrentRoute(param),
          registerOverlayBack: (handler: () => boolean) => this.overlayBack.bind(param as UserProfileRouteParam, handler),
          isArkWebReady: this.isArkWebReady,
          username: (param as UserProfileRouteParam).username,
          seedDisplayName: (param as UserProfileRouteParam).displayName ?? '',
          seedAvatarTemplate: (param as UserProfileRouteParam).avatarTemplate ?? '',
          seedUserId: (param as UserProfileRouteParam).userId ?? 0,
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.navPathStack.pushPath(new NavPathInfo(
              SEARCH_FLOW_TOPIC_DETAIL,
              buildTopicDetailRouteParam(topicId, undefined, title, postNumber, postNumber !== undefined)
            ));
          },
          onOpenActivity: (username: string, filter: string, title: string) => {
            this.navPathStack.pushPath(new NavPathInfo(
              SEARCH_FLOW_ACTIVITY,
              buildActivityRouteParam(username, filter, title)
            ));
          },
          onOpenBadges: (username: string, badgeCount: number) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_BADGES, buildBadgesRouteParam(username, badgeCount)));
          },
          onOpenSolved: (username: string, solvedCount: number) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_SOLVED, buildSolvedRouteParam(username, solvedCount)));
          },
          onOpenBoosts: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_USER_HISTORY,
              buildUserHistoryRouteParam(username, 'boosts', `Boost · ${username}`)));
          },
          onOpenReactions: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_USER_HISTORY,
              buildUserHistoryRouteParam(username, 'reactions', `回应 · ${username}`)));
          },
          onOpenVotes: (username: string) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_USER_HISTORY,
              buildUserHistoryRouteParam(username, 'votes', `投票 · ${username}`)));
          },
          onOpenFollowList: (username: string, kind: string, title: string) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_FOLLOW_LIST,
              buildFollowListRouteParam(username, kind, title)));
          },
          // 互动圈头像可点:递归 push 同一路由,栈自然记住来路。
          onOpenUser: (username: string, displayName: string, avatarTemplate: string, userId: number) => {
            this.openUserProfile(username, displayName, avatarTemplate, userId);
          },
          onOpenWeb: (url: string, title?: string) => {
            this.openWebPage(url, title);
          },
          // 简介/网站里的链接:可能是站内帖子、他人主页,也可能是外站,交给搜索栈内的统一路由。
          onOpenLink: (url: string) => {
            this.handleOpenLink(url);
          }
        })
      }
      .hideTitleBar(true)
      .onBackPressed(() => this.consumeBack(param))
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_ACTIVITY && isActivityRouteParam(param)) {
      NavDestination() {
        ActivityListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as ActivityRouteParam).username,
          filter: (param as ActivityRouteParam).filter,
          pageTitle: (param as ActivityRouteParam).title,
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.navPathStack.pushPath(new NavPathInfo(
              SEARCH_FLOW_TOPIC_DETAIL,
              buildTopicDetailRouteParam(topicId, undefined, title, postNumber, postNumber !== undefined)
            ));
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_BADGES && isBadgesRouteParam(param)) {
      NavDestination() {
        BadgesPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as BadgesRouteParam).username,
          badgeCount: (param as BadgesRouteParam).badgeCount,
          onBack: () => {
            this.consumeBack(param);
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_SOLVED && isSolvedRouteParam(param)) {
      NavDestination() {
        SolvedPostsPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as SolvedRouteParam).username,
          solvedCount: (param as SolvedRouteParam).solvedCount,
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.navPathStack.pushPath(new NavPathInfo(
              SEARCH_FLOW_TOPIC_DETAIL,
              buildTopicDetailRouteParam(topicId, undefined, title, postNumber, postNumber !== undefined)
            ));
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_USER_HISTORY && isUserHistoryRouteParam(param)) {
      NavDestination() {
        UserHistoryListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as UserHistoryRouteParam).username,
          kind: (param as UserHistoryRouteParam).kind,
          pageTitle: (param as UserHistoryRouteParam).title,
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenTopic: (topicId: number, title: string, postNumber?: number) => {
            this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_TOPIC_DETAIL,
              buildTopicDetailRouteParam(topicId, undefined, title, postNumber, postNumber !== undefined)));
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_FOLLOW_LIST && isFollowListRouteParam(param)) {
      NavDestination() {
        FollowersListPage({
          bridge: this.bridge,
          isArkWebReady: this.isArkWebReady,
          username: (param as FollowListRouteParam).username,
          kind: (param as FollowListRouteParam).kind,
          pageTitle: (param as FollowListRouteParam).title,
          onBack: () => {
            this.consumeBack(param);
          },
          onOpenUser: (user: User) => {
            this.openUserProfile(user.username, user.displayName ?? '', user.avatarTemplate ?? '', user.id);
          }
        })
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    } else if (name === SEARCH_FLOW_RED_ENVELOPE && isRedEnvelopeRouteParam(param)) {
      RedEnvelopePage({
        envelopeId: (param as RedEnvelopeRouteParam).id,
        searchHost: true,
        // 浮层消费返回时红包页仍可见；只有真正退栈才提前暂停读取。
        onConsumeOverlayBack: () => !this.isCurrentRoute(param) || this.onConsumeOverlayBack(),
        onBack: () => { if (this.isCurrentRoute(param)) this.navPathStack.pop(); },
        onOpenDoh: () => {
          this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DOH_SETTINGS, buildDohSettingsRouteParam('credit')));
        },
        onOpenWeb: (url: string) => {
          this.openWebPage(url);
        }
      })
    } else if (name === AppRouteName.WEB && isWebRouteParam(param)) {
      WebDestination({
        flow: this.webFlow,
        onConsumeOverlayBack: () => !this.isCurrentRoute(param) || this.onConsumeOverlayBack(),
        isTop: () => this.isCurrentRoute(param),
        param: param as WebRouteParam,
        onClose: () => { if (this.isCurrentRoute(param)) this.popWebPage(); },
        onBackReady: (handler: () => boolean) => {
          this.webBackRoute = param as WebRouteParam;
          this.webBack = handler;
        },
        onOpenDoh: () => { this.navPathStack.pushPath(new NavPathInfo(AppRouteName.DOH_SETTINGS, buildDohSettingsRouteParam('web'))); }
      })
    } else if (name === AppRouteName.DOH_SETTINGS) {
      NavDestination() {
        DohSettingsPage({ onBack: () => { this.consumeBack(param); }, onDohApplied: () => { this.onDohApplied(); } })
      }
      .hideTitleBar(true)
      .onBackPressed(() => this.consumeBack(param))
      .backgroundColor($r('app.color.page_bg'))
    } else {
      NavDestination() {
        Column() {
          Text('页面不存在')
            .fontSize(16)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
      }
      .hideTitleBar(true)
      .backgroundColor($r('app.color.page_bg'))
    }
  }

  private openTopic(topic: Topic): void {
    this.navPathStack.pushPath(new NavPathInfo(
      SEARCH_FLOW_TOPIC_DETAIL,
      buildTopicDetailRouteParam(topic.id, topic.slug, topic.title)
    ));
  }

  // 带楼号打开:targetPostNumber 由详情页解释为「定位到该楼」。
  // highlightTarget 不传(=false):未读徽标入口只画「上次访问」红线,不闪烁高亮 ——
  // 高亮是给通知跳转用的,未读入口闪一下反而像出了错。
  private openTopicAtPost(topic: Topic, postNumber: number): void {
    this.navPathStack.pushPath(new NavPathInfo(
      SEARCH_FLOW_TOPIC_DETAIL,
      buildTopicDetailRouteParam(topic.id, topic.slug, topic.title, postNumber)
    ));
  }

  private handleBackTickChanged(): void {
    if (this.consumeBack()) {
      return;
    }
    // @Watch 正处于 AppStorage 状态刷新事务中，直接关闭会吞掉外层 opacity 动画。
    // 下一任务再进入与“取消”按钮相同的普通关闭路径，让淡出动画正常起播。
    const revision = this.currentFlow();
    setTimeout(() => {
      if (revision === this.currentFlow() && this.navPathStack.size() === 0) this.closeSearchFlow();
    }, 0);
  }

  private isCurrentRoute(param: Object | undefined): boolean {
    const size = this.navPathStack.size();
    return this.currentFlow() >= 0 && param !== undefined && size > 0 && this.navPathStack.getParamByIndex(size - 1) === param;
  }

  private consumeBack(param?: Object): boolean {
    if (this.currentFlow() < 0 || (param !== undefined && !this.isCurrentRoute(param))) return true;
    if (this.onConsumeOverlayBack()) return true;
    const size = this.navPathStack.size();
    if (size > 0) {
      const top = this.navPathStack.getParamByIndex(size - 1) as Object | undefined;
      if (this.overlayBack.consume(top)) return true;
      if (this.webBackRoute && top === this.webBackRoute) {
        if (this.webBack?.()) return true;
        this.popWebPage();
        return true;
      }
      this.navPathStack.pop();
      return true;
    }
    return false;
  }

  private popWebPage(): void {
    this.webBack = undefined;
    this.webBackRoute = undefined;
    this.navPathStack.pop();
  }

  private closeSearchFlow(): void {
    if (this.currentFlow() >= 0) this.onClose();
  }

  // 正文里点链接:凡是「导航」都留在搜索自己的栈里,不关搜索页。
  // 原先只有 WEB 走站内 push,帖子链接 / @提及 一律 onClose() 交给外层,
  // 于是正文里点个 @某人,整个搜索结果就没了——与「点帖子能返回」自相矛盾。
  private handleOpenLink(url: string): void {
    const target: LinkTarget = LinkRouter.resolve(url);
    if (target.kind === LinkTargetKind.USER_SECTION) {
      this.navPathStack.pushPath(buildUserSectionPath(target));
      return;
    }
    if (target.kind === LinkTargetKind.RED_ENVELOPE && target.redEnvelopeId) {
      this.navPathStack.pushPath(new NavPathInfo(SEARCH_FLOW_RED_ENVELOPE, buildRedEnvelopeRouteParam(target.redEnvelopeId)));
      return;
    }
    if (target.kind === LinkTargetKind.TOPIC && target.topicId !== undefined) {
      // 标题从链接里拿不到,留空由详情页自己加载;带楼号的链接落地即高亮该楼(对齐官网 anchor)。
      this.navPathStack.pushPath(new NavPathInfo(
        SEARCH_FLOW_TOPIC_DETAIL,
        buildTopicDetailRouteParam(target.topicId, undefined, '', target.postNumber, target.postNumber !== undefined)
      ));
      return;
    }
    if (target.kind === LinkTargetKind.USER && target.username !== undefined) {
      this.openUserProfile(target.username, '', '', 0);
      return;
    }
    if (target.kind === LinkTargetKind.DOWNLOAD) {
      // 下载是个动作不是跳转,交给外层触发原生下载即可,更没有理由把搜索页关掉。
      this.onOpenLink(url);
      return;
    }
    if (target.url.length === 0) {
      return;
    }
    this.openWebPage(target.url);
  }

  private openWebPage(url: string, title: string = ''): void {
    const param: WebRouteParam | undefined = buildWebRouteParam(url, title);
    if (param) this.navPathStack.pushPath(new NavPathInfo(AppRouteName.WEB, param));
  }

  // 帖子详情里点头像也走站内 push,与「搜索结果点用户」一致:
  // 原来是 onClose() + onOpenUser() 关掉整个搜索页再去主页,返回时搜索结果就没了。
  private openUserProfile(username: string, displayName: string, avatarTemplate: string, userId: number): void {
    if (username.length === 0) {
      return;
    }
    this.navPathStack.pushPath(new NavPathInfo(
      SEARCH_FLOW_USER_PROFILE,
      buildUserProfileRouteParam(username, displayName, avatarTemplate, userId)
    ));
  }
}
