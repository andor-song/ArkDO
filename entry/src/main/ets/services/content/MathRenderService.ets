import { image } from '@kit.ImageKit';
import { taskpool, util } from '@kit.ArkTS';
import { display } from '@kit.ArkUI';

const RENDER_TIMEOUT_MS: number = 8000;
const IDLE_DISPOSE_MS: number = 20000;
const MATH_CACHE_LIMIT: number = 12 * 1024 * 1024;

export interface MathImage {
  pixelMap: image.PixelMap;
  cssWidth: number;
  cssHeight: number;
  depth: number;
}

interface Formula {
  svg: string;
  width: number;
  height: number;
  depth: number;
}

interface CachedFormula {
  value: MathImage;
  bytes: number;
}

// 模块只在遇到数学公式时由 TaskPool 加载。线程间只传递标量和字符串。
@Concurrent
async function typeset(latex: string, block: boolean, scale: number): Promise<string> {
  const math = await import('./math/Compiler');
  return math.compileMath(latex, block, scale);
}

class FormulaJob {
  key: string;
  latex: string;
  block: boolean;
  scale: number;
  started: boolean = false;
  task?: taskpool.Task;
  timer: number = -1;
  resolve: (value: MathImage) => void = () => {};
  reject: (reason: Error) => void = () => {};
  promise: Promise<MathImage>;

  constructor(key: string, latex: string, block: boolean, scale: number) {
    this.key = key;
    this.latex = latex;
    this.block = block;
    this.scale = scale;
    this.promise = new Promise<MathImage>((resolve: (item: MathImage) => void, reject: (reason: Error) => void) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

export class MathRenderService {
  private static instance?: MathRenderService;
  private pending = new Map<string, FormulaJob>();
  private queue: FormulaJob[] = [];
  private active: number = 0;
  private cache = new Map<string, CachedFormula>();
  private bytes: number = 0;
  private refCount: number = 0;
  private idleTimer: number = -1;
  private dpr: number = 2;

  static getInstance(): MathRenderService {
    if (!MathRenderService.instance) MathRenderService.instance = new MathRenderService();
    return MathRenderService.instance;
  }

  static keyOf(latex: string, block: boolean, dpr: number): string {
    return `${block ? 'd' : 'i'}|${dpr}|${latex}`;
  }

  retain(): void {
    this.refCount++;
    if (this.idleTimer >= 0) {
      clearTimeout(this.idleTimer);
      this.idleTimer = -1;
    }
    try {
      this.dpr = Math.min(3, Math.max(1, Math.round(display.getDefaultDisplaySync().densityPixels)));
    } catch (_) {
      this.dpr = 2;
    }
  }

  release(): void {
    this.refCount = Math.max(0, this.refCount - 1);
    if (this.refCount || this.idleTimer >= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = -1;
      if (this.refCount) return;
      this.queue = [];
      const jobs = Array.from(this.pending.values());
      for (const job of jobs) this.finish(job, undefined, 'disposed');
      this.cache.clear();
      this.bytes = 0;
    }, IDLE_DISPOSE_MS);
  }

  getCached(latex: string, block: boolean): MathImage | undefined {
    return this.cache.get(MathRenderService.keyOf(latex, block, this.dpr))?.value;
  }

  render(latex: string, block: boolean): Promise<MathImage> {
    if (latex.length > 4096 || !latex.trim()) return Promise.reject(new Error('formula unavailable'));
    const key = MathRenderService.keyOf(latex, block, this.dpr);
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached.value);
    const pending = this.pending.get(key);
    if (pending) return pending.promise;
    if (this.pending.size >= 128) return Promise.reject(new Error('formula queue full'));
    const job = new FormulaJob(key, latex, block, this.dpr);
    job.timer = setTimeout(() => this.finish(job, undefined, 'timeout'), RENDER_TIMEOUT_MS);
    this.pending.set(key, job);
    this.queue.push(job);
    this.pump();
    return job.promise;
  }

  private pump(): void {
    while (this.active < 2 && this.queue.length) {
      const job = this.queue.shift()!;
      if (this.pending.get(job.key) !== job) continue;
      job.started = true;
      this.active++;
      this.run(job);
    }
  }

  private async run(job: FormulaJob): Promise<void> {
    try {
      job.task = new taskpool.Task(typeset, job.latex, job.block, job.scale);
      const raw = await taskpool.execute(job.task, { timeout: RENDER_TIMEOUT_MS });
      if (this.pending.get(job.key) !== job) return;
      if (typeof raw !== 'string' || raw.length > 1024 * 1024) throw new Error('invalid result');
      const data = JSON.parse(raw) as Formula;
      if (!data.svg.startsWith('<svg ') || !(data.width > 0 && data.height > 0 && data.depth >= 0 &&
        data.width * job.scale <= 4096 && data.height * job.scale <= 2048 &&
        data.width * data.height * job.scale * job.scale <= 2000000)) throw new Error('invalid size');
      // 每次编码都给 ImageKit 一段独立的 UTF-8 数据，不能依赖 Buffer 共享池的偏移。
      const bytes: Uint8Array = new util.TextEncoder().encodeInto(data.svg);
      const source = image.createImageSource(bytes.buffer as ArrayBuffer);
      try {
        const pixelMap = await source.createPixelMap();
        this.finish(job, { pixelMap, cssWidth: data.width, cssHeight: data.height, depth: data.depth });
      } finally {
        await source.release();
      }
    } catch (_) {
      // 异常可能包含帖子或草稿原文。渲染失败时交给调用方显示 LaTeX，不记录原文。
      this.finish(job);
    }
  }

  private finish(job: FormulaJob, result?: MathImage, reason: string = 'unavailable'): void {
    if (this.pending.get(job.key) !== job) return;
    this.pending.delete(job.key);
    clearTimeout(job.timer);
    if (job.started) {
      this.active--;
      if (!result && job.task) {
        try {
          taskpool.cancel(job.task);
        } catch (_) {
          // 已启动或已完成的任务可能无法取消，由任务身份判断丢弃迟到结果。
        }
      }
    } else {
      const index = this.queue.indexOf(job);
      if (index >= 0) this.queue.splice(index, 1);
    }
    if (result) {
      this.remember(job.key, result);
      job.resolve(result);
    } else {
      job.reject(new Error(`formula ${reason}`));
    }
    this.pump();
  }

  private remember(key: string, result: MathImage): void {
    let size: number;
    try {
      size = result.pixelMap.getPixelBytesNumber();
    } catch (_) {
      // 读取占用失败时仅跳过缓存；已出图的请求仍须完成。
      return;
    }
    if (!(size > 0 && size <= MATH_CACHE_LIMIT)) return;
    this.cache.set(key, { value: result, bytes: size });
    this.bytes += size;
    // 只移除引用，仍在 ImageSpan 内的位图不能主动 release。
    while (this.cache.size > 128 || this.bytes > MATH_CACHE_LIMIT) {
      const oldest: string = this.cache.keys().next().value;
      this.bytes -= this.cache.get(oldest)!.bytes;
      this.cache.delete(oldest);
    }
  }
}
