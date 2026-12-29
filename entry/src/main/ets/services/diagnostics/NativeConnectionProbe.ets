import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { headerValue } from '../topic/PublicPageValidator';
import { DohResolver } from '../network/DohResolver';
import { publicDnsKey, PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { StrictDohRequest, StrictDohTiming } from '../network/StrictDohRequest';

const URLS: string[] = [
  'https://linux.do/latest.json', 'https://cdn.ldstatic.com/',
  'https://credit.linux.do/', 'https://connect.linux.do/'
];
const LIMIT: number = 1024 * 1024;

function elapsed(ms: number | undefined): string {
  return ms && ms > 0 ? `${Math.round(ms)}ms` : '—';
}

function publicList(body: ArrayBuffer): boolean {
  try {
    const raw = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(body));
    const value = JSON.parse(raw) as Record<string, Object>;
    return !!value && Array.isArray((value['topic_list'] as Record<string, Object>)?.['topics']);
  } catch (_) {
    return false;
  }
}

// 仅供手动调试。固定地址、无身份凭据、不跟随重定向、不保存正文。
export class NativeConnectionProbe {
  private resolver = new DohResolver();
  private request?: http.HttpRequest;
  private strict?: StrictDohRequest;
  private closed: boolean = false;

  cancel(): void {
    this.closed = true;
    const request = this.request;
    this.request = undefined;
    request?.destroy();
    this.strict?.cancel();
    this.resolver.dispose();
  }

  async run(dns: PublicDnsPolicy): Promise<string> {
    if (dns === undefined || publicDnsKey(dns) === undefined) return 'DNS 配置不可用。';
    const mode = typeof dns === 'string' ? (dns ? '自动 · DoH 优先' : '关闭 · NetworkKit') : '仅 DoH · RCP';
    const lines = [mode];
    for (const url of URLS) {
      if (this.closed) return '';
      lines.push(await this.fetch(url, dns));
    }
    return this.closed ? '' : lines.join('\n');
  }

  private async fetch(url: string, dns: PublicDnsPolicy): Promise<string> {
    const label = url.split('/')[2];
    const header: Record<string, string> = { 'Accept': url === URLS[0] ? 'application/json' : '*/*' };
    const timing: StrictDohTiming = {};
    let dnsTime: number | undefined = undefined;
    let tlsTime: number | undefined = undefined;
    const started = Date.now();
    let result: string = '';
    let systemFallback: boolean = false;
    try {
      if (dns === undefined || this.closed) return '';
      const current = (): boolean => !this.closed;
      if (dns !== '') {
        const request = new StrictDohRequest();
        this.strict = request;
        const endpoint = typeof dns === 'string' ? dns : dns.endpoint;
        const response = await request.get(url, endpoint, this.resolver, header, LIMIT, current, typeof dns === 'string', timing);
        if (response) result = this.summarize(url, response.responseCode, response.header, response.result);
        else systemFallback = true;
      }
      if (this.closed) return '';
      if (dns === '' || systemFallback) {
        const request = http.createHttp();
        this.request = request;
        request.enableAutoCookie(false);
        const response = await request.request(url, {
          method: http.RequestMethod.GET, header, usingCache: false, usingProxy: false,
          connectTimeout: 5000, readTimeout: 6000, maxRedirects: 0, maxLimit: LIMIT,
          expectDataType: http.HttpDataType.ARRAY_BUFFER
        });
        dnsTime = response.performanceTiming?.dnsTiming;
        const perf = response.performanceTiming;
        tlsTime = perf?.tlsTiming > 0 ? perf.tlsTiming - perf.tcpTiming : undefined;
        result = this.summarize(url, response.responseCode, response.header, response.result);
      }
    } catch (err) {
      result = `连接错误 ${(err as BusinessError)?.code ?? 0}`;
    } finally {
      const request = this.request;
      this.request = undefined;
      request?.destroy();
      this.strict = undefined;
    }
    const time = timing.timeInfo;
    if (time && time.tlsHandshakeTimeMs > 0) tlsTime = time.tlsHandshakeTimeMs - time.connectTimeMs;
    const resolved = timing.addresses === undefined ? '' : ` (${timing.addresses} 个地址)`;
    const lookup = timing.lookupMs === undefined ? '' : `DoH ${elapsed(timing.lookupMs)}${resolved} · `;
    const system = timing.lookupMs === undefined || systemFallback ? `系统 DNS ${elapsed(dnsTime)} · ` : '';
    return `${label}\n${lookup}${system}TLS ${elapsed(tlsTime)} · ${Date.now() - started}ms\n${result}`;
  }

  private summarize(url: string, code: number, headers: Object, body: string | Object | ArrayBuffer): string {
    const challenge = headerValue(headers, 'cf-mitigated').toLowerCase() === 'challenge' ? ' · Cloudflare 验证' : '';
    const size = body instanceof ArrayBuffer ? body.byteLength : 0;
    const json = headerValue(headers, 'content-type').split(';')[0].trim().toLowerCase() === 'application/json';
    const list = url === URLS[0] && code === 200
      ? (!challenge && json && body instanceof ArrayBuffer && publicList(body) ? ' · 公开话题可读' : ' · 响应不是话题列表') : '';
    return `HTTP ${code} · ${size} 字节${challenge}${list}`;
  }
}
