#!/usr/bin/env node
/**
 * Read-only integrity gate for entry/src/test, not Hypium compilation or an
 * exported-symbol/method-signature check. Never evaluates module or suite code.
 * The registry deliberately supports only default imports and a straight-line
 * default function of zero-argument calls; other syntax fails closed.
 */
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanModule } from './verify-native-boundaries.mjs';

const LIST = 'entry/src/test/List.test.ets';
const EXTENSIONS = ['.ets', '.ts', '.js'];
const ID = '[$A-Z_a-z][$\\w]*';
// Consume trivia independently of the next token. A block comment ends at its first */.
const TRIVIA = new RegExp(String.raw`^(?:\s|//[^\r\n\u2028\u2029]*|/\*(?:[^*]|\*(?!/))*\*/)*`);
const skipTrivia = (source, index) => index + TRIVIA.exec(source.slice(index))[0].length;
const lineAt = (source, index) => source.slice(0, index).split(/\r\n|[\r\n\u2028\u2029]/).length;

function candidates(from, specifier) {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  if (base === '..' || base.startsWith('../') || base.startsWith('/')) return [];
  return EXTENSIONS.includes(posix.extname(base)) ? [base] :
    EXTENSIONS.flatMap(extension => [base + extension, `${base}/index${extension}`]);
}

// scanModule intentionally exposes imports/diagnostics, not its private tokens.
// Probe the lexical context at a candidate keyword using its existing require
// diagnostic: appending an identifier cannot close a string/comment/regex/raw
// template. Only a code-context probe adds that diagnostic. This reuses the
// actual lexer without copying it, evaluating code, or editing shared helpers.
function codeAt(source, end) {
  const prefix = source.slice(0, end);
  const count = text => scanModule(text).diagnostics.filter(row => row.code === 'unsupported-require').length;
  return count(`${prefix} require`) > count(prefix);
}

function isSuite(source, path, add) {
  let defaults = 0;
  for (const match of source.matchAll(/\bexport\b/g)) {
    const end = match.index + match[0].length;
    if (!codeAt(source, end)) continue;
    const start = skipTrivia(source, end);
    const tail = source.slice(start);
    if (/^default\b/.test(tail)) defaults++;
    // Re-exported suites are not the current contract. Do not silently classify
    // one as a helper if a future edit changes a suite to a re-export.
    else if (tail[0] === '{' || tail[0] === '*') {
      // Named-only helpers are fine; default-bearing or quoted export aliases
      // fail closed. Use the same lexical probe for comments inside the list.
      for (const token of tail.matchAll(/[};'"]|\b(?:default|from)\b/g)) {
        const quoted = token[0] === "'" || token[0] === '"';
        if (!codeAt(source, start + token.index + (quoted ? 0 : token[0].length))) continue;
        if (token[0] === 'from' && tail[0] === '{') continue; // may be a named alias
        if (token[0] === 'default' || quoted) add(path, 'unsupported-suite-export',
          'use a direct default export for a local suite', lineAt(source, match.index));
        break;
      }
    }
  }
  if (defaults > 1) add(path, 'unsupported-suite-export', 'multiple default exports');
  return defaults > 0;
}

function parseRegistry(source) {
  let index = 0;
  const imports = [], calls = [];
  const skip = () => { index = skipTrivia(source, index); };
  const take = pattern => {
    skip();
    const match = new RegExp(`^(?:${pattern})`).exec(source.slice(index));
    if (match) index += match[0].length;
    return match;
  };
  const need = pattern => {
    const match = take(pattern);
    if (!match) throw new Error(`expected ${pattern} at line ${lineAt(source, index)}`);
    return match;
  };
  while (take('import\\b')) {
    const line = lineAt(source, index), binding = need(ID)[0];
    need('from\\b');
    const literal = need(String.raw`(['"])([^'"\\\r\n]+)\1`);
    need(';');
    imports.push({ binding, specifier: literal[2], line });
  }
  need('export\\b'); need('default\\b'); need('function\\b'); need(ID);
  need('\\('); need('\\)'); need('\\{');
  while (!take('\\}')) {
    const binding = need(ID)[0], line = lineAt(source, index);
    need('\\('); need('\\)'); need(';');
    calls.push({ binding, line });
  }
  skip();
  if (index !== source.length) throw new Error(`unexpected trailing syntax at line ${lineAt(source, index)}`);
  return { imports, calls };
}

export function analyzePlatformTests({ sources, listPath = LIST }) {
  const violations = [], suites = [], registrations = [];
  const add = (path, code, detail, line = 1, extra = {}) =>
    violations.push({ path, code, line, detail, ...extra });
  const testRoot = `${posix.dirname(listPath)}/`;
  for (const [path, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    const scanned = scanModule(source);
    for (const row of scanned.diagnostics) add(path, row.code, row.detail, row.line);
    for (const row of scanned.imports) {
      if (!row.specifier.startsWith('.')) continue; // SDK/package imports are external.
      if (!candidates(path, row.specifier).some(target => sources.has(target))) {
        add(path, 'missing-relative-import', row.specifier, row.line,
          { target: posix.normalize(posix.join(posix.dirname(path), row.specifier)) });
      }
    }
    if (path !== listPath && path.startsWith(testRoot) && path.endsWith('.test.ets') && isSuite(source, path, add)) {
      suites.push(path);
    }
  }
  if (!sources.has(listPath)) add(listPath, 'missing-list', 'local Hypium registry is missing');
  else {
    let registry;
    try { registry = parseRegistry(sources.get(listPath)); }
    catch (error) { add(listPath, 'unsupported-registry-syntax', error.message); }
    if (registry) {
      const bindings = new Map();
      for (const item of registry.imports) {
        if (bindings.has(item.binding)) add(listPath, 'duplicate-import-binding', item.binding, item.line);
        const target = item.specifier.startsWith('.') ?
          candidates(listPath, item.specifier).find(path => sources.has(path)) : undefined;
        bindings.set(item.binding, target);
      }
      const registered = new Set();
      for (const call of registry.calls) {
        const target = bindings.get(call.binding);
        if (!suites.includes(target)) add(listPath, 'dangling-registration', call.binding, call.line);
        else {
          registrations.push({ ...call, target });
          if (registered.has(target)) add(listPath, 'duplicate-registration', target, call.line);
          registered.add(target);
        }
      }
    }
  }
  for (const suite of suites) {
    if (!registrations.some(row => row.target === suite)) add(suite, 'missing-registration', `not called by ${listPath}`);
  }
  violations.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.code.localeCompare(b.code));
  return { ok: violations.length === 0, modules: sources.size, suites, registrations, violations };
}

export async function checkPlatformRepository(root) {
  root = await realpath(root);
  const sources = new Map(), queue = [];
  const excluded = path => path.split('/').some(part => ['node_modules', 'oh_modules', '.git', 'build', '.hvigor'].includes(part));
  async function isSource(path) {
    if (excluded(path)) return false;
    const absolute = join(root, path);
    try {
      if (!(await stat(absolute)).isFile()) return false;
      if (await realpath(absolute) !== absolute) throw new Error(`source symlink is not supported: ${path}`);
      return true;
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false;
      throw error;
    }
  }
  async function discover(path) {
    for (const item of (await readdir(join(root, path), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${path}/${item.name}`;
      if (item.isSymbolicLink()) throw new Error(`source symlink is not supported: ${child}`);
      if (excluded(child)) continue;
      if (item.isDirectory()) await discover(child);
      else if (EXTENSIONS.includes(extname(child))) queue.push(child);
    }
  }
  await discover(posix.dirname(LIST));
  for (let index = 0; index < queue.length; index++) {
    const path = queue[index];
    if (sources.has(path)) continue;
    const source = await readFile(join(root, path), 'utf8');
    sources.set(path, source);
    for (const row of scanModule(source).imports) {
      if (!row.specifier.startsWith('.')) continue;
      for (const target of candidates(path, row.specifier)) {
        if (await isSource(target)) { queue.push(target); break; }
      }
    }
  }
  return analyzePlatformTests({ sources });
}

async function main(args) {
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), json = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--json') json = true;
    else if (args[index] === '--root' && args[index + 1]) root = resolve(args[++index]);
    else throw new Error('usage: node tools/verify-platform-tests.mjs [--root <repository>] [--json]');
  }
  const result = await checkPlatformRepository(root);
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Platform tests: ${result.ok ? 'PASS' : 'FAIL'}; ${result.modules} modules, ${result.suites.length} suites, ${result.registrations.length} registrations`);
    for (const row of result.violations) console.log(`${row.path}:${row.line} ${row.code}: ${row.detail}`);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`Platform test scan failed: ${error.message}`); process.exitCode = 2; });
}
