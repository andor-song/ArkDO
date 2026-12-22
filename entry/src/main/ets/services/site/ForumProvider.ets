import { SiteUrl } from './SiteUrl';

export type ForumProviderKind = 'discourse' | 'tangpt' | 'discuz';

/** 主站的页面协议。已适配站点不再交给 Discourse 的 JSON 接口。 */
export class ForumProvider {
  static kind(address: string): ForumProviderKind {
    if (/^https?:\/\/(?:www\.)?tangpt\.top(?::(?:80|443))?(?:[/?#]|$)/i.test(address)) return 'tangpt';
    if (/^https?:\/\/(?:www\.)?52pojie\.cn(?::(?:80|443))?(?:[/?#]|$)/i.test(address)) return 'discuz';
    return 'discourse';
  }

  static normalize(address: string): string {
    const base: string = SiteUrl.toBaseUrl(address);
    const kind: ForumProviderKind = ForumProvider.kind(base);
    if (kind === 'tangpt') return 'https://www.tangpt.top';
    if (kind === 'discuz') return 'https://www.52pojie.cn';
    return base;
  }

  static home(address: string): string {
    const base: string = ForumProvider.normalize(address);
    return ForumProvider.kind(base) === 'discuz' ? `${base}/forum.php` : `${base}/`;
  }

  static defaultName(address: string): string {
    const kind: ForumProviderKind = ForumProvider.kind(address);
    if (kind === 'tangpt') return '不可躺';
    if (kind === 'discuz') return '吾爱破解';
    return SiteUrl.hostOf(address);
  }
}
