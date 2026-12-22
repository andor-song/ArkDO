import { LinuxDoConstants } from '../../common/constants/AppConstants';

/** Credit 分享链接；uint64 ID 全程保留字符串，避免 JS number 截断。 */
export class RedEnvelopeLink {
  static isValidId(id: string): boolean {
    return typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id) &&
      (id.length < 20 || id <= '18446744073709551615');
  }

  static idFromUrl(url: string): string {
    const match: RegExpMatchArray | null = url.trim().match(
      /^(?:https:)?\/\/credit\.linux\.do(?::443)?\/redenvelope\/([0-9]+)\/?(?:[?#][^\s]*)?$/i);
    return match && RedEnvelopeLink.isValidId(match[1]) ? match[1] : '';
  }

  static url(id: string): string {
    return RedEnvelopeLink.isValidId(id) ? `${LinuxDoConstants.CREDIT_BASE_URL}/redenvelope/${id}` : '';
  }

  static isCreditDocument(url: string): boolean {
    return /^https:\/\/credit\.linux\.do(?::443)?(?:[/?#]|$)/i.test(url);
  }
}
