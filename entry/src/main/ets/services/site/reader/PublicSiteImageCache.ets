import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { Log } from '../../logging/Log';

interface PublicImageFile {
  path: string;
  bytes: number;
}

const MAX_IMAGE_BYTES: number = 8 * 1024 * 1024;
const MAX_CACHE_BYTES: number = 48 * 1024 * 1024;
const MAX_CACHE_FILES: number = 40;
const CACHE_FOLDER: string = 'public_site_images';

/** 公开附件图的独立缓存。吾爱图片服务要求本站 Referer,无需账号 Cookie 或 Discourse 桥。 */
export class PublicSiteImageCache {
  private static files: Map<string, PublicImageFile> = new Map();
  private static pending: Map<string, Promise<string>> = new Map();
  private static queue: Array<() => void> = [];
  private static active: number = 0;
  private static bytes: number = 0;
  private static sequence: number = 0;
  private static directory: string = '';

  static supports(url: string): boolean {
    return /^https:\/\/attach\.52pojie\.cn\/forum\/\d{6}\/\d{2}\/[a-z0-9_-]+\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(url);
  }

  static getCached(context: common.Context, url: string): string {
    if (!PublicSiteImageCache.supports(url) || PublicSiteImageCache.directory !== `${context.cacheDir}/${CACHE_FOLDER}`) return '';
    const cached: PublicImageFile | undefined = PublicSiteImageCache.files.get(url);
    if (!cached) return '';
    try {
      if (fs.accessSync(cached.path)) return cached.path;
    } catch (_) {}
    PublicSiteImageCache.files.delete(url);
    PublicSiteImageCache.bytes -= cached.bytes;
    return '';
  }

  static async load(context: common.Context, url: string): Promise<string> {
    if (!PublicSiteImageCache.supports(url)) return '';
    const cached: string = PublicSiteImageCache.getCached(context, url);
    if (cached) return cached;
    const pending: Promise<string> | undefined = PublicSiteImageCache.pending.get(url);
    if (pending) return pending;
    const task: Promise<string> = PublicSiteImageCache.download(context, url);
    PublicSiteImageCache.pending.set(url, task);
    try { return await task; }
    finally { PublicSiteImageCache.pending.delete(url); }
  }

  static discard(url: string): void {
    const entry: PublicImageFile | undefined = PublicSiteImageCache.files.get(url);
    if (!entry) return;
    PublicSiteImageCache.files.delete(url);
    PublicSiteImageCache.bytes -= entry.bytes;
    try { fs.unlinkSync(entry.path); } catch (_) {}
  }

  private static async download(context: common.Context, url: string): Promise<string> {
    await PublicSiteImageCache.acquire();
    let request: http.HttpRequest | undefined = undefined;
    let temporary: string = '';
    try {
      const directory: string = PublicSiteImageCache.prepareDirectory(context);
      request = http.createHttp();
      request.enableAutoCookie(false);
      const response: http.HttpResponse = await request.request(url, {
        method: http.RequestMethod.GET,
        header: { 'Referer': 'https://www.52pojie.cn/', 'Accept': 'image/*' },
        connectTimeout: 8000,
        readTimeout: 12000,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        usingCache: false,
        maxLimit: MAX_IMAGE_BYTES,
        maxRedirects: 0
      });
      const body: ArrayBuffer | undefined = response.result instanceof ArrayBuffer ? response.result : undefined;
      const status: number = Number.isInteger(response.responseCode) && response.responseCode >= 100 && response.responseCode <= 599 ? response.responseCode : 0;
      if (status !== 200 || !body || body.byteLength === 0 || body.byteLength > MAX_IMAGE_BYTES || !PublicSiteImageCache.isImage(body)) {
        Log.w(`[ArkDO][PublicImage] rejected status=${status} bytes=${body?.byteLength ?? 0}`);
        return '';
      }
      const extension: string = url.substring(url.lastIndexOf('.') + 1).toLowerCase();
      const path: string = `${directory}/public-${++PublicSiteImageCache.sequence}.${extension}`;
      temporary = `${path}.part`;
      const file: fs.File = await fs.open(temporary, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        let offset: number = 0;
        while (offset < body.byteLength) {
          const written: number = await fs.write(file.fd, body.slice(offset));
          if (written <= 0) throw new Error('incomplete image write');
          offset += written;
        }
      } finally { await fs.close(file); }
      await fs.rename(temporary, path);
      temporary = '';
      PublicSiteImageCache.files.set(url, { path, bytes: body.byteLength });
      PublicSiteImageCache.bytes += body.byteLength;
      PublicSiteImageCache.trim();
      Log.i(`[ArkDO][PublicImage] downloaded status=200 bytes=${body.byteLength}`);
      return path;
    } catch (error) {
      const raw: number = (error as BusinessError)?.code ?? -1;
      const code: number = Number.isSafeInteger(raw) && Math.abs(raw) <= 2147483647 ? raw : -1;
      Log.w(`[ArkDO][PublicImage] failed code=${code}`);
      return '';
    } finally {
      try { request?.destroy(); } catch (_) {}
      if (temporary) { try { fs.unlinkSync(temporary); } catch (_) {} }
      PublicSiteImageCache.release();
    }
  }

  /** @throws { Error } 目录初始化失败由 download 捕获，返回空缓存路径。 */
  private static prepareDirectory(context: common.Context): string {
    const directory: string = `${context.cacheDir}/${CACHE_FOLDER}`;
    if (PublicSiteImageCache.directory === directory && fs.accessSync(directory)) return directory;
    try { fs.mkdirSync(directory); } catch (_) { if (!fs.accessSync(directory)) throw new Error('image cache unavailable'); }
    // 上次进程的缓存不含元数据;只清理本服务自己命名的文件,防止跨次启动累积。
    for (const name of fs.listFileSync(directory)) {
      if (!/^public-\d+\.(?:png|jpe?g|gif|webp|avif|bmp)(?:\.part)?$/i.test(name)) continue;
      fs.unlinkSync(`${directory}/${name}`);
    }
    PublicSiteImageCache.files.clear();
    PublicSiteImageCache.bytes = 0;
    PublicSiteImageCache.directory = directory;
    return directory;
  }

  private static trim(): void {
    while (PublicSiteImageCache.files.size > MAX_CACHE_FILES || PublicSiteImageCache.bytes > MAX_CACHE_BYTES) {
      const oldest: string | undefined = PublicSiteImageCache.files.keys().next().value;
      if (oldest === undefined) return;
      const entry: PublicImageFile | undefined = PublicSiteImageCache.files.get(oldest);
      PublicSiteImageCache.files.delete(oldest);
      if (entry) {
        PublicSiteImageCache.bytes -= entry.bytes;
        try { fs.unlinkSync(entry.path); } catch (_) {}
      }
    }
  }

  private static isImage(body: ArrayBuffer): boolean {
    const bytes: Uint8Array = new Uint8Array(body);
    if (bytes.length < 12) return false;
    return (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) ||
      (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
      (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) ||
      (bytes[0] === 0x42 && bytes[1] === 0x4d) ||
      (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) ||
      (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
        bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69 && (bytes[11] === 0x66 || bytes[11] === 0x73));
  }

  private static acquire(): Promise<void> {
    if (PublicSiteImageCache.active < 3) { PublicSiteImageCache.active++; return Promise.resolve(); }
    return new Promise<void>((resolve: () => void) => { PublicSiteImageCache.queue.push(resolve); });
  }

  private static release(): void {
    const next: (() => void) | undefined = PublicSiteImageCache.queue.shift();
    if (next) next();
    else PublicSiteImageCache.active--;
  }
}
