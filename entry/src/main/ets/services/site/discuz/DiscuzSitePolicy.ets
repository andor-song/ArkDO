// 吾爱破解的原生阅读地址白名单；登录和写操作仍由用户在真实站点页面完成。
export class DiscuzSitePolicy {
  static supports(address: string): boolean {
    return /^https:\/\/(?:www\.)?52pojie\.cn(?::443)?(?:[/?#]|$)/i.test(address);
  }

  static isReadUrl(address: string): boolean {
    if (!DiscuzSitePolicy.supports(address) || address.length > 2048) return false;
    const match: RegExpMatchArray | null = address.match(/^https:\/\/[^/?#]+([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i);
    if (!match || (match[3] && !/^(?:pid\d+|post_\d+|lastpost|top)$/.test(match[3]))) return false;
    const path: string = match[1] || '/';
    if (/^\/(?:thread-[1-9]\d*-\d+-\d+|forum-[1-9]\d*-\d+)\.html$/.test(path)) return !match[2];
    if (path !== '/' && path !== '/forum.php') return false;
    let mod: string = '';
    let fid: string = '';
    let tid: string = '';
    const seen: Map<string, string> = new Map();
    const repeated: string[] = [];
    for (const pair of (match[2] || '').split('&')) {
      if (!pair) continue;
      const split: number = pair.indexOf('=');
      if (split < 1) return false;
      let key: string;
      let value: string;
      try { key = decodeURIComponent(pair.slice(0, split)); value = decodeURIComponent(pair.slice(split + 1)); }
      catch (_) { return false; }
      if (seen.has(key)) {
        // Published board pagers repeat one identical typeid/orderby; conflicting values remain invalid.
        if (!['typeid', 'orderby'].includes(key) || seen.get(key) !== value || repeated.includes(key)) return false;
        repeated.push(key);
        continue;
      }
      seen.set(key, value);
      if (key === 'mod') {
        if (!['forumdisplay', 'viewthread', 'guide', 'index'].includes(value)) return false;
        mod = value;
      } else if (['fid', 'tid', 'page', 'gid', 'typeid', 'authorid', 'digest'].includes(key)) {
        if (!/^\d{1,10}$/.test(value)) return false;
        if (key === 'fid') fid = value;
        if (key === 'tid') tid = value;
      } else if (key === 'mobile') {
        if (!/^[12]$/.test(value)) return false;
      } else if (key === 'view') {
        if (!['new', 'newthread', 'hot', 'digest', 'tech', 'soft'].includes(value)) return false;
      } else if (key === 'filter') {
        if (!['author', 'typeid', 'digest', 'heat', 'dateline', 'lastpost', 'hot'].includes(value)) return false;
      } else if (key === 'orderby') {
        if (!['dateline', 'lastpost', 'replies', 'views', 'heats'].includes(value)) return false;
      } else if (key === 'extra') {
        if (!DiscuzSitePolicy.isReadExtra(value)) return false;
      } else return false;
    }
    if (mod === 'forumdisplay' && !/^[1-9]\d*$/.test(fid)) return false;
    if (mod === 'viewthread' && !/^[1-9]\d*$/.test(tid)) return false;
    return true;
  }

  // Discuz carries the originating board's read filters in encoded thread links.
  private static isReadExtra(value: string): boolean {
    if (value.length > 256) return false;
    let context: string = value;
    try { if (!context.includes('=')) context = decodeURIComponent(context); } catch (_) { return false; }
    const seen: string[] = [];
    for (const pair of context.split('&')) {
      const split: number = pair.indexOf('=');
      if (split < 1) return false;
      const key: string = pair.slice(0, split);
      const entry: string = pair.slice(split + 1);
      if (seen.includes(key)) return false;
      seen.push(key);
      if (['page', 'typeid', 'digest'].includes(key)) { if (!/^\d{1,10}$/.test(entry)) return false; }
      else if (key === 'filter') { if (!['author', 'typeid', 'digest', 'heat', 'dateline', 'lastpost', 'hot'].includes(entry)) return false; }
      else if (key === 'orderby') { if (!['dateline', 'lastpost', 'replies', 'views', 'heats'].includes(entry)) return false; }
      else return false;
    }
    return seen.includes('page');
  }

  /** Search follows the site's published GET hot-search endpoint. Never permit writes or mixed search sessions. */
  static isSearchUrl(address: string): boolean {
    if (!DiscuzSitePolicy.supports(address) || address.length > 2048) return false;
    const match: RegExpMatchArray | null = address.match(/^https:\/\/[^/?#]+\/search\.php\?([^#]+)$/i);
    if (!match) return false;
    let mod: string = '';
    let query: string = '';
    let searchId: string = '';
    const seen: string[] = [];
    try {
      for (const pair of match[1].split('&')) {
        const split: number = pair.indexOf('=');
        if (split < 1) return false;
        const key: string = decodeURIComponent(pair.slice(0, split));
        const value: string = decodeURIComponent(pair.slice(split + 1).replace(/\+/g, ' '));
        if (seen.includes(key) || /[\u0000-\u001f\u007f]/.test(value)) return false;
        seen.push(key);
        if (key === 'mod') { if (value !== 'forum') return false; mod = value; }
        else if (key === 'srchtxt') {
          if (value.trim().length === 0 || value.length > 120) return false;
          query = value;
        } else if (key === 'searchid') {
          if (!/^[1-9]\d{0,9}$/.test(value)) return false;
          searchId = value;
        } else if (key === 'page') { if (!/^[1-9]\d{0,5}$/.test(value)) return false; }
        else if (key === 'searchsubmit') { if (!['true', 'yes'].includes(value)) return false; }
        else if (key === 'source') { if (value !== 'hotsearch') return false; }
        else if (key === 'srchtype') { if (value !== 'title') return false; }
        else if (key === 'orderby') { if (!['lastpost', 'dateline', 'replies', 'views'].includes(value)) return false; }
        else if (key === 'ascdesc') { if (!['asc', 'desc'].includes(value)) return false; }
        else return false;
      }
    } catch (_) { return false; }
    if (mod !== 'forum' || (query.length > 0 && searchId.length > 0)) return false;
    if (query.length > 0) return seen.includes('searchsubmit') && !seen.includes('page');
    if (searchId.length > 0) return !seen.includes('source') && !seen.includes('srchtype');
    return seen.length === 1;
  }

  static searchQuery(address: string): string {
    if (!DiscuzSitePolicy.isSearchDocumentUrl(address)) return '';
    const external: boolean = DiscuzSitePolicy.isExternalSearchUrl(address);
    try {
      for (const pair of address.substring(address.indexOf('?') + 1).split('&')) {
        const split: number = pair.indexOf('=');
        const decodedKey: string = decodeURIComponent(pair.substring(0, split));
        const key: string = external ? decodedKey.toLowerCase() : decodedKey;
        if (key === (external ? 'q' : 'srchtxt')) {
          const value: string = decodeURIComponent(pair.substring(split + 1).replace(/\+/g, ' '));
          return external ? value.replace(/\s*site:52pojie\.cn\s*$/i, '').trim() : value;
        }
      }
    } catch (_) {}
    return '';
  }

  static searchUrl(query: string): string {
    // Avoid splitting surrogate pairs when bounding arbitrary native TextInput input.
    let safe: string = '';
    const input: string = query.trim().replace(/[\u0000-\u001f\u007f]/g, ' ');
    for (let index: number = 0; index < input.length && safe.length < 120; index++) {
      const code: number = input.charCodeAt(index);
      if (code >= 0xD800 && code <= 0xDBFF) {
        const next: number = input.charCodeAt(index + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          if (safe.length > 118) break;
          safe += input.substring(index, index + 2);
          index++;
        } else safe += '\uFFFD';
      } else safe += code >= 0xDC00 && code <= 0xDFFF ? '\uFFFD' : input.charAt(index);
    }
    return safe.trim().length > 0
      ? `https://www.52pojie.cn/search.php?mod=forum&srchtxt=${encodeURIComponent(safe)}&searchsubmit=true`
      : '';
  }

  /** Preserve native Unicode input after the GBK forum redirects its search to Bing. */
  static externalSearchUrl(query: string): string {
    const bounded: string = DiscuzSitePolicy.searchQuery(DiscuzSitePolicy.searchUrl(query));
    return bounded.length > 0
      ? `https://www.bing.com/search?q=${encodeURIComponent(`${bounded} site:52pojie.cn`)}&form=AWRE`
      : '';
  }

  /** The live public search endpoint currently redirects to Bing. Classify it without loading an external reader. */
  static isExternalSearchUrl(address: string): boolean {
    if (address.length > 4096 || !/^https:\/\/(?:www|cn)\.bing\.com(?::443)?\/search\?[^#\s]+$/i.test(address)) return false;
    const query: string = address.substring(address.indexOf('?') + 1);
    let scope: string = '';
    const seen: string[] = [];
    try {
      for (const pair of query.split('&')) {
        const split: number = pair.indexOf('=');
        if (split < 1) return false;
        const key: string = decodeURIComponent(pair.substring(0, split)).toLowerCase();
        const value: string = decodeURIComponent(pair.substring(split + 1).replace(/\+/g, ' '));
        if (seen.includes(key) || /[\u0000-\u001f\u007f]/.test(value)) return false;
        seen.push(key);
        if (key === 'q') { scope = value; if (scope.length > 160) return false; }
        else if (key === 'first' || key === 'count') { if (!/^[1-9]\d{0,5}$/.test(value)) return false; }
        else if (['form', 'sp', 'sc', 'qs', 'pq', 'sk', 'cvid', 'fpig'].includes(key)) {
          if (value.length > 160 || /[<>]/.test(value)) return false;
        } else return false;
      }
    } catch (_) { return false; }
    return /(?:^|\s)site:52pojie\.cn\s*$/i.test(scope);
  }

  static isSearchDocumentUrl(address: string): boolean {
    return DiscuzSitePolicy.isSearchUrl(address) || DiscuzSitePolicy.isExternalSearchUrl(address);
  }

  static isLoginUrl(address: string): boolean {
    if (!DiscuzSitePolicy.supports(address) || address.length > 2048) return false;
    const match: RegExpMatchArray | null = address.match(/^https:\/\/[^/?#]+\/member\.php\?([^#]+)$/i);
    if (!match) return false;
    let mod: string = '';
    let action: string = '';
    const seen: string[] = [];
    try {
      for (const pair of match[1].split('&')) {
        const split: number = pair.indexOf('=');
        if (split < 1) return false;
        const key: string = decodeURIComponent(pair.slice(0, split));
        const value: string = decodeURIComponent(pair.slice(split + 1));
        if (seen.includes(key)) return false;
        seen.push(key);
        if (key === 'mod') mod = value;
        if (key === 'action') action = value;
      }
    } catch (_) { return false; }
    return mod === 'logging' && action === 'login';
  }

  static allowsTopLevelRequest(address: string, method: string, kind: string): boolean {
    if (kind === 'web') return true;
    if (method.toUpperCase() === 'GET' && (DiscuzSitePolicy.isReadUrl(address) || DiscuzSitePolicy.isLoginUrl(address))) return true;
    if (kind === 'login' && method.toUpperCase() === 'POST' && DiscuzSitePolicy.isLoginUrl(address)) return true;
    return kind === 'challenge' && DiscuzSitePolicy.supports(address) &&
      /\/cdn-cgi\/challenge-platform\//.test(address);
  }
}
