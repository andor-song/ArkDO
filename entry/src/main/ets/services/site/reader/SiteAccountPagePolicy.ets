export type SiteAccountPageKind = 'profile' | 'topics' | 'replies' | 'notifications' | 'messages' | 'message' | 'favorites';
export interface SiteAccountRoute { kind: SiteAccountPageKind; url: string; explicit: boolean; }
export interface SiteAccountClassification { kind: SiteAccountPageKind; interaction: 'passive' | 'explicit'; }

/** Fixed upstream account routes. GET can clear reminders; caller must honor interaction. */
export class SiteAccountPagePolicy {
  static classify(url: string): SiteAccountClassification | undefined {
    const parts: string[] | undefined = SiteAccountPagePolicy.parts(url);
    if (!parts) return undefined;
    const params: Map<string, string> | undefined = SiteAccountPagePolicy.params(parts[2]);
    if (!params) return undefined;
    const p: Map<string, string> = params;
    const keys: string[] = Array.from(p.keys());
    const only = (allowed: string[]): boolean => keys.every((key: string) => allowed.includes(key));
    const positive = (key: string): boolean => /^[1-9]\d{0,9}$/.test(p.get(key) ?? '');
    const page: string = p.get('page') ?? '';
    const tang: boolean = /tangpt\.top/i.test(parts[0]);
    if (p.has('page') && !(tang ? /^(?:0|[1-9]\d{0,7})$/ : /^[1-9]\d{0,7}$/).test(page)) return undefined;
    if (tang) {
      if (parts[1] === '/userdetails.php' && only(['id']) && positive('id')) return { kind: 'profile', interaction: 'passive' };
      if (parts[1] === '/torrents.php' && only(['inclbookmarked','allsec','incldead','spstate','page']) &&
        p.get('inclbookmarked') === '1' && p.get('allsec') === '1' && p.get('incldead') === '0' &&
        (!p.has('spstate') || p.get('spstate') === '0')) return { kind: 'favorites', interaction: 'passive' };
      if (parts[1] !== '/messages.php') return undefined;
      if (p.get('action') === 'viewmessage' && only(['action','id']) && positive('id')) return { kind: 'message', interaction: 'explicit' };
      if (only(['action','box','unread','page','keyword','place']) && (!p.has('action') || p.get('action') === 'viewmailbox') &&
        (!p.has('box') || ['0','1','-1'].includes(p.get('box') ?? '')) &&
        (!p.has('unread') || ['yes','no'].includes(p.get('unread') ?? '')) &&
        (!p.has('keyword') || (p.get('keyword') ?? '').length <= 120) &&
        (!p.has('place') || ['title','body','both'].includes(p.get('place') ?? ''))) return { kind: 'messages', interaction: 'passive' };
      return undefined;
    }
    if (parts[1] !== '/home.php' || p.get('mod') !== 'space') return undefined;
    if (p.get('do') === 'profile' && only(['mod','do','uid']) && positive('uid')) return { kind: 'profile', interaction: 'passive' };
    if (p.get('do') === 'thread' && only(['mod','do','uid','view','type','from','page','order']) &&
      (!p.has('order') || p.get('order') === 'dateline') &&
      p.get('view') === 'me' && ['thread','reply'].includes(p.get('type') ?? '') &&
      (!p.has('uid') || positive('uid')) && (!p.has('from') || ['', 'space'].includes(p.get('from') ?? '')))
      return { kind: p.get('type') === 'reply' ? 'replies' : 'topics', interaction: 'passive' };
    if (p.get('do') === 'notice' && only(['mod','do','isread','page','view','type']) &&
      (!p.has('view') || p.get('view') === 'all') && (!p.has('type') || p.get('type') === '') &&
      (!p.has('isread') || p.get('isread') === '1')) return { kind: 'notifications', interaction: 'explicit' };
    if (p.get('do') === 'favorite' && only(['mod','do','type','page','uid','from']) &&
      ['all','thread','forum'].includes(p.get('type') ?? 'all') && (!p.has('uid') || positive('uid')) &&
      (!p.has('from') || p.get('from') === '')) return { kind: 'favorites', interaction: 'passive' };
    if (p.get('do') !== 'pm') return undefined;
    if (!p.has('subop') && only(['mod','do','filter','page']) &&
      ['privatepm','newpm','announcepm'].includes(p.get('filter') ?? 'privatepm')) return { kind: 'messages', interaction: 'explicit' };
    if (p.get('subop') === 'viewg' && only(['mod','do','subop','pmid']) && positive('pmid')) return { kind: 'message', interaction: 'explicit' };
    if (p.get('subop') === 'view' && only(['mod','do','subop','touid','plid','type','page']) &&
      ((positive('touid') && !p.has('plid') && !p.has('type')) || (positive('plid') && p.get('type') === '1' && !p.has('touid'))))
      return { kind: 'message', interaction: 'explicit' };
    return undefined;
  }

  static samePageFamily(from: string, to: string, uid: string = ''): boolean {
    const a: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(from);
    const b: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(to);
    return !!a && !!b && a.kind === b.kind && SiteAccountPagePolicy.family(from, uid) === SiteAccountPagePolicy.family(to, uid);
  }

  static sameDocument(a: string, b: string): boolean {
    return SiteAccountPagePolicy.key(a) === SiteAccountPagePolicy.key(b);
  }

  static accountUid(url: string): string {
    const parts: string[] | undefined = SiteAccountPagePolicy.parts(url);
    const p: Map<string,string> | undefined = parts ? SiteAccountPagePolicy.params(parts[2]) : undefined;
    return p?.get(parts && /tangpt\.top/.test(parts[0]) ? 'id' : 'uid') ?? '';
  }

  private static family(url: string, uid: string = ''): string {
    const parts: string[] | undefined = SiteAccountPagePolicy.parts(url);
    if (!parts) return '';
    const p: Map<string,string> = SiteAccountPagePolicy.params(parts[2]) ?? new Map();
    p.delete('page'); p.delete('from');
    if (uid && ['favorite','thread'].includes(p.get('do') ?? '') && !p.has('uid')) p.set('uid', uid);
    if (parts[1] === '/messages.php' && !p.has('id')) {
      if (!p.has('action')) p.set('action','viewmailbox');
      if (!p.has('box') || p.get('box') === '0') p.set('box','1');
    }
    if (parts[1] === '/torrents.php' && p.get('inclbookmarked') === '1' && !p.has('spstate')) p.set('spstate', '0');
    if (p.get('do') === 'thread' && !p.has('order')) p.set('order', 'dateline');
    if (p.get('do') === 'notice') {
      if (!p.has('view')) p.set('view', 'all');
      if (!p.has('type')) p.set('type', '');
      if (!p.has('isread')) p.set('isread', '1');
    }
    if (p.get('do') === 'pm' && !p.has('subop') && !p.has('filter')) p.set('filter','privatepm');
    return `${parts[0]}${parts[1]}?${Array.from(p.keys()).sort().map((key: string) => `${key}=${p.get(key)}`).join('&')}`;
  }

  private static key(url: string): string {
    const parts: string[] | undefined = SiteAccountPagePolicy.parts(url);
    if (!parts) return '';
    const p: Map<string,string> | undefined = SiteAccountPagePolicy.params(parts[2]);
    return p ? `${parts[0]}${parts[1]}?${Array.from(p.keys()).sort().map((key: string) => `${key}=${p.get(key)}`).join('&')}` : '';
  }

  private static parts(url: string): string[] | undefined {
    if (typeof url !== 'string' || url.length > 2048 || /[\s\\\u0000-\u001f\u007f]/.test(url)) return undefined;
    const m: RegExpMatchArray | null = url.match(/^(https:\/\/(?:www\.)?(?:tangpt\.top|52pojie\.cn))(?::443)?(\/[a-z]+\.php)(?:\?([^#]*))?(?:#(?:last|top)?)?$/i);
    return m ? [m[1].toLowerCase(),m[2],m[3] ?? ''] : undefined;
  }

  private static params(query: string): Map<string,string> | undefined {
    const result: Map<string,string> = new Map();
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const index: number = pair.indexOf('=');
      if (index < 1) return undefined;
      try {
        const key: string = decodeURIComponent(pair.slice(0,index));
        const value: string = decodeURIComponent(pair.slice(index+1).replace(/\+/g,' '));
        if (result.has(key) || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
        result.set(key,value);
      } catch (_) { return undefined; }
    }
    return result;
  }
}
