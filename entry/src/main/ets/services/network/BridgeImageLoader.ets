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

export interface LocalAnimation {
  frames: image.PixelMap[];
  duration: number;
  bytes: number;
}

interface PendingImageLoad {
  client: ForumImageClient;
  scope: string;
  generation: number;
  url: string;
  promise: Promise<image.PixelMap | undefined>;
  settle: (pixelMap: image.PixelMap | undefined) => void;
  animation?: LocalAnimation;
}

// 正文、头像各有自己的解码队列，但共享同一原生媒体客户端的三个下载槽。
// 在进入底层限流器之前排队，而不是收到 BUSY 后重发。只等待轻量任务，不持有图片缓冲。
class ImageReadSlots {
  private active: number = 0;
  private readonly waiters: Array<() => void> = [];

  async read(client: ForumImageClient, url: string, owns: () => boolean): Promise<ImageFetchResult | undefined> {
    if (this.active < 3) {
      this.active++;
    } else {
      if (this.waiters.length >= 16) return undefined;
      await new Promise<void>((resume) => { this.waiters.push(resume); });
    }
    try {
      if (!owns() || client.publicImages()) return undefined;
      return await client.getImageBase64(url);
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    }
  }
}

/**
 * 头像与正文图共用的解码、并发限制和缓存。网络与凭据由注入的客户端管理。
 *
 * 子类只提供参数:并发上限、已解码缓存条数上限、解码长边上限(头像天生小,正文大图要降采样)。
 */
export class BridgeImageLoader {
  private static readonly slots = new WeakMap<ForumImageClient, ImageReadSlots>();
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
  private readonly animations = new Map<string, LocalAnimation>();
  private animationEnabled: boolean = true;
  // 与 cache 同键同生命周期:记每张图解码后占多少字节,用于维护 cacheBytes(PixelMap 被淘汰后
  // 就问不到尺寸了,必须在入缓存时记下来)。
  private cacheBytes: Map<string, number> = new Map();
  private totalCacheBytes: number = 0;
  private readonly maxPendingLoads: number = 64;
  private generation: number = 0;
  private inflight: Map<string, PendingImageLoad> = new Map();
  private active: number = 0;
  private queue: PendingImageLoad[] = [];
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

  private readImage(client: ForumImageClient, url: string): Promise<ImageFetchResult | undefined> {
    let pool = BridgeImageLoader.slots.get(client);
    if (!pool) {
      pool = new ImageReadSlots();
      BridgeImageLoader.slots.set(client, pool);
    }
    return pool.read(client, url, this.captureOwner());
  }

  publicImages(): PublicImageSource | undefined {
    return this.client?.publicImages();
  }

  // 调用方在异步取图后还有落盘或 UI 交付，不能仅凭同一 URL 判断归属。
  captureOwner(): () => boolean {
    this.syncScope();
    const client = this.client;
    if (!client) return (): boolean => false;
    const scope = this.scope;
    const generation = this.generation;
    const guest = client.publicImages();
    return (): boolean => this.isCurrent(client, scope, generation) && guest === client.publicImages();
  }

  private invalidateImages(): void {
    this.generation++;
    this.scope = this.client?.mediaScope() ?? '';
    this.clear();
    // 只取消本类的等待者,不销毁共享客户端。旧 active 仍占槽直到真正结束。
    this.queue = [];
    this.inflight.forEach((task: PendingImageLoad) => task.settle(undefined));
    this.inflight.clear();
  }

  private syncScope(): void {
    if (this.client && this.client.mediaScope() !== this.scope) this.invalidateImages();
  }

  private isCurrent(client: ForumImageClient, scope: string, generation: number): boolean {
    // 异步回调也会观察到切换;一旦观察到,同时撤销所有旧任务,防止 A-B-A 复活。
    this.syncScope();
    return this.client === client && this.scope === scope && this.generation === generation;
  }

  /** 桥是否已就绪:没就绪时调用方不必白等一次注定 undefined 的 load。 */
  isReady(): boolean {
    return this.client !== undefined;
  }

  /**
   * 取原始字节的 base64(不解码、不缓存，与预览共用下载槽)。分享/保存要的是原图字节而非降采样后的
   * PixelMap,故单开这条口子。桥未就绪或取不到时返回空串。
   */
  async fetchBase64(url: string): Promise<string> {
    const client = this.client;
    if (!client || url.length === 0) {
      return '';
    }
    this.syncScope();
    const scope = this.scope;
    const generation = this.generation;
    const result = await this.readImage(client, url);
    if (!this.isCurrent(client, scope, generation)) return '';
    if (!result?.ok) {
      Log.i(`${this.logTag} bridge bytes failed`);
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

  setAnimationEnabled(enabled: boolean): void {
    if (this.animationEnabled === enabled) return;
    this.animationEnabled = enabled;
    this.invalidateImages();
  }

  getAnimation(url: string): LocalAnimation | undefined {
    this.syncScope();
    if (!this.animationEnabled || this.publicImages()) return undefined;
    return this.animations.get(url);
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
    this.animations.clear();
    this.cacheBytes.clear();
    this.totalCacheBytes = 0;
    return freed;
  }

  /** 取图 PixelMap:命中缓存直接返回;否则经注入客户端取字节并解码。失败返回 undefined。 */
  async load(url: string): Promise<image.PixelMap | undefined> {
    const client = this.client;
    if (!client || url.length === 0) {
      return undefined;
    }
    this.syncScope();
    const scope = this.scope;
    const generation = this.generation;
    const guest = client.publicImages();
    if (guest) {
      const pixels = await guest.load(url);
      return this.isCurrent(client, scope, generation) && guest === this.publicImages() ? pixels : undefined;
    }
    const cached: image.PixelMap | undefined = this.cache.get(url);
    if (cached) {
      return cached;
    }
    const pending: PendingImageLoad | undefined = this.inflight.get(url);
    if (pending) {
      return pending.promise;
    }
    // 先去重再限流;拒绝时不分配任务或延迟闭包。
    if (this.inflight.size >= this.maxPendingLoads ||
      this.active + this.queue.length >= this.maxPendingLoads) return undefined;
    let settle: (pixelMap: image.PixelMap | undefined) => void = () => {};
    const promise = new Promise<image.PixelMap | undefined>((resolve) => { settle = resolve; });
    const task: PendingImageLoad = { client, scope, generation, url, promise, settle };
    this.inflight.set(url, task);
    this.queue.push(task);
    this.dispatch();
    return promise;
  }

  private async fetchAndDecode(task: PendingImageLoad): Promise<image.PixelMap | undefined> {
    const client = task.client;
    const scope = task.scope;
    const generation = task.generation;
    const url = task.url;
    try {
      if (!this.isCurrent(client, scope, generation)) return undefined;
      const result = await this.readImage(client, url);
      if (!this.isCurrent(client, scope, generation)) return undefined;
      if (!result?.ok) {
        Log.i(`${this.logTag} bridge fetch failed`);
        return undefined;
      }
      const bytes: Uint8Array = new util.Base64Helper().decodeSync(result.base64, util.Type.BASIC);
      if (this.isSvgImage(result.contentType, bytes)) {
        Log.i(`${this.logTag} skip svg`);
        return undefined;
      }
      // 切出精确字节区间再交给解码器,避免 base64 解码结果带偏移/多余尾字节。
      const buffer: ArrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const source: image.ImageSource = image.createImageSource(buffer);
      try {
        const pixelMap: image.PixelMap | undefined = await this.decode(source, task, result.contentType);
        if (!pixelMap || !this.isCurrent(client, scope, generation)) return undefined;
        this.put(url, pixelMap, task.animation);
        return pixelMap;
      } finally {
        // 无论 decode/put 成功还是抛异常，ImageSource 都要释放，否则句柄泄漏
        // （decode 失败路径原先会跳过 release）。
        await source.release();
      }
    } catch (error) {
      Log.i(`${this.logTag} decode failed`);
      return undefined;
    } finally {
      this.active -= 1;
      this.dispatch();
    }
  }

  // 即使不降采样也先验证原图元数据;失败时绝不回退到无界原图解码。
  private async decode(source: image.ImageSource, task: PendingImageLoad, mime: string): Promise<image.PixelMap | undefined> {
    const info: image.ImageInfo | undefined = await source.getImageInfo();
    if (!info || !info.size || !this.isCurrent(task.client, task.scope, task.generation)) return undefined;
    const width: number = info.size.width;
    const height: number = info.size.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || !Number.isFinite(width) || !Number.isFinite(height) ||
      width <= 0 || height <= 0 || width > 8192 || height > 8192 || width * height > 16000000) return undefined;
    const longSide: number = Math.max(width, height);
    if (this.maxPixelSide <= 0 || longSide <= this.maxPixelSide) {
      if (this.animationEnabled && (mime === 'image/gif' || mime === 'image/webp' || mime === 'image/png')) {
        task.animation = await this.decodeAnimation(source, task, width * height);
        if (!this.isCurrent(task.client, task.scope, task.generation)) return undefined;
        if (task.animation) return task.animation.frames[0];
      }
      return await source.createPixelMap();
    }
    const ratio: number = this.maxPixelSide / longSide;
    const desired: image.Size = {
      width: Math.max(1, Math.round(width * ratio)),
      height: Math.max(1, Math.round(height * ratio))
    };
    return await source.createPixelMap({ desiredSize: desired });
  }

  // 只有小动图才展开帧列表。先限制总像素和帧数，再按实际解码开销计入同一个缓存预算。
  private async decodeAnimation(source: image.ImageSource, task: PendingImageLoad,
    area: number): Promise<LocalAnimation | undefined> {
    const limit = Math.min(this.maxCacheBytes, 4 * 1024 * 1024);
    if (area * 8 > limit) return undefined;
    const current = (): boolean => this.isCurrent(task.client, task.scope, task.generation);
    try {
      const count = await source.getFrameCount();
      if (!current() || !Number.isInteger(count) || count < 2 || count > 100 || area * 4 * count > limit) return undefined;
      const delays = await source.getDelayTimeList();
      if (!current() || delays.length !== count) return undefined;
      let duration = 0;
      for (const delay of delays) {
        if (!Number.isInteger(delay) || delay < 0 || delay > 60000) return undefined;
        duration += delay < 20 ? 100 : delay;
      }
      const frames = await source.createPixelMapList({ desiredPixelFormat: image.PixelMapFormat.RGBA_8888 });
      if (!current() || frames.length !== count) return undefined;
      let bytes = 0;
      for (const frame of frames) {
        const cost = BridgeImageLoader.pixelBytesOf(frame);
        if (!Number.isSafeInteger(cost) || cost <= 0 || cost > limit - bytes) return undefined;
        bytes += cost;
      }
      return { frames, duration, bytes };
    } catch (_) {
      // 不支持多帧解码时使用同一 ImageSource 的首帧，不再发起传输。
      return undefined;
    }
  }

  /**
   * 入缓存并按「条数」与「字节数」双重限容。
   *
   * 只按条数限容是不够的:正文图缓存 24 条 × 解码长边 2048px,最坏情况
   * 24 × 2048 × 2048 × 4B ≈ 400 MB。条数上限仍然保留 —— 它挡的是「很多张小图」,
   * 字节上限挡的是「几张巨图」,两者挡的不是同一种失控。
   *
   * 淘汰仍是插入序(FIFO)而非 LRU:load() 命中缓存时不重新插入。列表是单向滚动的,
   * 插入序与访问序基本一致,为此多维护一套访问序不划算。
   */
  private put(url: string, pixelMap: image.PixelMap, animation?: LocalAnimation): void {
    const bytes: number = animation?.bytes ?? BridgeImageLoader.pixelBytesOf(pixelMap);
    // 未知成本或单张超预算仍可交给当前调用者,但不能以 0 字节或超额条目留在缓存。
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.maxCacheBytes || this.maxCacheEntries <= 0) return;
    this.cache.set(url, pixelMap);
    if (animation) this.animations.set(url, animation);
    this.cacheBytes.set(url, bytes);
    this.totalCacheBytes += bytes;

    let evicted: number = 0;
    while (this.cache.size > this.maxCacheEntries || this.totalCacheBytes > this.maxCacheBytes) {
      const oldest: string | undefined = this.cache.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      // 只移除引用不 release：被淘汰的图可能仍绑定在某个 Image 上,release 会崩溃,交给 GC。
      this.cache.delete(oldest);
      this.animations.delete(oldest);
      this.totalCacheBytes -= this.cacheBytes.get(oldest) ?? 0;
      this.cacheBytes.delete(oldest);
      evicted++;
    }
    if (this.totalCacheBytes < 0) {
      this.totalCacheBytes = 0;
    }
    this.logCacheStatsIfNeeded(evicted > 0);
  }

  // 取不到成本时返回无效哨兵,由 put 拒绝缓存;不影响当前调用者显示。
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

  private finish(task: PendingImageLoad, pixelMap: image.PixelMap | undefined): void {
    // 旧任务的完成不能删除同 URL 的新任务。
    if (this.inflight.get(task.url) === task) this.inflight.delete(task.url);
    task.settle(pixelMap);
  }

  private dispatch(): void {
    while (this.active < this.maxConcurrency && this.queue.length > 0) {
      const task: PendingImageLoad | undefined = this.queue.shift();
      if (!task) break;
      if (!this.isCurrent(task.client, task.scope, task.generation)) {
        this.finish(task, undefined);
        continue;
      }
      this.active += 1;
      this.fetchAndDecode(task).then((pixelMap: image.PixelMap | undefined) => {
        this.finish(task, this.isCurrent(task.client, task.scope, task.generation) ? pixelMap : undefined);
      }, () => { this.finish(task, undefined); });
    }
  }
}
