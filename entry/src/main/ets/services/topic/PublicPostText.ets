import { AppConstants } from '../../common/constants/AppConstants';
import { htmlToPlainText } from '../content/HtmlContentUtils';
import { parseInlines } from '../content/InlineHtmlParser';
import { LinkRouter, LinkTargetKind } from '../content/LinkRouter';
import { RichInlineNode, RichInlineType } from '../content/RichContentTypes';
import { publicPhoto } from './PublicMedia';

// 与主客户端共用词法解析，不把包含 src、href、附件等字段的原始节点交给访客页面。
export interface PublicRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  topicId?: number;
  floor?: number;
  photo?: string;
}

export interface PublicBlock {
  runs: PublicRun[];
  photo?: string;
  label?: string;
}

// 在图片处拆开 Text，保留相邻的 Span 样式。图片两侧已有布局间距，不再插入空行。
export function publicBlocks(runs: PublicRun[], text: string): PublicBlock[] {
  if (!runs.length) return [{ runs: [{ text: text || '此楼层没有可显示的文字。' }] }];
  const blocks: PublicBlock[] = [];
  let line: PublicRun[] = [];
  const flush = (): void => {
    while (line.length && !line[line.length - 1].text.trim()) line.pop();
    if (line.length) blocks.push({ runs: line });
    line = [];
  };
  for (const run of runs) {
    if (run.photo) {
      flush();
      blocks.push({ runs: [], photo: run.photo, label: run.text });
    } else if (line.length || run.text.trim()) {
      line.push(run);
    }
  }
  flush();
  return blocks;
}

interface PublicText {
  text: string;
  runs: PublicRun[];
}

interface PublicTopicLink {
  id: number;
  floor?: number;
}

function linkedTopic(node: RichInlineNode, current: number): PublicTopicLink | undefined {
  if (node.type !== RichInlineType.LINK || !node.href?.startsWith(`${AppConstants.BASE_URL}/t/`) || node.attachment) {
    return undefined;
  }
  const target = LinkRouter.resolve(node.href);
  if (target.kind !== LinkTargetKind.TOPIC || !target.topicId) return undefined;
  if (target.postNumber) {
    // 预览只接受明确的楼层号，不把附有筛选条件或锚点的链接解释成独立回复。
    if (/[?#]/.test(node.href)) return undefined;
    return { id: target.topicId, floor: target.postNumber };
  }
  return target.topicId === current ? undefined : { id: target.topicId };
}

export function publicPostText(cooked: string, topicId: number): PublicText {
  // 限制一个楼层能生成的 Span 数量。复杂布局继续走文本路径，不启动媒体、公式或网页渲染。
  if (cooked.length > 32768 || /<(?:aside|details|table|li|script|style|iframe|video|audio)\b/i.test(cooked) ||
    (cooked.match(/</g)?.length ?? 0) > 320) {
    return { text: htmlToPlainText(cooked), runs: [] };
  }
  const source = cooked.replace(/<\/(?:p|div|blockquote|pre|h[1-6])\s*>/gi, '<br>');
  const nodes = parseInlines(source);
  if (nodes.length > 160) {
    return { text: htmlToPlainText(cooked), runs: [] };
  }
  const runs: PublicRun[] = [];
  let styled: boolean = false;
  // 非 span 的剧透容器在行内解析器中没有栈；保守地不取这类楼层的媒体。
  let pictures: number = /<[^>]*\b(?:spoiler|spoiled)\b/i.test(cooked) ? 0 : 8;
  for (const node of nodes) {
    if (node.spoiler) {
      runs.push({ text: '［剧透］' });
      continue;
    }
    const text = node.type === RichInlineType.IMAGE ? (node.alt || '［图片］') : node.text;
    if (pictures > 0 && node.type === RichInlineType.IMAGE && !node.code) {
      const photo = publicPhoto(node.src);
      if (photo) {
        pictures--;
        styled = true;
        runs.push({ text, photo });
        continue;
      }
    }
    const link = linkedTopic(node, topicId);
    const code: boolean = node.type === RichInlineType.CODE || node.type === RichInlineType.MATH;
    runs.push({ text, bold: node.bold, italic: node.italic, code, topicId: link?.id, floor: link?.floor });
    styled = styled || !!node.bold || !!node.italic || code || link !== undefined;
  }
  return { text: runs.map((run: PublicRun): string => run.text).join(''), runs: styled ? runs : [] };
}
