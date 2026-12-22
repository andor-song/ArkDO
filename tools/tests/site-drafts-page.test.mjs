import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/views/pages/SiteDraftsPage.ets', import.meta.url), 'utf8');
const lifecycle = source.slice(source.indexOf('  aboutToAppear()'), source.indexOf('  build()'));
const methods = source.slice(source.indexOf('  private context()'), source.lastIndexOf('}'));
const settle = () => new Promise(resolve => setImmediate(resolve));
const entry = { url: 'https://www.tangpt.top/forums.php?action=reply&topicid=42', subject: '', message: '回复正文',
  title: '回复草稿', targetLabel: '主题 #42', returnUrl: 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=42',
  updatedAt: 1000, version: 'v1', submissionPending: false };
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function view() {
  const pending = [], removals = [], deletes = [], subscriptions = [], dialogs = [], toasts = [], resumed = [], reloads = [];
  const context = vm.createContext({
    $r: resource => resource, promptToast: (_, text) => toasts.push(text),
    SiteDraftPrefs: {
      list: () => { const next = deferred(); pending.push(next); return next.promise; },
      remove: (...args) => { deletes.push(args); const next = deferred(); removals.push(next); return next.promise; },
      subscribe: (baseUrl, listener) => {
        const subscription = { baseUrl, listener, active: true }; subscriptions.push(subscription);
        return () => { subscription.active = false; };
      }
    }
  });
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page { ${lifecycle} ${methods} }; Page`, { mode: 'transform' }), context);
  const page = Object.assign(new Page(), { baseUrl: 'https://www.tangpt.top', siteName: '不可躺', entries: [], loading: true,
    loadFailed: false, deletingUrl: '', active: false, generation: 0, loadSerial: 0,
    getUIContext: () => ({ getHostContext: () => ({}), showAlertDialog: dialog => dialogs.push(dialog) }),
    onResume: (...args) => resumed.push(args), onReloadReady: handler => reloads.push(handler)
  });
  return { page, pending, removals, deletes, subscriptions, dialogs, toasts, resumed, reloads, context };
}

test('returning to the mounted draft list replaces the old card and its resume/delete callbacks', async () => {
  const { page, pending, subscriptions, resumed, dialogs, deletes, context } = view();
  // ArkUI retains an item builder and its captured entry while its ForEach key
  // stays unchanged. Execute the real loop, using this framework boundary only.
  const loop = source.match(/ForEach\(this\.entries,[\s\S]*?\n\s*\},[^\n]+\)/)?.[0];
  assert.ok(loop, 'the production draft loop is available');
  const cards = new Map();
  let constructingKey;
  context.ForEach = (entries, build, keyOf) => {
    const keys = new Set();
    entries.forEach((item, index) => {
      const key = keyOf(item, index);
      keys.add(key);
      if (!cards.has(key)) { constructingKey = key; build(item, index); }
    });
    for (const key of cards.keys()) if (!keys.has(key)) cards.delete(key);
  };
  page.DraftCard = item => cards.set(constructingKey, {
    title: item.title, message: item.message,
    resume: () => page.resume(item), remove: () => page.confirmDelete(item)
  });
  const render = vm.runInContext(stripTypeScriptTypes(`(function() { ${loop} })`, { mode: 'transform' }), context);
  page.aboutToAppear(); pending[0].resolve([entry]); await settle();
  render.call(page);
  const oldCard = [...cards.values()][0];
  oldCard.resume();
  assert.equal(resumed.length, 1);
  const updated = { ...entry, title: '保存后的标题', message: '保存后的正文', version: 'v2' };
  // Same URL and timestamp deliberately: the persisted version is authoritative.
  subscriptions[0].listener(); pending[1].resolve([updated]); await settle();
  render.call(page);
  const currentCard = [...cards.values()][0];
  currentCard.resume();
  assert.equal(resumed.length, 2, 'continue editing must remain usable after saving and returning');
  assert.equal(currentCard.title, '保存后的标题');
  assert.equal(currentCard.message, '保存后的正文');
  currentCard.remove(); dialogs.at(-1).secondaryButton.action();
  assert.equal(deletes[0][3], 'v2', 'delete confirms the visible saved version');
  oldCard.resume();
  assert.equal(resumed.length, 2, 'a detached old card cannot resume a newer draft');
});

test('saved drafts load on appearance and committed editor changes refresh the mounted list', async () => {
  const { page, pending, subscriptions } = view();
  page.aboutToAppear();
  pending[0].resolve([entry]); await settle();
  assert.equal(page.entries[0], entry);
  assert.equal(page.loading, false);
  assert.equal(page.loadFailed, false);
  subscriptions[0].listener();
  const updated = { ...entry, message: '续写后正文', version: 'v2' };
  pending[1].resolve([updated]); await settle();
  assert.equal(page.entries[0].message, updated.message);
});

test('resume passes the original draft key and readable return destination without unlocking pending content', async () => {
  const { page, pending, resumed, deletes } = view();
  page.aboutToAppear();
  const guarded = { ...entry, submissionPending: true };
  const topic = { ...entry, url: 'https://www.tangpt.top/forums.php?action=newtopic&forumid=16', subject: '标题',
    returnUrl: 'https://www.tangpt.top/forums.php?action=viewforum&forumid=16' };
  pending[0].resolve([guarded, topic]); await settle();
  page.resume(guarded); page.resume(topic);
  assert.deepEqual(resumed, [[guarded.url, '继续回复', guarded.returnUrl], [topic.url, '继续主题', topic.returnUrl]]);
  assert.equal(guarded.submissionPending, true);
  assert.equal(deletes.length, 0);
  page.resume({ ...entry, version: 'stale' });
  assert.equal(resumed.length, 2);
});

test('delete asks for confirmation, waits for persistence and rejects repeated clicks', async () => {
  const { page, pending, dialogs, deletes, removals, toasts } = view();
  page.aboutToAppear(); pending[0].resolve([entry]); await settle();
  page.confirmDelete(entry);
  assert.equal(deletes.length, 0);
  dialogs[0].primaryButton.action();
  assert.equal(deletes.length, 0);
  dialogs[0].secondaryButton.action(); dialogs[0].secondaryButton.action();
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0][1], page.baseUrl);
  assert.equal(deletes[0][2], entry.url);
  assert.equal(deletes[0][3], entry.version);
  assert.equal(toasts.length, 0);
  assert.equal(page.entries.length, 1);
  removals[0].resolve(true); await settle();
  assert.deepEqual(toasts, ['草稿已删除']);
  pending[1].resolve([]); await settle();
  assert.equal(page.entries.length, 0);
  assert.equal(page.deletingUrl, '');
});

test('pending draft deletion explicitly keeps the sending guard and failures preserve the visible draft', async () => {
  const { page, pending, dialogs, removals, toasts } = view();
  const guarded = { ...entry, submissionPending: true };
  page.aboutToAppear(); pending[0].resolve([guarded]); await settle();
  page.confirmDelete(guarded);
  assert.match(dialogs[0].message, /发送结果.*未确认/);
  assert.match(dialogs[0].message, /防重复发布标记仍会保留/);
  dialogs[0].secondaryButton.action();
  removals[0].reject(new Error('disk unavailable')); await settle();
  assert.equal(page.entries[0], guarded);
  assert.equal(page.deletingUrl, '');
  assert.deepEqual(toasts, ['草稿未删除，请重试']);
});

test('deleting an old version refreshes the newer draft instead of claiming it was deleted', async () => {
  const { page, pending, dialogs, removals, toasts } = view();
  page.aboutToAppear(); pending[0].resolve([entry]); await settle();
  page.confirmDelete(entry); dialogs[0].secondaryButton.action();
  removals[0].resolve(false); await settle();
  pending[1].resolve([{ ...entry, version: 'new', message: '更新的草稿' }]); await settle();
  assert.match(toasts[0], /草稿已更新/);
  assert.equal(page.entries[0].version, 'new');
});

test('late list and delete callbacks cannot change a detached or newer appearance', async () => {
  const { page, pending, subscriptions, dialogs, removals, deletes, toasts, reloads } = view();
  page.aboutToAppear(); pending[0].resolve([entry]); await settle();
  page.confirmDelete(entry);
  const oldDialog = dialogs[0];
  page.aboutToDisappear(); page.aboutToAppear();
  oldDialog.secondaryButton.action();
  assert.equal(deletes.length, 0);
  assert.equal(subscriptions[0].active, false);
  subscriptions[0].listener(); reloads[0]();
  assert.equal(pending.length, 2);
  pending[1].resolve([entry]); await settle();
  page.confirmDelete(entry); dialogs[1].secondaryButton.action();
  page.aboutToDisappear();
  removals[0].resolve(true); await settle();
  assert.equal(toasts.length, 0);
  assert.equal(subscriptions[1].active, false);
});

test('newer reload results win and errors expose retry without losing the existing drafts', async () => {
  const { page, pending, reloads } = view();
  page.aboutToAppear(); reloads[0]();
  pending[1].resolve([entry]); await settle();
  pending[0].resolve([]); await settle();
  assert.equal(page.entries.length, 1);
  reloads[0](); pending[2].reject(new Error('store unavailable')); await settle();
  assert.equal(page.loadFailed, true);
  assert.equal(page.loading, false);
  assert.equal(page.entries.length, 1);
  reloads[0](); pending[3].resolve([entry]); await settle();
  assert.equal(page.loadFailed, false);
});
