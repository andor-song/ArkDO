import { util } from '@kit.ArkTS';
import { BridgeImageLoader, ImageCacheStats } from './BridgeImageLoader';

const LOG_TAG: string = '[ArkDO][ContentImage]';
// 正文图需要同时容纳编码字节、解码缓冲和像素，避免一屏大图同时解码。
const MAX_CONCURRENCY: number = 3;
// 已解码 PixelMap 缓存条数:正文大图单张内存是头像的几百倍,只留最近这些张。
const MAX_CACHE_ENTRIES: number = 24;
// 解码长边上限(px):够手机/平板全屏放大看,又不至于把 4000px 原图整幅解进内存。
const MAX_PIXEL_SIDE: number = 2048;
// 字节预算。这里才是真正起作用的那道闸:24 条 × 2048² × 4B 理论上能到 400 MB,
// 96 MB 够放下十来张常见尺寸的正文图,又不至于让缓存本身成为 OOM 的来源。
const MAX_CACHE_BYTES: number = 96 * 1024 * 1024;

/**
 * 正文与预览共用的原生 PixelMap 缓存。
 * 与头像共用 BridgeImageLoader,只是并发更小、缓存更浅、解码降采样。
 * 单例:PostRichContent / ImageViewer 深层嵌套拿不到注入的 bridge,由 RootTabPage attachBridge 一次。
 */
export class ContentImageCache extends BridgeImageLoader {
  private static instance: ContentImageCache = new ContentImageCache();

  constructor() {
    super(LOG_TAG, MAX_CONCURRENCY, MAX_CACHE_ENTRIES, MAX_PIXEL_SIDE, MAX_CACHE_BYTES);
  }

  static getInstance(): ContentImageCache {
    return ContentImageCache.instance;
  }

  // 原图分享只认当前客户端已经验证的字节，不从降采样的 PixelMap 重编码。
  async shareBytes(url: string): Promise<ArrayBuffer | undefined> {
    const guest = this.publicImages();
    if (guest) return guest.shareBytes(url);
    const base64 = await this.fetchBase64(url);
    if (!base64) return undefined;
    const bytes = new util.Base64Helper().decodeSync(base64, util.Type.BASIC);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  // 存储设置页用:清空正文图缓存并返回释放字节数。
  static clearAll(): number {
    return ContentImageCache.instance.clear();
  }

  static statsOf(): ImageCacheStats {
    return ContentImageCache.instance.stats();
  }
}
