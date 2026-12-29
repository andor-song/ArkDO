import { common } from '@kit.AbilityKit';
import { PublicReaderPage } from '../views/pages/PublicReaderPage';

@Entry
@Component
struct PublicReader {
  private stack: NavPathStack = new NavPathStack();

  @Builder
  private destination(name: string, param: Object) {
    NavDestination() {
      PublicReaderPage({
        topicId: param as number,
        onBack: () => { this.stack.pop(); }
      })
    }.hideTitleBar(true)
  }

  build() {
    Navigation(this.stack) {
      PublicReaderPage({
        onTopic: (id: number) => { this.stack.pushPath(new NavPathInfo('publicTopic', id)); },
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
