import { image } from '@kit.ImageKit';
import { http } from '@kit.NetworkKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { headerValue, mayRetain } from './PublicPageValidator';
import { isPublicAvatar, publicPhoto, PUBLIC_ORIGIN } from './PublicMedia';
import { DohResolver } from '../network/DohResolver';
import { PublicDnsPolicy, publicDnsKey } from '../network/PublicDnsPolicy';
import { PublicReadTask } from '../network/PublicReadTask';
import { StrictDohRequest, StrictHttpResponse } from '../network/StrictDohRequest';
import { PublicImageSource } from '../network/MediaTransferClient';

const DOWNLOAD_LIMIT: number = 4 * 1024 * 1024;
const CACHE_LIMIT: number = 8 * 1024 * 1024;

interface CachedPicture {
  pixels: image.PixelMap;
  bytes: number;
  expiry: number;
  stored: number;
}

function lifetime(headers: Object): number {
  if (!mayRetain(headers)) return 0;
  const control = headerValue(headers, 'cache-control');
  const age = headerValue(headers, 'age') || '0';
  const match = control.match(/(?:^|,)\s*max-age\s*=\s*(\d+)\s*(?:,|$)/i);
  if (!match || /\bno-cache\b/i.test(control) || !/^\d+$/.test(age) ||
    (control.match(/\bmax-age\b/gi)?.length !== 1)) return 0;
  return Math.min(300, Number(match[1]) - Number(age)) * 1000;
}

// ImageKit 会自动识别格式。先核对响应类型与文件头，不能让伪装的 SVG 或网页进入通用解码器。
function raster(data: ArrayBuffer, type: string): boolean {
  if (data.byteLength < 12 || data.byteLength > DOWNLOAD_LIMIT) return false;
  const head = new Uint8Array(data, 0, 12);
  const magic = String.fromCharCode(head[0], head[1], head[2], head[3], head[4], head[5], head[6], head[7]);
  switch (type) {
    case 'image/png': return magic === '\x89PNG\r\n\x1a\n';
    case 'image/jpeg': return magic.startsWith('\xff\xd8\xff');
    case 'image/gif': return magic.startsWith('GIF89a') || magic.startsWith('GIF87a');
    case 'image/webp': return magic.startsWith('RIFF') && String.fromCharCode(head[8], head[9], head[10], head[11]) === 'WEBP';
    default: return false;
  }
}

// 只在当前访客窗口或阅读页共享，无磁盘缓存、无登录桥。离开后已失效的下载和解码不能回填。
export class PublicImageLoader implements PublicImageSource {
  private dns: () => PublicDnsPolicy;
  private resolver: DohResolver;
  private ownsResolver: boolean;
  private strict = new Set<StrictDohRequest>();
  private closed: boolean = false;
  private cache = new Map<string, CachedPicture>();
  private bytes: number = 0;
  private pending = new Map<string, Promise<image.PixelMap | undefined>>();
  private requests = new Set<PublicReadTask>();
  private active: number = 0;
  private waiters: Array<() => void> = [];

  constructor(dns: () => PublicDnsPolicy, resolver?: DohResolver) {
    this.dns = dns;
    this.resolver = resolver ?? new DohResolver();
    this.ownsResolver = !resolver;
  }

  dispose(): void {
    this.closed = true;
    this.requests.forEach((request: PublicReadTask) => request.cancel());
    this.requests.clear();
    this.strict.forEach((request: StrictDohRequest): void => request.cancel());
    this.strict.clear();
    if (this.ownsResolver) this.resolver.dispose();
    this.waiters.splice(0).forEach((resume: () => void) => resume());
    this.cache.clear();
    this.bytes = 0;
  }

  async load(url: string): Promise<image.PixelMap | undefined> {
    const avatar = isPublicAvatar(url);
    if (this.closed || (!avatar && !publicPhoto(url)) || AppConstants.BASE_URL !== PUBLIC_ORIGIN) return undefined;
    const dns = this.dns();
    const policy = publicDnsKey(dns);
    if (dns === undefined || policy === undefined) return undefined;
    const key = `${policy}\n${url}`;
    const cached = this.cache.get(key);
    if (cached) {
      const now = Date.now();
      if (now >= cached.stored && now < cached.expiry) return cached.pixels;
      this.evict(key);
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.waiters.length >= 24) return undefined;
    const task = this.fetch<image.PixelMap>(url, dns, async (source: image.ImageSource, size: image.Size,
      response: http.HttpResponse | StrictHttpResponse): Promise<image.PixelMap | undefined> => {
      const side = avatar ? 96 : 1024;
      const stored = Date.now();
      const expiry = stored + lifetime(response.header);
      const scale = Math.min(1, side / Math.max(size.width, size.height));
      const pixels = await source.createPixelMap({ desiredSize: {
        width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale))
      } });
      if (!this.current(dns)) return undefined;
      const bytes = pixels.getPixelBytesNumber();
      if (bytes <= 0 || bytes > CACHE_LIMIT) return undefined;
      if (expiry > Date.now()) {
        this.cache.set(key, { pixels, bytes, stored, expiry });
        this.bytes += bytes;
        while (this.cache.size > 40 || this.bytes > CACHE_LIMIT) {
          this.evict(this.cache.keys().next().value);
        }
      }
      return pixels;
    });
    this.pending.set(key, task);
    try {
      return await task;
    } finally {
      this.pending.delete(key);
    }
  }

  // 仅在用户显式分享时取原图，复用相同的来源、并发、解码尺寸与 DNS 检查，不缓存原图字节。
  async shareBytes(url: string): Promise<ArrayBuffer | undefined> {
    const dns = this.dns();
    if (!publicPhoto(url) || dns === undefined || publicDnsKey(dns) === undefined || !this.current(dns) ||
      this.waiters.length >= 24) return undefined;
    const bytes = await this.fetch<ArrayBuffer>(url, dns, async (_source: image.ImageSource, _size: image.Size,
      response: http.HttpResponse | StrictHttpResponse): Promise<ArrayBuffer> => response.result as ArrayBuffer);
    return this.current(dns) ? bytes : undefined;
  }

  private current(dns: PublicDnsPolicy): boolean {
    return !this.closed && publicDnsKey(this.dns()) === publicDnsKey(dns) && AppConstants.BASE_URL === PUBLIC_ORIGIN;
  }

  private async fetch<T>(url: string, dns: PublicDnsPolicy, consume: (source: image.ImageSource, size: image.Size,
    response: http.HttpResponse | StrictHttpResponse) => Promise<T | undefined>): Promise<T | undefined> {
    if (this.active >= 3) {
      await new Promise<void>((resolve: () => void) => { this.waiters.push(resolve); });
      if (this.closed) return undefined;
    } else {
      this.active++;
    }
    let request: PublicReadTask | undefined = undefined;
    let strict: StrictDohRequest | undefined = undefined;
    try {
      if (dns === undefined || !this.current(dns)) return undefined;
      const header: Record<string, string> = { 'Accept': 'image/png,image/jpeg,image/webp,image/gif' };
      let response: http.HttpResponse | StrictHttpResponse | undefined;
      if (dns !== '') {
        strict = new StrictDohRequest();
        this.strict.add(strict);
        const endpoint = typeof dns === 'string' ? dns : dns.endpoint;
        response = await strict.get(url, endpoint, this.resolver, header, DOWNLOAD_LIMIT,
          (): boolean => this.current(dns), typeof dns === 'string');
      }
      if (!response && this.current(dns)) {
        request = new PublicReadTask();
        this.requests.add(request);
        response = await request.fetch(url, {
          method: http.RequestMethod.GET, header,
          expectDataType: http.HttpDataType.ARRAY_BUFFER, connectTimeout: 6000, readTimeout: 12000,
          maxRedirects: 0, usingCache: false, usingProxy: false, maxLimit: DOWNLOAD_LIMIT
        });
      }
      if (!response || !this.current(dns) || response.responseCode !== 200 || !(response.result instanceof ArrayBuffer) ||
        !raster(response.result, headerValue(response.header, 'content-type').split(';')[0].trim().toLowerCase())) {
        return undefined;
      }
      const source = image.createImageSource(response.result);
      try {
        const size = (await source.getImageInfo()).size;
        if (!this.current(dns) || size.width < 1 || size.height < 1 || Math.max(size.width, size.height) > 8192 ||
          size.width * size.height > 16000000) return undefined;
        return await consume(source, size, response);
      } finally {
        await source.release();
      }
    } catch (_) {
      return undefined;
    } finally {
      if (request) this.requests.delete(request);
      if (strict) this.strict.delete(strict);
      const resume = this.waiters.shift();
      if (resume) resume();
      else this.active--;
    }
  }

  private evict(key: string): void {
    // 可能还有其他可见的 Image 正在绘制相同的 PixelMap，只移除引用。
    this.bytes -= this.cache.get(key)?.bytes ?? 0;
    this.cache.delete(key);
  }
}
