import assert from 'node:assert/strict';
import test from 'node:test';
import { editPageFixture as fixture, deferredEdit as deferred, flushEdit as flush, editOk as ok, editFailure as failure } from './helpers/edit-page-vm.mjs';
const make = options => fixture('PrivateMessageComposePage', options);
for (const invalidate of ['aboutToDisappear', 'changeSession', 'changeSite', 'hideRoute']) {
  test(`PM send late after ${invalidate} cannot toast or close a different page`, async () => {
    const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
    const pending = f.page.send();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear() : f[invalidate]();
    wait.resolve(ok({ topicId: 42 })); await pending;
    assert.equal(f.backs(), 0); assert.equal(f.toasts.length, 0);
  });
  test(`PM suggestions late after ${invalidate} cannot repopulate`, async () => {
    const wait = deferred(), f = make({ handlers: { search: () => wait.promise } }); await f.mount();
    f.page.onRecipientInputChanged('alpha'); const timer = [...f.timers.values()][0]; f.timers.clear(); timer(); await flush();
    invalidate === 'aboutToDisappear' ? f.page.aboutToDisappear() : f[invalidate]();
    wait.resolve(ok([{ username: 'alpha' }])); await flush(); assert.equal(f.page.suggestions.length, 0);
  });
}
for (const action of ['typing', 'clearing', 'adding']) {
  test(`PM ${action} invalidates the old search immediately, not after debounce`, async () => {
    const wait = deferred(), f = make({ handlers: { search: () => wait.promise } }); await f.mount();
    const pending = f.page.searchUsers('alpha');
    if (action === 'adding') f.page.addRecipient('alpha'); else f.page.onRecipientInputChanged(action === 'typing' ? 'beta' : '');
    wait.resolve(ok([{ username: 'old' }])); await pending; assert.equal(f.page.suggestions.length, 0);
  });
}

test('PM success is single-use even before the route finishes disappearing', async () => {
  const f = make(); await f.mount(); f.page.body = 'private'; await f.page.send(); await f.page.send();
  assert.equal(f.calls.filter(c => c[0] === 'send').length, 1); assert.equal(f.backs(), 1);
});

test('PM back action invalidates pending send synchronously before component teardown', async () => {
  const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
  const pending = f.page.send(); f.render();
  f.nodes.find(n => n.name === 'HdsNavigation').props.titleBar.content.backIcon.action();
  wait.resolve(ok({ topicId: 42 })); await pending; assert.equal(f.backs(), 1); assert.equal(f.toasts.length, 0);
});

test('PM explicit failure is retryable; rejected request is controlled without late navigation', async () => {
  const f = make({ handlers: { send: async () => failure } }); await f.mount(); f.page.body = 'private';
  await f.page.send(); assert.equal(f.page.sending, false); assert.equal(f.backs(), 0);
  f.handlers.send = async () => { throw new Error('disposed'); }; await f.page.send();
  assert.equal(f.page.sending, false); assert.equal(f.backs(), 0); assert.equal(f.toasts.length, 2);
});

test('a covered successful PM shows a sent state on return and cannot be sent a second time', async () => {
  const wait = deferred(), f = make({ handlers: { send: () => wait.promise } }); await f.mount(); f.page.body = 'private';
  const pending = f.page.send(); f.hideRoute(); wait.resolve(ok({ topicId: 42 })); await pending;
  assert.equal(f.page.sending, false); assert.equal(f.page.sent, true); assert.equal(f.backs(), 0);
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
