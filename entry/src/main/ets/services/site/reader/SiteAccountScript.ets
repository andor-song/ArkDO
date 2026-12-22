// 只读页面顶部已显示的当前用户名，不读取 Cookie、输入框、密码或认证字段。
export function createSiteAccountScript(): string {
  return String.raw`(() => {
    const result = { state: 'unknown', name: '' };
    const tang = /^https:\/\/(?:www\.)?tangpt\.top$/i.test(location.origin);
    const discuz = /^https:\/\/(?:www\.)?52pojie\.cn$/i.test(location.origin);
    if (!tang && !discuz) return JSON.stringify(result);
    const visible = node => {
      for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
        if (current.hidden || current.getAttribute('aria-hidden') === 'true') return false;
        const style = getComputedStyle(current);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return !!node;
    };
    const displayedText = node => {
      if (!node) return '';
      if (node.nodeType === 3) return node.textContent || '';
      if (node.nodeType !== 1 || !visible(node) || node.matches('script,style,form,input,textarea,select,button,noscript,iframe')) return '';
      return Array.from(node.childNodes).map(displayedText).join('');
    };
    const header = document.querySelector(tang ? '#info_block' : '#um');
    if (header && visible(header)) {
      const links = Array.from(header.querySelectorAll('a[href]')).filter(visible);
      const own = link => {
        try { const u = new URL(link.getAttribute('href'), location.href); return u.origin === location.origin && !u.username && !u.password ? u : null; }
        catch (_) { return null; }
      };
      const logout = links.some(link => {
        const u = own(link);
        return u && (tang ? u.pathname === '/logout.php' : u.pathname === '/member.php' && u.searchParams.get('mod') === 'logging' && u.searchParams.get('action') === 'logout');
      });
      if (logout) {
        const user = links.find(link => {
          const u = own(link);
          return u && new Set(Array.from(u.searchParams.keys())).size === Array.from(u.searchParams.keys()).length && (tang ? u.pathname === '/userdetails.php' && /^[1-9]\d*$/.test(u.searchParams.get('id') || '') :
            !!link.closest('strong.vwmy,.vwmy') && (u.pathname === '/home.php' && u.searchParams.get('mod') === 'space' || /^\/space-uid-\d+\.html$/.test(u.pathname)));
        });
        const name = displayedText(user).replace(/\s+/g, ' ').trim().slice(0, 80);
        if (name) {
          const u = own(user);
          const rawUid = tang ? u.searchParams.get('id') : (u.searchParams.get('uid') || (u.pathname.match(/^\/space-uid-(\d+)\.html$/) || [])[1]);
          const snapshot = { state: 'signedIn', name };
          if (/^[1-9]\d{0,9}$/.test(rawUid || '')) {
            snapshot.uid = rawUid;
            snapshot.profileUrl = (tang ? 'https://www.tangpt.top' : 'https://www.52pojie.cn') + (tang ? '/userdetails.php?id=' + rawUid : '/home.php?mod=space&uid=' + rawUid + '&do=profile');
          }
          if (discuz) {
            const pm = header.querySelector('#pm_ntc');
            if (pm && visible(pm)) snapshot.hasUnreadMessages = pm.classList.contains('new');
            const notice = header.querySelector('#myprompt');
            if (notice && visible(notice)) {
              const count = displayedText(notice).match(/[（(](\d{1,7})[)）]/);
              if (count) snapshot.notificationCount = Number(count[1]);
            }
          }
          return JSON.stringify(snapshot);
        }
      }
    }
    const login = Array.from(document.querySelectorAll('form')).some(form => visible(form) &&
      Array.from(form.querySelectorAll('input[type="password"]')).some(visible) &&
      Array.from(form.querySelectorAll('input[name="username"]')).some(visible));
    if (login) result.state = 'guest';
    return JSON.stringify(result);
  })()`;
}
