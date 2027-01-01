// 播放器只消费受控下载器已提交的本地文件，绝不自行发起网络请求。
export class MediaSource {
  static readonly STORAGE: string = '文件保存失败，请检查存储空间';
  static readonly CACHE_READ: string = '无法读取媒体缓存，请稍后重试';
  static readonly CACHE_FULL: string = '媒体缓存已满，请重启应用后重试';
  static readonly BUSY: string = '正在下载其他文件，请稍后重试';
  static readonly DNS: string = '域名解析失败，请检查 DoH 设置';
  static readonly VERIFY: string = '请先完成站点验证，再重试';

  // 只显示应用内定义的提示，文件路径、请求地址及 SDK 异常均不进入界面。
  static failureHint(error: Object, fallback: string): string {
    const message = (error as Error)?.message;
    for (const hint of [MediaSource.STORAGE, MediaSource.CACHE_READ, MediaSource.CACHE_FULL,
      MediaSource.BUSY, MediaSource.DNS, MediaSource.VERIFY]) {
      if (message === hint) return hint;
    }
    return fallback;
  }

  static isLocalFile(path: string): boolean {
    if (path.length < 2 || path.length > 4096 || !path.startsWith('/') ||
      path.startsWith('//') || path.endsWith('/') || /[\\:?#\u0000-\u001f\u007f]/.test(path)) {
      return false;
    }
    return !path.split('/').some((part: string) => part === '.' || part === '..');
  }
}
