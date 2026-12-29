import { Log } from '../logging/Log';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { PublicDnsPolicy, validDohEndpoint } from './PublicDnsPolicy';

const PROFILE_LOG: string = '[ArkDO][Doh]';
const PREF_STORE_NAME: string = 'app_settings';
export const PREF_KEY_SERVERS: string = 'doh_servers';
export const PREF_KEY_ACTIVE_ID: string = 'doh_active_id';
export const PREF_KEY_ENABLED: string = 'doh_enabled';
export const PREF_KEY_MODE: string = 'doh_mode';

/**
 * 内置 DoH:不可删除,首次启动种子数据,也是删除 active 后的兜底。
 * 新安装默认使用系统 DNS。开关打开后使用所选预设；五条内置项缺失时自动补回。
 * 阿里云/360/DNSPod 为国内国情优选预设(供切进/测速),arkdo 为备用预设。
 */
export const DOH_EDGE_ID: string = 'builtin-edge';
const DOH_EDGE_NAME: string = '论坛优选';
export const DOH_EDGE_URL: string = 'https://edge.47258.xyz/linuxdo';

// 保留原 id 兼容旧安装(旧版持久化里 active/列表都引用它);现降为第二预设。
export const DOH_BUILTIN_ID: string = 'builtin-default';

export const DOH_ALI_ID: string = 'builtin-ali';
const DOH_ALI_NAME: string = '阿里云 DNS';
export const DOH_ALI_URL: string = 'https://dns.alidns.com/dns-query';

export const DOH_360_ID: string = 'builtin-360';
const DOH_360_NAME: string = '360 安全 DNS';
const DOH_360_URL: string = 'https://doh.360.cn/dns-query';

export const DOH_DNSPOD_ID: string = 'builtin-dnspod';
const DOH_DNSPOD_NAME: string = '腾讯 DNSPod';
const DOH_DNSPOD_URL: string = 'https://doh.pub/dns-query';

const DOH_BUILTIN_NAME: string = '论坛备用';
export const DOH_BUILTIN_URL: string = 'https://arkdo.ddd.oaifree.com/query-dns';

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

// server 缺省表示用户明确关闭 DoH；读取失败由 undefined 表示。
export interface DohSelection {
  mode: DohResolveMode;
  server?: DohServer;
}

// 仅负责解析预设与读取配置，不初始化 Web 引擎，也不修改用户的网络选择。
export class DohProfiles {
  /** @throws { Error } 存储不可用；调用方捕获并保留默认配置。 */
  static getStore(context: common.Context): preferences.Preferences {
    return preferences.getPreferencesSync(context, { name: PREF_STORE_NAME });
  }

  // 仅使用持久设置，不受 ArkWeb 临时验证模式影响。
  static publicReadDns(context: common.Context): PublicDnsPolicy {
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    if (!selected) return undefined;
    if (!selected.server) return '';
    return selected.mode === DohResolveMode.AUTO ? selected.server.url : { endpoint: selected.server.url };
  }

  static readSelection(context: common.Context): DohSelection | undefined {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const enabled = store.getSync(PREF_KEY_ENABLED, false);
      if (enabled === false) return { mode: DohResolveMode.SECURE_ONLY };
      const mode = store.getSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY);
      if (enabled !== true || (mode !== DohResolveMode.AUTO && mode !== DohResolveMode.SECURE_ONLY)) {
        return undefined;
      }
      const id = store.getSync(PREF_KEY_ACTIVE_ID, '');
      const raw = store.getSync(PREF_KEY_SERVERS, '');
      if (typeof id !== 'string' || !id.trim() || typeof raw !== 'string') return undefined;
      // 使用实际保存的唯一选项，避免损坏的配置被替换成另一台解析器。
      const matches: DohServer[] = DohProfiles.parseServers(raw, false).filter((item: DohServer) => item.id === id);
      if (matches.length !== 1 || !validDohEndpoint(matches[0].url)) return undefined;
      return { mode: mode, server: matches[0] };
    } catch (_) {
      return undefined;
    }
  }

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
  static builtinServers(): DohServer[] {
    return [
      DohProfiles.edgeServer(),
      DohProfiles.aliServer(),
      DohProfiles.server360(),
      DohProfiles.dnspodServer(),
      DohProfiles.builtinServer()
    ];
  }

  // 解析持久化 JSON:逐项校验字段类型,内置项缺失时补回并置顶,防止被误删/篡改后没有默认项。
  static parseServers(raw: string, restoreBuiltins: boolean = true): DohServer[] {
    if (raw.length === 0) {
      return [];
    }
    const result: DohServer[] = [];
    try {
      const parsed: Object = JSON.parse(raw) as Object;
      if (!Array.isArray(parsed)) {
        return restoreBuiltins ? DohProfiles.builtinServers() : [];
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
        } else if (!restoreBuiltins) {
          return [];
        }
      }
    } catch (_) {
      if (!restoreBuiltins) {
        return [];
      }
      Log.e(`${PROFILE_LOG} parse servers failed`);
      return DohProfiles.builtinServers();
    }
    if (!restoreBuiltins) {
      return result;
    }
    // 补回缺失的内置项。为保持内置顺序稳定(edge → 阿里 → 360 → DNSPod → arkdo),
    // 按该顺序用「倒序 unshift」依次补位:后补的会站到更前面。
    // 对旧安装(仅有 arkdo,甚至只有 edge+arkdo)升级后即补齐全部内置;对新装 seed 已全,这里是无操作。
    const hasBuiltin: boolean = result.some((s: DohServer) => s.id === DOH_BUILTIN_ID);
    if (!hasBuiltin) {
      result.unshift(DohProfiles.builtinServer());
    }
    const hasDnspod: boolean = result.some((s: DohServer) => s.id === DOH_DNSPOD_ID);
    if (!hasDnspod) {
      result.unshift(DohProfiles.dnspodServer());
    }
    const has360: boolean = result.some((s: DohServer) => s.id === DOH_360_ID);
    if (!has360) {
      result.unshift(DohProfiles.server360());
    }
    const hasAli: boolean = result.some((s: DohServer) => s.id === DOH_ALI_ID);
    if (!hasAli) {
      result.unshift(DohProfiles.aliServer());
    }
    const hasEdge: boolean = result.some((s: DohServer) => s.id === DOH_EDGE_ID);
    if (!hasEdge) {
      result.unshift(DohProfiles.edgeServer());
    }
    return result;
  }
}
