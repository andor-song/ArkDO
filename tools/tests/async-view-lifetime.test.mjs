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
    .replace(method(source, 'build'), '').replace(/@State |@StorageProp\(\w+\) |@Watch\('[^']+'\) /g, '');
  return f.run(`${code}\nnew ${name}()`);
}

function mediaFixture(name = 'AudioPlayer', local = true) {
  const download = Promise.withResolvers(), creations = [], opened = [], closed = [];
  const f = uiFixture({ Log, LOG_TAG: name, REMOTE_MEDIA_UA: 'test', AppConstants: { BASE_URL: 'https://linux.do' },
    MediaSource: { needsDownloadBridge: () => local }, fileUri: { getUriFromPath: p => 'file://' + p }, VideoController: class {},
    fs: { OpenMode: { READ_ONLY: 0 }, openSync: path => ({ fd: opened.push(path) }), closeSync: file => closed.push(file.fd) },
    media: { createMediaSourceWithUrl: url => url, createAVPlayer() {
      const request = Promise.withResolvers(); creations.push(request); return request.promise;
    } } });
  f.load('services/content/MediaPlaybackCoordinator');
  const page = component(f, name);
  page.src = 'audio-or-video'; page.onResolveMedia = () => download.promise; page.aboutToAppear();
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

for (const local of [true, false]) test(`late ${local ? 'file' : 'stream'} player is released once without attaching events`, async () => {
  const { page, download, creations, opened, closed } = mediaFixture('AudioPlayer', local);
  page.onPrimaryTap(); download.resolve('/old'); await settle();
  page.aboutToDisappear();
  const old = player(); creations[0].resolve(old); await settle();
  assert.equal(old.releases, 1);
  assert.deepEqual(old.events, {});
  assert.equal(page.player, undefined);
  assert.equal(opened.length, closed.length);
});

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
  const { page, creations, coordinator } = mediaFixture('AudioPlayer', false);
  const old = player(); page.onPrimaryTap(); creations[0].resolve(old); await settle();
  old.events.stateChange('prepared');
  coordinator.notifyStarted(coordinator.register(() => {}));
  old.events.stateChange('playing');
  assert.equal(old.pauses, 1);
});

test('a downloaded video cannot populate a recycled component', async () => {
  const { page, download } = mediaFixture('VideoPlayer');
  page.start(); page.aboutToDisappear(); page.aboutToAppear();
  download.resolve('/old'); await settle();
  assert.equal(page.localUri, '');
  assert.equal(page.status, 'idle');
});

function renderFixture() {
  const time = clock(), scripts = [];
  const f = uiFixture({ ...time, Log, AppStorage: { setOrCreate() {} }, display: { getDefaultDisplaySync: () => ({ densityPixels: 2 }) } });
  f.load('services/content/MathRenderService');
  return { time, scripts, service: f.run('MathRenderService.getInstance()'),
    controller: { runJavaScript: async script => scripts.push(script) } };
}

test('math timeout also covers host startup; expired formulas are not sent on late attach', async () => {
  const { service, time, scripts, controller } = renderFixture();
  service.retain();
  const pending = service.render('x', true);
  assert.equal(service.render('x', true), pending);
  time.fire(8000);
  await assert.rejects(pending, /timeout/);
  service.attachController(controller);
  assert.equal(scripts.length, 0);
  const retry = service.render('x', true);
  assert.equal(scripts.length, 1);
  time.fire(8000);
  await assert.rejects(retry, /timeout/);
});

test('disposing a host settles queued formulas and allows the same formula on a new host', async () => {
  const { service, time, scripts, controller } = renderFixture();
  service.retain(); const pending = service.render('y', false); service.release();
  const result = pending.then(() => 'resolved', () => 'rejected');
  time.fire(20000);
  assert.equal(await Promise.race([result, settle().then(() => 'hung')]), 'rejected');
  service.retain(); service.attachController(controller);
  const again = service.render('y', false);
  assert.equal(scripts.length, 1);
  service.handleError([...service.pending.keys()][0], 'unavailable');
  await assert.rejects(again, /unavailable/);
  assert.equal(time.jobs.size, 0);
});

function inputFixture() {
  const time = clock(), frames = [], windows = [], events = [];
  const f = uiFixture({ ...time, DEFAULT_ACCENT: {}, KeyboardAvoidMode: { NONE: 0, OFFSET: 1 }, INPUT_MIN_HEIGHT: 40,
    INPUT_FOCUS_ID: 'input', EMOJI_PANEL_DEFAULT_HEIGHT: 300, NO_MAX_CHARS: 0, TextAreaController: class {}, RichEditorController: class {},
    window: { getLastWindow() { const req = Promise.withResolvers(); windows.push(req); return req.promise; } },
    CommentInputNextFrameTask: class { constructor(fn) { this.run = fn; } } });
  f.load('services/topic/MentionQuery');
  const page = component(f, 'CommentInputBar');
  page.getUIContext = () => ({ setKeyboardAvoidMode() {}, getHostContext() {}, postFrameCallback: cb => frames.push(cb),
    getFocusController: () => ({ requestFocus: () => events.push('focus'), clearFocus() {} }) });
  page.measureRichEditorHeight = () => events.push('measure');
  page.textController.setTextSelection = () => events.push('selection');
  page.aboutToAppear();
  return { page, time, frames, windows, events };
}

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

function levelFixture() {
  const time = clock(), requests = [];
  const f = uiFixture({ ...time, Log, LOG_TAG: 'connect', WebSessionManager: { configureCookieAccess() {} },
    LinuxDoConstants: { CONNECT_URL: 'connect' }, ConnectLevelParser: { parse: JSON.parse }, CONNECT_EXTRACT_SCRIPT: 'extract',
    webview: { WebviewController: class {
      loadUrl() {}
      runJavaScript(script) {
        if (script !== 'extract') return Promise.resolve('');
        const req = Promise.withResolvers(); requests.push(req); return req.promise;
      }
    } } });
  const src = readEts('views/pages/LevelProgressPage');
  const state = src.slice(src.indexOf('  private controller:'), src.indexOf('  build()'));
  const code = src.slice(src.indexOf('  private onConnectPageEnd('), src.indexOf('  private ringPercent('));
  const page = f.run(`${src.slice(src.indexOf('const READY_TIMEOUT_MS'), src.indexOf('/**'))}
    new class Page { ${state.replaceAll('@State ', '')} ${code} }()`);
  page.isLoggedIn = true; page.aboutToAppear(); page.onConnectPageEnd();
  return { page, time, requests };
}

const payload = id => JSON.stringify({ id, rings: [], bars: [] });
test('a timed-out Connect extraction cannot overwrite a retry or cancel its timeout', async () => {
  const { page, requests, time } = levelFixture();
  time.fire(20000); page.retry(); page.onConnectPageEnd();
  requests[0].resolve(payload('old')); await settle();
  assert.equal(page.data, undefined);
  assert.ok([...time.jobs.values()].some(job => job.delay === 20000));
  requests[1].resolve(payload('current')); await settle();
  assert.equal(page.data.id, 'current'); assert.equal(time.jobs.size, 0);
});

test('Connect ignores both late results and new web callbacks after closing', async () => {
  const { page, requests, time } = levelFixture();
  page.aboutToDisappear(); page.onConnectPageEnd(); page.onMainFrameError(true);
  requests[0].resolve(payload('stale')); await settle();
  assert.equal(requests.length, 1); assert.equal(page.data, undefined); assert.equal(time.jobs.size, 0);
});
