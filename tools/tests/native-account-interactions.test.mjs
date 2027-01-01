import assert from 'node:assert/strict';
import test from 'node:test';
import { origin, cookie, form, options, json, deferred, invoke, fixture } from './helpers/native-account-network.mjs';

// Hand-checked service call shapes, plus postJson (same explicit POST route, different encoding).
const writes = [
  { api: 'postForm', method: 'POST', path: '/bookmarks.json', body: 'bookmarkable_id=7&bookmarkable_type=Post', mime: form },
  { api: 'postJson', method: 'POST', path: '/bookmarks.json', body: '{"bookmarkable_id":7}', mime: 'application/json' },
  { api: 'deleteForm', method: 'DELETE', path: '/bookmarks/8', body: '', mime: form },
  { api: 'deleteForm', method: 'DELETE', path: '/bookmarks/8.json', body: '', mime: form },
  { api: 'putForm', method: 'PUT', path: '/bookmarks/8', body: 'name=notes%20%26%20links', mime: form },
  { api: 'putJson', method: 'PUT', path: '/bookmarks/8', mime: undefined },
  { api: 'putJson', method: 'PUT', path: '/bookmarks/8/toggle_pin', mime: undefined },
  { api: 'putJson', method: 'PUT', path: '/discourse-reactions/posts/7/custom-reactions/%F0%9F%91%8D/toggle.json', mime: undefined },
  { api: 'postForm', method: 'POST', path: '/discourse-boosts/posts/7/boosts', body: 'raw=thank%20you', mime: form },
  { api: 'deleteForm', method: 'DELETE', path: '/discourse-boosts/boosts/9', body: '', mime: form },
  { api: 'putForm', method: 'PUT', path: '/polls/vote', body: 'post_id=7&poll_name=poll&options%5B%5D=a', mime: form },
  { api: 'deleteForm', method: 'DELETE', path: '/polls/vote', body: 'post_id=7&poll_name=poll', mime: form },
  { api: 'postForm', method: 'POST', path: '/solution/shared_issue', body: 'topic_id=42', mime: form },
  { api: 'postForm', method: 'POST', path: '/solution/accept', body: 'id=7', mime: form },
  { api: 'postForm', method: 'POST', path: '/solution/unaccept', body: 'id=7', mime: form }
];

for (const call of writes) {
  test(`${call.api} ${call.path} uses native CSRF and exactly one native write, preserving the result and request`, async () => {
    const h = fixture();
    const result = await invoke(h.bridge, call);
    assert.equal(result.success, true);
    assert.equal(result.data, '{"id":8,"success":"OK"}');
    assert.deepEqual(h.wire.map(row => [row.method, row.url]), [['GET', `${origin}/session/csrf.json`],
      [call.method, origin + call.path]]);
    const request = h.wire[1];
    assert.equal(request.body, call.body);
    assert.equal(request.headers['Content-Type'], call.mime);
    assert.equal(request.headers['X-CSRF-Token'], 'native-csrf');
    assert.equal(request.headers.Cookie, '_t=account-A; _forum_session=session-A');
    assert.equal(request.headers.Referer, options.referrer);
    assert.equal(request.headers.Origin, origin);
    assert.equal(request.config.transfer.autoRedirect, false);
    assert.equal(request.config.security.remoteValidation, 'system');
    assert.equal(h.lookups.length, 2);
    assert.deepEqual(h.web, []);
  });
}

test('API key bindings use one write with no Cookie/CSRF; user intent is not coalesced or replayed', async () => {
  const h = fixture({ credential: { mode: 'user-api-key', key: 'key-A', clientId: 'client-A' } });
  for (let i = 0; i < 2; i++) assert.equal((await invoke(h.bridge, writes[0])).success, true);
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [
    ['POST', `${origin}/bookmarks.json`], ['POST', `${origin}/bookmarks.json`]
  ]);
  for (const row of h.wire) {
    assert.equal(row.headers['User-Api-Key'], 'key-A');
    assert.equal(row.headers['User-Api-Client-Id'], 'client-A');
    assert.equal(row.headers.Cookie, undefined);
    assert.equal(row.headers['X-CSRF-Token'], undefined);
  }
  assert.deepEqual(h.web, []);
});

for (const failure of ['challenge', '401', '403', '422', 'timeout', 'throw', 'redirect']) {
  test(`native ${failure} never replays a migrated interaction through Web or another account`, async () => {
    for (const call of writes) {
      const h = fixture();
      h.control.reply = () => {
        if (failure === 'timeout') throw Object.assign(new Error('possibly committed'), { code: 1007900028 });
        if (failure === 'throw') throw new Error('possibly committed');
        if (failure === 'challenge') return json({}, 403, { 'cf-mitigated': 'challenge' });
        if (failure === 'redirect') return json({}, 307, { location: 'https://other.test/' });
        return json({ error_type: 'not_logged_in', errors: ['denied'] }, Number(failure));
      };
      const result = await invoke(h.bridge, call);
      assert.equal(result.success, false, call.path);
      if (failure === 'challenge') assert.equal(result.error.requiresChallenge, true);
      else if (['401', '403'].includes(failure)) {
        assert.equal(result.notLoggedIn, true);
        assert.equal(result.error.failureKind, 'session_expired');
      } else if (failure === 'timeout' || failure === 'throw') {
        assert.equal(result.error.failureKind, failure === 'timeout' ? 'timeout' : 'transport');
      } else assert.equal(result.statusCode, failure === 'redirect' ? 307 : 422);
      assert.deepEqual(h.wire.map(row => [row.method, row.url]), [['GET', `${origin}/session/csrf.json`],
        [call.method, origin + call.path]]);
      assert.deepEqual(h.web, []);
      assert.deepEqual(h.challenges, [], 'notifyChallenge:false is forwarded unchanged');
    }
  });
}

test('a Native JsonNetworkClient throwing before returning a promise is contained without fallback', async () => {
  for (const call of writes) {
    const h = fixture();
    h.client[call.api] = () => { throw new Error('native implementation failed'); };
    const result = await invoke(h.bridge, call);
    assert.equal(result.error?.failureKind, 'transport');
    assert.equal(h.wire.length + h.lookups.length + h.web.length, 0);
  }
});

test('challenge and failed native CSRF stop before the mutation and never ask Web for a token', async () => {
  for (const failure of ['challenge', '401', '403', 'timeout', 'throw']) {
    const h = fixture();
    h.control.csrf = () => {
      if (failure === 'challenge') return json({}, 403, { 'cf-mitigated': 'challenge' });
      if (failure === 'timeout') throw Object.assign(new Error('preflight timeout'), { code: 1007900028 });
      if (failure === 'throw') throw new Error('preflight error');
      return json({ error_type: 'not_logged_in' }, Number(failure));
    };
    const result = await invoke(h.bridge, writes[0], { ...options, notifyChallenge: true });
    assert.equal(result.success, false);
    if (failure === 'challenge') {
      assert.equal(result.error.requiresChallenge, true);
      assert.deepEqual(h.challenges, [[403, 'required']]);
    }
    assert.deepEqual(h.wire.map(row => [row.method, row.url]), [['GET', `${origin}/session/csrf.json`]]);
    assert.deepEqual(h.web, []);
  }
});

for (const boundary of ['session', 'epoch', 'non-linux', 'no-site']) {
  test(`an already stale ${boundary} native binding refuses interactions before any I/O`, async () => {
    const h = fixture({ independentOwner: true });
    if (boundary === 'session') h.state.version++;
    if (boundary === 'epoch') h.site.epoch++;
    if (boundary === 'non-linux') h.site.isLinuxDo = false;
    if (boundary === 'no-site') h.state.active = false;
    for (const call of writes) assert.equal((await invoke(h.bridge, call)).error?.failureKind, 'local_abort');
    assert.equal(h.wire.length + h.lookups.length + h.web.length, 0);
  });
}

for (const boundary of ['session', 'epoch', 'replace', 'clear', 'guest', 'same-object-rebind', 'ABA']) {
  test(`late native interactions are discarded across ${boundary}, even when the client itself still owns its result`, async () => {
    for (const call of writes) {
      // Keep the actual NativeRcpClient alive to test the Bridge's independent ownership guard.
      const h = fixture({ independentOwner: true }), started = deferred(), reply = deferred();
      h.control.reply = () => { started.resolve(); return reply.promise; };
      const pending = invoke(h.bridge, call);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.wire.length, 2, 'the mutation must reach native I/O, not Web');
      await started.promise;
      if (boundary === 'session') h.state.version++;
      if (boundary === 'epoch') h.site.epoch++;
      if (boundary === 'replace' || boundary === 'ABA') h.bridge.setNativeAccountReads(h.makeClient({ ...cookie, authToken: 'account-B' }));
      if (boundary === 'clear') h.bridge.setNativeAccountReads(undefined);
      if (boundary === 'guest') h.setGuest();
      if (boundary === 'same-object-rebind' || boundary === 'ABA') h.bridge.setNativeAccountReads(h.client);
      reply.resolve(json({ id: 99, success: 'OK' }));
      assert.equal((await pending).error?.failureKind, 'local_abort', call.path);
      assert.equal(h.wire.length, 2);
      assert.ok(h.wire.every(row => row.headers.Cookie === '_t=account-A; _forum_session=session-A'));
      assert.deepEqual(h.web, []);
      assert.deepEqual(h.guest, []);
    }
  });
}

test('session changes during native CSRF prevent the write rather than reusing another account', async () => {
  const h = fixture(), started = deferred(), reply = deferred();
  h.control.csrf = () => { started.resolve(); return reply.promise; };
  const pending = invoke(h.bridge, writes[0]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.wire.length, 1, 'native CSRF must start, not Web');
  await started.promise;
  h.state.version++;
  h.bridge.setNativeAccountReads(h.makeClient({ ...cookie, authToken: 'account-B' }));
  reply.resolve(json({ csrf: 'for-A' }));
  assert.equal((await pending).error.failureKind, 'local_abort');
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [['GET', `${origin}/session/csrf.json`]]);
  assert.deepEqual(h.web, []);
});

test('public guest writes remain zero I/O even if a late native binding is installed', async () => {
  const h = fixture();
  h.setGuest();
  h.bridge.setNativeAccountReads(h.client);
  for (const call of writes) assert.equal((await invoke(h.bridge, call)).error.failureKind, 'local_abort');
  assert.equal(h.wire.length + h.lookups.length + h.web.length + h.guest.length, 0);
});

test('unbound interactions and unknown native method/path pairs fail closed without a legacy channel', async () => {
  const unbound = fixture({ bind: false });
  for (const call of writes) assert.equal((await invoke(unbound.bridge, call)).error?.failureKind, 'host_not_ready');
  assert.equal(unbound.wire.length + unbound.lookups.length + unbound.web.length, 0);
  const bound = fixture();
  const unknown = [
    { api: 'postForm', path: '/drafts/topic_42.json', body: 'data=private' },
    { api: 'postJson', path: '/posts.json', body: '{"raw":"reply"}' },
    { api: 'putForm', path: '/t/slug/42.json', body: 'title=old-channel' },
    { api: 'postForm', path: '/polls/vote', body: 'post_id=7' },
    { api: 'putJson', path: '/bookmarks/8.json' },
    { api: 'deleteForm', path: '/posts/7.json', body: '' },
    { api: 'postForm', path: '/solution/accept.json', body: 'id=7' }
  ];
  for (const call of unknown) assert.equal((await invoke(bound.bridge, call)).error?.failureKind, 'local_abort');
  for (const path of ['/bookmarks.json']) {
    assert.equal((await bound.bridge.getJson(path)).error?.failureKind, 'local_abort');
  }
  assert.equal(bound.wire.length + bound.lookups.length + bound.web.length, 0);
});

test('unsafe path spellings cannot escape a bound native route into legacy I/O', async () => {
  const h = fixture();
  for (const path of ['https://linux.do/bookmarks.json', '//other.test/bookmarks.json', 'bookmarks.json',
    '/bookmarks.json#fragment', '/bookmarks.json?x=%0a', '/bookmarks.json?x=%',
    '/bookmarks.json\n', '/bookmarks.json?x=\u0000',
    '/bookmarks/1/../2', '/bookmarks/%2e%2e/2', '/bookmarks/1%2f2', '/bookmarks/1%5c2',
    '/bookmarks//8', '/u/../bookmarks.json', '/t/%2e%2e/7.json', '/t/7.json#x',
    '/discourse-reactions/posts/7/custom-reactions/%252f/toggle.json']) {
    for (const api of ['getJson', 'postForm', 'postJson', 'putJson', 'putForm', 'deleteForm']) {
      const result = await invoke(h.bridge, { api, path, body: '' });
      assert.equal(result.error?.failureKind, 'local_abort', `${api} ${path}`);
    }
  }
  assert.equal(h.wire.length + h.lookups.length + h.web.length, 0);
});

test('real TopicService and BookmarkService preserve native interaction payloads and consumer results', async () => {
  const h = fixture();
  h.f.load('services/content/HtmlText');
  h.f.load('services/content/HtmlContentUtils');
  h.f.load('services/content/CookedHtmlParser');
  h.f.load('services/bookmark/BookmarkService');
  h.f.load('services/topic/TopicService');
  const BookmarkService = h.f.run('BookmarkService'), TopicService = h.f.run('TopicService');
  const bookmarks = new BookmarkService(h.bridge), topics = new TopicService(h.bridge);
  h.control.reply = row => {
    const path = row.url.slice(origin.length);
    if (path.startsWith('/u/alice/bookmarks.json')) return json({ user_bookmark_list: {
      more_bookmarks_url: '/u/alice/bookmarks.json?page=1',
      bookmarks: [{ id: 8, topic_id: 42, title: 'A &amp; B', excerpt: '<b>notes</b>', pinned: true }]
    } });
    if (path.startsWith('/discourse-reactions/posts/7/reactions-users-list.json')) return json({
      users: [{ id: 5, username: 'alice', reaction: 'heart' }], total_rows: 1
    });
    if (path === '/bookmarks.json') return json({ success: 'OK', id: 8 });
    if (path === '/bookmarks/8.json') return json({ success: 'OK', topic_bookmarked: false });
    if (path === '/polls/vote') return json({ poll: { voters: 2, options: [{ id: 'a', html: 'A', votes: 2 }] },
      ...(row.method === 'PUT' ? { vote: ['a'] } : {}) });
    if (path === '/solution/shared_issue') return json({ count: 3, user_created_shared_issue: true });
    if (path === '/discourse-boosts/posts/7/boosts') return json({ id: 9, cooked: '<p>thanks</p>', user: { id: 5, username: 'alice' } });
    if (path === '/discourse-boosts/boosts/9') return { statusCode: 204, headers: {}, body: new ArrayBuffer(0) };
    return json({ success: true });
  };
  const page = await bookmarks.getFirstPage('alice');
  assert.equal(page.success, true);
  assert.equal(page.data.bookmarks[0].title, 'A & B');
  assert.equal(page.data.bookmarks[0].excerpt, 'notes');
  assert.equal((await bookmarks.getNextPage(page.data.moreUrl)).data.bookmarks[0].id, 8);
  assert.equal((await topics.getReactionUsers(7, -1)).data.totalRows, 1);
  assert.equal((await topics.addBookmark(7, 42)).data, 8);
  assert.equal((await topics.removeBookmark(8, 42)).data, false);
  assert.equal((await bookmarks.updateBookmarkName(8, 'A & B')).data, true);
  assert.equal((await bookmarks.togglePin(8)).data, true);
  assert.equal((await bookmarks.deleteBookmark(8)).data, true);
  assert.equal((await topics.toggleReaction(7, 42, '👍')).success, true);
  const vote = await topics.votePoll(7, 42, 'my poll', ['a']);
  assert.equal(vote.success, true);
  assert.equal(vote.data.voters, 2);
  assert.deepEqual(Array.from(vote.data.chosenOptionIds), ['a']);
  assert.deepEqual(Array.from((await topics.removePollVote(7, 42, 'my poll')).data.chosenOptionIds), []);
  assert.equal((await topics.toggleSharedIssue(42)).data.count, 3);
  assert.equal((await topics.toggleAcceptedAnswer(7, true)).data, true);
  assert.equal((await topics.toggleAcceptedAnswer(7, false)).data, true);
  assert.equal((await topics.createBoost(7, 42, 'thanks')).data.id, 9);
  const deleted = await topics.deleteBoost(9, 42);
  assert.equal(deleted.statusCode, 204);
  assert.equal(deleted.data, true);
  const requests = h.wire.filter(row => !row.url.endsWith('/session/csrf.json'));
  assert.deepEqual(requests.map(row => [row.method, row.url.slice(origin.length), row.body]), [
    ['GET', '/u/alice/bookmarks.json', undefined], ['GET', '/u/alice/bookmarks.json?page=1', undefined],
    ['GET', '/discourse-reactions/posts/7/reactions-users-list.json?page=0&limit=30', undefined],
    ['POST', '/bookmarks.json', 'reminder_at=&auto_delete_preference=3&bookmarkable_id=7&bookmarkable_type=Post'],
    ['DELETE', '/bookmarks/8.json', ''], ['PUT', '/bookmarks/8', 'name=A%20%26%20B'],
    ['PUT', '/bookmarks/8/toggle_pin', undefined], ['DELETE', '/bookmarks/8', ''],
    ['PUT', '/discourse-reactions/posts/7/custom-reactions/%F0%9F%91%8D/toggle.json', undefined],
    ['PUT', '/polls/vote', 'post_id=7&poll_name=my%20poll&options%5B%5D=a'],
    ['DELETE', '/polls/vote', 'post_id=7&poll_name=my%20poll'],
    ['POST', '/solution/shared_issue', 'topic_id=42'], ['POST', '/solution/accept', 'id=7'],
    ['POST', '/solution/unaccept', 'id=7'], ['POST', '/discourse-boosts/posts/7/boosts', 'raw=thanks'],
    ['DELETE', '/discourse-boosts/boosts/9', '']
  ]);
  assert.equal(h.wire.filter(row => row.url.endsWith('/session/csrf.json')).length, 13);
  assert.deepEqual(h.web, []);
});
