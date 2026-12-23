import assert from 'node:assert/strict';
import test from 'node:test';
import { editPageFixture as fixture, deferredEdit as deferred, flushEdit as flush, editOk as ok, editFailure as failure } from './helpers/edit-page-vm.mjs';
const make = options => fixture('ProfileEditPage', options);
const writes = f => f.calls.filter(c => ['update', 'avatar'].includes(c[0]));

test('profile cannot save before load completes or after load failure', async () => {
  const wait = deferred(), f = make({ handlers: { load: () => wait.promise } });
  f.page.aboutToAppear(); await f.page.save(); assert.equal(writes(f).length, 0);
  wait.resolve(failure); await flush(); await f.page.save(); assert.equal(writes(f).length, 0);
  f.render();
  const menu = f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.menu.value[0].content;
  assert.equal(menu.isEnabled, false);
});

for (const invalidate of ['aboutToDisappear', 'changeSession', 'changeSite', 'hideRoute']) {
  test(`profile load late after ${invalidate} cannot populate fields or toast`, async () => {
    const wait = deferred(), f = make({ handlers: { load: () => wait.promise } }); f.page.aboutToAppear();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear?.() : f[invalidate]();
    wait.resolve(ok({ username: 'alice', name: 'late', title: '', website: '', location: '', bioRaw: 'private' })); await flush();
    assert.equal(f.page.name, ''); assert.equal(f.page.bioRaw, ''); assert.equal(f.toasts.length, 0);
  });
  test(`profile write late after ${invalidate} cannot pick avatar, refresh cache or close a route`, async () => {
    const wait = deferred(), f = make({ handlers: { update: () => wait.promise } }); await f.mount();
    f.page.avatarUploadId = 123; const pending = f.page.save();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear?.() : f[invalidate]();
    wait.resolve(ok(true)); await pending;
    assert.deepEqual(f.calls.map(c => c[0]), ['load', 'update']);
    assert.equal(f.caches.length, 0); assert.equal(f.saved(), 0); assert.equal(f.toasts.length, 0);
  });
}

test('image selection is already busy; save and a second picker cannot race it', async () => {
  const wait = deferred(), f = make({ handlers: { pick: () => wait.promise } }); await f.mount();
  const pending = f.page.pickAvatar(); await f.page.save(); const second = f.page.pickAvatar();
  const count = f.calls.filter(c => c[0] === 'pick').length, writeCount = writes(f).length;
  wait.resolve([]); await Promise.all([pending, second]);
  assert.equal(count, 1); assert.equal(writeCount, 0); assert.equal(f.page.avatarUploading, false);
});

test('leaving while the image picker is open prevents the upload from even starting', async () => {
  const wait = deferred(), f = make({ handlers: { pick: () => wait.promise } }); await f.mount();
  const pending = f.page.pickAvatar(); f.page.aboutToDisappear?.(); wait.resolve(['/late']); await pending;
  assert.equal(f.calls.filter(c => c[0] === 'upload').length, 0);
});

test('late uploaded image cannot replace the preview after the account changed', async () => {
  const wait = deferred(), f = make({ handlers: { upload: () => wait.promise } }); await f.mount();
  const pending = f.page.pickAvatar(); await flush(); f.changeSession();
  wait.resolve({ file: { id: 456, url: '/late.png' } }); await pending;
  assert.equal(f.page.avatarTemplate, '/old.png'); assert.equal(f.page.avatarUploadId, 0);
});

test('save remains busy through the authoritative refresh; normal completion closes only once', async () => {
  const wait = deferred(), f = make({ handlers: { fresh: () => wait.promise } }); await f.mount();
  const pending = f.page.save(); await flush(); assert.equal(f.page.saving, true);
  await f.page.save(); assert.equal(writes(f).length, 1);
  wait.resolve(ok({ username: 'alice', displayName: 'updated' })); await pending;
  await f.page.save(); assert.equal(f.saved(), 1); assert.equal(writes(f).length, 1); assert.equal(f.caches.length, 1);
});

test('late refresh after a route is covered cannot update caches or pop the covering page', async () => {
  const wait = deferred(), f = make({ handlers: { fresh: () => wait.promise } }); await f.mount();
  const pending = f.page.save(); await flush(); f.hideRoute(); wait.resolve(ok({ username: 'alice' })); await pending;
  assert.equal(f.caches.length, 0); assert.equal(f.saved(), 0); assert.equal(f.toasts.length, 0);
  f.showRoute(); assert.equal(f.page.saving, false); assert.equal(f.page.canSave(), true);
});

test('covered initial load settles into a retryable state instead of a busy or empty writable form', async () => {
  const wait = deferred(), f = make({ handlers: { load: () => wait.promise } }); f.page.aboutToAppear();
  f.hideRoute(); wait.resolve(ok({ username: 'alice', name: 'late' })); await flush(); f.showRoute();
  assert.equal(f.page.loading, false); assert.equal(f.page.loadFailed, true); assert.equal(f.page.canSave(), false);
  f.handlers.load = async () => ok({ username: 'alice', name: 'Alice', title: '', website: '', location: '', bioRaw: '' });
  await f.page.loadEditable(); assert.equal(f.page.name, 'Alice'); assert.equal(f.page.canSave(), true);
});

test('covered picker cancels the upload but releases its busy flag for the same editor', async () => {
  const wait = deferred(), f = make({ handlers: { pick: () => wait.promise } }); await f.mount();
  const pending = f.page.pickAvatar(); f.hideRoute(); wait.resolve(['/late']); await pending; f.showRoute();
  assert.equal(f.calls.filter(c => c[0] === 'upload').length, 0);
  assert.equal(f.page.avatarUploading, false); assert.equal(f.page.canSave(), true);
});

test('avatar is a separate write; partial failure stays editable and explicitly reports the partial save', async () => {
  const f = make({ handlers: { avatar: async () => failure } }); await f.mount(); f.page.avatarUploadId = 123;
  await f.page.save(); assert.deepEqual(f.calls.map(c => c[0]), ['load', 'update', 'avatar', 'fresh']);
  assert.equal(f.saved(), 0); assert.equal(f.page.saving, false); assert.match(f.toasts.at(-1), /资料已保存.*头像/);
  f.handlers.avatar = async () => ok(true); await f.page.save(); assert.equal(f.saved(), 1);
});

test('rejected service operations leave a live editor retryable instead of stuck busy', async () => {
  const f = make({ handlers: { update: async () => { throw new Error('disposed'); } } }); await f.mount();
  await f.page.save(); assert.equal(f.page.saving, false); assert.equal(f.saved(), 0); assert.equal(f.toasts.length, 1);
});

test('session refresh explicitly invalidates the editor with a return path instead of leaving a silent dead form', async () => {
  const f = make(); await f.mount();
  f.changeSession();
  f.render();
  const texts = f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]).join(' ');
  assert.match(texts, /会话已更新/);
  assert.equal(f.nodes.some(n => n.name === 'TextInput' || n.name === 'TextArea'), false);
  const back = f.nodes.find(n => n.name === 'Button' && n.args[0] === '返回');
  assert.ok(back?.props.onClick);
  back.props.onClick();
  assert.equal(f.backs(), 1);
});
