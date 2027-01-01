import assert from 'node:assert/strict';
import test from 'node:test';
import { origin, form, options, json, deferred, invoke, fixture } from './helpers/native-account-network.mjs';
import { readEts } from './helpers/arkui-vm.mjs';

// These literal service endpoints must not fall back to a hidden document after native adoption.
const calls = [
  { api: 'getJson', method: 'GET', path: '/drafts.json?offset=0&limit=30' },
  { api: 'getJson', method: 'GET', path: '/drafts/topic_42.json' },
  { api: 'getJson', method: 'GET', path: '/drafts/new_topic_42.json' },
  { api: 'getJson', method: 'GET', path: '/site/settings.json' },
  { api: 'getJson', method: 'GET', path: '/tags/filter/search?q=%E9%B8%BF%E8%92%99&limit=10&categoryId=9' },
  { api: 'postJson', method: 'POST', path: '/posts', body: '{"raw":"reply & 正文","topic_id":42}', mime: 'application/json' },
  { api: 'postForm', method: 'POST', path: '/drafts.json', body: 'draft_key=topic_42&sequence=7&data=text&force_save=false', mime: form },
  { api: 'postForm', method: 'POST', path: '/uploads/lookup-urls', body: 'short_urls%5B%5D=upload%3A%2F%2FABC.png', mime: form },
  { api: 'putForm', method: 'PUT', path: '/posts/7', body: 'post%5Braw%5D=edited&post%5Boriginal_text%5D=original', mime: form },
  { api: 'putForm', method: 'PUT', path: '/t/42.json', body: 'title=new%20title&category_id=9&tags=', mime: form },
  { api: 'deleteForm', method: 'DELETE', path: '/posts/7', body: '', mime: form },
  { api: 'deleteForm', method: 'DELETE', path: '/drafts/topic_42.json', body: 'draft_key=topic_42&sequence=8', mime: form }
];
const upload = bridge => bridge.uploadImage('AAH+/w==', '附件.png', 'image/png', options);

for (const call of calls) {
  test(`composer ${call.method} ${call.path} preserves native request and result without Web I/O`, async () => {
    const h = fixture();
    const result = await invoke(h.bridge, call);
    assert.equal(result.data, '{"id":8,"success":"OK"}');
    const expected = call.method === 'GET' ? [] : [['GET', `${origin}/session/csrf.json`]];
    expected.push([call.method, origin + call.path]);
    assert.deepEqual(h.wire.map(row => [row.method, row.url]), expected);
    const request = h.wire.at(-1);
    assert.equal(request.body, call.body);
    assert.equal(request.headers['Content-Type'], call.mime);
    assert.equal(request.headers.Cookie, '_t=account-A; _forum_session=session-A');
    assert.equal(request.headers.Referer, options.referrer);
    assert.equal(request.config.transfer.autoRedirect, false);
    assert.deepEqual(h.web, []);
  });
}

test('composer upload sends exact binary bytes and metadata through the native multipart/CSRF chain', async () => {
  const h = fixture();
  assert.equal((await upload(h.bridge)).data, '{"id":8,"success":"OK"}');
  assert.deepEqual(h.wire.map(row => [row.method, row.url]), [
    ['GET', `${origin}/session/csrf.json`], ['POST', `${origin}/uploads.json`]
  ]);
  const request = h.wire[1], fields = request.body.fields;
  assert.equal(fields.upload_type, 'composer');
  assert.equal(fields.relativePath, 'null');
  assert.equal(fields.name, '附件.png');
  assert.equal(fields.type, 'image/png');
  assert.equal(fields.file.remoteFileName, '附件.png');
  assert.equal(fields.file.contentType, 'image/png');
  assert.deepEqual(Array.from(new Uint8Array(fields.file.contentOrPath.content)), [0, 1, 254, 255]);
  assert.equal(request.headers['Content-Type'], undefined, 'SDK supplies its multipart boundary');
  assert.equal(request.headers['X-CSRF-Token'], 'native-csrf');
  assert.equal(request.headers.Referer, options.referrer);
  assert.deepEqual(h.web, []);
});

for (const failure of ['challenge', '401', '403', '409', '422', 'timeout', 'redirect']) {
  test(`composer ${failure} returns once, never replaying writes or upload through Web`, async () => {
    for (const call of [...calls.filter(row => row.method !== 'GET'), { upload: true }]) {
      const h = fixture();
      h.control.reply = () => {
        if (failure === 'timeout') throw Object.assign(new Error('possibly committed'), { code: 1007900028 });
        if (failure === 'challenge') return json({}, 403, { 'cf-mitigated': 'challenge' });
        if (failure === 'redirect') return json({}, 307, { location: 'https://other.test/' });
        return json({ errors: ['conflict or denied'] }, Number(failure));
      };
      const result = await (call.upload ? upload(h.bridge) : invoke(h.bridge, call));
      assert.equal(result.success, false);
      if (failure === 'challenge') assert.equal(result.error.requiresChallenge, true);
      else if (failure === 'timeout') assert.equal(result.error.failureKind, 'timeout');
      else assert.equal(result.statusCode, failure === 'redirect' ? 307 : Number(failure));
      assert.equal(h.wire.length, 2, 'one native CSRF and one dispatch only');
      assert.deepEqual(h.web, []);
      assert.deepEqual(h.challenges, [], 'notifyChallenge:false must survive routing');
    }
  });
}

for (const boundary of ['session', 'site', 'replace', 'clear', 'guest', 'ABA']) {
  test(`composer ${boundary} transition discards late results without a replacement dispatch`, async () => {
    for (const call of [...calls, { upload: true }]) {
      const h = fixture({ independentOwner: true }), held = deferred();
      h.control.reply = () => held.promise;
      const pending = call.upload ? upload(h.bridge) : invoke(h.bridge, call);
      await new Promise(resolve => setImmediate(resolve));
      const expected = call.method === 'GET' ? 1 : 2;
      assert.equal(h.wire.length, expected, 'native request must actually start');
      if (boundary === 'session') h.state.version++;
      if (boundary === 'site') h.site.epoch++;
      if (boundary === 'replace' || boundary === 'ABA') h.bridge.setNativeAccountReads(h.makeClient());
      if (boundary === 'clear') h.bridge.setNativeAccountReads(undefined);
      if (boundary === 'guest') h.setGuest();
      if (boundary === 'ABA') h.bridge.setNativeAccountReads(h.client);
      held.resolve(json({ success: 'OK' }));
      assert.equal((await pending).error?.failureKind, 'local_abort');
      assert.equal(h.wire.length, expected);
      assert.deepEqual(h.web, []);
    }
  });
}

test('guest composer writes and upload perform zero I/O even after a late native binding', async () => {
  const h = fixture();
  h.setGuest();
  h.bridge.setNativeAccountReads(h.client);
  for (const call of calls.filter(row => row.method !== 'GET')) {
    assert.equal((await invoke(h.bridge, call)).error?.failureKind, 'local_abort');
  }
  assert.equal((await upload(h.bridge)).error?.failureKind, 'local_abort');
  assert.equal(h.wire.length + h.lookups.length + h.web.length + h.guest.length, 0);
});

function services(h) {
  // Preserve the real pending-post model; only ArkUI's observation decorator is a platform boundary.
  h.f.run(readEts('models/TopicDetail').replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^@Observed\s*$/gm, '').replace(/^export /gm, ''));
  for (const path of ['models/User', 'models/Draft', 'services/draft/DraftService', 'services/content/HtmlText',
    'services/content/HtmlContentUtils', 'services/content/CookedHtmlParser', 'services/topic/TopicService']) h.f.load(path);
  return { drafts: new (h.f.run('DraftService'))(h.bridge), topics: new (h.f.run('TopicService'))(h.bridge) };
}

test('real draft service keeps authoritative sequences and conflict text; no force_save or automatic retry', async () => {
  const h = fixture(), { drafts } = services(h);
  const input = { draftKey: 'topic_42', sequence: 7, categoryId: 9, reply: '本地 & snapshot',
    composerTimeMs: 12, typingTimeMs: 8, replyToPostNumber: 3 };
  h.control.reply = () => json({ errors: ['draft conflict'] }, 409);
  const conflict = await drafts.saveReplyDraft(input);
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.success, false);
  assert.equal(conflict.data, undefined);
  assert.equal(input.reply, '本地 & snapshot');
  assert.equal(h.wire.length, 2);
  const saved = new URLSearchParams(h.wire[1].body);
  assert.equal(saved.get('draft_key'), 'topic_42');
  assert.equal(saved.get('sequence'), '7');
  assert.equal(saved.get('force_save'), 'false');
  assert.match(saved.get('owner'), /^[0-9a-f]{32}$/);
  assert.deepEqual(JSON.parse(saved.get('data')), { reply: '本地 & snapshot', action: 'reply', categoryId: 9,
    tags: [], archetypeId: 'regular', metaData: null, composerTime: 12, typingTime: 8, locale: '',
    reply_to_post_number: 3, reply_to_user: null });
  h.control.reply = request => request.method === 'GET'
    ? json({ draft: '{"reply":"remote"}', draft_sequence: 12 }) : json({ success: 'OK' });
  assert.equal((await drafts.deleteDraftByServerState('topic_42')).data, true);
  assert.deepEqual(h.wire.slice(2).map(row => [row.method, row.url.slice(origin.length), row.body]), [
    ['GET', '/drafts/topic_42.json', undefined], ['GET', '/session/csrf.json', undefined],
    ['DELETE', '/drafts/topic_42.json', 'draft_key=topic_42&sequence=12']
  ]);
  h.control.reply = () => json({ success: 'OK', draft_sequence: 0 });
  assert.equal((await drafts.saveReplyDraft(input)).data, 0);
  assert.deepEqual(h.web, []);
});

test('real topic service preserves post, PM, edit conflict baseline and metadata contracts over native transport', async () => {
  const h = fixture(), { topics } = services(h);
  h.control.reply = () => json({ action: 'enqueued', pending_post: { id: 10 } });
  const pendingReply = await topics.createReply(42, 9, 'reply', 8, 12, 3);
  assert.equal(pendingReply.data?.pending, true);
  assert.equal(pendingReply.data?.pendingPost?.id, 10);
  assert.equal((await topics.createTopic('title', 9, 'body', ['鸿蒙'])).data?.pending, true);
  assert.equal((await topics.createPrivateMessage(['alice'], 'private', 'PM title')).data?.pending, true);
  h.control.reply = () => json({ errors: ['edit conflict'] }, 409);
  assert.equal((await topics.updatePost(7, 42, 'edited', 'original & baseline')).statusCode, 409);
  h.control.reply = () => json({ success: 'OK' });
  assert.equal((await topics.updateTopicMetadata(42, { title: ' New title ', categoryId: 9, tags: [] })).data, true);
  assert.equal((await topics.deletePost(7, 42)).data, true);
  const wire = h.wire.filter(row => !row.url.endsWith('/session/csrf.json'));
  assert.deepEqual(wire.map(row => [row.method, row.url.slice(origin.length)]), [
    ['POST', '/posts'], ['POST', '/posts'], ['POST', '/posts'], ['PUT', '/posts/7'], ['PUT', '/t/42.json'], ['DELETE', '/posts/7']
  ]);
  const reply = JSON.parse(wire[0].body), topic = JSON.parse(wire[1].body), pm = JSON.parse(wire[2].body);
  assert.equal(reply.draft_key, 'topic_42');
  assert.equal(reply.reply_to_post_number, 3);
  assert.equal(reply.raw, 'reply');
  assert.equal(reply.typing_duration_msecs, 8);
  assert.equal(reply.composer_open_duration_msecs, 12);
  assert.equal(topic.title, 'title');
  assert.equal(topic.draft_key, 'new_topic');
  assert.deepEqual(topic.tags, ['鸿蒙']);
  assert.equal(pm.archetype, 'private_message');
  assert.equal(pm.target_recipients, 'alice');
  assert.equal('target_usernames' in pm, false);
  assert.equal(pm.draft_key, 'new_message');
  const edit = new URLSearchParams(wire[3].body);
  assert.equal(edit.get('post[original_text]'), 'original & baseline');
  assert.equal(edit.get('post[raw]'), 'edited');
  assert.equal(wire[4].body, 'title=New%20title&category_id=9&tags=');
  assert.deepEqual(h.web, []);
});

test('PM submission uses the comma-separated field consumed by Discourse PostsController exactly once', async () => {
  const h = fixture(), { topics } = services(h);
  h.control.reply = () => json({ post: { topic_id: 99 } });
  const result = await topics.createPrivateMessage([' Alice ', 'bob.1', 'alice'], '正文', ' 标题 ', 12, 34);
  assert.equal(result.data?.topicId, 99);
  const writes = h.wire.filter(row => row.method === 'POST');
  assert.equal(writes.length, 1);
  const body = JSON.parse(writes[0].body);
  assert.equal(body.target_recipients, 'Alice,bob.1');
  assert.equal(body.title, '标题');
  assert.equal(body.raw, '正文');
  assert.equal(body.typing_duration_msecs, 12);
  assert.equal(body.composer_open_duration_msecs, 34);
  assert.deepEqual(h.web, []);
});

for (const recipients of [[], [''], ['alice', ' '], ['alice,bob'], ['alice', 'name@example.org'],
  ['bob\ncarol'], ['@group'], ['abc\u200bdef']]) {
  test(`invalid or ambiguous PM chip cannot add another recipient or send a partial list ${JSON.stringify(recipients)}`, async () => {
    const h = fixture(), { topics } = services(h);
    const result = await topics.createPrivateMessage(recipients, 'private', '标题');
    assert.equal(result.success, false);
    assert.equal(result.error?.failureKind, 'local_abort');
    assert.match(result.error?.userReason, /收件人/);
    assert.equal(h.wire.length, 0);
  });
}

for (const payload of [{ post: { topic_id: 0 } }, { post: { topic_id: -10 } }, { pending_post: null },
  { pending_post: {} }, { pending_post: { id: 0 } }]) {
  test(`malformed PM acknowledgement does not authorize cleanup ${JSON.stringify(payload)}`, async () => {
    const h = fixture(), { topics } = services(h);
    h.control.reply = () => json(payload);
    const result = await topics.createPrivateMessage(['alice'], 'private');
    assert.equal(result.success, false);
    assert.match(result.error.userReason, /检查私信列表/);
    assert.equal(h.wire.filter(row => row.method === 'POST').length, 1);
  });
}

test('real UploadService reads local bytes, native site settings, multipart and short URL lookup without Web', async () => {
  const h = fixture();
  const bytes = Uint8Array.from([0, 1, 254, 255]);
  h.f.context.fs = { OpenMode: { READ_ONLY: 0 }, openSync: () => ({ fd: 7 }),
    statSync: () => ({ size: 4 }), closeSync() {}, readSync: (_fd, buffer) => { new Uint8Array(buffer).set(bytes); return 4; } };
  h.f.context.LoginGate = { isStaff: () => false, trustLevel: () => 2 };
  h.f.context.TRUST_LEVEL_UNKNOWN = -1;
  h.f.load('services/site/SiteSettingsService');
  h.f.load('services/upload/UploadService');
  h.control.reply = request => {
    if (request.url.endsWith('/site/settings.json')) return json({ authorized_extensions: 'png', max_image_size_kb: 4096 });
    if (request.url.endsWith('/uploads/lookup-urls')) return json([
      { short_url: 'upload://Other.png', url: 'https://cdn.ldstatic.com/other.png' }
    ]);
    return json({ id: 19, short_url: 'upload://ABC.png', short_path: '/uploads/short-url/ABC.png',
      url: 'https://cdn.ldstatic.com/a.png', original_filename: '附件.png', filesize: 4 });
  };
  const service = new (h.f.run('UploadService'))(h.bridge);
  const result = await service.uploadFileUri('file://media/%E9%99%84%E4%BB%B6.png');
  assert.equal(result.file?.id, 19);
  assert.equal(result.file.fileSize, 4);
  assert.equal(result.file.fileName, '附件.png');
  assert.equal(service.getRealUrl('upload://ABC.png'), 'https://cdn.ldstatic.com/a.png');
  await service.prefetchShortUrls('![other](upload://Other.png)');
  assert.equal(service.getRealUrl('upload://Other.png'), 'https://cdn.ldstatic.com/other.png');
  assert.deepEqual(h.wire.map(row => [row.method, row.url.slice(origin.length)]), [
    ['GET', '/site/settings.json'], ['GET', '/session/csrf.json'], ['POST', '/uploads.json'],
    ['GET', '/session/csrf.json'], ['POST', '/uploads/lookup-urls']
  ]);
  assert.deepEqual(Array.from(new Uint8Array(h.wire[2].body.fields.file.contentOrPath.content)), [0, 1, 254, 255]);
  assert.equal(h.wire[4].body, 'short_urls%5B%5D=upload%3A%2F%2FOther.png');
  assert.deepEqual(h.web, []);
});

for (const kind of ['attachment', 'image']) {
  for (const fault of ['short', 'empty', 'growth', 'read error', 'over-report']) {
    test(`${kind} ${fault} never uploads partial or padded bytes and keeps file paths out of logs`, async () => {
      const h = fixture(), logs = [], closed = [];
      let stats = 0;
      const bytes = Uint8Array.from([71, 73, 70, 56, 57, 97, 5, 4]);
      h.f.context.fs = { OpenMode: { READ_ONLY: 0 }, openSync: () => ({ fd: 7 }),
        statSync: () => ({ size: fault === 'empty' ? 0 : fault === 'growth' && stats++ ? 12 : 8 }),
        closeSync: file => closed.push(file.fd), readSync: (_fd, buffer) => {
          if (fault === 'read error') throw Object.assign(new Error('file://local/private-name.gif'), { code: 'private-path' });
          if (fault === 'empty') return 0;
          const length = buffer.byteLength === 8 && fault === 'short' ? 5 : 8;
          new Uint8Array(buffer).set(bytes.subarray(0, length));
          return buffer.byteLength === 8 && fault === 'over-report' ? 9 : length;
        } };
      h.f.context.Log.i = value => logs.push(value);
      h.f.context.LoginGate = { isStaff: () => false, trustLevel: () => 2 };
      h.f.context.TRUST_LEVEL_UNKNOWN = -1;
      h.f.load('services/site/SiteSettingsService'); h.f.load('services/upload/UploadService');
      const service = new (h.f.run('UploadService'))(h.bridge);
      service.settings = async () => ({ maxImageSizeKb: 4096, authorizedExtensions: ['gif'] });
      const path = 'file://local/private-name.gif';
      const result = await (kind === 'image' ? service.uploadImageUri(path) : service.uploadFileUri(path));
      assert.deepEqual(closed, [7]); assert.equal(h.wire.length, 0, 'not even a CSRF request');
      assert.match(result.error, /读取失败|空的/);
      assert.doesNotMatch(logs.join('\n') + result.error, /private|file:\/\//);
    });
  }
}
