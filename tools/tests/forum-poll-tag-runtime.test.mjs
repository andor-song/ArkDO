import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, method, readEts } from './helpers/arkui-vm.mjs';

function pollCard(initial = []) {
  const source = readEts('views/components/PollView');
  const fixture = uiFixture();
  const methods = [...source.matchAll(/^  (?:private )?(?:async )?(\w+)\(/gm)]
    .map(m => m[1]).filter(name => name !== 'build' && !/^[A-Z]/.test(name));
  const card = fixture.run(`new class Card { ${methods.map(name => method(source, name)).join('\n')} }()`);
  const calls = [];
  const request = (type, ids) => new Promise((resolve, reject) => calls.push({ type, ids, resolve, reject }));
  Object.assign(card, {
    poll: { status: 'open', type: 'multiple', options: [{ id: 'a', votes: initial.length }, { id: 'b', votes: 2 }], chosenOptionIds: initial, voters: 2 + initial.length },
    showResults: false, pending: [], operationPending: false,
    onVote: (_, ids) => request('vote', ids), onRemoveVote: () => request('remove')
  });
  card.aboutToAppear();
  return { card, calls };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
test('a vote locks both actions, and a rejected write restores the previous multi-select choices', async () => {
  const { card, calls } = pollCard();
  card.onOptionTap('a');
  card.doVote(card.pending);
  card.doRemove();
  card.doVote(['b']);
  assert.deepEqual(calls.map(call => call.type), ['vote']);
  calls[0].reject(new Error('offline'));
  await settle();
  assert.deepEqual([...card.pending], ['a']);
  assert.deepEqual([...card.chosen], []);
  assert.deepEqual([...card.votes], [0, 2]);
  assert.equal(card.voters, 2);
  card.doVote(card.pending);
  calls[1].resolve({ chosenOptionIds: ['a'], voters: 5, options: [{ id: 'a', votes: 3 }, { id: 'b', votes: 2 }] });
  await settle();
  assert.deepEqual([...card.chosen], ['a']);
  assert.equal(card.voters, 5);
});

test('a pending withdrawal blocks a new vote and restores the previous ballot on failure', async () => {
  const { card, calls } = pollCard(['a']);
  card.doRemove();
  card.onOptionTap('b');
  card.doVote(['b']);
  card.doRemove();
  assert.deepEqual(calls.map(call => call.type), ['remove']);
  calls[0].resolve(null);
  await settle();
  assert.deepEqual([...card.chosen], ['a']);
  assert.deepEqual([...card.pending], []);
  assert.equal(card.voters, 3);
});

function tagPanel(name, extraMethods = []) {
  const requests = [], timers = new Map();
  let lastTimer = 0;
  const request = (query, category) => new Promise((resolve, reject) => requests.push({ query, category, resolve, reject }));
  const fixture = uiFixture({
    TopicService: class {
      searchTagsSiteWide(query) { return request(query, -1); }
      searchTags(category, query) { return request(query, category); }
    },
    CategoryIndex: { topTags: () => [] }, Log: { i() {} }, TAG_DEBOUNCE_MS: 200, LOG_TAG: name, TAB_TAG: 1,
    cloneTopicListQuery: query => ({ ...query }),
    setTimeout: fn => { timers.set(++lastTimer, fn); return lastTimer; }, clearTimeout: key => timers.delete(key)
  });
  const source = readEts(`views/components/${name}`);
  const panel = fixture.run(`new class Panel { ${['loadTagSuggestions', 'handleTagQueryChanged', 'clearTagDebounce', 'aboutToDisappear', ...extraMethods].map(n => method(source, n)).join('\n')} }()`);
  Object.assign(panel, { tagResults: [], tagSeq: 0, tagDebounceTimer: -1, tagLoading: false, tagLoadFailed: false,
    tagQuery: '', draft: { tags: [] }, isArkWebReady: true, activeTab: 1, hotListVisible: () => true, onDraftChange: () => {} });
  return { panel, requests, fireDebounce() { const fn = timers.get(lastTimer); timers.delete(lastTimer); fn(); } };
}

for (const name of ['CategoryDrawer', 'SearchFilterPanel']) {
  test(`${name}: failed loads differ from an empty success and a retry settles the pending state`, async () => {
    const { panel, requests } = tagPanel(name);
    const first = panel.loadTagSuggestions('rust');
    requests[0].resolve({ success: false, statusCode: 503 });
    await first;
    assert.equal(panel.tagLoadFailed, true);
    assert.equal(panel.tagLoading, false);
    const failure = panel.loadTagSuggestions('rust');
    requests[1].reject(new Error('offline'));
    await failure;
    assert.equal(panel.tagLoadFailed, true);
    const retry = panel.loadTagSuggestions('rust');
    requests[2].resolve({ success: true, data: [] });
    await retry;
    assert.equal(panel.tagLoadFailed, false);
    assert.equal(panel.tagResults.length, 0);
  });

  test(`${name}: typing and closing invalidate earlier tag requests immediately`, async () => {
    const { panel, requests, fireDebounce } = tagPanel(name);
    const first = panel.loadTagSuggestions('old');
    panel.handleTagQueryChanged('new');
    requests[0].resolve({ success: true, data: [{ id: 1, name: 'old' }] });
    await first;
    assert.equal(panel.tagResults.length, 0);
    assert.equal(panel.tagLoading, true);
    fireDebounce();
    assert.equal(requests[1].query, 'new');
    panel.aboutToDisappear();
    requests[1].resolve({ success: true, data: [{ id: 2, name: 'new' }] });
    await settle();
    assert.equal(panel.tagResults.length, 0);
  });
}

test('clearing the selected category fetches site-wide tags before the parent passes down its updated filter', () => {
  const { panel, requests } = tagPanel('CategoryDrawer', ['setCategory']);
  panel.draft.category = { id: 42 };
  panel.tagQuery = 'rust';
  panel.setCategory(undefined);
  assert.deepEqual(requests.map(({ category }) => category), [-1]);
});

test('recreated cards share an in-flight poll operation, and a rejected request never changes the shared ballot', async () => {
  const calls = [], messages = [];
  const fixture = uiFixture({
    Log: { i() {} }, LoginGate: { ensureLoggedIn: () => true },
    TopicService: class {
      votePoll(...args) { return new Promise((resolve, reject) => calls.push({ args, resolve, reject })); }
      removePollVote(...args) { return new Promise((resolve, reject) => calls.push({ args, resolve, reject })); }
    }
  });
  fixture.load('services/topic/PollMutation');
  fixture.load('services/topic/PostActions');
  const actions = fixture.run('new PostActions(() => ({}), () => {}, () => 42, () => undefined)');
  actions.toast = message => messages.push(message);
  const post = { id: 17 };
  const ballot = name => ({ name, chosenOptionIds: [], voters: 1, canVote: true, options: [{ id: 'a', votes: 0 }] });
  const first = ballot('poll'), recreated = ballot('poll'), other = ballot('poll2');
  const vote = actions.vote(post, first, ['a']);
  const duplicate = actions.removeVote(post, recreated);
  const independent = actions.vote(post, other, ['a']);
  assert.deepEqual(calls.map(call => call.args[2]), ['poll', 'poll2']);
  assert.equal(await duplicate, null);
  calls[1].resolve({ success: true, data: { chosenOptionIds: ['a'], voters: 2, options: [{ id: 'a', votes: 1 }] } });
  await independent;
  assert.deepEqual([...other.chosenOptionIds], ['a']);
  calls[0].reject(new Error('offline'));
  assert.equal(await vote, null);
  assert.equal(first.voters, 1);
  assert.deepEqual([...first.chosenOptionIds], []);
  assert.match(messages.at(-1), /投票失败/);
  const retry = actions.vote(post, recreated, ['a']);
  calls[2].resolve({ success: true, data: { chosenOptionIds: ['a'], voters: 2, options: [{ id: 'a', votes: 1 }] } });
  await retry;
  assert.deepEqual([...recreated.chosenOptionIds], ['a']);
});
