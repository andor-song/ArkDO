export interface StrictDohPolicy {
  endpoint: string;
}

// 空串表示关闭 DoH，字符串端点表示自动模式，undefined 表示配置不可用。
export type PublicDnsPolicy = string | StrictDohPolicy | undefined;

function validDohIpv4(address: string): boolean {
  const octets = address.split('.');
  return octets.length === 4 && octets.every((octet: string): boolean =>
    /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

function validDohIpv6(address: string): boolean {
  if (address.length > 45) return false;
  // 末尾的点分 IPv4 占两个 16 位组，仅在计数时替换，不改写请求地址。
  let groups = address;
  if (address.includes('.')) {
    const tail = address.lastIndexOf(':') + 1;
    if (tail === 0 || !validDohIpv4(address.substring(tail))) return false;
    groups = address.substring(0, tail) + '0:0';
  }
  const sides = groups.split('::');
  if (sides.length > 2) return false;
  let count = 0;
  for (const side of sides) {
    if (!side) continue;
    const words = side.split(':');
    if (!words.every((word: string): boolean => /^[0-9a-fA-F]{1,4}$/.test(word))) return false;
    count += words.length;
  }
  // 仅允许一次压缩，且 :: 必须代表至少一个组。
  return sides.length === 2 ? count < 8 : count === 8;
}

function validDohLabel(label: string): boolean {
  if (label.endsWith('-') || !/^[\p{L}\p{Nd}][\p{L}\p{Nd}\p{M}·-]{0,62}$/u.test(label)) return false;
  // 非 ASCII 标签的第 3、4 个码点不能同时为连字符；保留纯 ASCII 的 A-label 等域名。
  if (/^..--/u.test(label) && /[^\x00-\x7f]/.test(label)) return false;
  // RFC 5892 A.3：每个 U+00B7 都必须夹在两个小写 l 之间。
  for (let i = label.indexOf('·'); i >= 0; i = label.indexOf('·', i + 1)) {
    if (label.charAt(i - 1) !== 'l' || label.charAt(i + 1) !== 'l') return false;
  }
  return true;
}

export function validDohEndpoint(endpoint: string): boolean {
  const match = endpoint.match(/^https:\/\/(\[[0-9a-fA-F:.]+\]|[^\s:/?#@\\\[\]]+)(?::(\d+))?(?:\/[^\s#\\]*)?$/);
  if (!match || /[\u0000-\u001f\u007f]/.test(endpoint) || /[?&]dns=/i.test(endpoint)) return false;
  const port = Number(match[2] ?? '443');
  if (port < 1 || port > 65535) return false;
  const host = match[1];
  if (host.startsWith('[')) return validDohIpv6(host.slice(1, -1));
  // 先分离端口和路径，再解码主机名做校验；策略和键保留用户保存的原始 URL。
  let name: string;
  try {
    name = decodeURIComponent(host).replace(/[\u3002\uFF0E\uFF61]/g, '.');
  } catch (_) {
    return false;
  }
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (name.length > 253) return false;
  // 仅对纯数字点分地址折叠全角数字，不能绕过 IPv4 八位组校验。
  if (/^[\d.\uFF10-\uFF19]+$/.test(name)) {
    const address = name.replace(/[\uFF10-\uFF19]/g, (digit: string): string => String(digit.charCodeAt(0) - 0xFF10));
    return validDohIpv4(address);
  }
  return name.split('.').every(validDohLabel);
}

export function publicDnsKey(dns: PublicDnsPolicy): string | undefined {
  if (dns === '') return '';
  if (typeof dns === 'string') return validDohEndpoint(dns) ? dns : undefined;
  if (dns && typeof dns.endpoint === 'string' && validDohEndpoint(dns.endpoint)) return `strict:${dns.endpoint}`;
  return undefined;
}
