import { ForumProvider } from '../ForumProvider';

export interface SiteAccountSnapshot {
  state: string; name: string; uid?: string; profileUrl?: string;
  hasUnreadMessages?: boolean; unreadMessageCount?: number; notificationCount?: number;
}
type AccountListener = (snapshot: SiteAccountSnapshot) => void;

/** 仅在本次运行中保留已确认的页面身份，不把上次登录当成本次登录。 */
export class SiteAccountStore {
  private static values: Map<string, SiteAccountSnapshot> = new Map();
  private static listeners: Map<string, AccountListener[]> = new Map();
  private static revisions: Map<string, number> = new Map();

  private static identities: Map<string, number> = new Map();

  static identityRevision(baseUrl: string): number { return SiteAccountStore.identities.get(ForumProvider.kind(baseUrl)) ?? 0; }

  private static copy(snapshot: SiteAccountSnapshot): SiteAccountSnapshot {
    return { state: snapshot.state, name: snapshot.name, uid: snapshot.uid, profileUrl: snapshot.profileUrl,
      hasUnreadMessages: snapshot.hasUnreadMessages, unreadMessageCount: snapshot.unreadMessageCount, notificationCount: snapshot.notificationCount };
  }

  static read(baseUrl: string): SiteAccountSnapshot {
    const snapshot: SiteAccountSnapshot | undefined = SiteAccountStore.values.get(ForumProvider.kind(baseUrl));
    return snapshot ? SiteAccountStore.copy(snapshot) : { state: 'unknown', name: '' };
  }

  static revision(baseUrl: string): number {
    return SiteAccountStore.revisions.get(ForumProvider.kind(baseUrl)) ?? 0;
  }

  static beginRead(baseUrl: string): number {
    const revision: number = SiteAccountStore.revision(baseUrl) + 1;
    SiteAccountStore.revisions.set(ForumProvider.kind(baseUrl), revision);
    return revision;
  }

  static reset(baseUrl: string): void {
    const key: string = ForumProvider.kind(baseUrl);
    SiteAccountStore.values.delete(key);
    SiteAccountStore.identities.set(key, SiteAccountStore.identityRevision(baseUrl) + 1);
    SiteAccountStore.revisions.set(key, SiteAccountStore.revision(baseUrl) + 1);
    for (const listener of SiteAccountStore.listeners.get(key) ?? []) listener({ state: 'unknown', name: '' });
  }

  static update(baseUrl: string, raw: string, expectedRevision: number): SiteAccountSnapshot | undefined {
    const key: string = ForumProvider.kind(baseUrl);
    if (!['tangpt', 'discuz'].includes(key) || SiteAccountStore.revision(baseUrl) !== expectedRevision || raw.length > 4096) return undefined;
    try {
      let value: Object = JSON.parse(raw) as Object;
      if (typeof value === 'string') value = JSON.parse(value as string) as Object;
      const snapshot: SiteAccountSnapshot = value as SiteAccountSnapshot;
      if (!snapshot || !['signedIn', 'guest'].includes(snapshot.state) || typeof snapshot.name !== 'string' ||
        snapshot.name.length > 80 || (snapshot.state === 'signedIn' && !snapshot.name.trim())) return undefined;
      const next: SiteAccountSnapshot = { state: snapshot.state, name: snapshot.state === 'signedIn' ? snapshot.name.trim() : '' };
      if (next.state === 'signedIn') {
        if (snapshot.uid !== undefined && (typeof snapshot.uid !== 'string' || !/^[1-9]\d{0,9}$/.test(snapshot.uid))) return undefined;
        if (snapshot.profileUrl !== undefined) {
          const canonical: string = ForumProvider.normalize(baseUrl);
          const expected: string = key === 'tangpt' ? `${canonical}/userdetails.php?id=${snapshot.uid}` : `${canonical}/home.php?mod=space&uid=${snapshot.uid}&do=profile`;
          if (!snapshot.uid || snapshot.profileUrl !== expected) return undefined;
        }
        if (snapshot.hasUnreadMessages !== undefined && typeof snapshot.hasUnreadMessages !== 'boolean') return undefined;
        for (const count of [snapshot.unreadMessageCount, snapshot.notificationCount]) {
          if (count !== undefined && (!Number.isInteger(count) || count < 0 || count > 9999999)) return undefined;
        }
        next.uid = snapshot.uid; next.profileUrl = snapshot.profileUrl;
        next.hasUnreadMessages = snapshot.hasUnreadMessages; next.unreadMessageCount = snapshot.unreadMessageCount;
        next.notificationCount = snapshot.notificationCount;
      }
      const previous: SiteAccountSnapshot | undefined = SiteAccountStore.values.get(key);
      if (!previous || previous.state !== next.state || previous.uid !== next.uid) {
        SiteAccountStore.identities.set(key, SiteAccountStore.identityRevision(baseUrl) + 1);
      }
      SiteAccountStore.values.set(key, next);
      SiteAccountStore.revisions.set(key, expectedRevision + 1);
      for (const listener of SiteAccountStore.listeners.get(key) ?? []) listener(SiteAccountStore.copy(next));
      return SiteAccountStore.copy(next);
    } catch (_) { return undefined; }
  }

  static subscribe(baseUrl: string, listener: AccountListener): () => void {
    const key: string = ForumProvider.kind(baseUrl);
    SiteAccountStore.listeners.set(key, [...(SiteAccountStore.listeners.get(key) ?? []), listener]);
    listener(SiteAccountStore.read(baseUrl));
    return () => { SiteAccountStore.listeners.set(key, (SiteAccountStore.listeners.get(key) ?? []).filter(item => item !== listener)); };
  }
}
