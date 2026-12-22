import { NexusBlock, NexusFilter, NexusItem, NexusLink, NexusPage } from './NexusPage';
import { NexusSitePolicy } from './NexusSitePolicy';
import { DiscuzSitePolicy } from '../discuz/DiscuzSitePolicy';

// 页面导航与 DOM 结果的代次独立于 ArkUI。请求发出、文档跳转和离开都会使旧结果失效。
export class NexusReaderSession {
  targetUrl: string;
  private history: string[] = [];
  private generation: number = 0;
  private active: boolean = true;
  private discuz: boolean = false;

  constructor(url: string) {
    this.discuz = DiscuzSitePolicy.supports(url);
    this.targetUrl = this.isReadUrl(url) ? url : (this.discuz ? 'https://www.52pojie.cn/forum.php' : 'https://www.tangpt.top/');
  }

  navigate(url: string, remember: boolean = true): boolean {
    if (!this.active || !this.isReadUrl(url)) return false;
    if (remember && url !== this.targetUrl) {
      this.history.push(this.targetUrl);
      if (this.history.length > 100) this.history.shift();
    }
    this.targetUrl = url;
    this.invalidate();
    return true;
  }

  back(): string {
    if (!this.active || this.history.length === 0) return '';
    const url: string = this.history.pop() ?? '';
    this.navigate(url, false);
    return url;
  }

  canGoBack(): boolean {
    return this.active && this.history.length > 0;
  }

  reset(url: string): boolean {
    if (!this.navigate(url, false)) return false;
    this.history = [];
    return true;
  }

  invalidate(): void {
    this.generation++;
  }

  token(): number {
    return this.generation;
  }

  isCurrent(token: number): boolean {
    return this.active && token === this.generation;
  }

  dispose(): void {
    this.active = false;
    this.invalidate();
  }

  decode(token: number, documentUrl: string, liveUrl: string, raw: string): NexusPage | undefined {
    if (!this.isCurrent(token) || documentUrl !== liveUrl ||
      !(this.discuz ? DiscuzSitePolicy.supports(documentUrl) : NexusSitePolicy.supports(documentUrl)) ||
      raw.length > 6000000) return undefined;
    try {
      let parsed: Object = JSON.parse(raw) as Object;
      // ArkWeb 可能将脚本返回的 JSON 字符串再包装一层。
      if (typeof parsed === 'string') parsed = JSON.parse(parsed as string) as Object;
      if (!parsed || typeof parsed !== 'object') return undefined;
      const page: NexusPage = parsed as NexusPage;
      if (!['home', 'listing', 'detail', 'login', 'challenge', 'unsupported'].includes(page.kind) ||
        typeof page.url !== 'string' || typeof page.title !== 'string' || typeof page.meta !== 'string' ||
        !Array.isArray(page.items) || !Array.isArray(page.blocks) || !Array.isArray(page.pages) ||
        page.items.length > 200 || page.blocks.length > 400 || page.pages.length > 20) return undefined;
      if (page.actions !== undefined && (!Array.isArray(page.actions) || page.actions.length > 4 ||
        !page.actions.every((action: string) => ['download', 'bookmark', 'reply', 'newTopic'].includes(action)))) return undefined;
      if (page.featured !== undefined && (!Array.isArray(page.featured) || page.featured.length > 20 ||
        !page.featured.every((item: NexusItem) => this.validLink(item) && typeof item.meta === 'string' &&
          typeof item.imageUrl === 'string' && NexusSitePolicy.isImageUrl(item.imageUrl)))) return undefined;
      if (!this.validFilters(page.categories, page, 40) || !this.validFilters(page.sorts, page, 8)) return undefined;
      const content: boolean = ['home', 'listing', 'detail'].includes(page.kind);
      if (content && (!this.isReadUrl(page.url) ||
        this.documentKey(page.url) !== this.documentKey(documentUrl))) return undefined;
      if (!page.items.every((item: NexusItem) => this.validLink(item) && typeof item.meta === 'string' &&
        (item.imageUrl === undefined || NexusSitePolicy.isImageUrl(item.imageUrl))) ||
        !page.pages.every((link: NexusLink) => this.validLink(link)) ||
        !page.blocks.every((block: NexusBlock) => this.validBlock(block))) return undefined;
      if (content) this.targetUrl = page.url;
      const accessMeta: string = page.kind === 'login' || page.kind === 'challenge' ?
        page.meta.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600) : '';
      // 认证页只保留有限的可见提示文字；不将 URL、表单或正文带入原生数据。
      return {
        kind: page.kind, url: content ? page.url : '', title: content ? page.title : (this.discuz ? '吾爱破解' : 'TangPT'),
        meta: content ? page.meta : accessMeta, items: content ? page.items : [],
        blocks: content ? page.blocks : [], pages: content ? page.pages : [], actions: content ? (page.actions ?? []) : [],
        featured: content ? (page.featured ?? []) : [],
        categories: content ? (page.categories ?? []).map((filter: NexusFilter): NexusFilter =>
          ({ title: filter.title, url: filter.url, selected: filter.selected })) : [],
        sorts: content ? (page.sorts ?? []).map((filter: NexusFilter): NexusFilter =>
          ({ title: filter.title, url: filter.url, selected: filter.selected })) : []
      };
    } catch (_) {
      return undefined;
    }
  }

  private documentKey(url: string): string {
    return url.replace(/^(https:\/\/(?:www\.)?(?:tangpt\.top|52pojie\.cn)):443(?=[/?#]|$)/i, '$1').split('#')[0];
  }

  private isReadUrl(url: string): boolean {
    return this.discuz ? DiscuzSitePolicy.isReadUrl(url) : NexusSitePolicy.isReadUrl(url);
  }

  private validLink(link: NexusLink): boolean {
    return !!link && typeof link.title === 'string' && typeof link.url === 'string' &&
      this.isReadUrl(link.url);
  }

  private validFilters(filters: NexusFilter[] | undefined, page: NexusPage, limit: number): boolean {
    if (filters === undefined) return true;
    if (!Array.isArray(filters) || filters.length > limit) return false;
    if (filters.length === 0) return true;
    if (!this.discuz || page.kind !== 'listing') return false;
    const board: string = this.discuzBoardId(page.url);
    if (!board || !filters.every((filter: NexusFilter) => this.validLink(filter) &&
      filter.title.trim().length > 0 && filter.title.length <= 80 && typeof filter.selected === 'boolean' &&
      this.discuzBoardId(filter.url) === board)) return false;
    return filters.filter((filter: NexusFilter) => filter.selected).length <= 1 &&
      new Set(filters.map((filter: NexusFilter) => `${filter.title}\n${filter.url}`)).size === filters.length;
  }

  private discuzBoardId(url: string): string {
    if (!DiscuzSitePolicy.isReadUrl(url)) return '';
    const path: RegExpMatchArray | null = url.match(/^https:\/\/[^/?#]+\/forum-([1-9]\d*)-\d+\.html(?:#|$)/i);
    if (path) return path[1];
    let mod: string = '';
    let fid: string = '';
    for (const pair of (url.split('?')[1] ?? '').split('#')[0].split('&')) {
      const split: number = pair.indexOf('=');
      if (split < 1) continue;
      const key: string = decodeURIComponent(pair.slice(0, split));
      const value: string = decodeURIComponent(pair.slice(split + 1));
      if (key === 'mod') mod = value;
      if (key === 'fid') fid = value;
    }
    return mod === 'forumdisplay' ? fid : '';
  }

  private validBlock(block: NexusBlock): boolean {
    if (!block || typeof block.text !== 'string' || typeof block.url !== 'string') return false;
    if (['text', 'heading', 'quote', 'code', 'listItem', 'postHeader'].includes(block.type)) return block.url === '';
    if (block.type === 'link') return this.isReadUrl(block.url);
    if (block.type === 'webLink') return NexusSitePolicy.isPublicLink(block.url) &&
      (!this.discuz || !DiscuzSitePolicy.supports(block.url));
    return block.type === 'image' && NexusSitePolicy.isImageUrl(block.url) &&
      (block.width === undefined || (Number.isFinite(block.width) && block.width > 0 && block.width <= 100000)) &&
      (block.height === undefined || (Number.isFinite(block.height) && block.height > 0 && block.height <= 100000));
  }
}
