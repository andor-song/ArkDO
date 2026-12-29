import { LINUX_DO_HOST } from '../../common/constants/AppConstants';

export const PUBLIC_ORIGIN: string = `https://${LINUX_DO_HOST}`;

export function validPublicDns(dns: string): boolean {
  return dns === '' || /^https:\/\/[^/\s@?#]+(?:\/[^\s#]*)?$/.test(dns);
}

// 只接受站点实际使用的图片目录。不要从 lightbox 的 href、外链、附件或重定向推导下载地址。
const UPLOAD: RegExp = /^https:\/\/linux\.do\/uploads\/default\/(?:optimized|original)\/(?:[\w-]+\/){1,6}[\w-]+\.(?:png|jpe?g|webp|gif)$/;
const CDN: RegExp = /^https:\/\/(?:cdn|cdn3|linuxdo-uploads\.s3)\.ldstatic\.com\/(?:optimized|original)\/(?:[\w-]+\/){0,6}[\w-]+\.(?:png|jpe?g|webp|gif)$/;
const AVATAR: RegExp = /^https:\/\/(?:linux\.do|cdn3?\.ldstatic\.com)\/user_avatar\/linux\.do\/[\w-]+\/96\/[\d_]+\.(?:png|jpe?g|webp|gif)$/;
const LETTER: RegExp = /^https:\/\/linux\.do\/letter_avatar_proxy\/v4\/letter\/[\w-]+\/[a-fA-F0-9]{6}\/96\.png$/;

export function publicPhoto(url?: string): string | undefined {
  return url && url.length <= 384 && (UPLOAD.test(url) || CDN.test(url)) ? url : undefined;
}

export function isPublicAvatar(url: string): boolean {
  return url.length <= 384 && (AVATAR.test(url) || LETTER.test(url));
}

export function publicAvatar(template?: string): string | undefined {
  if (typeof template !== 'string' || template.length > 384) return undefined;
  const raw = template.replace('{size}', '96');
  const url = raw.startsWith('//') ? `https:${raw}` : (raw.startsWith('/') ? PUBLIC_ORIGIN + raw : raw);
  return isPublicAvatar(url) ? url : undefined;
}
