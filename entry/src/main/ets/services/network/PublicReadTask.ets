import { http } from '@kit.NetworkKit';

// 一个匿名读取拥有一个等待者。SDK 的 destroy/close 不保证结算已返回的 Promise；
// 先唤醒等待者，再释放自己创建的请求。等待共享解析时不取消其他消费者的工作。
export class PublicReadTask {
  private stopped: boolean = false;
  private interrupt?: () => void;
  private request?: http.HttpRequest;

  cancel(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.interrupt?.();
    this.interrupt = undefined;
    const request = this.request;
    this.request = undefined;
    try { request?.destroy(); } catch (_) { /* 清理失败不覆盖已收结果，也不阻断其他请求的释放。 */ }
  }

  async wait<T>(start: () => Promise<T>): Promise<T> {
    if (this.stopped || this.interrupt) throw new Error('读取不可用');
    try {
      return await new Promise<T>((resolve, reject) => {
        this.interrupt = () => reject(new Error('读取已取消'));
        // 同步异常由 Promise 捕获；迟到的 SDK 完成或拒绝不会二次结算。
        start().then(resolve, reject);
      });
    } finally {
      this.interrupt = undefined;
    }
  }

  async fetch(url: string, options: http.HttpRequestOptions): Promise<http.HttpResponse> {
    try {
      return await this.wait<http.HttpResponse>(() => {
        const request = http.createHttp();
        this.request = request;
        request.enableAutoCookie(false);
        return request.request(url, options);
      });
    } finally {
      this.cancel();
    }
  }
}
