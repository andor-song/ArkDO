// 只为已知站点接入原生浏览。普通 GET 不等于安全：NexusPHP 的登出、删除等也是链接。
export class NexusSitePolicy {
  static useNative(address: string, enabled: boolean = true): boolean {
    return enabled && NexusSitePolicy.isReadUrl(address);
  }

  static supports(address: string): boolean {
    return /^https:\/\/(?:www\.)?tangpt\.top(?::443)?(?:[/?#]|$)/i.test(address);
  }

  static isLoginUrl(address: string): boolean {
    return NexusSitePolicy.supports(address) &&
      /^https:\/\/(?:www\.)?tangpt\.top(?::443)?\/login\.php(?:\?next=(?:%2f|\/)[a-z0-9_./-]{0,100})?$/i.test(address);
  }

  static isLoginSubmitUrl(address: string): boolean {
    return NexusSitePolicy.supports(address) &&
      /^https:\/\/(?:www\.)?tangpt\.top(?::443)?\/takelogin\.php$/i.test(address);
  }

  static isDownloadUrl(address: string): boolean {
    return /^https:\/\/(?:www\.)?tangpt\.top(?::443)?\/download\.php\?id=[1-9]\d{0,9}$/i.test(address);
  }

  static downloadUrl(detailUrl: string): string {
    if (!NexusSitePolicy.isReadUrl(detailUrl)) return '';
    const match: RegExpMatchArray | null = detailUrl.match(/^(https:\/\/[^/?#]+)\/details\.php\?([^#]+)/i);
    if (!match) return '';
    const id: RegExpMatchArray | null = match[2].match(/(?:^|&)id=([1-9]\d{0,9})(?:&|$)/);
    return id ? `${match[1]}/download.php?id=${id[1]}` : '';
  }

  static isEditorUrl(address: string): boolean {
    return /^https:\/\/(?:www\.)?tangpt\.top(?::443)?\/forums\.php\?action=(?:reply&topicid|newtopic&forumid)=[1-9]\d{0,9}$/i.test(address);
  }

  static allowsTopLevelRequest(address: string, method: string, pageKind: string): boolean {
    const verb: string = method.toUpperCase();
    if (pageKind === 'web') return true;
    if (verb === 'GET' && (NexusSitePolicy.isReadUrl(address) || NexusSitePolicy.isLoginUrl(address))) return true;
    // TangPT submits its real login form through JavaScript, which may not retain ArkWeb's gesture flag.
    if (pageKind === 'login' && verb === 'POST' && NexusSitePolicy.isLoginSubmitUrl(address)) return true;
    // Cloudflare challenge document and same-origin challenge continuations remain inside the site.
    return pageKind === 'challenge' && (NexusSitePolicy.isReadUrl(address) || NexusSitePolicy.isLoginUrl(address) ||
      /^https:\/\/(?:www\.)?tangpt\.top(?::443)?\/cdn-cgi\/challenge-platform\/[a-z0-9/_-]+(?:\?[^#]{0,512})?$/i.test(address));
  }

  static isReadUrl(address: string): boolean {
    if (!NexusSitePolicy.supports(address) || address.length > 2048) return false;
    if (address.includes('#') && !/#(?:top|last|pid\d+)?$/.test(address)) return false;
    const match: RegExpMatchArray | null = address.match(/^https:\/\/[^/?#]+([^#]*)/i);
    if (!match) return false;
    const parts: string[] = match[1].split('?');
    const path: string = parts[0] || '/';
    if (!['/', '/index.php', '/torrents.php', '/details.php', '/forums.php'].includes(path)) return false;
    const seen: string[] = [];
    let action: string = '';
    let id: string = '';
    let forumId: string = '';
    let topicId: string = '';
    if (parts.length > 2) return false;
    for (const pair of (parts[1] || '').split('&')) {
      if (pair.length === 0) continue;
      const split: number = pair.indexOf('=');
      let key: string;
      let value: string;
      try {
        key = decodeURIComponent(split < 0 ? pair : pair.substring(0, split));
        value = decodeURIComponent(split < 0 ? '' : pair.substring(split + 1)).replace(/\+/g, ' ');
      } catch (_) {
        return false;
      }
      if (seen.includes(key)) return false;
      seen.push(key);
      if (key === 'action') {
        if (path !== '/forums.php' || !['viewforum', 'viewtopic'].includes(value)) return false;
        action = value;
      } else if (key === 'page') {
        if (!/^(?:\d{1,8}|last|p[1-9]\d{0,9})$/.test(value)) return false;
      } else if (key === 'search') {
        if (!['/torrents.php', '/forums.php'].includes(path) || value.length > 120) return false;
      } else if (key === 'sort' && path === '/forums.php') {
        if (!['firstpostdesc', 'firstpostasc', 'lastpostdesc', 'lastpostasc'].includes(value)) return false;
      } else if (['id', 'forumid', 'topicid', 'authorid', 'hit', 'cat', 'sort', 'type', 'incldead', 'spstate',
        'search_area', 'search_mode', 'inclbookmarked'].includes(key)) {
        if (!/^\d{1,10}$/.test(value)) return false;
        if (key === 'authorid' && path !== '/forums.php') return false;
        if (key === 'id') id = value;
        if (key === 'forumid') forumId = value;
        if (key === 'topicid') topicId = value;
      } else {
        return false;
      }
    }
    if (path === '/details.php' && !/^[1-9]\d{0,9}$/.test(id)) return false;
    if (action === 'viewforum' && !/^[1-9]\d{0,9}$/.test(forumId)) return false;
    if (action === 'viewtopic' && !/^[1-9]\d{0,9}$/.test(topicId)) return false;
    if (path === '/forums.php' && seen.includes('search') && action !== 'viewforum') return false;
    return true;
  }

  static searchQuery(address: string): string {
    if (!NexusSitePolicy.isReadUrl(address)) return '';
    const match: RegExpMatchArray | null = address.match(/^https:\/\/[^/?#]+\/(?:torrents|forums)\.php\?([^#]*)/i);
    if (!match) return '';
    for (const pair of match[1].split('&')) {
      const split: number = pair.indexOf('=');
      if (split >= 0 && decodeURIComponent(pair.substring(0, split)) === 'search') {
        return decodeURIComponent(pair.substring(split + 1).replace(/\+/g, ' '));
      }
    }
    return '';
  }

  static searchUrl(query: string): string {
    const source: string = query.trim();
    let value: string = '';
    for (let index: number = 0; index < source.length && value.length < 120; index++) {
      const code: number = source.charCodeAt(index);
      if (code >= 0xD800 && code <= 0xDBFF) {
        const next: number = source.charCodeAt(index + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          if (value.length > 118) break;
          value += source.substring(index, index + 2);
          index++;
        } else value += '\uFFFD';
      } else value += code >= 0xDC00 && code <= 0xDFFF ? '\uFFFD' : source.charAt(index);
    }
    return `https://www.tangpt.top/torrents.php?search=${encodeURIComponent(value)}&search_area=0`;
  }

  static forumSearchUrl(address: string, query: string): string {
    if (!NexusSitePolicy.isReadUrl(address) || !/\/forums\.php\?/.test(address) ||
      !/[?&]action=viewforum(?:&|$)/.test(address)) return '';
    const id: RegExpMatchArray | null = address.match(/[?&]forumid=([1-9]\d{0,9})(?:&|$)/);
    if (!id) return '';
    const normalized: string = NexusSitePolicy.searchQuery(NexusSitePolicy.searchUrl(query));
    return `https://www.tangpt.top/forums.php?action=viewforum&forumid=${id[1]}&search=${encodeURIComponent(normalized)}`;
  }

  static isImageUrl(address: string): boolean {
    if (address.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(address)) return false;
    const match: RegExpMatchArray | null = address.match(/^https?:\/\/([a-z0-9.-]+)(?::(?:80|443))?(\/[^?#]*)(?:\?([^#]*))?$/i);
    if (!match || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(match[1]) ||
      /(?:^|\.)(?:localhost|local|internal)$/i.test(match[1]) ||
      /(?:^|\/)(?:track(?:er)?|announce|download)(?:[/.]|$)/i.test(match[2]) ||
      (!/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(match[2]) &&
        !(match[1].toLowerCase() === 'dbimgs.audiences.me' && match[2] === '/' && !!match[3]))) return false;
    for (const pair of (match[3] ?? '').split('&')) {
      try {
        if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(decodeURIComponent(pair.split('=')[0]))) return false;
      } catch (_) { return false; }
    }
    return true;
  }

  // Public links are opened only after a tap, in the normal browser route.
  static isPublicLink(address: string): boolean {
    if (address.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(address) || NexusSitePolicy.supports(address)) return false;
    const match: RegExpMatchArray | null = address.match(/^https?:\/\/([a-z0-9.-]+)(?::(?:80|443))?(?:[/?#]|$)/i);
    if (!match || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(match[1]) ||
      /(?:^|\.)(?:localhost|local|internal)$/i.test(match[1])) return false;
    for (const section of address.split(/[?#]/).slice(1)) {
      for (const pair of section.split('&')) {
        try {
          const key: string = decodeURIComponent(pair.split('=')[0]);
          if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(key)) return false;
        } catch (_) { return false; }
      }
    }
    return true;
  }
}
