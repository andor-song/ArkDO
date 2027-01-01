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
  f.load('services/network/NativeRcpTransport'); f.load('services/network/NativeMediaAddress');
  const source = readEts('views/components/PostRichContent');
  const methods = [...source.matchAll(/^  (?:private )?(?:async )?([a-z]\w*)\(/gm)]
    .map(m => m[1]).filter(name => name !== 'build').map(name => method(source, name));
  const card = f.run(`let heroTokenSeq = 0; ${source.slice(source.indexOf('enum QuoteFullStatus'), source.indexOf('@Component'))}
    new class Card { ${methods.join('\n')} ${lower(method(source, 'BlockView') + '\n' + method(source, 'DisclosureBlock'))} }()`);
  Object.assign(card, { cookedHtml: html, fallbackText: '', quoteFulls: [], expandedQuotes: [], expandedDisclosures: [],
    inlinePictures: new Map(), inlineRequested: new Set(), quotePreviewCache: new Map(), mathImages: new Map(), mathRequested: new Set(), revealedSpoilers: [], polls: [],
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
const picture = name => `<p><img src="/uploads/default/optimized/1X/${name}.png" width="640"></p>`;
const settle = () => new Promise(resolve => setImmediate(resolve));

test('guest gallery skips hidden external images and ignores an unapproved lightbox target', () => {
  const src = 'https://linux.do/uploads/default/optimized/1X/demo.png';
  const {card, viewer, f} = content('<p><img src="/hidden.png" width="640"></p>' + picture('demo'));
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
  assert.deepEqual(viewer, ['https://linux.do/uploads/default/optimized/1X/preview.png']);
  card.onResolveQuotedPost = async () => picture('full') + '<div class="spoiler">' + picture('hidden') + '</div>';
  card.toggleQuote(block, '1');
  await settle();
  click();
  assert.equal(viewer.at(-1), 'https://linux.do/uploads/default/optimized/1X/full.png');
  assert.deepEqual(Array.from(card.collectImages(), im => im.url.split('/').at(-1)), ['first.png', 'full.png', 'last.png']);
  card.toggleQuote(block, '1');
  click();
  assert.equal(viewer.at(-1), 'https://linux.do/uploads/default/optimized/1X/preview.png');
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

test('account gallery uses only supported native sources, refuses a foreign original and keeps the optimized picture', () => {
  const {card}=content(picture('one')+picture('two'));
  const blocks=card.getRenderableBlocks();blocks[0].src='https://foreign.test/one.png';
  blocks[1].href='https://foreign.test/two.png';
  assert.deepEqual(Array.from(card.collectImages(),img=>[img.url,img.fallbackUrl]),[[blocks[1].src,'']]);
});

test('an inline picture joins a single controlled load and never publishes across page exit', async () => {
  const {card,f}=content('<p>inline</p>');const hold=Promise.withResolvers();const calls=[];
  const src='https://cdn.ldstatic.com/images/emoji/twemoji/smile.png?v=15';
  const cache={publicImages:()=>undefined,captureOwner:()=>()=>true,getCached:()=>undefined,
    load:async url=>{calls.push(url);return hold.promise;}};
  f.context.ContentImageCache={getInstance:()=>cache};
  assert.equal(card.inlinePicture('https://other.test/fav.png'),undefined);assert.equal(card.inlinePicture(src),undefined);
  assert.equal(card.inlinePicture(src),undefined);assert.deepEqual(calls,[src]);
  card.aboutToDisappear();hold.resolve({});await settle();assert.equal(card.inlinePictures.size,0);
});

test('native article block passes phone, small and tablet sizing and opens only verified media', () => {
  const {card,f}=content(picture('a'));const source=readEts('views/components/PostRichContent');
  f.context.LocalPicture=f.component('LocalPicture');f.context.SMALL_IMAGE_MAX=48;f.context.WIDE_IMAGE_MAX_WIDTH=525;
  card.ImageBlock=f.run(`new class C {${lower(method(source,'ImageBlock'))}}()`).ImageBlock;
  card.wideImageMaxHeight=()=>460;const block=card.getRenderableBlocks()[0];block.height=320;
  const render=()=>{f.nodes.length=0;card.ImageBlock(block,0);return f.nodes.find(n=>n.name==='LocalPicture');};
  const phone=render();assert.equal(phone.args[0].url,block.src);assert.equal(phone.props.aspectRatio,2);
  assert.equal(phone.props.constraintSize.maxHeight,520);card.appIsWide=true;
  assert.equal(render().props.constraintSize.maxWidth,525);
  block.width=20;block.height=18;const small=render();assert.equal(small.props.width,20);assert.equal(small.props.height,18);
  block.src='https://external.test/pic.png';assert.equal(render(),undefined);
});
