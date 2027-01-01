import assert from 'node:assert/strict';
import test from 'node:test';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const Log = { i() {}, e() {} };

function clock() {
  const jobs = new Map();
  let id = 0;
  return {
    jobs,
    setTimeout(fn, delay) { jobs.set(++id, { fn, delay }); return id; },
    clearTimeout(key) { jobs.delete(key); },
    fire(delay) {
      const entry = [...jobs].find(([, job]) => job.delay === delay);
      assert.ok(entry, `scheduled timer: ${delay}`);
      jobs.delete(entry[0]); entry[1].fn();
    }
  };
}

// Keep the real field initializers and lifecycle methods. Only the native ArkUI build tree is omitted.
function component(f, name) {
  const source = readEts(`views/components/${name}`);
  const code = source.slice(source.indexOf(`export struct ${name}`)).replace('export struct', 'class')
    .replace(method(source, 'build'), '').replace(/@State |@Prop |@StorageProp\(\w+\) |@Watch\('[^']+'\) /g, '');
  return f.run(`${code}\nnew ${name}()`);
}

function mediaFixture(name = 'AudioPlayer', src = 'https://linux.do/uploads/short-url/song.mp3') {
  const download = Promise.withResolvers(), creations = [], opened = [], closed = [];
  const f = uiFixture({ Log, LOG_TAG: name, canIUse: () => true, AppConstants: { BASE_URL: 'https://linux.do' },
    url: { URL: { parseURL: value => new URL(value) } },
    fileUri: { getUriFromPath: p => 'file://' + p }, VideoController: class {},
    fs: { OpenMode: { READ_ONLY: 0 }, openSync: path => ({ fd: opened.push(path) }), closeSync: file => closed.push(file.fd) },
    media: { createMediaSourceWithUrl: url => url, createAVPlayer() {
      const request = Promise.withResolvers(); creations.push(request); return request.promise;
    } } });
  f.load('services/content/MediaPlaybackCoordinator');
  f.load('services/content/MediaSource');
  f.load('services/content/WebAddress');
  const page = component(f, name);
  page.src = src; page.onResolveMedia = () => download.promise; page.aboutToAppear();
  return { page, creations, opened, closed, download, coordinator: f.run('MediaPlaybackCoordinator') };
}

function player() {
  return { events: {}, releases: 0, plays: 0, pauses: 0, on(event, cb) { this.events[event] = cb; },
    setMediaSource() {}, async prepare() {}, async play() { this.plays++; }, async pause() { this.pauses++; },
    async release() { this.releases++; } };
}

test('closing a post before audio download finishes never opens a file or creates a player', async () => {
  const { page, download, opened, creations } = mediaFixture();
  page.onPrimaryTap(); page.aboutToDisappear(); download.resolve('/old'); await settle();
  assert.deepEqual(opened, []);
  assert.equal(creations.length, 0);
});

for (const src of ['https://linux.do/uploads/short-url/song.mp3', 'https://external.test/song.mp3']) {
test(`late player for ${src} is released once without attaching events`, async () => {
  const { page, download, creations, opened, closed } = mediaFixture('AudioPlayer', src);
  page.onPrimaryTap(); download.resolve('/old'); await settle();
  page.aboutToDisappear();
  const old = player(); creations[0].resolve(old); await settle();
  assert.equal(old.releases, 1);
  assert.deepEqual(old.events, {});
  assert.equal(page.player, undefined);
  assert.equal(opened.length, closed.length);
});
}

test('audio failure frees the file immediately and late events cannot corrupt a successful retry', async () => {
  const { page, download, creations, closed } = mediaFixture();
  const old = player(), current = player();
  page.onPrimaryTap(); download.resolve('/song'); await settle();
  creations[0].resolve(old); await settle();
  old.events.error(new Error('failed')); await settle();
  assert.equal(old.releases, 1);
  assert.deepEqual(closed, [1]);
  assert.equal(page.status, 'error');
  page.onPrimaryTap(); await settle(); creations[1].resolve(current); await settle();
  current.events.stateChange('prepared'); current.events.stateChange('playing'); current.events.timeUpdate(1200);
  old.events.timeUpdate(5000); old.events.stateChange('paused'); old.events.error(new Error('late'));
  assert.equal(page.currentMs, 1200);
  assert.equal(page.status, 'playing');
  assert.equal(current.plays, 1);
  page.aboutToDisappear();
  assert.equal(current.releases, 1);
  assert.deepEqual(closed, [1, 2]);
});

test('another player taking over between play() and the playing event stops the late starter', async () => {
  const { page, creations, coordinator, download } = mediaFixture('AudioPlayer', 'https://external.test/song.mp3');
  const old = player(); page.onPrimaryTap(); download.resolve('/song'); await settle();
  creations[0].resolve(old); await settle();
  old.events.stateChange('prepared');
  coordinator.notifyStarted(coordinator.register(() => {}));
  old.events.stateChange('playing');
  assert.equal(old.pauses, 1);
  page.aboutToDisappear();
});

test('a downloaded video cannot populate a recycled component', async () => {
  const { page, download } = mediaFixture('VideoPlayer');
  page.start(); page.aboutToDisappear(); page.aboutToAppear();
  download.resolve('/old'); await settle();
  assert.equal(page.localUri, '');
  assert.equal(page.status, 'idle');
});

function renderFixture({ createTask = () => {}, pixelBytes = () => 2048 } = {}) {
  const time = clock(), tasks = [], cancelled = [], releases = [];
  const taskpool = {Task: class {constructor(fn, latex, block, dpr) {createTask(); Object.assign(this,{latex,block,dpr});}},
    execute(task, options) { const job = Promise.withResolvers(); tasks.push({task,options,...job}); return job.promise; },
    cancel(task) { cancelled.push(task); }};
  const image = {createImageSource(bytes) {assert.equal(Buffer.from(bytes).toString('utf8'), JSON.parse(rendered).svg);
    return { async createPixelMap() {return {getPixelBytesNumber:pixelBytes};},
    async release(){releases.push(1);} };}};
  const util = {TextEncoder: class {encodeInto(text) { return new TextEncoder().encode(text); }}};
  const f = uiFixture({ ...time, taskpool, image, util, display: { getDefaultDisplaySync: () => ({ densityPixels: 2 }) } });
  f.run(readEts('services/content/MathRenderService').replace(/^import .*;$/gm, '').replace('@Concurrent', '').replace(/^export /gm, ''));
  return { time, tasks, cancelled, releases, service: f.run('MathRenderService.getInstance()') };
}

const rendered = JSON.stringify({svg:'<svg width="32" height="16"></svg>',width:16,height:8,depth:1});

test('task construction failure frees its slot and a missing byte count does not strand a decoded formula', async () => {
  let failures = 2;
  const {service, tasks, time} = renderFixture({
    createTask() { if (failures-- > 0) throw new Error('no task'); },
    pixelBytes() { throw new Error('unavailable'); }
  });
  await assert.rejects(service.render('a', true), /unavailable/);
  await assert.rejects(service.render('b', true), /unavailable/);
  const retry = service.render('a', true);
  assert.equal(tasks.length, 1);
  tasks[0].resolve(rendered);
  assert.equal((await retry).cssWidth, 16);
  assert.equal(service.getCached('a', true), undefined);
  assert.equal(time.jobs.size, 0);
});

test('eviction uses the stored byte count instead of re-reading previously returned pixel maps', async () => {
  let calls = 0;
  const {service, tasks} = renderFixture({ pixelBytes() { calls++; return 7 * 1024 * 1024; } });
  const first = service.render('first', true), second = service.render('second', true);
  for (const task of tasks) task.resolve(rendered);
  await Promise.all([first, second]);
  assert.equal(calls, 2);
  assert.equal(service.getCached('first', true), undefined);
  assert.ok(service.getCached('second', true));
});

test('native math timeouts cover queue and execution; late completion cannot replace a retry', async () => {
  const {service, time, tasks, cancelled, releases} = renderFixture();
  service.retain(); const first = service.render('x', true);
  assert.equal(first, service.render('x', true)); assert.equal(tasks.length, 1);
  time.fire(8000); await assert.rejects(first, /timeout/); assert.deepEqual(cancelled, [tasks[0].task]);
  const retry = service.render('x',true); tasks[0].resolve(rendered); await settle();
  assert.equal(service.getCached('x',true),undefined); assert.equal(tasks.length,2);
  tasks[1].resolve(rendered); const result = await retry;
  assert.equal(result.cssWidth,16); assert.equal(result.cssHeight,8); assert.equal(result.depth,1);
  assert.equal(await service.render('x',true),result);assert.equal(releases.length,1);assert.equal(time.jobs.size,0);
});

test('last math owner leaving drains the bounded queue and stops incomplete tasks', async () => {
  const {service, time, tasks, cancelled} = renderFixture();
  service.retain(); service.retain(); const jobs = Array.from({length:6},(_,i)=>service.render('x'+i, false));
  const results = Promise.allSettled(jobs); assert.ok(tasks.length > 0 && tasks.length <= 2);
  service.release(); assert.equal(cancelled.length,0);service.release();time.fire(20000);
  assert.ok((await results).every(v=>v.status==='rejected'));assert.equal(cancelled.length,tasks.length);
  assert.ok(tasks.length<=2);assert.equal(time.jobs.size,0);
  service.retain(); const retry=service.render('x0',false);tasks.at(-1).reject(new Error('sensitive raw tex'));
  await assert.rejects(retry,/unavailable/);assert.equal(time.jobs.size,0);
});

test('math respects input and output budgets and keeps inline and block renders separate', async () => {
  const {service,tasks} = renderFixture(); service.retain();
  for(const raw of ['', ' '.repeat(100), 'x'.repeat(4097)]) await assert.rejects(service.render(raw,false));
  assert.equal(tasks.length,0);
  const a=service.render('y',true), b=service.render('y',false);assert.equal(tasks.length,2);
  assert.deepEqual(tasks.map(({task})=>[task.latex,task.block,task.dpr]),[['y',true,2],['y',false,2]]);
  tasks[0].resolve('not an image'); tasks[1].resolve(rendered); await assert.rejects(a);assert.ok(await b);
  assert.equal(service.getCached('y',true),undefined);
});

function inputFixture() {
  const time = clock(), frames = [], windows = [], events = [];
  const f = uiFixture({ ...time, DEFAULT_ACCENT: {}, Curve: { EaseOut: 0 }, KeyboardAvoidMode: { NONE: 0, OFFSET: 1 }, INPUT_MIN_HEIGHT: 40,
    INPUT_FOCUS_ID: 'input', EMOJI_PANEL_DEFAULT_HEIGHT: 300, NO_MAX_CHARS: 0, TextAreaController: class {}, RichEditorController: class {},
    window: { getLastWindow() { const req = Promise.withResolvers(); windows.push(req); return req.promise; } },
    CommentInputNextFrameTask: class { constructor(fn) { this.run = fn; } } });
  f.load('services/topic/MentionQuery');
  const page = component(f, 'CommentInputBar');
  page.getUIContext = () => ({ setKeyboardAvoidMode() {}, getHostContext() {}, animateTo: (_, update) => update(), postFrameCallback: cb => frames.push(cb),
    getFocusController: () => ({ requestFocus: () => events.push('focus'), clearFocus() {} }) });
  page.measureRichEditorHeight = () => events.push('measure');
  page.textController.setTextSelection = () => events.push('selection');
  page.aboutToAppear();
  return { page, time, frames, windows, events };
}

test('a reply bar Back closes the emoji panel before closing the editor', () => {
  const { page, events } = inputFixture();
  page.onClose = () => events.push('close');
  page.showEmojiKeyboard = true;
  page.onComposerBackTick();
  assert.equal(page.showEmojiKeyboard, false); assert.deepEqual(events, []);
  page.onComposerBackTick(); assert.deepEqual(events, ['close']);
  page.aboutToDisappear();
});

test('late window lookup cannot attach a stale keyboard listener after reopening the reply bar', async () => {
  const { page, windows, events } = inputFixture();
  const win = name => ({ on: (key, cb) => events.push(['on', name, cb]), off: (key, cb) => events.push(['off', name, cb]) });
  page.aboutToDisappear(); page.aboutToAppear();
  windows[1].resolve(win('current')); windows[0].resolve(win('old')); await settle(); page.aboutToDisappear();
  assert.deepEqual(events.map(([action, name]) => [action, name]), [['on', 'current'], ['off', 'current']]);
  assert.equal(events[0][2], events[1][2]);
});

test('closing cancels delayed keyboard focus and invalidates a pending second frame measurement', () => {
  const { page, time, frames, events } = inputFixture();
  page.focusInput(); page.showSystemKeyboard(); page.refreshRichEditorHeight(); frames.shift().run();
  page.aboutToDisappear();
  for (const job of time.jobs.values()) job.fn();
  frames.shift().run();
  assert.deepEqual(events, []);
});

test('old mention suggestions cannot reappear after deleting the mention or closing the bar', async () => {
  const { page, time } = inputFixture();
  const query = Promise.withResolvers(); page.searchUsers = () => query.promise;
  page.scheduleMentionQuery('@a', 2); time.fire(250); page.scheduleMentionQuery('done', 4);
  query.resolve([{ username: 'alice' }]); await settle();
  assert.equal(page.mentionSuggestions.length, 0);
  page.scheduleMentionQuery('@b', 2); page.aboutToDisappear();
  assert.equal(time.jobs.size, 0);
});

test('a successful submission for a closed bar cannot dismiss its replacement', async () => {
  const { page, events } = inputFixture();
  const send = Promise.withResolvers();
  Object.assign(page, { minChars: 1, text: 'original', onSubmit: () => send.promise, onClose: () => events.push('close') });
  const done = page.submit(); page.aboutToDisappear(); page.initialText = 'new'; page.aboutToAppear();
  send.resolve(true); await done;
  assert.equal(page.text, 'new'); assert.deepEqual(events, []);
});

import { connectData, nativeConnectPage } from './helpers/native-connect-ui.mjs';

function levelFixture() {
  const requests = [];
  const f = nativeConnectPage({ restore: () => {
    const request = Promise.withResolvers(); requests.push(request); return request.promise;
  } });
  f.mount();
  return { ...f, requests };
}

test('a timed-out Connect native request cannot overwrite a retry or cancel its timeout', async t => {
  const { page, requests, time, button } = levelFixture();
  t.after(() => page.aboutToDisappear());
  assert.equal(requests.length, 1, 'shown Connect starts a native restore');
  time.fire(20000); button('重试').props.onClick();
  assert.equal(requests.length, 2);
  requests[0].resolve({ state: 'ready', data: connectData('old') }); await settle();
  assert.equal(page.data, undefined);
  assert.ok([...time.jobs.values()].some(job => job.delay === 20000));
  requests[1].resolve({ state: 'ready', data: connectData('current') }); await settle();
  assert.equal(page.data.title, 'current'); assert.equal(time.jobs.size, 0);
});

test('Connect ignores both late native results and saved shown/retry callbacks after closing', async () => {
  const { page, requests, time, destination, accesses, show } = levelFixture();
  assert.equal(requests.length, 1, 'shown Connect starts a native restore');
  const shown = destination().props.onShown, retry = () => page.retry();
  page.aboutToDisappear(); shown(); retry(); show();
  requests[0].resolve({ state: 'ready', data: connectData('stale') }); await settle();
  assert.equal(requests.length, 1); assert.equal(page.data, undefined); assert.equal(time.jobs.size, 0);
  assert.equal(accesses[0].disposed, true);
});
