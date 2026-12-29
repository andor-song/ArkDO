import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { headerValue } from '../topic/PublicPageValidator';
import { dnsAnswer, dnsQuery } from './DnsWire';

interface ResolvedAddresses {
  addresses: string[];
  validUntil: number;
}

export class DohResolver {
  private cache = new Map<string, ResolvedAddresses>();
  private pending = new Map<string, Promise<ResolvedAddresses>>();
  private requests = new Set<http.HttpRequest>();
  private closed: boolean = false;

  dispose(): void {
    this.closed = true;
    this.cache.clear();
    this.pending.clear();
    this.requests.forEach((request: http.HttpRequest): void => request.destroy());
    this.requests.clear();
  }

  async resolve(endpoint: string, host: string): Promise<string[]> {
    if (this.closed) return [];
    const answers = await Promise.all([this.lookup(endpoint, host, 1), this.lookup(endpoint, host, 28)]);
    return this.closed ? [] : answers[0].addresses.concat(answers[1].addresses);
  }

  private async lookup(endpoint: string, host: string, type: number): Promise<ResolvedAddresses> {
    const key = `${endpoint}\n${host}\n${type}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.validUntil) return cached;
    this.cache.delete(key);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const lookup = this.query(endpoint, host, type);
    this.pending.set(key, lookup);
    try {
      const result = await lookup;
      if (!this.closed && result.validUntil > Date.now()) {
        if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(key, result);
      }
      return result;
    } finally {
      this.pending.delete(key);
    }
  }

  private async query(endpoint: string, host: string, type: number): Promise<ResolvedAddresses> {
    let request: http.HttpRequest | undefined = undefined;
    try {
      const packet = dnsQuery(host, type);
      const encoded = new util.Base64Helper().encodeToStringSync(packet, util.Type.BASIC)
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const delimiter = endpoint.includes('?') ? '&' : '?';
      request = http.createHttp();
      this.requests.add(request);
      request.enableAutoCookie(false);
      // 系统解析仅用于引导连接 DoH 服务本身。目标域名只出现在 HTTPS 内的 DNS 报文中。
      const started = Date.now();
      const response = await request.request(`${endpoint}${delimiter}dns=${encoded}`, {
        method: http.RequestMethod.GET, header: { 'Accept': 'application/dns-message' },
        usingCache: false, usingProxy: false, maxRedirects: 0, maxLimit: 65535,
        connectTimeout: 4000, readTimeout: 5000, expectDataType: http.HttpDataType.ARRAY_BUFFER
      });
      const mime = headerValue(response.header, 'content-type').split(';')[0].trim().toLowerCase();
      if (response.responseCode === 200 && mime === 'application/dns-message' &&
        response.result instanceof ArrayBuffer) {
        const answer = dnsAnswer(response.result, packet, host, type);
        const age = headerValue(response.header, 'age') || '0';
        const control = headerValue(response.header, 'cache-control');
        const maxAge = control.match(/(?:^|,)\s*max-age\s*=\s*(\d+)\s*(?:,|$)/i);
        const ttl = maxAge ? Math.min(answer.ttl, Number(maxAge[1])) : answer.ttl;
        const cacheable = /^\d+$/.test(age) && !/\b(?:no-cache|no-store)\b/i.test(control);
        return { addresses: answer.addresses, validUntil: cacheable ? started + (ttl - Number(age)) * 1000 : 0 };
      }
    } catch (_) {
      // 一种地址族失败时，另一种仍可提供经过验证的 DoH 地址。
    } finally {
      if (request && this.requests.delete(request)) request.destroy();
    }
    return { addresses: [], validUntil: 0 };
  }
}
