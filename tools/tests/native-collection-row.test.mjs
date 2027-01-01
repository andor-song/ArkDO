import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, readEts, uiFixture } from './helpers/arkui-vm.mjs';
import { flushMessages as flush, messageFailure as failure, messageOk as ok } from './helpers/message-page-vm.mjs';

const imports = /^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm;
const json = body => ok(JSON.stringify(body));

// Mount the whole page and its real service. Hold only the synthetic bridge replies.
async function mount(spec, rows) {
  const reads = [], writes = [], opened = [], dialogs = [], copied = [], shared = [];
  function hold(queue, ...args) {
    const { promise, resolve } = Promise.withResolvers();
    queue.push({ args, resolve });
    return promise;
  }
  const bridge = {
    getJson: path => hold(reads, path), putJson: path => hold(writes, 'PUT', path),
    putForm: (path, body) => hold(writes, 'PUT', path, body), deleteForm: path => hold(writes, 'DELETE', path)
  };
  let retained = new Map(), visible;
  const f = uiFixture({
    Log: { i() {} }, Scroller: class {}, LoginGate: { ensureLoggedIn: () => true },
    immersiveTitleBarContentTopSpacer: () => 64, requiresHdsLayoutSafeAreaAvoidance: () => true,
    requiresHdsComponentSafeArea: () => true, buildImmersiveTitleBarStyle: () => ({}), getFaIcon: id => ({ id }),
    showToast() {}, promptToast() {}, TOAST_SHORT_MS: 2000, AppConstants: { BASE_URL: 'https://forum.invalid' },
    pasteboard: { createData: (_, value) => value, getSystemPasteboard: () => ({ setData: async value => copied.push(value) }) },
    ImageShareService: { async shareText(_, value) { shared.push(value); return true; } },
    ForEach(items, render, key) {
      for (const [index, item] of items.entries()) {
        const k = key(item, index);
        assert.ok(!visible.has(k), 'distinct mounted rows');
        assert.doesNotMatch(k, /Title|Source|Excerpt|slug|friend|Local|tag-/);
        // Same key keeps the original builder's nodes, child input and callbacks, not the incoming item.
        if (!retained.has(k)) {
          const start = f.nodes.length;
          render(item, index);
          const nodes = f.nodes.slice(start);
          const child = nodes.find(n => n.name === 'TopicListItem')?.args[0];
          const texts = nodes.filter(n => n.name === 'Text' || n.name === 'Span').map(n => n.args[0]);
          retained.set(k, { child, texts, get title() { return child?.topic.title ?? texts[0]; },
            click: nodes.find(n => n.props.onClick)?.props.onClick,
            menu: nodes.find(n => n.props.bindMenu)?.props.bindMenu });
        }
        visible.set(k, retained.get(k));
      }
    }
  });
  for (const name of ['HdsNavigationTitleMode', 'NavigationMode', 'LayoutSafeAreaType', 'LayoutSafeAreaEdge',
    'ImmersiveLightArea', 'SymbolRenderingStrategy', 'HitTestMode', 'SheetSize', 'DialogAlignment']) {
    f.context[name] = new Proxy({}, { get: (_, k) => k });
  }
  for (const name of ['HdsNavigation', 'Refresh', 'List', 'ListItem', 'ListItemGroup', 'ListFooter', 'LoadStateView',
    'UserAvatar', 'TopicMetadataBadges', 'FaIconView', 'Span', 'TextInput', 'TopicListItem']) f.context[name] = f.component(name);
  for (const path of ['common/utils/RelativeTime', 'common/theme/Metrics', 'common/theme/ThemeAccent',
    'services/network/NetworkTypes', 'services/network/NetworkResults', 'services/network/UserFacingError',
    'services/site/CategoryIndex', 'services/content/HtmlText', spec.service ?? 'services/user/UserProfileService']) f.load(path);
  if (spec.page === 'ReadTopicsPage') {
    for (const path of ['site/FeedPrefs', 'topic/TopicListQuery', 'topic/TopicLink']) f.load(`services/${path}`);
    // Isolate module-local constants, e.g. the two event buses' LOG_TAGs.
    for (const path of ['models/Topic', 'services/session/TopicMetadataEventBus', 'services/session/TopicReadStateEventBus',
      'services/topic/TopicRowActions']) {
      const name = path.split('/').at(-1);
      const code = readEts(path).replace(imports, '').replace(/^export |^@Observed$/gm, '');
      f.context[name] = f.run(`(() => { ${code}\nreturn ${name}; })()`);
    }
  }
  const source = readEts(`views/pages/${spec.page}`).replace(imports, '')
    .replace(/@(?:Component|Builder|State|StorageProp)(?:\([^)]*\))?\s*/g, '')
    .replace('export struct', 'class').replaceAll('$$this.', 'this.')
    .replace(/\bText\(\)\s*\{/g, 'Column() {'); // lower the bookmark's Span container too
  const Page = f.run(`(() => { ${lower(source)}\nreturn ${spec.page}; })()`);
  const page = Object.assign(new Page(), { bridge, username: 'guest', kind: spec.kind,
    getUIContext: () => ({ showAlertDialog: d => dialogs.push(d), getHostContext: () => ({}) }),
    onOpenTopic: (...args) => opened.push(args), onTopicClick: t => opened.push([t.id, t.title]),
    onOpenTopicAtPost: (t, post) => opened.push([t.id, t.title, post]) });
  const find = name => f.nodes.find(n => n.name === name);
  function view() {
    f.nodes.length = 0;
    visible = new Map();
    page.build();
    retained = visible; // discard absent keys
    return { rows: [...visible.values()], keys: [...visible.keys()], scroller: find('List')?.args[0].scroller,
      refresh: find('Refresh')?.props.onRefreshing, append: find('List')?.props.onReachEnd,
      sheet: find('HdsNavigation').props.bindSheet, input: find('TextInput'),
      save: f.nodes.find(n => n.name === 'Button' && n.args[0] === '保存')?.props.onClick };
  }
  async function settle(queue, result) {
    queue.at(-1).resolve(result);
    await flush();
    return view();
  }
  const reply = items => settle(reads, json(spec.data(items)));
  page.aboutToAppear(); view();
  const initial = await reply(rows);
  assert.equal(initial.rows.length, rows.length);
  return { initial, view, page, opened, dialogs, copied, shared, context: f.context, reply,
    fail: () => settle(reads, failure()), confirm: (result = json({})) => settle(writes, result),
    paths: () => reads.map(r => r.args[0]), writes: () => writes.map(w => w.args) };
}

const title = (id, v) => `Title ${id}/${v}`;
const books = {
  page: 'BookmarksPage', service: 'services/bookmark/BookmarkService', next: '/u/guest/bookmarks.json?page=1',
  data: bookmarks => ({ user_bookmark_list: { bookmarks, more_bookmarks_url: '/u/guest/bookmarks.json?page=1' } }),
  row: (id, v) => ({ id, topic_id: 77, title: `Source ${v}`, name: title(id, v), linked_post_number: v + 1, excerpt: `Excerpt ${v}` }),
  route: [77, 'Source 2', 3]
};
const follow = {
  page: 'FollowingFeedPage', service: 'services/follow/FollowFeedService',
  next: '/follow/posts/guest?created_before=2020-01-01T00%3A00%3A00Z', data: posts => ({ posts, has_more: true }),
  row: (id, v) => ({ id, topic_id: 42, post_number: v + 1, topic: { title: title(id, v), slug: `slug-${v}` },
    user: { username: 'friend' }, excerpt: `Excerpt ${v}`, created_at: '2020-01-01T00:00:00Z' }),
  route: [42, 'slug-2', 'Title 42/2', 3]
};
const topics = {
  data: rows => ({ users: [], topic_list: { topics: rows, more_topics_url: '/next' } }),
  row: (id, v) => ({ id, title: title(id, v), slug: `slug-${v}`, highest_post_number: v + 1, tags: [`tag-${v}`] })
};
const read = { ...topics, page: 'ReadTopicsPage', service: 'services/topic/TopicService', next: '/read.json?page=1',
  route: [42, 'Title 42/2'] };
const reactions = {
  page: 'UserHistoryListPage', kind: 'reactions', size: 20,
  next: '/discourse-reactions/posts/reactions.json?username=guest&before_reaction_user_id=61', data: rows => rows,
  row: (id, v) => ({ id, post: { topic_id: id, topic_title: title(id, v), excerpt: `Excerpt ${v}`, post_number: 5 } }),
  route: [42, 'Title 42/2', 5]
};
const lists = [books, follow, read, reactions, {
  ...topics, page: 'UserHistoryListPage', kind: 'votes', next: '/topics/voted-by/guest.json?page=1',
  route: [42, 'Title 42/2', undefined]
}, {
  page: 'UserHistoryListPage', kind: 'boosts', size: 20, next: '/discourse-boosts/users/guest/boosts-given.json?before_boost_id=61',
  data: boosts => ({ boosts }), row: (id, v) => ({ id, raw: `Excerpt ${v}`, post: { topic_id: id, topic_title: title(id, v) } }),
  route: [42, 'Title 42/2', undefined]
}, {
  page: 'ActivityListPage', size: 30, next: '/user_actions.json?offset=30&username=guest&filter=4,5',
  data: user_actions => ({ user_actions }),
  row: (id, v) => ({ action_type: 5, topic_id: id, title: title(id, v), post_number: 5, excerpt: `Excerpt ${v}` }),
  route: [42, 'Title 42/2', 5]
}, {
  page: 'SolvedPostsPage', size: 20, next: '/solution/by_user.json?username=guest&offset=20&limit=20',
  data: user_solved_posts => ({ user_solved_posts }),
  row: (id, v) => ({ post_id: id, topic_id: id, topic_title: title(id, v), post_number: 6, excerpt: `Excerpt ${v}` }),
  route: [42, 'Title 42/2', 6]
}];

for (const spec of lists) {
  const label = spec.kind ?? spec.page;
  test(`${label}: one pull replaces same-ID content and the first tap payload`, async () => {
    const f = await mount(spec, [spec.row(42, 1), spec.row(701, 1)]);
    const before = f.initial;
    assert.deepEqual(before.rows.map(r => r.title), ['Title 42/1', 'Title 701/1']);
    before.refresh();
    assert.deepEqual(f.view().keys, before.keys, 'keep the old rows while reading');
    assert.deepEqual(f.paths(), [f.paths()[0], f.paths()[0]]);
    const after = await f.reply([spec.row(42, 2), spec.row(702, 2)]);
    assert.equal(after.scroller, before.scroller);
    assert.equal(after.rows[1].title, 'Title 702/2', 'changed-ID control');
    const row = after.rows[0];
    if (row.child) row.child.onTopicClick(row.child.topic);
    else row.click();
    const excerpts = row.texts.filter(s => s?.startsWith('Excerpt'));
    assert.deepEqual({ title: row.title, excerpts, opened: f.opened }, { title: 'Title 42/2',
      excerpts: spec === read || spec.kind === 'votes' ? [] : ['Excerpt 2'], opened: [spec.route] });
    assert.deepEqual(f.view().keys, after.keys);
    assert.deepEqual(f.writes(), []);
  });

  test(`${label}: failed and busy refresh preserve mounted rows and the next append`, async () => {
    const rows = Array.from({ length: spec.size ?? 2 }, (_, i) => spec.row(42 + i, 1));
    const f = await mount(spec, rows);
    const before = f.initial, [first] = f.paths();
    before.refresh(); before.refresh();
    assert.deepEqual(f.view().keys, before.keys);
    const failed = await f.fail();
    assert.deepEqual(failed.keys, before.keys);
    failed.append();
    assert.deepEqual(f.paths(), [first, first, spec.next]);
    const after = await f.reply([spec.row(999, 1)]);
    assert.equal(after.scroller, before.scroller);
    assert.deepEqual(after.keys.slice(0, -1), before.keys);
    assert.equal(after.rows[0], before.rows[0]);
    assert.equal(after.rows.at(-1).title, 'Title 999/1');
    assert.deepEqual(f.writes(), []);
  });
}

for (const [spec, update, expected] of [
  [books, r => { r.title = 'Source hidden'; }, [77, 'Source hidden', 2]],
  [follow, r => { r.topic.slug = 'slug-hidden'; }, [42, 'slug-hidden', 'Title 42/1', 2]],
  [reactions, r => { r.post.post_number = 8; }, [42, 'Title 42/1', 8]]
]) {
  test(`${spec.kind ?? spec.page}: destination-only refresh leaves text identical but routes to the new target`, async () => {
    const current = spec.row(42, 1), f = await mount(spec, [current]);
    update(current);
    f.initial.refresh();
    const [row] = (await f.reply([current])).rows;
    assert.deepEqual(row.texts, f.initial.rows[0].texts);
    row.click();
    assert.deepEqual(f.opened, [expected]);
    assert.deepEqual(f.writes(), []);
  });
}

function edit(f, current, value) {
  const before = f.view();
  before.rows[0].menu.find(m => m.value === (current ? '修改备注' : '添加备注')).action();
  const sheet = f.view();
  assert.equal(sheet.sheet, true);
  assert.equal(sheet.input.args[0].text, current);
  sheet.input.props.onChange(value);
  sheet.save(); sheet.save();
  assert.deepEqual(f.view().keys, before.keys, 'no optimistic replacement');
}

test('bookmark menu uses the refreshed remark; confirmed rename and clear replace only that row', async () => {
  const f = await mount(books, [books.row(42, 1), books.row(43, 1)]);
  f.initial.refresh();
  const fresh = await f.reply([books.row(42, 2), books.row(43, 2)]);
  edit(f, 'Title 42/2', ' Local note ');
  const renamed = await f.confirm();
  assert.equal(renamed.sheet, false);
  assert.equal(renamed.rows[0].title, 'Local note');
  assert.equal(renamed.rows[1], fresh.rows[1]);
  edit(f, 'Local note', '   ');
  const cleared = await f.confirm();
  assert.equal(cleared.rows[0].title, 'Source 2');
  assert.equal(cleared.rows[1], fresh.rows[1]);
  assert.ok(cleared.rows[0].menu.some(m => m.value === '添加备注'));
  cleared.rows[0].click();
  assert.deepEqual(f.opened, [[77, 'Source 2', 3]]);
  assert.deepEqual(f.writes(), [['PUT', '/bookmarks/42', 'name=Local%20note'], ['PUT', '/bookmarks/42', 'name=']]);
  assert.equal(f.paths().length, 2);
});

test('local bookmark rename is visible without a reload; failed or unchanged saves keep identity', async () => {
  const f = await mount(books, [books.row(42, 1), books.row(43, 1)]);
  edit(f, 'Title 42/1', 'Local note');
  const saved = await f.confirm();
  assert.equal(saved.rows[0].title, 'Local note');
  assert.equal(saved.rows[1], f.initial.rows[1]);
  edit(f, 'Local note', ' Local note ');
  assert.deepEqual((await f.confirm()).keys, saved.keys);
  edit(f, 'Local note', 'Local lost');
  const failed = await f.confirm(failure());
  assert.equal(failed.sheet, true);
  assert.deepEqual(failed.keys, saved.keys);
  assert.equal(f.writes().length, 3);
  assert.equal(f.paths().length, 1);
});

test('bookmark pin guard, unpin and confirmed delete preserve the other mounted row through reorder', async () => {
  const f = await mount(books, [books.row(42, 1), books.row(43, 1)]);
  const [other, target] = f.initial.rows;
  const pin = target.menu.find(m => m.value === '置顶').action;
  pin(); pin();
  assert.deepEqual(f.view().keys, f.initial.keys);
  const pinned = await f.confirm();
  assert.equal(pinned.rows[0].title, 'Title 43/1');
  assert.equal(pinned.rows[1], other);
  pinned.rows[0].menu.find(m => m.value === '取消置顶').action();
  const unpinned = await f.confirm();
  assert.ok(unpinned.rows[0].menu.some(m => m.value === '置顶'));
  unpinned.rows[0].menu.find(m => m.value === '删除').action();
  assert.equal(f.writes().length, 2);
  f.dialogs[0].secondaryButton.action();
  const after = await f.confirm();
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0], other);
  assert.deepEqual(f.writes(), [['PUT', '/bookmarks/43/toggle_pin'], ['PUT', '/bookmarks/43/toggle_pin'], ['DELETE', '/bookmarks/43']]);
  assert.equal(f.paths().length, 1);
});

test('read actions use replacement metadata, then track live edits and read position on the same child', async () => {
  const old = { ...read.row(42, 1), highest_post_number: 12, last_read_post_number: 1, unread_posts: 2 };
  const f = await mount(read, [old]);
  f.initial.refresh();
  const fresh = await f.reply([{ ...old, slug: 'slug-hidden', last_read_post_number: 7 }]);
  const child = fresh.rows[0].child, topic = child.topic;
  child.onUnreadBadgeClick(topic);
  child.onCopyLink(topic);
  assert.deepEqual(f.opened, [[42, 'Title 42/1', 8]]);
  assert.deepEqual(f.copied, ['https://forum.invalid/t/slug-hidden/42']);
  f.context.TopicMetadataEventBus.publish({ topicId: 42, title: 'Edited', categoryId: 9, tags: [{ name: 'changed' }] });
  f.context.TopicReadStateEventBus.publish({ topicId: 42, unseen: false, unreadPosts: 3 });
  assert.equal(f.view().rows[0].child, child);
  assert.deepEqual([topic.title, topic.categoryId, topic.tags[0].name, topic.unreadPosts], ['Edited', 9, 'changed', 3]);
  child.onUnreadBadgeClick(topic);
  child.onShareTopic(topic);
  assert.deepEqual(f.opened.at(-1), [42, 'Edited', 10]);
  assert.deepEqual(f.shared, ['Edited\n\nhttps://forum.invalid/t/slug-hidden/42']);
  assert.deepEqual(f.writes(), []);
  child.onMarkRead(topic);
  assert.equal(topic.unreadPosts, 3);
  await f.confirm();
  assert.equal(topic.unreadPosts, 0);
  assert.deepEqual(f.writes(), [['PUT', '/topics/bulk', 'topic_ids%5B%5D=42&operation%5Btype%5D=dismiss_posts']]);
  assert.equal(f.paths().length, 2);
  f.page.aboutToDisappear();
  f.context.TopicMetadataEventBus.publish({ topicId: 42, title: 'Detached' });
  f.context.TopicReadStateEventBus.publish({ topicId: 42, unseen: true, unreadPosts: 4 });
  assert.deepEqual([topic.title, topic.unreadPosts], ['Edited', 0]);
});
