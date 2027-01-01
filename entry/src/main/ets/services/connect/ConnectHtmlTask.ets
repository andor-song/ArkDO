import { ConnectDocument, ConnectLevelData } from '../../models/ConnectLevel';
import { taskpool } from '@kit.ArkTS';

// Match the content services: load pure code in the worker, capture no instance
// or application state, and transfer only a string and plain model data.
@Concurrent
async function parseConnectHtml(html: string): Promise<ConnectLevelData | null> {
  const parser = await import('./ConnectHtmlParser');
  return parser.ConnectHtmlParser.parse(html);
}

@Concurrent
async function parseConnectDocument(html: string): Promise<ConnectDocument | null> {
  const parser = await import('./ConnectHtmlParser');
  return parser.ConnectHtmlParser.parseDocument(html);
}

export class ConnectHtmlTask {
  static async parseDocument(html: string): Promise<ConnectDocument | null> {
    try {
      const task: taskpool.Task = new taskpool.Task(parseConnectDocument, html);
      return await taskpool.execute(task, { timeout: 5000 }) as ConnectDocument | null;
    } catch (_) {
      return null;
    }
  }

  static async parse(html: string): Promise<ConnectLevelData | null> {
    try {
      const task: taskpool.Task = new taskpool.Task(parseConnectHtml, html);
      return await taskpool.execute(task, { timeout: 5000 }) as ConnectLevelData | null;
    } catch (_) {
      // SDK/worker errors can contain response text. Leave fallback to the
      // caller without logging HTML or exposing exception details.
      return null;
    }
  }
}
