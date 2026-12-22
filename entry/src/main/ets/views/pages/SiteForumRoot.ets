import { common } from '@kit.AbilityKit';
import { ACTIVE_FORUM_NAME_KEY, IMAGE_VIEWER_BACK_TICK_KEY, IMAGE_VIEWER_VISIBLE_KEY, SETTINGS_DOH_TICK, bumpTick } from '../../common/constants/StorageKeys';
import { CurrentSite } from '../../services/site/CurrentSite';
import { ForumProvider } from '../../services/site/ForumProvider';
import { DohManager } from '../../services/network/DohManager';
import { ImageViewer, ViewerImage } from '../components/ImageViewer';
import { NexusSitePage } from './NexusSitePage';
import { WebViewPage } from './WebViewPage';
import { SettingsPage } from './SettingsPage';
import { ForumsPage } from './ForumsPage';
import { NetworkSettingsPage } from './NetworkSettingsPage';
import { StorageSettingsPage } from './StorageSettingsPage';
import { ReadingFontSizeSettingsPage } from './ReadingFontSizeSettingsPage';
import { TopicListStyleSettingsPage } from './TopicListStyleSettingsPage';
import { DohSettingsPage } from './DohSettingsPage';
import { SiteSearchPage } from './SiteSearchPage';
import { SiteComposerPage } from './SiteComposerPage';
import { SiteDraftsPage } from './SiteDraftsPage';
import { SiteAccountPage } from './SiteAccountPage';
import { SiteAccountRoute, SiteAccountPagePolicy, SiteAccountClassification } from '../../services/site/reader/SiteAccountPagePolicy';
import { SiteDraftPrefs } from '../../services/site/reader/SiteDraftPrefs';
import { DiscuzSitePolicy } from '../../services/site/discuz/DiscuzSitePolicy';
import { NexusSitePolicy } from '../../services/site/nexus/NexusSitePolicy';

interface SiteComposerRoute { url: string; title: string; reload: () => void; back: () => boolean; }
class SiteReaderRoute {
  url: string;
  account: boolean;
  constructor(url: string, account: boolean = false) { this.url = url; this.account = account; }
  back: () => boolean = () => false;
  reload: () => void = () => {};
  resume: () => void = () => {};
}
class SiteSearchRoute { reload: () => void = () => {}; }
class NativeAccountRoute {
  route: SiteAccountRoute;
  reload: () => void = () => {};
  constructor(route: SiteAccountRoute) { this.route = { kind: route.kind, url: route.url, explicit: route.explicit === true }; }
}

/** 不使用 Discourse API 的主站。站点切换由 Index 重建整个根页。 */
@Component
export struct SiteForumRoot {
  baseUrl: string = '';
  onBackReady: (handler: () => boolean) => void = () => {};
  @StorageProp(ACTIVE_FORUM_NAME_KEY) private siteName: string = '';
  @StorageProp(IMAGE_VIEWER_BACK_TICK_KEY) private viewerBackTick: number = 0;
  @State private viewerImages: ViewerImage[] = [];
  @State private viewerStartIndex: number = 0;
  @State private viewerVisible: boolean = false;
  private navStack: NavPathStack = new NavPathStack();
  private readerBack: () => boolean = () => false;
  private readerReload: () => void = () => {};
  private webBack: () => boolean = () => false;
  private unsubscribeSite?: () => void = undefined;

  aboutToAppear(): void {
    DohManager.applyActive(this.getUIContext().getHostContext() as common.Context);
    this.onBackReady(() => this.consumeBack());
    this.unsubscribeSite = CurrentSite.subscribe(() => {
      this.closeViewer();
      DohManager.applyActive(this.getUIContext().getHostContext() as common.Context);
    });
  }

  aboutToDisappear(): void {
    this.unsubscribeSite?.();
    this.closeViewer();
  }

  build() {
    Stack() {
      Navigation(this.navStack) {
          NexusSitePage({
            url: ForumProvider.home(this.baseUrl), pageTitle: this.siteName, primaryRoot: true,
            canReadAccount: () => !this.viewerVisible && this.navStack.size() === 0,
            onOpenSettings: () => this.openSettings(),
            onOpenDrafts: () => { this.navStack.pushPath({ name: 'drafts' }); },
            onBackReady: (handler: () => boolean) => { this.readerBack = handler; },
            onReloadReady: (handler: () => void) => { this.readerReload = handler; },
            onOpenReader: (url: string) => this.openReader(url),
            onOpenAccountPage: () => this.openAccountPage(this.readerReload),
            onOpenAccountSection: (route: SiteAccountRoute) => this.openAccountSection(route),
            onOpenSearch: () => { this.navStack.pushPath({ name: 'search', param: new SiteSearchRoute() }); },
            onCompose: (url: string, title: string) => this.openComposer(url, title, this.readerReload),
            onOpenLink: (url: string) => { this.navStack.pushPath({ name: 'web', param: url }); },
            onOpenImages: (images: ViewerImage[], startIndex: number) => {
              this.viewerImages = images;
              this.viewerStartIndex = startIndex;
              this.viewerVisible = true;
              AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, true);
            }
          })
      }
      .navDestination(this.Destination)
      .hideTitleBar(true)
      .mode(NavigationMode.Stack)
      .width('100%').height('100%')
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])

      if (this.viewerVisible) {
        ImageViewer({ images: this.viewerImages, startIndex: this.viewerStartIndex,
          backTick: this.viewerBackTick, onClose: () => this.closeViewer() })
      }
    }
    .width('100%').height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private Destination(name: string, param: Object) {
    NavDestination() {
      if (name === 'reader') {
        NexusSitePage({ url: (param as SiteReaderRoute).url, pageTitle: this.siteName,
          embedded: true, nativeActions: true, accountFlow: (param as SiteReaderRoute).account,
          canReadAccount: () => !this.viewerVisible && this.navStack.getParamByIndex(this.navStack.size() - 1) === param,
          onBack: () => { this.navStack.pop(); },
          onBackReady: (handler: () => boolean) => { (param as SiteReaderRoute).back = handler; },
          onReloadReady: (handler: () => void) => { (param as SiteReaderRoute).reload = handler; },
          onOpenAccountPage: () => this.openAccountPage((param as SiteReaderRoute).reload),
          onOpenAccountSection: (route: SiteAccountRoute) => this.openAccountSection(route),
          onAccountComplete: () => this.finishAccount(param as SiteReaderRoute),
          onCompose: (url: string, title: string) => this.openComposer(url, title, (param as SiteReaderRoute).reload),
          onOpenLink: (url: string) => { this.navStack.pushPath({ name: 'web', param: url }); },
          onOpenImages: (images: ViewerImage[], startIndex: number) => {
            this.viewerImages = images; this.viewerStartIndex = startIndex; this.viewerVisible = true;
            AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, true);
          }
        })
      } else if (name === 'account-section') {
        SiteAccountPage({ baseUrl: this.baseUrl, siteName: this.siteName, route: (param as NativeAccountRoute).route,
          canReadAccount: () => !this.viewerVisible && this.navStack.getParamByIndex(this.navStack.size() - 1) === param,
          onBack: () => { this.navStack.pop(); },
          onReloadReady: (handler: () => void) => { (param as NativeAccountRoute).reload = handler; },
          onOpenAccountPage: () => this.openAccountPage((param as NativeAccountRoute).reload),
          onOpenAccountSection: (route: SiteAccountRoute) => this.openAccountSection(route),
          onOpenPage: (url: string) => this.openReader(url),
          onOpenWeb: (url: string) => { this.navStack.pushPath({ name: 'web', param: url }); },
          onOpenImages: (urls: string[], index: number) => {
            this.viewerImages = urls.map((url: string): ViewerImage => ({ url, fallbackUrl: url }));
            this.viewerStartIndex = index; this.viewerVisible = true;
            AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, true);
          }
        })
      } else if (name === 'search') {
        SiteSearchPage({ onBack: () => { this.navStack.pop(); },
          onLogin: () => this.openAccountPage((param as SiteSearchRoute).reload),
          onReloadReady: (handler: () => void) => { (param as SiteSearchRoute).reload = handler; },
          onOpenPage: (url: string) => this.openReader(url) })
      } else if (name === 'compose') {
        SiteComposerPage({ url: (param as SiteComposerRoute).url, title: (param as SiteComposerRoute).title,
          onBack: () => { this.navStack.pop(); },
          onBackReady: (handler: () => boolean) => { (param as SiteComposerRoute).back = handler; },
          onPublished: () => this.finishCompose(param as SiteComposerRoute) })
      } else if (name === 'drafts') {
        SiteDraftsPage({ baseUrl: this.baseUrl, siteName: this.siteName,
          onBack: () => { this.navStack.pop(); },
          onResume: (url: string, title: string, returnUrl: string) => this.resumeDraft(url, title, returnUrl) })
      } else if (name === 'settings') {
        SettingsPage({ siteReader: true, onBack: () => { this.navStack.pop(); },
          onOpenReadingFontSize: () => { this.navStack.pushPath({ name: 'reading-style' }); },
          onOpenTopicListStyle: () => { this.navStack.pushPath({ name: 'list-style' }); },
          onOpenForums: () => { this.navStack.pushPath({ name: 'forums' }); },
          onOpenNetwork: () => { this.navStack.pushPath({ name: 'network' }); },
          onOpenStorage: () => { this.navStack.pushPath({ name: 'storage' }); }
        })
      } else if (name === 'forums') {
        ForumsPage({ onBack: () => { this.navStack.pop(); } })
      } else if (name === 'network') {
        NetworkSettingsPage({ siteReader: true, onBack: () => { this.navStack.pop(); },
          onOpenDoh: () => { this.navStack.pushPath({ name: 'doh' }); } })
      } else if (name === 'doh') {
        DohSettingsPage({ onBack: () => { this.navStack.pop(); },
          onDohApplied: () => { bumpTick(SETTINGS_DOH_TICK); this.readerReload(); } })
      } else if (name === 'reading-style') {
        ReadingFontSizeSettingsPage({ onBack: () => { this.navStack.pop(); } })
      } else if (name === 'list-style') {
        TopicListStyleSettingsPage({ onBack: () => { this.navStack.pop(); } })
      } else if (name === 'storage') {
        StorageSettingsPage({ onBack: () => { this.navStack.pop(); } })
      } else if (name === 'web') {
        WebViewPage({ url: param as string, onBack: () => { this.navStack.pop(); },
          onBackReady: (handler: () => boolean) => { this.webBack = handler; } })
      }
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg_gray'))
    .onBackPressed(() => this.destinationBack(name, param))
  }

  private openSettings(): void {
    this.navStack.pushPath({ name: 'settings' });
  }

  private openReader(url: string): void {
    if (!(ForumProvider.kind(this.baseUrl) === 'discuz' ? DiscuzSitePolicy.isReadUrl(url) : NexusSitePolicy.isReadUrl(url))) return;
    this.navStack.pushPath({ name: 'reader', param: new SiteReaderRoute(url) });
  }

  private openAccountSection(route: SiteAccountRoute): void {
    if (ForumProvider.kind(route.url) !== ForumProvider.kind(this.baseUrl)) return;
    const classified: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(route.url);
    if (!classified || classified.kind !== route.kind) return;
    this.navStack.pushPath({ name: 'account-section', param: new NativeAccountRoute(route) });
  }

  private openAccountPage(resume: () => void): void {
    const url: string = ForumProvider.kind(this.baseUrl) === 'discuz' ?
      'https://www.52pojie.cn/member.php?mod=logging&action=login' : 'https://www.tangpt.top/login.php';
    const route: SiteReaderRoute = new SiteReaderRoute(url, true);
    route.resume = resume;
    this.navStack.pushPath({ name: 'reader', param: route });
  }

  private openComposer(url: string, title: string, reload: () => void): void {
    const route: SiteComposerRoute = { url, title, reload, back: () => false };
    this.navStack.pushPath({ name: 'compose', param: route });
  }

  private resumeDraft(url: string, title: string, returnUrl: string): void {
    if (!SiteDraftPrefs.accepts(this.baseUrl, url)) return;
    this.openComposer(url, title, () => this.openReader(returnUrl));
  }

  private finishCompose(route: SiteComposerRoute): void {
    if (this.navStack.getParamByIndex(this.navStack.size() - 1) !== route) return;
    this.navStack.pop();
    route.reload();
  }

  private finishAccount(route: SiteReaderRoute): void {
    if (this.navStack.getParamByIndex(this.navStack.size() - 1) !== route) return;
    this.navStack.pop();
    route.resume();
  }

  private destinationBack(name: string, param: Object): boolean {
    if (this.viewerVisible) { bumpTick(IMAGE_VIEWER_BACK_TICK_KEY); return true; }
    if (name === 'reader') return (param as SiteReaderRoute).back();
    if (name === 'compose') return (param as SiteComposerRoute).back();
    return name === 'web' && this.webBack();
  }

  private closeViewer(): void {
    this.viewerVisible = false;
    AppStorage.setOrCreate(IMAGE_VIEWER_VISIBLE_KEY, false);
  }

  private consumeBack(): boolean {
    return this.navStack.size() === 0 && this.readerBack();
  }
}
