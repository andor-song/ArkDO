import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { uiFixture, readEts } from './helpers/arkui-vm.mjs';

const root = new URL('../../', import.meta.url);
let source = readEts('services/network/BridgeImageLoader');
if (process.env.ARKDO_IMAGE_CACHE_BASELINE === '1') {
  const baseline = JSON.parse(readFileSync(new URL('.superpowers/sdd/2026-12-29-native-client/native-image-cache-baseline.json', root)));
  source = readFileSync(new URL(baseline.before, root), 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), baseline.sha256, 'immutable beforeimage must match');
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => Promise.withResolvers();
const url = 'https://linux.do/uploads/private.png?secret=URL_SECRET';
const ok = { ok: true, base64: 'iVBORw0KGgo=', contentType: 'image/png' };
const info = { size: { width: 640, height: 480 } };

// Real complete loader; only the supplied ForumImageClient and OS ImageKit/ArkTS
// boundaries are doubles. No transport helper, Web, network or device is used.
function fixture({ concurrency = 1, entries = 10, side = 96, budget = 1024 } = {}) {
  const calls = [], sources = [], decodes = [], logs = [], pixels = [];
  const state = { scope: 'A', guest: undefined, cost: 4 };
  const control = { fetch: async () => ok, info: async () => info,
    decode: async () => {
      const pixel = { getPixelBytesNumber() { if (control.cost) return control.cost(); return state.cost; },
        releases: 0, release() { this.releases++; } };
      pixels.push(pixel); return pixel;
    }, release: async () => {} };
  const image = { PixelMapFormat: { RGBA_8888: 3 }, createImageSource(buffer) {
    assert.equal(Buffer.from(buffer).toString('base64'), ok.base64, 'exact decoded byte slice reaches ImageKit');
    const source = { releases: 0,
      getImageInfo() { return control.info(source); },
      getFrameCount() { return control.frameCount(); },
      getDelayTimeList() { return control.delays(); },
      createPixelMapList() { return control.frames(); },
      createPixelMap(options) { decodes.push(options); return control.decode(source, options); },
      release() { source.releases++; return control.release(source); } };
    sources.push(source); return source;
  } };
  const util = { Type: { BASIC: 0 }, Base64Helper: class {
    decodeSync(value) {
      // A deliberately offset backing buffer also catches accidental whole-buffer decode.
      const bytes = Buffer.from(value, 'base64'), padded = new Uint8Array(bytes.length + 8);
      padded.set(bytes, 3); return padded.subarray(3, bytes.length + 3);
    }
  } };
  const f = uiFixture({ image, util, Uint8Array, ArrayBuffer, Log: { i: value => logs.push(value) } });
  const Loader = f.run(`(() => { ${source.replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '')}; return BridgeImageLoader; })()`);
  const loader = new Loader('cache-test', concurrency, entries, side, budget);
  let disposals = 0;
  const makeClient = () => ({ mediaScope: () => state.scope, publicImages: () => state.guest,
    getImageBase64(target) { calls.push(target); return control.fetch(target); }, dispose() { disposals++; } });
  const client = makeClient(); loader.attachBridge(client);
  return { loader, client, makeClient, control, state, calls, sources, decodes, logs, pixels,
    get disposals() { return disposals; } };
}

// Each test title names a concrete break, rather than a private data structure.
test('65th unique pending image is rejected promptly, duplicates still join at capacity, and slots recover', async () => {
  const f = fixture({ concurrency: 3, entries: 100 }), held = deferred();
  f.control.fetch = () => held.promise;
  const accepted = Array.from({ length: 64 }, (_, i) => f.loader.load(`${url}&n=${i}`));
  let duplicateDone = false, overflowDone = false, overflowValue = 'pending';
  const duplicate = f.loader.load(`${url}&n=63`).then(value => { duplicateDone = true; return value; });
  const overflow = Promise.all(Array.from({ length: 200 }, (_, i) => f.loader.load(`${url}&overflow=${i}`)))
    .then(values => { overflowDone = true; overflowValue = values; });
  await tick();
  assert.equal(f.calls.length, 3, 'configured concurrency must be preserved');
  assert.equal(overflowDone, true, 'overflow must settle without waiting for held active requests');
  assert.ok(overflowValue.every(value => value === undefined));
  assert.equal(duplicateDone, false, 'dedupe must precede capacity rejection');
  held.resolve(ok);
  const values = await Promise.all(accepted); await overflow;
  assert.equal(await duplicate, values[63]); assert.equal(f.calls.length, 64);
  assert.ok(await f.loader.load(`${url}&recovered`)); assert.equal(f.calls.length, 65);
});

test('obsolete occupied active slots still count toward the 64 active-plus-queued bound', async () => {
  const f = fixture({ concurrency: 3, entries: 100 }), old = deferred(), fresh = deferred();
  f.control.fetch = () => old.promise;
  const obsolete = Array.from({ length: 3 }, (_, i) => f.loader.load(`${url}&old=${i}`));
  await tick(); f.state.scope = 'B'; f.loader.getCached(url);
  f.control.fetch = () => fresh.promise;
  const accepted = Array.from({ length: 61 }, (_, i) => f.loader.load(`${url}&new=${i}`));
  let overflowDone = false, overflowValue = 'pending', duplicateDone = false;
  const duplicate = f.loader.load(`${url}&new=60`).then(value => { duplicateDone = true; return value; });
  const overflow = f.loader.load(`${url}&overflow`).then(value => { overflowDone = true; overflowValue = value; });
  await tick();
  assert.equal(overflowDone, true, 'scope changes cannot hide still-occupied active slots from admission');
  assert.equal(overflowValue, undefined); assert.equal(duplicateDone, false); assert.equal(f.calls.length, 3);
  old.resolve(ok); await tick(); assert.equal(f.calls.length, 6);
  fresh.resolve(ok);
  assert.ok((await Promise.all(obsolete)).every(value => value === undefined));
  const values = await Promise.all(accepted); assert.ok(values.every(Boolean));
  assert.equal(await duplicate, values[60]); await overflow; assert.equal(f.calls.length, 64);
});

for (const change of ['scope', 'same-scope client']) {
  for (const phase of ['network', 'decode']) {
    test(`${change} invalidation promptly settles obsolete queue during hung ${phase}; late work cannot remove replacement`, async () => {
      const f = fixture(), held = deferred();
      if (phase === 'network') f.control.fetch = () => held.promise;
      else f.control.decode = () => held.promise;
      const active = f.loader.load(url);
      let queuedDone = false, queuedValue = 'pending';
      const queued = f.loader.load(`${url}&queued`).then(value => { queuedDone = true; queuedValue = value; });
      await tick();
      if (change === 'scope') { f.state.scope = 'B'; f.loader.stats(); }
      else f.loader.attachBridge(f.makeClient());
      const freshHeld = deferred(); f.control.fetch = () => freshHeld.promise;
      const replacement = f.loader.load(url), duplicate = f.loader.load(url);
      await tick();
      assert.equal(queuedDone, true, 'queued callers cannot depend on a hung active task');
      assert.equal(queuedValue, undefined); assert.equal(f.calls.length, 1, 'do not exceed the occupied active slot');
      const oldPixel = { getPixelBytesNumber: () => 4, releases: 0, release() { this.releases++; } };
      f.control.decode = async () => f.pixels[0] ?? oldPixel;
      held.resolve(phase === 'network' ? ok : oldPixel);
      assert.equal(await active, undefined); await queued; await tick();
      assert.equal(f.calls.length, 2); assert.equal(f.calls[1], url);
      assert.equal(f.loader.getCached(url), undefined, 'obsolete pixels cannot publish');
      const anotherDuplicate = f.loader.load(url); await tick();
      assert.equal(f.calls.length, 2, 'old finalizer cannot evict its same-URL replacement');
      freshHeld.resolve(ok);
      const pixel = await replacement;
      assert.ok(pixel); assert.equal(await duplicate, pixel); assert.equal(await anotherDuplicate, pixel);
      assert.equal(f.loader.getCached(url), pixel); assert.equal(oldPixel.releases, 0);
      assert.ok(f.sources.every(source => source.releases === 1)); assert.equal(f.disposals, 0);
    });
  }
}

test('queued entries recheck authority before dispatch even when scope changes without a public observation', async () => {
  const f = fixture(), held = deferred(); f.control.fetch = () => held.promise;
  const active = f.loader.load(url), queued = f.loader.load(`${url}&queued`);
  await tick(); f.state.scope = 'B'; held.resolve(ok);
  assert.equal(await active, undefined); assert.equal(await queued, undefined);
  assert.deepEqual(f.calls, [url]); assert.equal(f.sources.length, 0);
});

test('observed scope ABA never resurrects a revoked active decode or its queued sibling', async () => {
  const f = fixture({ concurrency: 2 }), old = deferred(), trigger = deferred(), fresh = deferred();
  f.control.fetch = target => target === url ? trigger.promise : Promise.resolve(ok);
  f.control.info = () => old.promise;
  const a = f.loader.load(url), b = f.loader.load(`${url}&sibling`);
  let queuedDone = false;
  const q = f.loader.load(`${url}&queued`).then(value => { queuedDone = true; return value; });
  await tick(); f.state.scope = 'B'; trigger.resolve(ok); await a; await tick();
  assert.equal(queuedDone, true, 'asynchronous mismatch observation must invalidate the queue');
  f.state.scope = 'A'; f.loader.stats();
  f.control.fetch = () => fresh.promise; f.control.info = async () => info;
  const replacement = f.loader.load(`${url}&sibling`); await tick();
  old.resolve(info); assert.equal(await b, undefined); assert.equal(await q, undefined); await tick();
  assert.equal(f.loader.getCached(`${url}&sibling`), undefined);
  const duplicate = f.loader.load(`${url}&sibling`); assert.equal(f.calls.length, 3);
  fresh.resolve(ok); assert.equal(await duplicate, await replacement);
});

const invalidMetadata = [
  ['missing metadata', undefined], ['missing size', {}], ['missing width', { size: { height: 10 } }],
  ['NaN width', { size: { width: NaN, height: 10 } }], ['infinite height', { size: { width: 10, height: Infinity } }],
  ['fractional width', { size: { width: 1.5, height: 10 } }], ['fractional height', { size: { width: 10, height: 1.5 } }],
  ['zero width', { size: { width: 0, height: 10 } }], ['negative height', { size: { width: 10, height: -1 } }],
  ['width over 8192', { size: { width: 8193, height: 1 } }], ['height over 8192', { size: { width: 1, height: 8193 } }],
  ['pixel count over 16000000', { size: { width: 4000, height: 4001 } }],
  ['numeric string width', { size: { width: '20', height: 10 } }]
];
for (const side of [0, 96]) {
  for (const [name, value] of invalidMetadata) {
    test(`${name} cannot reach createPixelMap with maxPixelSide=${side}`, async () => {
      const f = fixture({ side }); f.control.info = async () => value;
      assert.equal(await f.loader.load(url), undefined);
      assert.equal(f.decodes.length, 0); assert.equal(f.sources[0].releases, 1);
    });
  }
  test(`metadata rejection cannot fall back to original-resolution decode with maxPixelSide=${side}`, async () => {
    const f = fixture({ side }); f.control.info = async () => { throw new Error('INFO_SECRET'); };
    assert.equal(await f.loader.load(url), undefined);
    assert.equal(f.decodes.length, 0); assert.equal(f.sources[0].releases, 1);
  });
}

for (const [size, side, desired] of [
  [{ width: 8192, height: 1 }, 0, undefined], [{ width: 1, height: 8192 }, 96, { width: 1, height: 96 }],
  [{ width: 4000, height: 4000 }, 96, { width: 96, height: 96 }],
  [{ width: 640, height: 480 }, 96, { width: 96, height: 72 }],
  [{ width: 40, height: 30 }, 96, undefined]
]) {
  test(`valid ${size.width}x${size.height} preserves downsampling at side=${side}`, async () => {
    const f = fixture({ side }); let inspections = 0;
    f.control.info = async () => { inspections++; return { size }; };
    assert.ok(await f.loader.load(url)); assert.equal(inspections, 1);
    assert.deepEqual(f.decodes.map(value => value ? { ...value.desiredSize } : undefined), [desired]);
    assert.equal(f.sources[0].releases, 1);
  });
}

for (const cost of [undefined, NaN, Infinity, -1, 0, 1.5, 1025, '4']) {
  test(`pixel byte cost ${String(cost)} returns to caller but is never cached or released`, async () => {
    const f = fixture(); f.control.cost = () => cost;
    const pixel = await f.loader.load(url); assert.ok(pixel);
    assert.equal(f.loader.getCached(url), undefined);
    assert.equal(f.loader.stats().entries, 0); assert.equal(f.loader.stats().bytes, 0);
    assert.ok(await f.loader.load(url)); assert.equal(f.calls.length, 2);
    assert.equal(pixel.releases, 0);
  });
}
test('throwing pixel byte inspection returns to caller without a zero-cost cache entry', async () => {
  const f = fixture(); f.control.cost = () => { throw new Error('COST_SECRET'); };
  const pixel = await f.loader.load(url); assert.ok(pixel);
  assert.equal(f.loader.stats().entries, 0); assert.equal(f.loader.stats().bytes, 0);
  assert.equal(pixel.releases, 0);
});

test('entry and byte limits, exact budget admission, FIFO and clear never release UI-consumed pixels', async () => {
  const f = fixture({ entries: 2, budget: 8 });
  const a = await f.loader.load(url), b = await f.loader.load(`${url}&b`);
  assert.equal(await f.loader.load(url), a);
  const c = await f.loader.load(`${url}&c`);
  assert.equal(f.loader.getCached(url), undefined); assert.equal(f.loader.getCached(`${url}&b`), b);
  assert.equal(f.loader.stats().entries, 2); assert.equal(f.loader.stats().bytes, 8);
  f.state.cost = 8; const d = await f.loader.load(`${url}&d`);
  assert.equal(f.loader.stats().entries, 1); assert.equal(f.loader.stats().bytes, 8);
  assert.equal(f.loader.getCached(`${url}&c`), undefined); assert.equal(f.loader.getCached(`${url}&d`), d);
  assert.equal(f.loader.clear(), 8); assert.equal(f.loader.stats().bytes, 0);
  assert.ok([a, b, c, d].every(pixel => pixel.releases === 0));
});
test('zero entry budget has no one-entry exemption', async () => {
  const f = fixture({ entries: 0 }); assert.ok(await f.loader.load(url));
  assert.equal(f.loader.stats().entries, 0); assert.equal(f.loader.stats().bytes, 0);
});

test('failed reads, SVG and thrown decoder errors never log URL, base64 or error payloads', async () => {
  const f = fixture();
  f.control.fetch = async () => ({ ok: false, base64: 'BASE64_SECRET', contentType: '' });
  assert.equal(await f.loader.fetchBase64(url), ''); assert.equal(await f.loader.load(url), undefined);
  f.control.fetch = async () => ({ ...ok, contentType: 'image/svg+xml' });
  assert.equal(await f.loader.load(url), undefined);
  f.control.fetch = async () => ok;
  f.control.decode = async () => { throw { message: 'MESSAGE_SECRET', body: 'BODY_SECRET', base64: 'BASE64_SECRET' }; };
  assert.equal(await f.loader.load(url), undefined);
  assert.ok(f.logs.length >= 4);
  for (const line of f.logs) assert.doesNotMatch(line, /https:|URL_SECRET|MESSAGE_SECRET|BODY_SECRET|BASE64_SECRET|iVBOR/);
  assert.equal(f.sources[0].releases, 1); assert.equal(f.calls.length, 4, 'failures never automatically retry');
});

for (const mode of ['throw', 'reject']) {
  test(`ImageSource release ${mode} is handled exactly once without stranding the next load`, async () => {
    const f = fixture();
    f.control.release = () => { if (mode === 'throw') throw new Error('RELEASE_SECRET');
      return Promise.reject(new Error('RELEASE_SECRET')); };
    await f.loader.load(url); await tick();
    assert.equal(f.sources[0].releases, 1);
    f.control.release = async () => {};
    assert.ok(await f.loader.load(`${url}&next`)); assert.equal(f.sources[1].releases, 1);
    assert.ok(f.pixels.every(pixel => pixel.releases === 0));
    for (const line of f.logs) assert.doesNotMatch(line, /RELEASE_SECRET|URL_SECRET/);
  });
}

test('network and decode rejection resolve undefined, release owned sources once and permit explicit retry', async () => {
  const f = fixture(); f.control.fetch = async () => { throw new Error('NETWORK_SECRET'); };
  assert.equal(await f.loader.load(url), undefined); assert.equal(f.sources.length, 0);
  f.control.fetch = async () => ok;
  f.control.decode = async () => { throw new Error('DECODE_SECRET'); };
  assert.equal(await f.loader.load(url), undefined); assert.equal(f.sources[0].releases, 1);
  f.control.decode = async () => ({ getPixelBytesNumber: () => 4 });
  assert.ok(await f.loader.load(url)); assert.equal(f.calls.length, 3);
});

test('guest PublicImageSource owns decoding and cache policy; retired guest results cannot publish', async () => {
  const f = fixture(), held = deferred(), guestCalls = [], pixel = {};
  const guest = { load: target => { guestCalls.push(target); return held.promise; }, shareBytes: async () => undefined };
  f.state.guest = guest;
  assert.equal(f.loader.publicImages(), guest);
  const pending = f.loader.load(url); await tick();
  f.loader.attachBridge(f.makeClient()); held.resolve(pixel);
  assert.equal(await pending, undefined);
  guest.load = async target => { guestCalls.push(target); return pixel; };
  assert.equal(await f.loader.load(url), pixel); assert.equal(f.loader.getCached(url), undefined);
  assert.equal(f.loader.stats().entries, 0); assert.equal(f.calls.length, 0); assert.equal(f.sources.length, 0);
  assert.equal(guestCalls.length, 2); assert.equal(f.disposals, 0);
});

function motionFixture(budget = 8192) {
  const f = fixture({budget, side:256, entries:1});
  const frames = [0,1,2].map(index => ({index, getPixelBytesNumber: () => 1024}));
  Object.assign(f.control, { info: async () => ({size:{width:16,height:16}}),
    fetch: async () => ({...ok,contentType:'image/gif'}), frameCount: async () => 3,
    delays: async () => [120,80,100], frames: async () => frames });
  return {...f, frames};
}

test('native animation delivers local frames with duration and charges all frames until eviction or an identity change', async () => {
  const f = motionFixture();
  assert.equal(await f.loader.load(url), f.frames[0]);
  const motion = f.loader.getAnimation(url);
  assert.equal(motion.frames, f.frames); assert.equal(motion.duration, 300);
  assert.equal(f.loader.stats().bytes, 3072); assert.equal(f.sources[0].releases,1);
  await f.loader.load(`${url}2`); assert.equal(f.loader.getAnimation(url),undefined);
  assert.equal(f.loader.stats().bytes,3072); f.state.scope='B';
  assert.equal(f.loader.getAnimation(`${url}2`),undefined); assert.equal(f.loader.stats().bytes,0);
});

for (const failure of ['area','frames','count','delays','metadata','budget','disabled']) {
  test(`motion ${failure} falls back to a single bounded frame without a second transfer`, async () => {
    const f = motionFixture(failure==='budget'?2048:8192); let lists=0;
    f.control.frames = async () => { lists++; return failure==='frames'?f.frames.slice(1):f.frames; };
    if (failure==='area') f.control.info = async () => ({size:{width:3000,height:3000}});
    if (failure==='count') f.control.frameCount = async () => 100000;
    if (failure==='delays') f.control.delays = async () => [100,Infinity,0];
    if (failure==='metadata') f.control.frameCount = async () => { throw Error('unsupported webp'); };
    if (failure==='disabled') f.loader.setAnimationEnabled(false);
    assert.ok(await f.loader.load(url)); assert.equal(f.loader.getAnimation(url), undefined);
    assert.equal(lists, failure==='frames'?1:0); assert.equal(f.calls.length,1);
    assert.equal(f.sources[0].releases,1); assert.equal(f.loader.stats().bytes,4);
    if(failure==='disabled') {
      f.loader.setAnimationEnabled(true);assert.equal(await f.loader.load(url),f.frames[0]);
      assert.equal(f.loader.getAnimation(url).duration,300);
    }
  });
}

test('account changes while ImageKit is returning animated frames cannot publish either first or remaining frames', async () => {
  const f=motionFixture(), wait=deferred(); f.control.frames=()=>wait.promise;
  const load=f.loader.load(url);await tick(); f.state.scope='B'; wait.resolve(f.frames);
  assert.equal(await load,undefined); assert.equal(f.loader.getAnimation(url),undefined);
  assert.equal(f.loader.stats().bytes,0); assert.equal(f.sources[0].releases,1);
});
