export interface NativeForumBootstrap {
  userId: number;
  pollingBase: string;
  sharedSessionKey: string;
}

const MAX_INPUT_BYTES: number = 5 * 1024 * 1024;
const MAX_TAG_UNITS: number = 64 * 1024;
const MAX_TAG_TOKENS: number = 20000;
const MAX_ATTRIBUTES: number = 256;
const MAX_HTML_DEPTH: number = 64;
const MAX_JSON_UNITS: number = 1024 * 1024;
const MAX_JSON_DEPTH: number = 32;
const MAX_JSON_PARTS: number = 20000;
// Each returned string is bounded; together they can emit at most 8,192 units.
const MAX_FIELD_UNITS: number = 4096;

interface ForumSiteSettings {
  long_polling_base_url?: string;
}

interface ForumCurrentUser {
  id: number;
}

interface ForumPreload {
  siteSettings?: ForumSiteSettings | string | null;
  currentUser?: ForumCurrentUser | string | null;
}

class HtmlFrame {
  name: string;
  inert: boolean;
  foreign: boolean;
  target: boolean;
  bodyStart: number;
  attributeData?: string;

  constructor(name: string, inert: boolean, foreign: boolean, target: boolean,
    bodyStart: number, attributeData: string | undefined) {
    this.name = name;
    this.inert = inert;
    this.foreign = foreign;
    this.target = target;
    this.bodyStart = bodyStart;
    this.attributeData = attributeData;
  }
}

class JsonFrame {
  opening: string;
  keys: Set<string> = new Set<string>();

  constructor(opening: string) {
    this.opening = opening;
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

// Unlike the cooked-HTML lexer, stop scanning at the tag budget, before
// slicing a tag or allocating its attribute map. Quoted '>' is not an end.
function tagEnd(html: string, start: number): number {
  const limit: number = Math.min(html.length, start + MAX_TAG_UNITS);
  let quote: string = '';
  for (let index: number = start; index < limit; index++) {
    const char: string = html.charAt(index);
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return index;
  }
  return -1;
}

// A deliberately conservative entity subset. Decode exactly once, including
// supplementary scalars. Unsupported/semicolonless references fail closed
// rather than silently returning a token different from HTML's interpretation.
function decodeHtml(raw: string): string | undefined {
  let valid: boolean = true;
  const decoded: string = raw.replace(/&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));?/g,
    (whole: string, decimal: string, hex: string, named: string): string => {
      if (!whole.endsWith(';')) {
        valid = false;
        return '';
      }
      if (decimal || hex) {
        const code: number = Number.parseInt(decimal || hex, decimal ? 10 : 16);
        // C1 references require HTML's legacy Windows-1252 remapping; reject
        // this unsupported range rather than corrupt an opaque token.
        if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF ||
          (code >= 0xD800 && code <= 0xDFFF) || (code >= 0x80 && code <= 0x9F)) {
          valid = false;
          return '';
        }
        return String.fromCodePoint(code);
      }
      switch (named) {
        case 'amp': case 'AMP': return '&';
        case 'lt': case 'LT': return '<';
        case 'gt': case 'GT': return '>';
        case 'quot': case 'QUOT': return '"';
        case 'apos': return "'";
        case 'nbsp': return '\u00a0';
        case 'hellip': return '…';
        case 'mdash': return '—';
        case 'ndash': return '–';
        case 'copy': return '©';
        case 'reg': return '®';
        case 'Tab': return '\t';
        case 'NewLine': return '\n';
        default: valid = false; return '';
      }
    });
  return valid ? decoded : undefined;
}

// Keep raw values here; only selected HTML attributes are entity-decoded.
// ASCII whitespace alone separates attributes. Reject duplicates, not last-win
// selection, including a target id hidden behind an earlier unrelated id.
function attributes(tag: string, start: number): Map<string, string> | undefined {
  const result: Map<string, string> = new Map<string, string>();
  let end: number = tag.length - 1;
  if (tag.charAt(end - 1) === '/') end--;
  const pattern: RegExp = /[ \t\r\n\f]+([^\x00-\x20"'<>/=]+)(?:[ \t\r\n\f]*=[ \t\r\n\f]*(?:"([^"]*)"|'([^']*)'|([^\x00-\x20"'=<>`]+)))?/y;
  let index: number = start;
  while (index < end) {
    pattern.lastIndex = index;
    const match: RegExpExecArray | null = pattern.exec(tag);
    if (!match) return /^[ \t\r\n\f]*$/.test(tag.substring(index, end)) ? result : undefined;
    const name: string = match[1].toLowerCase();
    if (result.has(name) || result.size >= MAX_ATTRIBUTES) return undefined;
    result.set(name, match[2] ?? match[3] ?? match[4] ?? '');
    index = pattern.lastIndex;
  }
  return index === end ? result : undefined;
}

function isVoid(name: string): boolean {
  return '|area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|'.indexOf(`|${name}|`) >= 0;
}

// Support explicit live table structure and legal script/template children,
// not foster parenting or implied section/row/colgroup insertion.
function supportedTableContext(name: string, parent: string): boolean {
  // A script in colgroup would require an implicit close; templates do not.
  if (name === 'template' || (name === 'script' && parent !== 'colgroup')) return true;
  if (parent === 'table') return '|caption|colgroup|tbody|thead|tfoot|'.indexOf(`|${name}|`) >= 0;
  if (parent === 'colgroup') return name === 'col';
  if (parent === 'tbody' || parent === 'thead' || parent === 'tfoot') return name === 'tr';
  if (parent === 'tr') return name === 'td' || name === 'th';
  return '|caption|colgroup|tbody|thead|tfoot|tr|td|th|col|'.indexOf(`|${name}|`) < 0;
}

function isRaw(name: string): boolean {
  return '|script|style|noscript|iframe|textarea|title|xmp|noembed|noframes|'.indexOf(`|${name}|`) >= 0;
}

function isInert(name: string): boolean {
  // select has special HTML insertion rules that can discard otherwise normal
  // start tags. Do not manufacture a target element from its text children.
  return name === 'template' || name === 'svg' || name === 'math' || name === 'select' || name === 'frameset' ||
    (name !== 'script' && isRaw(name));
}

function payload(body: string, attributeData: string | undefined, rawScript: boolean): string | undefined {
  if (body.length > MAX_JSON_UNITS) return undefined;
  if (attributeData !== undefined) {
    return /^[ \t\r\n\f]*$/.test(body) ? attributeData : undefined;
  }
  return rawScript ? body : decodeHtml(body);
}

// Lexical preflight before JSON.parse: bounded depth, parts and per-object key
// sets, with no recursive walk. JSON.parse still validates the full grammar.
// Decoded key comparison also rejects duplicate keys spelled with escapes.
function boundedJson(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_JSON_UNITS) return false;
  const stack: JsonFrame[] = [];
  let parts: number = 0;
  for (let index: number = 0; index < raw.length; index++) {
    const char: string = raw.charAt(index);
    if (char === '"') {
      const start: number = index;
      for (index++; index < raw.length; index++) {
        if (raw.charAt(index) === '\\') index++;
        else if (raw.charAt(index) === '"') break;
      }
      if (index >= raw.length) return false;
      let after: number = index + 1;
      while (after < raw.length && /[ \t\r\n]/.test(raw.charAt(after))) after++;
      if (raw.charAt(after) === ':') {
        if (stack.length === 0 || stack[stack.length - 1].opening !== '{') return false;
        const key: string = JSON.parse(raw.substring(start, index + 1)) as string;
        const keys: Set<string> = stack[stack.length - 1].keys;
        if (keys.has(key)) return false;
        keys.add(key);
      }
      parts++;
    } else if (char === '{' || char === '[') {
      if (stack.length >= MAX_JSON_DEPTH) return false;
      stack.push(new JsonFrame(char));
      parts++;
    } else if (char === '}' || char === ']') {
      if (stack.length === 0 || stack[stack.length - 1].opening !== (char === '}' ? '{' : '[')) return false;
      stack.pop();
    } else if (char === ',' || char === ':') parts++;
    if (parts > MAX_JSON_PARTS) return false;
  }
  return stack.length === 0;
}

function parseJson(raw: string): Object | null | undefined {
  try {
    if (!boundedJson(raw)) return undefined;
    return JSON.parse(raw) as Object | null;
  } catch (_) {
    return undefined;
  }
}

function isObject(value: Object | null | undefined): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function configuration(raw: string, sharedSessionKey: string): NativeForumBootstrap | undefined {
  const parsed: Object | null | undefined = parseJson(raw);
  if (!isObject(parsed)) return undefined;
  const preload: ForumPreload = parsed as ForumPreload;
  let pollingBase: string = '/';
  if (preload.siteSettings !== undefined) {
    const settings: Object | null | undefined = typeof preload.siteSettings === 'string'
      ? parseJson(preload.siteSettings) : preload.siteSettings;
    if (!isObject(settings)) return undefined;
    const base: string | undefined = (settings as ForumSiteSettings).long_polling_base_url;
    if (base !== undefined) {
      if (typeof base !== 'string' || base.length > MAX_FIELD_UNITS) return undefined;
      if (base.length > 0) pollingBase = base;
    }
  }
  let userId: number = 0;
  const user: Object | null | undefined = typeof preload.currentUser === 'string'
    ? parseJson(preload.currentUser) : preload.currentUser;
  // An invalid string is not the same as an absent currentUser.
  if (typeof preload.currentUser === 'string' && user === undefined) return undefined;
  if (user !== undefined && user !== null) {
    if (!isObject(user)) return undefined;
    const id: number = (user as ForumCurrentUser).id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined;
    userId = id;
  }
  return { userId, pollingBase, sharedSessionKey };
}

// Bounded SSR subset, NOT HTML5 error recovery or an authentication verdict.
// No DOM/Web/evaluation, URL resolution, origin choice, header validation or
// logging. The caller must independently verify identity and dispatch policy.
export function parseForumBootstrap(html: string): NativeForumBootstrap | undefined {
  if (!boundedInput(html)) return undefined;
  // HTML input preprocessing precedes tokenization/entity decoding, but the
  // UTF-8 budget above applies to the original bytes, before CRLF contracts.
  html = html.replace(/\r\n?/g, '\n');
  const stack: HtmlFrame[] = [];
  let cursor: number = 0;
  let tagTokens: number = 0;
  let targetSeen: boolean = false;
  let metaSeen: boolean = false;
  let doctypeSeen: boolean = false;
  let documentStarted: boolean = false;
  let documentContent: boolean = false;
  let headSeen: boolean = false;
  let bodySeen: boolean = false;
  let rawPreload: string | undefined = undefined;
  let sharedSessionKey: string = '';
  while (cursor < html.length) {
    const parent: HtmlFrame | undefined = stack.length ? stack[stack.length - 1] : undefined;
    if (html.charAt(cursor) !== '<') {
      const next: number = html.indexOf('<', cursor);
      const textEnd: number = next < 0 ? html.length : next;
      if ((!parent || parent.name === 'html') && /[^ \t\r\n\f]/.test(html.substring(cursor, textEnd))) {
        documentStarted = true;
        documentContent = true;
      }
      cursor = textEnd;
      if (parent?.target && cursor - parent.bodyStart > MAX_JSON_UNITS) return undefined;
      continue;
    }
    if (++tagTokens > MAX_TAG_TOKENS) return undefined;
    const start: number = cursor;
    if (parent?.target && !html.startsWith('</', cursor)) return undefined;
    if (html.startsWith('<!--', cursor)) {
      const end: number = html.indexOf('-->', cursor + 4);
      if (end < 0) return undefined;
      // Unsupported earlier HTML comment ends must not hide active markup.
      // Inspect only this comment span, never rescan the document tail.
      const body: string = html.substring(cursor + 4, end);
      if (body.startsWith('>') || body.startsWith('->') || body.indexOf('--!>') >= 0) return undefined;
      cursor = end + 3;
      continue;
    }
    const end: number = tagEnd(html, cursor);
    if (end < 0) return undefined;
    const tag: string = html.substring(cursor, end + 1);
    cursor = end + 1;
    if (/^<!doctype[ \t\r\n\f]+html[ \t\r\n\f]*>$/i.test(tag)) {
      if (stack.length || doctypeSeen) return undefined;
      doctypeSeen = true;
      continue;
    }
    if (tag.startsWith('</')) {
      const close: RegExpMatchArray | null = tag.match(/^<\/([a-zA-Z][a-zA-Z0-9:-]*)[ \t\r\n\f]*>$/);
      if (!close || !parent || parent.name !== close[1].toLowerCase()) return undefined;
      if (parent.target) {
        rawPreload = payload(html.substring(parent.bodyStart, start), parent.attributeData, false);
        if (rawPreload === undefined) return undefined;
      }
      stack.pop();
      continue;
    }
    const open: RegExpMatchArray | null = tag.match(/^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[ \t\r\n\f/>])/);
    if (!open || stack.length >= MAX_HTML_DEPTH) return undefined;
    const attrs: Map<string, string> | undefined = attributes(tag, open[0].length);
    if (!attrs) return undefined;
    const name: string = open[1].toLowerCase();
    // Only template contents may bypass table structure checks; ordinary inert
    // ancestors can be implicitly closed by HTML table insertion rules.
    if (!supportedTableContext(name, parent?.name ?? '') &&
      !stack.some((frame: HtmlFrame): boolean => frame.name === 'template')) return undefined;
    // There is no HTML closing tag for plaintext; never promote its remainder.
    if (name === 'plaintext') return undefined;
    // HTML ignores/merges misplaced document start tags and nested forms.
    // Reject those ambiguous structures instead of selecting phantom ids.
    if (name === 'html') {
      if (documentStarted || parent) return undefined;
    } else if (name === 'head' || name === 'body') {
      if (documentContent || (parent && (parent.name !== 'html' || stack.length !== 1))) return undefined;
      if (name === 'head') {
        if (headSeen || bodySeen) return undefined;
        headSeen = true;
      } else {
        if (bodySeen) return undefined;
        bodySeen = true;
      }
    } else if (!parent || parent.name === 'html') documentContent = true;
    documentStarted = true;
    if (name === 'form' && stack.some((frame: HtmlFrame): boolean => frame.name === 'form')) return undefined;
    const foreign: boolean = parent?.foreign === true || name === 'svg' || name === 'math';
    const inert: boolean = parent?.inert === true || attrs.has('inert') || isInert(name);
    if (tag.endsWith('/>') && !isVoid(name) && !foreign) return undefined;
    let target: boolean = false;
    let attributeData: string | undefined = undefined;
    if (!inert) {
      const id: string | undefined = decodeHtml(attrs.get('id') ?? '');
      if (id === undefined) return undefined;
      target = id === 'data-preloaded';
      if (target && name === 'script') {
        const type: string | undefined = decodeHtml(attrs.get('type') ?? '');
        if (type === undefined) return undefined;
        target = type.replace(/^[ \t\r\n\f]+|[ \t\r\n\f]+$/g, '').toLowerCase() === 'application/json';
      }
      if (target) {
        if (targetSeen) return undefined;
        targetSeen = true;
        if (attrs.has('data-preloaded')) {
          attributeData = decodeHtml(attrs.get('data-preloaded') ?? '');
          if (attributeData === undefined || attributeData.length > MAX_JSON_UNITS) return undefined;
        }
      }
      if (name === 'meta') {
        const metaName: string | undefined = decodeHtml(attrs.get('name') ?? '');
        if (metaName === undefined) return undefined;
        if (metaName === 'shared_session_key') {
          if (metaSeen) return undefined;
          metaSeen = true;
          const content: string | undefined = decodeHtml(attrs.get('content') ?? '');
          if (content === undefined || content.length > MAX_FIELD_UNITS) return undefined;
          sharedSessionKey = content;
        }
      }
    }
    if (isVoid(name) || tag.endsWith('/>')) {
      if (target) {
        if (attributeData === undefined) return undefined;
        rawPreload = attributeData;
      }
      continue;
    }
    if (isRaw(name)) {
      const closing: RegExp = new RegExp(`</${name}(?=[ \\t\\r\\n\\f/>])`, 'gi');
      closing.lastIndex = cursor;
      const match: RegExpExecArray | null = closing.exec(html);
      if (!match || ++tagTokens > MAX_TAG_TOKENS) return undefined;
      const closeEnd: number = tagEnd(html, match.index);
      if (closeEnd < 0 || !new RegExp(`^</${name}[ \\t\\r\\n\\f]*>$`, 'i')
        .test(html.substring(match.index, closeEnd + 1))) return undefined;
      if (name === 'script') {
        // HTML double-escaped script data does not end at its first apparent
        // </script>. Reject possible transitions, including mixed case/slash
        // delimiters, rather than exposing executable text as active markup.
        // Search only this body, not the remainder of the document for each
        // script (many small scripts must not cause quadratic rescanning).
        const body: string = html.substring(cursor, match.index);
        const escaped: number = body.indexOf('<!--');
        if (escaped >= 0 && /<script(?=[ \t\r\n\f/>])/i.test(body.substring(escaped + 4))) return undefined;
      }
      if (target) {
        if (match.index - cursor > MAX_JSON_UNITS) return undefined;
        rawPreload = payload(html.substring(cursor, match.index), attributeData, true);
        if (rawPreload === undefined) return undefined;
      }
      cursor = closeEnd + 1;
      continue;
    }
    stack.push(new HtmlFrame(name, inert, foreign, target, cursor, attributeData));
  }
  if (stack.length || rawPreload === undefined) return undefined;
  return configuration(rawPreload, sharedSessionKey);
}
