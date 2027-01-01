import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { ACTIVE_FORUM_NAME_KEY, ACTIVE_FORUM_TICK, ACTIVE_FORUM_URL_KEY, bumpTick } from '../../common/constants/StorageKeys';
import { ForumDef, ForumPrefs } from './ForumPrefs';
import { Log } from '../logging/Log';
import { SiteUrl } from './SiteUrl';
import { common } from '@kit.AbilityKit';

const LOG_TAG: string = '[ArkDO][CurrentSite]';

/**
 * 「当前论坛」的运行时状态。全 app 站点相关地址的唯一事实来源。
 *
 * 依赖方向:CurrentSite → AppConstants(单向 setActiveSite 推入)。AppConstants 不反向
 * import 站点模块,否则成环。
 *
 * ## epoch(代次)
 * 兼容旧版回调时，即使 Linux.DO 地址不变，论坛记录的 id 也可能变化。
 * 请求发起时记下代次，回调时丢弃旧代次的响应，不能只比较地址。
 */
export class CurrentSite {
  private static active: ForumDef | undefined = undefined;
  private static epochValue: number = 0;
  private static listeners: Array<() => void> = [];

  // ==================== 生命周期 ====================

  /** 在任何网络初始化之前无损迁移到 Linux.DO，保留旧论坛及其分区数据。 */
  static init(context: common.Context): void {
    CurrentSite.apply(ForumPrefs.linuxForum(context));
    Log.i(`${LOG_TAG} init: Linux.DO`);
  }

  /** 发行版不支持切换主站；旧回调也不能重新激活磁盘上保留的其他论坛。 */
  static switchTo(context: common.Context, forum: ForumDef): boolean {
    if (forum.baseUrl !== `https://${LINUX_DO_HOST}`) {
      return false;
    }
    const before: ForumDef | undefined = CurrentSite.active;
    const picked: ForumDef = ForumPrefs.linuxForum(context);
    if (before && before.id === picked.id && before.baseUrl === picked.baseUrl) {
      return false;
    }
    CurrentSite.apply(picked);
    CurrentSite.epochValue += 1;
    CurrentSite.notify();
    return true;
  }

  /** 兼容旧版管理回调，但删除/编辑数据后仍只启用 Linux.DO。 */
  static reconcile(context: common.Context): void {
    const before: ForumDef | undefined = CurrentSite.active;
    const picked: ForumDef = ForumPrefs.linuxForum(context);
    CurrentSite.apply(picked);
    if (!before || before.baseUrl !== picked.baseUrl || before.id !== picked.id) {
      CurrentSite.epochValue += 1;
      CurrentSite.notify();
    }
  }

  static refreshActive(context: common.Context): void {
    CurrentSite.reconcile(context);
  }

  // ==================== 读取 ====================

  /** 论坛是否已初始化。未初始化时不应发起任何站点请求。 */
  static get isConfigured(): boolean {
    return CurrentSite.active !== undefined;
  }

  static get forum(): ForumDef | undefined {
    const active = CurrentSite.active;
    if (!active) return undefined;
    return { id: active.id, name: active.name, baseUrl: active.baseUrl };
  }

  /** 站点根地址,带协议、无尾斜杠。未配置时为空串。 */
  static get baseUrl(): string {
    const forum: ForumDef | undefined = CurrentSite.active;
    return forum ? forum.baseUrl : '';
  }

  static get host(): string {
    const forum: ForumDef | undefined = CurrentSite.active;
    return forum ? SiteUrl.hostOf(forum.baseUrl) : '';
  }

  /** 展示名。未配置时返回 App 名,免得界面上出现空标题。 */
  static get displayName(): string {
    const forum: ForumDef | undefined = CurrentSite.active;
    return forum ? forum.name : AppConstants.APP_NAME;
  }

  /** 当前代次。发请求时记下它,回调里用 isCurrentEpoch 校验。 */
  static get epoch(): number {
    return CurrentSite.epochValue;
  }

  /** 发起时的代次是否仍然有效。代次已变更时必须丢弃该响应。 */
  static isCurrentEpoch(epoch: number): boolean {
    return epoch === CurrentSite.epochValue;
  }

  /** 当前站点是否为 linux.do。专属能力的判定基准,详见 SiteCapabilities。 */
  static get isLinuxDo(): boolean {
    return CurrentSite.baseUrl === `https://${LINUX_DO_HOST}`;
  }

  // ==================== 变更订阅 ====================

  /**
   * 订阅站点记录变更。返回取消订阅的函数 —— 页面在 aboutToDisappear 里务必调用,
   * 否则被销毁的页面还会被回调,拿着失效的 this 写状态。
   */
  static subscribe(listener: () => void): () => void {
    CurrentSite.listeners.push(listener);
    return () => {
      const kept: Array<() => void> = [];
      for (let index: number = 0; index < CurrentSite.listeners.length; index++) {
        if (CurrentSite.listeners[index] !== listener) {
          kept.push(CurrentSite.listeners[index]);
        }
      }
      CurrentSite.listeners = kept;
    };
  }

  // ==================== 内部 ====================

  // 向 AppConstants 注入根地址和主机名，派生登录、验证等地址，同时更新 UI 的 AppStorage 镜像。
  private static apply(forum: ForumDef | undefined): void {
    CurrentSite.active = forum;
    const baseUrl: string = forum ? forum.baseUrl : '';
    AppConstants.setActiveSite(baseUrl, forum ? SiteUrl.hostOf(forum.baseUrl) : '');
    AppStorage.setOrCreate(ACTIVE_FORUM_URL_KEY, baseUrl);
    AppStorage.setOrCreate(ACTIVE_FORUM_NAME_KEY, forum ? forum.name : '');
    bumpTick(ACTIVE_FORUM_TICK);
  }

  // 逐个通知，避免一个订阅者抛异常影响后续订阅者。
  private static notify(): void {
    const snapshot: Array<() => void> = CurrentSite.listeners.slice();
    for (let index: number = 0; index < snapshot.length; index++) {
      try {
        snapshot[index]();
      } catch (err) {
        Log.e(`${LOG_TAG} listener failed: ${JSON.stringify(err)}`);
      }
    }
  }
}
