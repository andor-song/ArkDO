import { url } from '@kit.ArkTS';
import { AppConstants } from '../../common/constants/AppConstants';

export class WebAddress {
  static resolve(raw: string): string | undefined {
    if (/[\u0000-\u001f\u007f]/.test(raw)) return undefined;
    const input: string = raw.trim();
    if (input.startsWith('///')) return undefined;
    if (input.startsWith('//')) return WebAddress.absolute(`https:${input}`);
    if (input.startsWith('/') && AppConstants.BASE_URL) return WebAddress.absolute(`${AppConstants.BASE_URL}${input}`);
    return WebAddress.absolute(input);
  }

  static absolute(address: string): string | undefined {
    const authority: string | undefined = address.match(/^https?:\/\/([^/?#]+)/i)?.[1];
    if (!authority || /[%@]/.test(authority) || /[\\\s\u0000-\u001f\u007f]/.test(address)) return undefined;
    const port: string | undefined = authority.match(/:(\d*)$/)?.[1];
    if (port !== undefined && (port.length === 0 || Number(port) > 65535)) return undefined;
    try {
      const parsed: url.URL = url.URL.parseURL(address);
      if (parsed.hostname && !parsed.username && !parsed.password) return address;
    } catch (_) {
      return undefined;
    }
    return undefined;
  }

  static host(address: string): string {
    try {
      return url.URL.parseURL(address).hostname.toLowerCase();
    } catch (_) {
      return '';
    }
  }

  static isForumHost(host: string): boolean {
    return host === 'linux.do' || host.endsWith('.linux.do');
  }

  static isTrustedEcosystemHost(host: string): boolean {
    return WebAddress.isForumHost(host) || host === 'hb.unsnow.org' || host === 'hb.lafi.sh';
  }
}
