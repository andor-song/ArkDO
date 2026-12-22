import webview from '@ohos.web.webview';
import { common } from '@kit.AbilityKit';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import { NexusSitePolicy } from './NexusSitePolicy';
import { NexusTorrentFile } from './NexusTorrentFile';
import { Log } from '../../logging/Log';

export interface NexusDownloadEvent {
  state: string;
  progress: number;
  fileName: string;
  filePath: string;
  message: string;
}

interface NexusDownloadTask {
  item: webview.WebDownloadItem;
  fileName: string;
  filePath: string;
}

// Bound to the TangPT controller, so downloads use its document and login session.
export class NexusDownloadSession {
  private static sequence: number = 0;
  private active: boolean = true;
  private attached: boolean = false;
  private tasks: Map<string, NexusDownloadTask> = new Map<string, NexusDownloadTask>();
  private completed: Set<string> = new Set<string>();
  private context: common.UIAbilityContext;
  private controller: webview.WebviewController;
  private onChange: (event: NexusDownloadEvent) => void;

  constructor(context: common.UIAbilityContext, controller: webview.WebviewController,
    onChange: (event: NexusDownloadEvent) => void) {
    this.context = context;
    this.controller = controller;
    this.onChange = onChange;
  }

  attach(): boolean {
    if (this.attached) return true;
    try {
      const delegate: webview.WebDownloadDelegate = new webview.WebDownloadDelegate();
      delegate.onBeforeDownload((item: webview.WebDownloadItem) => this.begin(item));
      delegate.onDownloadUpdated((item: webview.WebDownloadItem) => {
        const task: NexusDownloadTask | undefined = this.tasks.get(item.getGuid());
        if (this.active && task) this.notify('downloading', task, Math.max(0, Math.min(100, item.getPercentComplete())), '正在下载种子');
      });
      delegate.onDownloadFinish((item: webview.WebDownloadItem) => this.finish(item));
      delegate.onDownloadFailed((item: webview.WebDownloadItem) => {
        const task: NexusDownloadTask | undefined = this.tasks.get(item.getGuid());
        if (!task) return;
        this.tasks.delete(item.getGuid());
        this.remove(task.filePath);
        if (this.active) this.notify('failed', task, 0, '下载失败，请检查登录状态、权限或网络');
      });
      this.controller.setDownloadDelegate(delegate);
      this.attached = true;
      return true;
    } catch (_) {
      Log.w('[TangPT] download delegate unavailable');
      return false;
    }
  }

  dispose(): void {
    this.active = false;
    const tasks: NexusDownloadTask[] = Array.from(this.tasks.values());
    this.tasks.clear();
    for (const task of tasks) {
      try { task.item.cancel(); } catch (_) {}
      this.remove(task.filePath);
    }
  }

  async save(filePath: string, fileName: string): Promise<string> {
    if (!this.active || !this.completed.has(filePath)) return 'failed';
    try {
      const options: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
      options.newFileNames = [NexusTorrentFile.fileName(fileName)];
      options.pickerMode = picker.DocumentPickerMode.DEFAULT;
      const uris: string[] = await new picker.DocumentViewPicker(this.context).save(options);
      if (uris.length === 0 || !this.active) return 'cancelled';
      const target: fs.File = await fs.open(uris[0], fs.OpenMode.WRITE_ONLY);
      try { await fs.copyFile(filePath, target.fd); }
      finally { await fs.close(target); }
      return 'saved';
    } catch (_) {
      Log.w('[TangPT] save document did not complete');
      return 'failed';
    }
  }

  private begin(item: webview.WebDownloadItem): void {
    if (!this.active) { try { item.cancel(); } catch (_) {} return; }
    let task: NexusDownloadTask | undefined = undefined;
    try {
      let address: string = '';
      try { address = item.getOriginalUrl(); } catch (_) { address = item.getUrl(); }
      if (!NexusSitePolicy.isDownloadUrl(address)) {
        item.cancel();
        this.notify('failed', undefined, 0, '此下载请在系统浏览器中打开');
        return;
      }
      const directory: string = `${this.context.cacheDir}/tangpt_download`;
      if (!fs.accessSync(directory)) fs.mkdirSync(directory);
      const name: string = NexusTorrentFile.fileName(item.getSuggestedFileName());
      task = { item, fileName: name, filePath: `${directory}/${Date.now()}_${NexusDownloadSession.sequence++}_${name}` };
      this.tasks.set(item.getGuid(), task);
      item.start(task.filePath);
      this.notify('downloading', task, 0, '正在下载种子');
    } catch (_) {
      this.tasks.delete(item.getGuid());
      try { item.cancel(); } catch (_) {}
      if (task) this.remove(task.filePath);
      this.notify('failed', undefined, 0, '无法开始下载，请重试');
    }
  }

  private finish(item: webview.WebDownloadItem): void {
    const task: NexusDownloadTask | undefined = this.tasks.get(item.getGuid());
    if (!this.active || !task) return;
    this.tasks.delete(item.getGuid());
    let file: fs.File | undefined = undefined;
    let valid: boolean = false;
    try {
      if (item.getFullPath() === task.filePath) {
        const stat: fs.Stat = fs.statSync(task.filePath);
        if (stat.isFile() && stat.size > 0 && stat.size <= NexusTorrentFile.MAX_BYTES) {
          file = fs.openSync(task.filePath, fs.OpenMode.READ_ONLY);
          const data: ArrayBuffer = new ArrayBuffer(stat.size);
          valid = fs.readSync(file.fd, data) === stat.size && NexusTorrentFile.isTorrent(new Uint8Array(data));
        }
      }
    } catch (_) { valid = false; }
    finally { if (file) { try { fs.closeSync(file); } catch (_) { valid = false; } } }
    if (!valid) {
      this.remove(task.filePath);
      this.notify('failed', task, 0, '站点未返回有效种子，请在网页中检查登录或下载权限');
      return;
    }
    this.completed.add(task.filePath);
    this.notify('complete', task, 100, '种子下载完成');
  }

  private notify(state: string, task: NexusDownloadTask | undefined, progress: number, message: string): void {
    if (this.active) this.onChange({ state, progress, message, fileName: task?.fileName ?? '', filePath: state === 'complete' ? (task?.filePath ?? '') : '' });
  }

  private remove(path: string): void {
    try { if (fs.accessSync(path)) fs.unlinkSync(path); } catch (_) {}
  }
}
