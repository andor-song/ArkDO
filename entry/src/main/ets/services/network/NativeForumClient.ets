import { PublicImageLoader } from '../topic/PublicImageLoader';
import { NetworkResult } from './NetworkTypes';
import { PublicJsonRequest, stopped } from './PublicJsonRequest';
import { DohResolver } from './DohResolver';
import { PublicDnsPolicy, publicDnsKey } from './PublicDnsPolicy';
import { BinaryMediaClient, BinaryMediaKind, BinaryMediaResponse, BinaryMediaSink } from './BinaryMediaClient';
import { NativeMediaRcpPort } from './NativeMediaRcpPort';
import { NativeClearanceContext } from './NativeClearanceContext';

type GuestReader = (result: NetworkResult<string>) => void;

interface GuestTransfer {
  request: PublicJsonRequest;
  readers: Set<GuestReader>;
}

// 不实现 JsonNetworkClient 的写方法。仅在当前主窗口的匿名阶段持有，不与账号共享请求或图片。
export class NativeForumClient implements BinaryMediaClient {
  readonly images: PublicImageLoader;
  private dns: () => PublicDnsPolicy;
  private resolver = new DohResolver();
  private closed: boolean = false;
  private media?: NativeMediaRcpPort;
  private pending = new Map<string, GuestTransfer>();
  private pendingGeneration: number = NativeClearanceContext.generation();

  constructor(dns: () => PublicDnsPolicy) {
    this.dns = dns;
    this.images = new PublicImageLoader(dns, this.resolver);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPendingReads();
    this.images.dispose();
    this.media?.dispose();
    this.resolver.dispose();
  }

  private cancelPendingReads(): void {
    this.pending.forEach((transfer: GuestTransfer) => transfer.request.cancel());
    this.pending.clear();
  }

  cancelMediaReads(): void {
    this.media?.cancelPending();
  }

  // 访客媒体仍走受控二进制通道，永不附带论坛 Cookie 或 API Key。
  readMedia(url: string, kind: BinaryMediaKind, sink: BinaryMediaSink): Promise<NetworkResult<BinaryMediaResponse>> {
    if (this.closed) return Promise.resolve(stopped<BinaryMediaResponse>('请求已取消。'));
    if (!this.media) {
      this.media = new NativeMediaRcpPort(this.dns, (): boolean => !this.closed,
        (): Record<string, string> => ({}), (): number => 0, (): void => {});
    }
    return this.media.readMedia(url, kind, sink);
  }

  async getJson(path: string, epoch: number = 0, session: number = 0,
    scope?: Set<() => void>): Promise<NetworkResult<string>> {
    if (this.closed) return stopped<string>('请求已取消。');
    // 验证完成或切网后，旧读取已失效。先释放全部旧名额，再合并同一代次的请求。
    const generation = NativeClearanceContext.generation();
    if (generation !== this.pendingGeneration) {
      this.cancelPendingReads();
      this.pendingGeneration = generation;
    }
    const key = `${epoch}:${session}\n${publicDnsKey(this.dns())}\n${path}`;
    const existing = this.pending.get(key);
    if (existing) return this.subscribe(key, existing, scope);
    if (this.pending.size >= 12) return stopped<string>('正在加载其他内容，请稍后重试。');
    const transfer: GuestTransfer = {
      request: new PublicJsonRequest(this.dns, this.resolver), readers: new Set<GuestReader>()
    };
    this.pending.set(key, transfer);
    const result = this.subscribe(key, transfer, scope);
    this.read(path, key, transfer);
    return result;
  }

  // 同一 GET 可以服务多个窗口。只撤回离开的读者，最后一位离开时同步腾出名额，
  // 不让立即重新打开的页面加入一个已经取消、但 SDK 还没有回调的旧请求。
  private subscribe(key: string, transfer: GuestTransfer, scope?: Set<() => void>): Promise<NetworkResult<string>> {
    return new Promise<NetworkResult<string>>((resolve) => {
      const cancel = (): void => {
        if (!transfer.readers.delete(finish)) return;
        finish(stopped<string>('请求已取消。'));
        if (transfer.readers.size === 0 && this.pending.get(key) === transfer) {
          this.pending.delete(key);
          transfer.request.cancel();
        }
      };
      const finish = (result: NetworkResult<string>): void => {
        scope?.delete(cancel);
        resolve(result);
      };
      transfer.readers.add(finish);
      scope?.add(cancel);
    });
  }

  private async read(path: string, key: string, transfer: GuestTransfer): Promise<void> {
    let result: NetworkResult<string>;
    try {
      result = await transfer.request.read<string>(path, (body: string): string | undefined => {
        // 用户动态等少数端点返回数组。领域对象的具体字段由各业务 Service 校验。
        const value = JSON.parse(body) as Record<string, Object>;
        return value && typeof value === 'object' && value['errors'] === undefined ? body : undefined;
      });
    } catch (_) {
      result = stopped<string>('公开阅读暂不可用。');
    }
    const current = this.pending.get(key) === transfer;
    if (current) this.pending.delete(key);
    if (!current || this.closed || this.pendingGeneration !== NativeClearanceContext.generation()) {
      result = stopped<string>('请求已取消。');
    }
    transfer.readers.forEach((finish: GuestReader): void => finish(result));
    transfer.readers.clear();
  }
}
