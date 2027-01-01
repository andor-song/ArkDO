import {
  ConnectBarItem,
  ConnectDocument,
  ConnectLevelData,
  ConnectQuotaItem,
  ConnectRingItem,
  ConnectVetoItem
} from '../../models/ConnectLevel';
import { findTagEnd } from '../content/html/HtmlLexer';

const MAX_INPUT_BYTES: number = 5 * 1024 * 1024;
const MAX_TAG_LENGTH: number = 64 * 1024;
const MAX_DEPTH: number = 64;
const MAX_NODES: number = 20000;
const MAX_ITEMS: number = 64;
const MAX_VALUE: number = 1000000000;
// UTF-16 code units, counting every emitted selection (even shared/nested
// nodes). Bound text before joining it, not after building a worker result.
const MAX_FIELD_TEXT_UNITS: number = 4096;
const MAX_OUTPUT_TEXT_UNITS: number = 64 * 1024;
const IDENTITY_BLOCK_TAGS: string = '|h1|h2|h3|h4|h5|h6|p|div|li|header|';

// Deliberately a bounded SSR subset, not an HTML5 error-recovery engine. Reject
// ambiguous/truncated nesting instead of presenting a partially parsed account.
class ConnectHtmlNode {
  name: string;
  parent: number;
  inert: boolean;
  foreign: boolean;
  identityIgnored: boolean = false;
  classes: string[] = [];
  style: string = '';
  text: string = '';
  end: number = 0;

  constructor(name: string, parent: number, inert: boolean, foreign: boolean) {
    this.name = name;
    this.parent = parent;
    this.inert = inert;
    this.foreign = foreign;
  }

  has(token: string): boolean {
    return !this.inert && this.classes.indexOf(token) >= 0;
  }
}

function boundedInput(html: string): boolean {
  if (html.length === 0 || html.length > MAX_INPUT_BYTES) return false;
  let bytes: number = 0;
  for (let index: number = 0; index < html.length; index++) {
    const code: number = html.charCodeAt(index);
    if (code === 0) return false;
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < html.length &&
      html.charCodeAt(index + 1) >= 0xDC00 && html.charCodeAt(index + 1) <= 0xDFFF) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > MAX_INPUT_BYTES) return false;
  }
  return true;
}

// Single pass: decoded '<' stays text and '&amp;lt;' is not decoded twice.
// Unknown named / semicolonless references remain literal. HtmlText's numeric
// decoder uses fromCharCode and cannot preserve supplementary Unicode scalars.
function decodeText(input: string): string {
  return input.replace(/&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]+));/g,
    (whole: string, decimal: string, hex: string, named: string): string => {
      if (decimal || hex) {
        const code: number = Number.parseInt(decimal || hex, decimal ? 10 : 16);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return '�';
        return String.fromCodePoint(code);
      }
      switch (named) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        case 'nbsp': return '\u00a0';
        case 'hellip': return '…';
        case 'mdash': return '—';
        case 'ndash': return '–';
        case 'copy': return '©';
        default: return whole;
      }
    });
}

// HtmlAttrs uses JS whitespace (and case-folds class tokens). Here HTML's
// ASCII-only separators matter: NBSP must not invent an attribute or token.
function readAttributes(tag: string, start: number): Map<string, string> | null {
  const attrs: Map<string, string> = new Map<string, string>();
  let end: number = tag.length - 1;
  if (tag.charAt(end - 1) === '/') end--;
  const attr: RegExp = /[ \t\r\n\f]+([^\x00-\x20"'<>/=]+)(?:[ \t\r\n\f]*=[ \t\r\n\f]*(?:"([^"]*)"|'([^']*)'|([^\x00-\x20"'=<>`]+)))?/y;
  let index: number = start;
  while (index < end) {
    attr.lastIndex = index;
    const match: RegExpExecArray | null = attr.exec(tag);
    if (!match) return /^[ \t\r\n\f]*$/.test(tag.substring(index, end)) ? attrs : null;
    const name: string = match[1].toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeText(match[2] ?? match[3] ?? match[4] ?? ''));
    index = attr.lastIndex;
  }
  return index === end ? attrs : null;
}

function isInterstitial(attrs: Map<string, string>, name: string): boolean {
  const id: string = attrs.get('id') || '';
  if (id === 'challenge-form' || id === 'cf-challenge-running' || id === 'cf-error-details' || id === 'cf-wrapper') return true;
  if (name === 'input' && (attrs.get('type') || '').trim().toLowerCase() === 'password') return true;
  if (name === 'meta' && (attrs.get('http-equiv') || '').trim().toLowerCase() === 'refresh') return true;
  const src: string = attrs.get('src') || '';
  return name === 'script' && src.indexOf('/cdn-cgi/challenge-platform/') >= 0 && /\/orchestrate(?:\/|[?#]|$)/.test(src);
}

class ConnectHtmlTree {
  nodes: ConnectHtmlNode[] = [new ConnectHtmlNode('#document', -1, false, false)];
  private outputTextUnits: number = 0;

  static read(html: string): ConnectHtmlTree | null {
    if (!boundedInput(html)) return null;
    const tree: ConnectHtmlTree = new ConnectHtmlTree();
    const stack: number[] = [0];
    let cursor: number = 0;
    while (cursor < html.length) {
      const parent: number = stack[stack.length - 1];
      if (html.charAt(cursor) !== '<') {
        const next: number = html.indexOf('<', cursor);
        const end: number = next < 0 ? html.length : next;
        if (!tree.addText(parent, html.substring(cursor, end))) return null;
        cursor = end;
        continue;
      }
      if (html.substring(cursor, cursor + 4) === '<!--') {
        const end: number = html.indexOf('-->', cursor + 4);
        if (end < 0) return null;
        cursor = end + 3;
        continue;
      }
      const end: number = findTagEnd(html, cursor);
      if (end < 0 || end - cursor + 1 > MAX_TAG_LENGTH) return null;
      const tag: string = html.substring(cursor, end + 1);
      cursor = end + 1;
      if (/^<!doctype[ \t\r\n\f]+html(?:[ \t\r\n\f]+[^<>]*)?>$/i.test(tag)) {
        if (stack.length !== 1) return null;
        continue;
      }
      if (tag.startsWith('</')) {
        const close: RegExpMatchArray | null = tag.match(/^<\/([a-zA-Z][a-zA-Z0-9:-]*)[ \t\r\n\f]*>$/);
        if (!close || stack.length === 1 || tree.nodes[parent].name !== close[1].toLowerCase()) return null;
        tree.nodes[parent].end = tree.nodes.length;
        stack.pop();
        continue;
      }
      const open: RegExpMatchArray | null = tag.match(/^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[ \t\r\n\f/>])/);
      if (!open || stack.length > MAX_DEPTH) return null;
      const attrs: Map<string, string> | null = readAttributes(tag, open[0].length);
      if (!attrs) return null;
      const name: string = open[1].toLowerCase();
      // HTML plaintext has no closing tag; do not promote its remainder to DOM.
      if (name === 'plaintext') return null;
      const ancestor: ConnectHtmlNode = tree.nodes[parent];
      if (!ancestor.inert && isInterstitial(attrs, name)) return null;
      const inert: boolean = ancestor.inert || name === 'script' || name === 'style' || name === 'template' ||
        name === 'noscript' || name === 'iframe';
      const node: ConnectHtmlNode = new ConnectHtmlNode(name, parent, inert, ancestor.foreign || name === 'svg' || name === 'math');
      node.classes = (attrs.get('class') || '').split(/[ \t\r\n\f]+/);
      node.style = attrs.get('style') || '';
      node.identityIgnored = ancestor.identityIgnored || node.inert || node.foreign ||
        '|head|textarea|title|xmp|noembed|noframes|'.indexOf(`|${name}|`) >= 0 ||
        attrs.has('hidden') || attrs.has('inert') || (attrs.get('aria-hidden') || '').toLowerCase() === 'true' ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test(node.style);
      if (tree.nodes.length > MAX_NODES) return null;
      const index: number = tree.nodes.length;
      tree.nodes.push(node);
      const empty: boolean = '|area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|'.indexOf(`|${name}|`) >= 0;
      if (tag.endsWith('/>') && !empty && !node.foreign) return null;
      if (empty || tag.endsWith('/>')) {
        node.end = tree.nodes.length;
        continue;
      }
      if ('|script|style|noscript|iframe|textarea|title|xmp|noembed|noframes|'.indexOf(`|${name}|`) >= 0) {
        const closing: RegExp = new RegExp(`</${name}[ \\t\\r\\n\\f]*>`, 'gi');
        closing.lastIndex = cursor;
        const match: RegExpExecArray | null = closing.exec(html);
        if (!match) return null;
        const raw: string = html.substring(cursor, match.index);
        if (name === 'script') {
          // In double-escaped script data the first literal </script> is not
          // an end tag. Reject possible transitions instead of exposing code
          // as a level card; full HTML5 script-state recovery is out of scope.
          const escaped: number = raw.indexOf('<!--');
          if (escaped >= 0 && /<script(?=[ \t\r\n\f/>])/i.test(raw.substring(escaped + 4))) return null;
        }
        if (!tree.addText(index, raw)) return null;
        cursor = closing.lastIndex;
        node.end = tree.nodes.length;
        continue;
      }
      stack.push(index);
    }
    if (stack.length !== 1) return null;
    tree.nodes[0].end = tree.nodes.length;
    return tree;
  }

  private addText(parent: number, raw: string): boolean {
    if (this.nodes[parent].inert || raw.length === 0) return true;
    if (this.nodes.length > MAX_NODES) return false;
    const node: ConnectHtmlNode = new ConnectHtmlNode('', parent, false, false);
    node.identityIgnored = this.nodes[parent].identityIgnored;
    const name: string = this.nodes[parent].name;
    // RAWTEXT keeps character references literal; ordinary HTML and RCDATA
    // (textarea/title) decode them. Intentionally inert elements returned above.
    node.text = name === 'xmp' || name === 'noembed' || name === 'noframes' ? raw : decodeText(raw);
    this.nodes.push(node);
    node.end = this.nodes.length;
    return true;
  }

  find(root: number, token: string): number {
    if (root < 0) return -1;
    for (let index: number = root + 1; index < this.nodes[root].end; index++) {
      if (this.nodes[index].has(token)) return index;
    }
    return -1;
  }

  all(root: number, token: string): number[] {
    const found: number[] = [];
    for (let index: number = root + 1; index < this.nodes[root].end; index++) {
      if (this.nodes[index].has(token)) {
        found.push(index);
        if (found.length > MAX_ITEMS) break;
      }
    }
    return found;
  }

  hasAncestor(index: number, token: string, stop: number = 0): boolean {
    let parent: number = this.nodes[index].parent;
    while (parent >= stop) {
      if (this.nodes[parent].has(token)) return true;
      parent = this.nodes[parent].parent;
    }
    return false;
  }

  text(root: number, fallback: string = ''): string | null {
    const parts: string[] = [];
    let units: number = 0;
    if (root >= 0) {
      for (let index: number = root + 1; index < this.nodes[root].end; index++) {
        if (this.nodes[index].name !== '' || this.nodes[index].inert) continue;
        const text: string = this.nodes[index].text;
        units += text.length;
        // Deliberately conservative for whitespace that trim() would remove:
        // never allocate an oversized joined field just to trim it afterward.
        if (units > MAX_FIELD_TEXT_UNITS || this.outputTextUnits + units > MAX_OUTPUT_TEXT_UNITS) return null;
        parts.push(text);
      }
    }
    const result: string = parts.join('').trim() || fallback;
    if (result.length > MAX_FIELD_TEXT_UNITS || this.outputTextUnits + result.length > MAX_OUTPUT_TEXT_UNITS) return null;
    this.outputTextUnits += result.length;
    return result;
  }

  field(root: number, token: string, fallback: string = ''): string | null {
    return this.text(this.find(root, token), fallback);
  }

  card(): number {
    let fallback: number = -1;
    for (let index: number = 1; index < this.nodes.length; index++) {
      if (!this.nodes[index].has('card')) continue;
      let proper: boolean = false;
      for (let child: number = index + 1; child < this.nodes[index].end; child++) {
        if (this.nodes[child].has('tl3-rings') && this.find(child, 'tl3-ring') >= 0) {
          proper = true;
          break;
        }
      }
      if (!proper) continue;
      if (this.hasAncestor(index, 'page-content')) return index;
      if (fallback < 0) fallback = index;
    }
    return fallback;
  }

  identity(): string | null {
    // Assemble bounded visible block text BEFORE looking for a greeting. An
    // inline span may split even the prefix; it must not hide a second account.
    // Each text node belongs only to its nearest block (no ancestor duplicates).
    const blocks: Map<number, string[]> = new Map<number, string[]>();
    const blockUnits: Map<number, number> = new Map<number, number>();
    let totalUnits: number = 0;
    for (let index: number = 1; index < this.nodes.length; index++) {
      const node: ConnectHtmlNode = this.nodes[index];
      if (node.name !== '' || node.identityIgnored) continue;
      let root: number = 0;
      let parent: number = node.parent;
      while (parent > 0) {
        const name: string = this.nodes[parent].name;
        if (IDENTITY_BLOCK_TAGS.indexOf(`|${name}|`) >= 0) {
          root = parent;
          break;
        }
        parent = this.nodes[parent].parent;
      }
      const units: number = (blockUnits.get(root) || 0) + node.text.length;
      totalUnits += node.text.length;
      if (units > MAX_FIELD_TEXT_UNITS || totalUnits > MAX_OUTPUT_TEXT_UNITS) return null;
      blockUnits.set(root, units);
      let parts: string[] | undefined = blocks.get(root);
      if (!parts) {
        parts = [];
        blocks.set(root, parts);
      }
      parts.push(node.text);
    }
    let greeting: string | undefined;
    for (const entry of blocks.entries()) {
      const root: number = entry[0];
      const text: string = entry[1].join('').trim();
      if (!text.startsWith('你好，')) continue;
      if (greeting !== undefined) return null;
      // Only inline composition is supported inside a greeting block. A
      // visible child block owns a different bucket: do not silently remove
      // it and splice the parent's remaining text into a fabricated identity.
      for (let child: number = root + 1; child < this.nodes[root].end; child++) {
        const nested: ConnectHtmlNode = this.nodes[child];
        if (!nested.identityIgnored && IDENTITY_BLOCK_TAGS.indexOf(`|${nested.name}|`) >= 0) return null;
      }
      greeting = text;
    }
    if (!greeting) return null;
    // Anchor the whole block; a quoted substring cannot grant an identity.
    const match: RegExpMatchArray | null = greeting.match(
      /^你好，[ \t\r\n\f\u00a0]*([^()\u0000-\u001f\u007f]{1,128}?)[ \t\r\n\f\u00a0]+\(([A-Za-z0-9_.-]{1,60})\)[ \t\r\n\f\u00a0]+[0-4]级用户$/);
    return match ? match[2] : null;
  }
}

interface ConnectNumbers {
  val: number;
  max: number;
  complete: boolean;
}

function numbersFrom(tree: ConnectHtmlTree, index: number): ConnectNumbers | null {
  const result: ConnectNumbers = { val: 0, max: 0, complete: false };
  if (index < 0) return result;
  let seenVal: boolean = false;
  let seenMax: boolean = false;
  for (const declaration of tree.nodes[index].style.split(';')) {
    const colon: number = declaration.indexOf(':');
    if (colon < 0) continue;
    const key: string = declaration.substring(0, colon).trim();
    if ((key !== '--val' && key !== '--max') || (key === '--val' && seenVal) || (key === '--max' && seenMax)) continue;
    const raw: string = declaration.substring(colon + 1).trim();
    if (!/^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(raw)) return null;
    const value: number = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > MAX_VALUE) return null;
    if (key === '--val') {
      result.val = value;
      seenVal = true;
    } else {
      result.max = value;
      seenMax = true;
    }
  }
  if (result.max > 0 && !Number.isFinite((result.val / result.max) * 100)) return null;
  result.complete = seenVal && seenMax;
  return result;
}

export class ConnectHtmlParser {
  // Pure, reentrant and safe to call in a TaskPool worker. No browser, eval,
  // network, platform imports, or dependency on application/session lifecycle.
  static parse(html: string): ConnectLevelData | null {
    const tree: ConnectHtmlTree | null = ConnectHtmlTree.read(html);
    if (!tree) return null;
    return ConnectHtmlParser.level(tree);
  }

  static parseDocument(html: string): ConnectDocument | null {
    const tree: ConnectHtmlTree | null = ConnectHtmlTree.read(html);
    if (!tree) return null;
    const username: string | null = tree.identity();
    if (!username) return null;
    const data: ConnectLevelData | null = ConnectHtmlParser.level(tree);
    return data && ConnectHtmlParser.usable(tree, data) ? { username: username, data: data } : null;
  }

  // Legacy parse() deliberately accepts optional/missing fields. Only the
  // identity-bound document path requires a complete, meaningful native card;
  // a loading skeleton must never grant ready or commit a login candidate.
  private static usable(tree: ConnectHtmlTree, data: ConnectLevelData): boolean {
    if (data.rings.length === 0 ||
      !data.rings.every((item: ConnectRingItem): boolean => !!item.label && !!item.current && !!item.target && item.max > 0) ||
      !data.bars.every((item: ConnectBarItem): boolean => !!item.label && !!item.nums && item.max > 0) ||
      !data.quotas.every((item: ConnectQuotaItem): boolean => !!item.label && !!item.nums && item.slots > 0) ||
      !data.vetos.every((item: ConnectVetoItem): boolean => !!item.label && !!item.value)) return false;
    const card: number = tree.card();
    for (const index of tree.all(card, 'tl3-ring')) {
      if (!numbersFrom(tree, tree.find(index, 'tl3-ring-circle'))?.complete) return false;
    }
    for (const index of tree.all(card, 'tl3-bar-item')) {
      if (!numbersFrom(tree, tree.find(index, 'tl3-bar-fill'))?.complete) return false;
    }
    return true;
  }

  private static level(tree: ConnectHtmlTree): ConnectLevelData | null {
    const card: number = tree.card();
    if (card < 0) return null;
    const ringNodes: number[] = tree.all(card, 'tl3-ring');
    const barNodes: number[] = tree.all(card, 'tl3-bar-item');
    const quotaNodes: number[] = tree.all(card, 'tl3-quota-card');
    const vetoNodes: number[] = tree.all(card, 'tl3-veto-item');
    if (ringNodes.length > MAX_ITEMS || barNodes.length > MAX_ITEMS || quotaNodes.length > MAX_ITEMS || vetoNodes.length > MAX_ITEMS) return null;
    const rings: ConnectRingItem[] = [];
    for (const index of ringNodes) {
      const circle: number = tree.find(index, 'tl3-ring-circle');
      const numbers: ConnectNumbers | null = numbersFrom(tree, circle);
      if (!numbers) return null;
      const label: string | null = tree.field(index, 'tl3-ring-label');
      const current: string | null = tree.field(index, 'tl3-ring-current');
      const target: string | null = tree.field(index, 'tl3-ring-target');
      if (label === null || current === null || target === null) return null;
      rings.push({ label: label, current: current, target: target, val: numbers.val, max: numbers.max,
        met: circle >= 0 && tree.nodes[circle].has('met') });
    }
    const bars: ConnectBarItem[] = [];
    for (const index of barNodes) {
      const nums: number = tree.find(index, 'tl3-bar-nums');
      const numbers: ConnectNumbers | null = numbersFrom(tree, tree.find(index, 'tl3-bar-fill'));
      if (!numbers) return null;
      const label: string | null = tree.field(index, 'tl3-bar-label');
      const text: string | null = tree.text(nums);
      if (label === null || text === null) return null;
      bars.push({ label: label, nums: text, val: numbers.val, max: numbers.max,
        met: nums >= 0 && tree.nodes[nums].has('met') });
    }
    const quotas: ConnectQuotaItem[] = [];
    for (const index of quotaNodes) {
      const slots: number[] = tree.all(index, 'tl3-slot');
      if (slots.length > MAX_ITEMS) return null;
      let used: number = 0;
      for (const slot of slots) {
        if (tree.nodes[slot].has('used')) used++;
      }
      const label: string | null = tree.field(index, 'tl3-quota-label');
      const nums: string | null = tree.field(index, 'tl3-quota-nums');
      if (label === null || nums === null) return null;
      quotas.push({ label: label, nums: nums,
        slots: slots.length, used: used, met: tree.nodes[index].has('met') });
    }
    const vetos: ConnectVetoItem[] = [];
    for (const index of vetoNodes) {
      const met: boolean = tree.nodes[index].has('met');
      const face: number = tree.find(index, met ? 'tl3-veto-front' : 'tl3-veto-back');
      const root: number = face >= 0 ? face : index;
      const label: string | null = tree.field(root, 'tl3-veto-label');
      const desc: string | null = tree.field(root, 'tl3-veto-desc');
      const value: string | null = tree.field(root, 'tl3-veto-value');
      if (label === null || desc === null || value === null) return null;
      vetos.push({ label: label, desc: desc, value: value, met: met });
    }
    let badge: number = -1;
    let conclusion: number = -1;
    for (let index: number = card + 1; index < tree.nodes[card].end; index++) {
      if (badge < 0 && tree.nodes[index].has('badge') && tree.hasAncestor(index, 'card-header', card)) badge = index;
      if (conclusion < 0 && (tree.nodes[index].has('status-unmet') || tree.nodes[index].has('status-met'))) conclusion = index;
    }
    const title: string | null = tree.field(card, 'card-title', '信任级别要求');
    const statusLabel: string | null = tree.text(badge);
    const subtitle: string | null = tree.field(card, 'card-subtitle');
    const hint: string | null = tree.field(card, 'text-hint');
    const conclusionText: string | null = tree.text(conclusion);
    if (title === null || statusLabel === null || subtitle === null || hint === null || conclusionText === null) return null;
    return {
      title: title, statusLabel: statusLabel,
      statusIsMet: badge >= 0 && tree.nodes[badge].has('badge-success'), subtitle: subtitle,
      rings: rings, bars: bars, quotas: quotas, vetos: vetos, hint: hint,
      conclusion: conclusionText, conclusionIsMet: conclusion >= 0 && tree.nodes[conclusion].has('status-met')
    };
  }
}
