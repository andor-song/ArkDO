#!/usr/bin/env node
/**
 * Read-only architecture gate for application sources, not an ArkTS parser or
 * a runtime/lifecycle proof. The SDK compiler remains the syntax authority.
 * Scan ALL modules (including orphans), and separately trace configured entry
 * points. Unknown/computed imports and lexical errors fail closed. No source
 * is evaluated; comments, string/regex bodies and template raw text are inert.
 */
import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_VIEWS = new Set([
  'views/pages/WebViewPage.ets', 'views/pages/LoginPage.ets',
  'views/pages/CfChallengePage.ets', 'views/components/CreditLoginView.ets'
]);

export const VISIBLE_WEB_BOUNDARIES = Object.freeze([
  ...WEB_VIEWS, 'platform/web/VisibleWebDns.ets', 'platform/web/WebSessionManager.ets',
  'platform/web/LoginKeyboardBridge.ets'
]);

export const RETIRED_COMPATIBILITY_FILES = Object.freeze([
  'views/components/ArkWebHost.ets', 'views/components/LdcCreditWebHost.ets',
  'services/connect/ConnectLevelParser.ets',
  'services/network/ArkWebFetchScriptFactory.ets',
  'services/network/webscript/CsrfScriptTemplate.ets',
  'services/network/webscript/MessageBusScriptTemplate.ets',
  'views/pages/NexusSitePage.ets', 'views/pages/SiteAccountPage.ets',
  'views/pages/SiteComposerPage.ets', 'views/pages/SiteSearchPage.ets',
  'views/pages/SiteForumRoot.ets', 'views/pages/ForumsPage.ets',
  'views/pages/SitesPage.ets', 'views/pages/SiteDraftsPage.ets', 'views/pages/SiteLibraryPage.ets',
  'views/components/NexusImage.ets', 'services/site/ForumProvider.ets',
  'services/site/nexus/NexusDownloadSession.ets',
  'services/session/AuthTokenStore.ets', 'services/session/AuthSecretStore.ets'
]);

// Retire whole providers, including template-only scripts without SDK imports.
const RETIRED_READER_TREE = /^services\/site\/(?:discuz|nexus|reader)\//;

const WEB_MODULES = new Set(['@kit.ArkWeb', '@ohos.web.webview']);
const JS_PROXY_CAPABILITIES = new Set(['javaScriptProxy', 'createJavaScriptProxy', 'registerJavaScriptProxy']);
const WEB_CAPABILITIES = new Set(['Web', 'WebviewController', 'initializeWebEngine', ...JS_PROXY_CAPABILITIES]);
const CONTROL_PARENS = new Set(['if', 'for', 'while', 'with', 'switch', 'catch']);
const EXPRESSION_PREFIXES = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await', 'in', 'of', 'instanceof', 'else', 'do']);
const ID_START = /[$_\p{ID_Start}]/u;
const ID_CONTINUE = /[$\u200c\u200d\p{ID_Continue}]/u;
const isLineTerminator = char => char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';

class Lexer {
  constructor(source) {
    this.source = source;
    this.i = 0;
    this.line = 1;
    this.tokens = [];
    this.diagnostics = [];
  }

  advance(count = 1) {
    for (let n = 0; n < count; n++) {
      const char = this.source[this.i];
      if (isLineTerminator(char) && !(char === '\n' && this.source[this.i - 1] === '\r')) this.line++;
      this.i++;
    }
  }

  error(detail, line = this.line) {
    this.diagnostics.push({ code: 'lexical-error', line, detail });
  }

  token(type, value, start, line) {
    const token = { type, value, start, end: this.i, line };
    this.tokens.push(token);
    return token;
  }

  escape() {
    this.advance();
    const char = this.source[this.i];
    if (char === undefined) { this.error('unfinished escape'); return ''; }
    if (isLineTerminator(char)) {
      this.advance();
      if (char === '\r' && this.source[this.i] === '\n') this.advance();
      return '';
    }
    if (char === 'u' || char === 'x') {
      this.advance();
      const braced = char === 'u' && this.source[this.i] === '{';
      if (braced) this.advance();
      const tail = this.source.slice(this.i);
      const hex = braced ? tail.match(/^[0-9a-fA-F]{1,6}(?=})/)?.[0] :
        tail.slice(0, char === 'x' ? 2 : 4);
      if (!hex || !/^[0-9a-fA-F]+$/.test(hex) || (!braced && hex.length !== (char === 'x' ? 2 : 4)) || parseInt(hex, 16) > 0x10ffff) {
        this.error('invalid hexadecimal escape');
        return '';
      }
      this.advance(hex.length + (braced ? 1 : 0));
      return String.fromCodePoint(parseInt(hex, 16));
    }
    this.advance();
    return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' })[char] ?? char;
  }

  string(quote) {
    const start = this.i, line = this.line;
    this.advance();
    let value = '', closed = false;
    while (this.i < this.source.length) {
      const char = this.source[this.i];
      if (char === quote) { this.advance(); closed = true; break; }
      // Raw LS/PS are valid in ECMAScript strings; CR/LF need a continuation.
      if (char === '\n' || char === '\r') break;
      if (char === '\\') value += this.escape();
      else { value += char; this.advance(); }
    }
    if (!closed) this.error('unfinished string', line);
    this.token('string', value, start, line);
  }

  template() {
    const start = this.i, line = this.line;
    this.advance();
    const token = this.token('template', undefined, start, line);
    let value = '', interpolated = false;
    while (this.i < this.source.length) {
      const char = this.source[this.i];
      if (char === '`') {
        this.advance(); token.end = this.i;
        token.value = interpolated ? undefined : value;
        return;
      }
      if (char === '$' && this.source[this.i + 1] === '{') {
        interpolated = true;
        const offset = this.i, atLine = this.line;
        this.advance(2); this.token('punct', '${', offset, atLine);
        this.code(true);
      } else if (char === '\\') value += this.escape();
      else { value += char; this.advance(); }
    }
    this.error('unfinished template', line);
  }

  regex() {
    const start = this.i, line = this.line;
    this.advance();
    let inClass = false, closed = false;
    while (this.i < this.source.length) {
      const char = this.source[this.i];
      if (isLineTerminator(char)) break;
      if (char === '\\') {
        if (isLineTerminator(this.source[this.i + 1])) break;
        this.advance(Math.min(2, this.source.length - this.i)); continue;
      }
      if (char === '[') inClass = true;
      if (char === ']') inClass = false;
      this.advance();
      if (char === '/' && !inClass) { closed = true; break; }
    }
    if (!closed) this.error('unfinished regex', line);
    while (/[a-z]/i.test(this.source[this.i] ?? '') && this.i < this.source.length) this.advance();
    this.token('regex', undefined, start, line);
  }

  code(interpolation = false) {
    let canStartExpression = true, braces = 0, lineBreakBefore = false;
    const parens = [];
    while (this.i < this.source.length) {
      const start = this.i, line = this.line, char = this.source[this.i], next = this.source[this.i + 1];
      if (/\s/.test(char)) {
        lineBreakBefore ||= isLineTerminator(char);
        this.advance(); continue;
      }
      if (char === '/' && next === '/') {
        while (this.i < this.source.length && !isLineTerminator(this.source[this.i])) this.advance();
        continue;
      }
      if (char === '/' && next === '*') {
        this.advance(2);
        while (this.i < this.source.length && !(this.source[this.i] === '*' && this.source[this.i + 1] === '/')) this.advance();
        if (this.i >= this.source.length) this.error('unfinished comment', line);
        else this.advance(2);
        lineBreakBefore ||= this.line > line;
        continue;
      }
      // Only trivia line breaks let ! start a new statement through ASI;
      // line breaks inside the preceding string/template do not make ! prefix.
      if (char === '!' && next !== '=' && lineBreakBefore) canStartExpression = true;
      lineBreakBefore = false;
      if (char === '"' || char === "'") { this.string(char); canStartExpression = false; continue; }
      if (char === '`') { this.template(); canStartExpression = false; continue; }
      if (char === '/' && canStartExpression !== false) {
        if (canStartExpression === null) this.error('ambiguous slash lexical goal after } or >; parenthesize the expression', line);
        this.regex(); canStartExpression = false; continue;
      }
      if (ID_START.test(char)) {
        this.advance();
        while (this.i < this.source.length && ID_CONTINUE.test(this.source[this.i])) this.advance();
        const value = this.source.slice(start, this.i);
        const member = this.tokens.at(-1)?.value === '.';
        this.token('id', value, start, line);
        canStartExpression = !member && EXPRESSION_PREFIXES.has(value);
        continue;
      }
      if (/\d/.test(char)) {
        this.advance();
        while (this.i < this.source.length && /[\w.]/.test(this.source[this.i])) this.advance();
        this.token('number', this.source.slice(start, this.i), start, line);
        canStartExpression = false;
        continue;
      }
      // Update operators preserve prefix/postfix state as a single token. A
      // postfix ArkTS non-null assertion likewise still ends an expression.
      if ((char === '+' || char === '-') && next === char) {
        this.advance(2); this.token('punct', char + next, start, line); continue;
      }
      if (char === '=' && next === '>') {
        this.advance(2); this.token('punct', '=>', start, line); canStartExpression = true; continue;
      }
      if (char === '\\') this.error('identifier escapes are unsupported; use a literal identifier', line);
      const previous = this.tokens.at(-1)?.value;
      if (char === '(') { parens.push(CONTROL_PARENS.has(previous) && this.tokens.at(-2)?.value !== '.'); canStartExpression = true; }
      else if (char === ')') canStartExpression = parens.pop() === true;
      else if (char === '{') { braces++; canStartExpression = true; }
      else if (char === '}') {
        if (interpolation && braces === 0) { this.advance(); this.token('punct', '}', start, line); return; }
        // Object/function expressions and statement blocks have different
        // slash goals. Do not guess without a parser; diagnose if needed.
        braces--; canStartExpression = null;
      } else if (char === ']') canStartExpression = false;
      else if (char === '.') canStartExpression = false;
      else if (char === '!' && next !== '=') { /* prefix or postfix: keep the current goal */ }
      else if (char === '>') canStartExpression = null; // may close an ArkTS type argument
      else canStartExpression = true;
      this.advance();
      this.token('punct', char, start, line);
    }
    if (interpolation) this.error('unfinished template interpolation');
  }
}

export function scanModule(source) {
  const lexer = new Lexer(source);
  lexer.code();
  const { tokens, diagnostics } = lexer, imports = [], capabilities = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], next = tokens[index + 1], previous = tokens[index - 1];
    if (token.type !== 'id') continue;
    if (WEB_CAPABILITIES.has(token.value)) capabilities.push({ name: token.value, line: token.line });
    // Reject loader references before optional calls or aliases obscure them.
    // Inert comments/string/regex/template text never becomes an id token.
    if (token.value === 'require') {
      diagnostics.push({ code: 'unsupported-require', line: token.line, detail: 'use statically resolvable imports' });
    }
    if (token.value !== 'import' && token.value !== 'export') continue;
    if (previous?.value === '.' || next?.value === '.') continue;
    const add = (literal, kind) => imports.push({ specifier: literal.value, kind, line: token.line });
    if (token.value === 'import' && next?.value === '(') {
      const literal = tokens[index + 2], close = tokens[index + 3];
      if ((literal?.type === 'string' || literal?.type === 'template') && typeof literal.value === 'string' && [')', ','].includes(close?.value)) add(literal, 'dynamic');
      else diagnostics.push({ code: 'nonliteral-import', line: token.line, detail: 'dynamic module path must be a literal' });
    } else if (token.value === 'import' && next?.type === 'string') add(next, 'static');
    else {
      if (token.value === 'export' && !['*', '{', 'type'].includes(next?.value)) continue;
      let found = false;
      for (let cursor = index + 1; cursor < tokens.length && tokens[cursor].value !== ';'; cursor++) {
        if (tokens[cursor].type === 'id' && tokens[cursor].value === 'from' && tokens[cursor + 1]?.type === 'string') {
          add(tokens[cursor + 1], token.value === 'export' ? 'reexport' : 'static'); found = true; break;
        }
        if (cursor > index + 1 && ['import', 'export'].includes(tokens[cursor].value)) break;
      }
      if (token.value === 'import' && !found) diagnostics.push({ code: 'nonliteral-import', line: token.line, detail: 'unresolved import declaration' });
    }
  }
  return { imports, capabilities, diagnostics };
}

function localTarget(from, specifier, sources) {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  if (base.startsWith('../') || base.startsWith('/')) return undefined;
  return [base, ...['.ets', '.ts', '.js', '.mjs', '/index.ets', '/index.ts'].map(suffix => base + suffix)].find(path => sources.has(path));
}

function pathTo(graph, start, targets) {
  const queue = [[start]], visited = new Set();
  for (let index = 0; index < queue.length; index++) {
    const path = queue[index], current = path.at(-1);
    if (targets.has(current)) return path;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of graph.get(current) ?? []) if (!visited.has(next)) queue.push([...path, next]);
  }
  return undefined;
}

export function analyzeNativeBoundaries({ sources, entries, webAllowed = VISIBLE_WEB_BOUNDARIES, retiredPaths = RETIRED_COMPATIBILITY_FILES }) {
  const allowed = new Set(webAllowed), retired = new Set(retiredPaths), graph = new Map(), violations = [];
  const add = (path, code, detail, line = 1, extra = {}) => violations.push({ path, code, line, detail, ...extra });
  for (const [path, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    const result = scanModule(source), targets = new Set();
    graph.set(path, targets);
    if (retired.has(path) || RETIRED_READER_TREE.test(path)) {
      add(path, 'retired-compatibility-file', 'remove retired hidden-Web/multisite implementation');
    }
    for (const item of result.diagnostics) add(path, item.code, item.detail, item.line);
    for (const item of result.imports) {
      if (WEB_MODULES.has(item.specifier) && !allowed.has(path)) add(path, 'web-import', item.specifier, item.line);
      if (item.specifier.startsWith('.')) {
        const target = localTarget(path, item.specifier, sources);
        if (target) targets.add(target);
        else add(path, 'unresolved-import', item.specifier, item.line);
      }
    }
    for (const item of result.capabilities) {
      if (!allowed.has(path) || (item.name === 'Web' && !WEB_VIEWS.has(path)) ||
        (item.name === 'initializeWebEngine' && path !== 'platform/web/VisibleWebDns.ets')) {
        add(path, 'web-capability', item.name, item.line);
      } else if (path !== 'views/pages/LoginPage.ets' && JS_PROXY_CAPABILITIES.has(item.name)) {
        add(path, 'privileged-web-proxy', item.name, item.line);
      }
    }
  }
  const normalizedEntries = [...new Set(entries)].sort(), reachable = new Set(), queue = [...normalizedEntries];
  for (const entry of normalizedEntries) if (!sources.has(entry)) add(entry, 'missing-entry', 'configured entry source is missing');
  for (let index = 0; index < queue.length; index++) {
    const path = queue[index];
    if (reachable.has(path) || !sources.has(path)) continue;
    reachable.add(path); queue.push(...graph.get(path));
  }
  const transport = new Set(['services/network/ArkWebNetworkBridge.ets']);
  for (const path of graph.keys()) {
    if (!path.startsWith('services/')) continue;
    // Include infrastructure and orphans: even a type import through a barrel would
    // couple native startup or request processing to a visible-page SDK boundary.
    const web = pathTo(graph, path, allowed);
    if (web) add(path, 'service-web-dependency', `native service depends on ${web.at(-1)}`, 1, { chain: web });
    if (path.startsWith('services/network/') || path.startsWith('services/web/')) continue;
    const chain = pathTo(graph, path, transport);
    if (chain) add(path, 'concrete-transport-dependency', 'business service depends on concrete network facade', 1, { chain });
  }
  violations.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.code.localeCompare(b.code));
  return { ok: violations.length === 0, modules: sources.size, entries: normalizedEntries, reachable: [...reachable].sort(), violations };
}

// The checked-in manifests use JSON with comments/trailing commas. Parse that
// subset without eval; unknown JSON5 syntax fails instead of guessing entries.
function parseManifest(source) {
  const lexer = new Lexer(source); lexer.code();
  if (lexer.diagnostics.length) throw new Error('invalid manifest tokenization');
  const tokens = lexer.tokens.filter((token, index) => !(token.value === ',' && ['}', ']'].includes(lexer.tokens[index + 1]?.value)));
  return JSON.parse(tokens.map(token => source.slice(token.start, token.end)).join(' '));
}

async function loadSources(directory, prefix = '', sources = new Map()) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isSymbolicLink()) throw new Error(`source symlinks are not supported: ${path}`);
    if (item.isDirectory()) await loadSources(join(directory, item.name), path, sources);
    else if (['.ets', '.ts', '.js', '.mjs'].includes(extname(item.name))) sources.set(path, await readFile(join(directory, item.name), 'utf8'));
  }
  return sources;
}

export async function checkNativeRepository(root) {
  const main = join(root, 'entry', 'src', 'main');
  const module = parseManifest(await readFile(join(main, 'module.json5'), 'utf8')).module;
  const profile = /^\$profile:([a-zA-Z_]\w*)$/.exec(module.pages)?.[1];
  if (!profile || !Array.isArray(module.abilities) || module.abilities.length === 0) throw new Error('missing module entry configuration');
  const pages = parseManifest(await readFile(join(main, 'resources', 'base', 'profile', `${profile}.json`), 'utf8'));
  if (!Array.isArray(pages.src) || pages.src.length === 0) throw new Error('missing configured pages');
  const entries = [...module.abilities, ...(module.extensionAbilities ?? [])].map(item => {
    if (typeof item.srcEntry !== 'string' || !item.srcEntry.startsWith('./ets/') || item.srcEntry.includes('..')) throw new Error('invalid configured ability source');
    return item.srcEntry.slice(6);
  });
  for (const page of pages.src) {
    if (typeof page !== 'string' || page.startsWith('/') || page.includes('..')) throw new Error('invalid configured page source');
    entries.push(page.endsWith('.ets') ? page : `${page}.ets`);
  }
  return analyzeNativeBoundaries({ sources: await loadSources(join(main, 'ets')), entries });
}

async function main(args) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), json = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--json') json = true;
    else if (args[index] === '--root' && args[index + 1]) root = resolve(args[++index]);
    else throw new Error('usage: node tools/verify-native-boundaries.mjs [--root <repository>] [--json]');
  }
  const result = await checkNativeRepository(root);
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Native boundaries: ${result.ok ? 'PASS' : 'FAIL'}; ${result.modules} modules, ${result.reachable.length} reachable, ${result.entries.length} configured entries`);
    for (const row of result.violations) console.log(`${row.path}:${row.line} ${row.code}: ${row.detail}`);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`Native boundary scan failed: ${error.message}`); process.exitCode = 2; });
}
