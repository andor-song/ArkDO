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
  for (const match of source.matchAll(/\b(?:Column|Row|Stack|Scroll|Button|NavDestination|List|ListItem|ListItemGroup|Refresh|Flex|RelativeContainer|HdsNavigation|Badge)\(/g)) {
    const open = match.index + match[0].length - 1, end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}
// A programmatic close and the end of ArkUI's exit transition are separate events.
export function rootSheetDisappear(f, root = f.page) {
  const source = readEts('views/pages/RootTabPage');
  const bind = source.slice(source.indexOf('    .bindSheet('));
  const callback = bind.slice(bind.indexOf('onDisappear:'), bind.indexOf('\n    })'));
  return f.run(`(function() { return ({ ${callback} }).onDisappear; })`).call(root);
}

export function uiFixture(globals = {}) {
  const nodes = [], parents = [];
  const context = vm.createContext({ setTimeout, clearTimeout, $r: x => x, ForEach: (items, render) => items.forEach(render), ...globals });
  const component = name => (...args) => {
    const child = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    const node = { name, args, props: {}, parent: parents.at(-1) }; nodes.push(node);
    if (child) { parents.push(node); child(); parents.pop(); }
    const chain = new Proxy({}, { get: (_, key) => (...values) => { node.props[key] = values[0]; return chain; } });
    return chain;
  };
  for (const name of ['Column', 'Row', 'Stack', 'Scroll', 'Text', 'Button', 'SymbolGlyph', 'Blank', 'Divider', 'NavDestination', 'LoadingProgress']) context[name] = component(name);
  for (const name of ['SafeAreaType', 'SafeAreaEdge', 'HorizontalAlign', 'VerticalAlign', 'BarState', 'EdgeEffect', 'Alignment', 'FlexAlign', 'FontWeight', 'TextOverflow', 'Color', 'ButtonType']) context[name] ??= new Proxy({}, { get: (_, k) => k });
  const moduleSource = path => readEts(path).replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '').replace(/^export /gm, '');
  const evaluate = code => vm.runInContext(stripTypeScriptTypes(code, { mode: 'transform' }), context);
  let rcpPoolLoaded = false, clearanceLoaded = false;
  const run = code => {
    if (/\bRcpSession(?:Pool|Lease)\b/.test(code) && !/\bclass\s+RcpSessionPool\b/.test(code) && !rcpPoolLoaded) {
      rcpPoolLoaded = true;
      Object.assign(context, evaluate(`(() => { ${moduleSource('services/network/RcpSessionPool')}; return { RcpSessionLease, RcpSessionPool }; })()`));
    }
    if (/\bNativeClearanceContext\b/.test(code) && !/\bclass\s+NativeClearanceContext\b/.test(code) && !clearanceLoaded) {
      clearanceLoaded = true;
      // Most UI fixtures predate this process-only network context. Supply the
      // missing CurrentSite API while preserving any fixture's live epoch/site.
      const site = context.CurrentSite ??= { epoch: 0, isLinuxDo: true };
      site.epoch ??= 0;
      if (!('baseUrl' in site)) Object.defineProperty(site, 'baseUrl', { get: () => site.isLinuxDo === false ? '' : 'https://linux.do' });
      site.isCurrentEpoch ??= epoch => site.epoch === epoch;
      Object.assign(context, evaluate(`(() => { ${moduleSource('services/network/NativeClearanceContext')}; return { NativeClearanceContext }; })()`));
    }
    if (/\bclass\s+NativeClearanceContext\b/.test(code)) clearanceLoaded = true;
    if (/\bclass\s+RcpSessionPool\b/.test(code)) rcpPoolLoaded = true;
    return evaluate(code);
  };
  const load = path => {
    if (/(?:NativeRcpTransport|NativeBinaryTransport|StrictDohRequest|DohManager)$/.test(path) && !rcpPoolLoaded) load('services/network/RcpSessionPool');
    if (path === 'services/network/RcpSessionPool' && rcpPoolLoaded) return;
    if (path === 'services/network/NativeClearanceContext' && clearanceLoaded) return;
    return run(moduleSource(path));
  };
  return { context, nodes, component, run, load };
}
