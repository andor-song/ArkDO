import { ForumProvider } from '../ForumProvider';
import { NexusBlock, NexusLink } from '../nexus/NexusPage';
import { NexusSitePolicy } from '../nexus/NexusSitePolicy';
import { DiscuzSitePolicy } from '../discuz/DiscuzSitePolicy';
import { SiteAccountSnapshot, SiteAccountStore } from './SiteAccountStore';
import { SiteAccountClassification, SiteAccountPageKind, SiteAccountPagePolicy, SiteAccountRoute } from './SiteAccountPagePolicy';

export interface SiteAccountField { label: string; value: string; }
export interface SiteAccountItem {
  id: string; title: string; summary: string; url: string; meta: string;
  hasUnread: boolean; unreadCount?: number; target: 'account' | 'reader' | 'web';
}
export interface SiteAccountDocument {
  kind: SiteAccountPageKind; state: 'ready' | 'empty' | 'login' | 'forbidden' | 'unsupported';
  url: string; title: string; meta: string; fields: SiteAccountField[]; blocks: NexusBlock[];
  items: SiteAccountItem[]; pages: NexusLink[]; provider: string; accountUid: string; sessionRevision: number;
}

/** Account data lives only in the mounted screen and is invalidated by identity epoch changes. */
export class SiteAccountPageSession {
  private baseUrl: string;
  private generation: number = 0;
  private active: boolean = true;
  private uid: string = '';
  private revision: number = -1;
  private route?: SiteAccountRoute = undefined;
  private pages: NexusLink[] = [];

  constructor(baseUrl: string) { this.baseUrl = baseUrl; }

  begin(route: SiteAccountRoute): number | undefined {
    if (!this.active) return undefined;
    this.invalidate();
    const classification: SiteAccountClassification | undefined = SiteAccountPagePolicy.classify(route.url);
    const account: SiteAccountSnapshot = SiteAccountStore.read(this.baseUrl);
    if (!classification || classification.kind !== route.kind ||
      ForumProvider.kind(route.url) !== ForumProvider.kind(this.baseUrl) ||
      (classification.interaction === 'explicit' && !route.explicit) || account.state !== 'signedIn' || !account.uid) return undefined;
    const routeUid: string = SiteAccountPagePolicy.accountUid(route.url);
    if (['profile','favorites','topics','replies'].includes(route.kind) && routeUid && routeUid !== account.uid) return undefined;
    this.uid = account.uid;
    this.revision = SiteAccountStore.identityRevision(this.baseUrl);
    this.route = { kind: route.kind, url: route.url, explicit: route.explicit };
    return this.generation;
  }

  token(): number { return this.generation; }
  accountUid(): string { return this.uid; }
  identityRevision(): number { return this.revision; }
  invalidate(): void { this.generation++; this.pages = []; this.route = undefined; }
  dispose(): void { this.invalidate(); this.active = false; this.uid = ''; this.revision = -1; }

  current(token: number, documentUrl: string): boolean {
    const account: SiteAccountSnapshot = SiteAccountStore.read(this.baseUrl);
    return this.active && token === this.generation && !!this.route &&
      account.state === 'signedIn' && account.uid === this.uid && SiteAccountStore.identityRevision(this.baseUrl) === this.revision &&
      SiteAccountPagePolicy.sameDocument(documentUrl, this.route.url);
  }

  page(url: string): SiteAccountRoute | undefined {
    if (!this.route || !this.current(this.generation, this.route.url) || !this.pages.some((link: NexusLink) => link.url === url)) return undefined;
    return { kind: this.route.kind, url, explicit: true };
  }

  accept(raw: string, token: number, documentUrl: string): SiteAccountDocument | undefined {
    if (!this.current(token, documentUrl) || raw.length > 2000000) return undefined;
    try {
      let value: Object = JSON.parse(raw) as Object;
      if (typeof value === 'string') value = JSON.parse(value as string) as Object;
      const d: SiteAccountDocument = value as SiteAccountDocument;
      if (!d || d.kind !== this.route?.kind || !['ready','empty','login','forbidden','unsupported'].includes(d.state) ||
        d.provider !== ForumProvider.kind(this.baseUrl) || d.accountUid !== this.uid || d.sessionRevision !== this.revision ||
        typeof d.url !== 'string' || !SiteAccountPagePolicy.sameDocument(d.url, documentUrl) ||
        !this.text(d.title, 240) || !this.text(d.meta, 1200) ||
        !Array.isArray(d.fields) || d.fields.length > 30 || !Array.isArray(d.blocks) || d.blocks.length > 400 ||
        !Array.isArray(d.items) || d.items.length > 200 || !Array.isArray(d.pages) || d.pages.length > 20) return undefined;
      if (!d.fields.every((f: SiteAccountField) => !!f && this.text(f.label, 80) && this.text(f.value, 1000) &&
        /^(注册时间|注册日期|加入日期|等级|用户组|上传量|上传|下载量|下载|分享率|魔力|最后活动|最后活动时间|最后访问|在线时间|积分|Join date|Class|Uploaded|Downloaded|Ratio|Bonus|Last seen)$/i.test(f.label)) ||
        !d.items.every((item: SiteAccountItem) => this.validItem(item)) || !d.blocks.every((block: NexusBlock) => this.validBlock(block)) ||
        !d.pages.every((link: NexusLink) => !!link && this.text(link.title, 80) && this.text(link.url, 2048) &&
          SiteAccountPagePolicy.samePageFamily(documentUrl, link.url, this.uid)) ||
        (d.kind === 'message' && d.items.length > 0)) return undefined;
      const content: boolean = d.state === 'ready' || d.state === 'empty';
      const pages: NexusLink[] = content ? d.pages.map((link: NexusLink): NexusLink => ({ title: link.title, url: link.url })) : [];
      this.pages = pages.map((link: NexusLink): NexusLink => ({ title: link.title, url: link.url }));
      return { kind: d.kind, state: d.state, url: d.url, title: d.title, meta: d.meta, provider: d.provider,
        accountUid: this.uid, sessionRevision: this.revision,
        fields: content ? d.fields.map((f: SiteAccountField): SiteAccountField => ({label:f.label,value:f.value})) : [],
        blocks: content ? d.blocks.map((b: NexusBlock): NexusBlock => ({type:b.type,text:b.text,url:b.url,width:b.width,height:b.height})) : [],
        items: content ? d.items.map((i: SiteAccountItem): SiteAccountItem => ({id:i.id,title:i.title,summary:i.summary,url:i.url,
          meta:i.meta,hasUnread:i.hasUnread,unreadCount:i.unreadCount,target:i.target})) : [], pages };
    } catch (_) { return undefined; }
  }

  private text(value: string, limit: number): boolean {
    return typeof value === 'string' && value.length <= limit && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
  }

  private validTarget(url: string, target: string): boolean {
    if (!this.text(url,2048)) return false;
    if (target === 'account') return ForumProvider.kind(url) === ForumProvider.kind(this.baseUrl) && !!SiteAccountPagePolicy.classify(url);
    if (target === 'reader') return ForumProvider.kind(this.baseUrl) === 'discuz' ? DiscuzSitePolicy.isReadUrl(url) : NexusSitePolicy.isReadUrl(url);
    return target === 'web' && !NexusSitePolicy.supports(url) && !DiscuzSitePolicy.supports(url) && NexusSitePolicy.isPublicLink(url);
  }

  private validItem(i: SiteAccountItem): boolean {
    return !!i && this.text(i.id,2048) && !!i.id && this.text(i.title,240) && !!i.title && this.text(i.summary,1200) &&
      this.text(i.meta,600) && typeof i.hasUnread === 'boolean' && this.validTarget(i.url,i.target) &&
      (i.unreadCount === undefined || Number.isInteger(i.unreadCount) && i.unreadCount >= 0 && i.unreadCount <= 9999999);
  }

  private validBlock(b: NexusBlock): boolean {
    if (!b || !this.text(b.text,200000) || !this.text(b.url,2048)) return false;
    if (['text','heading','quote','code','listItem','postHeader'].includes(b.type)) return b.url === '';
    if (b.type === 'link') return this.validTarget(b.url,'reader') || this.validTarget(b.url,'account');
    if (b.type === 'webLink') return this.validTarget(b.url,'web');
    if (b.type === 'image') return NexusSitePolicy.isImageUrl(b.url) &&
      (b.width === undefined || Number.isFinite(b.width) && b.width > 0 && b.width <= 100000) &&
      (b.height === undefined || Number.isFinite(b.height) && b.height > 0 && b.height <= 100000);
    return false;
  }
}
