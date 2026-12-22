// 在站点自己的 Web 文档内提取已返回的展示内容；不 fetch、不读 Cookie/表单、不点击链接。
// 支持 NexusPHP 的已知正文结构；无法识别的站点定制页保留原网页。
export function createNexusPageScript(): string {
  return String.raw`(() => {
    const result = { kind: 'unsupported', url: '', title: 'TangPT', meta: '', items: [], blocks: [], pages: [], actions: [] };
    const allowedOrigin = /^https:\/\/(?:www\.)?tangpt\.top$/i;
    if (!allowedOrigin.test(location.origin)) return JSON.stringify(result);
    const skip = 'script,style,form,input,textarea,button,select,iframe,noscript';
    const clean = (s, max = 800) => String(s || '').replace(/([?&#])([^=&#\s<>"']+)=([^&#\s<>"']*)/g,
      (whole, separator, rawKey, value) => {
        let key = rawKey;
        try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch (_) {}
        return separator + rawKey + '=' + (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(key) ? '[已隐藏]' : value);
      }).replace(/[\t\r ]+/g, ' ').replace(/ *\n */g, '\n').trim().slice(0, max);
    const visible = node => {
      for (let n = node; n && n.nodeType === 1; n = n.parentElement) {
        if (n.hidden || n.getAttribute('aria-hidden') === 'true' ||
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute('style') || '')) return false;
        try {
          const computed = getComputedStyle(n);
          if (computed.display === 'none' || computed.visibility === 'hidden' || computed.visibility === 'collapse') return false;
        } catch (_) {}
      }
      return true;
    };
    const text = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) return node.textContent || '';
      if (node.nodeType !== 1 || node.matches(skip) || !visible(node)) return '';
      if (node.tagName === 'BR') return '\n';
      if (node.tagName === 'DETAILS' && !node.hasAttribute('open')) {
        return text(Array.from(node.children).find(n => n.tagName === 'SUMMARY'));
      }
      return Array.from(node.childNodes).map(text).join('') + (/^(P|DIV|H[1-6]|LI|TR)$/.test(node.tagName) ? '\n' : '');
    };
    const readUrl = (raw) => {
      try {
        const u = new URL(raw, location.href);
        if (!allowedOrigin.test(u.origin) || u.username || u.password || u.href.length > 2048) return '';
        if (u.hash && !/^#(?:top|last|pid\d+)?$/.test(u.hash)) return '';
        if (!['/', '/index.php', '/torrents.php', '/details.php', '/forums.php'].includes(u.pathname)) return '';
        const seen = new Set();
        for (const [key, value] of u.searchParams) {
          if (seen.has(key)) return '';
          seen.add(key);
          if (key === 'action') {
            if (u.pathname !== '/forums.php' || !['viewforum', 'viewtopic'].includes(value)) return '';
          } else if (key === 'page') {
            if (!/^(?:\d{1,8}|last|p[1-9]\d{0,9})$/.test(value)) return '';
          } else if (key === 'search') {
            if (!['/torrents.php','/forums.php'].includes(u.pathname) || value.length > 120) return '';
          } else if (key === 'sort' && u.pathname === '/forums.php') {
            if (!['firstpostdesc','firstpostasc','lastpostdesc','lastpostasc'].includes(value)) return '';
          } else if (['id','forumid','topicid','authorid','hit','cat','sort','type','incldead','spstate','search_area','search_mode','inclbookmarked'].includes(key)) {
            if (!/^\d{1,10}$/.test(value)) return '';
            if (key === 'authorid' && u.pathname !== '/forums.php') return '';
          } else return '';
        }
        if (u.pathname === '/details.php' && !/^[1-9]\d{0,9}$/.test(u.searchParams.get('id') || '')) return '';
        const action = u.searchParams.get('action');
        if (action === 'viewforum' && !/^[1-9]\d{0,9}$/.test(u.searchParams.get('forumid') || '')) return '';
        if (action === 'viewtopic' && !/^[1-9]\d{0,9}$/.test(u.searchParams.get('topicid') || '')) return '';
        if (u.pathname === '/forums.php' && u.searchParams.has('search') && action !== 'viewforum') return '';
        return u.href;
      } catch (_) { return ''; }
    };
    const publicLink = raw => {
      try {
        const u = new URL(raw, location.href);
        if (!/^https?:$/.test(u.protocol) || allowedOrigin.test(u.origin) || u.username || u.password || u.port || u.href.length > 2048 ||
          !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(u.hostname) || /(?:^|\.)(?:localhost|local|internal)$/i.test(u.hostname)) return '';
        for (const section of u.href.split(/[?#]/).slice(1)) {
          for (const pair of section.split('&')) {
            if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(decodeURIComponent(pair.split('=')[0]))) return '';
          }
        }
        return u.href;
      } catch (_) { return ''; }
    };
    result.url = readUrl(location.href);
    const login = Array.from(document.querySelectorAll('form')).some(f => {
      if (!visible(f) || !f.querySelector('input[name="username"]') || !f.querySelector('input[type="password"]')) return false;
      try {
        const target = new URL(f.getAttribute('action') || '', location.href);
        return allowedOrigin.test(target.origin) && !target.username && !target.password && target.pathname === '/takelogin.php';
      } catch (_) { return false; }
    });
    if (login) { result.kind = 'login'; return JSON.stringify(result); }
    const contentPresent = document.querySelector('table.torrents,#kdescr,div[id^="pid"][id$="body"],#news,.news');
    const challenge = Array.from(document.querySelectorAll('[id^="cf-chl-"],script[src*="challenge-platform"],#challenge-form')).some(visible) ||
      (!contentPresent && Array.from(document.querySelectorAll('.cf-turnstile,.g-recaptcha')).some(visible));
    if (challenge) {
      result.kind = 'challenge'; return JSON.stringify(result);
    }
    if (!result.url) return JSON.stringify(result);
    const heading = document.querySelector('h1#top,h1 #top') || document.querySelector('h1');
    result.title = (clean(text(heading), 400) || clean(document.title, 200) || 'TangPT')
      .replace(/\s*-\s*Powered by NexusPHP.*$/i, '').replace(/^不可躺\s*::\s*/, '');
    const imageUrl = raw => {
      try {
        if (!raw) return '';
        const u = new URL(raw, location.href);
        // NexusPHP user badges draw CSS sprites over this transparent placeholder.
        if (u.origin === location.origin && u.pathname === '/pic/trans.gif') return '';
        if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.hash ||
            (u.port && !['80','443'].includes(u.port)) || u.href.length > 2048 ||
            !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(u.hostname) ||
            /(?:^|\.)(?:localhost|local|internal)$/i.test(u.hostname) ||
            /(?:^|\/)(?:track(?:er)?|announce|download)(?:[/.]|$)/i.test(u.pathname) ||
            (!/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(u.pathname) &&
              !(u.hostname === 'dbimgs.audiences.me' && u.pathname === '/' && u.search))) return '';
        for (const key of u.searchParams.keys()) {
          if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(key)) return '';
        }
        return u.href;
      } catch (_) { return ''; }
    };
    const imageSource = node => {
      const lazy = ['data-src', 'data-original', 'data-lazy-src'].map(key => node.getAttribute(key));
      const candidates = [...lazy, node.currentSrc, node.getAttribute('src')];
      for (const raw of candidates) { const url = imageUrl(raw); if (url) return url; }
      const source = node.getAttribute('srcset') || node.parentElement?.querySelector('source[srcset]')?.getAttribute('srcset') || '';
      for (const entry of source.split(',').reverse()) {
        const url = imageUrl(entry.trim().split(/\s+/)[0]); if (url) return url;
      }
      return '';
    };
    const compact = (node, max = 180) => clean(text(node), max).replace(/\s+/g, ' ');
    const itemKeys = new Set();
    const addItem = (anchor, meta) => {
      if (!anchor || result.items.length >= 200) return;
      const url = readUrl(anchor.getAttribute('href') || '');
      if (!url) return;
      const u = new URL(url);
      const key = u.pathname + ':' + (u.searchParams.get('id') || u.searchParams.get('topicid') || u.searchParams.get('forumid') || '');
      const poster = anchor.querySelector('img');
      const title = clean(anchor.getAttribute('title') || text(anchor) ||
        (poster && (poster.getAttribute('title') || poster.getAttribute('alt'))), 400);
      if (!title || itemKeys.has(key)) return;
      itemKeys.add(key);
      const item = { title, url, meta: clean(meta, 700).replace(/\s+/g, ' ') };
      const thumbnail = poster && imageSource(poster);
      if (thumbnail) item.imageUrl = thumbnail;
      result.items.push(item);
    };
    const torrents = document.querySelector('table.torrents');
    if (torrents && location.pathname === '/torrents.php') {
      result.kind = 'listing';
      const rows = Array.from(torrents.querySelectorAll('tr')).filter(r => r.closest('table') === torrents);
      const headers = rows[0] ? Array.from(rows[0].children).filter(c => /^(TD|TH)$/.test(c.tagName)) : [];
      const labels = headers.map(c => {
        const hint = (text(c) + ' ' + Array.from(c.querySelectorAll('img')).map(i => i.getAttribute('alt') + ' ' + i.className).join(' ')).toLowerCase();
        if (/seed|做种|做種/.test(hint)) return '做种';
        if (/leech|下载|下載/.test(hint)) return '下载';
        if (/size|体积|體積|大小/.test(hint)) return '体积';
        if (/snatch|完成/.test(hint)) return '完成';
        if (/comment|评论|評論/.test(hint)) return '评论';
        if (/time|时间|時間/.test(hint)) return '时间';
        return '';
      });
      for (const row of rows) {
        const a = Array.from(row.querySelectorAll('table.torrentname a[href],a[href]')).find(a => {
          const url = readUrl(a.getAttribute('href') || '');
          return url && new URL(url).pathname === '/details.php' &&
            clean(a.getAttribute('title') || text(a), 400).length > 0;
        });
        if (!a) continue;
        const cells = Array.from(row.children).filter(c => /^(TD|TH)$/.test(c.tagName));
        const meta = cells.map((c, i) => labels[i] ? labels[i] + ' ' + compact(c, 100) : '').filter(Boolean).join(' · ');
        addItem(a, meta);
      }
    }
    const bodyBlocks = (root) => {
      if (!root || result.blocks.length >= 400) return;
      let pending = '';
      const flush = () => {
        const value = clean(pending, 12000); pending = '';
        if (value && result.blocks.length < 400) result.blocks.push({ type: 'text', text: value, url: '' });
      };
      const visit = node => {
        if (result.blocks.length >= 400) return;
        if (node.nodeType === 3) { pending += node.textContent || ''; return; }
        if (node.nodeType !== 1 || node.matches(skip) || !visible(node)) return;
        const tag = node.tagName;
        if (tag === 'BR') { pending += '\n'; return; }
        if (tag === 'DETAILS' && !node.hasAttribute('open')) {
          flush();
          const summary = Array.from(node.children).find(n => n.tagName === 'SUMMARY');
          if (summary) visit(summary);
          flush(); return;
        }
        if (tag === 'IMG') {
          const url = imageSource(node);
          if (url) {
            flush();
            const block = { type: 'image', text: clean(node.getAttribute('alt'), 100), url };
            const width = Number(node.naturalWidth || node.getAttribute('width'));
            const height = Number(node.naturalHeight || node.getAttribute('height'));
            if (width > 0 && height > 0 && width <= 100000 && height <= 100000) {
              block.width = width; block.height = height;
            }
            result.blocks.push(block);
          }
          return;
        }
        const block = /^(P|DIV|H[1-6]|LI|TR|BLOCKQUOTE|PRE|TABLE)$/.test(tag);
        if (block) flush();
        if (tag === 'A') {
          // BBCode commonly wraps posters/screenshots in links to their image host.
          // Keep the image itself even when the destination is not a readable site route.
          if (node.querySelector('img,picture')) {
            flush();
            for (const child of node.childNodes) visit(child);
            flush();
            return;
          }
          const url = readUrl(node.getAttribute('href') || '');
          if (url) {
            flush(); result.blocks.push({ type: 'link', text: clean(text(node), 400) || '查看', url }); return;
          }
          const external = publicLink(node.getAttribute('href') || '');
          if (external) {
            flush(); result.blocks.push({ type: 'webLink', text: clean(text(node), 400) || '打开链接', url: external }); return;
          }
          const label = clean(text(node), 400);
          pending += /https?:\/\/|[?&#]|%[0-9a-f]{2}/i.test(label) ? '链接请在网页中查看' : label;
          return;
        }
        if (/^H[1-6]$/.test(tag) || tag === 'PRE' || tag === 'BLOCKQUOTE' || tag === 'LI') {
          const value = clean(text(node), 12000);
          if (value && !node.querySelector('img,picture')) {
            const type = /^H[1-6]$/.test(tag) ? 'heading' : tag === 'PRE' ? 'code' : tag === 'LI' ? 'listItem' : 'quote';
            result.blocks.push({ type, text: value, url: '' }); return;
          }
        }
        for (const child of node.childNodes) visit(child);
        if (block) flush();
      };
      visit(root); flush();
    };
    if (location.pathname === '/details.php') {
      const description = document.querySelector('#kdescr');
      if (description) {
        result.kind = 'detail';
        bodyBlocks(description);
        const labels = /^(体积|體積|大小|类型|類型|发布|發佈|上传时间|上傳時間|种子数|種子數|做种|做種|下载数|下載數|完成|文件数|文件數|size|type|added|seeders|leechers|completed|files)/i;
        result.meta = Array.from(document.querySelectorAll('td.rowhead')).map(c => {
          const label = clean(text(c), 40);
          return labels.test(label) ? label + ' ' + compact(c.nextElementSibling) : '';
        }).filter(Boolean).slice(0, 12).join(' · ');
        const id = new URL(location.href).searchParams.get('id');
        if (Array.from(document.querySelectorAll('a[href]')).some(a => {
          try {
            const u = new URL(a.getAttribute('href'), location.href);
            return visible(a) && allowedOrigin.test(u.origin) && !u.username && !u.password && !u.hash &&
              u.pathname === '/download.php' && u.searchParams.get('id') === id && Array.from(u.searchParams.keys()).join() === 'id';
          } catch (_) { return false; }
        })) result.actions.push('download');
        const bookmark = document.getElementById('bookmark0');
        if (bookmark && visible(bookmark) && new RegExp('^javascript:\\s*bookmark\\(\\s*' + id + '\\s*,\\s*0\\s*\\);?\\s*$', 'i')
          .test(bookmark.getAttribute('href') || '')) result.actions.push('bookmark');
      }
    } else if (location.pathname === '/forums.php') {
      const postBodies = Array.from(document.querySelectorAll('div[id^="pid"][id$="body"]')).filter(n => /^pid\d+body$/.test(n.id));
      if (postBodies.length) {
        result.kind = 'detail';
        postBodies.slice(0, 60).forEach((p, i) => {
          if (result.blocks.length >= 400) return;
          const header = document.getElementById(p.id.replace(/body$/, ''));
          const cells = header ? Array.from(header.querySelectorAll('td')).filter(c => c.closest('table') === header) : [];
          const info = cells[0] ? clean(text(cells[0]), 400).split('|')[0].trim() : '';
          const floor = cells[1] && cells[1].querySelector('font.big b');
          const label = floor ? clean(text(floor), 12) + ' 楼' : '#' + p.id.replace(/\D/g, '');
          result.blocks.push({ type: 'postHeader', text: info ? label + ' · ' + info : label, url: '' }); bodyBlocks(p);
        });
        const compose = document.querySelector('form#compose');
        if (compose && visible(compose) && compose.querySelector('textarea[name="body"]')) result.actions.push('reply');
      } else if (new URL(location.href).searchParams.get('action') !== 'viewtopic') {
        const targetAction = new URL(location.href).searchParams.get('action') === 'viewforum' ? 'viewtopic' : 'viewforum';
        for (const a of document.querySelectorAll('a[href]')) {
          const url = readUrl(a.getAttribute('href') || '');
          if (!url) continue;
          const u = new URL(url);
          if (u.pathname === '/forums.php' && u.searchParams.get('action') === targetAction) {
            let row = a.closest('tr');
            for (let candidate = row; candidate; candidate = candidate.parentElement && candidate.parentElement.closest('tr')) {
              const cells = Array.from(candidate.children).filter(c => /^(TD|TH)$/.test(c.tagName));
              if (cells.length > 1 && cells.some(c => c.classList.contains('rowfollow'))) { row = candidate; break; }
            }
            const cells = row ? Array.from(row.children).filter(c => /^(TD|TH)$/.test(c.tagName)) : [];
            const labels = targetAction === 'viewtopic' ? ['作者', '回复 / 浏览', '最后回复'] : ['主题', '帖子', '最后回复', '版主'];
            const meta = cells.filter(c => !c.contains(a)).map((c, i) => {
              const value = clean(text(c), 180).replace(/\s+/g, ' ');
              return value ? (labels[i] || '') + ' ' + value : '';
            }).filter(Boolean).join(' · ');
            addItem(a, meta);
          }
        }
        if (result.items.length) result.kind = 'listing';
        if (targetAction === 'viewtopic' && Array.from(document.querySelectorAll('a[href]')).some(a => {
          try {
            const u = new URL(a.getAttribute('href'), location.href);
            return visible(a) && allowedOrigin.test(u.origin) && u.pathname === '/forums.php' &&
              u.searchParams.get('action') === 'newtopic' && u.searchParams.get('forumid') === new URL(location.href).searchParams.get('forumid');
          } catch (_) { return false; }
        })) result.actions.push('newTopic');
      }
    } else if (location.pathname === '/' || location.pathname === '/index.php') {
      const content = document.querySelector('table.mainouter');
      if (content) {
        // 首页推荐海报是独立的详情入口，不属于公告正文。
        for (const anchor of content.querySelectorAll('a[href]')) {
          const poster = anchor.querySelector('img');
          const url = readUrl(anchor.getAttribute('href') || '');
          if (poster && visible(anchor) && url && new URL(url).pathname === '/details.php' && imageSource(poster)) {
            addItem(anchor, '');
          }
        }
        // 仅提取公告区域，不能把账号信息、群聊等整张主表当正文。
        const news = content.querySelector('#news,.news');
        if (news) { bodyBlocks(news); if (result.blocks.length) result.kind = 'home'; }
        else {
          const label = Array.from(content.querySelectorAll('h2')).find(h => {
            const title = clean(Array.from(h.childNodes).filter(n => n.nodeType !== 1 || n.tagName !== 'A').map(text).join(''));
            return visible(h) && /^(最近消息|最新消息|网站公告|網站公告|Recent news|News)$/i.test(title);
          });
          const table = label && label.nextElementSibling;
          if (table && table.tagName === 'TABLE') {
            for (const anchor of table.querySelectorAll('a[href]')) {
              if (result.blocks.length >= 399) break;
              const toggle = /^\s*javascript:\s*klappe_news\(\s*['"]a(\d+)['"]\s*\)\s*;?\s*$/i.exec(anchor.getAttribute('href') || '');
              const body = anchor.nextElementSibling;
              const title = Array.from(anchor.children).find(n => n.tagName === 'B');
              if (!toggle || !title || !visible(anchor) || !body || body.tagName !== 'DIV' ||
                  body.id !== 'ka' + toggle[1] || !visible(body) || anchor.closest('table') !== table) continue;
              const heading = clean(text(title), 400);
              if (!heading) continue;
              const start = result.blocks.length;
              result.blocks.push({ type: 'heading', text: heading, url: '' });
              bodyBlocks(body);
              if (result.blocks.length === start + 1) result.blocks.pop();
            }
            if (result.blocks.length) result.kind = 'home';
          }
        }
        if (result.items.length) result.kind = 'home';
      }
    }
    if (result.kind === 'listing') {
      result.featured = [];
      const seen = new Set();
      for (const poster of document.querySelectorAll('table.mainouter img[alt="poster"]')) {
        if (result.featured.length >= 20) break;
        const anchor = poster.closest('a[href]');
        const url = anchor && readUrl(anchor.getAttribute('href'));
        const image = imageSource(poster);
        if (!url || !image || !visible(poster) || seen.has(url) || new URL(url).pathname !== '/details.php') continue;
        seen.add(url);
        result.featured.push({ title: clean(anchor.getAttribute('title') || poster.getAttribute('title') || text(anchor), 400),
          url, meta: '', imageUrl: image });
      }
    }
    const pageKeys = new Set();
    for (const a of document.querySelectorAll('.nexus-pagination a[href],p a[href],a[rel="next"],a[rel="prev"]')) {
      const raw = readUrl(a.getAttribute('href') || '');
      if (!raw || result.pages.length >= 20) continue;
      const u = new URL(raw), current = new URL(location.href);
      if (u.pathname !== current.pathname || !u.searchParams.has('page') || u.href === current.href || pageKeys.has(u.href)) continue;
      // A topic entry carries forumid; NexusPHP's own pager drops that redundant value.
      const topic = current.pathname === '/forums.php' && current.searchParams.get('action') === 'viewtopic';
      const filterKey = url => Array.from(url.searchParams.entries()).filter(([key]) => key !== 'page' && !(topic && key === 'forumid'))
        .sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => JSON.stringify([key, value])).join('|');
      if (filterKey(u) !== filterKey(current)) continue;
      const title = clean(text(a), 32);
      if (!title) continue;
      pageKeys.add(u.href); result.pages.push({ title, url: u.href });
    }
    return JSON.stringify(result);
  })()`;
}

// 在 TangPT 网页 fallback 中收窄固定宽度；站点脚本和表单行为保持原样。
export function createNexusMobileLayoutScript(): string {
  return String.raw`(() => {
    if (!/^https:\/\/(?:www\.)?tangpt\.top$/i.test(location.origin) ||
      !['/', '/index.php', '/torrents.php', '/details.php', '/forums.php', '/login.php'].includes(location.pathname)) return;
    let viewport = document.querySelector('meta[name="viewport"]');
    if (!viewport) { viewport = document.createElement('meta'); viewport.setAttribute('name', 'viewport'); document.head.appendChild(viewport); }
    viewport.setAttribute('content', 'width=device-width, initial-scale=1');
    if (document.getElementById('arkdo-mobile-layout')) return;
    const style = document.createElement('style'); style.id = 'arkdo-mobile-layout';
    style.textContent = '@media(max-width:600px){html,body{min-width:0!important;width:100%!important;max-width:100%!important;margin:0!important;box-sizing:border-box}body{overflow-x:hidden!important}body>table,table.head,table.mainouter,table.mainouter>tbody>tr>td>table,table.mainouter table:not(.torrents){width:100%!important;min-width:0!important;max-width:100%!important;box-sizing:border-box}table.mainouter,table.mainouter table.main,table.mainouter td.embedded>table:not(.torrents){table-layout:fixed!important}table.torrents{display:block;max-width:100%!important;overflow-x:auto!important;-webkit-overflow-scrolling:touch}table.torrents>tbody{display:table;width:max-content;min-width:100%}table.torrents td,table.torrents th{white-space:normal!important;overflow-wrap:anywhere}table.mainouter td,table.mainouter th,table.mainouter .nowrap,table.mainouter [nowrap]{max-width:100%;white-space:normal!important;overflow-wrap:anywhere}ul.menu{white-space:normal!important;display:flex;flex-wrap:wrap;padding:8px;gap:10px}img,video{max-width:100%!important;height:auto}iframe{max-width:100%!important}pre{white-space:pre-wrap;overflow-wrap:anywhere}form input:not([type=hidden]):not([type=checkbox]):not([type=radio]){max-width:100%;box-sizing:border-box;font-size:16px;min-height:42px}form button,form input[type=submit]{min-height:44px}}';
    style.textContent += [
      '@media(max-width:600px){',
      'form textarea,form select{width:100%!important;min-width:0!important;max-width:100%!important;box-sizing:border-box;font-size:16px}',
      'form textarea{min-height:160px}form select{min-height:44px}',
      '#compose,#editorouter,#compose-body-edit,#compose-body-edit>tbody,#compose-body-edit>tbody>tr{max-width:100%!important;min-width:0!important;width:100%!important;box-sizing:border-box}',
      '#compose-body-edit,#compose-body-edit>tbody,#compose-body-edit>tbody>tr{display:block}',
      '#compose-body-edit>tbody>tr>td{display:block;width:100%!important;box-sizing:border-box}',
      '#compose-body-edit table{display:block;max-width:100%!important;overflow-x:auto;table-layout:auto!important}',
      '#compose-body-edit input[type=button]{min-width:44px!important}',
      'form input[type=submit],form input[type=button]{min-width:44px;min-height:44px!important}',
      'a#bookmark0,a.index{min-height:44px}',
      'a#bookmark0,a.index{display:inline-flex;align-items:center;padding:4px 8px}',
      'fieldset{min-width:0;max-width:100%;box-sizing:border-box}',
      '[data-arkdo-action]{outline:2px solid #607d8b;outline-offset:4px;scroll-margin:16px}}'
    ].join('');
    document.head.appendChild(style);
  })()`;
}

// Invoked by a visible native action. Only "download" activates a link; editing stays in the real form.
export function createNexusActionScript(action: string): string {
  const kind: string = ['download', 'bookmark', 'reply', 'newTopic'].includes(action) ? action : '';
  return String.raw`(() => {
    if (!/^https:\/\/(?:www\.)?tangpt\.top$/i.test(location.origin)) return JSON.stringify({ found: false, url: '' });
    const kind = '${kind}';
    const current = new URL(location.href);
    let node;
    let target = '';
    if (kind === 'bookmark' && location.pathname === '/details.php') node = document.getElementById('bookmark0');
    if (kind === 'reply' && location.pathname === '/forums.php') node = document.querySelector('form#compose');
    if (kind === 'download' && location.pathname === '/details.php') {
      node = Array.from(document.querySelectorAll('a[href]')).find(a => {
        try {
          const u = new URL(a.getAttribute('href'), location.href);
          return u.origin === current.origin && !u.username && !u.password && !u.hash && u.pathname === '/download.php' &&
            u.searchParams.get('id') === current.searchParams.get('id') && Array.from(u.searchParams.keys()).join() === 'id';
        } catch (_) { return false; }
      });
      if (node) node.click();
    } else if (!node && (kind === 'reply' || kind === 'newTopic') && location.pathname === '/forums.php') {
      const action = kind === 'reply' ? 'reply' : 'newtopic';
      const key = kind === 'reply' ? 'topicid' : 'forumid';
      for (const a of document.querySelectorAll('a[href]')) {
        try {
          const u = new URL(a.getAttribute('href'), location.href);
          if (u.origin === current.origin && !u.username && !u.password && !u.hash && u.pathname === '/forums.php' &&
            u.searchParams.get('action') === action && u.searchParams.get(key) === current.searchParams.get(key) &&
            Array.from(u.searchParams.keys()).every(k => k === 'action' || k === key)) { target = u.href; break; }
        } catch (_) {}
      }
    }
    if (node && kind !== 'download') {
      node.setAttribute('data-arkdo-action', 'true');
      node.scrollIntoView({ block: 'center' });
    }
    return JSON.stringify({ found: !!node || !!target, url: target });
  })()`;
}
