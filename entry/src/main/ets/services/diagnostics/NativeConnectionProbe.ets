import { NativeClearanceContext } from '../network/NativeClearanceContext';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { headerValue } from '../topic/PublicPageValidator';
import { DohResolver } from '../network/DohResolver';
import { PublicReadTask } from '../network/PublicReadTask';
import { publicDnsKey, PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { StrictDohRequest, StrictDohTiming } from '../network/StrictDohRequest';

const AUTHORIZATION_URL: string = 'https://linux.do/user-api-key/new';
const URLS: string[] = [
  'https://linux.do/latest.json', 'https://cdn.ldstatic.com/',
  'https://credit.linux.do/', 'https://connect.linux.do/', AUTHORIZATION_URL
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

// 仅供手动调试。固定地址、无账号凭据；可使用当前人工验证的内存证据，不保存正文。
export class NativeConnectionProbe {
  private resolver = new DohResolver();
  private request?: PublicReadTask;
  private strict?: StrictDohRequest;
  private closed: boolean = false;
  private running: boolean = false;

  cancel(): void {
    this.closed = true;
    const request = this.request;
    this.request = undefined;
    request?.cancel();
    this.strict?.cancel();
    this.resolver.dispose();
  }

  async run(dns: PublicDnsPolicy): Promise<string> {
    if (this.closed || this.running) return '';
    if (dns === undefined || publicDnsKey(dns) === undefined) return 'DNS 配置不可用。';
    const mode = typeof dns === 'string' ? (dns ? '自动 · DoH 优先' : '关闭 · NetworkKit') : '仅 DoH · RCP';
    const lines = [mode];
    const generation = NativeClearanceContext.generation();
    this.running = true;
    try {
      for (const url of URLS) {
        if (this.closed || NativeClearanceContext.generation() !== generation) return '';
        lines.push(await this.fetch(url, dns, generation));
      }
      return this.closed || NativeClearanceContext.generation() !== generation ? '' : lines.join('\n');
    } finally {
      this.running = false;
    }
  }

  private async fetch(url: string, dns: PublicDnsPolicy, generation: number): Promise<string> {
    const authorization = url === AUTHORIZATION_URL;
    const label = authorization ? 'User API Key · linux.do' : url.split('/')[2];
    const origin = 'https://' + url.split('/')[2];
    const header = NativeClearanceContext.apply(origin, { 'Accept': url === URLS[0] ? 'application/json' : '*/*' });
    const timing: StrictDohTiming = {};
    let dnsTime: number | undefined = undefined;
    let tcpTime: number | undefined = undefined;
    let tlsTime: number | undefined = undefined;
    const started = Date.now();
    let result: string = '';
    let systemFallback: boolean = false;
    try {
      if (dns === undefined || this.closed) return '';
      const current = (): boolean => !this.closed && NativeClearanceContext.generation() === generation;
      if (dns !== '') {
        const request = new StrictDohRequest();
        this.strict = request;
        const endpoint = typeof dns === 'string' ? dns : dns.endpoint;
        const response = await request.get(url, endpoint, this.resolver, header, LIMIT, current,
          typeof dns === 'string', timing, authorization ? 'HEAD' : 'GET');
        if (response) result = this.summarize(url, response.responseCode, response.header, response.result);
        else systemFallback = true;
      }
      if (this.closed) return '';
      if (dns === '' || systemFallback) {
        const request = new PublicReadTask();
        this.request = request;
        const response = await request.fetch(url, {
          method: authorization ? http.RequestMethod.HEAD : http.RequestMethod.GET,
          header, usingCache: false, usingProxy: false,
          connectTimeout: 5000, readTimeout: 6000, maxRedirects: 0, maxLimit: LIMIT,
          expectDataType: http.HttpDataType.ARRAY_BUFFER
        });
        const perf = response.performanceTiming;
        if (perf) {
          dnsTime = perf.dnsTiming;
          tcpTime = perf.tcpTiming > 0 ? perf.tcpTiming - perf.dnsTiming : undefined;
          tlsTime = perf.tlsTiming > 0 ? perf.tlsTiming - perf.tcpTiming : undefined;
        }
        result = this.summarize(url, response.responseCode, response.header, response.result);
      }
    } catch (err) {
      const code = (err as BusinessError)?.code ?? 0;
      result = StrictDohRequest.isLookupFailure(err as Object) ? 'DoH 解析失败' : `连接错误 ${code}`;
    } finally {
      this.request = undefined;
      this.strict = undefined;
    }
    const time = timing.timeInfo;
    if (time) {
      tcpTime = time.connectTimeMs > 0 ? time.connectTimeMs - (time.nameLookupTimeMs ?? 0) : undefined;
      tlsTime = time.tlsHandshakeTimeMs > 0 ? time.tlsHandshakeTimeMs - time.connectTimeMs : undefined;
    }
    const resolved = timing.lookupTimedOut ? ' 超时' :
      timing.ipv4Count === undefined ? '' : ` (A ${timing.ipv4Count} / AAAA ${timing.ipv6Count})`;
    const lookup = timing.lookupMs === undefined ? '' : `DoH ${elapsed(timing.lookupMs)}${resolved} · `;
    // 没拿到 DoH 耗时并不代表切到了系统解析。只展示本次实际选择的请求通道。
    const system = dns === '' || systemFallback ? `系统 DNS ${elapsed(dnsTime)} · ` : '';
    const rule = timing.dnsRuleMatched ? 'DNS 规则命中 · ' : '';
    const protocol = timing.httpVersion && timing.httpVersion !== 'unknown' ? ` · HTTP/${timing.httpVersion}` : '';
    return `${label}\n${lookup}${system}${rule}TCP ${elapsed(tcpTime)} · TLS ${elapsed(tlsTime)}` +
      `${protocol} · ${Date.now() - started}ms\n${result}`;
  }

  private summarize(url: string, code: number, headers: Object, body: string | Object | ArrayBuffer): string {
    // 只输出枚举，不把任意响应头值或凭据带入诊断文本。
    const mitigation = headerValue(headers, 'cf-mitigated').trim().toLowerCase();
    const challenge = mitigation === 'challenge' ? ' · Cloudflare 验证 [cf-mitigated: challenge]' :
      code === 403 ? (mitigation ? ' · [cf-mitigated: 其他]' : ' · [cf-mitigated: 未返回]') : '';
    if (url === AUTHORIZATION_URL) {
      let capability = '';
      if (code === 200 && !challenge) {
        const version = headerValue(headers, 'auth-api-version').trim();
        const deviceCode = headerValue(headers, 'auth-api-device-code').trim().toLowerCase() === 'true';
        capability = /^[1-9]\d{0,2}$/.test(version)
          ? ` · API v${version}${deviceCode ? ' · 支持设备码' : ''}` : ' · 无授权接口版本标志';
      }
      return `HTTP ${code}${challenge}${capability}`;
    }
    const size = body instanceof ArrayBuffer ? body.byteLength : 0;
    const json = headerValue(headers, 'content-type').split(';')[0].trim().toLowerCase() === 'application/json';
    const list = url === URLS[0] && code === 200
      ? (!challenge && json && body instanceof ArrayBuffer && publicList(body) ? ' · 公开话题可读' : ' · 响应不是话题列表') : '';
    return `HTTP ${code} · ${size} 字节${challenge}${list}`;
  }
}
