import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const response = (result = '{"topic_list":{"topics":[]}}', responseCode = 200, type = 'application/json') =>
  ({ responseCode, result, header: { 'content-type': type } });

function fixture() {
  const calls = [], held = [], scripts = [];
  const state = { dns: '', version: 3, epoch: 7, isLinuxDo: true };
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' }, createHttp() {
    const record = { destroyed: 0 }; calls.push(record);
    return {
      enableAutoCookie(enabled) { record.cookies = enabled; },
      request(url, options) { Object.assign(record, { url, options }); return new Promise(resolve => held.push(resolve)); },
      destroy() { record.destroyed++; }
    };
  } };
  const f = uiFixture({ http, LINUX_DO_HOST: 'linux.do', CurrentSite: state,
    SessionEventBus: { getCurrentVersion: () => state.version }, Log: { i() {} },
    AppConstants: { BASE_URL: 'https://linux.do', HAS_ACTIVE_SITE: true } });
  for (const file of ['network/NetworkTypes', 'network/NetworkResults', 'topic/PublicMedia', 'topic/PublicPageValidator',
    'network/PublicForumPath', 'network/PublicDnsPolicy', 'network/DnsWire', 'network/DohResolver', 'network/StrictDohRequest',
    'network/PublicJsonRequest', 'topic/PublicImageLoader', 'network/NativeForumClient',
    'network/ArkWebNetworkBridge']) f.load('services/' + file);
  const bridge = f.run('new ArkWebNetworkBridge()');
  const Client = f.run('NativeForumClient');
  const client = new Client(() => state.dns);
  bridge.setPublicClient(client);
  // Even an erroneously late host callback must not grant guest requests a second route.
  bridge.executor = { run(script) { scripts.push(script); throw Error(); } };
  return { f, bridge, state, calls, held, scripts, client };
}

test('normal home, filters, topic windows, search and public profile routes share an explicit GET policy', () => {
  const { f } = fixture(), allowed = f.run('isPublicForumPath');
  for (const path of ['/latest.json', '/latest.json?order=created&page=2', '/hot.json?page=3',
    '/latest.json?topic_ids=2,3&order=created', '/top.json?period=weekly', '/c/dev/4/l/latest.json',
    '/tag/%E7%BB%8F%E9%AA%8C/l/hot.json', '/tags/c/3/os/4/l/top.json?period=all&page=2', '/site.json',
    '/site/settings.json', '/emojis.json', '/t/7.json', '/t/hello/7/2.json', '/t/7/2.json',
    '/t/7.json?username_filters=Alice&include_suggested=false', '/t/7/posts.json?post_ids%5B%5D=2&include_suggested=false',
    '/posts/23/replies?after=1', '/posts/by_number/2/3', '/search.json?q=C%2B%2B%20topic%3A8&page=2',
    '/u/Alice.json', '/u/Alice/summary.json', '/u/Alice/card.json', '/user_actions.json?offset=0&username=Alice&filter=4,5',
    '/u/search/users?term=alice&limit=15', '/user-badges/alice.json?grouped=true', '/u/Alice/follow/followers.json']) {
    assert.equal(allowed(path), true, path);
  }
});

test('guest channel rejects writes, alternate origins, malformed paths, session and personal requests before any I/O', async () => {
  const { f, bridge, calls, scripts } = fixture();
  const allowed = f.run('isPublicForumPath');
  for (const path of ['/session/current.json', '/session/csrf.json', '/notifications.json', '/private-messages.json',
    '/read.json', '/new.json', '/unread.json', '/bookmarks.json', '/u/x/preferences.json', '/t/1.json?track_visit=true',
    '/latest.json#x', '//linux.do/latest.json', 'https://linux.do/latest.json', 'latest.json', '/latest.json?foo=x',
    '/c/../2/l/hot.json', '/t/%2E%2e/2.json', '/t/%2F/2.json', '/t/%252F/2.json', '/t/0.json', '/t/1.json\n',
    '/t/-1.json', '/t/0/1.json', '/t/-1/1.json', '/search.json?q=a&api_key=bad', '/search.json?q=%0a', '/u/u.json?x=1', '/user_actions.json?offset=0&username=x&filter=12']) {
    assert.equal(allowed(path), false, path);
    const result = await bridge.getJson(path);
    assert.equal(result.error?.failureKind, 'local_abort', path);
  }
  for (const method of ['postForm', 'postJson', 'putJson', 'deleteForm', 'putForm', 'getJsonWithHeaders']) {
    assert.equal((await bridge[method]('/latest.json', '', '')).error?.failureKind, 'local_abort');
  }
  assert.equal(calls.length, 0); assert.equal(scripts.length, 0);
});

test('normal guest startup coalesces duplicate reads but keeps metadata independent, no cookies, no redirect or fallback', async () => {
  const { bridge, state, calls, held, scripts } = fixture();
  bridge.executor = undefined;
  assert.equal(bridge.canFetch(), true);
  const first = bridge.getJson('/latest.json'), duplicate = bridge.getJson('/latest.json'), other = bridge.getJson('/site.json');
  assert.equal(calls.length, 2);
  held.pop()(response('{"categories":[]}')); assert.ok((await other).success);
  held.pop()(response()); assert.ok((await first).success); assert.ok((await duplicate).success);
  for (const record of calls) {
    assert.equal(record.cookies, false); assert.equal(record.destroyed, 1);
    assert.equal(record.options.method, 'GET'); assert.equal(record.options.dnsOverHttps, undefined);
    assert.deepEqual(Object.keys(record.options.header), ['Accept']); assert.equal(record.options.maxRedirects, 0);
    assert.equal(record.options.usingCache, false); assert.ok(record.options.maxLimit <= 5 * 1024 * 1024);
  }
  assert.equal(calls[0].url, 'https://linux.do/latest.json');
  for (const res of [response('secret', 403), response('secret', 429), response('{}', 302), response('html', 200, 'text/html'),
    response('invalid'), response('null'), response('{"errors":["secret"]}')]) {
    const pending = bridge.getJson('/latest.json'); held.shift()(res); const failed = await pending;
    assert.equal(failed.success, false); assert.doesNotMatch(JSON.stringify(failed), /secret/);
  }
  state.dns = undefined;
  assert.equal((await bridge.getJson('/latest.json')).error.failureKind, 'local_abort');
  assert.equal(calls.length, 9); assert.equal(scripts.length, 0);
});

test('login, changed DNS, site or session invalidate guest results and dispose active requests exactly once', async () => {
  const { bridge, state, calls, held, client } = fixture();
  for (const mutate of [() => { state.epoch++; }, () => { state.version++; }, () => { state.dns = 'https://example.org/dns'; }]) {
    const pending = bridge.getJson('/latest.json'); mutate(); held.shift()(response());
    assert.equal((await pending).error.failureKind, 'local_abort');
  }
  state.dns = '';
  const a = bridge.getJson('/latest.json'), b = bridge.getJson('/hot.json');
  bridge.executor = undefined; bridge.setPublicClient(undefined);
  assert.equal(bridge.canFetch(), false); assert.ok(calls.every(r => r.destroyed === 1));
  held.forEach(resolve => resolve(response()));
  assert.equal((await a).success, false); assert.equal((await b).success, false);
  assert.equal((await client.getJson('/latest.json')).success, false);
  assert.ok(calls.every(r => r.destroyed === 1)); assert.equal(calls.length, 5);
});

test('requests straddling a session change cannot join the same transfer', async () => {
  const { bridge, state, calls, held } = fixture();
  const previous = bridge.getJson('/latest.json');
  state.version++;
  const next = bridge.getJson('/latest.json');
  assert.equal(calls.length, 2);
  held.shift()(response()); held.shift()(response());
  assert.equal((await previous).success, false);
  assert.equal((await next).success, true);
});

test('main guest avatar and body never reuse account pixels or fall back to a URL outside the loader', async () => {
  const { f, bridge, scripts } = fixture();
  f.load('services/network/BridgeImageLoader');
  const cache = f.run(`new BridgeImageLoader('test', 1, 10, 96, 10000)`);
  cache.attachBridge(bridge); cache.cache.set('private', 'secret');
  assert.equal(cache.getCached('private'), undefined); assert.equal(await cache.load('private'), undefined);
  const images = bridge.publicImages(); const pixel = {};
  images.load = async url => url === 'approved' ? pixel : undefined;
  assert.equal(await cache.load('approved'), pixel); assert.equal(cache.cache.has('approved'), false);
  assert.deepEqual(scripts, []);
  f.context.AvatarImageCache = { getInstance: () => cache };
  const avatar = f.run(`new class Avatar { ${method(readEts('views/components/UserAvatar'), 'avatarRoute')}
    currentAvatarUrl() { return 'https://elsewhere.test/untrusted'; } }()`);
  assert.equal(avatar.avatarRoute(), 'bridge'); avatar.triedBridge = true; assert.equal(avatar.avatarRoute(), 'none');
  bridge.setPublicClient(undefined); assert.equal(cache.getCached('private'), undefined);
});

test('guest article pictures use the lazy retryable viewer, external images and inline tokens use text', () => {
  const { f, bridge } = fixture();
  f.context.ContentImageCache = { getInstance: () => bridge };
  f.context.PublicPicture = f.component('PublicPicture');
  f.context.RichInlineType = { IMAGE: 1 };
  const source = readEts('views/components/PostRichContent');
  const card = f.run(`new class Card {${lower(method(source,'ImageBlock'))} ${method(source,'InlineToken')}}()`);
  let opened;
  Object.assign(card, {heroIdOf: () => 'pic', openImageLink: item => { opened = item; }});
  const photo = {src:'https://linux.do/uploads/default/optimized/1X/demo.png', alt:'试图'};
  card.ImageBlock(photo, 0);
  const opts = f.nodes.find(n => n.name === 'PublicPicture').args[0];
  assert.equal(opts.loaderProvider(), bridge.publicImages()); assert.equal(opts.url, photo.src);
  opts.onPreview(); assert.equal(opened, photo);
  card.ImageBlock({src:'https://elsewhere.test/a.png', alt:'站外图'}, 0);
  f.context.Span = f.component('Span');
  card.InlineToken({type:1,src:'https://elsewhere.test/b.png',alt:':emoji:'},'0',0);
  assert.equal(f.nodes.filter(n=>n.name==='PublicPicture').length,1);
  assert.ok(f.nodes.some(n=>n.args[0]==='站外图')); assert.ok(f.nodes.some(n=>n.args[0]===':emoji:'));
});

function rootFixture(entries = []) {
  const { f, state, bridge, calls } = fixture();
  const prefs = new Map(entries), events = [];
  const store = { getSync: (k, d) => prefs.has(k) ? prefs.get(k) : d,
    putSync: (k, v) => prefs.set(k, v), async flush() {} };
  Object.assign(f.context, {
    preferences: { getPreferencesSync: () => store },
    webview: { WebviewController: { initializeWebEngine: () => events.push('init'), setHttpDns: () => events.push('dns') },
      SecureDnsMode: { OFF: 0, AUTO: 1, SECURE_ONLY: 2 } },
    LoginGate: { isLoggedIn: () => state.loggedIn === true },
    EmojiCatalogService: { ensureLoaded() {} }, RootSheet: { NONE: 0, LOGIN: 1 },
    WebSessionManager: { getCookiePresenceForUrl() { throw Error('unexpected cookie check'); } }
  });
  f.context.SessionEventBus.notifySessionChanged = () => events.push('refresh');
  for (const file of ['network/DohProfiles', 'network/DohManager', 'session/NativeGuestPolicy']) f.load('services/' + file);
  const policy = f.run('NativeGuestPolicy'), manager = f.run('DohManager');
  const source = readEts('views/pages/RootTabPage');
  const Root = f.run(`class Root { ${['prepareTransport', 'startGuestClient', 'shouldRunSessionWatchdog', 'openLoginPage',
    'closeLoginPage', 'handleLoginSuccess', 'reloadHostForDoh', 'checkCurrentUser', 'scheduleNetworkSessionRecheck',
    'handleChallengeRequired', 'handleSessionChanged'].map(n => method(source, n)).join('\n')} }; Root`);
  const root = Object.assign(new Root(), { activeRoot: true, bridge, hostContext: () => ({}),
    loadIdentitySnapshot: () => state.snapshot, nativeGuest: false, handledSessionVersion: -1 });
  bridge.setPublicClient(undefined); bridge.executor = undefined;
  policy.initialize({}); manager.init({}, true);
  return { f, root, prefs, state, events, calls, bridge, manager, policy };
}

test('ordinary launcher starts fresh visitors without initializing a Web engine or probing credentials', async () => {
  const entry = readEts('entryability/EntryAbility'), page = readEts('views/pages/RootTabPage');
  assert.match(entry, /NativeGuestPolicy\.initialize\(this\.context\);\s*DohManager.init\(this\.context, true\)/);
  assert.doesNotMatch(entry, /initializeWebEngine/);
  assert.match(page, /if \(!this\.nativeGuest\) \{\s*ArkWebHost\(/);
  assert.match(method(page, 'aboutToAppear'), /this.prepareTransport\(\)/);
  const { root, events, calls, bridge, prefs, manager } = rootFixture([['native_forums', '[]']]);
  root.prepareTransport();
  assert.ok(root.nativeGuest && root.isArkWebReady && root.hasCheckedSession && bridge.canFetch());
  assert.equal(root.shouldRunSessionWatchdog(), false);
  root.scheduleNetworkSessionRecheck('test'); await root.checkCurrentUser();
  root.handleChallengeRequired({ version: 1 }); root.handleSessionChanged(4);
  assert.equal(calls.length, 0); assert.deepEqual(events, []);
  const images = bridge.publicImages(); manager.setEnabled({}, true); root.reloadHostForDoh();
  assert.ok(images.closed); assert.notEqual(bridge.publicImages(), images);
  assert.deepEqual(events, ['refresh']);
  const denied = await bridge.getJson('/latest.json');
  assert.match(denied.error.userReason, /DoH/); assert.equal(calls.length, 0);
  const restarted = rootFixture(prefs); restarted.root.prepareTransport(); assert.ok(restarted.root.nativeGuest);
});

test('legacy installation, account marker, identity snapshot and login gate keep the existing account flow', () => {
  for (const kind of ['legacy', 'account', 'snapshot', 'gate']) {
    const { root, state, events, policy, bridge } = rootFixture(kind === 'legacy' ? [['doh_servers', '[]']] : []);
    if (kind === 'snapshot') state.snapshot = { id: 1 };
    if (kind === 'gate') state.loggedIn = true;
    if (kind === 'account') policy.remember({}, false);
    root.prepareTransport();
    assert.equal(root.nativeGuest, false, kind); assert.equal(bridge.canFetch(), false);
    assert.deepEqual(events, ['init', 'dns']);
    policy.remember({}, true); assert.equal(policy.eligible({}), true);
  }
});

test('cancelled login stays in guest mode; only successful login switches and cancels, never restores old credentials', () => {
  const { root, bridge, events, policy, state } = rootFixture();
  root.prepareTransport(); const images = bridge.publicImages();
  root.openLoginPage(); root.closeLoginPage();
  assert.ok(policy.eligible({}) && root.nativeGuest && !images.closed);
  assert.deepEqual(events, ['init', 'dns']);
  root.openLoginPage(); root.handleLoginSuccess();
  assert.equal(policy.eligible({}), false); assert.ok(images.closed);
  assert.equal(root.nativeGuest, false); assert.equal(bridge.canFetch(), false);
  assert.equal(root.hasCheckedSession, false); assert.equal(root.isArkWebReady, false);
  assert.ok(root.authRestoreTask); assert.equal(root.authRestoreSiteEpoch, state.epoch);
  assert.deepEqual(events, ['init', 'dns', 'dns', 'refresh']);
});
