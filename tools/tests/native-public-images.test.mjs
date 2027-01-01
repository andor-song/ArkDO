import test from 'node:test';
import assert from 'node:assert/strict';
import { uiFixture, readEts, method } from './helpers/arkui-vm.mjs';

const src = 'https://linux.do/uploads/default/optimized/1X/img.png';
const avatar = 'https://linux.do/user_avatar/linux.do/alice/96/1_2.png';
const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]).buffer;
const ok = { responseCode: 200, header: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=120' }, result: png };
function fixture() {
  const requests = [], releases = [], sizes = [], queue = [];
  const state = { dns: '', now: 1000, width: 3200, height: 1600, bytes: 2000000 };
  const http = { RequestMethod: {GET: 'GET'}, HttpDataType: {ARRAY_BUFFER:'bytes'}, createHttp() {
    const req = {destroyed:0}; requests.push(req);
    return { enableAutoCookie(value) {req.cookies = value;}, destroy() {req.destroyed++;},
      async request(url, options) {Object.assign(req, {url, options}); return (queue.shift() || (() => ok))();} };
  }};
  const image = {createImageSource() {return {
    async getImageInfo() {return { size: {width:state.width, height:state.height} };},
    async createPixelMap(options) {sizes.push(options.desiredSize); return {getPixelBytesNumber: () => state.bytes};},
    async release() {releases.push(true);}
  };}};
  const f = uiFixture({http, image, ArrayBuffer, Date: {now: () => state.now}, LINUX_DO_HOST:'linux.do', AppConstants: {BASE_URL:'https://linux.do'}});
  f.load('services/network/PublicDnsPolicy');
  f.load('services/network/PublicReadTask');
  f.load('services/network/DohResolver');
  f.load('services/network/StrictDohRequest');
  f.run('DohResolver.prototype.resolve = async () => []');
  for (const file of ['PublicMedia','PublicPageValidator','PublicImageLoader']) f.load('services/topic/'+file);
  return {requests, releases, sizes, queue, state, loader:new (f.run('PublicImageLoader'))(() => state.dns)};
}

test('image requests are isolated bounded HTTPS reads, sized in ImageKit, and coalesced', async () => {
  const {loader, requests, sizes, releases} = fixture();
  const [a,b] = await Promise.all([loader.load(src),loader.load(src)]);
  assert.ok(a); assert.equal(a,b); assert.equal(await loader.load(src),a);
  assert.equal(requests.length,1); const req = requests[0];
  assert.equal(req.url,src); assert.equal(req.cookies,false); assert.equal(req.destroyed,1);
  assert.equal(req.options.dnsOverHttps, undefined); assert.equal(req.options.method,'GET');
  assert.equal(req.options.expectDataType,'bytes'); assert.equal(req.options.maxRedirects,0); assert.equal(req.options.usingCache,false); assert.equal(req.options.usingProxy,false);
  assert.deepEqual(Object.keys(req.options.header),['Accept']); assert.ok(req.options.maxLimit <= 4194304);
  assert.ok(await loader.load(avatar)); assert.deepEqual(sizes.map(s => [s.width,s.height]), [[1024,512],[96,48]]);
  assert.equal(releases.length,2);
});

test('explicit photo sharing uses the same restricted request, raster checks, size guard and cancellation', async () => {
  const {loader, requests, state, queue} = fixture();
  assert.equal(await loader.shareBytes('https://elsewhere.test/p.png'), undefined);
  assert.equal(await loader.shareBytes(avatar), undefined);
  state.dns = undefined;
  assert.equal(await loader.shareBytes(src), undefined); assert.equal(requests.length, 0);
  state.dns = '';
  assert.equal(await loader.shareBytes(src), png); assert.equal(requests[0].cookies, false);
  assert.equal(requests[0].options.maxRedirects, 0); assert.equal(requests[0].options.dnsOverHttps, undefined);
  queue.push(() => ({...ok, result: new ArrayBuffer(100)})); assert.equal(await loader.shareBytes(src), undefined);
  state.width = 9999; assert.equal(await loader.shareBytes(src), undefined);
  state.width = 100; const pending = loader.shareBytes(src); loader.dispose(); assert.equal(await pending, undefined);
  assert.equal(requests.length,4); assert.ok(requests.every(r => r.destroyed === 1));
});

test('media never requests other origins, ambiguous paths, unsupported types, or downgraded DNS', async () => {
  const {loader, requests, state} = fixture();
  for (const url of [src+'?key=a',src+'#part',src.replace('img','../img'),src.replace('img','%2fimg'),
    src.replace('linux.do','linux.do@other.test'),src.replace('https:','http:'),src.replace('png','svg'),
    'https://cdn.ldstatic.com.evil.test/original/4X/a.png','https://linux.do/session/current.json',
    'https://linux.do/other/img.png', 'https://not.ldstatic.com/original/a.png',src+'\n']) assert.equal(await loader.load(url),undefined);
  for(const dns of [undefined,'http://dns.test/dns-query']) {state.dns = dns; assert.equal(await loader.load(src),undefined);}
  assert.equal(requests.length,0);
});

test('bad status, MIME, signature, oversize and decoder errors fall back without poisoning retry', async () => {
  const {loader, requests, queue, state, releases} = fixture();
  for (const patch of [{responseCode:302},{responseCode:403},{header:{'Content-Type':'text/html'}},
    {result:new TextEncoder().encode('<svg></svg>').buffer},{result:new ArrayBuffer(4194305)}]) {
    queue.push(() => ({...ok,...patch})); assert.equal(await loader.load(src),undefined);
  }
  queue.push(() => {throw new Error('offline');}); assert.equal(await loader.load(src),undefined);
  assert.equal(releases.length,0); state.width=50000; assert.equal(await loader.load(src),undefined);
  state.width=500; assert.ok(await loader.load(src)); assert.equal(releases.length,2);
  assert.ok(requests.every(r => r.destroyed === 1));
});

test('only fresh cacheable pictures with unchanged DNS are reused; cache obeys byte limit', async () => {
  const {loader, state, queue, requests} = fixture();
  for(const header of [{'Cache-Control':'private, max-age=20'}, {'Cache-Control':'no-cache, max-age=30'},
    {'Cache-Control':'no-store'}, {'Set-Cookie':'x'}, {Vary:'Cookie'}, {Age:'120'}, {'Cache-Control':'max-age=0'}]) {
    queue.push(() => ({...ok,header:{...ok.header,...header}})); assert.ok(await loader.load(src));
  }
  const first = await loader.load(src); assert.equal(requests.length,8);state.now+=120001;
  const second = await loader.load(src); assert.notEqual(first,second); state.dns='https://dns.test/q';
  const third = await loader.load(src);assert.notEqual(second,third);
  for(let i=0;i<6;i++) await loader.load(src.replace('img',`other${i}`));
  assert.notEqual(await loader.load(src),third);
});

test('disposal cancels active work, drains waiters, rejects late results and prevents further network access', async () => {
  const {loader,requests,queue} = fixture(); const delayed=Promise.withResolvers();
  for(let i=0;i<8;i++) queue.push(()=>delayed.promise);
  const tasks = Array.from({length:8},(_,i) => loader.load(src.replace('img',`p${i}`)));
  await new Promise(setImmediate);assert.ok(requests.length>0 && requests.length<=3);
  loader.dispose(); delayed.resolve(ok); assert.ok((await Promise.all(tasks)).every(value=>!value));
  assert.equal(await loader.load(src),undefined); assert.ok(requests.length<=3); assert.ok(requests.every(r=>r.destroyed===1));
});

test('recycled pictures drop old pixels and ignore delayed callbacks; failures are explicitly retryable', async () => {
  const f=uiFixture();const source=readEts('views/components/PublicPicture');
  const View=f.run(`class View {${['setVisible','load','aboutToDisappear'].map(k=>method(source,k)).join('\n')}}; View`);
  const delayed=Promise.withResolvers();const map={};const queue=[delayed.promise,undefined,map];
  const view=Object.assign(new View(),{loader:{load:async()=>queue.shift()},url:src,epoch:0,visible:false});
  view.setVisible(true);view.aboutToDisappear();delayed.resolve(map); await new Promise(setImmediate);
  assert.equal(view.pixels,undefined);view.setVisible(true);await new Promise(setImmediate);
  assert.equal(view.failed,true);await view.load();assert.equal(view.pixels,map);assert.equal(view.failed,false);
  view.setVisible(false);assert.equal(view.pixels,undefined);
});

test('visible guest pictures discard results from a retired client and retry using the current one', async () => {
  const f=uiFixture(); const source=readEts('views/components/PublicPicture');
  const View=f.run(`class View {${method(source,'load')}}; View`);
  const delayed=Promise.withResolvers(); const fresh={}; let loader={load:()=>delayed.promise};
  const view=Object.assign(new View(),{loaderProvider:()=>loader, loader:{load(){throw Error('stale loader');}},url:src,epoch:0,visible:true});
  const first=view.load(); loader={load:async()=>fresh}; delayed.resolve({}); await first;
  assert.equal(view.pixels,undefined); assert.equal(view.failed,true);
  await view.load(); assert.equal(view.pixels,fresh); assert.equal(view.failed,false);
  loader=undefined; await view.load(); assert.equal(view.failed,true); assert.equal(view.pixels,undefined);
});
