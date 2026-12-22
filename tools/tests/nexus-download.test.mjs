import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, openSync, closeSync, readSync, statSync,
  writeFileSync, unlinkSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const file = new URL('../../entry/src/main/ets/services/site/nexus/NexusTorrentFile.ets', import.meta.url);
const context = vm.createContext({});
if (existsSync(file)) vm.runInContext(stripTypeScriptTypes(readFileSync(file, 'utf8').replace(/^export /gm, ''), { mode: 'transform' }), context);
const Torrent = vm.runInContext('typeof NexusTorrentFile === "undefined" ? undefined : NexusTorrentFile', context);
const bytes = text => new TextEncoder().encode(text);

test('download names stay inside their directory and fit the WebDownloadItem UTF-8 limit', () => {
  assert.equal(typeof Torrent, 'function', 'torrent download file policy is required');
  for (const name of ['../../seed.torrent', '..\\..\\seed.torrent', '\u0000seed\n.torrent', '种子😀'.repeat(120) + '.torrent', '', '..']) {
    const safe = Torrent.fileName(name);
    assert.doesNotMatch(safe, /[\\/\u0000-\u001f\u007f]/);
    assert.match(safe, /\.torrent$/);
    assert.ok(Buffer.byteLength(safe, 'utf8') <= 200);
    assert.equal(safe.includes('\ufffd'), false);
  }
});

test('a downloaded torrent must be a complete bencoded dictionary with an info dictionary', () => {
  assert.equal(typeof Torrent, 'function');
  assert.equal(Torrent.isTorrent(bytes('d8:announce14:https://x.test4:infod6:lengthi1e4:name1:x12:piece lengthi1e6:pieces20:01234567890123456789ee')), true);
  assert.equal(Torrent.isTorrent(bytes('d4:infod4:name1:x9:file treed1:ad0:d6:lengthi1eeee12:meta versioni2eee')), true);
  for (const body of ['', '<html>请重新登录</html>', 'd5:error4:nopee', 'd4:info4:texte', 'd4:infode',
    'd4:infodeeTRAILING', 'd4:infod4:name999:xee', 'd4:infod1:ai-0eee']) {
    assert.equal(Torrent.isTorrent(bytes(body)), false, body);
  }
});

function downloadHarness() {
  const directory = mkdtempSync(join(tmpdir(), 'arkdo-torrent-'));
  const events = [];
  let delegate;
  let selection = [];
  let pickerError;
  let copyError;
  const targetHandles = new Set();
  const sdk = vm.createContext({ NexusTorrentFile: Torrent, Date,
    fs: {
      OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1 },
      accessSync: existsSync, mkdirSync, statSync, unlinkSync,
      openSync: path => ({ fd: openSync(path, 'r') }),
      readSync: (fd, buffer) => readSync(fd, Buffer.from(buffer), 0, buffer.byteLength, 0),
      closeSync: file => closeSync(file.fd),
      open: async path => { const file = { fd: openSync(path, 'w') }; targetHandles.add(file.fd); return file; },
      copyFile: async (path, fd) => { if (copyError) throw copyError; writeFileSync(fd, readFileSync(path)); },
      close: async file => { closeSync(file.fd); targetHandles.delete(file.fd); }
    },
    picker: {
      DocumentSaveOptions: class {}, DocumentPickerMode: { DEFAULT: 0 },
      DocumentViewPicker: class { async save() { if (pickerError) throw pickerError; return selection; } }
    },
    webview: { WebDownloadDelegate: class {
      onBeforeDownload(fn) { this.before = fn; }
      onDownloadUpdated(fn) { this.updated = fn; }
      onDownloadFinish(fn) { this.finish = fn; }
      onDownloadFailed(fn) { this.failed = fn; }
    } }, Log: { i() {}, w() {} }
  });
  const base = new URL('../../entry/src/main/ets/services/site/nexus/', import.meta.url);
  for (const name of ['NexusSitePolicy', 'NexusDownloadSession']) {
    const target = new URL(`${name}.ets`, base);
    if (!existsSync(target)) continue;
    vm.runInContext(stripTypeScriptTypes(readFileSync(target, 'utf8').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''),
      { mode: 'transform' }), sdk);
  }
  const Session = vm.runInContext('typeof NexusDownloadSession === "undefined" ? undefined : NexusDownloadSession', sdk);
  assert.equal(typeof Session, 'function', 'the TangPT Webview must own an actual download session');
  const session = new Session({ cacheDir: directory }, { setDownloadDelegate(value) { delegate = value; } }, event => events.push(event));
  assert.equal(session.attach(), true);
  let count = 0;
  const item = (content = 'd4:infod4:name1:xee', address = 'https://www.tangpt.top/download.php?id=42') => {
    const guid = `${++count}`;
    const task = { path: '', canceled: false,
      getGuid: () => guid, getUrl: () => address, getOriginalUrl: () => address,
      getSuggestedFileName: () => '../../相同名称.torrent', getFullPath: () => task.path, getPercentComplete: () => 50,
      start(path) { task.path = path; writeFileSync(path, content); }, cancel() { task.canceled = true; }
    };
    return task;
  };
  return { session, events, get delegate() { return delegate; }, item, directory,
    select: paths => { selection = paths; },
    failPicker: error => { pickerError = error; }, failCopy: error => { copyError = error; }, targetHandles,
    cleanup: () => { for (const fd of targetHandles) closeSync(fd); rmSync(directory, { recursive: true, force: true }); } };
}

test('the document download delegate writes unique files and reports completion only after valid bytes arrive', () => {
  const h = downloadHarness();
  try {
    const first = h.item(), second = h.item();
    h.delegate.before(first);
    h.delegate.before(second);
    assert.notEqual(first.path, second.path);
    assert.equal(h.events.some(event => event.state === 'complete'), false);
    h.delegate.finish(first);
    assert.equal(h.events.at(-1).state, 'complete');
    assert.equal(h.events.at(-1).filePath, first.path);
    assert.equal(existsSync(first.path), true);
    const html = h.item('<html>请重新登录</html>');
    h.delegate.before(html);
    h.delegate.finish(html);
    assert.equal(h.events.at(-1).state, 'failed');
    assert.equal(existsSync(html.path), false);
  } finally { h.session.dispose(); h.cleanup(); }
});

test('leaving cancels active tasks and late callbacks cannot report completion', () => {
  const h = downloadHarness();
  try {
    const task = h.item();
    h.delegate.before(task);
    h.session.dispose();
    const previous = h.events.length;
    h.delegate.finish(task);
    h.delegate.failed(task);
    assert.equal(task.canceled, true);
    assert.equal(h.events.length, previous);
    const foreign = h.item('', 'https://example.org/file.torrent');
    h.delegate.before(foreign);
    assert.equal(foreign.canceled, true);
  } finally { h.cleanup(); }
});

test('save-as copies completed bytes to the selected document and treats cancellation separately', async () => {
  const h = downloadHarness();
  try {
    const task = h.item();
    h.delegate.before(task);
    h.delegate.finish(task);
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'cancelled');
    const target = join(h.directory, 'selected.torrent');
    h.select([target]);
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'saved');
    assert.deepEqual(readFileSync(target), readFileSync(task.path));
    assert.equal(await h.session.save('/unregistered-file', 'seed.torrent'), 'failed');
  } finally { h.session.dispose(); h.cleanup(); }
});

// Break caught: keeping a failed task/file registered, accepting a late finish,
// or allowing an earlier failure to prevent the next valid download.
test('an active download failure removes partial bytes and ignores later completion before retry', async () => {
  const h = downloadHarness();
  try {
    const task = h.item();
    h.delegate.before(task);
    assert.equal(existsSync(task.path), true);
    h.delegate.failed(task);
    assert.equal(h.events.at(-1).state, 'failed');
    assert.equal(h.events.at(-1).filePath, '');
    assert.equal(existsSync(task.path), false);
    const eventCount = h.events.length;
    h.delegate.finish(task);
    h.delegate.updated(task);
    h.delegate.failed(task);
    assert.equal(h.events.length, eventCount);
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'failed');
    const retry = h.item();
    h.delegate.before(retry);
    h.delegate.finish(retry);
    assert.equal(h.events.at(-1).state, 'complete');
    assert.equal(h.events.at(-1).filePath, retry.path);
    assert.equal(existsSync(retry.path), true);
  } finally { h.session.dispose(); h.cleanup(); }
});

// Break caught: treating a rejected picker as cancellation/success, writing a
// destination despite rejection, or losing the completed bytes required for retry.
test('a rejected save picker reports failure without losing the completed download', async () => {
  const h = downloadHarness();
  try {
    const task = h.item();
    h.delegate.before(task);
    h.delegate.finish(task);
    const original = Buffer.from('d4:infod4:name1:xee');
    const target = join(h.directory, 'picker-retry.torrent');
    h.select([target]);
    h.failPicker({ code: 13900042, message: 'controlled picker failure' });
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'failed');
    assert.equal(existsSync(target), false);
    assert.deepEqual(readFileSync(task.path), original);
    assert.equal(h.targetHandles.size, 0);
    h.failPicker(undefined);
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'saved');
    assert.deepEqual(readFileSync(target), original);
  } finally { h.session.dispose(); h.cleanup(); }
});

// Break caught: reporting success after copy failure, leaking the destination
// descriptor by skipping finally, or discarding the source needed for retry.
test('a rejected document copy closes its handle and leaves the download available for retry', async () => {
  const h = downloadHarness();
  try {
    const task = h.item();
    h.delegate.before(task);
    h.delegate.finish(task);
    const original = Buffer.from('d4:infod4:name1:xee');
    const target = join(h.directory, 'copy-retry.torrent');
    h.select([target]);
    h.failCopy({ code: 13900020, message: 'controlled copy failure' });
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'failed');
    assert.equal(h.targetHandles.size, 0);
    assert.deepEqual(readFileSync(task.path), original);
    h.failCopy(undefined);
    assert.equal(await h.session.save(task.path, 'seed.torrent'), 'saved');
    assert.equal(h.targetHandles.size, 0);
    assert.deepEqual(readFileSync(target), original);
  } finally { h.session.dispose(); h.cleanup(); }
});
