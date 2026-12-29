import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

// 旧日志可能包含响应正文，新摘要使用独立文件名。只允许当前进程主动开启记录。
const HILOG_DOMAIN: number = 0x0000;
const LOG_DIR_NAME: string = 'app_logs';
const CURRENT_FILE_NAME: string = 'summary.log';
const EXPORT_FILE_NAME: string = 'summary-export.txt';
// 单文件封顶 1MB,归档保留 9 个(current + 9 = 10 份),总占用 ≤10MB。
const MAX_FILE_BYTES: number = 1 * 1024 * 1024;
const MAX_ARCHIVE_FILES: number = 9;
// 攒够 64KB 或每 5 秒刷盘一次:批量写避免高峰期(列表刷新)频繁同步 IO 卡主线程。
const FLUSH_INTERVAL_MS: number = 5000;
const FLUSH_SIZE_THRESHOLD: number = 64 * 1024;
const COPY_BUFFER_BYTES: number = 256 * 1024;
export class FileLogger {
  private static logDir: string = '';
  private static initialized: boolean = false;
  private static enabled: boolean = false;
  private static buffer: string[] = [];
  private static bufferBytes: number = 0;
  private static currentFileBytes: number = 0;
  private static flushTimer: number = -1;

  // 仅初始化目录和文件大小；不读取旧版日志开关。
  static init(context: common.Context): void {
    if (FileLogger.initialized) {
      return;
    }
    try {
      FileLogger.logDir = `${context.filesDir}/${LOG_DIR_NAME}`;
      if (!fs.accessSync(FileLogger.logDir)) {
        fs.mkdirSync(FileLogger.logDir);
      }
      const currentPath: string = FileLogger.currentFilePath();
      if (fs.accessSync(currentPath)) {
        FileLogger.currentFileBytes = fs.statSync(currentPath).size;
      }
      FileLogger.initialized = true;
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'init failed');
    }
  }

  static append(level: string, message: string): void {
    if (!FileLogger.enabled || !FileLogger.initialized) {
      return;
    }
    const line: string = `${FileLogger.timestamp()} ${level} ${message}\n`;
    FileLogger.buffer.push(line);
    FileLogger.bufferBytes += FileLogger.utf8Length(line);
    if (FileLogger.bufferBytes >= FLUSH_SIZE_THRESHOLD) {
      FileLogger.flush();
    } else {
      FileLogger.ensureFlushTimer();
    }
  }

  // 同步写盘(单线程,写入本身很快;批量后每次数据量可控)。退后台/崩溃/导出前强制调用。
  static flush(): void {
    FileLogger.clearFlushTimer();
    if (!FileLogger.initialized || FileLogger.buffer.length === 0) {
      return;
    }
    const chunk: string = FileLogger.buffer.join('');
    const chunkBytes: number = FileLogger.bufferBytes;
    FileLogger.buffer = [];
    FileLogger.bufferBytes = 0;
    try {
      if (FileLogger.currentFileBytes + chunkBytes > MAX_FILE_BYTES) {
        FileLogger.rotate();
        FileLogger.currentFileBytes = 0;
      }
      const file: fs.File = fs.openSync(FileLogger.currentFilePath(),
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.APPEND);
      try {
        FileLogger.currentFileBytes += fs.writeSync(file.fd, chunk);
      } finally {
        fs.closeSync(file);
      }
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'flush failed');
    }
  }

  /**
   * 取最近 maxLines 行日志(含尚未落盘的缓冲)。供「网络快照」这类一键诊断把现场一起带走。
   * 当前文件 ≤1MB,整读再做切片足够快,不为它单开环形读取。
   */
  static tailLines(maxLines: number): string[] {
    if (!FileLogger.initialized || maxLines <= 0) return [];
    const lines: string[] = [];
    try {
      const path: string = FileLogger.currentFilePath();
      if (path.length > 0 && fs.accessSync(path)) {
        const text: string = fs.readTextSync(path);
        const fileLines: string[] = text.split('\n');
        for (let index: number = 0; index < fileLines.length; index++) {
          if (fileLines[index].length > 0) {
            lines.push(fileLines[index]);
          }
        }
      }
    } catch (error) {
      // 读不到就当没有:诊断信息本身不该抛
    }
    for (let index: number = 0; index < FileLogger.buffer.length; index++) {
      lines.push(FileLogger.buffer[index]);
    }
    return lines.length <= maxLines ? lines : lines.slice(lines.length - maxLines);
  }

  static exportToFile(): string {
    FileLogger.flush();
    if (!FileLogger.initialized || FileLogger.getTotalSizeBytes() === 0) {
      return '';
    }
    const exportPath: string = `${FileLogger.logDir}/${EXPORT_FILE_NAME}`;
    try {
      const out: fs.File = fs.openSync(exportPath,
        fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        for (let index: number = MAX_ARCHIVE_FILES; index >= 1; index--) {
          FileLogger.appendFileTo(out.fd, FileLogger.archivePath(index));
        }
        FileLogger.appendFileTo(out.fd, FileLogger.currentFilePath());
      } finally {
        fs.closeSync(out);
      }
      return exportPath;
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'export failed');
      return '';
    }
  }

  static clear(): boolean {
    FileLogger.buffer = [];
    FileLogger.bufferBytes = 0;
    FileLogger.clearFlushTimer();
    if (!FileLogger.initialized) return false;
    const dir: string = FileLogger.logDir;
    let removed: boolean = FileLogger.unlinkIfExists(FileLogger.currentFilePath());
    if (removed) FileLogger.currentFileBytes = 0;
    // 清空时也处理旧版文件，但不读取旧版内容。
    const paths: string[] = [`${dir}/${EXPORT_FILE_NAME}`, `${dir}/arkdo.log`, `${dir}/arkdo-log-export.txt`];
    for (let index: number = 1; index <= MAX_ARCHIVE_FILES; index++) {
      paths.push(FileLogger.archivePath(index), `${dir}/arkdo.${index}.log`);
    }
    for (const path of paths) {
      if (!FileLogger.unlinkIfExists(path)) removed = false;
    }
    return removed;
  }

  static getTotalSizeBytes(): number {
    let total: number = FileLogger.bufferBytes;
    if (!FileLogger.initialized) {
      return total;
    }
    try {
      const current: string = FileLogger.currentFilePath();
      if (fs.accessSync(current)) {
        total += fs.statSync(current).size;
      }
      for (let index: number = 1; index <= MAX_ARCHIVE_FILES; index++) {
        const archive: string = FileLogger.archivePath(index);
        if (fs.accessSync(archive)) {
          total += fs.statSync(archive).size;
        }
      }
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'size failed');
    }
    return total;
  }

  static isEnabled(): boolean {
    return FileLogger.enabled;
  }

  static setEnabled(value: boolean): void {
    FileLogger.enabled = value && FileLogger.initialized;
    if (!FileLogger.enabled) FileLogger.flush();
  }

  private static rotate(): void {
    try {
      FileLogger.unlinkIfExists(FileLogger.archivePath(MAX_ARCHIVE_FILES));
      for (let index: number = MAX_ARCHIVE_FILES - 1; index >= 1; index--) {
        const from: string = FileLogger.archivePath(index);
        if (fs.accessSync(from)) {
          fs.renameSync(from, FileLogger.archivePath(index + 1));
        }
      }
      const current: string = FileLogger.currentFilePath();
      if (fs.accessSync(current)) {
        fs.renameSync(current, FileLogger.archivePath(1));
      }
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'rotate failed');
    }
  }

  // 单份日志读失败不该毁掉整次导出:记一条错误后跳过它,继续拼下一份。
  // 缺一段日志远好过一份都拿不到——导出本就是出问题时才用的,这时候更不能因为某个归档损坏就交白卷。
  // src 提到 try 外声明、进 try 内打开,是为了让 finally 在「开都没开成」时不去关一个 undefined。
  private static appendFileTo(destFd: number, sourcePath: string): void {
    let src: fs.File | undefined = undefined;
    try {
      if (!fs.accessSync(sourcePath)) {
        return;
      }
      src = fs.openSync(sourcePath, fs.OpenMode.READ_ONLY);
      const size: number = fs.statSync(src.fd).size;
      const arrayBuffer: ArrayBuffer = new ArrayBuffer(COPY_BUFFER_BYTES);
      let offset: number = 0;
      while (offset < size) {
        const length: number = Math.min(COPY_BUFFER_BYTES, size - offset);
        const readLen: number = fs.readSync(src.fd, arrayBuffer, { offset: offset, length: length });
        if (readLen <= 0) {
          break;
        }
        fs.writeSync(destFd, arrayBuffer.slice(0, readLen));
        offset += readLen;
      }
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'append');
    } finally {
      // close 单独兜一层:finally 里抛出的异常不会被上面那个 catch 接住,会顶替掉正常返回往外冒。
      // 关不掉也没什么可做的——内容已经拼完,句柄最终由进程退出回收,记一条日志即可。
      if (src !== undefined) {
        try {
          fs.closeSync(src);
        } catch (error) {
          hilog.error(HILOG_DOMAIN, 'FileLogger', 'close');
        }
      }
    }
  }

  // 某一份删不掉不该中断整轮清理(clear 要删 1 份当前 + N 份归档 + 1 份导出),
  // 也不该中断 rotate 的轮转:轮转里紧接着的 renameSync 本就会覆盖同名目标,删不掉不影响结果。
  // 返回「该路径现在确定不存在了」:删成了、或本就没有,都算 true;只有删失败才 false。
  // clear 靠它决定要不要把 currentFileBytes 归零——文件还在却把计数清了,轮转阈值就会算错。
  private static unlinkIfExists(path: string): boolean {
    try {
      if (fs.accessSync(path)) {
        fs.unlinkSync(path);
      }
      return true;
    } catch (error) {
      hilog.error(HILOG_DOMAIN, 'FileLogger', 'unlink');
      return false;
    }
  }

  private static currentFilePath(): string {
    return `${FileLogger.logDir}/${CURRENT_FILE_NAME}`;
  }

  private static archivePath(index: number): string {
    return `${FileLogger.logDir}/summary.${index}.log`;
  }

  private static ensureFlushTimer(): void {
    if (FileLogger.flushTimer >= 0) {
      return;
    }
    FileLogger.flushTimer = setTimeout(() => {
      FileLogger.flushTimer = -1;
      FileLogger.flush();
    }, FLUSH_INTERVAL_MS);
  }

  private static clearFlushTimer(): void {
    if (FileLogger.flushTimer >= 0) {
      clearTimeout(FileLogger.flushTimer);
      FileLogger.flushTimer = -1;
    }
  }

  // 与 hdc hilog 抓取一致的时间前缀 MM-DD HH:mm:ss.SSS,便于沿用既有分析方法。
  private static timestamp(): string {
    const now: Date = new Date();
    const mm: string = FileLogger.pad(now.getMonth() + 1, 2);
    const dd: string = FileLogger.pad(now.getDate(), 2);
    const hh: string = FileLogger.pad(now.getHours(), 2);
    const mi: string = FileLogger.pad(now.getMinutes(), 2);
    const ss: string = FileLogger.pad(now.getSeconds(), 2);
    const ms: string = FileLogger.pad(now.getMilliseconds(), 3);
    return `${mm}-${dd} ${hh}:${mi}:${ss}.${ms}`;
  }

  /**
   * 字符串写成 UTF-8 后的字节数。
   *
   * 必须自己算,不能用 `String.length` —— 那是 UTF-16 码元数,而 writeSync 落盘的是 UTF-8。
   * 本项目的日志几乎全是中文(一个汉字 length 记 1、实际 3 字节),用 length 的话:
   *  · 64 KB 的刷盘门槛实际要攒到约 190 KB 才触发,而 flush() 是 UI 线程上的同步写,
   *    单次写三倍大意味着单次卡顿也是三倍;
   *  · 1 MB 的轮转阈值同样偏晚,「单文件 ≤1 MB、总占用 ≤3 MB」的承诺兑现不了;
   *  · 设置页显示的日志占用偏小。
   *
   * 代理对(emoji)按 4 字节算:高代理后面跟着低代理,合起来是一个 4 字节的 UTF-8 序列,
   * 故遇到高代理时直接记 4 并跳过下一个码元。
   */
  private static utf8Length(text: string): number {
    let bytes: number = 0;
    for (let index: number = 0; index < text.length; index++) {
      const code: number = text.charCodeAt(index);
      if (code < 0x80) {
        bytes += 1;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < text.length) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  private static pad(value: number, width: number): string {
    let text: string = value.toString();
    while (text.length < width) {
      text = `0${text}`;
    }
    return text;
  }
}
