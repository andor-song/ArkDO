import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { BinaryMediaClient, BinaryMediaSink } from '../network/BinaryMediaClient';
import { ImageFetchResult } from '../network/MediaTransferClient';
import { NativeMediaAddress } from '../network/NativeMediaAddress';

const IMAGE_BYTES: number = 4 * 1024 * 1024;
const IMAGE_PENDING: number = 3;
const IMAGE_EDGE: number = 8192;
const IMAGE_PIXELS: number = 16000000;

// 单个有界暂存区，不保留 SDK chunk 引用；每次重定向从空内容开始。
class NativeImageBuffer implements BinaryMediaSink {
  private buffer?: Uint8Array;
  private size: number = 0;
  private closed: boolean = false;

  reset(): void {
    if (this.closed) throw new Error('图片读取已失效');
    this.size = 0;
  }

  write(bytes: ArrayBuffer): void {
    const length = bytes.byteLength;
    if (this.closed || length > IMAGE_BYTES - this.size) throw new Error('图片超过大小限制或已失效');
    if (length === 0) return;
    if (!this.buffer) this.buffer = new Uint8Array(IMAGE_BYTES);
    this.buffer.set(new Uint8Array(bytes), this.size);
    this.size += length;
  }

  snapshot(expected: number, mime: string): Uint8Array | undefined {
    if (this.closed || !this.buffer || this.size !== expected || this.size < 12) return undefined;
    const b = this.buffer;
    let valid = false;
    if (mime === 'image/png') {
      valid = b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 &&
        b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10;
    } else if (mime === 'image/jpeg') {
      valid = b[0] === 255 && b[1] === 216 && b[2] === 255;
    } else if (mime === 'image/gif') {
      valid = b[0] === 71 && b[1] === 73 && b[2] === 70 && b[3] === 56 &&
        (b[4] === 55 || b[4] === 57) && b[5] === 97;
    } else if (mime === 'image/webp') {
      valid = b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 &&
        b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80;
    }
    return valid ? b.slice(0, this.size) : undefined;
  }

  close(): void {
    this.closed = true;
    this.buffer = undefined;
    this.size = 0;
  }
}

interface NativeImageTask {
  url: string;
  scope: string;
  client: BinaryMediaClient;
  generation: number;
  sink: NativeImageBuffer;
  promise: Promise<ImageFetchResult>;
  resolve: (result: ImageFetchResult) => void;
  settled: boolean;
  source?: image.ImageSource;
  releasing?: Promise<void>;
}

// 只返回经原生 MIME / magic / ImageKit 尺寸验证的有限 raster bytes。
// 不缓存 base64，不借浏览器拉图，不替调用者销毁共享的 network client。
export class NativeMediaImageStore {
  private readonly client: () => BinaryMediaClient | undefined;
  private readonly scope: () => string;
  private readonly pending = new Map<string, NativeImageTask>();
  private observedScope: string = '';
  private observedClient?: BinaryMediaClient;
  private generation: number = 0;
  private closed: boolean = false;

  constructor(client: () => BinaryMediaClient | undefined, scope: () => string) {
    this.client = client;
    this.scope = scope;
  }

  // 非 async，保证同 URL 的在途调用得到同一 Promise；拒绝超额任务而不堆积队列。
  load(url: string): Promise<ImageFetchResult> {
    if (this.closed) return Promise.resolve(this.empty());
    const client = this.client();
    const scope = this.scope();
    this.observeContext(client, scope);
    const target = NativeMediaAddress.parse(url, 'image');
    if (!client || !target) return Promise.resolve(this.empty());
    const prior = this.pending.get(target.url);
    if (prior) return prior.promise;
    if (this.pending.size >= IMAGE_PENDING) return Promise.resolve(this.empty());
    let resolve: (result: ImageFetchResult) => void = (): void => {};
    const promise = new Promise<ImageFetchResult>((done): void => { resolve = done; });
    const task: NativeImageTask = { url: target.url, scope, client, generation: this.generation,
      sink: new NativeImageBuffer(), promise, resolve, settled: false };
    this.pending.set(target.url, task);
    this.read(task).then((result: ImageFetchResult): void => {
      this.finish(task, this.current(task) ? result : this.empty());
    }).catch((): void => { this.finish(task, this.empty()); });
    return promise;
  }

  invalidate(): void {
    this.generation++;
    for (const task of this.pending.values()) {
      task.sink.close();
      this.release(task);
      this.finish(task, this.empty());
    }
    this.pending.clear();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.invalidate();
  }

  private observeContext(client: BinaryMediaClient | undefined, scope: string): void {
    if (scope === this.observedScope && client === this.observedClient) return;
    this.observedScope = scope;
    this.observedClient = client;
    this.invalidate();
  }

  private current(task: NativeImageTask): boolean {
    if (this.closed) return false;
    const client = this.client();
    const scope = this.scope();
    this.observeContext(client, scope);
    return !task.settled && this.generation === task.generation &&
      this.pending.get(task.url) === task && client === task.client && scope === task.scope;
  }

  private async read(task: NativeImageTask): Promise<ImageFetchResult> {
    try {
      const result = await task.client.readMedia(task.url, 'image', task.sink);
      if (!this.current(task) || !result.success || !result.data) return this.empty();
      const mime = result.data.contentType;
      const bytes = task.sink.snapshot(result.data.bytes, mime);
      if (!bytes) return this.empty();
      task.source = image.createImageSource(bytes.buffer);
      const info = await task.source.getImageInfo();
      if (!this.current(task)) return this.empty();
      const width = info.size.width;
      const height = info.size.height;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > IMAGE_EDGE || height > IMAGE_EDGE || width * height > IMAGE_PIXELS) return this.empty();
      const base64 = new util.Base64Helper().encodeToStringSync(bytes, util.Type.BASIC);
      return this.current(task) ? { ok: true, base64, contentType: mime } : this.empty();
    } catch (_) {
      return this.empty();
    } finally {
      task.sink.close();
      await this.release(task);
    }
  }

  private release(task: NativeImageTask): Promise<void> {
    if (task.releasing) return task.releasing;
    const source = task.source;
    task.source = undefined;
    if (!source) return Promise.resolve();
    try {
      task.releasing = source.release().catch((): void => {});
    } catch (_) {
      task.releasing = Promise.resolve();
    }
    return task.releasing;
  }

  private finish(task: NativeImageTask, result: ImageFetchResult): void {
    if (task.settled) return;
    task.settled = true;
    if (this.pending.get(task.url) === task) this.pending.delete(task.url);
    task.resolve(result);
  }

  private empty(): ImageFetchResult { return { ok: false, base64: '', contentType: '' }; }
}
