import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Break caught: an unavailable gate or a lexer that silently drops a real Web
// dependency could certify a hidden host. Fixtures are inputs to the actual
// executable scanner, not exact-source assertions about application code.
const api = await import('../verify-native-boundaries.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return undefined;
  throw error;
});

function scan(source) {
  assert.equal(typeof api?.scanModule, 'function', 'native boundary scanner must exist');
  return api.scanModule(source);
}

function analyze(sources, options = {}) {
  assert.equal(typeof api?.analyzeNativeBoundaries, 'function', 'native boundary analyzer must exist');
  return api.analyzeNativeBoundaries({ sources: new Map(Object.entries(sources)), entries: ['pages/Index.ets'], ...options });
}

test('scanner follows multiline imports, reexports, side effects and literal dynamic imports', () => {
  const actual = scan(`
    import type { X } from './types';
    import {
      Client as Native
    } from './client';
    import './setup';
    export { Native } from './barrel';
    export * from './all';
    async function load() { return import('./lazy'); }
  `);
  assert.deepEqual(actual.imports.map(row => [row.kind, row.specifier]), [
    ['static', './types'], ['static', './client'], ['static', './setup'],
    ['reexport', './barrel'], ['reexport', './all'], ['dynamic', './lazy']
  ]);
  assert.deepEqual(actual.diagnostics, []);
});

test('scanner ignores fake imports and Web calls in comments, strings and regex literals', () => {
  const actual = scan(`
    // import web from '@kit.ArkWeb'; Web({});
    /* export * from './hidden'; Web({}); */
    const text = "import web from '@kit.ArkWeb'; Web({})";
    const pattern = /import('hidden')|Web\\([/]/g;
    if (ready) /Web\\(import\\(/.test(text);
    const divided = total / count / scale;
    import { good } from './real';
  `);
  assert.deepEqual(actual.imports.map(row => row.specifier), ['./real']);
  assert.deepEqual(actual.capabilities, []);
  assert.deepEqual(actual.diagnostics, []);
});

test('scanner ignores template raw text but scans nested interpolation expressions', () => {
  const source = '`Web({}); import("fake") ${(() => { return import("./inside"); })()} ' +
    '${`raw ${Web({ src: "about:blank" })}`} tail`';
  const actual = scan(source);
  assert.deepEqual(actual.imports.map(row => row.specifier), ['./inside']);
  assert.deepEqual(actual.capabilities.map(row => row.name), ['Web']);
  assert.deepEqual(actual.diagnostics, []);
});

test('escaped import specifiers and constant template imports cannot hide ArkWeb', () => {
  const actual = scan(String.raw`import web from '@kit.Ark\u0057eb'; import(\`@ohos.web.webview\`);`.replaceAll('\\`', '`'));
  assert.deepEqual(actual.imports.map(row => row.specifier), ['@kit.ArkWeb', '@ohos.web.webview']);
  assert.deepEqual(actual.diagnostics, []);
});

test('expression-dependent imports fail closed instead of vanishing from the graph', () => {
  const actual = scan('import(path); import(`./pages/${name}`);');
  assert.deepEqual(actual.diagnostics.map(row => row.code), ['nonliteral-import', 'nonliteral-import']);
});

for (const [name, source] of [
  ['comment', '/* unfinished'], ['string', 'const x = "unfinished'],
  ['template', 'const x = `unfinished ${x}'], ['regex', 'const x = /unfinished[abc/']
]) {
  test(`unfinished ${name} produces a diagnostic rather than a clean certificate`, () => {
    const actual = scan(source);
    assert.ok(actual.diagnostics.some(row => row.code === 'lexical-error'));
  });
}

test('line reporting retains source positions after multiline comments and templates', () => {
  const actual = scan('/* one\ntwo */\nconst x = `a\nb`;\nWeb({});\nimport web from "@kit.ArkWeb";');
  assert.equal(actual.capabilities[0].line, 5);
  assert.equal(actual.imports[0].line, 6);
});

test('graph follows reexports, cycles and dynamic dependencies from every entry', () => {
  const actual = analyze({
    'pages/Index.ets': "import { x } from '../services/start';",
    'pages/PublicReader.ets': "import('../services/lazy');",
    'services/start.ets': "export * from './barrel';",
    'services/barrel/index.ets': "export { x } from '../start';",
    'services/lazy.ets': 'export const x = 1;',
    'services/orphan.ets': 'export const y = 2;'
  }, { entries: ['pages/Index.ets', 'pages/PublicReader.ets'] });
  assert.equal(actual.ok, true);
  assert.deepEqual(actual.reachable, [
    'pages/Index.ets', 'pages/PublicReader.ets', 'services/barrel/index.ets',
    'services/lazy.ets', 'services/start.ets'
  ]);
});

test('direct and aliased ArkWeb imports outside the visible boundary are violations', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../services/hidden';",
    'services/hidden.ets': "import { webview as hidden } from '@kit.ArkWeb';"
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => [row.code, row.path]), [
    ['web-import', 'services/hidden.ets']
  ]);
});

for (const file of ['network/DohManager', 'web/WebSessionManager', 'web/LoginKeyboardBridge']) {
  test(`legacy service ${file} cannot import either Web SDK spelling`, () => {
    const path = `services/${file}.ets`;
    const actual = analyze({ 'pages/Index.ets': '', [path]: "import '@kit.ArkWeb'; import '@ohos.web.webview';" });
    assert.deepEqual(actual.violations.map(row => row.code), ['web-import', 'web-import']);
  });
}

for (const boundary of ['platform/web/VisibleWebDns', 'platform/web/WebSessionManager', 'platform/web/LoginKeyboardBridge',
  'views/components/CreditLoginView', 'views/pages/WebViewPage', 'views/pages/LoginPage', 'views/pages/CfChallengePage']) {
  test(`native service cannot acquire ${boundary} via a dynamic import and a re-export`, () => {
    const actual = analyze({
      'pages/Index.ets': '',
      'services/network/Native.ets': "import('../../shared/Indirect');",
      'shared/Indirect.ets': `export * from '../${boundary}';`,
      [`${boundary}.ets`]: "import '@kit.ArkWeb';"
    });
    assert.deepEqual(actual.violations.map(row => [row.code, row.chain]), [
      ['service-web-dependency', ['services/network/Native.ets', 'shared/Indirect.ets', `${boundary}.ets`]]
    ]);
  });
}

test('platform adapters cannot mount Web or install a JS proxy, even indirectly from the navigation root', () => {
  const path = 'platform/web/VisibleWebDns.ets';
  const actual = analyze({ 'pages/Index.ets': "import '../platform/web/VisibleWebDns';",
    [path]: "import { webview } from '@kit.ArkWeb'; Web({}).javaScriptProxy({});" });
  assert.deepEqual(actual.violations.map(row => row.code), ['privileged-web-proxy', 'web-capability']);
});

test('the app may use native services and supply a Web DNS port from the UI, not vice versa', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../views/pages/WebViewPage'; import '../services/network/DohManager';",
    'views/pages/WebViewPage.ets': "import '../../platform/web/VisibleWebDns'; Web({});",
    'platform/web/VisibleWebDns.ets': `import { webview } from '@kit.ArkWeb';
      import type { WebDnsPort } from '../../services/network/DohManager'; webview.WebviewController.initializeWebEngine();`,
    'services/network/DohManager.ets': 'export interface WebDnsPort {}'
  });
  assert.deepEqual(actual.violations, []);
});

test('all-source scan catches Web in unreachable orphan modules as well as imported modules', () => {
  const actual = analyze({
    'pages/Index.ets': 'struct Index { build() { Text("native") } }',
    'views/Hidden.ets': 'struct Hidden { build() { Web({ src: "about:blank" }) } }'
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.reachable, ['pages/Index.ets']);
  assert.deepEqual(actual.violations.map(row => [row.code, row.path, row.detail]), [
    ['web-capability', 'views/Hidden.ets', 'Web']
  ]);
});

test('visible boundaries allow Web but never grant permission to their dependencies', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../views/pages/WebViewPage';",
    'views/pages/WebViewPage.ets': "import web from '@kit.ArkWeb'; import '../../services/hidden'; Web({});",
    'services/hidden.ets': 'const Controller = WebviewController;'
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => [row.code, row.path, row.detail]), [
    ['web-capability', 'services/hidden.ets', 'WebviewController']
  ]);
});

test('privileged JS proxies are prohibited even in the explicit general webpage', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../views/pages/WebViewPage';",
    'views/pages/WebViewPage.ets': 'Web({}).javaScriptProxy({ object: bridge });'
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => row.code), ['privileged-web-proxy']);
});

test('computed import and require cannot bypass a successful dependency scan', () => {
  const actual = analyze({
    'pages/Index.ets': 'import(route); const x = require("@kit.ArkWeb");'
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => row.code).sort(), ['nonliteral-import', 'unsupported-require']);
});

test('broken local imports and missing entries fail closed with useful paths', () => {
  const actual = analyze({ 'pages/Index.ets': "export * from '../missing';" }, {
    entries: ['pages/Index.ets', 'entryability/Missing.ets']
  });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => [row.code, row.path]).sort(), [
    ['missing-entry', 'entryability/Missing.ets'], ['unresolved-import', 'pages/Index.ets']
  ]);
});

test('retired hidden-host files fail the gate even when empty and unreachable', () => {
  const actual = analyze({ 'pages/Index.ets': '', 'views/components/ArkWebHost.ets': '' });
  assert.equal(actual.ok, false);
  assert.deepEqual(actual.violations.map(row => row.code), ['retired-compatibility-file']);
});

// Break caught: restoring a dormant cookie backup service or the Connect DOM
// scraper must fail the default gate even without imports, Web syntax or contents.
// Literal paths are intentional: deriving them from the retired list would let
// a missing entry erase its own regression case.
for (const path of [
  'services/session/AuthTokenStore.ets', 'services/session/AuthSecretStore.ets',
  'services/connect/ConnectLevelParser.ets'
]) {
  test(`retired orphan ${path} fails the gate even when empty and unreachable`, () => {
    const actual = analyze({ 'pages/Index.ets': '', [path]: '' });
    assert.equal(actual.ok, false);
    assert.deepEqual(actual.reachable, ['pages/Index.ets']);
    assert.deepEqual(actual.violations.map(row => [row.code, row.path, row.line]), [
      ['retired-compatibility-file', path, 1]
    ]);
  });
}

// A detached reader can contain only a JS template, with no Web import. The
// release graph alone must not certify a reinstated reader tree or provider.
for (const path of [
  'services/site/ForumProvider.ets', 'services/site/reader/alt/Extract.ts',
  'services/site/nexus/Read.js', 'services/site/discuz/Form.mjs',
  'views/pages/SiteDraftsPage.ets', 'views/pages/SiteLibraryPage.ets',
  'views/components/NexusImage.ets'
]) {
  test(`a dormant alternate reader at ${path} fails the default gate`, () => {
    const actual = analyze({ 'pages/Index.ets': '', [path]: 'export const script = `document.title`;' });
    assert.deepEqual(actual.violations.map(row => [row.code, row.path]), [['retired-compatibility-file', path]]);
    assert.equal(actual.ok, false);
  });
}

test('upgrade preferences, native drafts and the standalone reader remain permitted', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../services/site/ForumPrefs'; import '../views/pages/DraftsPage';",
    'services/site/ForumPrefs.ets': '', 'views/pages/DraftsPage.ets': '', 'pages/PublicReader.ets': ''
  }, { entries: ['pages/Index.ets', 'pages/PublicReader.ets'] });
  assert.equal(actual.ok, true);
  assert.equal(actual.reachable.length, 4);
});

test('business services cannot acquire a concrete bridge through a barrel', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../services/topic/TopicService';",
    'services/topic/TopicService.ets': "import { client } from '../facade';",
    'services/facade.ets': "export { client } from './network/ArkWebNetworkBridge';",
    'services/network/ArkWebNetworkBridge.ets': 'export const client = {};'
  });
  assert.equal(actual.ok, false);
  assert.ok(actual.violations.some(row => row.code === 'concrete-transport-dependency' &&
    row.path === 'services/topic/TopicService.ets' &&
    row.chain.join(' -> ') === 'services/topic/TopicService.ets -> services/facade.ets -> services/network/ArkWebNetworkBridge.ets'));
});

test('business services may depend on pure interfaces and native network implementations remain reachable', () => {
  const actual = analyze({
    'pages/Index.ets': "import '../services/network/ArkWebNetworkBridge'; import '../services/topic/TopicService';",
    'services/network/ArkWebNetworkBridge.ets': "import { Native } from './Native';",
    'services/network/Native.ets': 'export const Native = {};',
    'services/network/JsonNetworkClient.ets': 'export interface JsonNetworkClient {}',
    'services/topic/TopicService.ets': "import type { JsonNetworkClient } from '../network/JsonNetworkClient';"
  });
  assert.equal(actual.ok, true);
  assert.deepEqual(actual.violations, []);
});

// Break caught: a CLI that ignores the module's actual abilities/pages could
// miss an alternate startup path while certifying only pages/Index.
test('executable gate discovers every configured ability, extension and page, and exits nonzero on hidden Web', async t => {
  assert.equal(typeof api?.analyzeNativeBoundaries, 'function', 'native boundary analyzer must exist');
  const root = await mkdtemp(join(tmpdir(), 'arkdo-native-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path, content) => { const file = join(root, path); await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, content); };
  await put('entry/src/main/module.json5', `{
    // The scanner must not strip comment-like text inside strings.
    "module": {"pages":"$profile:main_pages", "description":"https://linux.do/*page*/",
      "abilities":[{"srcEntry":"./ets/entryability/Main.ets"},{"srcEntry":"./ets/entryability/Reader.ets"}],
      "extensionAbilities":[{"srcEntry":"./ets/backup/Backup.ets"}],},
  }`);
  await put('entry/src/main/resources/base/profile/main_pages.json', '{"src":["pages/Index","pages/Other"]}');
  for (const path of ['entryability/Main.ets', 'entryability/Reader.ets', 'backup/Backup.ets', 'pages/Index.ets', 'pages/Other.ets']) {
    await put(`entry/src/main/ets/${path}`, 'export const native = true;');
  }
  const cli = new URL('../verify-native-boundaries.mjs', import.meta.url);
  const run = () => spawnSync(process.execPath, [fileURLToPath(cli), '--root', root, '--json'], { encoding: 'utf8' });
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(JSON.parse(clean.stdout).entries, [
    'backup/Backup.ets', 'entryability/Main.ets', 'entryability/Reader.ets', 'pages/Index.ets', 'pages/Other.ets'
  ]);
  await put('entry/src/main/ets/orphans/Hidden.ets', 'Web({});');
  const hidden = run();
  assert.equal(hidden.status, 1, hidden.stderr);
  assert.equal(JSON.parse(hidden.stdout).violations[0].path, 'orphans/Hidden.ets');
});

// R1 break caught: choosing the regex lexical goal after an expression ending
// must not swallow executable division operands (especially postfix updates).
for (const [name, expression] of [
  ['postfix increment', 'n++'], ['postfix decrement', 'n--'],
  ['parenthesized expression', '(n + 1)'], ['array access', '[n][0]'],
  ['call expression', 'Number(n)'], ['number', '4'], ['string', '"4"'],
  ['template', '`4`'], ['regex member', '/4/.source.length'],
  ['keyword property', 'obj.return'], ['control-named method', 'obj.if(n)'],
  ['ArkTS non-null assertion', 'n!']
]) {
  test(`R1 division after ${name} retains executable imports and Web calls`, () => {
    const source = `let n = 4; const ratio = ${expression} / (import("@kit.ArkWeb"), Web({}), 1) / 2;`;
    const actual = scan(source);
    assert.deepEqual(actual.imports.map(row => [row.kind, row.specifier]), [['dynamic', '@kit.ArkWeb']]);
    assert.deepEqual(actual.capabilities.map(row => row.name), ['Web']);
    assert.deepEqual(actual.diagnostics, []);
    const result = analyze({ 'pages/Index.ets': source });
    assert.equal(result.ok, false);
    assert.deepEqual(result.violations.map(row => row.code).sort(), ['web-capability', 'web-import']);
  });
}

// R1 controls catch the opposite bug: blanket slash rejection or treating a
// genuine regex body as executable source. No fixture is evaluated.
test('R1 ordinary division and true regex literals stay clean', () => {
  const source = String.raw`
    let n = 8; n++; n--; ++n; --n;
    const ratio = n++ / 2 / n--;
    const asserted = n! / 2;
    const a = /Web\(import\("@kit.ArkWeb"\)\)|require/g;
    if (ready) /Web|registerJavaScriptProxy|require/.test(text);
    function match() { return /Web|import|require/; }
    const b = ready ? /Web/ : /require/;
    const c = n++ + /Web|import/.source.length;
    const d = !/Web|require/.test(text);
    const e = n != /Web/.source.length;
  `;
  assert.deepEqual(scan(source), { imports: [], capabilities: [], diagnostics: [] });
  assert.equal(analyze({ 'pages/Index.ets': source }).ok, true);
});

for (const expression of ['{}', 'function () {}', 'factory<Type>']) {
  test(`R1 ambiguous slash after ${expression} diagnoses instead of certifying clean`, () => {
    const source = `let n = 4;\nconst ratio = ${expression} / (import("@kit.ArkWeb"), Web({}), 1) / 2;`;
    const result = analyze({ 'pages/Index.ets': source });
    assert.equal(result.ok, false);
    assert.ok(result.violations.some(row => row.code === 'lexical-error' && row.line === 2 &&
      row.path === 'pages/Index.ets' && /slash|lexical goal/i.test(row.detail)));
  });
}

// R2 break caught: non-LF terminators cannot extend a line comment into code;
// CRLF is one line, including inside block comments, templates and continuations.
for (const [name, newline] of [
  ['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n'], ['LS', '\u2028'], ['PS', '\u2029']
]) {
  test(`R2 ${name} terminates comments and preserves useful import/capability lines`, () => {
    const source = `/* first${newline}second */${newline}const raw = \`one${newline}two\`;${newline}` +
      `// inert import("fake"); Web({});${newline}import { webview } from "@kit.ArkWeb";${newline}Web({});`;
    const actual = scan(source);
    assert.deepEqual(actual.imports.map(row => [row.specifier, row.line]), [['@kit.ArkWeb', 6]]);
    assert.deepEqual(actual.capabilities.map(row => [row.name, row.line]), [['Web', 7]]);
    assert.deepEqual(actual.diagnostics, []);
    const result = analyze({ 'pages/Index.ets': source });
    assert.equal(result.ok, false);
    assert.deepEqual(result.violations.map(row => [row.code, row.path, row.line]), [
      ['web-import', 'pages/Index.ets', 6], ['web-capability', 'pages/Index.ets', 7]
    ]);
  });

  test(`R2 escaped ${name} string continuation keeps inert text and source lines`, () => {
    const source = `const text = "Web require \\${newline}import";${newline}Web({});`;
    const actual = scan(source);
    assert.deepEqual(actual.imports, []);
    assert.deepEqual(actual.capabilities.map(row => [row.name, row.line]), [['Web', 3]]);
    assert.deepEqual(actual.diagnostics, []);
  });

  for (const escape of ['', '\\']) {
    test(`R2 ${escape ? 'escaped' : 'raw'} ${name} in regex fails closed`, () => {
      const source = `const pattern = /inert${escape}${newline}Web/;`;
      const result = analyze({ 'pages/Index.ets': source });
      assert.equal(result.ok, false);
      assert.ok(result.violations.some(row => row.code === 'lexical-error' && row.line === 1));
    });
  }
}

for (const [name, newline] of [['LS', '\u2028'], ['PS', '\u2029']]) {
  test(`R2 raw ${name} remains valid inside strings without losing source lines`, () => {
    const actual = scan(`const text = "Web${newline}require";${newline}Web({});`);
    assert.deepEqual(actual.imports, []);
    assert.deepEqual(actual.capabilities.map(row => [row.name, row.line]), [['Web', 3]]);
    assert.deepEqual(actual.diagnostics, []);
  });
}

// R3 break caught: registration, creation and modifier spellings must share
// both the outside-boundary policy and the general webpage prohibition.
for (const name of ['javaScriptProxy', 'createJavaScriptProxy', 'registerJavaScriptProxy']) {
  const source = `import { webview } from '@kit.ArkWeb';\n` +
    `const controller = new webview.WebviewController();\ncontroller.${name}(bridge, 'native', ['send']);`;
  test(`R3 ${name} is prohibited in the general WebViewPage`, () => {
    const actual = analyze({ 'pages/Index.ets': '', 'views/pages/WebViewPage.ets': source });
    assert.equal(actual.ok, false);
    assert.deepEqual(actual.violations.map(row => [row.code, row.detail, row.line]), [
      ['privileged-web-proxy', name, 3]
    ]);
  });

  test(`R3 ${name} is prohibited outside the visible whitelist`, () => {
    const actual = analyze({ 'pages/Index.ets': `controller.${name}(bridge);` });
    assert.equal(actual.ok, false);
    assert.deepEqual(actual.violations.map(row => [row.code, row.detail, row.line]), [
      ['web-capability', name, 1]
    ]);
  });

  test(`R3 ${name} retains the explicit login boundary exemption`, () => {
    assert.equal(analyze({ 'pages/Index.ets': '', 'views/pages/LoginPage.ets': source }).ok, true);
  });
}

// R4 break caught: optional calls and executable loader references must be
// rejected before an alias can make their eventual target opaque.
for (const [name, source] of [
  ['optional call', 'require?.("@kit.ArkWeb");'],
  ['alias', 'const load = require; load("@kit.ArkWeb");'],
  ['parenthesized call', '(require)("@kit.ArkWeb");'],
  ['call member', 'require.call(null, "@kit.ArkWeb");'],
  ['template interpolation', 'const text = `${require}`;']
]) {
  test(`R4 executable require ${name} fails closed`, () => {
    const actual = analyze({ 'pages/Index.ets': `// loader reference follows\n${source}` });
    assert.equal(actual.ok, false);
    assert.deepEqual(actual.violations.map(row => [row.code, row.path, row.line]), [
      ['unsupported-require', 'pages/Index.ets', 2]
    ]);
  });
}

test('R4 require and proxy spellings in strings, comments, regexes and template raw text stay inert', () => {
  const source = String.raw`
    // require?.('@kit.ArkWeb'); registerJavaScriptProxy(bridge);
    /* const load = require; Web({}); */
    const text = 'require registerJavaScriptProxy';
    const pattern = /require|registerJavaScriptProxy/;
    const raw = \`const load = require; registerJavaScriptProxy(bridge);\`;
  `.replaceAll('\\`', '`');
  assert.deepEqual(scan(source), { imports: [], capabilities: [], diagnostics: [] });
  assert.equal(analyze({ 'pages/Index.ets': source }).ok, true);
});

// N1 break caught: a line terminator before unary ! permits ASI, so a real
// regex must stay inert instead of inheriting the previous postfix ! goal.
for (const [name, newline] of [
  ['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n'], ['LS', '\u2028'], ['PS', '\u2029']
]) {
  const source = `const ready = true;${newline}ready${newline}!/Web|require/.test('native');${newline}`;
  test(`N1 ${name} ASI before unary ! keeps the genuine regex inert in scanModule`, () => {
    assert.deepEqual(scan(source), { imports: [], capabilities: [], diagnostics: [] });
  });

  test(`N1 ${name} ASI before unary ! keeps the genuine regex clean in the analyzer`, () => {
    const actual = analyze({ 'pages/Index.js': source }, { entries: ['pages/Index.js'] });
    assert.equal(actual.ok, true);
    assert.deepEqual(actual.violations, []);
  });
}

for (const [name, trivia] of [
  ['line comment ending in CRLF', ' // the next ! starts a statement\r\n'],
  ['block comment containing LS', ' /* boundary\u2028inside */ ']
]) {
  test(`N1 ${name} preserves the unary ! regex boundary`, () => {
    const source = `const ready = true;\nready${trivia}!/Web|require/.test('native');\n`;
    assert.deepEqual(scan(source), { imports: [], capabilities: [], diagnostics: [] });
    const actual = analyze({ 'pages/Index.js': source }, { entries: ['pages/Index.js'] });
    assert.equal(actual.ok, true);
    assert.deepEqual(actual.violations, []);
  });
}

// N1 controls catch an over-broad reset: newlines inside an expression token
// are not trivia before !, and a same-line comment does not introduce ASI.
for (const [name, expression] of [
  ['continued string', '"one\\\ntwo"'],
  ['multiline template', '`one\ntwo`'],
  ['interpolated multiline template', '`one${1}\ntwo`'],
  ['same-line comment', 'n /* same line */ ']
]) {
  test(`N1 postfix ! after ${name} retains executable division operands`, () => {
    const source = `const ratio = ${expression}! / (import("@kit.ArkWeb"), Web({}), 1) / 2;`;
    const actual = scan(source);
    assert.deepEqual(actual.imports.map(row => [row.kind, row.specifier]), [['dynamic', '@kit.ArkWeb']]);
    assert.deepEqual(actual.capabilities.map(row => row.name), ['Web']);
    assert.deepEqual(actual.diagnostics, []);
    const result = analyze({ 'pages/Index.ets': source });
    assert.equal(result.ok, false);
    assert.deepEqual(result.violations.map(row => row.code).sort(), ['web-capability', 'web-import']);
  });
}
