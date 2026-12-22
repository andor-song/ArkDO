import { NexusSitePolicy } from './NexusSitePolicy';

interface DownloadLinkResult {
  documentUrl: string;
  url: string;
}

// A user-requested clipboard transfer is separate from public reader/navigation URLs.
// Never persist this short-lived account link in a page DTO, history, or diagnostics.
export class NexusDownloadLink {
  static readResult(raw: string, detailUrl: string): string {
    if (raw.length > 16384 || !NexusSitePolicy.downloadUrl(detailUrl)) return '';
    try {
      let parsed: Object = JSON.parse(raw) as Object;
      if (typeof parsed === 'string') parsed = JSON.parse(parsed as string) as Object;
      const result: DownloadLinkResult = parsed as DownloadLinkResult;
      if (!result || result.documentUrl !== detailUrl || typeof result.url !== 'string') return '';
      const origin: string = detailUrl.split('/').slice(0, 3).join('/');
      const prefix: string = `${origin}/download.php?downhash=`;
      if (!result.url.startsWith(prefix) || result.url.length > 4096) return '';
      const encoded: string = result.url.substring(prefix.length);
      if (!/^(?:[A-Za-z0-9._~|+-]|%[0-9A-Fa-f]{2})+$/.test(encoded)) return '';
      const value: string = decodeURIComponent(encoded);
      return /^[A-Za-z0-9._~|+=/-]+$/.test(value) ? result.url : '';
    } catch (_) { return ''; }
  }
}

export function createNexusDownloadLinkScript(): string {
  return String.raw`(() => {
    const empty = () => JSON.stringify({ documentUrl: location.href, url: '' });
    if (!/^https:\/\/(?:www\.)?tangpt\.top$/i.test(location.origin) || location.pathname !== '/details.php') return empty();
    const current = new URL(location.href);
    if (!/^[1-9]\d{0,9}$/.test(current.searchParams.get('id') || '')) return empty();
    const description = document.querySelector('#kdescr');
    const table = description && description.closest('table');
    if (!table) return empty();
    const visible = node => {
      for (let el = node; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (el.hidden || el.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') return false;
      }
      return true;
    };
    const links = new Set();
    for (const row of table.querySelectorAll('tr')) {
      if (row.closest('table') !== table || description.contains(row)) continue;
      const cells = Array.from(row.children).filter(n => n.tagName === 'TD');
      if (cells.length !== 2 || !/^(?:种子链接|種子鏈接|Torrent link)$/i.test(cells[0].textContent.trim())) continue;
      for (const a of cells[1].querySelectorAll('a[href]')) {
        if (a.closest('tr') !== row) continue;
        if (!visible(a)) continue;
        try {
          const u = new URL(a.getAttribute('href'), location.href);
          if (u.origin !== current.origin || u.username || u.password || u.hash || u.pathname !== '/download.php' ||
            Array.from(u.searchParams.keys()).join() !== 'downhash' || u.href.length > 4096) continue;
          const value = u.searchParams.get('downhash') || '';
          if (!/^[A-Za-z0-9._~|+=/-]+$/.test(value)) continue;
          links.add(u.href);
        } catch (_) {}
      }
    }
    return JSON.stringify({ documentUrl: location.href, url: links.size === 1 ? Array.from(links)[0] : '' });
  })()`;
}
