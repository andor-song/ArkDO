import { ChatLink } from '../../models/ChatMessage';
import { decodeHtmlEntities } from '../content/HtmlContentUtils';
import { extractAttr } from '../content/html/HtmlAttrs';
import { findTagEnd, getTagName, isClosingTag, isSelfClosingTag } from '../content/html/HtmlLexer';
import { LinkRouter, LinkTarget, LinkTargetKind } from '../content/LinkRouter';
import { WebAddress } from '../content/WebAddress';

// 一条消息只生成有限个操作，完整正文仍可长按复制。不按标题或可见文字判断去向。
const MAX_ACTIONS: number = 8;

function labelFor(target: LinkTarget): string {
  if (target.kind === LinkTargetKind.TOPIC) {
    const floor = target.postNumber ? ` · ${target.postNumber} 楼` : '';
    return `查看话题 ${target.topicId}${floor}`;
  }
  if (target.kind === LinkTargetKind.USER) return `查看 @${target.username}`;
  if (target.kind === LinkTargetKind.USER_SECTION) return `查看 @${target.username} · ${target.section}`;
  const host = WebAddress.host(target.url);
  if (target.kind === LinkTargetKind.RED_ENVELOPE) return `查看红包 · ${host}`;
  if (target.kind === LinkTargetKind.DOWNLOAD) return `下载附件 · ${host}`;
  return `应用内打开 · ${host}`;
}

function append(links: ChatLink[], raw: string): void {
  const target = LinkRouter.resolve(raw);
  if (!target.url || links.some((link: ChatLink) => link.url === target.url)) return;
  links.push({ url: target.url, label: labelFor(target) });
}

// cooked 是 Discourse 清理过的片段。只采纳真实 a[href]，不把代码示例、图片 src、
// 标题中的网址或被服务端移除的链接重新激活。用现有词法层跳过带引号的属性。
function anchors(html: string, links: ChatLink[]): void {
  const ignored: string[] = [];
  let offset = 0;
  while (offset < html.length && links.length < MAX_ACTIONS) {
    const start = html.indexOf('<', offset);
    if (start < 0) return;
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);
      if (end < 0) return;
      offset = end + 3;
      continue;
    }
    const end = findTagEnd(html, start);
    if (end < 0) return;
    offset = end + 1;
    const tag = html.slice(start, offset);
    const name = getTagName(tag);
    if (isClosingTag(tag)) {
      if (ignored[ignored.length - 1] === name) ignored.pop();
    } else if (name === 'code' || name === 'pre' || name === 'script' || name === 'style') {
      if (!isSelfClosingTag(tag)) ignored.push(name);
    } else if (!ignored.length && /^<a\s/i.test(tag)) {
      append(links, decodeHtmlEntities(extractAttr(tag, 'href')));
    }
  }
}

// 只有未提供 cooked 的回执、历史或实时消息才识别常见 Markdown 链接和独立网址。
// 优先整段消费 Markdown，不能把伪造的 [网址](非法目标) 中的标签变成另一个按钮。
function plainLinks(text: string, links: ChatLink[]): void {
  const plain = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/g, ' ');
  const pattern = /\[[^\[\]\n]*\]\(([^\s()]*(?:\([^()\s]*\)[^\s()]*)*)\)|(?:^|[\s<（，。：；「])((?:https?:\/\/)[^\s<>"'`，。！？；、）」]+)/gi;
  let match = pattern.exec(plain);
  while (match && links.length < MAX_ACTIONS) {
    if (match[1] !== undefined) {
      append(links, match[1]);
    } else {
      let raw = match[2].replace(/[.,;!]+$/, '');
      if (raw.endsWith(')') && !raw.includes('(')) raw = raw.slice(0, -1);
      append(links, raw);
    }
    match = pattern.exec(plain);
  }
}

export function chatLinks(text: string, cooked?: string): ChatLink[] {
  const links: ChatLink[] = [];
  if (typeof cooked === 'string' && cooked.trim().length > 0) {
    anchors(cooked, links);
  } else {
    plainLinks(text, links);
  }
  return links;
}
