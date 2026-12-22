// 诊断只保留 HTTP(S) authority 的 host 部分,不记录账号、路径、查询参数或 fragment。
// 不尝试宽松修复非法 URL,避免把路径/用户数据误当域名写入日志。
export function safeWebResourceHost(url: string): string {
  if (/[\\\s]/.test(url)) return '';
  const match: RegExpMatchArray | null = url.match(/^https?:\/\/([^/?#]+)/i);
  if (!match) return '';
  const authority: string = match[1];
  const host: string = authority.substring(authority.lastIndexOf('@') + 1).toLowerCase();
  if (host.length > 260 || !/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:[0-9]{1,5})?$/.test(host)) return '';
  return host;
}

export class WebResourceDiagnostics {
  private source: string;
  private navigation: number = 0;
  private resources: Set<string> = new Set();
  private failures: Set<string> = new Set();

  constructor(source: string) {
    this.source = source;
  }

  beginNavigation(): void {
    this.navigation++;
    this.resources.clear();
    this.failures.clear();
  }

  resource(url: string): string {
    const host: string = safeWebResourceHost(url);
    if (host.length === 0 || this.resources.has(host) || this.resources.size >= 16) return '';
    this.resources.add(host);
    return `[ArkDO][WebResource] source=${this.source} navigation=${this.navigation} host=${host} stage=resource`;
  }

  failure(url: string, mainFrame: boolean, code: number): string {
    const host: string = safeWebResourceHost(url);
    if (host.length === 0) return '';
    const key: string = `${host} mainFrame=${mainFrame} code=${code}`;
    // 独立预算:资源列表再多也不能挤掉首条错误;同一页面的重复错误不刷屏。
    if (this.failures.has(key) || this.failures.size >= 32) return '';
    this.failures.add(key);
    return `[ArkDO][WebResource] source=${this.source} navigation=${this.navigation} host=${key} stage=error`;
  }
}
