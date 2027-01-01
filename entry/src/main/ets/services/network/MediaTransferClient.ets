import { image } from '@kit.ImageKit';
import { JsonNetworkClient, JsonRequestOptions, NetworkResult } from './NetworkTypes';
import { BinaryMediaClient } from './BinaryMediaClient';

export interface ImageFetchResult {
  ok: boolean;
  base64: string;
  contentType: string;
}

export interface PublicImageSource {
  load(url: string): Promise<image.PixelMap | undefined>;
  shareBytes(url: string): Promise<ArrayBuffer | undefined>;
}

export interface ForumImageClient {
  // 当前图片缓存与任务的归属。不含任何凭据；账号、站点或传输切换后必须变化。
  mediaScope(): string;
  publicImages(): PublicImageSource | undefined;
  getImageBase64(url: string): Promise<ImageFetchResult>;
}

export interface MediaUploadClient {
  // multipart POST /uploads.json，返回 JSON 文本。传输层只提交一次。
  uploadImage(base64: string, fileName: string, mimeType: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>>;
}

// 编辑器同时依赖站点设置、短链查询和 multipart 上传，无需下载委托或实时通道。
export interface ComposerClient extends JsonNetworkClient, MediaUploadClient {
}

// 只报告已验证账号权限的存活性；有效 Cookie 轮换不撤销，终止时同步通知消费者。
export interface NativeAccountAuthority {
  readonly owns: () => boolean;
  readonly subscribeRevoked: (listener: () => void) => (() => void);
}

// 账号原生通道的完整能力；媒体读取不能退回浏览器脚本或下载委托。
export interface NativeForumAccountClient extends ComposerClient, BinaryMediaClient {
  cancelMediaReads(): void;
  captureAuthority(): NativeAccountAuthority;
}

export interface MediaTransferClient extends ForumImageClient, MediaUploadClient {
  downloadMedia(url: string): Promise<string>;
  startDownload(url: string): boolean;
}
