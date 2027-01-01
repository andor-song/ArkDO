import assert from 'node:assert/strict';
import test from 'node:test';
import { rootSheetDisappear, lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { startupFixture, renderLoginPage } from './helpers/native-root-account.mjs';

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
  for (const file of ['network/NetworkTypes', 'network/ChallengeDetector', 'network/NetworkResults', 'topic/PublicMedia', 'topic/PublicPageValidator',
    'network/PublicForumPath', 'network/PublicDnsPolicy', 'network/DnsWire', 'network/PublicReadTask', 'network/DohResolver', 'network/StrictDohRequest',
    'network/PublicJsonRequest', 'topic/PublicImageLoader', 'network/NativeForumClient',
    'network/NativeRcpTransport', 'network/NativeAccountReadRoute', 'network/ArkWebNetworkBridge']) f.load('services/' + file);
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
  // These are valid account write routes: a guest lacks authority even when the
  // route itself is allowlisted. Load and exercise the real native path policy.
  for (const [name, verb, path, args] of [
    ['postForm', 'POST', '/bookmarks.json', ['post_id=7']],
    ['postJson', 'POST', '/posts', ['{"raw":"guest"}']],
    ['putJson', 'PUT', '/bookmarks/7', []],
    ['deleteForm', 'DELETE', '/posts/7', ['']],
    ['putForm', 'PUT', '/t/7.json', ['title=guest']]
  ]) {
    assert.equal(f.context.isNativeAccountRead(path, verb), true, `${verb} ${path}`);
    assert.equal((await bridge[name](path, ...args)).error?.failureKind, 'local_abort', name);
  }
  assert.equal((await bridge.uploadImage('AQID', 'guest.png', 'image/png')).error?.failureKind, 'local_abort');
  assert.equal(bridge.getJsonWithHeaders, undefined, 'the arbitrary-header browser escape hatch is retired');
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

const beforeCallback = task => Promise.race([task, new Promise(resolve => setImmediate(() => resolve('pending')))]);

for (const change of ['visible confirmation', 'network change']) {
  test(`guest reads after ${change} cannot join an older GET, even at capacity`, async () => {
    const { f, bridge, calls, held } = fixture();
    const context = f.run('NativeClearanceContext');
    const previous = [bridge.getJson('/latest.json'), bridge.getJson('/latest.json')];
    for (let id = 1; id <= 11; id++) previous.push(bridge.getJson(`/t/${id}.json`));
    assert.equal(calls.length, 12);
    if (change === 'visible confirmation') {
      assert.equal(context.accept({ ...context.ticket(), value: 'user-confirmed', userAgent: 'Visible UA' }), true);
    } else context.networkChanged();
    const next = bridge.getJson('/latest.json', { notifyChallenge: false });
    const peer = bridge.getJson('/latest.json');
    assert.equal(calls.length, 13, 'new context gets one fresh transfer');
    assert.ok(calls.slice(0, 12).every(call => call.destroyed === 1));
    assert.equal(calls[12].options.header.Cookie, change === 'visible confirmation' ? 'cf_clearance=user-confirmed' : undefined);
    for (const read of previous) assert.equal((await beforeCallback(read)).error?.failureKind, 'local_abort');
    for (const release of held.slice(0, 12)) release(response('{"stale":true}'));
    await new Promise(resolve => setImmediate(resolve));
    const late = bridge.getJson('/latest.json');
    assert.equal(calls.length, 13, 'stale completions must not remove the new GET');
    held[12](response());
    for (const read of [next, peer, late]) assert.equal((await read).data, '{"topic_list":{"topics":[]}}');
    assert.ok(calls.every(call => call.destroyed === 1));
  });
}

test('disposing a guest client releases every reader even if SDK completion never arrives', async () => {
  const { bridge, client, calls } = fixture();
  const page = bridge.bindAudience(true);
  const tasks = [bridge.getJson('/latest.json'), page.getJson('/latest.json'), page.getJson('/site.json')];
  client.dispose(); client.dispose();
  for (const read of tasks) assert.equal((await beforeCallback(read)).error?.failureKind, 'local_abort');
  assert.deepEqual(calls.map(call => call.destroyed), [1, 1]);
});

test('leaving a topic releases its guest GET before the SDK responds; immediate reopen gets a new transfer', async () => {
  const { bridge, calls, held } = fixture(), old = bridge.bindAudience(true);
  const first = old.getJson('/t/demo/42.json');
  old.cancelGuestReads(); old.cancelGuestReads();
  const next = bridge.bindAudience(true), retry = next.getJson('/t/demo/42.json');
  assert.deepEqual(calls.map(r => r.destroyed), [1, 0]);
  assert.equal((await beforeCallback(first)).error?.failureKind, 'local_abort');
  assert.equal((await beforeCallback(old.getJson('/t/demo/42.json'))).error?.failureKind, 'local_abort');
  held[0](response('old', 503)); await new Promise(resolve => setImmediate(resolve));
  const joined = next.getJson('/t/demo/42.json'); assert.equal(calls.length, 2);
  held[1](response('{"id":42}'));
  for (const read of [retry, joined]) assert.equal((await read).data, '{"id":42}');
  next.cancelGuestReads(); assert.deepEqual(calls.map(r => r.destroyed), [1, 1]);
});

for (const owner of ['other page', 'home']) test(`guest topic leave retains a shared GET for ${owner}`, async () => {
  const { bridge, calls, held } = fixture(), parent = bridge.bindAudience();
  const page = parent.bindAudience(true), peer = owner === 'home' ? bridge : parent.bindAudience(true);
  const reads = [page.getJson('/t/42.json'), page.getJson('/t/42.json')];
  const other = peer.getJson('/t/42.json'); assert.equal(calls.length, 1);
  page.cancelGuestReads();
  for (const task of reads) assert.equal((await beforeCallback(task)).error?.failureKind, 'local_abort');
  assert.equal(calls[0].destroyed, 0);
  held[0](response()); assert.ok((await other).success); assert.equal(calls[0].destroyed, 1);
});

test('guest page exit frees all occupied slots synchronously without rebinding a stale audience', async () => {
  const { bridge, calls, held, state } = fixture(), page = bridge.bindAudience(true);
  const reads = Array.from({length: 12}, (_, i) => page.getJson(`/t/${i + 1}.json`));
  assert.equal((await bridge.getJson('/site.json')).error.failureKind, 'local_abort');
  page.cancelGuestReads(); const fresh = bridge.getJson('/site.json'); assert.equal(calls.length, 13);
  assert.ok(calls.slice(0, 12).every(r => r.destroyed === 1));
  held[12](response()); assert.ok((await fresh).success);
  for (const task of reads) assert.equal((await beforeCallback(task)).error?.failureKind, 'local_abort');
  const retained = bridge.bindAudience(); state.version++;
  assert.equal((await beforeCallback(retained.bindAudience(true).getJson('/site.json'))).error?.failureKind, 'local_abort');
  assert.equal(calls.length, 13);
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
  const {avatar, requests} = avatarFixture(cache);
  avatar.user = {avatarTemplate:'https://elsewhere.test/untrusted'};
  avatar.aboutToAppear(); await new Promise(setImmediate);
  assert.equal(avatar.avatarPicture,undefined); assert.deepEqual(requests,['https://elsewhere.test/untrusted']);
  assert.equal(cache.cache.has('https://elsewhere.test/untrusted'), false);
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

test('visitor session maintenance and DoH changes recreate only native transports, not a Web host', async () => {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  assert.ok(f.page.nativeGuest && f.page.isArkWebReady && f.page.hasCheckedSession && f.bridge.canFetch());
  assert.equal(f.page.shouldRunSessionWatchdog(), false);
  f.page.scheduleNetworkSessionRecheck('test');
  await f.page.checkCurrentUser();
  const images = f.bridge.publicImages();
  f.config.dns = { endpoint: 'https://new-dns.test/dns-query' };
  f.page.reloadHostForDoh();
  await f.page.nativeSessionTask;
  assert.equal(images.closed, true);
  assert.notEqual(f.bridge.publicImages(), images);
  assert.equal(f.effects.webInit, 0);
  assert.equal(f.effects.cookieReads, 0);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.wire, []);
  assert.deepEqual(f.web, []);
});

test('cancelled visible login retains the native visitor; successful login destroys guest transport and verifies natively', async () => {
  const f = await startupFixture(null);
  f.page.prepareTransport();
  await f.page.nativeSessionTask;
  const images = f.bridge.publicImages();
  f.page.openLoginPage();
  assert.equal(f.page.isSheetVisible, true);
  assert.equal(f.effects.webInit, 0, 'Root opens the sheet without prewarming Web; the visible page owns its gate');
  assert.equal(f.page.nativeGuest, true);
  assert.equal(images.closed, false);
  assert.equal(f.effects.cookieReads, 0);
  assert.deepEqual(f.wire, []);
  f.page.closeLoginPage();
  assert.equal(f.page.nativeGuest, true);
  assert.equal(images.closed, false);
  assert.equal(f.context.LoginGate.isLoggedIn(), false);
  assert.equal(f.effects.cookieReads, 0);
  rootSheetDisappear(f)();
  f.page.openLoginPage();
  await renderLoginPage(f).signalLoginSuccess('pageEnd');
  await f.page.nativeSessionTask;
  assert.equal(f.page.isSheetVisible, false);
  assert.equal(images.closed, true);
  assert.equal(f.page.nativeGuest, false);
  assert.equal(f.context.LoginGate.isLoggedIn(), true);
  assert.equal(f.effects.cookieReads, 1);
  assert.equal(f.wire.length, 1);
  assert.equal(f.wire[0].url, 'https://linux.do/session/current.json');
  assert.equal(f.wire[0].verb, 'GET');
  assert.equal(f.effects.webInit, 0);
  assert.deepEqual(f.web, []);
});

function avatarFixture(cache) {
  const source = readEts('views/components/UserAvatar');
  const requests=[], f = uiFixture({AppConstants:{BASE_URL:'https://linux.do'},
    AvatarImageCache:{getInstance:()=>cache}, localFrame:(pixels,motion)=>motion??pixels});
  const methods=[...source.matchAll(/^  (?:private )?(?:async )?([a-z]\w*)\(/gm)]
    .map(m=>m[1]).filter(name=>name!=='build').map(name=>method(source,name));
  const avatar=f.run(`new class Avatar { ${methods.join('\n')} }()`);
  Object.assign(avatar,{avatarSize:40,avatarImageSize:'96',flairMinAvatarSize:32,animatedAvatarEnabled:true,
    avatarEpoch:0,flairEpoch:0});
  const load=cache.load.bind(cache);cache.load=url=>{requests.push(url);return load(url);};
  return {avatar,requests};
}

test('avatar candidates, animation preference, insignia size and delayed callbacks use local frames only', async () => {
  const delayed=Promise.withResolvers(), pixel={}, motion={}, badge={}; let current=true, animated=true;
  const {avatar,requests}=avatarFixture({captureOwner:()=>()=>current,
    setAnimationEnabled:yes=>{animated=yes;},getAnimation:()=>animated?motion:undefined,
    load:async url=>url.endsWith('animation.gif')?delayed.promise:url.endsWith('badge.png')?badge:pixel});
  avatar.user={animatedAvatar:'//cdn.ldstatic.com/original/animation.gif', avatarTemplate:'/user_avatar/linux.do/u/{size}/1.png',
    flairUrl:'//cdn.ldstatic.com/original/badge.png'};
  avatar.aboutToAppear(); await new Promise(setImmediate);
  assert.equal(avatar.flairPicture,motion);
  avatar.animatedAvatarEnabled=false;avatar.onAnimatedAvatarToggled();await new Promise(setImmediate);
  assert.equal(avatar.avatarPicture,pixel);assert.equal(avatar.flairPicture,badge);
  avatar.avatarSize=20;avatar.onAvatarSizeChanged();assert.equal(avatar.flairPicture,undefined);
  delayed.resolve({});await new Promise(setImmediate);assert.equal(avatar.avatarPicture,pixel);
  assert.equal(requests.filter(x=>x.includes('/96/')).length,1);
  avatar.animatedAvatarEnabled=true; avatar.onAnimatedAvatarToggled();current=false;
  await new Promise(setImmediate);assert.equal(avatar.avatarPicture,undefined);
  current=true; avatar.onAnimatedAvatarToggled();avatar.aboutToDisappear();await new Promise(setImmediate);
  assert.equal(avatar.avatarPicture,undefined);
});

test('an unavailable animated avatar advances once to a distinct native template, never to ArkUI networking', async () => {
  const pixel={};const {avatar, requests}=avatarFixture({captureOwner:()=>()=>true,
    setAnimationEnabled(){},getAnimation(){},load:async url=>url.endsWith('.gif')?undefined:pixel});
  avatar.user={animatedAvatar:'/a.gif',avatarTemplate:'/b.png'};avatar.aboutToAppear(); await new Promise(setImmediate);
  assert.deepEqual(requests,['https://linux.do/a.gif','https://linux.do/b.png']);assert.equal(avatar.avatarPicture,pixel);
  avatar.user={animatedAvatar:'/a.gif',avatarTemplate:'/a.gif'};avatar.onAnimatedAvatarToggled();await new Promise(setImmediate);
  assert.equal(avatar.avatarPicture,undefined);assert.equal(requests.length,3);
});

test('no native article or avatar builder supplies an unvetted network string to ArkUI', () => {
  assert.doesNotMatch(readEts('views/components/UserAvatar'),/BlockedImageHosts|Image\(this\.(?:currentAvatarUrl|flairImageUrl)/);
  assert.doesNotMatch(readEts('views/components/PostRichContent'),/BlockedImageHosts|ImageSpan\(token\.src|Image\(block\.|Image\(this\.imageSourceOf/);
});

function localCard(cache) {
  const source=readEts('views/components/LocalPicture');
  const f=uiFixture({ContentImageCache:{getInstance:()=>cache},AnimatedDrawableDescriptor:class{
    constructor(frames,options){this.frames=frames;this.options=options;}
  }});
  const methods=[...source.matchAll(/^  (?:private )?(?:async )?([a-z]\w*)\(/gm)]
    .map(m=>m[1]).filter(name=>name!=='build').map(name=>method(source,name));
  const view=f.run(`${source.slice(source.indexOf('export function localFrame'),source.indexOf('@Component')).replace('export ','')}
    new class Card { ${methods.join('\n')} }()`);
  return Object.assign(view,{url:'one',epoch:0,visible:false});
}

test('only visible native pictures load; failures wait for one user retry and replaced URLs cannot publish', async () => {
  const delayed=Promise.withResolvers(), ok={}, calls=[];
  const view=localCard({captureOwner:()=>()=>true,publicImages:()=>undefined,
    load:async url=>{calls.push(url);if(url==='one')return delayed.promise; if(calls.length===2)throw Error('offline');return ok;},
    getAnimation(){}});
  view.setVisible(true);view.setVisible(true);view.url='two';view.onUrlChanged();await new Promise(setImmediate);
  assert.equal(view.failed,true);assert.equal(view.picture,undefined);
  delayed.resolve({});await new Promise(setImmediate);assert.equal(view.failed,true);
  await Promise.all([view.load(),view.load()]);assert.equal(view.picture,ok);assert.equal(view.failed,false);
  assert.deepEqual(calls,['one','two','two']); view.aboutToDisappear();assert.equal(view.picture,undefined);
});

test('native article imagery uses decoded animated frames; changing identity or leaving drops them', async () => {
  let current=true;const frames=[{},{}];
  const view=localCard({captureOwner:()=>()=>current,publicImages:()=>undefined,
    load:async()=>frames[0],getAnimation:()=>({frames,duration:270})});
  view.setVisible(true);await new Promise(setImmediate);assert.equal(view.picture.frames,frames);
  assert.equal(view.picture.options.duration,270);assert.equal(view.picture.options.iterations,-1);
  view.setVisible(false);assert.equal(view.picture,undefined);view.setVisible(true);current=false;
  await new Promise(setImmediate);assert.equal(view.picture,undefined);
});
