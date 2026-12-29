import { url } from '@kit.ArkTS';

export function systemWebAddress(raw: string): string | undefined {
  const address = raw.trim();
  const authority = address.match(/^https?:\/\/([^/?#]+)/i)?.[1];
  // Reject credentials and ambiguous hosts before the platform parser can normalize them.
  if (!authority || /[%@]/.test(authority) || /[\\\s\u0000-\u001f\u007f]/.test(address)) return undefined;
  try {
    const parsed = url.URL.parseURL(address);
    if (parsed.hostname && !parsed.username && !parsed.password) return address;
  } catch (_) {
    return undefined;
  }
  return undefined;
}
