import { Log } from '../logging/Log';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { ForumImageClient, ImageFetchResult, PublicImageSource } from './MediaTransferClient';

/** 图片缓存规模快照(存储设置页展示用)。 */
export interface ImageCacheStats {
  entries: number;
  bytes: number;
  maxBytes: number;
  maxEntries: number;
}

/**
 * 头像与正文图共用的解码、并发限制和缓存。网络与凭据由注入的客户端管理。
 *
 * 子类只提供参数:并发上限、已解码缓存条数上限、解码长边上限(头像天生小,正文大图要降采样)。
 */
export class BridgeImageLoader {
  private readonly logTag: string;
  private readonly maxConcurrency: number;
  private readonly maxCacheEntries: number;
  // 解码后长边上限(px),0 = 原尺寸解码。正文大图动辄 4000px 宽,整幅解进内存是几十 MB。
  private readonly maxPixelSide: number;
  // 已解码缓存的字节预算。见 put() —— 只按条数限容会让内存占用完全取决于图有多大。
  private readonly maxCacheBytes: number;
  private readonly cacheLogStep: number = 20;

  private client?: ForumImageClient;
  private scope: string = '';
  private cache: Map<string, image.PixelMap> = new Map();
  // 与 cache 同键同生命周期:记每张图解码后占多少字节,用于维护 cacheBytes(PixelMap 被淘汰后
  // 就问不到尺寸了,必须在入缓存时记下来)。
  private cacheBytes: Map<string, number> = new Map();
  private totalCacheBytes: number = 0;
  private inflight: Map<string, Promise<image.PixelMap | undefined>> = new Map();
  private active: number = 0;
  private queue: Array<() => void> = [];
  private lastLoggedCacheBucket: number = -1;

  constructor(logTag: string, maxConcurrency: number, maxCacheEntries: number, maxPixelSide: number,
    maxCacheBytes: number) {
    this.logTag = logTag;
    this.maxConcurrency = maxConcurrency;
    this.maxCacheEntries = maxCacheEntries;
    this.maxPixelSide = maxPixelSide;
    this.maxCacheBytes = maxCacheBytes;
  }

  attachBridge(client: ForumImageClient): void {
    if (this.client === client) return;
    this.client = client;
    this.invalidateImages();
  }

  publicImages(): PublicImageSource | undefined {
    return this.client?.publicImages();
  }

  private invalidateImages(): void {
    this.scope = this.client?.mediaScope() ?? '';
    this.clear();
    this.inflight.clear();
  }

  private syncScope(): void {
    if (this.client && this.client.mediaScope() !== this.scope) this.invalidateImages();
  }

  private isCurrent(client: ForumImageClient, scope: string): boolean {
    return this.client === client && client.mediaScope() === scope;
  }

  /** 桥是否已就绪:没就绪时调用方不必白等一次注定 undefined 的 load。 */
  isReady(): boolean {
    return this.client !== undefined;
  }

  /**
   * 取原始字节的 base64(不解码、不缓存、不限流)。分享/保存要的是原图字节而非降采样后的
   * PixelMap,故单开这条口子。桥未就绪或取不到时返回空串。
   */
  async fetchBase64(url: string): Promise<string> {
    const client = this.client;
    if (!client || url.length === 0) {
      return '';
    }
    const scope = client.mediaScope();
    const result: ImageFetchResult = await client.getImageBase64(url);
    if (!this.isCurrent(client, scope)) return '';
    if (!result.ok) {
      Log.i(`${this.logTag} bridge bytes failed url=${url}`);
      return '';
    }
    return result.base64;
  }

  /** 同步命中已解码缓存(供首帧直接显示,避免闪烁)。 */
  getCached(url: string): image.PixelMap | undefined {
    this.syncScope();
    if (this.publicImages()) return undefined;
    return this.cache.get(url);
  }

  debugSnapshot(): string {
    const usedMb: string = (this.totalCacheBytes / (1024 * 1024)).toFixed(1);
    const capMb: string = (this.maxCacheBytes / (1024 * 1024)).toFixed(0);
    return `cache=${this.cache.size}/${this.maxCacheEntries} bytes=${usedMb}/${capMb}MB ` +
      `inflight=${this.inflight.size} active=${this.active} queue=${this.queue.length}`;
  }

  /** 缓存规模快照。存储设置页展示用,不暴露内部 Map。 */
  stats(): ImageCacheStats {
    this.syncScope();
    return {
      entries: this.cache.size,
      bytes: this.totalCacheBytes,
      maxBytes: this.maxCacheBytes,
      maxEntries: this.maxCacheEntries
    };
  }

  /**
   * 清空已解码缓存,返回释放的字节数。
   *
   * 只丢引用、不 release:可能仍有 Image 绑着这些 PixelMap(与淘汰同一个理由,
   * 主动 release 会让正在显示的图崩)。内存回收交给 GC。
   * 在途请求不清:它们落地后仍会写回缓存,清了也白清。
   */
  clear(): number {
    const freed: number = this.totalCacheBytes;
    this.cache.clear();
    this.cacheBytes.clear();
    this.totalCacheBytes = 0;
    return freed;
  }

  /** 取图 PixelMap:命中缓存直接返回;否则经 host webview 取字节并解码。失败返回 undefined。 */
  async load(url: string): Promise<image.PixelMap | undefined> {
    const client = this.client;
    if (!client || url.length === 0) {
      return undefined;
    }
    this.syncScope();
    const scope = this.scope;
    const guest = client.publicImages();
    if (guest) {
      const pixels = await guest.load(url);
      return this.isCurrent(client, scope) && guest === this.publicImages() ? pixels : undefined;
    }
    const cached: image.PixelMap | undefined = this.cache.get(url);
    if (cached) {
      return cached;
    }
    const pending: Promise<image.PixelMap | undefined> | undefined = this.inflight.get(url);
    if (pending) {
      return pending;
    }
    const task: Promise<image.PixelMap | undefined> = this.fetchAndDecode(client, scope, url);
    this.inflight.set(url, task);
    try {
      const pixelMap = await task;
      return this.isCurrent(client, scope) ? pixelMap : undefined;
    } finally {
      if (this.inflight.get(url) === task) this.inflight.delete(url);
    }
  }

  private async fetchAndDecode(client: ForumImageClient, scope: string, url: string): Promise<image.PixelMap | undefined> {
    await this.acquire();
    try {
      if (!this.isCurrent(client, scope)) return undefined;
      const result: ImageFetchResult = await client.getImageBase64(url);
      if (!this.isCurrent(client, scope)) return undefined;
      if (!result.ok) {
        Log.i(`${this.logTag} bridge fetch failed url=${url}`);
        return undefined;
      }
      const bytes: Uint8Array = new util.Base64Helper().decodeSync(result.base64, util.Type.BASIC);
      if (this.isSvgImage(result.contentType, bytes)) {
        Log.i(`${this.logTag} skip svg url=${url}`);
        return undefined;
      }
      // 切出精确字节区间再交给解码器,避免 base64 解码结果带偏移/多余尾字节。
      const buffer: ArrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const source: image.ImageSource = image.createImageSource(buffer);
      try {
        const pixelMap: image.PixelMap = await this.decode(source);
        if (!this.isCurrent(client, scope)) return undefined;
        this.put(url, pixelMap);
        return pixelMap;
      } finally {
        // 无论 decode/put 成功还是抛异常，ImageSource 都要释放，否则句柄泄漏
        // （decode 失败路径原先会跳过 release）。
        source.release();
      }
    } catch (error) {
      Log.i(`${this.logTag} decode failed url=${url} err=${JSON.stringify(error)}`);
      return undefined;
    } finally {
      this.release();
    }
  }

  // 按 maxPixelSide 降采样解码;取不到原图尺寸或本就够小则原尺寸解码。
  private async decode(source: image.ImageSource): Promise<image.PixelMap> {
    if (this.maxPixelSide <= 0) {
      return await source.createPixelMap();
    }
    let info: image.ImageInfo | undefined = undefined;
    try {
      info = await source.getImageInfo();
    } catch (error) {
      info = undefined;
    }
    if (!info) {
      return await source.createPixelMap();
    }
    const width: number = info.size.width;
    const height: number = info.size.height;
    const longSide: number = Math.max(width, height);
    if (longSide <= 0 || longSide <= this.maxPixelSide) {
      return await source.createPixelMap();
    }
    const ratio: number = this.maxPixelSide / longSide;
    const desired: image.Size = {
      width: Math.max(1, Math.round(width * ratio)),
      height: Math.max(1, Math.round(height * ratio))
    };
    return await source.createPixelMap({ desiredSize: desired });
  }

  /**
   * 入缓存并按「条数」与「字节数」双重限容。
   *
   * 只按条数限容是不够的:正文图缓存 24 条 × 解码长边 2048px,最坏情况
   * 24 × 2048 × 2048 × 4B ≈ 400 MB。而这条路恰恰只在受限网络下才是主路径(原生 Image 直载
   * 失败时的兜底),也就是它最可能被用满的时候。条数上限仍然保留 —— 它挡的是「很多张小图」,
   * 字节上限挡的是「几张巨图」,两者挡的不是同一种失控。
   *
   * 淘汰仍是插入序(FIFO)而非 LRU:load() 命中缓存时不重新插入。列表是单向滚动的,
   * 插入序与访问序基本一致,为此多维护一套访问序不划算。
   */
  private put(url: string, pixelMap: image.PixelMap): void {
    const bytes: number = BridgeImageLoader.pixelBytesOf(pixelMap);
    this.cache.set(url, pixelMap);
    this.cacheBytes.set(url, bytes);
    this.totalCacheBytes += bytes;

    let evicted: number = 0;
    // 至少留一条:哪怕单张就超预算,也不能把刚存进来的这张立刻淘汰掉(否则等于不缓存)。
    while (this.cache.size > 1 &&
      (this.cache.size > this.maxCacheEntries || this.totalCacheBytes > this.maxCacheBytes)) {
      const oldest: string | undefined = this.cache.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      // 只移除引用不 release：被淘汰的图可能仍绑定在某个 Image 上,release 会崩溃,交给 GC。
      this.cache.delete(oldest);
      this.totalCacheBytes -= this.cacheBytes.get(oldest) ?? 0;
      this.cacheBytes.delete(oldest);
      evicted++;
    }
    if (this.totalCacheBytes < 0) {
      this.totalCacheBytes = 0;
    }
    this.logCacheStatsIfNeeded(evicted > 0);
  }

  // 解码后占用的字节数。取不到尺寸时按 0 计(宁可少算也不要因为异常把缓存整个停掉)。
  private static pixelBytesOf(pixelMap: image.PixelMap): number {
    try {
      return pixelMap.getPixelBytesNumber();
    } catch (error) {
      return 0;
    }
  }

  private logCacheStatsIfNeeded(evicted: boolean): void {
    const bucket: number = Math.floor(this.cache.size / this.cacheLogStep);
    if (!evicted && bucket === this.lastLoggedCacheBucket) {
      return;
    }
    this.lastLoggedCacheBucket = bucket;
    Log.i(`${this.logTag} stats ${this.debugSnapshot()} evicted=${evicted}`);
  }

  private isSvgImage(contentType: string, bytes: Uint8Array): boolean {
    if (contentType.toLowerCase().indexOf('svg') >= 0) {
      return true;
    }
    const probeLength: number = Math.min(bytes.byteLength, 128);
    let head: string = '';
    for (let index: number = 0; index < probeLength; index++) {
      head += String.fromCharCode(bytes[index]);
    }
    const normalized: string = head.trim().toLowerCase();
    return normalized.startsWith('<?xml') || normalized.startsWith('<svg') || normalized.indexOf('<svg') >= 0;
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve: () => void) => {
      this.queue.push((): void => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active -= 1;
    const next: (() => void) | undefined = this.queue.shift();
    if (next) {
      next();
    }
  }
}
