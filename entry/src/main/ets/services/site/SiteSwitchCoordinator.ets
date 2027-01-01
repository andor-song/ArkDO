import { CategoryIndex } from './CategoryIndex';
import { CurrentSite } from './CurrentSite';
import { DohManager } from '../network/DohManager';
import { LoginGate } from '../session/LoginGate';
import { Log } from '../logging/Log';
import { common } from '@kit.AbilityKit';

const LOG_TAG: string = '[ArkDO][SiteSwitch]';

/**
 * 兼容旧版站点变更回调。先清版块缓存和用户权限，重置应用登录标记（不动 Cookie），
 * 再应用 DoH 设置。仅当 Linux.DO 已就绪时才调用传输重载回调，避免请求沿用旧状态。
 * 代次由 CurrentSite 管理，请求方用 isCurrentEpoch 丢弃过期响应。
 */
export class SiteSwitchCoordinator {
  /**
   * 在 CurrentSite 更新站点记录后调用。
   * 重载回调可在传输未就绪时直接返回 false。
   */
  static afterSwitch(context: common.Context, reloadTransport: () => boolean): void {
    const target: string = CurrentSite.baseUrl;
    Log.i(`${LOG_TAG} begin target=${target} epoch=${CurrentSite.epoch}`);

    CategoryIndex.clearCache();
    LoginGate.clearUserPrivileges();

    // 仅在原本已登录时重置标记，避免重复通知订阅者。
    if (LoginGate.isLoggedIn()) {
      LoginGate.setLoggedIn(false);
      Log.i(`${LOG_TAG} login flag reset (cookies untouched)`);
    }

    try {
      DohManager.applyActive(context);
    } catch (err) {
      Log.e(`${LOG_TAG} re-apply DoH failed: ${JSON.stringify(err)}`);
    }

    if (!CurrentSite.isLinuxDo) {
      Log.i(`${LOG_TAG} Linux.DO not ready, skip host reload`);
      return;
    }
    const ok: boolean = reloadTransport();
    Log.i(`${LOG_TAG} host reload issued ok=${ok}`);
  }
}
