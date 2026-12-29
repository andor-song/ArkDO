import { common } from '@kit.AbilityKit';
import { AppRouteName } from '../navigation/AppRoutes';
import { PublicReaderPage } from '../views/pages/PublicReaderPage';

@Entry
@Component
struct PublicReader {
  private stack: NavPathStack = new NavPathStack();

  @Builder
  private destination(name: string, param: Object) {
    NavDestination() {
      PublicReaderPage({
        topicId: name === AppRouteName.PUBLIC_TOPIC ? param as number : 0,
        searchTerm: name === AppRouteName.PUBLIC_SEARCH ? param as string : '',
        onTopic: (id: number) => { this.stack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_TOPIC, id)); },
        onBack: () => { this.stack.pop(); }
      })
    }.hideTitleBar(true)
  }

  build() {
    Navigation(this.stack) {
      PublicReaderPage({
        onTopic: (id: number) => { this.stack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_TOPIC, id)); },
        onSearch: (term: string) => { this.stack.pushPath(new NavPathInfo(AppRouteName.PUBLIC_SEARCH, term)); },
        onBack: () => {
          const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
          context.terminateSelf().catch(() => {});
        }
      })
    }
    .navDestination(this.destination)
    .hideTitleBar(true)
    .mode(NavigationMode.Stack)
    .width('100%').height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
  }
}
