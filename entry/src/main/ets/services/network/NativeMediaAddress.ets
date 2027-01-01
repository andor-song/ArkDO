import { nativeRelativePath } from './NativeRcpTransport';

// 上传件与头像的独立只读能力。不能借二进制接口访问任意论坛 API 或任意外站。
export class NativeMediaAddress {
  readonly url: string;
  readonly host: string;
  readonly forum: boolean;

  private constructor(url: string, host: string) {
    this.url = url;
    this.host = host;
    this.forum = host === 'linux.do';
  }

  static parse(input: string | undefined, kind: 'image' | 'file' = 'file'): NativeMediaAddress | undefined {
    if (typeof input !== 'string' || !input || input.length > 4096) return undefined;
    const absolute = input.startsWith('/') && !input.startsWith('//') ? 'https://linux.do' + input : input;
    const match = absolute.match(/^https:\/\/(linux\.do|cdn\.ldstatic\.com|cdn3\.ldstatic\.com|linuxdo-uploads\.s3\.ldstatic\.com)(\/.*)$/);
    if (!match || !nativeRelativePath(match[2])) return undefined;
    const path = match[2].split('?')[0];
    const forum = match[1] === 'linux.do';
    const upload = forum ? /^\/uploads\/(?:default\/(?:original|optimized)\/(?:[\w-]+\/){1,8}[\w.%+-]+|short-url\/[\w-]+\.[a-zA-Z0-9.]{1,20})$/ :
      /^\/(?:original|optimized)\/(?:[\w-]+\/){0,8}[\w.%+-]+$/;
    const avatar = forum && (/^\/user_avatar\/linux\.do\/[\w.-]+\/\d{1,4}\/[\w.-]+\.(?:png|jpe?g|gif|webp)$/.test(path) ||
      /^\/letter_avatar_proxy\/v4\/letter\/[\w-]+\/[a-fA-F0-9]{6}\/\d{1,4}\.png$/.test(path));
    const cdnAvatar = !forum && /^\/user_avatar\/linux\.do\/[\w.-]+\/\d{1,4}\/[\w.-]+\.(?:png|jpe?g|gif|webp)$/.test(path);
    // 只有表情目录的固定栅格资源与数字版本参数可读，不能把整棵静态目录开放给下载器。
    const emoji = kind === 'image' && (forum || match[1] === 'cdn.ldstatic.com') &&
      /^\/images\/emoji\/(?:[\w-]+\/)?[\w+-]+\.(?:png|gif|webp)(?:\?v=\d{1,8})?$/.test(match[2]);
    if (!upload.test(path) && !avatar && !cdnAvatar && !emoji) return undefined;
    return new NativeMediaAddress(absolute, match[1]);
  }
}
