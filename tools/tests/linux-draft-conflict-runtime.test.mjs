import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

function fixture(statusCode = 409) {
  const calls = [];
  let remoteText = 'newer draft from another device';
  const f = uiFixture({ AppConstants: { BASE_URL: 'https://linux.do' } });
  for (const path of ['models/Draft', 'services/network/NetworkTypes',
    'services/network/NetworkResults', 'services/draft/DraftService']) f.load(path);
  const Service = f.run('DraftService');
  const service = new Service({
    async postForm(path, body, options) {
      const form = new URLSearchParams(body); calls.push({ path, form, options });
      if (calls.length === 1 && statusCode !== 200) {
        return { success: false, statusCode, challengeState: 'none',
          error: { code: 'network_failure', message: 'conflict', requiresChallenge: false } };
      }
      remoteText = JSON.parse(form.get('data')).reply;
      return { success: true, statusCode: 200, challengeState: 'none',
        data: '{"success":"OK","draft_sequence":9}' };
    }
  });
  return { service, calls, remote: () => remoteText };
}
const input = { draftKey: 'topic_7', sequence: 2, categoryId: 3, reply: 'local draft',
  title: 'local title', tags: [], postId: 11, originalText: 'original', composerTimeMs: 0, typingTimeMs: 0 };

for (const name of ['saveTopicDraft', 'saveReplyDraft', 'saveEditDraft']) {
  test(`${name} returns a sequence conflict without silently overwriting the remote draft`, async () => {
    const f = fixture(); const result = await f.service[name](input);
    assert.equal(f.calls.length, 1, '409 must not trigger an automatic force_save write');
    assert.equal(f.calls[0].form.get('force_save'), 'false');
    assert.equal(f.remote(), 'newer draft from another device');
    assert.equal(result.success, false); assert.equal(result.statusCode, 409);
    assert.equal(input.reply, 'local draft', 'the caller still owns the local editor contents');
  });
}

test('an ordinary successful draft save still returns the authoritative next sequence', async () => {
  const f = fixture(200); const result = await f.service.saveReplyDraft(input);
  assert.equal(result.success, true); assert.equal(result.data, 9);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].form.get('force_save'), 'false');
  assert.equal(f.calls[0].options.notifyChallenge, false);
});

test('non-conflict failures also do not duplicate the write', async () => {
  const f = fixture(429); const result = await f.service.saveReplyDraft(input);
  assert.equal(result.success, false); assert.equal(result.statusCode, 429); assert.equal(f.calls.length, 1);
});
