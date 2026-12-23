import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

// These cases must fail if postDraft treats an HTTP 200 as an acknowledgement
// without checking the Discourse success envelope and authoritative sequence.
const input = { draftKey: 'topic_123', sequence: 7, categoryId: 9, reply: 'keep this text',
  title: 'draft title', tags: [], postId: 456, originalText: 'original text',
  composerTimeMs: 0, typingTimeMs: 0, replyToPostNumber: 8 };

function fixture(body) {
  const calls = [];
  const f = uiFixture({ AppConstants: { BASE_URL: 'https://linux.do' } });
  for (const path of ['models/Draft', 'services/network/NetworkTypes',
    'services/network/NetworkResults', 'services/draft/DraftService']) f.load(path);
  const Service = f.run('DraftService');
  const service = new Service({
    async postForm(path, raw, options) {
      calls.push({ path, form: new URLSearchParams(raw), options });
      return { success: true, statusCode: 200, challengeState: 'none', data: body };
    }
  });
  return { service, calls };
}

const invalid = [
  ['missing body', undefined], ['empty body', ''], ['invalid JSON', '{'],
  ['null envelope', 'null'], ['array envelope', '[]'], ['empty envelope', '{}'],
  ['missing sequence', '{"success":"OK"}'],
  ['missing success', '{"draft_sequence":9}'],
  ['business failure', '{"success":"failed","draft_sequence":9}'],
  ['boolean success', '{"success":true,"draft_sequence":9}'],
  ['null sequence', '{"success":"OK","draft_sequence":null}'],
  ['string sequence', '{"success":"OK","draft_sequence":"9"}'],
  ['negative sequence', '{"success":"OK","draft_sequence":-1}'],
  ['fractional sequence', '{"success":"OK","draft_sequence":1.5}'],
  ['unsafe sequence', '{"success":"OK","draft_sequence":9007199254740992}']
];

for (const name of ['saveTopicDraft', 'saveReplyDraft', 'saveEditDraft']) {
  for (const [label, body] of invalid) {
    test(`${name}: ${label} cannot acknowledge or automatically repeat a save`, async () => {
      const f = fixture(body);
      const result = await f.service[name](input);
      assert.equal(result.success, false, 'unconfirmed save must retain caller-owned recovery text');
      assert.equal(result.data, undefined, 'never fall back to the stale input sequence');
      assert.equal(result.statusCode, 200);
      assert.equal(result.error.code, 'unexpected_response');
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].form.get('force_save'), 'false');
    });
  }
  for (const sequence of [0, 9]) {
    test(`${name}: explicit success preserves authoritative sequence ${sequence}`, async () => {
      const f = fixture(JSON.stringify({ success: 'OK', draft_sequence: sequence }));
      const result = await f.service[name](input);
      assert.equal(result.success, true);
      assert.equal(result.data, sequence, 'zero is a real sequence, not an absent value');
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].form.get('sequence'), '7');
      assert.equal(f.calls[0].form.get('force_save'), 'false');
      assert.equal(f.calls[0].options.notifyChallenge, false);
    });
  }
}
