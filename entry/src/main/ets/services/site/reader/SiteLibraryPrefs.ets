import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { ForumProvider } from '../ForumProvider';
import { NexusSitePolicy } from '../nexus/NexusSitePolicy';
import { DiscuzSitePolicy } from '../discuz/DiscuzSitePolicy';

export interface SiteLibraryEntry {
  url: string;
  title: string;
  time: number;
  offset?: number;
}

type LibraryListener = () => void;

/** 当前站点的本机收藏与浏览记录，与站点账号收藏分别保存。 */
export class SiteLibraryPrefs {
  private static writes: Promise<void> = Promise.resolve();
  private static committedDuringWrite: Map<string, string> = new Map();
  private static listeners: Map<string, LibraryListener[]> = new Map();

  static subscribe(baseUrl: string, listener: LibraryListener): () => void {
    const provider: string = ForumProvider.kind(baseUrl);
    SiteLibraryPrefs.listeners.set(provider, [...(SiteLibraryPrefs.listeners.get(provider) ?? []), listener]);
    return () => {
      SiteLibraryPrefs.listeners.set(provider, (SiteLibraryPrefs.listeners.get(provider) ?? []).filter(item => item !== listener));
    };
  }

  static read(context: common.Context, baseUrl: string, saved: boolean): SiteLibraryEntry[] {
    try { return SiteLibraryPrefs.readForMutation(context, baseUrl, saved); }
    catch (_) { return []; }
  }

  private static readForMutation(context: common.Context, baseUrl: string, saved: boolean): SiteLibraryEntry[] {
    try {
      const key: string = SiteLibraryPrefs.key(baseUrl, saved);
      const raw: string = SiteLibraryPrefs.committedDuringWrite.get(key) ??
        SiteLibraryPrefs.store(context).getSync(key, '[]') as string;
      const entries: SiteLibraryEntry[] = JSON.parse(raw) as SiteLibraryEntry[];
      if (!Array.isArray(entries)) throw new Error('Invalid site library');
      return entries.filter((item: SiteLibraryEntry) => !!item && typeof item.title === 'string' &&
        typeof item.url === 'string' && Number.isFinite(item.time) && SiteLibraryPrefs.accepts(baseUrl, item.url))
        .slice(0, saved ? 200 : 100).map((item: SiteLibraryEntry) => {
          const entry: SiteLibraryEntry = { url: item.url, title: item.title, time: item.time };
          if (SiteLibraryPrefs.validPosition(item.offset)) entry.offset = item.offset;
          return entry;
        });
    } catch (_) { throw new Error('Site library read failed'); }
  }

  static visit(context: common.Context, baseUrl: string, url: string, title: string): Promise<void> {
    if (!SiteLibraryPrefs.accepts(baseUrl, url)) return Promise.resolve();
    return SiteLibraryPrefs.enqueue(async () => {
      const history: SiteLibraryEntry[] = SiteLibraryPrefs.readForMutation(context, baseUrl, false);
      const prior: SiteLibraryEntry | undefined = history.find(item => item.url === url);
      const entries: SiteLibraryEntry[] = history.filter(item => item.url !== url);
      const visited: SiteLibraryEntry = { url, title: title.slice(0, 500), time: Date.now() };
      if (prior?.offset !== undefined) visited.offset = prior.offset;
      entries.unshift(visited);
      await SiteLibraryPrefs.write(context, baseUrl, false, entries.slice(0, 100));
    });
  }

  static toggle(context: common.Context, baseUrl: string, url: string, title: string): Promise<boolean> {
    if (!SiteLibraryPrefs.accepts(baseUrl, url)) return Promise.resolve(false);
    return SiteLibraryPrefs.enqueue(async () => {
      const entries: SiteLibraryEntry[] = SiteLibraryPrefs.readForMutation(context, baseUrl, true);
      const exists: boolean = entries.some(item => item.url === url);
      const next: SiteLibraryEntry[] = entries.filter(item => item.url !== url);
      if (!exists) next.unshift({ url, title: title.slice(0, 500), time: Date.now() });
      await SiteLibraryPrefs.write(context, baseUrl, true, next.slice(0, 200));
      return !exists;
    });
  }

  static clearHistory(context: common.Context, baseUrl: string): Promise<void> {
    return SiteLibraryPrefs.enqueue(() => SiteLibraryPrefs.write(context, baseUrl, false, []));
  }

  static readPosition(context: common.Context, baseUrl: string, url: string): number {
    return SiteLibraryPrefs.read(context, baseUrl, false).find(entry => entry.url === url)?.offset ?? 0;
  }

  static savePosition(context: common.Context, baseUrl: string, url: string, offset: number): Promise<void> {
    if (!SiteLibraryPrefs.accepts(baseUrl, url) || !SiteLibraryPrefs.validPosition(offset)) return Promise.resolve();
    return SiteLibraryPrefs.enqueue(async () => {
      const history: SiteLibraryEntry[] = SiteLibraryPrefs.readForMutation(context, baseUrl, false);
      const entry: SiteLibraryEntry | undefined = history.find(item => item.url === url);
      // 迟到的页面回调不能重建已删除记录;进度也不改变访问顺序或时间。
      if (!entry || (entry.offset ?? 0) === offset) return;
      entry.offset = offset;
      await SiteLibraryPrefs.write(context, baseUrl, false, history, false);
    });
  }

  private static validPosition(offset: number | undefined): boolean {
    return typeof offset === 'number' && Number.isFinite(offset) && offset >= 0 && offset <= 10000000;
  }

  static search(entries: SiteLibraryEntry[], query: string): SiteLibraryEntry[] {
    const words: string[] = query.toLowerCase().trim().split(/\s+/).filter(word => word.length > 0);
    if (words.length === 0) return entries;
    return entries.filter((entry: SiteLibraryEntry) => {
      const searchable: string = `${entry.title} ${entry.url}`.toLowerCase();
      return words.every(word => searchable.includes(word));
    });
  }

  static removeSaved(context: common.Context, baseUrl: string, url: string): Promise<boolean> {
    return SiteLibraryPrefs.remove(context, baseUrl, url, true);
  }

  static removeHistory(context: common.Context, baseUrl: string, url: string): Promise<boolean> {
    return SiteLibraryPrefs.remove(context, baseUrl, url, false);
  }

  private static remove(context: common.Context, baseUrl: string, url: string, saved: boolean): Promise<boolean> {
    if (!SiteLibraryPrefs.accepts(baseUrl, url)) return Promise.resolve(false);
    return SiteLibraryPrefs.enqueue(async () => {
      const entries: SiteLibraryEntry[] = SiteLibraryPrefs.readForMutation(context, baseUrl, saved);
      const remaining: SiteLibraryEntry[] = entries.filter(entry => entry.url !== url);
      if (remaining.length === entries.length) return false;
      await SiteLibraryPrefs.write(context, baseUrl, saved, remaining);
      return true;
    });
  }

  private static enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result: Promise<T> = SiteLibraryPrefs.writes.then(operation);
    SiteLibraryPrefs.writes = result.then(() => {}, () => {});
    return result;
  }

  private static accepts(baseUrl: string, url: string): boolean {
    return ForumProvider.kind(baseUrl) === 'discuz' ? DiscuzSitePolicy.isReadUrl(url) :
      ForumProvider.kind(baseUrl) === 'tangpt' && NexusSitePolicy.isReadUrl(url);
  }

  private static key(baseUrl: string, saved: boolean): string {
    return `native_library_${ForumProvider.kind(baseUrl)}_${saved ? 'saved' : 'history'}`;
  }

  private static store(context: common.Context): preferences.Preferences {
    return preferences.getPreferencesSync(context, { name: 'app_settings' });
  }

  private static async write(context: common.Context, baseUrl: string, saved: boolean, entries: SiteLibraryEntry[], notify: boolean = true): Promise<void> {
    const store: preferences.Preferences = SiteLibraryPrefs.store(context);
    const key: string = SiteLibraryPrefs.key(baseUrl, saved);
    const previous: string = store.getSync(key, '[]') as string;
    SiteLibraryPrefs.committedDuringWrite.set(key, previous);
    try {
      store.putSync(key, JSON.stringify(entries));
      await store.flush();
    } catch (_) {
      // flush 失败后恢复缓存，防止下次无关 flush 把失败的更改写入磁盘。
      store.putSync(key, previous);
      throw new Error('Site library persistence failed');
    } finally {
      SiteLibraryPrefs.committedDuringWrite.delete(key);
    }
    if (!notify) return;
    for (const listener of SiteLibraryPrefs.listeners.get(ForumProvider.kind(baseUrl)) ?? []) {
      // A view failure must never turn an already committed write into a reported save failure.
      try { listener(); } catch (_) {}
    }
  }
}
