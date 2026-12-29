import { AppConstants } from '../../common/constants/AppConstants';
import { htmlToPlainText } from '../content/HtmlContentUtils';
import { parseInlines } from '../content/InlineHtmlParser';
import { LinkRouter, LinkTargetKind } from '../content/LinkRouter';
import { RichInlineNode, RichInlineType } from '../content/RichContentTypes';

// 与主客户端共用词法解析，不把包含 src、href、附件等字段的原始节点交给访客页面。
export interface PublicRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  topicId?: number;
}

interface PublicText {
  text: string;
  runs: PublicRun[];
}

function linkedTopic(node: RichInlineNode, current: number): number | undefined {
  if (node.type !== RichInlineType.LINK || !node.href?.startsWith(`${AppConstants.BASE_URL}/t/`) || node.attachment) {
    return undefined;
  }
  const target = LinkRouter.resolve(node.href);
  // 访客详情从首楼开始；不把指向特定回复的链接悄悄改成跳到首楼。
  return target.kind === LinkTargetKind.TOPIC && target.topicId !== current && (target.postNumber ?? 1) === 1 ?
    target.topicId : undefined;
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
  for (const node of nodes) {
    if (node.spoiler) {
      runs.push({ text: '［剧透］' });
      continue;
    }
    const text = node.type === RichInlineType.IMAGE ? (node.alt || '［图片］') : node.text;
    const id = linkedTopic(node, topicId);
    const code: boolean = node.type === RichInlineType.CODE || node.type === RichInlineType.MATH;
    runs.push({ text, bold: node.bold, italic: node.italic, code, topicId: id });
    styled = styled || !!node.bold || !!node.italic || code || id !== undefined;
  }
  return { text: runs.map((run: PublicRun): string => run.text).join(''), runs: styled ? runs : [] };
}
