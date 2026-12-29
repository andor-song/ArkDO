import { common } from '@kit.AbilityKit';
import { DohProfiles, PREF_KEY_SERVERS } from '../network/DohProfiles';

const MODE_KEY: string = 'linux_do_launch_mode';

// 只记录启动方式，不记录身份。旧安装可能仍有可恢复的登录，未知状态不能当作匿名。
export class NativeGuestPolicy {
  static initialize(context: common.Context): void {
    try {
      const store = DohProfiles.getStore(context);
      // 历史版本每次启动主窗口都初始化解析器。独立公开阅读窗口只写站点信息，不能据此误判。
      if (store.getSync(MODE_KEY, '') === '' && store.getSync(PREF_KEY_SERVERS, '') === '') {
        NativeGuestPolicy.remember(context, true);
      }
    } catch (_) {
      // 无法读取时维持原有会话检查。
    }
  }

  static eligible(context: common.Context): boolean {
    try {
      return DohProfiles.getStore(context).getSync(MODE_KEY, '') === 'guest';
    } catch (_) {
      return false;
    }
  }

  static remember(context: common.Context, anonymous: boolean): void {
    try {
      const store = DohProfiles.getStore(context);
      const mode = anonymous ? 'guest' : 'account';
      if (store.getSync(MODE_KEY, '') !== mode) {
        store.putSync(MODE_KEY, mode);
        store.flush().catch(() => {});
      }
    } catch (_) {
      // 启动提示持久化失败不应打断登录或登出。
    }
  }
}
