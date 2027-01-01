import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BinaryMediaClient, BinaryMediaSink } from '../network/BinaryMediaClient';
import { NativeMediaAddress } from '../network/NativeMediaAddress';
import { MediaSource } from './MediaSource';

const FILE_LIMIT: number = 256 * 1024 * 1024;
const MEDIA_DISK_LIMIT: number = 512 * 1024 * 1024;
const MEDIA_FILE_LIMIT: number = 16;

// RCP destination 的同步 sink：每跳先截断暂存文件，成功前绝不发布路径。
// 不接受异步 write；短写在本次回调内完成，不累积整个附件到内存。
class NativeFileSink implements BinaryMediaSink {
  bytes: number = 0;
  // 传输层可能把同步写入异常转成普通网络失败，保留本次写入的本地原因。
  failure: string = '';
  private file?: fs.File;
  private done: boolean = false;
  private closeUncertain: boolean = false;
  private readonly path: string;
  private readonly current: () => boolean;
  private readonly reserve: (bytes: number) => string;
  private readonly cleanupFailed: () => void;

  constructor(path: string, current: () => boolean, reserve: (bytes: number) => string, cleanupFailed: () => void) {
    this.path = path;
    this.current = current;
    this.reserve = reserve;
    this.cleanupFailed = cleanupFailed;
  }

  reset(): void {
    this.check();
    this.close();
    // 只有成功截断后才能退还上一跳的磁盘占用；close/open 失败仍须保留计费。
    try {
      this.file = fs.openSync(this.path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    } catch (_) {
      throw this.storageError();
    }
    this.reserve(-this.bytes);
    this.bytes = 0;
  }

  write(data: ArrayBuffer): void {
    this.check();
    const length = data.byteLength;
    if (!this.file || length <= 0 || this.bytes + length > FILE_LIMIT) throw new Error('媒体文件大小无效');
    const error = this.reserve(length);
    if (error) {
      this.failure = error;
      throw new Error(this.failure);
    }
    this.bytes += length;
    let offset = 0;
    try {
      while (offset < length) {
        const written = fs.writeSync(this.file.fd, offset === 0 ? data : data.slice(offset));
        if (!Number.isInteger(written) || written <= 0 || written > length - offset) throw new Error('媒体文件写入失败');
        offset += written;
      }
    } catch (_) {
      throw this.storageError();
    }
  }

  commit(path: string): void {
    this.check();
    if (!this.file || this.bytes <= 0) throw new Error('媒体文件为空');
    try { fs.fsyncSync(this.file.fd); } catch (_) { throw this.storageError(); }
    this.close();
    this.check();
    try { fs.renameSync(this.path, path); } catch (_) { throw this.storageError(); }
    this.done = true;
  }

  abort(): void {
    if (this.done) return;
    this.done = true;
    try { this.close(); } catch (_) {}
    try { if (fs.accessSync(this.path)) fs.unlinkSync(this.path); } catch (_) {
      // 未确认删除时不退还字节，并通知 Store 阻止继续累积未计数的残留文件。
      this.cleanupFailed();
      return;
    }
    // unlink 成功也不能证明失败 close 遗留的描述符已释放存储。
    if (this.closeUncertain) return;
    this.reserve(-this.bytes);
    this.bytes = 0;
  }

  private close(): void {
    const file = this.file;
    this.file = undefined;
    if (!file) return;
    try { fs.closeSync(file); } catch (error) {
      // close 可能已经释放 fd，不能盲目重试；跨 reset/commit/abort 保留不确定状态。
      this.closeUncertain = true;
      this.cleanupFailed();
      throw this.storageError();
    }
  }

  private storageError(): Error {
    this.failure = MediaSource.STORAGE;
    return new Error(this.failure);
  }

  private check(): void {
    if (this.done || this.closeUncertain || !this.current()) throw new Error('媒体下载所属会话已变化');
  }
}

class NativeStoredFileTask {
  readonly promise: Promise<string>;
  readonly sink: NativeFileSink;
  readonly attachment: boolean;
  resolve: (path: string) => void = (): void => {};
  reject: (error: Error) => void = (): void => {};

  constructor(sink: NativeFileSink, attachment: boolean) {
    this.sink = sink;
    this.attachment = attachment;
    this.promise = new Promise<string>((resolve, reject): void => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  cancel(): void {
    this.sink.abort();
    this.reject(new Error('媒体下载所属会话已变化'));
  }
}

// 只存原生客户端已验证的论坛媒体。账号/DoH/授权变化时调用 invalidate；
// 已交给播放器的完整文件不抢删，冷启动统一清 media_cache，用户 download 永不随缓存清理。
export class NativeMediaFileStore {
  private readonly filesDir: string;
  private readonly client: () => BinaryMediaClient | undefined;
  private readonly scope: () => string;
  private observedScope: string = '';
  private observedClient?: BinaryMediaClient;
  private generation: number = 0;
  private closed: boolean = false;
  private readonly inflight = new Map<string, NativeStoredFileTask>();
  private readonly cache = new Map<string, string>();
  private measured: boolean = false;
  private retainedBytes: number = 0;
  // 仅记录已提交文件的路径与大小。切换账号只清 URL 映射，不能少算仍在播放的旧文件。
  private readonly retained = new Map<string, number>();
  private mediaCleanupFailed: boolean = false;

  constructor(filesDir: string, client: () => BinaryMediaClient | undefined, scope: () => string) {
    this.filesDir = filesDir;
    this.client = client;
    this.scope = scope;
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.invalidate();
  }

  invalidate(): void {
    this.generation++;
    for (const task of this.inflight.values()) task.cancel();
    this.inflight.clear();
    this.cache.clear();
    this.observedScope = this.scope();
    this.observedClient = this.client();
  }

  save(url: string, attachment: boolean = false): Promise<string> {
    const address = NativeMediaAddress.parse(url);
    const client = this.client();
    if (!this.closed && (this.observedScope !== this.scope() || this.observedClient !== client)) this.invalidate();
    if (this.closed || !client || !address) return Promise.reject(new Error('原生媒体下载尚未就绪或地址无效'));
    const key = (attachment ? 'attachment:' : 'media:') + address.url;
    const cached = this.cache.get(key);
    if (cached) {
      try {
        if (fs.accessSync(cached)) return Promise.resolve(cached);
      } catch (_) {
        return Promise.reject(new Error(MediaSource.CACHE_READ));
      }
      this.forgetMissing(cached);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending.promise;
    if (this.inflight.size >= 3) return Promise.reject(new Error(MediaSource.BUSY));
    try {
      const dir = `${this.filesDir}/${attachment ? 'download' : 'media_cache'}`;
      if (!fs.accessSync(dir)) fs.mkdirSync(dir);
      if (!attachment) {
        if (!this.measure(dir)) return Promise.reject(new Error(MediaSource.CACHE_READ));
        // 清理失败锁存到此 Store 生命周期结束；invalidate/换客户端不能假装回收了空间。
        if (this.mediaCleanupFailed) return Promise.reject(new Error(MediaSource.STORAGE));
        let pendingMedia = 0;
        for (const active of this.inflight.values()) {
          if (!active.attachment) pendingMedia++;
        }
        const error = this.checkCapacity(1, pendingMedia + 1);
        if (error) return Promise.reject(new Error(error));
      }
      const id = util.generateRandomUUID().replace(/-/g, '').toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('媒体文件名生成失败');
      const extension = address.url.split('?')[0].match(/\.([a-zA-Z0-9]{1,10})$/)?.[1].toLowerCase() ?? 'bin';
      const path = `${dir}/native_${id}.${extension}`;
      if (fs.accessSync(path) || fs.accessSync(path + '.part')) throw new Error('媒体文件名冲突');
      const generation = this.generation;
      const scope = this.observedScope;
      const current = (): boolean => !this.closed && this.generation === generation && this.scope() === scope &&
        this.client() === client && this.inflight.get(key) === task;
      const sink = new NativeFileSink(path + '.part', current, (bytes: number): string => {
        if (attachment) return '';
        if (bytes > 0) {
          const error = this.checkCapacity(bytes, 0);
          if (error) return error;
        }
        this.retainedBytes += bytes;
        return '';
      }, (): void => {
        if (!attachment) this.mediaCleanupFailed = true;
      });
      const task = new NativeStoredFileTask(sink, attachment);
      this.inflight.set(key, task);
      this.run(task, client, address.url, key, path, current);
      return task.promise;
    } catch (_) {
      return Promise.reject(new Error(MediaSource.STORAGE));
    }
  }

  private async run(task: NativeStoredFileTask, client: BinaryMediaClient, url: string, key: string, path: string,
    current: () => boolean): Promise<void> {
    let reason = '原生媒体下载失败，请检查会话或网络后手动重试';
    try {
      const result = await client.readMedia(url, 'file', task.sink);
      if (!current() || !result.success || !result.data || result.data.bytes !== task.sink.bytes) {
        if (result.error?.requiresChallenge) reason = MediaSource.VERIFY;
        else if (result.error?.suggestNetworkSettings) reason = MediaSource.DNS;
        throw new Error('原生媒体未完整下载');
      }
      task.sink.commit(path);
      if (!task.attachment) {
        this.cache.set(key, path);
        this.retained.set(path, task.sink.bytes);
      }
      task.resolve(path);
    } catch (_) {
      task.reject(new Error(task.sink.failure || reason));
    } finally {
      task.sink.abort();
      if (this.inflight.get(key) === task) this.inflight.delete(key);
    }
  }

  private forgetMissing(path: string): void {
    for (const key of this.cache.keys()) {
      if (this.cache.get(key) === path) this.cache.delete(key);
    }
    this.retainedBytes -= this.retained.get(path) ?? 0;
    this.retained.delete(path);
  }

  // 仅在额度耗尽时复核。临时文件可能还在写，不能重扫目录覆盖其预留字节。
  private checkCapacity(bytes: number, slots: number): string {
    if (this.retainedBytes + bytes <= MEDIA_DISK_LIMIT && this.retained.size + slots <= MEDIA_FILE_LIMIT) return '';
    try {
      for (const path of this.retained.keys()) {
        if (!fs.accessSync(path)) this.forgetMissing(path);
      }
    } catch (_) {
      return MediaSource.CACHE_READ;
    }
    return this.retainedBytes + bytes > MEDIA_DISK_LIMIT || this.retained.size + slots > MEDIA_FILE_LIMIT ?
      MediaSource.CACHE_FULL : '';
  }

  private measure(dir: string): boolean {
    if (this.measured) return true;
    let bytes = 0;
    try {
      const names = fs.listFileSync(dir);
      // 不删除可能正在播放的文件；遗留目录异常时保守拒绝新增缓存。
      if (names.length > 256) return false;
      this.retained.clear();
      for (const name of names) {
        if (!/^[\w.-]+$/.test(name) || name === '.' || name === '..') return false;
        const path = `${dir}/${name}`;
        const size = fs.statSync(path).size;
        if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(bytes + size)) return false;
        bytes += size;
        this.retained.set(path, size);
      }
    } catch (_) {
      return false;
    }
    this.retainedBytes = bytes;
    this.measured = true;
    return true;
  }
}
