import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const stripImports = source => source
  .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
  .replace(/^export /gm, '');

// Lower only ArkUI container syntax; execute production builders and click handlers.
function lowerContainers(source) {
  const edits = [];
  for (const match of source.matchAll(/\b(?:Scroll|Column|Row)\(\)\s*\{/g)) {
    const open = match.index + match[0].lastIndexOf('{');
    let depth = 1, quote = '', end = open + 1;
    for (; depth > 0 && end < source.length; end++) {
      const char = source[end];
      if (quote) { if (char === '\\') end++; else if (char === quote) quote = ''; }
      else if (['"', "'", '`'].includes(char)) quote = char;
      else if (char === '{') depth++;
      else if (char === '}') depth--;
    }
    assert.equal(depth, 0, 'balanced ArkUI container');
    edits.push([match.index, open + 1, match[0].replace(/\(\)\s*\{$/, '(() => {')]);
    edits.push([end - 1, end, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) {
    source = source.slice(0, start) + value + source.slice(end);
  }
  return source;
}

function fixture() {
  const nodes = [], stack = [], persisted = new Map();
  let reconciles = 0;
  const chain = node => new Proxy({}, { get: (_target, key) => (...args) => {
    node[key] = args[0];
    return chain(node);
  } });
  const primitive = kind => (...args) => {
    const node = { kind, value: typeof args[0] === 'function' ? undefined : args[0], children: [] };
    if (stack.length > 0) stack.at(-1).children.push(node);
    nodes.push(node);
    if (typeof args.at(-1) === 'function') {
      stack.push(node);
      args.at(-1)();
      stack.pop();
    }
    return chain(node);
  };
  const platformStore = {
    getSync: (key, fallback) => persisted.get(key) ?? fallback,
    putSync: (key, value) => persisted.set(key, value), flush() {}
  };
  const context = vm.createContext({
    Log: { i() {}, e() {} }, preferences: { getPreferencesSync: () => platformStore },
    CurrentSite: { reconcile: () => reconciles++ }, promptToast() {},
    $r: value => value, ForEach: (items, render) => items.forEach(render),
    FontWeight: { Bold: 1, Medium: 2 }, Color: { White: 'white' }, ButtonType: { Normal: 1 },
    TextAlign: { Center: 1 }, HorizontalAlign: { Start: 1, Center: 2 },
    BarState: { Off: 0 }, Alignment: { Top: 1 }, EnterKeyType: { Done: 1 }
  });
  for (const kind of ['Scroll', 'Column', 'Row', 'Text', 'Image', 'TextInput', 'Button', 'SymbolGlyph', 'Divider']) {
    context[kind] = primitive(kind);
  }
  const run = source => vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  for (const [file, names] of [
    ['services/site/SiteUrl.ets', 'SiteUrl'],
    ['services/site/ForumProvider.ets', 'ForumProvider'],
    ['services/site/ForumPrefs.ets', `ForumPrefs, FORUM_SUGGESTIONS,
      getOnboardingForumSuggestions: typeof getOnboardingForumSuggestions === 'undefined'
        ? undefined : getOnboardingForumSuggestions`]
  ]) {
    Object.assign(context, run(`(() => { ${stripImports(read(file))}\nreturn { ${names} }; })()`));
  }
  const pageSource = stripImports(read('views/pages/ForumOnboardingPage.ets'))
    .replace(/^@Component\s*$/gm, '').replace(/\bstruct ForumOnboardingPage/, 'class ForumOnboardingPage')
    .replace(/@State\s+/g, '').replace(/^\s*@Builder\s*$/gm, '');
  const page = run(`${lowerContainers(pageSource)}\nnew ForumOnboardingPage()`);
  page.getUIContext = () => ({ getHostContext: () => ({}) });
  function render() { nodes.length = 0; page.build(); return nodes; }
  const forums = () => JSON.parse(persisted.get('native_forums') ?? '[]');
  render();
  return { page, nodes, render, forums, reconciles: () => reconciles,
    texts: () => nodes.filter(node => node.kind === 'Text').map(node => node.value) };
}

const textOf = node => [node.kind === 'Text' ? node.value : '', ...node.children.map(textOf)].join(' ');

test('first run renders Linux.DO before manual entry without adding a forum or starting a session', () => {
  const f = fixture();
  assert.ok(f.texts().includes('Linux.DO'));
  assert.ok(!f.texts().includes('不可躺'), 'alternate forums are not initial recommendations');
  assert.ok(f.texts().some(value => value.includes('非官方') && value.includes('第三方')));
  const linuxIndex = f.nodes.findIndex(node => node.kind === 'Text' && node.value === 'Linux.DO');
  assert.ok(linuxIndex < f.nodes.findIndex(node => node.kind === 'TextInput'));
  assert.deepEqual(f.forums(), []);
  assert.equal(f.reconciles(), 0);
});

test('explicit expansion and collapse preserve manual input and never add a site', () => {
  const f = fixture();
  f.nodes.find(node => node.kind === 'TextInput').onChange('discuss.example.test');
  const expand = f.nodes.find(node => node.kind === 'Button' && /其他论坛/.test(node.value));
  assert.ok(expand, 'provide an explicit other-forums control');
  expand.onClick(); f.render();
  assert.ok(f.texts().includes('不可躺'));
  assert.ok(f.texts().includes('吾爱破解'));
  assert.ok(f.texts().includes('Linux.DO'));
  f.nodes.find(node => node.kind === 'Button' && /收起/.test(node.value)).onClick(); f.render();
  assert.ok(!f.texts().includes('不可躺'));
  assert.equal(f.nodes.find(node => node.kind === 'TextInput').value.text, 'discuss.example.test');
  assert.deepEqual(f.forums(), []);
  assert.equal(f.reconciles(), 0);
});

test('selecting Linux.DO adds exactly that forum and enters only on the user action', () => {
  const f = fixture();
  const linux = f.nodes.find(node => typeof node.onClick === 'function' && textOf(node).includes('Linux.DO'));
  assert.ok(linux, 'recommendation is actionable');
  linux.onClick();
  assert.deepEqual(f.forums().map(({ name, baseUrl }) => ({ name, baseUrl })),
    [{ name: 'Linux.DO', baseUrl: 'https://linux.do' }]);
  assert.equal(f.reconciles(), 1);
});

test('manual forum entry remains available without expanding other suggestions', () => {
  const f = fixture();
  f.nodes.find(node => node.kind === 'TextInput').onChange('discuss.example.test');
  f.render();
  const add = f.nodes.find(node => node.kind === 'Button' && node.value === '添加并进入');
  assert.equal(add.enabled, true);
  add.onClick();
  assert.equal(f.forums()[0].baseUrl, 'https://discuss.example.test');
  assert.equal(f.reconciles(), 1);
});
