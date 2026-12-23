import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

const ok = data => ({ success: true, statusCode: 200, challengeState: 'none', data });
const fields = { username: 'alice', name: '新名字', title: '佬友', website: 'https://example.test/a?x=1&b=2',
  location: '上海', bioRaw: 'Hello **world**\n  code' };
function fixture(payload) {
  const calls = [], f = uiFixture();
  f.load('services/network/NetworkTypes'); f.load('services/network/NetworkResults');
  f.load('services/user/UserProfileService');
  const Service = f.run('UserProfileService');
  const bridge = {
    getJson: async path => { calls.push(['GET', path]); return ok(payload); },
    putForm: async (path, body) => { calls.push(['PUT', path, body]); return ok(payload); }
  };
  return { ...f, calls, service: new Service(bridge) };
}

test('editable profile uses top-level serialized raw bio and location (fixed upstream contract)', async () => {
  const f = fixture(JSON.stringify({ user: { username: 'alice', name: fields.name, title: fields.title,
    website: fields.website, location: fields.location, bio_raw: fields.bioRaw,
    user_profile: { location: 'stale nested', bio_raw: 'stale nested' } } }));
  const result = await f.service.getProfileEditable('alice');
  assert.equal(result.success, true); assert.equal(result.data.location, fields.location);
  assert.equal(result.data.bioRaw, fields.bioRaw); assert.equal(f.calls[0][1], '/u/alice.json');
});

test('editable profile rejects the wrong user or invalid field types instead of preparing destructive blank values', async () => {
  for (const user of [{ username: 'bob' }, { username: 'alice', bio_raw: 42 }, { username: 'alice', location: {} }]) {
    const f = fixture(JSON.stringify({ user }));
    assert.equal((await f.service.getProfileEditable('alice')).success, false);
  }
  const f = fixture('{"user":{"username":"Alice","name":null,"bio_raw":null}}');
  const result = await f.service.getProfileEditable('alice');
  assert.equal(result.success, true); assert.equal(result.data.name, ''); assert.equal(result.data.bioRaw, '');
});

test('profile writes top-level form fields and requires the authoritative successful user envelope', async () => {
  const f = fixture('{"success":"OK","user":{"username":"alice"}}');
  const result = await f.service.updateProfile('alice', fields);
  assert.equal(result.success, true); assert.equal(result.data, true);
  assert.equal(f.calls[0][1], '/u/alice.json');
  const form = new URLSearchParams(f.calls[0][2]);
  assert.deepEqual([...form.keys()], ['name', 'title', 'website', 'location', 'bio_raw']);
  assert.equal(form.get('bio_raw'), fields.bioRaw); assert.equal(form.get('website'), fields.website);
});

test('HTTP 200 alone never confirms profile or avatar writes', async () => {
  for (const payload of ['not json', 'null', '[]', '{}', '{"failed":"FAILED"}', '{"success":true}',
    '{"success":"OK","errors":["invalid"]}', '{"success":"OK","user":{"username":"bob"}}']) {
    const f = fixture(payload);
    assert.equal((await f.service.updateProfile('alice', fields)).success, false, payload);
  }
});

test('uploaded avatar is picked with its dedicated endpoint and explicit success confirmation', async () => {
  const f = fixture('{"success":"OK"}');
  const result = await f.service.pickUploadedAvatar('alice/a', 123);
  assert.equal(result.success, true); assert.equal(result.data, true);
  assert.deepEqual(f.calls, [['PUT', '/u/alice%2Fa/preferences/avatar/pick.json', 'type=uploaded&upload_id=123']]);
  for (const payload of ['{}', '{"failed":"FAILED"}', '{"success":true}', '{"success":"OK","errors":["invalid"]}']) {
    assert.equal((await fixture(payload).service.pickUploadedAvatar('alice', 123)).success, false, payload);
  }
});

test('invalid avatar IDs fail before any request', async () => {
  for (const id of [0, -1, 1.5, NaN, Infinity]) {
    const f = fixture('{"success":"OK"}');
    assert.equal((await f.service.pickUploadedAvatar('alice', id)).success, false);
    assert.equal(f.calls.length, 0);
  }
});
