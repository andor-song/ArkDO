import { Log } from '../logging/Log';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { DohProfiles, DohResolveMode, DohSelection, DohServer, PREF_KEY_SERVERS, PREF_KEY_ENABLED, PREF_KEY_ACTIVE_ID, PREF_KEY_MODE } from './DohProfiles';
import { DOH_EDGE_ID, DOH_EDGE_URL, DOH_BUILTIN_ID, DOH_BUILTIN_URL, DOH_ALI_ID, DOH_360_ID, DOH_DNSPOD_ID, DOH_FRESH_DEFAULT_ID } from './DohProfiles';
import { validDohEndpoint } from './PublicDnsPolicy';
import { DohResolver } from './DohResolver';
import { RcpSessionPool } from './RcpSessionPool';
import { NativeClearanceContext } from './NativeClearanceContext';

const LOG_TAG: string = '[ArkDO][Doh]';
const PREF_KEY_ID_SEQ: string = 'doh_id_seq';

export type WebEngineResult = 'ok' | 'engineError' | 'dohError';

// 只由可见网页提供。端口只操作进程级 DNS，不得持有页面、控制器或用户会话。
export interface WebDnsPort {
  initialize(): void;
  disable(): void;
  apply(mode: DohResolveMode, endpoint: string): void;
}

interface DohSetting {
  key: string;
  value: string | number | boolean;
}

/**
 * 原生请求和设置页只读写持久化的 DNS 策略。首次显式打开网页后，
 * 还要把选择同步给已初始化的全局网页引擎。临时模式不影响原生请求。
 */
export class DohManager {
  private static webDns?: WebDnsPort;
  private static webApplyPending: boolean = false;
  // An uncertain rollback is not itself a failed Web apply. Promote only on commit.
  private static cachedApplyPending: boolean = false;
  private static unconfirmedKeys: Set<string> = new Set<string>();
  private static transientOwner: Object | undefined;

  static isWebEngineReady(): boolean {
    return DohManager.webDns !== undefined;
  }

  static hasPendingWebApply(): boolean {
    return DohManager.webApplyPending && !DohManager.hasUnconfirmedEdits();
  }

  static hasUnconfirmedEdits(key?: string): boolean {
    return key === undefined ? DohManager.unconfirmedKeys.size > 0 : DohManager.unconfirmedKeys.has(key);
  }

  static ensureWebEngine(context: common.Context, port: WebDnsPort): WebEngineResult {
    const firstApply = !DohManager.webDns;
    if (firstApply) {
      try {
        port.initialize();
        DohManager.webDns = port;
      } catch (_) {
        Log.e(`${LOG_TAG} initializeWebEngine failed`);
        return 'engineError';
      }
    }
    if (DohManager.applyActive(context)) return 'ok';
    // 冷启动期间未确认的选择尚未下发。首次失败留待提交后重试，后续失败不能抢回临时所有权。
    if (firstApply && DohManager.hasUnconfirmedEdits()) DohManager.webApplyPending = true;
    return 'dohError';
  }

  static init(context: common.Context): void {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      // 列表丢失不代表新安装。尤其不能把已开启或无法识别的开关改为关闭。
      if (store.getSync(PREF_KEY_SERVERS, '') === '' && store.getSync(PREF_KEY_ENABLED, false) === false &&
        store.getSync(PREF_KEY_ACTIVE_ID, '') === '' && store.getSync(PREF_KEY_MODE, '') === '') {
        DohManager.save(store, [
          { key: PREF_KEY_SERVERS, value: JSON.stringify(DohProfiles.builtinServers()) },
          { key: PREF_KEY_ACTIVE_ID, value: DOH_FRESH_DEFAULT_ID },
          { key: PREF_KEY_ENABLED, value: false },
          { key: PREF_KEY_MODE, value: DohResolveMode.SECURE_ONLY }
        ]);
      }
    } catch (_) {
      Log.e(`${LOG_TAG} init store failed`);
    }
  }

  /** 仅供列表展示，补齐的预设不表示已保存或生效，不能直接写回。 */
  static getServers(context: common.Context): DohServer[] {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const raw: string = store.getSync(PREF_KEY_SERVERS, '') as string;
      const list: DohServer[] = DohProfiles.parseServers(raw);
      return list.length > 0 ? list : DohProfiles.builtinServers();
    } catch (_) {
      Log.e(`${LOG_TAG} read servers failed`);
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

  /** 关闭时单独读取预选模式。未知不等于已经保存了严格模式。 */
  static getMode(context: common.Context): DohResolveMode | undefined {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const raw = store.getSync(PREF_KEY_MODE, '');
      if (raw === DohResolveMode.AUTO) return DohResolveMode.AUTO;
      if (raw === DohResolveMode.SECURE_ONLY) return DohResolveMode.SECURE_ONLY;
    } catch (_) {
      Log.e(`${LOG_TAG} read mode failed`);
    }
    return undefined;
  }

  /** 配置不可用时允许明确更改或修复损坏的模式，但读取异常或缺省的同一模式不构成更改。 */
  static canChangeUnavailableMode(context: common.Context, mode: DohResolveMode): boolean {
    try {
      const store = DohProfiles.getStore(context);
      const enabled = store.getSync(PREF_KEY_ENABLED, false);
      if (enabled !== true && enabled !== false) return false;
      const current = store.getSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY);
      if (enabled && current !== mode) return true;
      if (!DohManager.hasUnconfirmedEdits(PREF_KEY_MODE)) return false;
      if (!enabled) return true; // 关闭时没有生效的缺省模式，回滚删键后仍可重新预选。
      // 仅补交明确写过的模式。服务配置可以无效，但不能把读取异常当成无效数据。
      if (!store.hasSync(PREF_KEY_MODE)) return false;
      store.getSync(PREF_KEY_ACTIVE_ID, '');
      store.getSync(PREF_KEY_SERVERS, '');
      return true;
    } catch (_) {
      return false;
    }
  }

  /** 关闭时可标记下次开启的预选项，但不能用展示列表中的默认项代替实际选择。 */
  static getActiveServer(context: common.Context): DohServer | undefined {
    const selected = DohProfiles.readSelection(context);
    if (!selected || selected.server) return selected?.server;
    try {
      const store = DohProfiles.getStore(context);
      const id = store.getSync(PREF_KEY_ACTIVE_ID, '');
      const raw = store.getSync(PREF_KEY_SERVERS, '');
      if (typeof id !== 'string' || typeof raw !== 'string') return undefined;
      return DohManager.uniqueServer(DohProfiles.parseServers(raw, false), id);
    } catch (_) {
      return undefined;
    }
  }

  /** 旧配置可能把含私有路径或参数的地址本身当作名称。 */
  static displayName(server: DohServer): string {
    const name = server.name.trim();
    return !name || /[\\\/?#@]/.test(name) ? '自定义 DoH' : name;
  }

  static setEnabled(context: common.Context, enabled: boolean): boolean {
    return DohManager.saveSetting(context, PREF_KEY_ENABLED, enabled);
  }

  static setActive(context: common.Context, id: string): boolean {
    try {
      const store = DohProfiles.getStore(context);
      const stored = DohManager.storedServers(store.getSync(PREF_KEY_SERVERS, ''));
      if (!stored) return false;
      // 只有明确点选内置项才能恢复空列表；不能拿展示预设覆盖损坏或非空的列表。
      const servers = stored.length === 0 ? DohProfiles.builtinServers() : stored;
      if (!DohManager.uniqueServer(servers, id)) return false;
      const edits: DohSetting[] = [{ key: PREF_KEY_ACTIVE_ID, value: id }];
      if (stored.length === 0) edits.push({ key: PREF_KEY_SERVERS, value: JSON.stringify(servers) });
      return DohManager.save(store, edits, context);
    } catch (_) {
      Log.e(`${LOG_TAG} persist selection failed`);
      return false;
    }
  }

  static setMode(context: common.Context, mode: DohResolveMode): boolean {
    return DohManager.saveSetting(context, PREF_KEY_MODE, mode);
  }

  /** 新增自定义服务器;返回新建项(id 由持久化自增计数器生成,避免依赖时间/随机)。 */
  static addServer(context: common.Context, name: string, url: string): DohServer | undefined {
    if (!validDohEndpoint(url)) return undefined;
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const servers = DohManager.storedServers(store.getSync(PREF_KEY_SERVERS, ''));
      const previous = store.getSync(PREF_KEY_ID_SEQ, 0);
      const activeId = store.getSync(PREF_KEY_ACTIVE_ID, '');
      if (!servers || typeof previous !== 'number' || !Number.isSafeInteger(previous) || previous < 0) return undefined;
      // 旧序号可能缺失或落后。新增项也不能碰巧补上一个已失效的当前 id 而自动生效。
      const used = new Set<string>(servers.map((item: DohServer) => item.id));
      let seq: number = previous + 1;
      while (Number.isSafeInteger(seq) && (activeId === `custom-${seq}` || used.has(`custom-${seq}`))) seq++;
      if (!Number.isSafeInteger(seq)) return undefined;
      const server: DohServer = {
        id: `custom-${seq}`,
        name: name,
        url: url,
        builtin: false
      };
      servers.push(server);
      const saved = DohManager.save(store, [
        { key: PREF_KEY_ID_SEQ, value: seq },
        { key: PREF_KEY_SERVERS, value: JSON.stringify(servers) }
      ]);
      return saved ? server : undefined;
    } catch (_) {
      Log.e(`${LOG_TAG} add server failed`);
      return undefined;
    }
  }

  /** 删除唯一的自定义项。原选择已不可用时，不因删除就自动启用别的服务。 */
  static removeServer(context: common.Context, id: string): boolean {
    if (id === DOH_BUILTIN_ID || id === DOH_EDGE_ID || id === DOH_ALI_ID ||
      id === DOH_360_ID || id === DOH_DNSPOD_ID) {
      return false;
    }
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      const servers = DohManager.storedServers(store.getSync(PREF_KEY_SERVERS, ''));
      if (!servers) return false;
      const matches = servers.filter((item: DohServer) => item.id === id);
      if (matches.length !== 1 || matches[0].builtin) return false;
      // 读取失败不能当作「未选中」继续删除。无效地址可删除，但不能自动启用其他服务。
      let active = store.getSync(PREF_KEY_ACTIVE_ID, '') === id && DohManager.uniqueServer(servers, id) !== undefined;
      if (active) {
        // 开启时模式值损坏，原选择已被阻止：只删该行，不预选或下发替代服务。读取异常仍中止删除。
        const enabled = store.getSync(PREF_KEY_ENABLED, false);
        if (enabled !== true && enabled !== false) return false;
        if (enabled) {
          const mode = store.getSync(PREF_KEY_MODE, DohResolveMode.SECURE_ONLY);
          active = mode === DohResolveMode.AUTO || mode === DohResolveMode.SECURE_ONLY;
        }
        if (active && !DohProfiles.readSelection(context)) return false;
      }
      const raw = JSON.stringify(servers.filter((item: DohServer) => item.id !== id));
      const edits: DohSetting[] = [{ key: PREF_KEY_SERVERS, value: raw }];
        if (active) {
          // 与新装预选保持一致；旧列表可能只保存了 B。不得启用同名、自定义或仅在界面补出的项。
          const preferred = DohManager.uniqueServer(servers, DOH_BUILTIN_ID);
          const edge = DohManager.uniqueServer(servers, DOH_EDGE_ID);
          if (preferred?.builtin && preferred.url === DOH_BUILTIN_URL) {
            edits.push({ key: PREF_KEY_ACTIVE_ID, value: preferred.id });
          } else if (edge?.builtin && edge.url === DOH_EDGE_URL) {
            edits.push({ key: PREF_KEY_ACTIVE_ID, value: edge.id });
          }
      }
      return DohManager.save(store, edits, active ? context : undefined);
    } catch (_) {
      Log.e(`${LOG_TAG} remove server failed`);
      return false;
    }
  }

  /** 按当前站点下发用户选择；不改写用户保存的服务器、开关或模式。 */
  static applyActive(context: common.Context): boolean {
    if (!DohManager.applyMode(context)) return false;
    DohManager.webApplyPending = false;
    DohManager.cachedApplyPending = false;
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
    // 新临时模式已接管网页；旧重试不能越过它，恢复失败时再开放重试。
    DohManager.webApplyPending = false;
    DohManager.cachedApplyPending = false;
    DohManager.transientOwner = owner;
    return true;
  }

  static restoreTransientMode(context: common.Context, owner: Object): void {
    if (DohManager.transientOwner === owner) DohManager.applyIfReady(context);
  }

  private static applyMode(context: common.Context, override?: DohResolveMode): boolean {
    const webDns = DohManager.webDns;
    if (!webDns) return false;
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    if (!selected) {
      Log.e(`${LOG_TAG} stored DoH selection unavailable`);
      return false;
    }
    const active: DohServer | undefined = selected.server;
    try {
      if (!active || !DohManager.serverMatchesCurrentSite(active)) {
        webDns.disable();
        Log.i(`${LOG_TAG} setHttpDns OFF`);
      } else {
        const mode: DohResolveMode = override ?? selected.mode;
        webDns.apply(mode, active.url);
        Log.i(`${LOG_TAG} setHttpDns mode=${mode} transient=${override !== undefined}`);
      }
      return true;
    } catch (_) {
      Log.e(`${LOG_TAG} setHttpDns failed`);
      return false;
    }
  }

  private static isLinuxDoServer(server: DohServer): boolean {
    // 只限定内置专用项;公共预设和用户自定义服务器继续按用户选择应用。
    return (server.id === DOH_EDGE_ID && server.url === DOH_EDGE_URL) ||
      (server.id === DOH_BUILTIN_ID && server.url === DOH_BUILTIN_URL);
  }

  static serverMatchesCurrentSite(server: DohServer): boolean {
    return AppConstants.HOST === LINUX_DO_HOST || !DohManager.isLinuxDoServer(server);
  }

  // ==================== 私有辅助 ====================

  private static uniqueServer(servers: DohServer[], id: string): DohServer | undefined {
    const matches = servers.filter((item: DohServer) => item.id === id);
    return id.trim() && matches.length === 1 && validDohEndpoint(matches[0].url) ? matches[0] : undefined;
  }

  private static storedServers(raw: preferences.ValueType): DohServer[] | undefined {
    if (typeof raw !== 'string') return undefined;
    if (raw === '') return [];
    // 用严格解析拒绝损坏的列表，编辑时保留原记录的名称和附加字段。
    const servers = JSON.parse(raw) as DohServer[];
    if (!Array.isArray(servers) || DohProfiles.parseServers(raw, false).length !== servers.length) return undefined;
    return servers;
  }

  /** 只撤销仍等于本次写入值的键。写入抛错也可能已生效，以回读为准。 */
  private static undoEdit(store: preferences.Preferences, edit: DohSetting, old: preferences.ValueType | undefined): boolean {
    if (old === edit.value || store.getSync(edit.key, '') !== edit.value) return true;
    try {
      if (old === undefined) store.deleteSync(edit.key);
      else store.putSync(edit.key, old);
    } catch (_) {
      Log.e(`${LOG_TAG} restore cached setting failed`);
    }
    return old === undefined ? !store.hasSync(edit.key) : store.getSync(edit.key, edit.value) === old;
  }

  /** 先核对缓存，再同步提交。仅涉及当前选择的操作传入 applyContext，列表编辑不下发网页。 */
  private static save(store: preferences.Preferences, edits: DohSetting[], applyContext?: common.Context): boolean {
    if (typeof store.flushSync !== 'function') return false;
    const invalidateNative = (): void => {
      NativeClearanceContext.networkChanged();
      DohResolver.invalidateConfiguration(true);
      RcpSessionPool.invalidateAll();
    };
    const unconfirmed = DohManager.hasUnconfirmedEdits();
    const previous = new Map<string, preferences.ValueType>();
    let attempted = 0;
    try {
      for (const edit of edits) {
        if (store.hasSync(edit.key)) previous.set(edit.key, store.getSync(edit.key, ''));
      }
      for (const edit of edits) {
        attempted++;
        store.putSync(edit.key, edit.value);
        if (store.getSync(edit.key, '') !== edit.value) throw new Error('DoH setting not staged');
      }
      store.flushSync();
      if (applyContext && edits.some((edit: DohSetting): boolean => previous.get(edit.key) !== edit.value)) invalidateNative();
      if (DohManager.cachedApplyPending) DohManager.webApplyPending = true;
      DohManager.cachedApplyPending = false;
      DohManager.unconfirmedKeys.clear();
    } catch (_) {
      let undoFailed = false;
      for (let i = attempted - 1; i >= 0; i--) {
        const edit = edits[i];
        try {
          if (!DohManager.undoEdit(store, edit, previous.get(edit.key))) undoFailed = true;
        } catch (_) {
          // 连撤销也被拒绝时，缓存相同不能证明已保存；允许用户再次点选提交。
          undoFailed = true;
          Log.e(`${LOG_TAG} verify cached setting failed`);
        }
      }
      if (applyContext && undoFailed) {
        // 同一选择可补交，但点选未改变的其他设置不能代替本次确认。
        for (const edit of edits) DohManager.unconfirmedKeys.add(edit.key);
        // 后续列表编辑也会提交整个缓存，但不会同步网页。只有确认关闭且只改预选项才无需下发。
        if (DohManager.webDns) {
          const selected = DohProfiles.readSelection(applyContext);
          if (!selected || selected.server || edits.some((edit: DohSetting) => edit.key === PREF_KEY_ENABLED)) {
            DohManager.cachedApplyPending = true;
          }
        }
      }
      if (applyContext && undoFailed) invalidateNative();
      Log.e(`${LOG_TAG} save settings failed`);
      return false;
    }
    if (!applyContext) return true;
    // 仅补交相同缓存值时，若网页已经恢复或被更新的临时模式接管，不重复下发。
    if (unconfirmed && !DohManager.webApplyPending &&
      edits.every((edit: DohSetting) => previous.get(edit.key) === edit.value)) return true;
    return DohManager.applyIfReady(applyContext);
  }

  // Only after reading a valid ON selection with equal strict mode. Absence confirms
  // rollback of this key, not any other edit and not a successful Web application.
  static confirmModePresence(context: common.Context): boolean | undefined {
    try {
      if (DohProfiles.getStore(context).hasSync(PREF_KEY_MODE)) return true;
      DohManager.unconfirmedKeys.delete(PREF_KEY_MODE);
      if (!DohManager.hasUnconfirmedEdits()) DohManager.cachedApplyPending = false;
      return false;
    } catch (_) {
      return undefined;
    }
  }

  private static applyIfReady(context: common.Context): boolean {
    // 下发或恢复失败不能回滚原生配置，也不能清除原临时所有者。
    if (!DohManager.webDns || DohManager.applyActive(context)) return true;
    DohManager.webApplyPending = true;
    return false;
  }

  private static saveSetting(context: common.Context, key: string, value: string | boolean): boolean {
    try {
      const store: preferences.Preferences = DohProfiles.getStore(context);
      return DohManager.save(store, [{ key: key, value: value }], context);
    } catch (_) {
      Log.e(`${LOG_TAG} persist setting failed`);
      return false;
    }
  }
}
