import { Log } from '../logging/Log';
import { common } from '@kit.AbilityKit';
import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { ContentImageCache } from '../network/ContentImageCache';

const LOG_TAG: string = '[ArkDO][ImageShare]';
const SHARE_DIR_NAME: string = 'share_images';
const MAX_IMAGE_BYTES: number = 4 * 1024 * 1024;
const MAX_DIR_BYTES: number = 64 * 1024 * 1024;
const SHARE_TTL_MS: number = 5 * 60 * 1000;

// 接收方按 URI 后缀和 UTD 判断类型。上游已验证 MIME、文件头及尺寸，不能信 URL 的扩展名。
const UTD_BY_SUFFIX: Record<string, string> = {
  'png': utd.UniformDataType.PNG,
  'jpg': utd.UniformDataType.JPEG,
  'gif': utd.UniformDataType.GIF,
  'webp': utd.UniformDataType.IMAGE
};

export class ImageShareService {
  // 仅在用户仍在当前预览且身份未变时向系统交付缓存文件，不另行发起网络请求。
  static async share(context: common.UIAbilityContext, url: string, title: string,
    visible: () => boolean = (): boolean => true): Promise<boolean> {
    if (!url) return false;
    let path: string | undefined;
    try {
      const cache = ContentImageCache.getInstance();
      const owns = cache.captureOwner();
      if (!visible() || !owns()) return false;
      const bytes = await cache.shareBytes(url);
      if (!bytes || !visible() || !owns()) return false;
      path = ImageShareService.writeToShareDir(context, bytes);
      if (!path) return false;
      if (visible() && owns() && await ImageShareService.present(context, path, title)) return true;
    } catch (_) {
      Log.i(`${LOG_TAG} image share failed`);
    }
    if (path) ImageShareService.discard(path);
    return false;
  }

  /**
   * 分享纯文本(楼层正文/话题链接等,不进沙箱直接走系统分享面板)。
   * 系统分享对文本 record 直接透传 text 字段,无需落盘,失败码集中在面板拉起阶段。
   */
  static async shareText(context: common.UIAbilityContext, text: string, title: string): Promise<boolean> {
    if (text.trim().length === 0) {
      return false;
    }
    try {
      // SharedRecord 的文本载荷字段是 content(不是 text),utd 用 PLAIN_TEXT 让接收方按纯文本打开。
      const record: systemShare.SharedRecord = {
        utd: utd.UniformDataType.PLAIN_TEXT,
        content: text,
        title: title.length > 0 ? title : undefined
      } as systemShare.SharedRecord;
      const controller: systemShare.ShareController = new systemShare.ShareController(new systemShare.SharedData(record));
      await controller.show(context, {
        selectionMode: systemShare.SelectionMode.SINGLE,
        previewMode: systemShare.SharePreviewMode.DETAIL
      });
      return true;
    } catch (err) {
      const error: BusinessError = err as BusinessError;
      Log.i(`${LOG_TAG} present text panel failed code=${error.code}`);
      return false;
    }
  }

  private static writeToShareDir(context: common.UIAbilityContext, body: ArrayBuffer): string | undefined {
    if (body.byteLength < 12 || body.byteLength > MAX_IMAGE_BYTES) return undefined;
    const first = new Uint8Array(body, 0, 1)[0];
    const suffix = first === 137 ? 'png' : first === 255 ? 'jpg' : first === 71 ? 'gif' : first === 82 ? 'webp' : '';
    if (!suffix) return undefined;
    let file: fs.File | undefined = undefined;
    let path: string = '';
    let opened = false;
    let complete = false;
    try {
      const dir = ImageShareService.prepareDir(context, body.byteLength);
      if (!dir) return undefined;
      path = `${dir}/${util.generateRandomUUID()}.${suffix}`;
      if (fs.accessSync(path)) return undefined;
      file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE);
      opened = true;
      let offset = 0;
      while (offset < body.byteLength) {
        const written = fs.writeSync(file.fd, offset === 0 ? body : body.slice(offset));
        if (!Number.isSafeInteger(written) || written <= 0 || written > body.byteLength - offset) return undefined;
        offset += written;
      }
      fs.fsyncSync(file.fd);
      const finished = file;
      file = undefined;
      fs.closeSync(finished);
      complete = true;
      return path;
    } catch (_) {
      Log.i(`${LOG_TAG} share storage failed`);
      return undefined;
    } finally {
      if (file) {
        try { fs.closeSync(file); } catch (_) { Log.w(`${LOG_TAG} close failed`); }
      }
      if (opened && !complete) ImageShareService.discard(path);
    }
  }

  private static discard(path: string): void {
    try { fs.unlinkSync(path); } catch (_) { Log.w(`${LOG_TAG} share cleanup failed`); }
  }

  private static async present(context: common.UIAbilityContext, path: string, title: string): Promise<boolean> {
    try {
      const record: systemShare.SharedRecord = {
        utd: UTD_BY_SUFFIX[path.substring(path.lastIndexOf('.') + 1)],
        uri: fileUri.getUriFromPath(path),
        title: title
      };
      const controller: systemShare.ShareController = new systemShare.ShareController(new systemShare.SharedData(record));
      await controller.show(context, {
        selectionMode: systemShare.SelectionMode.SINGLE,
        previewMode: systemShare.SharePreviewMode.DETAIL
      });
      return true;
    } catch (err) {
      const error: BusinessError = err as BusinessError;
      Log.i(`${LOG_TAG} present panel failed code=${error.code}`);
      return false;
    }
  }

  // 面板 show 返回时接收方不一定读完。近期文件保留一段时间，超预算不覆盖其他面板的图片。
  private static prepareDir(context: common.UIAbilityContext, bytes: number): string | undefined {
    try {
      const dir = `${context.cacheDir}/${SHARE_DIR_NAME}`;
      if (!fs.accessSync(dir)) fs.mkdirSync(dir);
      let count = 0;
      let total = bytes;
      const cutoff = Date.now() - SHARE_TTL_MS;
      for (const name of fs.listFileSync(dir)) {
        const path = `${dir}/${name}`;
        const stat = fs.statSync(path);
        if (stat.mtime * 1000 < cutoff) {
          ImageShareService.discard(path);
          if (!fs.accessSync(path)) continue;
        }
        total += stat.size;
        count++;
      }
      return total <= MAX_DIR_BYTES && count < 64 ? dir : undefined;
    } catch (_) {
      return undefined;
    }
  }
}
