import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, method, readEts } from './helpers/arkui-vm.mjs';

function controls(file, names) {
  const pending = [], notices = [];
  const request = key => new Promise((resolve, reject) => pending.push({ key, resolve, reject }));
  const f = uiFixture({
    LoginGate: { ensureLoggedIn: () => true }, showToast: (_, text) => notices.push(text),
    MuteService: class { setCategoryMuted(id) { return request(id); } setTagMuted(tag) { return request(tag); } }
  });
  const source = readEts(`views/pages/${file}`);
  const page = f.run(`new class Page { ${names.map(name => method(source, name)).join('\n')} }()`);
  Object.assign(page, { bridge: {}, service: { togglePin: request }, getUIContext: () => ({}), showToast: text => notices.push(text) });
  return { page, pending, notices };
}

test('repeated bookmark taps send a single toggle, while another bookmark can complete independently', async () => {
  const { page, pending, notices } = controls('BookmarksPage', ['togglePin', 'sortPinnedFirst', 'withPinned']);
  const first = { id: 1, pinned: false }, second = { id: 2, pinned: false };
  Object.assign(page, { bookmarks: [first, second], pinningIds: [] });
  const one = page.togglePin(first), duplicate = page.togglePin(first), two = page.togglePin(second);
  assert.deepEqual(pending.map(p => p.key), [1, 2]);
  pending[1].resolve({ success: true });
  await two;
  assert.equal(page.bookmarks[0].id, 2);
  pending[0].reject(new Error('offline'));
  await Promise.all([one, duplicate]);
  assert.match(notices.at(-1), /刷新/);
  const retry = page.togglePin(first);
  pending[2].resolve({ success: true });
  await retry;
  assert.ok(page.bookmarks.every(item => item.pinned));
  assert.equal(page.pinningIds.length, 0);
});

test('category mutes merge out-of-order changes by id and unlock on transport failure', async () => {
  const { page, pending } = controls('MuteSettingsPage', ['toggleCategory']);
  Object.assign(page, { savingCategoryIds: [], mutedCategoryIds: [2, 3] });
  const a = page.toggleCategory({ id: 1 }, true), b = page.toggleCategory({ id: 2 }, false);
  await page.toggleCategory({ id: 1 }, true);
  assert.deepEqual(pending.map(p => p.key), [1, 2]);
  pending[1].resolve({ success: true });
  await b;
  pending[0].resolve({ success: true });
  await a;
  assert.deepEqual([...page.mutedCategoryIds], [3, 1]);
  const failed = page.toggleCategory({ id: 3 }, false);
  pending[2].reject(new Error('offline'));
  await failed;
  assert.deepEqual([...page.mutedCategoryIds], [3, 1]);
  assert.equal(page.savingCategoryIds.length, 0);
});

test('late tag save preserves text typed while waiting, and a rejected request releases the form', async () => {
  const { page, pending } = controls('MuteSettingsPage', ['muteTagInput', 'setTagMuted']);
  Object.assign(page, { tagInput: 'alpha', mutedTags: [], savingTag: false });
  const first = page.muteTagInput();
  page.tagInput = 'beta';
  pending[0].resolve({ success: true });
  await first;
  assert.equal(page.tagInput, 'beta');
  assert.deepEqual([...page.mutedTags], ['alpha']);
  const second = page.muteTagInput();
  pending[1].reject(new Error('offline'));
  await second;
  assert.equal(page.tagInput, 'beta');
  assert.equal(page.savingTag, false);
});
