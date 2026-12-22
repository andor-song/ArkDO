import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { ForumProvider } from '../ForumProvider';
import { NexusSitePolicy } from '../nexus/NexusSitePolicy';
import { DiscuzSitePolicy } from '../discuz/DiscuzSitePolicy';

export interface SiteDraftChoice { name: string; value: string; }
export interface SiteDraft { subject: string; message: string; submissionPending?: boolean; choices?: SiteDraftChoice[]; }
interface StoredSiteDraft extends SiteDraft { updatedAt?: number; }
interface SiteDraftTarget { title: string; targetLabel: string; returnUrl: string; }
export interface SiteDraftEntry extends SiteDraft {
  url: string;
  title: string;
  targetLabel: string;
  returnUrl: string;
  updatedAt: number;
  version: string;
}
type DraftListener = () => void;

export class SiteDraftPrefs {
  private static pendingFlush: Promise<void> = Promise.resolve();
  private static committedDuringWrite: Map<string, string> = new Map();
  private static listeners: Map<string, DraftListener[]> = new Map();

  static accepts(baseUrl: string, url: string): boolean {
    return SiteDraftPrefs.target(baseUrl, url) !== undefined;
  }

  static subscribe(baseUrl: string, listener: DraftListener): () => void {
    const provider: string = ForumProvider.kind(baseUrl);
    SiteDraftPrefs.listeners.set(provider, [...(SiteDraftPrefs.listeners.get(provider) ?? []), listener]);
    return () => {
      SiteDraftPrefs.listeners.set(provider, (SiteDraftPrefs.listeners.get(provider) ?? []).filter(item => item !== listener));
    };
  }

  static async list(context: common.Context, baseUrl: string): Promise<SiteDraftEntry[]> {
    await SiteDraftPrefs.pendingFlush;
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: 'native_drafts' });
    const all: Record<string, preferences.ValueType> = store.getAllSync() as Record<string, preferences.ValueType>;
    // Retain the confirmed value if a newer write started while this list was queued.
    SiteDraftPrefs.committedDuringWrite.forEach((value: string, url: string) => { all[url] = value; });
    const entries: SiteDraftEntry[] = [];
    for (const url of Object.keys(all)) {
      const target: SiteDraftTarget | undefined = SiteDraftPrefs.target(baseUrl, url);
      const raw: preferences.ValueType = all[url];
      if (!target || typeof raw !== 'string' || raw.length > 1000000) continue;
      try {
        const draft: StoredSiteDraft = JSON.parse(raw) as StoredSiteDraft;
        if (!draft || typeof draft.subject !== 'string' || typeof draft.message !== 'string' ||
          (!draft.subject && !draft.message && !SiteDraftPrefs.validChoices(draft.choices)?.length)) continue;
        entries.push({ url, subject: draft.subject, message: draft.message,
          choices: SiteDraftPrefs.validChoices(draft.choices),
          submissionPending: draft.submissionPending === true, title: draft.subject.trim() || target.title,
          targetLabel: target.targetLabel, returnUrl: target.returnUrl,
          updatedAt: typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt) && draft.updatedAt > 0 ? draft.updatedAt : 0,
          version: raw });
      } catch (_) {}
    }
    return entries.sort((left: SiteDraftEntry, right: SiteDraftEntry) => right.updatedAt - left.updatedAt || left.url.localeCompare(right.url));
  }

  static remove(context: common.Context, baseUrl: string, url: string, expectedVersion: string): Promise<boolean> {
    if (!SiteDraftPrefs.target(baseUrl, url)) return Promise.resolve(false);
    const result: Promise<boolean> = SiteDraftPrefs.pendingFlush.then(async () => {
      const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: 'native_drafts' });
      const raw: string = store.getSync(url, '') as string;
      if (!expectedVersion || raw !== expectedVersion) return false;
      const draft: SiteDraft = JSON.parse(raw) as SiteDraft;
      // Deleting text must not silently unlock a possibly submitted post on the next editor open.
      const value: string = draft.submissionPending === true ?
        JSON.stringify({ subject: '', message: '', submissionPending: true }) : '';
      await SiteDraftPrefs.write(context, url, value);
      return true;
    });
    SiteDraftPrefs.pendingFlush = result.then(() => {}, () => {});
    return result;
  }

  static read(context: common.Context, url: string): SiteDraft {
    try {
      const raw: string = SiteDraftPrefs.committedDuringWrite.get(url) ??
        preferences.getPreferencesSync(context, { name: 'native_drafts' }).getSync(url, '') as string;
      if (raw === '') return { subject: '', message: '' };
      if (typeof raw !== 'string' || raw.length > 1000000) throw new Error('Invalid draft');
      const draft: SiteDraft = JSON.parse(raw) as SiteDraft;
      if (!draft || typeof draft.subject !== 'string' || typeof draft.message !== 'string') throw new Error('Invalid draft');
      const value: SiteDraft = { subject: draft.subject, message: draft.message };
      const choices: SiteDraftChoice[] | undefined = SiteDraftPrefs.validChoices(draft.choices);
      if (choices) value.choices = choices;
      if (draft.submissionPending === true) value.submissionPending = true;
      return value;
    } catch (_) { throw new Error('Site draft read failed'); }
  }

  static save(context: common.Context, url: string, draft: SiteDraft): Promise<void> {
    const stored: StoredSiteDraft = { subject: draft.subject, message: draft.message, updatedAt: Date.now() };
    const choices: SiteDraftChoice[] | undefined = SiteDraftPrefs.validChoices(draft.choices);
    if (choices) stored.choices = choices;
    if (draft.submissionPending === true) stored.submissionPending = true;
    const value: string = !draft.subject && !draft.message && !draft.submissionPending && !choices?.length ? '' : JSON.stringify(stored);
    // Queue the cache mutation together with its flush so each result belongs to this exact draft.
    const flush: Promise<void> = SiteDraftPrefs.pendingFlush.then(() => SiteDraftPrefs.write(context, url, value));
    SiteDraftPrefs.pendingFlush = flush.then(() => {}, () => {});
    return flush;
  }

  private static validChoices(choices?: SiteDraftChoice[]): SiteDraftChoice[] | undefined {
    if (!Array.isArray(choices) || choices.length !== 1) return undefined;
    const choice: SiteDraftChoice = choices[0];
    if (!choice || choice.name !== 'typeid' || typeof choice.value !== 'string' || !/^[1-9]\d{0,9}$/.test(choice.value)) return undefined;
    return [{ name: 'typeid', value: choice.value }];
  }

  private static async write(context: common.Context, url: string, value: string): Promise<void> {
    const store: preferences.Preferences = preferences.getPreferencesSync(context, { name: 'native_drafts' });
    const existed: boolean = store.hasSync(url);
    const previous: string = store.getSync(url, '') as string;
    SiteDraftPrefs.committedDuringWrite.set(url, previous);
    try {
      if (!value) store.deleteSync(url);
      else store.putSync(url, value);
      await store.flush();
    } catch (_) {
      // A failed deletion or unlock must retain the last confirmed submission guard.
      if (existed) store.putSync(url, previous);
      else store.deleteSync(url);
      throw new Error('Site draft persistence failed');
    } finally {
      SiteDraftPrefs.committedDuringWrite.delete(url);
    }
    for (const listener of SiteDraftPrefs.listeners.get(ForumProvider.kind(url)) ?? []) {
      try { listener(); } catch (_) {}
    }
  }

  private static target(baseUrl: string, url: string): SiteDraftTarget | undefined {
    const provider: string = ForumProvider.kind(baseUrl);
    const origin: RegExpMatchArray | null = url.match(/^(https:\/\/[^/?#]+)/);
    if (!origin || url.length > 2048) return undefined;
    if (provider === 'tangpt' && NexusSitePolicy.supports(url)) {
      const editor: RegExpMatchArray | null = url.match(/\/forums\.php\?action=(reply|newtopic)&(topicid|forumid)=([1-9]\d{0,9})$/);
      if (NexusSitePolicy.isEditorUrl(url) && editor) {
        const reply: boolean = editor[1] === 'reply';
        return { title: reply ? '回复草稿' : '未命名主题', targetLabel: `${reply ? '主题' : '版块'} #${editor[3]}`,
          returnUrl: `${origin[1]}/forums.php?action=${reply ? 'viewtopic&topicid' : 'viewforum&forumid'}=${editor[3]}` };
      }
      const topic: RegExpMatchArray | null = url.match(/[?&]topicid=([1-9]\d{0,9})(?:&|#|$)/);
      if (NexusSitePolicy.isReadUrl(url) && /[?&]action=viewtopic(?:&|$)/.test(url) && topic) {
        return { title: '回复草稿', targetLabel: `主题 #${topic[1]}`, returnUrl: url };
      }
    }
    if (provider === 'discuz' && DiscuzSitePolicy.supports(url)) {
      const editor: RegExpMatchArray | null = url.slice(origin[1].length).match(/^\/forum\.php\?mod=post&action=(reply&tid|newthread&fid)=([1-9]\d{0,9})$/);
      if (editor) {
        const reply: boolean = editor[1] === 'reply&tid';
        return { title: reply ? '回复草稿' : '未命名主题', targetLabel: `${reply ? '主题' : '版块'} #${editor[2]}`,
          returnUrl: `${origin[1]}/forum.php?mod=${reply ? 'viewthread&tid' : 'forumdisplay&fid'}=${editor[2]}` };
      }
      const thread: RegExpMatchArray | null = url.match(/\/thread-([1-9]\d*)-\d+-\d+\.html(?:#|$)/);
      const topic: RegExpMatchArray | null = url.match(/[?&]tid=([1-9]\d{0,9})(?:&|#|$)/);
      if (DiscuzSitePolicy.isReadUrl(url) && (thread || (/[?&]mod=viewthread(?:&|$)/.test(url) && topic))) {
        return { title: '回复草稿', targetLabel: `主题 #${thread ? thread[1] : (topic ? topic[1] : '')}`, returnUrl: url };
      }
    }
    return undefined;
  }
}
