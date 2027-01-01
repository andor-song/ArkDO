import assert from 'node:assert/strict';
import test from 'node:test';
import { connectFixture, connectCard, connectGreeting, connectHtml, connectReply,
  connectDeferred, connectSettle } from './helpers/native-connect-network.mjs';

const cookie = 'auth.session-token=connect-A; _t=forum-secret; cf_clearance=forbidden; partner=ignore';
const saved = '{"sessionToken":"saved"}';

test('Connect document binds the sole visible SSR greeting to native level data', async () => {
  const f = await connectFixture();
  assert.equal(typeof f.Parser.parseDocument, 'function', 'native parser must bind identity and data from one bounded document');
  const result = f.Parser.parseDocument(connectHtml());
  assert.equal(result.username, 'Alice'); assert.equal(result.data.title, '信任三级');
  assert.deepEqual(result.data.rings, [{ label: '访问天数', current: '45', target: '/ 50', val: 45, max: 50, met: false }]);
});

for (const [name, greeting] of [
  ['missing', ''], ['duplicate same identity', connectGreeting() + connectGreeting()],
  ['conflicting identities', connectGreeting() + connectGreeting('Bob')],
  ['unanchored quote', '<h1>引用：你好，用户 (Alice) 2级用户</h1>'],
  ['unsafe username', connectGreeting('Alice/../../Bob')],
  ['comment', `<!--${connectGreeting()}-->`], ['script', `<script>${connectGreeting()}</script>`],
  ['template', `<template>${connectGreeting()}</template>`], ['foreign', `<svg><text>你好，用户 (Alice) 2级用户</text></svg>`],
  ['textarea', '<textarea>你好，用户 (Alice) 2级用户</textarea>'],
  ['title', '<title>你好，用户 (Alice) 2级用户</title>'],
  ['raw text', '<xmp>你好，用户 (Alice) 2级用户</xmp>'],
  ['hidden', '<h1 hidden>你好，用户 (Alice) 2级用户</h1>'],
  ['attribute', '<h1 title="你好，用户 (Alice) 2级用户">其他内容</h1>']
]) test(`Connect identity rejects ${name} greeting rather than attributing another account`, async () => {
  const f = await connectFixture();
  assert.equal(typeof f.Parser.parseDocument, 'function', 'bounded authoritative document parser is missing');
  assert.equal(f.Parser.parseDocument(greeting + connectCard), null);
});

test('Connect ignores inert decoys but reads inline greeting text and requires a usable card', async () => {
  const f = await connectFixture();
  assert.equal(typeof f.Parser.parseDocument, 'function', 'bounded authoritative document parser is missing');
  const greeting = '<h1>你好，<strong>测试 &amp; 用户</strong> (Alice) 2级用户</h1>';
  assert.equal(f.Parser.parseDocument(`<template>${connectGreeting('Bob')}</template>${greeting}${connectCard}`).username, 'Alice');
  assert.equal(f.Parser.parseDocument(greeting), null);
});

for (const username of ['Alice', 'Bob']) {
  // Break: checking individual text-node prefixes misses a second visible
  // greeting whose prefix is split by inline markup, and commits its token.
  test(`Connect split-prefix second greeting for ${username} cannot grant data or replace saved credentials`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    const split = `<h1>你<span>好</span>，其他用户 (${username}) 3级用户</h1>`;
    f.control.reply = () => connectReply(connectGreeting() + split + connectCard);
    assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state: 'unavailable' });
    assert.equal(await f.vault().load(), saved);
  });
}

test('Connect sole greeting may split its prefix across visible inline nodes', async t => {
  const f = await connectFixture(), session = f.makeSession();
  t.after(() => session.dispose()); f.control.dns = '';
  f.control.reply = () => connectReply('<h1>你<span>好</span>，测试用户 (Alice) 2级用户</h1>' + connectCard);
  const result = await session.adoptVisibleLogin('104', 'Alice', cookie);
  assert.equal(result.state, 'ready'); assert.equal(result.data.rings[0].current, '45');
  assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'connect-A');
});

for (const [name, greeting] of [
  ['paragraph', '<div>你好，测试用户 (Alice) <p>unexpected visible content</p>2级用户</div>'],
  ['nested div', '<div>你好，测试用户 (Alice) <div>unexpected visible content</div>2级用户</div>'],
  ['heading', '<div>你好，测试用户 (Alice) <h2>unexpected visible content</h2>2级用户</div>'],
  ['split prefix', '<div>你<span>好</span>，测试用户 (Alice) <p>unexpected visible content</p>2级用户</div>'],
  ['trailing block', '<div>你好，测试用户 (Alice) 2级用户<p>unexpected visible content</p></div>']
]) {
  // Break: nearest-block buckets must not drop visible descendants and stitch
  // the remaining fragments into an identity that the whole block never had.
  test(`Connect visible child ${name} cannot be elided to authenticate or replace saved credentials`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    f.control.reply = () => connectReply(greeting + connectCard);
    assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state: 'unavailable' });
    assert.equal(await f.vault().load(), saved);
  });
}

test('Connect block-boundary rejection preserves inline identity and ignores hidden child blocks', async t => {
  const f = await connectFixture(), session = f.makeSession();
  t.after(() => session.dispose()); f.control.dns = '';
  f.control.reply = () => connectReply('<main><div><div>你<span>好</span>，测试用户 (Alice) ' +
    '<p hidden>ignored</p>2级用户</div></div></main>' + connectCard);
  const result = await session.adoptVisibleLogin('104', 'Alice', cookie);
  assert.equal(result.state, 'ready'); assert.equal(result.data.rings[0].current, '45');
  assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'connect-A');
});

for (const [name, card] of [
  ['empty ring skeleton', '<article class="card"><div class="tl3-rings"><div class="tl3-ring"></div></div></article>'],
  ['missing ring text', connectCard.replace(/<span class="tl3-ring-(?:label|current|target)">[^<]*<\/span>/g, '')],
  ['missing ring numbers', connectCard.replace('style="--val:45;--max:50"', '')],
  ['missing current number', connectCard.replace('--val:45;', '')],
  ['missing target number', connectCard.replace(';--max:50', '')],
  ['zero denominator', connectCard.replace('--max:50', '--max:0')],
  ['empty appended bar', connectCard.replace('</article>', '<div class="tl3-bar-item"></div></article>')],
  ['empty appended quota', connectCard.replace('</article>', '<div class="tl3-quota-card"></div></article>')],
  ['incomplete appended veto', connectCard.replace('</article>', '<div class="tl3-veto-item"><span class="tl3-veto-label">禁言</span></div></article>')]
]) {
  // Break: treating a non-null legacy parse as usable identity-bound data can
  // publish a loading/partial skeleton and commit an unverified candidate.
  test(`Connect document rejects ${name} without exposing or committing a candidate`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    f.control.reply = () => connectReply(connectGreeting() + card);
    assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state: 'unavailable' });
    assert.equal(await f.vault().load(), saved);
  });
}

test('Connect document usability leaves the legacy empty-card parser contract intact', async () => {
  const f = await connectFixture();
  const card = '<article class="card"><div class="tl3-rings"><div class="tl3-ring"></div></div></article>';
  assert.deepEqual(f.Parser.parse(card).rings, [{ label: '', current: '', target: '', val: 0, max: 0, met: false }]);
  assert.equal(f.Parser.parseDocument(connectGreeting() + card), null);
});

test('Connect document accepts a complete ring with genuine zero progress', async () => {
  const f = await connectFixture();
  const card = connectCard.replace('--val:45', '--val:0').replace('>45</span>', '>0</span>');
  const result = f.Parser.parseDocument(connectGreeting() + card);
  assert.equal(result.username, 'Alice'); assert.equal(result.data.rings[0].val, 0);
  assert.equal(result.data.rings[0].current, '0'); assert.equal(result.data.rings[0].max, 50);
});

test('Connect visible adoption fetches only its fixed root with an independent cookie before persistence', async () => {
  const f = await connectFixture(), session = f.makeSession();
  const result = await session.adoptVisibleLogin('104', 'alice', cookie);
  assert.equal(result.state, 'ready'); assert.equal(result.data.rings[0].current, '45');
  assert.deepEqual(JSON.parse(await f.vault().load()), { sessionToken: 'connect-A' });
  assert.equal(await f.vault('104', 'forum').load(), undefined);
  assert.equal(await f.vault('104', 'credit').load(), undefined);
  assert.equal(f.wire.length, 1); const request = f.wire[0];
  assert.equal(request.url, 'https://connect.linux.do/'); assert.equal(request.method, 'GET');
  assert.equal(request.body, undefined); assert.equal(request.headers.Cookie, 'auth.session-token=connect-A');
  assert.equal(Object.keys(request.headers).some(key => /authorization|csrf|user-agent/i.test(key)), false);
  assert.equal(request.configuration.transfer.autoRedirect, false);
  assert.equal(request.configuration.security.remoteValidation, 'system');
  assert.deepEqual(f.lookups, [['https://dns.test/dns-query', 'connect.linux.do']]);
  assert.deepEqual(request.configuration.dns.dnsRules('connect.linux.do', 443), ['192.0.2.42']);
  assert.deepEqual(request.configuration.dns.dnsRules('linux.do', 443), []);
  assert.ok(f.closed.every(Boolean)); session.dispose();
});

for (const input of [undefined, '_t=forum-only', 'auth.session-token=',
  'auth.session-token=a; auth.session-token=b', 'auth.session-token=a\r\nX-Evil: yes',
  'auth.session-token="quoted"', 'auth.session-token=a\\b']) {
  test(`Connect rejects malformed/ambiguous handoff ${JSON.stringify(input)} without I/O or vault replacement`, async () => {
    const f = await connectFixture(), session = f.makeSession(); await f.vault().save(saved);
    assert.equal((await session.adoptVisibleLogin('104', 'Alice', input)).state, 'unavailable');
    assert.equal(f.wire.length, 0); assert.equal(await f.vault().load(), saved); session.dispose();
  });
}

test('Connect mismatched handoff cannot persist, expose cards or overwrite a committed account', async () => {
  const f = await connectFixture(), session = f.makeSession(); await f.vault().save(saved);
  f.control.reply = () => connectReply(connectHtml('Bob'));
  const result = await session.adoptVisibleLogin('104', 'Alice', cookie);
  assert.equal(result.state, 'identity-mismatch'); assert.equal(result.data, undefined);
  assert.equal(await f.vault().load(), saved); assert.ok(f.closed.every(Boolean)); session.dispose();
});

for (const kind of ['mismatch', 'expired', 'deleted']) test(`Connect restore ${kind} clears only its own numeric account partition`, async () => {
  const f = await connectFixture(), session = f.makeSession();
  await f.vault().save(saved); await f.vault('105').save('{"sessionToken":"other"}');
  await f.vault('104', 'credit').save('credit-untouched');
  f.control.reply = () => kind === 'mismatch' ? connectReply(connectHtml('Bob')) : kind === 'expired' ? connectReply('', 401) :
    connectReply(connectHtml(), 200, { 'set-cookie': 'auth.session-token=; Path=/; Max-Age=0; Secure' });
  const result = await session.restore('104', 'Alice');
  assert.equal(result.state, kind === 'mismatch' ? 'identity-mismatch' : 'expired');
  assert.equal(result.data, undefined); assert.equal(await f.vault().load(), undefined);
  assert.equal(JSON.parse(await f.vault('105').load()).sessionToken, 'other');
  assert.equal(await f.vault('104', 'credit').load(), 'credit-untouched'); session.dispose();
});

for (const [name, reply, state] of [
  ['challenge', () => connectReply('<html>Just a moment...</html>', 403), 'challenge'],
  ['explicit challenge overrides JSON', () => connectReply('{}', 200, { 'content-type': 'application/json', 'cf-mitigated': 'challenge' }), 'challenge'],
  ['temporary HTTP error', () => connectReply('', 503), 'unavailable'],
  ['unrecognized markup', () => connectReply('<html><body>changed contract</body></html>'), 'unavailable'],
  ['redirect', () => connectReply('', 302, { location: 'https://linux.do/session/sso' }), 'unavailable'],
  ['wrong MIME', () => connectReply(connectHtml(), 200, { 'content-type': 'application/json' }), 'unavailable']
]) test(`Connect ${name} preserves committed credentials and never follows or exposes content`, async () => {
  const f = await connectFixture(), session = f.makeSession(); await f.vault().save(saved); f.control.reply = reply;
  const result = await session.restore('104', 'Alice');
  assert.equal(result.state, state); assert.equal(result.data, undefined);
  assert.equal(await f.vault().load(), saved); assert.equal(f.wire.length, 1); session.dispose();
});

test('Connect approved root cookie rotation is committed only after same-document identity verification', async () => {
  const f = await connectFixture(), session = f.makeSession(); await f.vault().save(saved);
  f.control.reply = () => connectReply(connectHtml(), 200, { 'set-cookie': [
    '_t=never-forward; Path=/', 'auth.session-token=evil; Path=/; Domain=linux.do',
    'auth.session-token=subpath; Path=/other', 'auth.session-token=rotated; Path=/; Secure; HttpOnly'
  ] });
  assert.equal((await session.restore('104', 'Alice')).state, 'ready');
  assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'rotated');
  f.control.reply = () => connectReply(connectHtml('Bob'), 200, { 'set-cookie': 'auth.session-token=wrong; Path=/; Secure' });
  assert.equal((await session.adoptVisibleLogin('104', 'Alice', cookie)).state, 'identity-mismatch');
  assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'rotated'); session.dispose();
});

for (const attributes of ['Secure; HttpOnly', 'Domain=.connect.linux.do; Secure; HttpOnly']) {
  // Break: rejecting an omitted Path loses a valid rotation from the only
  // supported response URL, whose cookie default path is already root.
  test(`Connect fixed-root default-path rotation persists after identity verification (${attributes})`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    f.control.reply = () => connectReply(connectHtml(), 200, {
      'set-cookie': `auth.session-token=default-root-rotated; ${attributes}`
    });
    assert.equal((await session.restore('104', 'Alice')).state, 'ready');
    assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'default-root-rotated');
    f.control.reply = () => connectReply();
    assert.equal((await session.restore('104', 'Alice')).state, 'ready');
    assert.equal(f.wire[1].headers.Cookie, 'auth.session-token=default-root-rotated');
  });
}

for (const deletion of ['auth.session-token=; Secure; HttpOnly',
  'auth.session-token=expired; Max-Age=0; Secure',
  'auth.session-token=expired; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure']) {
  // Break: ignoring root-default deletion wrongly publishes cards and retains
  // an expired credential instead of clearing just this Connect account.
  test(`Connect fixed-root default-path deletion expires only its own partition (${deletion})`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved); await f.vault('105').save('other-connect');
    await f.vault('104', 'credit').save('other-credit');
    await f.vault('104', 'forum').save('other-forum');
    f.control.reply = () => connectReply(connectHtml(), 200, { 'set-cookie': deletion });
    assert.deepEqual(await session.restore('104', 'Alice'), { state: 'expired' });
    assert.equal(await f.vault().load(), undefined);
    assert.equal(await f.vault('105').load(), 'other-connect');
    assert.equal(await f.vault('104', 'credit').load(), 'other-credit');
    assert.equal(await f.vault('104', 'forum').load(), 'other-forum');
  });
}

for (const attributes of ['Domain=linux.do; Secure', 'Path=/other; Secure']) {
  test(`Connect default-path support does not accept an ineligible cookie (${attributes})`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    f.control.reply = () => connectReply(connectHtml(), 200, {
      'set-cookie': `auth.session-token=not-eligible; ${attributes}`
    });
    assert.equal((await session.restore('104', 'Alice')).state, 'ready');
    assert.equal(await f.vault().load(), saved);
  });
}

for (const [document, state] of [[connectHtml('Bob'), 'identity-mismatch'], ['<main>unknown document</main>', 'unavailable']]) {
  test(`Connect default-path rotation cannot replace a committed token for ${state} handoff`, async t => {
    const f = await connectFixture(), session = f.makeSession();
    t.after(() => session.dispose()); f.control.dns = '';
    await f.vault().save(saved);
    f.control.reply = () => connectReply(document, 200, { 'set-cookie': 'auth.session-token=unverified; Secure' });
    assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state });
    assert.equal(await f.vault().load(), saved);
  });
}

test('Connect strict DNS failure is closed while AUTO fallback retains standard TLS without replay', async () => {
  const f = await connectFixture(), session = f.makeSession(); f.control.resolve = async () => [];
  assert.equal((await session.adoptVisibleLogin('104', 'Alice', cookie)).state, 'unavailable'); assert.equal(f.wire.length, 0);
  f.control.dns = 'https://dns.test/dns-query';
  assert.equal((await session.adoptVisibleLogin('104', 'Alice', cookie)).state, 'ready');
  assert.equal(f.wire.length, 1); assert.equal(f.wire[0].configuration.dns, undefined);
  assert.equal(f.wire[0].configuration.security.remoteValidation, 'system'); session.dispose();
});

test('Connect parsing failure and vault failure expose no ready state or response details', async () => {
  const f = await connectFixture(), session = f.makeSession();
  f.control.worker = async () => { throw new Error('secret response must not escape'); };
  assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state: 'unavailable' });
  assert.equal(await f.vault().load(), undefined);
  f.control.worker = task => task.fn(...task.args);
  f.control.beforeWrite = async () => { throw new Error('asset denied'); };
  assert.deepEqual(await session.adoptVisibleLogin('104', 'Alice', cookie), { state: 'storage-error' });
  f.control.beforeWrite = async () => {}; assert.equal(await f.vault().load(), undefined); session.dispose();
});

for (const stage of ['HTTP', 'parser', 'vault']) test(`Connect cancellation during ${stage} cannot publish or persist a late login`, async () => {
  const f = await connectFixture(), session = f.makeSession(), held = connectDeferred(); let entered = false;
  if (stage === 'HTTP') f.control.reply = () => { entered = true; return held.promise; };
  if (stage === 'parser') f.control.worker = async task => { entered = true; await held.promise; return task.fn(...task.args); };
  if (stage === 'vault') f.control.beforeWrite = async () => { entered = true; await held.promise; };
  const pending = session.adoptVisibleLogin('104', 'Alice', cookie);
  for (let i = 0; i < 100 && !entered; i++) await connectSettle(); assert.equal(entered, true);
  session.dispose(); held.resolve(stage === 'HTTP' ? connectReply() : undefined);
  assert.deepEqual(await pending, { state: 'cancelled' });
  assert.equal(await f.vault().load(), undefined); assert.ok(f.closed.every(Boolean));
});

test('Connect invalidation is latched across DNS ABA even after HTTP has completed', async () => {
  const f = await connectFixture(), session = f.makeSession(), held = connectDeferred(); let entered = false;
  f.control.worker = async task => { entered = true; await held.promise; return task.fn(...task.args); };
  const pending = session.adoptVisibleLogin('104', 'Alice', cookie);
  for (let i = 0; i < 100 && !entered; i++) await connectSettle(); assert.equal(entered, true);
  const original = f.control.dns; f.control.dns = ''; f.invalidate(); f.control.dns = original; f.invalidate();
  held.resolve(); assert.deepEqual(await pending, { state: 'cancelled' });
  assert.equal(await f.vault().load(), undefined); session.dispose(); assert.equal(f.invalidations.size, 0);
});

test('Connect account access requires a verified grant, not a cached login flag or unverified cookie', async () => {
  const f = await connectFixture(), access = f.makeAccess(); await f.vault().save(saved);
  assert.equal(access.hasAccount(), false); assert.equal(access.isReady(), false);
  assert.equal((await access.restore()).state, 'unavailable');
  assert.equal((await access.adoptVisibleLogin(cookie)).state, 'unavailable'); assert.equal(f.wire.length, 0);
  f.Context.publish(104, 'Alice', () => true);
  assert.equal((await access.restore()).state, 'ready'); assert.equal(access.isReady(), true);
  access.pause(); assert.equal(access.isReady(), false); const before = f.wire.length;
  await connectSettle(); assert.equal(f.wire.length, before); access.dispose();
});

test('Connect account replacement cancels old I/O and a same-account ABA cannot revoke its replacement', async () => {
  const f = await connectFixture(); let revoked = 0;
  const access = f.makeAccess(() => revoked++); const releaseOld = f.Context.publish(104, 'Alice', () => true);
  const held = connectDeferred(); f.control.reply = () => held.promise;
  const stale = access.adoptVisibleLogin(cookie); await connectSettle();
  f.Context.publish(104, 'Alice', () => true); f.control.reply = () => connectReply();
  assert.equal((await access.adoptVisibleLogin('auth.session-token=replacement')).state, 'ready');
  releaseOld(); held.resolve(connectReply()); assert.equal((await stale).state, 'cancelled');
  assert.equal(access.isReady(), true); assert.equal(JSON.parse(await f.vault().load()).sessionToken, 'replacement');
  assert.ok(revoked >= 2); access.dispose();
});

test('Connect hidden access and lost grant reject late cards without reopening or retaining resources', async () => {
  const f = await connectFixture(), access = f.makeAccess(); const release = f.Context.publish(104, 'Alice', () => true);
  const held = connectDeferred(); f.control.reply = () => held.promise;
  const pending = access.adoptVisibleLogin(cookie); await connectSettle();
  f.control.readable = false; access.pause(); release();
  assert.equal((await pending).state, 'cancelled'); held.resolve(connectReply()); await connectSettle();
  assert.equal(access.isReady(), false); assert.equal(await f.vault().load(), undefined);
  assert.ok(f.closed.every(Boolean)); access.dispose(); assert.equal(f.invalidations.size, 0);
});
