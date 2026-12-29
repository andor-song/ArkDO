import { AppConstants } from '../../common/constants/AppConstants';
import { Log } from '../logging/Log';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { headerValue } from '../topic/PublicPageValidator';

const LOG_TAG: string = '[ArkDO][DohTest]';
// 测速探针域名:解析当前论坛的域名本身,既测延迟又验证「能否正确解析目标站」——
// 这才是用户真正在意的指标,拿一个固定域名去测等于测了个无关的站。
// 未选定论坛时回落到一个公认可解析的域名,免得拼出空 query 让整轮测速失败。
const FALLBACK_PROBE_DOMAIN: string = 'example.com';

function probeDomain(): string {
  const host: string = AppConstants.HOST;
  return host.length > 0 ? host : FALLBACK_PROBE_DOMAIN;
}
const PER_REQUEST_TIMEOUT_MS: number = 3000;
const SAMPLE_COUNT: number = 3;

/** 单次测速结果:latencyMs 为成功样本的最小往返(-1 表示全部失败/超时)。 */
export interface DohTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

/**
 * DoH 测速:向 DoH 端点发送符合 RFC 8484 的 wireformat 查询(GET ?dns=base64url),
 * 计量往返延迟并校验应答含解析结果。用 wireformat 而非 JSON,因自定义端点不保证支持 JSON。
 */
export class DohSpeedTester {
  /** 对单个 DoH URL 测速:多次采样取成功样本最小值,首次(含 TLS 握手)不计入。 */
  static async test(url: string): Promise<DohTestResult> {
    if (!url.startsWith('https://')) {
      return { ok: false, latencyMs: -1, message: '地址无效' };
    }
    const packet = DohSpeedTester.buildQuery(probeDomain());
    const query: string = DohSpeedTester.buildQueryParam(packet);
    const requestUrl: string = url.indexOf('?') >= 0 ? `${url}&dns=${query}` : `${url}?dns=${query}`;

    let cold: number = -1;
    let best: number = -1;
    let lastMessage: string = '请求失败';
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const sample: DohTestResult = await DohSpeedTester.probeOnce(requestUrl, packet);
      if (sample.ok) {
        if (i === 0) cold = sample.latencyMs;
        else if (best < 0 || sample.latencyMs < best) best = sample.latencyMs;
      } else {
        lastMessage = sample.message;
      }
    }

    if (best < 0) best = cold;
    if (best < 0) {
      return { ok: false, latencyMs: -1, message: lastMessage };
    }
    return { ok: true, latencyMs: best, message: '解析正常' };
  }

  private static async probeOnce(requestUrl: string, packet: Uint8Array): Promise<DohTestResult> {
    const request: http.HttpRequest = http.createHttp();
    const start: number = Date.now();
    try {
      request.enableAutoCookie(false);
      const response: http.HttpResponse = await request.request(requestUrl, {
        method: http.RequestMethod.GET,
        header: { 'Accept': 'application/dns-message' },
        usingCache: false, maxRedirects: 0, maxLimit: 65535,
        connectTimeout: PER_REQUEST_TIMEOUT_MS,
        readTimeout: PER_REQUEST_TIMEOUT_MS,
        expectDataType: http.HttpDataType.ARRAY_BUFFER
      });
      const elapsed: number = Date.now() - start;
      if (response.responseCode !== 200) {
        return { ok: false, latencyMs: -1, message: `HTTP ${response.responseCode}` };
      }
      const type = headerValue(response.header, 'content-type').split(';')[0].trim().toLowerCase();
      if (type !== 'application/dns-message' || !DohSpeedTester.hasAddress(response.result, packet)) {
        return { ok: false, latencyMs: -1, message: '无解析结果' };
      }
      return { ok: true, latencyMs: elapsed, message: '解析正常' };
    } catch (err) {
      const error: BusinessError = err as BusinessError;
      Log.i(`${LOG_TAG} probe failed code=${error.code}`);
      // 2300028 等超时类错误统一归为"超时/不可达"。
      return { ok: false, latencyMs: -1, message: '超时/不可达' };
    } finally {
      request.destroy();
    }
  }

  // 仅作测速，不把响应地址用于连接。校验事务、问题、完整的应答区及 IN A 记录。
  private static hasAddress(result: string | Object | ArrayBuffer, query: Uint8Array): boolean {
    if (!(result instanceof ArrayBuffer) || result.byteLength < query.length) return false;
    const bytes: Uint8Array = new Uint8Array(result);
    if (bytes[0] !== query[0] || bytes[1] !== query[1] || (bytes[2] & 0xfa) !== 0x80 ||
      (bytes[3] & 15) !== 0 || bytes[4] !== 0 || bytes[5] !== 1) return false;
    for (let i = 12; i < query.length; i++) {
      if (bytes[i] !== query[i]) return false;
    }
    const count = (bytes[6] << 8) | bytes[7];
    let offset = query.length;
    let found = false;
    for (let i = 0; i < count; i++) {
      offset = DohSpeedTester.afterName(bytes, offset);
      if (offset < 0 || offset + 10 > bytes.length) return false;
      const length = (bytes[offset + 8] << 8) | bytes[offset + 9];
      if (length === 4 && bytes[offset] === 0 && bytes[offset + 1] === 1 &&
        bytes[offset + 2] === 0 && bytes[offset + 3] === 1) found = true;
      offset += 10 + length;
      if (offset > bytes.length) return false;
    }
    return found;
  }

  private static afterName(bytes: Uint8Array, start: number): number {
    let cursor = start;
    while (cursor < bytes.length && cursor - start < 255) {
      const size = bytes[cursor++];
      if (size === 0) return cursor;
      if ((size & 0xc0) === 0xc0 && cursor < bytes.length) {
        // 压缩指针只能引用先前的名称。无需展开或递归追踪。
        const target = ((size & 63) << 8) | bytes[cursor];
        return target >= 12 && target < start ? cursor + 1 : -1;
      }
      if (size > 63) return -1;
      cursor += size;
    }
    return -1;
  }

  // 构造 A 记录查询报文并转 base64url(无 padding),供 GET ?dns= 使用。
  private static buildQueryParam(packet: Uint8Array): string {
    const helper: util.Base64Helper = new util.Base64Helper();
    const base64: string = helper.encodeToStringSync(packet, util.Type.BASIC);
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // 拼一个标准 DNS 查询报文:12 字节头(RD=1,QDCOUNT=1)+ 问题区(QNAME + A + IN)。
  private static buildQuery(domain: string): Uint8Array {
    const labels: string[] = domain.split('.');
    let qnameLen: number = 0;
    for (const label of labels) {
      qnameLen += 1 + label.length;
    }
    qnameLen += 1; // 结尾 0 长度字节
    const packet: Uint8Array = new Uint8Array(12 + qnameLen + 4);
    // Header: ID=0, flags=0x0100(RD), QDCOUNT=1, 其余 0。
    packet[2] = 0x01;
    packet[5] = 0x01;
    // Question QNAME。
    let offset: number = 12;
    for (const label of labels) {
      packet[offset] = label.length;
      offset += 1;
      for (let i = 0; i < label.length; i++) {
        packet[offset] = label.charCodeAt(i);
        offset += 1;
      }
    }
    packet[offset] = 0x00;
    offset += 1;
    // QTYPE=A(0x0001), QCLASS=IN(0x0001)。
    packet[offset + 1] = 0x01;
    packet[offset + 3] = 0x01;
    return packet;
  }
}
