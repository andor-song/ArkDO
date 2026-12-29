import { Log } from '../logging/Log';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { webview } from '@kit.ArkWeb';
import { DohProfiles, DohResolveMode, DohSelection, DohServer, PREF_KEY_SERVERS, PREF_KEY_ENABLED, PREF_KEY_ACTIVE_ID, PREF_KEY_MODE } from './DohProfiles';
import { DOH_EDGE_ID, DOH_EDGE_URL, DOH_BUILTIN_ID, DOH_BUILTIN_URL, DOH_ALI_ID, DOH_ALI_URL, DOH_360_ID, DOH_DNSPOD_ID } from './DohProfiles';

const LOG_TAG: string = '[ArkDO][Doh]';
const PREF_KEY_ID_SEQ: string = 'doh_id_seq';

export type WebEngineResult = 'ok' | 'engineError' | 'dohError';

/**
 * 集中管理 DoH 配置:preferences 持久化服务器列表/当前选择/开关/模式,并把当前选择
 * 通过 webview.WebviewController.setHttpDns 下发到 ArkWeb 引擎(全 app 所有 Web 组件生效)。
 *
 * 入口可只初始化预设，访客由 NetworkKit 按请求读取；需要账号或显式网页时才初始化引擎。
 */
export class DohManager {
  private static engineReady: boolean = false;
  private static transientOwner: Object | undefined;

  static isWebEngineReady(): boolean {
    return DohManager.engineReady;
  }

  static ensureWebEngine(context: common.Context): WebEngineResult {
    if (!DohManager.engineReady) {
      try {
        webview.WebviewController.initializeWebEngine();
        DohManager.engineReady = true;
      } catch (_) {
        Log.e(`${LOG_TAG} initializeWebEngine failed`);
        return 'engineError';
      }
    }
    return DohManager.applyActive(context) ? 'ok' : 'dohError';
  }

  static init(context: common.Context, deferEngine: boolean = false): void {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const rawServers: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      if (rawServers.length === 0) {
        // 预选配置不等于启用。已有服务器列表的安装保留原来的开关和选择。
        const seed: DohServer[] = DohProfiles.builtinServers();
        store.putSync(PREF_KEY_SERVERS, JSON.stringify(seed));
        store.putSync(PREF_KEY_ACTIVE_ID, DOH_EDGE_ID);
        store.putSync(PREF_KEY_ENABLED, false);
        // L 站默认 SECURE_ONLY:首屏不踩污染系统 DNS。专用解析器在其他站点不生效。
        // challenges.cloudflare.com 的覆盖问题改由"过盾期间临时借用 AUTO"解决(见 applyTransientMode)。
        store.putSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY);
        store.flush();
      }
    } catch (err) {
      Log.e(`${LOG_TAG} init store failed: ${JSON.stringify(err)}`);
    }
    if (!deferEngine) DohManager.ensureWebEngine(context);
  }

  /** 读取全部服务器预设(内置项恒在列表首位)。 */
  static getServers(context: common.Context): DohServer[] {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const raw: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      const list: DohServer[] = DohProfiles.parseServers(raw);
      return list.length > 0 ? list : DohProfiles.builtinServers();
    } catch (err) {
      Log.e(`${LOG_TAG} read servers failed: ${JSON.stringify(err)}`);
      return DohProfiles.builtinServers();
    }
  }

  static getActiveId(context: common.Context): string {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      return store.getSync(PREF_KEY_ACTIVE_ID, DOH_EDGE_ID) as string;
    } catch (err) {
      return DOH_EDGE_ID;
    }
  }

  static isEnabled(context: common.Context): boolean {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      return store.getSync(PREF_KEY_ENABLED, false) === true;
    } catch (err) {
      return false;
    }
  }

  static getMode(context: common.Context): DohResolveMode {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const raw: string = store.getSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY) as string;
      return raw === DohResolveMode.AUTO ? DohResolveMode.AUTO : DohResolveMode.SECURE_ONLY;
    } catch (err) {
      return DohResolveMode.SECURE_ONLY;
    }
  }

  /** 便捷:返回当前选中的服务器(找不到则回退内置默认)。 */
  static getActiveServer(context: common.Context): DohServer {
    const activeId: string = DohManager.getActiveId(context);
    const servers: DohServer[] = DohManager.getServers(context);
    for (const server of servers) {
      if (server.id === activeId) {
        return server;
      }
    }
    return servers[0];
  }

  /** 当前保存的服务器是否适用于当前站点,独立于总开关。 */
  static isActiveServerAvailableForCurrentSite(context: common.Context): boolean {
    return DohManager.serverMatchesCurrentSite(DohManager.getActiveServer(context));
  }

  static setEnabled(context: common.Context, enabled: boolean): void {
    DohManager.putBool(context, PREF_KEY_ENABLED, enabled);
    DohManager.applyActive(context);
  }

  static setActive(context: common.Context, id: string): void {
    DohManager.putString(context, PREF_KEY_ACTIVE_ID, id);
    DohManager.applyActive(context);
  }

  static setMode(context: common.Context, mode: DohResolveMode): void {
    DohManager.putString(context, PREF_KEY_MODE, mode);
    DohManager.applyActive(context);
  }

  /** 新增自定义服务器;返回新建项(id 由持久化自增计数器生成,避免依赖时间/随机)。 */
  static addServer(context: common.Context, name: string, url: string): DohServer | undefined {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const seq: number = (store.getSync(PREF_KEY_ID_SEQ, 0) as number) + 1;
      const server: DohServer = {
        id: `custom-${seq}`,
        name: name,
        url: url,
        builtin: false
      };
      const servers: DohServer[] = DohManager.getServers(context);
      servers.push(server);
      store.putSync(PREF_KEY_ID_SEQ, seq);
      store.putSync(PREF_KEY_SERVERS, JSON.stringify(servers));
      store.flush();
      return server;
    } catch (err) {
      Log.e(`${LOG_TAG} add server failed: ${JSON.stringify(err)}`);
      return undefined;
    }
  }

  /** 删除自定义服务器;内置项拒删。若删的是当前选中项,回退到内置默认并重新下发。 */
  static removeServer(context: common.Context, id: string): void {
    if (id === DOH_BUILTIN_ID || id === DOH_EDGE_ID || id === DOH_ALI_ID ||
      id === DOH_360_ID || id === DOH_DNSPOD_ID) {
      return;
    }
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const servers: DohServer[] = DohManager.getServers(context).filter((s: DohServer) => s.id !== id);
      store.putSync(PREF_KEY_SERVERS, JSON.stringify(servers));
      if (DohManager.getActiveId(context) === id) {
        store.putSync(PREF_KEY_ACTIVE_ID, DOH_EDGE_ID);
      }
      store.flush();
    } catch (err) {
      Log.e(`${LOG_TAG} remove server failed: ${JSON.stringify(err)}`);
    }
    DohManager.applyActive(context);
  }

  /** 按当前站点下发用户选择；不改写用户保存的服务器、开关或模式。 */
  static applyActive(context: common.Context): boolean {
    if (!DohManager.applyMode(context)) return false;
    DohManager.transientOwner = undefined;
    return true;
  }

  static canUseAutomaticForExternalPage(context: common.Context): boolean {
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    return !!selected?.server && selected.mode === DohResolveMode.SECURE_ONLY &&
      DohManager.isLinuxDoServer(selected.server) && DohManager.serverMatchesCurrentSite(selected.server);
  }

  /** 仅改变 ArkWeb 全局解析模式。所有者用于避免网页退出时撤销更新的配置。 */
  static applyTransientMode(context: common.Context, mode: DohResolveMode, owner?: Object): boolean {
    if (!DohManager.applyMode(context, mode)) return false;
    DohManager.transientOwner = owner;
    return true;
  }

  static restoreTransientMode(context: common.Context, owner: Object): void {
    if (DohManager.transientOwner === owner) DohManager.applyActive(context);
  }

  private static applyMode(context: common.Context, override?: DohResolveMode): boolean {
    if (!DohManager.engineReady) return false;
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    if (!selected) {
      Log.e(`${LOG_TAG} stored DoH selection unavailable`);
      return false;
    }
    const active: DohServer | undefined = selected.server;
    try {
      if (!active || !DohManager.serverMatchesCurrentSite(active)) {
        // OFF 也需要合法 HTTPS 配置，否则旧的全局 DoH 会继续生效。
        webview.WebviewController.setHttpDns(webview.SecureDnsMode.OFF, DOH_ALI_URL);
        Log.i(`${LOG_TAG} setHttpDns OFF`);
      } else {
        const mode: DohResolveMode = override ?? selected.mode;
        const secureMode: webview.SecureDnsMode = mode === DohResolveMode.SECURE_ONLY
          ? webview.SecureDnsMode.SECURE_ONLY : webview.SecureDnsMode.AUTO;
        webview.WebviewController.setHttpDns(secureMode, active.url);
        Log.i(`${LOG_TAG} setHttpDns mode=${mode} transient=${override !== undefined}`);
      }
      return true;
    } catch (err) {
      Log.e(`${LOG_TAG} setHttpDns failed: ${JSON.stringify(err)}`);
      return false;
    }
  }

  private static isLinuxDoServer(server: DohServer): boolean {
    // 只限定内置专用项;公共预设和用户自定义服务器继续按用户选择应用。
    return (server.id === DOH_EDGE_ID && server.url === DOH_EDGE_URL) ||
      (server.id === DOH_BUILTIN_ID && server.url === DOH_BUILTIN_URL);
  }

  private static serverMatchesCurrentSite(server: DohServer): boolean {
    return AppConstants.HOST === LINUX_DO_HOST || !DohManager.isLinuxDoServer(server);
  }

  // ==================== 私有辅助 ====================

  private static putString(context: common.Context, key: string, value: string): void {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      store.putSync(key, value);
      store.flush();
    } catch (err) {
      Log.e(`${LOG_TAG} persist ${key} failed: ${JSON.stringify(err)}`);
    }
  }

  private static putBool(context: common.Context, key: string, value: boolean): void {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      store.putSync(key, value);
      store.flush();
    } catch (err) {
      Log.e(`${LOG_TAG} persist ${key} failed: ${JSON.stringify(err)}`);
    }
  }
}
