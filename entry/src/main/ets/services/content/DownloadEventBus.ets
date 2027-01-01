import { Log } from '../logging/Log';
const LOG_TAG: string = '[ArkDO][DownloadBus]';

// 一次原生附件下载的结果（完整落盘后派发给页面提示并打开本地文件）。
export interface DownloadResult {
  success: boolean;
  fileName: string;
  filePath: string;
  message: string;
}

export type DownloadResultListener = (result: DownloadResult) => void;

// 原生下载服务经此总线通知根页面；不记录资源地址、文件名或错误正文。
export class DownloadEventBus {
  private static listeners: Map<number, DownloadResultListener> = new Map();
  private static nextListenerId: number = 0;

  static subscribe(listener: DownloadResultListener): () => void {
    const listenerId: number = DownloadEventBus.nextListenerId;
    DownloadEventBus.nextListenerId++;
    DownloadEventBus.listeners.set(listenerId, listener);
    return () => {
      DownloadEventBus.listeners.delete(listenerId);
    };
  }

  static notify(result: DownloadResult): void {
    const snapshot: DownloadResultListener[] = [];
    DownloadEventBus.listeners.forEach((listener: DownloadResultListener) => {
      snapshot.push(listener);
    });
    Log.i(`${LOG_TAG} notify success=${result.success} listeners=${snapshot.length}`);
    for (let index: number = 0; index < snapshot.length; index++) {
      try {
        snapshot[index](result);
      } catch (error) {
        Log.i(`${LOG_TAG} listener failed`);
      }
    }
  }
}
