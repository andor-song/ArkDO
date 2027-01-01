import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzePlatformTests, checkPlatformRepository } from '../verify-platform-tests.mjs';

const listPath = 'test/List.test.ets';
const suite = 'export default function alphaTest() {}';
const registry = (calls = 'alphaTest();', imports = "import alphaTest from './Alpha.test';") =>
  `${imports}\nexport default function testsuite() { ${calls} }`;
const fixture = (list = registry(), extra = {}) => new Map(Object.entries({
  [listPath]: list, 'test/Alpha.test.ets': suite, ...extra
}));
const analyze = sources => analyzePlatformTests({ sources, listPath });
const codes = result => result.violations.map(row => row.code);
function rejects(sources, code) {
  const result = analyze(sources);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.ok(codes(result).includes(code), JSON.stringify(result.violations));
  return result;
}

test('real local-Hypium graph has every relative source and exactly one registration per suite', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const result = await checkPlatformRepository(root);
  assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  assert.ok(result.suites.length > 0, 'exercise the current graph, not an empty/retired-file allowlist');
  assert.equal(result.registrations.length, result.suites.length);
});

test('resolves .ets/.ts/.js, explicit extensions and directory index forms transitively', () => {
  const result = analyze(fixture(registry(), {
    'test/Alpha.test.ets': `import './ets'; import './ts'; import './js';
      import './ets-dir'; import './ts-dir'; import './js-dir';
      import './explicit.js'; import web from '@ohos.web.webview'; ${suite}`,
    'test/ets.ets': "export { value } from '../shared/index.js';",
    'test/ts.ts': '', 'test/js.js': '', 'test/explicit.js': '',
    'test/ets-dir/index.ets': '', 'test/ts-dir/index.ts': '', 'test/js-dir/index.js': '',
    'shared/index.js': 'export const value = 1;'
  }));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, ['test/Alpha.test.ets']);
  assert.equal(result.registrations[0].target, 'test/Alpha.test.ets');
});

test('reports a missing relative source, including its resolved base path', () => {
  const result = rejects(fixture(registry(), {
    'test/Alpha.test.ets': `import { old } from '../main/Missing'; ${suite}`
  }), 'missing-relative-import');
  assert.deepEqual(result.violations.map(({ path, detail, target }) => ({ path, detail, target })), [
    { path: 'test/Alpha.test.ets', detail: '../main/Missing', target: 'main/Missing' }
  ]);
});

test('checks relative dependencies of helper modules as well as suite modules', () => {
  rejects(fixture(registry(), {
    'test/Alpha.test.ets': `import './helper'; ${suite}`,
    'test/helper.ts': "import './missing-helper-dependency';"
  }), 'missing-relative-import');
});

test('requires registration even for an unimported nested default-exported suite', () => {
  const result = rejects(fixture(registry(), {
    'test/nested/New.test.ets': 'export default () => {};'
  }), 'missing-registration');
  assert.equal(result.violations[0].path, 'test/nested/New.test.ets');
});

test('importing a suite without calling it is not registration', () => {
  rejects(fixture(registry('')), 'missing-registration');
});

test('rejects duplicate calls to the same suite', () => {
  rejects(fixture(registry('alphaTest(); alphaTest();')), 'duplicate-registration');
});

test('rejects duplicate registrations through different import aliases', () => {
  rejects(fixture(registry('alphaTest(); alias();',
    "import alphaTest from './Alpha.test'; import alias from './Alpha.test.ets';")),
  'duplicate-registration');
});

test('rejects a dangling unbound registration', () => {
  rejects(fixture(registry('alphaTest(); nonexistentTest();')), 'dangling-registration');
});

test('a called missing suite is both a missing import and a dangling registration', () => {
  const sources = fixture();
  sources.delete('test/Alpha.test.ets');
  const result = rejects(sources, 'dangling-registration');
  assert.ok(codes(result).includes('missing-relative-import'));
});

test('a default-exported helper is not a suite and cannot satisfy a registration', () => {
  rejects(fixture(registry('alphaTest(); helper();',
    "import alphaTest from './Alpha.test'; import helper from './Fixture';"), {
    'test/Fixture.ets': 'export default function helper() {}'
  }), 'dangling-registration');
});

test('excludes List itself, fixtures and named-only test helpers from the suite inventory', () => {
  const result = analyze(new Map([
    [listPath, registry('', '')],
    ['test/SiteFixture.ets', 'export default function fixture() {}'],
    ['test/Named.test.ets', 'export function helper() {}']
  ]));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, []);
});

test('comments, strings, regex and template raw text cannot invent imports or default exports', () => {
  const decoys = [
    '// export default function commented() {}',
    '/* export default function blocked() {} */',
    `const single = 'export default function ghost() {}';`,
    'const double = "export default function ghost() {}";',
    'const regex = /export default function ghost/;',
    'const template = `\nexport default function raw() {}\nimport ghost from "./absent";\n`;',
    `// import ghost from './absent';`,
    `/* import ghost from './absent'; */`,
    `const literal = "import ghost from './absent';";`
  ].join('\n');
  const result = analyze(fixture(registry(), { 'test/Decoys.test.ets': decoys }));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, ['test/Alpha.test.ets']);
});

const namedSwitchHelper = `export /* public */ function label(v: number): string {
  switch (v) { case 1: return 'one'; /* fallback */ default: return 'other'; }
}`;

test('a switch default after a second comment does not require a named helper to register', () => {
  const result = analyze(fixture(registry(), { 'test/Aux.test.ets': namedSwitchHelper }));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, ['test/Alpha.test.ets']);
});

test('a switch default cannot satisfy a default import and registration of a named helper', () => {
  const sources = fixture(registry('alphaTest(); aux();',
    "import alphaTest from './Alpha.test'; import aux from './Aux.test';"), { 'test/Aux.test.ets': namedSwitchHelper });
  const result = rejects(sources, 'dangling-registration');
  assert.deepEqual(result.violations.map(row => row.detail), ['aux']);
  assert.deepEqual(result.registrations.map(row => row.target), ['test/Alpha.test.ets']);
});

test('registration comments and trivia never count as extra calls or imports', () => {
  const result = analyze(fixture(`// import absent from './absent';
    import /* binding */ alphaTest from './Alpha.test';
    export default function testsuite() {
      // alphaTest(); absent();
      /* alphaTest(); */ alphaTest /* real call */ ( /* no args */ );
    }`));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.equal(result.registrations.length, 1);
});

test('fails closed on string decoys or other executable registry statements', () => {
  rejects(fixture(registry(`const decoy = 'alphaTest();';`)), 'unsupported-registry-syntax');
});

test('fails closed instead of counting conditional or nested calls as registrations', () => {
  rejects(fixture(registry('if (false) { alphaTest(); }')), 'unsupported-registry-syntax');
});

test('fails closed on computed imports and malformed lexical input', () => {
  rejects(fixture(registry(), {
    'test/Alpha.test.ets': `import('./' + value); ${suite}`
  }), 'nonliteral-import');
  rejects(fixture(registry(), { 'test/Alpha.test.ets': '/* unfinished' }), 'lexical-error');
});

test('fails closed on unsupported suite re-exports rather than silently omitting a suite', () => {
  rejects(fixture(registry(), {
    'test/Alpha.test.ets': "export { default } from './helper';",
    'test/helper.ts': 'export default () => {};'
  }), 'unsupported-suite-export');
});

test('accepts a real direct default export separated by comments', () => {
  const result = analyze(fixture(registry(), {
    'test/Alpha.test.ets': 'export /* default decoy */ default () => {};'
  }));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, ['test/Alpha.test.ets']);
});

test('named export lists and named re-exports remain helper contracts, not default suites', () => {
  const result = analyze(fixture(registry(), {
    'test/Named.test.ets': `const value = 1; export { value }; export { other } from './helper';`,
    'test/helper.ts': 'export const other = 2;'
  }));
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.deepEqual(result.suites, ['test/Alpha.test.ets']);
});

test('an aliased default export is rejected explicitly, not silently lost as a helper', () => {
  for (const exports of ['alphaTest as default', 'alphaTest as from, alphaTest as default']) {
    rejects(fixture(registry(), {
      'test/Alpha.test.ets': `function alphaTest() {} export { ${exports} };`
    }), 'unsupported-suite-export');
  }
});

test('quoted default export aliases cannot silently hide an unregistered suite', () => {
  rejects(fixture(registry(), {
    'test/Unregistered.test.ets': `function newTest() {} export { newTest as 'default' };`
  }), 'unsupported-suite-export');
});

test('fails closed on a duplicate List import binding or a missing List', () => {
  rejects(fixture(registry('alphaTest();',
    "import alphaTest from './Alpha.test'; import alphaTest from './Alpha.test';")),
  'duplicate-import-binding');
  const sources = fixture();
  sources.delete(listPath);
  rejects(sources, 'missing-list');
});

test('relative imports cannot escape the repository map', () => {
  rejects(fixture(registry(), {
    'test/Alpha.test.ets': `import '../../outside'; ${suite}`,
    '../outside.ets': ''
  }), 'missing-relative-import');
});
