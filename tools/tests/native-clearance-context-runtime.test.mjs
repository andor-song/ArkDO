import assert from 'node:assert/strict';
import test from 'node:test';
import { readEts, uiFixture } from './helpers/arkui-vm.mjs';

function fixture() {
  let now = 1_000;
  const site = { epoch: 1, baseUrl: 'https://linux.do', isCurrentEpoch(epoch) { return epoch === this.epoch; } };
  const f = uiFixture({ CurrentSite: site, Date: { now: () => now } });
  f.load('services/network/NativeClearanceContext');
  const context = f.run('NativeClearanceContext');
  return { context, site, advance: ms => { now += ms; }, accept(value = 'fresh.clearance', userAgent = 'Actual Web UA/1.0') {
    return context.accept({ ...context.ticket(), value, userAgent });
  } };
}

test('accepted evidence copies headers, preserves current session and collapses cookie and UA casing', () => {
  const f = fixture(), c = f.context, before = c.generation();
  assert.equal(f.accept(), true);
  assert.ok(c.generation() > before);
  const headers = { Cookie: '_t=present-session; cf_clearance=old', cookie: 'theme=dark; CF_CLEARANCE=old2',
    'user-agent': 'old UA', 'User-Agent': 'other UA', Accept: 'application/json' };
  const copy = c.apply('https://linux.do', headers);
  assert.notEqual(copy, headers);
  assert.equal(headers.Cookie, '_t=present-session; cf_clearance=old');
  assert.equal(copy.Cookie, '_t=present-session; theme=dark; cf_clearance=fresh.clearance');
  assert.equal(copy['User-Agent'], 'Actual Web UA/1.0');
  assert.equal(Object.keys(copy).filter(k => k.toLowerCase() === 'cookie').length, 1);
  assert.equal(Object.keys(copy).filter(k => k.toLowerCase() === 'user-agent').length, 1);
  assert.equal(copy.Accept, headers.Accept);
});

test('exact Linux.DO origin is the only recipient', () => {
  const f = fixture(); assert.equal(f.accept(), true);
  for (const origin of ['http://linux.do', 'https://linux.do.evil.test', 'https://linux.do@evil.test',
    'https://evil.test/linux.do', 'https://credit.linux.do', 'https://linux.do:444', 'https://linux.do/',
    'https://linux.do/path', 'https://linux.do?x=1', 'https://linux.do#x', 'HTTPS://LINUX.DO', ' https://linux.do']) {
    const headers = { Accept: 'test' }, out = f.context.apply(origin, headers);
    assert.equal(out.Cookie, undefined, origin);
    assert.equal(out['User-Agent'], undefined, origin);
    assert.notEqual(out, headers);
  }
});

test('stale site, network and explicit-clear tickets cannot restore clearance', () => {
  const f = fixture(), c = f.context;
  let ticket = c.ticket(); c.networkChanged();
  assert.equal(c.accept({ ...ticket, value: 'old', userAgent: 'UA' }), false);
  ticket = c.ticket(); c.clear();
  assert.equal(c.accept({ ...ticket, value: 'old', userAgent: 'UA' }), false);
  assert.equal(f.accept(), true);
  ticket = c.ticket(); f.site.epoch++;
  assert.equal(c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(c.accept({ ...ticket, value: 'old', userAgent: 'UA' }), false);
  assert.equal(f.accept(), true);
  f.site.baseUrl = 'https://other.test';
  assert.equal(c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(f.accept(), false);
});

test('only a nonempty cookie value and actual printable single-line UA can be accepted', () => {
  const f = fixture(), c = f.context;
  for (const value of ['', ' ', 'a;b', 'a,b', 'a=b; _t=stolen', 'a\r\nCookie: x', 'a\\b', '"quoted"', 'a'.repeat(4097)]) {
    assert.equal(f.accept(value), false, JSON.stringify(value));
  }
  for (const ua of ['', '   ', 'UA\r\nCookie: injected', 'UA\tvalue', 'UA\u0000', 'UA\u007f', 'a'.repeat(2049)]) {
    assert.equal(f.accept('valid', ua), false, JSON.stringify(ua));
  }
  assert.equal(c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(f.accept('valid', 'Mozilla/5.0 (HarmonyOS) ArkWeb/1.0'), true);
});

test('thirty minute lifetime expires once on generation or acceptance and never renews by use', () => {
  const f = fixture(), c = f.context; assert.equal(f.accept(), true);
  const ticket = c.ticket(), accepted = c.generation();
  f.advance(29 * 60_000); assert.match(c.apply('https://linux.do', {}).Cookie, /fresh/);
  assert.equal(c.generation(), accepted);
  f.advance(60_000); assert.ok(c.generation() > accepted);
  const expired = c.generation(); assert.equal(c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(c.generation(), expired);
  assert.equal(c.accept({ ...ticket, value: 'late', userAgent: 'UA' }), false);
  assert.equal(f.accept(), true);
  const other = fixture(); assert.equal(other.context.apply('https://linux.do', {}).Cookie, undefined);
});

test('context does not import persistent credentials, Web or logging', () => {
  const source = readEts('services/network/NativeClearanceContext');
  assert.doesNotMatch(source, /(?:import.*(?:Vault|Storage|preferences|webview|WebSession|logging))|(?:Log\.|console\.)/);
});
test('committed DoH edits invalidate clearance while saving the same choice preserves it', () => {
  const values = new Map([['doh_enabled', true]]), site = { epoch: 1, baseUrl: 'https://linux.do', isCurrentEpoch: epoch => epoch === 1 };
  const store = { hasSync: key => values.has(key), getSync: (key, fallback) => values.get(key) ?? fallback,
    putSync: (key, value) => values.set(key, value), deleteSync: key => values.delete(key), flushSync() {} };
  let resolverInvalidations = 0;
  const f = uiFixture({ CurrentSite: site, PREF_KEY_ENABLED: 'doh_enabled',
    DohProfiles: { getStore: () => store }, DohResolver: { invalidateConfiguration() { resolverInvalidations++; } },
    Log: { i() {}, e() {} } });
  f.load('services/network/NativeClearanceContext'); f.load('services/network/DohManager');
  const c = f.run('NativeClearanceContext'), manager = f.run('DohManager');
  assert.equal(c.accept({ ...c.ticket(), value: 'clearance', userAgent: 'Web UA' }), true);
  const generation = c.generation(), ticket = c.ticket();
  assert.equal(manager.setEnabled({}, true), true); assert.equal(c.generation(), generation);
  assert.equal(manager.setEnabled({}, false), true); assert.ok(c.generation() > generation);
  assert.equal(resolverInvalidations, 1); assert.equal(c.apply('https://linux.do', {}).Cookie, undefined);
  assert.equal(c.accept({ ...ticket, value: 'stale', userAgent: 'Web UA' }), false);
});