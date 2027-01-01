import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, lower, method, readEts } from './helpers/arkui-vm.mjs';

function pollFixture() {
  const fixture = uiFixture({ getFaIcon: () => undefined });
  for (const name of ['FaIconView', 'Circle']) fixture.context[name] = fixture.component(name);
  const source = readEts('views/components/PollView').replace(/^import .*$/gm, '')
    .replace(/@(Component|ObjectLink|State|Builder)\b/g, '').replace('export struct PollView', 'class PollView');
  fixture.run(lower(source));
  return fixture;
}

function pollCard(initial = []) {
  const card = pollFixture().run('new PollView()');
  const calls = [];
  const request = (type, ids) => new Promise((resolve, reject) => calls.push({ type, ids, resolve, reject }));
  Object.assign(card, {
    poll: { status: 'open', type: 'multiple', options: [{ id: 'a', votes: initial.length }, { id: 'b', votes: 2 }], chosenOptionIds: initial, voters: 2 + initial.length },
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

const corrected = chosenOptionIds => ({ chosenOptionIds, voters: 7,
  options: [{ id: 'b', label: 'B', votes: 3 }, { id: 'a', label: 'A', votes: 4 }] });

function ballot(results, { status = 'open', chosen = [], type = 'regular', login = true } = {}) {
  const f = pollFixture();
  const poll = { name: 'poll', status, type, results, chosenOptionIds: chosen, voters: 3, canVote: false,
    options: [{ id: 'a', label: 'A', votes: 2 }, { id: 'b', label: 'B', votes: 1 }] };
  const requests = [], taps = [];
  const request = () => {
    const reply = Promise.withResolvers();
    requests.push(reply);
    return reply.promise;
  };
  Object.assign(f.context, { LoginGate: { ensureLoggedIn: () => login }, Log: { i() {} },
    TopicService: class { votePoll() { return request(); } removePollVote() { return request(); } } });
  f.load('services/topic/PollMutation');
  f.load('services/topic/PostActions');
  const actions = f.run('new PostActions(() => ({}), () => {}, () => 42, () => undefined)');
  const post = { id: 17 };
  function mount() {
    const card = Object.assign(f.run('new PollView()'), { poll,
      onVote(p, ids) { taps.push([...ids]); return actions.vote(post, p, ids); },
      onRemoveVote(p) { taps.push('remove'); return actions.removeVote(post, p); } });
    card.aboutToAppear();
    const render = () => {
      f.nodes.length = 0;
      card.build();
      const texts = f.nodes.filter(n => n.name === 'Text');
      const row = label => texts.find(n => n.args[0] === label)?.parent.props;
      const click = label => {
        const props = row(label);
        assert.equal(typeof props?.onClick, 'function', label);
        assert.notEqual(props.enabled, false, label);
        return props.onClick;
      };
      return { row, click, labels: texts.map(n => n.args[0]), bars: f.nodes.filter(n => n.name === 'Stack').length,
        marks: f.nodes.filter(n => n.name === 'Circle').map(n => n.props.fill !== 'Transparent') };
    };
    render.unmount = () => card.aboutToDisappear?.();
    return render;
  }
  return { render: mount(), mount, poll, requests, taps };
}

function form(ui, voters, marks, buttons) {
  assert.equal(ui.bars, 0);
  assert.deepEqual(ui.labels.filter(s => /%| 票$|^返回$/.test(s)), []);
  assert.ok(ui.labels.includes(`${voters} 投票人`));
  assert.deepEqual(ui.marks, marks);
  assert.deepEqual(ui.labels.filter(s => ['结果', '撤消投票', '投票'].includes(s)), buttons);
}

for (const [results, status, chosen, buttons] of [
  ['always', 'open', [], ['结果']], ['always', 'closed', ['b'], ['结果']],
  ['on_vote', 'open', ['b'], ['结果', '撤消投票']], ['on_vote', 'closed', [], ['结果']],
  ['on_close', 'open', ['b'], ['撤消投票']], ['on_close', 'closed', ['b'], ['结果']],
  ['staff_only', 'open', ['b'], ['撤消投票']], ['staff_only', 'closed', ['b'], []],
  ['future', 'open', ['b'], ['撤消投票']], ['future', 'closed', ['b'], []]
]) {
  test(`PollView: ${results} ${status} exposes only permitted actions and keeps the selection`, () => {
    const { render, taps } = ballot(results, { status, chosen });
    form(render(), 3, [false, chosen.length > 0], buttons);
    if (buttons.includes('结果')) {
      render().click('结果')();
      assert.equal(render().bars, 2);
      assert.ok(render().labels.includes('67%'));
      render().click('返回')();
      form(render(), 3, [false, chosen.length > 0], buttons);
    }
    if (status === 'closed' || chosen.length) assert.equal(render().row('A').enabled, false);
    assert.deepEqual(taps, []);
  });
}

for (const mode of ['on_vote', 'on_close', 'staff_only', 'future']) {
  test(`PollView: ${mode} distinguishes a held vote from confirmation and ignores duplicate taps`, async () => {
    const { render, requests, taps } = ballot(mode);
    form(render(), 3, [false, false], []);
    const vote = render().click('B');
    vote(); vote();
    assert.deepEqual(taps, [['b']]);
    form(render(), 4, [false, true], []);
    assert.ok(render().labels.includes('正在提交投票操作…'));
    assert.equal(render().row('A').enabled, false);
    requests[0].resolve({ success: true, data: corrected(['b']) });
    await settle();
    if (mode === 'on_vote') {
      assert.deepEqual(render().labels, ['A', '57%', ' · 4 票', 'B', '43%', ' · 3 票', '返回', '7 投票人']);
      render().click('返回')();
      form(render(), 7, [false, true], ['结果', '撤消投票']);
    } else {
      form(render(), 7, [false, true], ['撤消投票']);
    }
    vote();
    assert.deepEqual(taps, [['b']]);
  });
}

test('PollView: always keeps optimistic multiple results, restores retry and corrects reversed totals', async () => {
  const { render, requests, taps } = ballot('always', { type: 'multiple' });
  render().click('A')(); render().click('B')();
  const submit = render().click('投票');
  submit(); submit();
  assert.deepEqual(render().labels, ['A', '60%', ' · 3 票', 'B', '40%', ' · 2 票', '返回', '4 投票人', '正在提交投票操作…']);
  render().click('返回')();
  form(render(), 4, [true, true], ['结果']);
  render().click('结果')();
  requests[0].reject(new Error('offline'));
  await settle();
  form(render(), 3, [true, true], ['结果', '投票']);
  assert.deepEqual(taps, [['a', 'b']]);
  render().click('投票')();
  requests[1].resolve({ success: true, data: corrected(['a', 'b']) });
  await settle();
  assert.deepEqual(render().labels, ['A', '57%', ' · 4 票', 'B', '43%', ' · 3 票', '返回', '7 投票人']);
  render().click('返回')();
  form(render(), 7, [true, true], ['结果', '撤消投票']);
  assert.deepEqual(taps, [['a', 'b'], ['a', 'b']]);
});

for (const outcome of ['refused', 'empty', 'confirmed']) {
  test(`PollView: remounted on_vote waits for settlement of a shared choice (${outcome})`, async () => {
    const { render, mount, requests, poll, taps } = ballot('on_vote');
    render().click('A')();
    assert.deepEqual([...poll.chosenOptionIds], ['a']);
    const again = mount();
    form(again(), 4, [true, false], []);
    assert.equal(again().row('B').enabled, false);
    requests[0].resolve(outcome === 'refused' ? { success: false, statusCode: 403 } :
      { success: true, data: corrected(outcome === 'empty' ? [] : ['b']) });
    await settle();
    for (const card of [render, again]) {
      if (outcome === 'confirmed') {
        if (card().row('返回')) card().click('返回')();
        form(card(), 7, [false, true], ['结果', '撤消投票']);
      } else {
        form(card(), outcome === 'refused' ? 3 : 7, [false, false], []);
        assert.notEqual(card().row('B').enabled, false);
      }
    }
    assert.deepEqual(taps, [['a']]);
  });
}

test('PollView: LoginGate refusal never shows on_vote results or replays the write', async () => {
  const { render, requests, taps } = ballot('on_vote', { login: false });
  render().click('A')();
  form(render(), 4, [true, false], []);
  await settle();
  form(render(), 3, [false, false], []);
  assert.deepEqual(taps, [['a']]);
  assert.equal(requests.length, 0);
});

test('PollView: retained results cannot reopen on_vote during withdrawal or after removal', async () => {
  const { render, requests, taps } = ballot('on_vote', { chosen: ['b'] });
  const results = render().click('结果'), undo = render().click('撤消投票');
  undo(); undo(); results();
  form(render(), 2, [false, false], []);
  requests[0].resolve({ success: false });
  await settle();
  form(render(), 3, [false, true], ['结果', '撤消投票']);
  assert.deepEqual(taps, ['remove']);
  render().click('撤消投票')();
  requests[1].resolve({ success: true, data: corrected([]) });
  await settle();
  results(); undo();
  form(render(), 7, [false, false], []);
  assert.deepEqual(taps, ['remove', 'remove']);
});

test('PollView: closure invalidates retained submit and option handlers, not eligible results', () => {
  const multi = ballot('on_close', { type: 'multiple' });
  const option = multi.render().click('B');
  multi.render().click('A')();
  const submit = multi.render().click('投票');
  multi.poll.status = 'closed';
  option(); submit();
  assert.deepEqual(multi.taps, []);
  form(multi.render(), 3, [true, false], ['结果']);
});

test('PollView: retained undo cannot revoke a closed vote', () => {
  const selected = ballot('on_vote', { chosen: ['b'] });
  const undo = selected.render().click('撤消投票');
  selected.poll.status = 'closed';
  undo();
  assert.deepEqual(selected.taps, []);
  form(selected.render(), 3, [false, true], ['结果']);
});

test('PollView: late success, Back and retained results cannot bypass closed staff_only', async () => {
  const { render, requests, poll, taps } = ballot('always');
  const results = render().click('结果');
  render().click('A')();
  const back = render().click('返回');
  poll.status = 'closed'; poll.results = 'staff_only';
  form(render(), 4, [true, false], []);
  requests[0].resolve({ success: true, data: corrected(['a']) });
  await settle();
  form(render(), 7, [true, false], []);
  back(); results();
  form(render(), 7, [true, false], []);
  poll.results = 'on_close';
  form(render(), 7, [true, false], ['结果']);
  assert.deepEqual(taps, [['a']]);
});

test('PollView: a failed withdrawal after closure restores the selected vote, not the undo action', async () => {
  const { render, mount, poll, requests, taps } = ballot('on_close', { chosen: ['b'] });
  const undo = render().click('撤消投票');
  undo();
  const again = mount();
  assert.equal(again().row('A').enabled, false);
  poll.status = 'closed';
  requests[0].reject(new Error('offline'));
  await settle();
  undo();
  assert.deepEqual(taps, ['remove']);
  for (const card of [render, again]) form(card(), 3, [false, true], ['结果']);
});

test('PollView: another mounted card loses on_vote access on withdrawal even if the writer leaves', async () => {
  const { render, mount, requests, taps } = ballot('on_vote', { chosen: ['b'] });
  const peer = mount(), results = peer().click('结果'), undo = peer().click('撤消投票');
  results();
  render().click('撤消投票')();
  render.unmount();
  undo(); results();
  assert.deepEqual(taps, ['remove']);
  assert.equal(peer().bars, 0);
  requests[0].resolve({ success: true, data: corrected([]) });
  await settle();
  results();
  form(peer(), 7, [false, false], []);
});

test('PollView: a detached writer cannot replay after its replacement observes rollback', async () => {
  const { render, mount, requests, taps } = ballot('on_vote');
  const vote = render().click('A');
  vote();
  render.unmount();
  const replacement = mount();
  form(replacement(), 4, [true, false], []);
  requests[0].resolve({ success: false });
  await settle();
  vote();
  assert.deepEqual(taps, [['a']]);
  form(replacement(), 3, [false, false], []);
  replacement().click('B')();
  assert.deepEqual(taps, [['a'], ['b']]);
  requests[1].resolve({ success: true, data: corrected(['b']) });
  await settle();
  assert.equal(replacement().bars, 2);
});

test('PollView: an idle detached card cannot withdraw a vote on the still-open shared ballot', () => {
  const { render, mount, taps } = ballot('on_vote', { chosen: ['b'] });
  const undo = render().click('撤消投票');
  render.unmount();
  const replacement = mount();
  undo();
  assert.deepEqual(taps, []);
  form(replacement(), 3, [false, true], ['结果', '撤消投票']);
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
