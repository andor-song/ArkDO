import { Configuration, UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { TopicListStylePrefs } from '../common/theme/TopicListStylePrefs';
import { ReadingFontSizePrefs } from '../common/theme/ReadingFontSizePrefs';
import { APP_IS_DARK_STORAGE_KEY, ThemeManager } from '../common/theme/ThemeManager';
import { CurrentSite } from '../services/site/CurrentSite';
import { NativeNetworkLifecycle } from '../services/network/NativeNetworkLifecycle';

// 桌面快捷方式直接启动访客窗口。不启动主客户端，不读取登录会话，不处理外部地址。
export default class PublicReaderAbility extends UIAbility {
  private readerWindow?: window.Window;
  private releaseNetworkWatch?: () => void;

  onCreate(): void {
    CurrentSite.init(this.context);
    this.releaseNetworkWatch = NativeNetworkLifecycle.acquire();
    ThemeManager.init(this.context);
    TopicListStylePrefs.load(this.context);
    ReadingFontSizePrefs.load(this.context);
  }

  onDestroy(): void {
    this.releaseNetworkWatch?.();
    this.releaseNetworkWatch = undefined;
  }

  onConfigurationUpdate(config: Configuration): void {
    ThemeManager.applyConfiguration(config);
    this.updateBars();
  }

  onForeground(): void {
    this.updateBars();
  }

  onWindowStageDestroy(): void {
    this.readerWindow = undefined;
  }

  private updateBars(): void {
    const color: string = AppStorage.get<boolean>(APP_IS_DARK_STORAGE_KEY) ? '#FFFFFF' : '#000000';
    this.readerWindow?.setWindowSystemBarProperties({
      statusBarContentColor: color,
      navigationBarContentColor: color
    }).catch(() => {});
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    // HDS 自行避让状态栏。仅配置当前窗口，不覆盖主客户端 ImmersiveWindow 的引用。
    try {
      this.readerWindow = stage.getMainWindowSync();
      this.readerWindow.setWindowLayoutFullScreen(true).catch(() => {});
      this.updateBars();
    } catch (_) {
      hilog.warn(0, 'PublicReader', 'Guest window settings unavailable');
    }
    stage.loadContent('pages/PublicReader', (err) => {
      if (err.code) {
        hilog.error(0, 'PublicReader', 'Failed to load public reader');
      }
    });
  }
}
