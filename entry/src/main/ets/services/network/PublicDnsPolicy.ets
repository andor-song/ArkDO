export interface StrictDohPolicy {
  endpoint: string;
}

// 空串表示关闭 DoH，字符串端点表示自动模式，undefined 表示配置不可用。
export type PublicDnsPolicy = string | StrictDohPolicy | undefined;

export function validDohEndpoint(endpoint: string): boolean {
  return /^https:\/\/[^/\s@?#\\]+(?:\/[^\s#\\]*)?$/.test(endpoint) &&
    !/[\u0000-\u001f\u007f]/.test(endpoint) && !/[?&]dns=/i.test(endpoint);
}

export function publicDnsKey(dns: PublicDnsPolicy): string | undefined {
  if (dns === '') return '';
  if (typeof dns === 'string') return validDohEndpoint(dns) ? dns : undefined;
  if (dns && typeof dns.endpoint === 'string' && validDohEndpoint(dns.endpoint)) return `strict:${dns.endpoint}`;
  return undefined;
}
