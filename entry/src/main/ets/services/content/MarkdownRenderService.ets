import { taskpool } from '@kit.ArkTS';

// 输入和输出仅为字符串。编译器在工作线程首次预览时加载，编辑器打开时不加载它。
@Concurrent
async function renderMarkdown(raw: string): Promise<string> {
  const compiler = await import('./markdown/Compiler');
  return compiler.compileMarkdown(raw);
}

export class MarkdownRenderService {
  private active?: taskpool.Task;

  async render(raw: string): Promise<string> {
    this.detach();
    if (raw.length === 0) return '';
    const task = new taskpool.Task(renderMarkdown, raw);
    this.active = task;
    try {
      const html = await taskpool.execute(task, { timeout: 5000 });
      if (this.active === task && typeof html === 'string') return html;
    } catch (_) {
      // 编译器异常可能包含原文，不把异常内容传给页面或日志。
    } finally {
      if (this.active === task) this.active = undefined;
    }
    throw new Error('markdown preview unavailable');
  }

  detach(): void {
    const task = this.active;
    if (!task) return;
    this.active = undefined;
    try {
      taskpool.cancel(task);
    } catch (_) {
      // 已运行或刚完成时可能无法取消，render 仍会按任务身份忽略旧结果。
    }
  }
}
