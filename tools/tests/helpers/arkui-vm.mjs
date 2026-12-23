import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
export const readEts = path => readFileSync(new URL('../../../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
export function method(source, name) {
  const match = new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm').exec(source);
  assert.ok(match, `production method ${name} exists`);
  return source.slice(match.index, source.indexOf('\n  }', match.index) + 4);
}
function closing(source, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
    else if (['"', "'", '`'].includes(c)) quote = c;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  throw new Error('Unbalanced UI syntax');
}
export function lower(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Column|Row|Stack|Scroll|Button|NavDestination|List|ListItem|ListItemGroup|Refresh|Flex|RelativeContainer|HdsNavigation)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
export function uiFixture(globals = {}) {
  const nodes = [], parents = [];
  const context = vm.createContext({ $r: x => x, ForEach: (items, render) => items.forEach(render), ...globals });
  const component = name => (...args) => {
    const child = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    const node = { name, args, props: {}, parent: parents.at(-1) }; nodes.push(node);
    if (child) { parents.push(node); child(); parents.pop(); }
    const chain = new Proxy({}, { get: (_, key) => (...values) => { node.props[key] = values[0]; return chain; } });
    return chain;
  };
  for (const name of ['Column', 'Row', 'Stack', 'Scroll', 'Text', 'Button', 'SymbolGlyph', 'Blank', 'Divider', 'NavDestination', 'LoadingProgress']) context[name] = component(name);
  for (const name of ['SafeAreaType', 'SafeAreaEdge', 'HorizontalAlign', 'VerticalAlign', 'BarState', 'EdgeEffect', 'Alignment', 'FlexAlign', 'FontWeight', 'TextOverflow', 'Color', 'ButtonType']) context[name] ??= new Proxy({}, { get: (_, k) => k });
  const run = code => vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  const load = path => run(readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, ''));
  return { context, nodes, component, run, load };
}
