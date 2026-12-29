// 只缓存当前页面已校验并裁剪的访客模型。不保存原始响应、搜索词、Cookie 或任意请求地址。
// 每次刷新仍向服务端确认，只有同一来源、同一解析配置的 304 才能复用。离开页面随 reader 释放。
const MAX_AGE_MS: number = 5 * 60 * 1000;
const MAX_SOURCE_CHARS: number = 256 * 1024;

interface PublicSnapshot<T> {
  path: string;
  dns: string;
  etag: string;
  storedAt: number;
  data: T;
}

export function headerValue(headers: Object, name: string): string {
  const values = headers as Record<string, string>;
  for (const key of Object.keys(values)) {
    if (key.toLowerCase() === name) {
      return typeof values[key] === 'string' ? values[key].trim() : '';
    }
  }
  return '';
}

export function mayRetain(headers: Object): boolean {
  const values = headers as Record<string, string>;
  let hasEtag: boolean = false;
  for (const key of Object.keys(values)) {
    const name: string = key.toLowerCase();
    if (name === 'set-cookie') {
      return false;
    }
    const value: string = values[key];
    if (name === 'etag') {
      if (hasEtag || typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) {
        return false;
      }
      hasEtag = true;
    }
    if (name === 'cache-control' && (typeof value !== 'string' || /\b(?:private|no-store)\b/i.test(value))) {
      return false;
    }
    if (name === 'vary' && (typeof value !== 'string' || !value.toLowerCase().split(',').every(
      (field: string): boolean => field.trim() === 'accept' || field.trim() === 'accept-encoding'))) {
      return false;
    }
  }
  return true;
}

export class PublicPageValidator<T> {
  private snapshot?: PublicSnapshot<T>;

  remember(path: string, dns: string, headers: Object, length: number, data: T): void {
    const etag = headerValue(headers, 'etag');
    this.snapshot = undefined;
    // 只允许单个带引号的可打印实体标记，不将任意响应头复制到下一个请求。
    if (length <= MAX_SOURCE_CHARS && /^(?:W\/)?"[!#-~]{1,128}"$/.test(etag) && mayRetain(headers)) {
      this.snapshot = { path, dns, etag, storedAt: Date.now(), data };
    }
  }

  // 取出即失效：拒绝访问、网络失败、取消、非 JSON 响应均不续用旧快照。
  take(path: string, dns: string): PublicSnapshot<T> | undefined {
    const saved = this.snapshot;
    this.snapshot = undefined;
    if (!saved || saved.path !== path || saved.dns !== dns) {
      return undefined;
    }
    return this.fresh(saved) ? saved : undefined;
  }

  private fresh(saved: PublicSnapshot<T>): boolean {
    const age = Date.now() - saved.storedAt;
    return age >= 0 && age < MAX_AGE_MS;
  }

  confirm(saved: PublicSnapshot<T>, headers: Object): boolean {
    const etag = headerValue(headers, 'etag');
    if ((etag && etag !== saved.etag) || !this.fresh(saved) || !mayRetain(headers)) {
      return false;
    }
    this.snapshot = saved;
    return true;
  }
}
