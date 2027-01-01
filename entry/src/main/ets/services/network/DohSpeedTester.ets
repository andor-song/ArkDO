import { rcp } from '@kit.RemoteCommunicationKit';
import { Log } from '../logging/Log';
import { headerValue } from '../topic/PublicPageValidator';
import { DohResolver } from './DohResolver';
import { validDohEndpoint } from './PublicDnsPolicy';

const LOG_TAG: string = '[ArkDO][DohTest]';
const PROBE_HOST: string = 'linux.do';
const PROBE_URL: string = 'https://linux.do/';
const PER_STAGE_TIMEOUT_MS: number = 3500;
const UNREACHABLE: string = '解析结果不可达，可能受网络或 DNS 影响';

/** ok 仅表示所选解析结果完成 TLS 并收到 HTTP；不表示话题可读。 */
export interface DohTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  status?: number;
  challenge?: boolean;
  dnsMs?: number;
  connectMs?: number;
  totalMs?: number;
}

export interface DohTestControl {
  cancel?: () => void;
}

/** 两阶段探针：验证 A/AAAA 解析，再用原域名与系统证书校验连接这些地址。 */
export class DohSpeedTester {
  static async test(url: string, control?: DohTestControl): Promise<DohTestResult> {
    if (!validDohEndpoint(url)) return { ok: false, latencyMs: -1, message: '地址无效' };
    const resolver = new DohResolver(false);
    const started = Date.now();
    let dnsMs: number | undefined;
    let session: rcp.Session | undefined;
    let timer: number | undefined;
    let resolving: boolean = true;
    let expired: boolean = false;
    let timedOut: boolean = false;
    let dnsRuleMatched: boolean = false;
    let abort: () => void = (): void => {};
    if (control) control.cancel = (): void => { expired = true; abort(); };
    try {
      // SDK 取消不保证立即结束 Promise；显式截止时间也约束解析器引导连接与测试等待。
      const lookupDeadline = new Promise<string[]>((_resolve, reject): void => {
        abort = (): void => reject(new Error('已取消测速'));
        timer = setTimeout((): void => { timedOut = true; reject(new Error('DoH timeout')); }, PER_STAGE_TIMEOUT_MS);
      });
      const addresses = await Promise.race<string[]>([resolver.resolve(url, PROBE_HOST), lookupDeadline]);
      if (expired) throw new Error('已取消测速');
      clearTimeout(timer);
      timer = undefined;
      dnsMs = Date.now() - started;
      if (addresses.length === 0) return { ok: false, latencyMs: -1, message: 'DoH 解析失败或无有效地址', dnsMs, totalMs: dnsMs };
      resolving = false;
      const requestConfiguration: rcp.Configuration = {
        dns: {
          dnsRules: (host: string, port: number): string[] => {
            const matched = !expired && host === PROBE_HOST && port === 443;
            dnsRuleMatched = dnsRuleMatched || matched;
            return matched ? addresses.slice() : [];
          },
          happyEyeballOnDnsRule: true
        },
        proxy: 'no-proxy',
        security: { remoteValidation: 'system' },
        transfer: { autoRedirect: false, connectionReusePolicy: 'forbidden', timeout: {
          connectMs: PER_STAGE_TIMEOUT_MS, transferMs: PER_STAGE_TIMEOUT_MS, inactivityMs: PER_STAGE_TIMEOUT_MS
        } },
        tracing: { collectTimeInfo: true }
      };
      const connection = rcp.createSession({ requestConfiguration });
      session = connection;
      const request = new rcp.Request(PROBE_URL, 'HEAD', { 'Accept': '*/*', 'Cache-Control': 'no-cache' });
      const connectDeadline = new Promise<rcp.Response>((_resolve, reject): void => {
        abort = (): void => reject(new Error('已取消测速'));
        timer = setTimeout((): void => { timedOut = true; reject(new Error('HTTPS timeout')); }, PER_STAGE_TIMEOUT_MS);
      });
      const response = await Promise.race<rcp.Response>([connection.fetch(request), connectDeadline]);
      if (expired) throw new Error('已取消测速');
      const totalMs = Date.now() - started;
      if (!dnsRuleMatched) {
        return { ok: false, latencyMs: -1, message: '未使用所选解析结果，无法确认连通性', dnsMs, totalMs };
      }
      if (!Number.isInteger(response.statusCode) || response.statusCode < 200 || response.statusCode > 599) {
        return { ok: false, latencyMs: -1, message: UNREACHABLE, dnsMs, totalMs };
      }
      const headers: Record<string, string> = {};
      for (const key of Object.keys(response.headers)) {
        const value = response.headers[key];
        headers[key] = typeof value === 'string' ? value : (value?.join(', ') ?? '');
      }
      // Server 与 cf-ray 只能说明经过边缘节点，不能证明需要人机验证。
      const challenge = headerValue(headers, 'cf-mitigated').trim().toLowerCase() === 'challenge';
      const detail = challenge ? ' · 需完成 Cloudflare 验证' : response.statusCode === 403 ? ' · 拒绝访问' : '';
      return {
        ok: true, status: response.statusCode, challenge, latencyMs: totalMs, dnsMs, totalMs,
        connectMs: response.timeInfo?.connectTimeMs,
        message: `HTTPS 可达 · HTTP ${response.statusCode}${detail} · 未验证话题可读`
      };
    } catch (_) {
      Log.i(`${LOG_TAG} ${resolving ? 'lookup' : 'transport'} failed`);
      const message = timedOut ? (resolving ? 'DoH 解析超时' : 'HTTPS 连接超时，解析结果不可达') :
        (resolving ? 'DoH 解析失败或无有效地址' : UNREACHABLE);
      return { ok: false, latencyMs: -1, dnsMs, totalMs: Date.now() - started, message };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      expired = true;
      if (control) control.cancel = undefined;
      resolver.dispose();
      try { session?.close(); } catch (_) {}
    }
  }
}
