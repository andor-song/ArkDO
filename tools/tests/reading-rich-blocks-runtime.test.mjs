import assert from 'node:assert/strict';
import test from 'node:test';
import { lower, method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function content(html) {
  const requests = [], viewer = [];
  const math = { retainCount: 0, retain() { this.retainCount++; }, release() { this.retainCount--; },
    render: (latex, display) => new Promise(resolve => requests.push({ latex, display, resolve })) };
  const f = uiFixture({ AppConstants: { BASE_URL: 'https://linux.do' }, TextAlign: {}, Curve: {}, LINUX_DO_HOST: 'linux.do',
    ContentImageCache: {getInstance: () => ({publicImages: () => undefined})},
    MathRenderService: { getInstance: () => math }, BlockedImageHosts: { hasAny: () => false } });
  for (const file of ['html/HtmlLexer', 'html/HtmlAttrs', 'RichContentTypes', 'HtmlContentUtils', 'InlineHtmlParser', 'CookedHtmlParser']) {
    f.load(`services/content/${file}`);
  }
  const source = readEts('views/components/PostRichContent');
  const methods = [...source.matchAll(/^  (?:private )?(?:async )?([a-z]\w*)\(/gm)]
    .map(m => m[1]).filter(name => name !== 'build').map(name => method(source, name));
  const card = f.run(`let heroTokenSeq = 0; ${source.slice(source.indexOf('enum QuoteFullStatus'), source.indexOf('@Component'))}
    new class Card { ${methods.join('\n')} ${lower(method(source, 'BlockView') + '\n' + method(source, 'DisclosureBlock'))} }()`);
  Object.assign(card, { cookedHtml: html, fallbackText: '', quoteFulls: [], expandedQuotes: [], expandedDisclosures: [],
    quotePreviewCache: new Map(), mathImages: new Map(), mathRequested: new Set(), revealedSpoilers: [], polls: [],
    getUIContext: () => ({ animateTo: (_, run) => run() }), onOpenImages: (images, index) => viewer.push(images[index].url) });
  card.aboutToAppear();
  return { card, math, requests, viewer, f };
}

test('opening a parent disclosure does not expand its first child with the same local index', () => {
  const { card, f } = content('<details><summary>parent</summary><details><summary>child</summary><p>body</p></details></details>');
  card.InlineTextBlock = () => f.context.Text('body');
  const render = () => {
    f.nodes.length = 0;
    card.BlockView(card.getRenderableBlocks()[0], 0, '0');
    return f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]);
  };
  assert.ok(!render().includes('child'));
  f.nodes.find(n => n.props.onClick).props.onClick();
  const result = render();
  assert.ok(result.includes('child'));
  assert.ok(!result.includes('body'));
  f.nodes.filter(n => n.props.onClick)[1].props.onClick();
  assert.ok(render().includes('body'));
});

const quote = body => `<aside class="quote" data-topic="7" data-post="3" data-username="author"><blockquote>${body}</blockquote></aside>`;
const picture = name => `<p><img src="/${name}.png" width="640"></p>`;
const settle = () => new Promise(resolve => setImmediate(resolve));

test('guest gallery skips hidden external images and ignores an unapproved lightbox target', () => {
  const src = 'https://linux.do/uploads/default/optimized/1X/demo.png';
  const {card, viewer, f} = content(picture('hidden') + picture('uploads/default/optimized/1X/demo'));
  f.context.ContentImageCache = {getInstance: () => ({publicImages: () => ({})})};
  f.load('services/topic/PublicMedia');
  const blocks = card.getRenderableBlocks();
  blocks[0].href = src; blocks[1].href = 'https://other.example/a.png';
  assert.deepEqual(Array.from(card.collectImages(), im => [im.url,im.fallbackUrl]), [[src,'']]);
  card.openImageLink(blocks[0]); card.openImageLink(blocks[1]); assert.deepEqual(viewer, [src]);
});

test('gallery follows the displayed quote preview/full body without revealing unrevealed spoilers', async () => {
  const { card, viewer } = content(picture('first') + quote(picture('preview')) + picture('last'));
  const block = card.getRenderableBlocks()[1];
  const click = () => card.openImageLink(card.quoteBodyBlocks(block, '1')[0]);
  click();
  assert.deepEqual(viewer, ['https://linux.do/preview.png']);
  card.onResolveQuotedPost = async () => picture('full') + '<div class="spoiler">' + picture('hidden') + '</div>';
  card.toggleQuote(block, '1');
  await settle();
  click();
  assert.equal(viewer.at(-1), 'https://linux.do/full.png');
  assert.deepEqual(Array.from(card.collectImages(), im => im.url.split('/').at(-1)), ['first.png', 'full.png', 'last.png']);
  card.toggleQuote(block, '1');
  click();
  assert.equal(viewer.at(-1), 'https://linux.do/preview.png');
});

test('quote math is prepared on preview and first expansion with a single balanced engine lease', async () => {
  const { card, math, requests } = content(quote('<p><span class="math">x</span></p>'));
  const block = card.getRenderableBlocks()[0];
  assert.deepEqual(requests.map(r => r.latex), ['x']);
  card.onResolveQuotedPost = async () => '<p><span class="math">x</span></p><div class="math">y</div>';
  card.toggleQuote(block, '0');
  await settle();
  assert.deepEqual(requests.map(r => [r.latex, r.display]), [['x', false], ['y', true]]);
  assert.equal(math.retainCount, 1);
  card.aboutToDisappear();
  assert.equal(math.retainCount, 0);
  for (const r of requests) r.resolve({});
  await settle();
  assert.equal(card.mathImages.size, 0);
});

test('expanded replies pass the reply ballot and target to vote and withdrawal, not the parent', async () => {
  const f = uiFixture();
  for (const name of ['UserAvatar', 'PostRichContent']) f.context[name] = f.component(name);
  const section = lower(method(readEts('views/components/TopicPostItem'), 'RepliesSection'));
  const item = f.run(`new class Item { ${section} }()`);
  const poll = { name: 'poll' }, reply = { id: 23, polls: [poll] }, actions = [];
  Object.assign(item, { post: { id: 7 }, replies: [reply], replyAuthorName: () => 'author', replyUsername: () => '',
    CollapseButton() {}, JumpToPost() {}, ReplyThreadLine() {},
    onVote: async (...args) => actions.push(args), onRemoveVote: async (...args) => actions.push(args) });
  item.RepliesSection();
  const props = f.nodes.find(n => n.name === 'PostRichContent').args[0];
  assert.equal(props.polls, reply.polls);
  await props.onVote(poll, ['a']);
  await props.onRemoveVote(poll);
  assert.deepEqual(actions, [[reply, poll, ['a']], [reply, poll]]);
});
