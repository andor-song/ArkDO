import { Log } from '../logging/Log';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { webview } from '@kit.ArkWeb';

const LOG_TAG: string = '[ArkDO][Doh]';
const PREF_STORE_NAME: string = 'app_settings';
const PREF_KEY_SERVERS: string = 'doh_servers';
const PREF_KEY_ACTIVE_ID: string = 'doh_active_id';
const PREF_KEY_ENABLED: string = 'doh_enabled';
const PREF_KEY_MODE: string = 'doh_mode';
const PREF_KEY_ID_SEQ: string = 'doh_id_seq';

/**
 * 内置 DoH:不可删除,首次启动种子数据,也是删除 active 后的兜底。
 * 新安装默认使用系统 DNS。开关打开后使用所选预设；五条内置项缺失时自动补回。
 * 阿里云/360/DNSPod 为国内国情优选预设(供切进/测速),arkdo 为备用预设。
 */
export const DOH_EDGE_ID: string = 'builtin-edge';
const DOH_EDGE_NAME: string = '论坛优选';
const DOH_EDGE_URL: string = 'https://edge.47258.xyz/linuxdo';

// 保留原 id 兼容旧安装(旧版持久化里 active/列表都引用它);现降为第二预设。
export const DOH_BUILTIN_ID: string = 'builtin-default';

// 国内三家主流 DoH(参考 veegn 实测:阿里 ~87ms / 360 ~118ms / 腾讯 ~204ms)。
// 对普通域名解析快且稳;但 linux.do 这条记录在国内被污染(实测返回 Facebook/Twitter/Dropbox 的 IP、
// 连接超时),故不设为默认激活项 —— 默认仍是 edge(解析 linux.do 真 IP 的唯一可靠来源)。
// 它们作为「国情优选」入口提供给用户切进/测速,尤其适合解析 github/cdn 这类未被污染的大厂域名。
export const DOH_ALI_ID: string = 'builtin-ali';
const DOH_ALI_NAME: string = '阿里云 DNS';
const DOH_ALI_URL: string = 'https://dns.alidns.com/dns-query';

export const DOH_360_ID: string = 'builtin-360';
const DOH_360_NAME: string = '360 安全 DNS';
const DOH_360_URL: string = 'https://doh.360.cn/dns-query';

export const DOH_DNSPOD_ID: string = 'builtin-dnspod';
const DOH_DNSPOD_NAME: string = '腾讯 DNSPod';
const DOH_DNSPOD_URL: string = 'https://doh.pub/dns-query';

const DOH_BUILTIN_NAME: string = '论坛备用';
const DOH_BUILTIN_URL: string = 'https://arkdo.ddd.oaifree.com/query-dns';

/** DoH 解析模式:AUTO 失败回退系统 DNS(稳妥);SECURE_ONLY 只用 DoH,失败即加载失败。 */
export enum DohResolveMode {
  AUTO = 'auto',
  SECURE_ONLY = 'secure_only'
}

/** 一条 DoH 服务器预设。latencyMs 仅内存态(测速结果),不参与持久化。 */
export interface DohServer {
  id: string;
  name: string;
  url: string;
  builtin: boolean;
}

/**
 * 集中管理 DoH 配置:preferences 持久化服务器列表/当前选择/开关/模式,并把当前选择
 * 通过 webview.WebviewController.setHttpDns 下发到 ArkWeb 引擎(全 app 所有 Web 组件生效)。
 *
 * setHttpDns 是全局静态方法。EntryAbility 在当前站点与引擎初始化后调用 init,
 * 根页挂载与切站时重新下发,避免 L 站专用解析器影响其他论坛。
 */
export class DohManager {
  /** @throws { Error } 存储不可用；调用方捕获并保留默认配置。 */
  private static getStore(context: common.Context): preferences.Preferences {
    return preferences.getPreferencesSync(context, { name: PREF_STORE_NAME });
  }

  /** 应用启动时调用:首次无记录则写入内置默认并选中;随后把当前选择下发引擎。 */
  static init(context: common.Context): void {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      const rawServers: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      if (rawServers.length === 0) {
        // 预选配置不等于启用。已有服务器列表的安装保留原来的开关和选择。
        const seed: DohServer[] = DohManager.builtinServers();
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
    DohManager.applyActive(context);
  }

  /** 读取全部服务器预设(内置项恒在列表首位)。 */
  static getServers(context: common.Context): DohServer[] {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      const raw: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      const list: DohServer[] = DohManager.parseServers(raw);
      return list.length > 0 ? list : DohManager.builtinServers();
    } catch (err) {
      Log.e(`${LOG_TAG} read servers failed: ${JSON.stringify(err)}`);
      return DohManager.builtinServers();
    }
  }

  static getActiveId(context: common.Context): string {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      return store.getSync(PREF_KEY_ACTIVE_ID, DOH_EDGE_ID) as string;
    } catch (err) {
      return DOH_EDGE_ID;
    }
  }

  static isEnabled(context: common.Context): boolean {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      return store.getSync(PREF_KEY_ENABLED, false) === true;
    } catch (err) {
      return false;
    }
  }

  // NetworkKit 的 dnsOverHttps 没有 ArkWeb SECURE_ONLY 等价开关。严格模式或读取失败时
  // 返回 undefined 阻止访客请求，只有明确关闭才用空串指示系统 DNS。不读取临时验证模式。
  static publicReadDns(context: common.Context): string | undefined {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      const enabled = store.getSync(PREF_KEY_ENABLED, false);
      if (enabled === false) {
        return '';
      }
      if (enabled !== true || store.getSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY) !== DohResolveMode.AUTO) {
        return undefined;
      }
      const id: string = store.getSync(PREF_KEY_ACTIVE_ID, DOH_EDGE_ID) as string;
      const raw: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      const servers: DohServer[] = raw ? DohManager.parseServers(raw) : DohManager.builtinServers();
      const active: DohServer | undefined = servers.find((item: DohServer): boolean => item.id === id);
      return active?.url || undefined;
    } catch (_) {
      return undefined;
    }
  }

  static getMode(context: common.Context): DohResolveMode {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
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
      const store: preferences.Preferences = DohManager.getStore(context);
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
      const store: preferences.Preferences = DohManager.getStore(context);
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

  /** 按当前站点下发用户选择;不改写用户保存的服务器、开关或模式。 */
  static applyActive(context: common.Context): void {
    DohManager.applyMode(context, DohManager.getMode(context), false);
  }

  /**
   * 临时(不落盘)把引擎 DNS 模式改成指定 mode,用当前选中的 server。用于"过盾期间借用 AUTO":
   * SECURE_ONLY 下定制 DoH 不覆盖 challenges.cloudflare.com 会 ERR_FAILED;过盾时临时切 AUTO 允许该域
   * 回退系统 DNS(CF 任播域基本不被污染、解得快),linux.do 仍走 DoH。过盾结束调 applyActive() 还原。
   * 不写 preferences,用户持久化设置不变;此时已非冷启动、DoH 探测早完成,故无首屏那 12s 卡顿。
   */
  static applyTransientMode(context: common.Context, mode: DohResolveMode): void {
    DohManager.applyMode(context, mode, true);
  }

  private static applyMode(context: common.Context, mode: DohResolveMode, transient: boolean): void {
    const enabled: boolean = DohManager.isEnabled(context);
    const active: DohServer = DohManager.getActiveServer(context);
    const siteScoped: boolean = !DohManager.serverMatchesCurrentSite(active);
    try {
      if (!enabled || active.url.length === 0 || siteScoped) {
        // ArkWeb 即使在 OFF 模式也验证配置必须为 HTTPS;空串抛 401,旧的全局 DoH 会继续生效。
        // OFF 不使用此端点解析,这里只提供 API 所要求的合法配置以真正撤销上一站的设置。
        webview.WebviewController.setHttpDns(webview.SecureDnsMode.OFF, DOH_ALI_URL);
        Log.i(`${LOG_TAG} setHttpDns OFF siteScoped=${siteScoped} transient=${transient}`);
        return;
      }
      const secureMode: webview.SecureDnsMode =
        mode === DohResolveMode.SECURE_ONLY ? webview.SecureDnsMode.SECURE_ONLY : webview.SecureDnsMode.AUTO;
      webview.WebviewController.setHttpDns(secureMode, active.url);
      Log.i(`${LOG_TAG} setHttpDns mode=${mode} transient=${transient}`);
    } catch (err) {
      Log.e(`${LOG_TAG} setHttpDns failed: ${JSON.stringify(err)}`);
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

  private static edgeServer(): DohServer {
    return {
      id: DOH_EDGE_ID,
      name: DOH_EDGE_NAME,
      url: DOH_EDGE_URL,
      builtin: true
    };
  }

  private static builtinServer(): DohServer {
    return {
      id: DOH_BUILTIN_ID,
      name: DOH_BUILTIN_NAME,
      url: DOH_BUILTIN_URL,
      builtin: true
    };
  }

  private static aliServer(): DohServer {
    return {
      id: DOH_ALI_ID,
      name: DOH_ALI_NAME,
      url: DOH_ALI_URL,
      builtin: true
    };
  }

  private static server360(): DohServer {
    return {
      id: DOH_360_ID,
      name: DOH_360_NAME,
      url: DOH_360_URL,
      builtin: true
    };
  }

  private static dnspodServer(): DohServer {
    return {
      id: DOH_DNSPOD_ID,
      name: DOH_DNSPOD_NAME,
      url: DOH_DNSPOD_URL,
      builtin: true
    };
  }

  // 内置项顺序:edge(默认激活,唯一保 linux.do 真 IP) → 国内三家(国情优选) → arkdo(备用)。
  // 种子/兜底统一走这里。edge 保持原位第一位,确保旧安装升级后默认激活项不变。
  private static builtinServers(): DohServer[] {
    return [
      DohManager.edgeServer(),
      DohManager.aliServer(),
      DohManager.server360(),
      DohManager.dnspodServer(),
      DohManager.builtinServer()
    ];
  }

  // 解析持久化 JSON:逐项校验字段类型,内置项缺失时补回并置顶,防止被误删/篡改后没有默认项。
  private static parseServers(raw: string): DohServer[] {
    if (raw.length === 0) {
      return [];
    }
    const result: DohServer[] = [];
    try {
      const parsed: Object = JSON.parse(raw) as Object;
      if (!Array.isArray(parsed)) {
        return DohManager.builtinServers();
      }
      const arr: object[] = parsed as object[];
      for (const item of arr) {
        const candidate: DohServer = item as DohServer;
        if (typeof candidate.id === 'string' && typeof candidate.name === 'string' &&
          typeof candidate.url === 'string' && typeof candidate.builtin === 'boolean') {
          result.push({
            id: candidate.id,
            name: candidate.id === DOH_BUILTIN_ID && candidate.url === DOH_BUILTIN_URL && candidate.builtin
              ? DOH_BUILTIN_NAME : candidate.name,
            url: candidate.url,
            builtin: candidate.builtin
          });
        }
      }
    } catch (err) {
      Log.e(`${LOG_TAG} parse servers failed: ${JSON.stringify(err)}`);
      return DohManager.builtinServers();
    }
    // 补回缺失的内置项。为保持内置顺序稳定(edge → 阿里 → 360 → DNSPod → arkdo),
    // 按该顺序用「倒序 unshift」依次补位:后补的会站到更前面。
    // 对旧安装(仅有 arkdo,甚至只有 edge+arkdo)升级后即补齐全部内置;对新装 seed 已全,这里是无操作。
    const hasBuiltin: boolean = result.some((s: DohServer) => s.id === DOH_BUILTIN_ID);
    if (!hasBuiltin) {
      result.unshift(DohManager.builtinServer());
    }
    const hasDnspod: boolean = result.some((s: DohServer) => s.id === DOH_DNSPOD_ID);
    if (!hasDnspod) {
      result.unshift(DohManager.dnspodServer());
    }
    const has360: boolean = result.some((s: DohServer) => s.id === DOH_360_ID);
    if (!has360) {
      result.unshift(DohManager.server360());
    }
    const hasAli: boolean = result.some((s: DohServer) => s.id === DOH_ALI_ID);
    if (!hasAli) {
      result.unshift(DohManager.aliServer());
    }
    const hasEdge: boolean = result.some((s: DohServer) => s.id === DOH_EDGE_ID);
    if (!hasEdge) {
      result.unshift(DohManager.edgeServer());
    }
    return result;
  }

  private static putString(context: common.Context, key: string, value: string): void {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      store.putSync(key, value);
      store.flush();
    } catch (err) {
      Log.e(`${LOG_TAG} persist ${key} failed: ${JSON.stringify(err)}`);
    }
  }

  private static putBool(context: common.Context, key: string, value: boolean): void {
    try {
      const store: preferences.Preferences = DohManager.getStore(context);
      store.putSync(key, value);
      store.flush();
    } catch (err) {
      Log.e(`${LOG_TAG} persist ${key} failed: ${JSON.stringify(err)}`);
    }
  }
}
