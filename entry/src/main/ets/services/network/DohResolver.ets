import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { headerValue } from '../topic/PublicPageValidator';
import { dnsAnswer, dnsQuery } from './DnsWire';
import { PublicReadTask } from './PublicReadTask';

interface ResolvedAddresses {
  addresses: string[];
  started: number;
  validUntil: number;
}

export interface DohLookupTiming {
  lookupTimedOut?: boolean;
}

const DOH_RESOLVER_CACHE_LIMIT: number = 64;
const DOH_FAMILY_GRACE_MS: number = 150;
export const DOH_AUTO_LOOKUP_MS: number = 2500;
const DOH_CACHE_MAX_SECONDS: number = 600;

// 一次 wire 查询只属于一个地址族。持有者退出时释放订阅，最后一个退出才销毁请求。
class DohFlight {
  task = new PublicReadTask();
  subscribers: number = 0;
  stopped: boolean = false;
  result?: Promise<ResolvedAddresses>;

  cancel(): void {
    this.stopped = true;
    this.task.cancel();
  }
}

function emptyAddresses(): ResolvedAddresses {
  return { addresses: [], started: 0, validUntil: 0 };
}

// 解析结果可用于本次连接；缓存时间取 DNS TTL 与 HTTP 新鲜度的较小值。
// 重复、冲突或无法理解的缓存限制不能被当成「没有限制」。
function cacheLifetime(headers: Object, ttl: number): number {
  const fields = headers as Record<string, string>;
  let age: number = 0;
  let hasAge: boolean = false;
  let hasControl: boolean = false;
  for (const key of Object.keys(fields)) {
    const name: string = key.toLowerCase();
    const value = fields[key];
    if (name === 'age') {
      if (hasAge || typeof value !== 'string' || !/^\d+$/.test(value.trim())) return 0;
      hasAge = true;
      age = Number(value.trim());
      if (!Number.isFinite(age)) return 0;
    } else if (name === 'cache-control') {
      if (hasControl || typeof value !== 'string' || /\b(?:no-cache|no-store)\b/i.test(value)) return 0;
      hasControl = true;
      const markers = value.match(/(?:^|,)\s*max-age\b/gi);
      if (markers) {
        const maxAge = value.match(/(?:^|,)\s*max-age\s*=\s*(?:"(\d+(?:\.\d+)?)"|(\d+(?:\.\d+)?))\s*(?:,|$)/i);
        if (markers.length !== 1 || !maxAge) return 0;
        // 先截去小数部分，避免接近下一秒的十进制值被浮点转换进位。
        const seconds = Number((maxAge[1] || maxAge[2]).split('.')[0]);
        if (!Number.isFinite(seconds)) return 0;
        ttl = Math.min(ttl, seconds);
      }
    }
  }
  return Math.min(DOH_CACHE_MAX_SECONDS, Math.max(0, ttl - age)) * 1000;
}

export class DohResolver {
  // DNS 数据只按 DoH endpoint / host / family 共享，不持有账户或页面。
  private static cache = new Map<string, ResolvedAddresses>();
  private static postEndpoints = new Map<string, number>();
  private static pending = new Map<string, DohFlight>();
  private static configurationEpoch: number = 0;
  private static readonly invalidationListeners = new Set<(settingsOnly: boolean) => void>();

  private readonly shared: boolean;
  private readonly subscriptions = new Set<() => void>();
  private cancellations = new Set<() => void>();
  private generation: number = 0;
  private closed: boolean = false;

  // 手动测速使用独立解析，既不借用业务答案，也不回写缓存或修改请求方法偏好。
  constructor(shared: boolean = true) { this.shared = shared; }

  // 旧配置的迟到响应不能重新填入。
  static invalidateConfiguration(settingsOnly: boolean = false): void {
    DohResolver.configurationEpoch++;
    for (const flight of DohResolver.pending.values()) flight.cancel();
    DohResolver.pending.clear();
    DohResolver.cache.clear();
    DohResolver.postEndpoints.clear();
    for (const listener of DohResolver.invalidationListeners) {
      try { listener(settingsOnly); } catch (_) {
        // 页面回调失败不能中断网络失效处理或设置提交。
      }
    }
  }

  static subscribeInvalidation(listener: (settingsOnly: boolean) => void): () => void {
    DohResolver.invalidationListeners.add(listener);
    return (): void => { DohResolver.invalidationListeners.delete(listener); };
  }

  static configurationGeneration(): number {
    return DohResolver.configurationEpoch;
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPending();
  }

  // 页面、账户或一次任务取消只释放本实例的工作，保留可复用的有效 DNS。
  cancelPending(): void {
    this.generation++;
    this.cancellations.forEach((cancel: () => void): void => cancel());
    this.cancellations.clear();
    for (const release of this.subscriptions) release();
    this.subscriptions.clear();
  }

  async resolve(endpoint: string, host: string, auto: boolean = false, timing?: DohLookupTiming): Promise<string[]> {
    if (this.closed) return [];
    const generation = this.generation;
    const epoch = DohResolver.configurationEpoch;
    return new Promise<string[]>((resolve) => {
      const releases: (() => void)[] = [];
      let ipv4: string[] = [];
      let ipv6: string[] = [];
      let completed: number = 0;
      let settled: boolean = false;
      let grace: number = -1;
      let deadline: number = -1;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (grace >= 0) clearTimeout(grace);
        if (deadline >= 0) clearTimeout(deadline);
        this.cancellations.delete(cancel);
        resolve(this.current(generation, epoch) ? ipv4.concat(ipv6) : []);
      };
      const cancel = (): void => finish();
      const accept = (answer: ResolvedAddresses, ipv6Answer: boolean): void => {
        if (settled) return;
        if (!this.current(generation, epoch)) { finish(); return; }
        if (ipv6Answer) ipv6 = answer.addresses;
        else ipv4 = answer.addresses;
        completed++;
        if (completed === 2) finish();
        else if (answer.addresses.length > 0) grace = setTimeout(finish, DOH_FAMILY_GRACE_MS);
      };
      this.cancellations.add(cancel);
      // 自动模式限制的是本次等待（包括 GET → POST），不能取消同一报文的其他订阅者。
      // 已有地址时只截短宽限窗口，不触发系统解析，也不阻止另一族回填。
      if (auto) {
        deadline = setTimeout((): void => {
          if (settled) return;
          if (this.current(generation, epoch) && ipv4.length + ipv6.length === 0) {
            if (timing) timing.lookupTimedOut = true;
            for (const release of releases) release();
          }
          finish();
        }, DOH_AUTO_LOOKUP_MS);
      }
      // 首个非空地址族只为另一族等一个短窗口。空结果不能启动窗口；
      // 超时后另一族继续校验并缓存，后续连接仍可得到两族地址。
      this.lookup(endpoint, host, 1, epoch, releases).then(
        (answer: ResolvedAddresses): void => accept(answer, false),
        (): void => accept(emptyAddresses(), false));
      this.lookup(endpoint, host, 28, epoch, releases).then(
        (answer: ResolvedAddresses): void => accept(answer, true),
        (): void => accept(emptyAddresses(), true));
    });
  }

  private current(generation: number, epoch: number): boolean {
    return !this.closed && generation === this.generation && epoch === DohResolver.configurationEpoch;
  }

  private async lookup(endpoint: string, host: string, type: number, epoch: number,
    releases: (() => void)[]): Promise<ResolvedAddresses> {
    const key = `${endpoint}\n${host}\n${type}`;
    if (this.shared) {
      const cached = DohResolver.cache.get(key);
      const now = Date.now();
      if (cached && now >= cached.started && now < cached.validUntil) return cached;
      DohResolver.cache.delete(key);
    }
    const flight = (this.shared ? DohResolver.pending.get(key) : undefined) ?? new DohFlight();
    flight.subscribers++;
    const release = (): void => {
      if (!this.subscriptions.delete(release)) return;
      if (--flight.subscribers === 0) {
        if (DohResolver.pending.get(key) === flight) DohResolver.pending.delete(key);
        flight.cancel();
      }
    };
    this.subscriptions.add(release);
    releases.push(release);
    try {
      if (!flight.result) {
        if (this.shared) DohResolver.pending.set(key, flight);
        flight.result = DohResolver.query(endpoint, host, type, flight, epoch, this.shared);
      }
      const result = await flight.result;
      if (DohResolver.pending.get(key) === flight) {
        DohResolver.pending.delete(key);
        const completed = Date.now();
        if (!flight.stopped && epoch === DohResolver.configurationEpoch && result.addresses.length > 0 &&
          completed >= result.started && completed < result.validUntil) {
          if (DohResolver.cache.size >= DOH_RESOLVER_CACHE_LIMIT) DohResolver.cache.delete(DohResolver.cache.keys().next().value);
          DohResolver.cache.set(key, result);
        }
      }
      return result;
    } finally {
      release();
    }
  }

  private static async fetchPacket(endpoint: string, packet: Uint8Array, post: boolean,
    request: PublicReadTask): Promise<http.HttpResponse> {
    const header: Record<string, string> = { 'Accept': 'application/dns-message' };
    let target: string = endpoint;
    if (post) header['Content-Type'] = 'application/dns-message';
    else {
      const encoded = new util.Base64Helper().encodeToStringSync(packet, util.Type.BASIC)
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      target += `${endpoint.includes('?') ? '&' : '?'}dns=${encoded}`;
    }
    const options: http.HttpRequestOptions = {
      method: post ? http.RequestMethod.POST : http.RequestMethod.GET, header,
      usingCache: false, usingProxy: false, maxRedirects: 0, maxLimit: 65535,
      connectTimeout: 4000, readTimeout: 5000, expectDataType: http.HttpDataType.ARRAY_BUFFER
    };
    if (post) options.extraData = packet.buffer as ArrayBuffer;
    // 系统解析仅用于引导连接 DoH 服务本身。目标域名只出现在 HTTPS 内的 DNS 报文中。
    return request.fetch(target, options);
  }

  private static async query(endpoint: string, host: string, type: number, flight: DohFlight,
    epoch: number, shared: boolean): Promise<ResolvedAddresses> {
    try {
      const packet = dnsQuery(host, type);
      const started = Date.now();
      const preferredAt = shared ? DohResolver.postEndpoints.get(endpoint) : undefined;
      const post = preferredAt !== undefined && started >= preferredAt && started - preferredAt < DOH_CACHE_MAX_SECONDS * 1000;
      let response = await DohResolver.fetchPacket(endpoint, packet, post, flight.task);
      if (flight.stopped || epoch !== DohResolver.configurationEpoch) return emptyAddresses();
      const fallback = !post && (response.responseCode === 405 || response.responseCode === 501);
      if (fallback) {
        flight.task = new PublicReadTask();
        response = await DohResolver.fetchPacket(endpoint, packet, true, flight.task);
        if (flight.stopped || epoch !== DohResolver.configurationEpoch) return emptyAddresses();
      }
      const mime = headerValue(response.header, 'content-type').split(';')[0].trim().toLowerCase();
      if (response.responseCode === 200 && mime === 'application/dns-message' &&
        response.result instanceof ArrayBuffer) {
        const answer = dnsAnswer(response.result, packet, host, type);
        // 只有通过报文校验的 POST 才能影响后续查询；失败或 HTML 响应不能锁死端点。
        if (shared && fallback) {
          if (DohResolver.postEndpoints.size >= DOH_RESOLVER_CACHE_LIMIT && !DohResolver.postEndpoints.has(endpoint)) {
            DohResolver.postEndpoints.delete(DohResolver.postEndpoints.keys().next().value);
          }
          DohResolver.postEndpoints.set(endpoint, started);
        }
        return { addresses: answer.addresses, started, validUntil: started + cacheLifetime(response.header, answer.ttl) };
      }
    } catch (_) {
      // 一种地址族失败时，另一种仍可提供经过验证的 DoH 地址。
    }
    return emptyAddresses();
  }
}
