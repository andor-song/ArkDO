import { PublicImageLoader } from '../topic/PublicImageLoader';
import { NetworkResult } from './NetworkTypes';
import { PublicJsonRequest, stopped } from './PublicJsonRequest';

// 不实现 JsonNetworkClient 的写方法。仅在当前主窗口的匿名阶段持有，不与账号共享请求或图片。
export class NativeForumClient {
  readonly images: PublicImageLoader;
  private dns: () => string | undefined;
  private closed: boolean = false;
  private requests = new Set<PublicJsonRequest>();
  private pending = new Map<string, Promise<NetworkResult<string>>>();

  constructor(dns: () => string | undefined) {
    this.dns = dns;
    this.images = new PublicImageLoader(dns);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.requests.forEach((request: PublicJsonRequest) => request.cancel());
    this.requests.clear();
    this.pending.clear();
    this.images.dispose();
  }

  async getJson(path: string, epoch: number = 0, session: number = 0): Promise<NetworkResult<string>> {
    if (this.closed) return stopped<string>('请求已取消。');
    const key = `${epoch}:${session}\n${this.dns()}\n${path}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.requests.size >= 12) return stopped<string>('正在加载其他内容，请稍后重试。');
    const request = new PublicJsonRequest(this.dns);
    this.requests.add(request);
    try {
      const task = request.read<string>(path, (body: string): string | undefined => {
        // 用户动态等少数端点返回数组。领域对象的具体字段由各业务 Service 校验。
        const value = JSON.parse(body) as Record<string, Object>;
        return value && typeof value === 'object' && value['errors'] === undefined ? body : undefined;
      });
      this.pending.set(key, task);
      const result = await task;
      return this.closed ? stopped<string>('请求已取消。') : result;
    } finally {
      this.requests.delete(request);
      this.pending.delete(key);
    }
  }
}
