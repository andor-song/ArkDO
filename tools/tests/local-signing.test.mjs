import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';

const implementationUrl = new URL('../../hvigor/local-signing.ts', import.meta.url);
const implementation = existsSync(implementationUrl) ? await import(implementationUrl.href) : {};
const repo = new URL('../../', import.meta.url);
const plain = value => JSON.parse(JSON.stringify(value));
const load = (...args) => {
  assert.equal(typeof implementation.loadLocalSigningConfig, 'function', 'provide the local signing configuration loader');
  return implementation.loadLocalSigningConfig(...args);
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'arkdo-local-signing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ['certificate.cer', 'profile.p7b', 'keystore.p12']) {
    writeFileSync(join(root, file), 'synthetic test material, not a certificate or key');
  }
  const profile = {
    app: {
      products: [{ name: 'default', targetSdkVersion: '26.0.0', runtimeOS: 'HarmonyOS' },
        { name: 'unsigned', compatibleSdkVersion: '26.0.0' }],
      buildModeSet: [{ name: 'debug' }, { name: 'release' }]
    }, modules: [{ name: 'entry', srcPath: './entry' }]
  };
  const local = {
    signingConfigs: [{ name: 'personal', type: 'HarmonyOS', material: {
      certpath: 'certificate.cer', profile: 'profile.p7b', storeFile: 'keystore.p12',
      keyAlias: 'synthetic-alias', keyPassword: 'synthetic-key-password',
      storePassword: 'synthetic-store-password', signAlg: 'SHA256withECDSA'
    } }], products: [{ name: 'default', signingConfig: 'personal' }]
  };
  const save = (content = local) => writeFileSync(join(root, 'signing-config.local.json'),
    typeof content === 'string' ? content : JSON.stringify(content));
  return { root, profile, local, save };
}

test('a checkout without local signing preserves the unsigned build configuration', t => {
  const f = fixture(t);
  assert.deepEqual(load(f.root, f.profile), f.profile);
  assert.equal(f.profile.app.signingConfigs, undefined);
  assert.equal(f.profile.app.products[0].signingConfig, undefined);
});

test('local signing resolves material paths and maps only the named product without mutating the profile', t => {
  const f = fixture(t);
  const original = plain(f.profile);
  f.save();
  const result = load(f.root, f.profile);
  assert.equal(result.app.signingConfigs[0].material.certpath, join(f.root, 'certificate.cer'));
  assert.equal(result.app.signingConfigs[0].material.profile, join(f.root, 'profile.p7b'));
  assert.equal(result.app.signingConfigs[0].material.storeFile, join(f.root, 'keystore.p12'));
  assert.equal(result.app.products[0].signingConfig, 'personal');
  assert.equal(result.app.products[0].targetSdkVersion, '26.0.0');
  assert.deepEqual(result.app.products[1], original.app.products[1]);
  assert.deepEqual(result.app.buildModeSet, original.app.buildModeSet);
  assert.deepEqual(result.modules, original.modules);
  assert.deepEqual(f.profile, original, 'validation and merging do not mutate the input');
});

test('absolute paths and password strings are preserved verbatim, not trimmed', t => {
  const f = fixture(t);
  f.local.signingConfigs[0].material.certpath = join(f.root, 'certificate.cer');
  f.local.signingConfigs[0].material.keyPassword = ' synthetic-key-password ';
  f.local.signingConfigs[0].material.storePassword = '';
  f.save();
  const material = load(f.root, f.profile).app.signingConfigs[0].material;
  assert.equal(material.certpath, join(f.root, 'certificate.cer'));
  assert.equal(material.keyPassword, ' synthetic-key-password ');
  assert.equal(material.storePassword, '');
});

const invalidCases = [
  ['empty signing definitions', f => { f.local.signingConfigs = []; }],
  ['duplicate signing names', f => { f.local.signingConfigs.push(plain(f.local.signingConfigs[0])); }],
  ['missing material field', f => { delete f.local.signingConfigs[0].material.keyPassword; }],
  ['wrong material type', f => { f.local.signingConfigs[0].material.storePassword = 42; }],
  ['nonexistent material file', f => { f.local.signingConfigs[0].material.certpath = 'missing-private-file.cer'; }],
  ['unknown product', f => { f.local.products[0].name = 'not-a-product'; }],
  ['unknown signing reference', f => { f.local.products[0].signingConfig = 'not-a-signing-config'; }],
  ['duplicate product mappings', f => { f.local.products.push(plain(f.local.products[0])); }],
  ['missing product mappings', f => { f.local.products = []; }],
  ['unrelated SDK override', f => { f.local.products[0].targetSdkVersion = '0.0.0'; }],
  ['unrelated root settings', f => { f.local.modules = []; }]
];

for (const [name, invalidate] of invalidCases) {
  test(`invalid local signing fails closed without leaking material: ${name}`, t => {
    assert.equal(typeof implementation.loadLocalSigningConfig, 'function', 'provide the local signing configuration loader');
    const f = fixture(t), original = plain(f.profile);
    invalidate(f); f.save();
    assert.throws(() => load(f.root, f.profile), error => {
      assert.equal(error.name, 'Error');
      assert.match(error.message, /local signing configuration/i);
      for (const forbidden of ['synthetic-key-password', 'synthetic-store-password', 'missing-private-file.cer', f.root]) {
        assert.ok(!String(error.stack).includes(forbidden), 'error output must not include material or private paths');
      }
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.deepEqual(f.profile, original, 'failed validation leaves no partial signing references');
  });
}

test('malformed local JSON does not expose the parser input in its error', t => {
  assert.equal(typeof implementation.loadLocalSigningConfig, 'function', 'provide the local signing configuration loader');
  const f = fixture(t);
  f.save('{ "storePassword": "synthetic-raw-secret", malformed }');
  assert.throws(() => load(f.root, f.profile), error => {
    assert.equal(error.name, 'Error');
    assert.match(error.message, /local signing configuration/i);
    assert.ok(!String(error.stack).includes('synthetic-raw-secret'));
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('the root Hvigor plugin applies local signing during node configuration', t => {
  const f = fixture(t); f.save();
  let evaluated, appliedProfile;
  const context = vm.createContext({
    appTasks: {}, OhosPluginId: { OHOS_APP_PLUGIN: 'com.ohos.app' }, loadLocalSigningConfig: load
  });
  const source = readFileSync(new URL('hvigorfile.ts', repo), 'utf8')
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace('export default', 'globalThis.config =');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
  const plugin = context.config.plugins.find(item => item.pluginId === 'arkdo-local-signing');
  assert.ok(plugin, 'register the local signing plugin, not just an unused helper');
  const node = {
    afterNodeEvaluate: callback => { evaluated = callback; },
    getNodePath: () => f.root,
    getContext: id => {
      assert.equal(id, 'com.ohos.app');
      return { getBuildProfileOpt: () => f.profile, setBuildProfileOpt: value => { appliedProfile = value; } };
    }
  };
  plugin.apply(node);
  assert.equal(appliedProfile, undefined, 'defer until the OHOS context has been evaluated');
  assert.equal(typeof evaluated, 'function');
  evaluated(node);
  assert.equal(appliedProfile.app.products[0].signingConfig, 'personal');
  assert.equal(appliedProfile.app.signingConfigs[0].name, 'personal');
});

test('the shared profile has no signing material or dangling signing references and local config is ignored', () => {
  const profile = JSON.parse(readFileSync(new URL('build-profile.json5', repo), 'utf8'));
  assert.equal((profile.app.signingConfigs ?? []).length, 0, 'do not track signing material');
  assert.equal(profile.app.products.filter(product => product.signingConfig !== undefined).length, 0,
    'an unsigned checkout must not reference an absent signing definition');
  const result = spawnSync('git', ['check-ignore', '-q', 'signing-config.local.json'], { cwd: repo });
  assert.equal(result.status, 0, 'repository ignore rules must protect local signing data');
});
