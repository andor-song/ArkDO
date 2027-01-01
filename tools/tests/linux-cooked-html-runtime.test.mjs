import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture, lower, method, readEts } from './helpers/arkui-vm.mjs';

const f = uiFixture({ AppConstants: { BASE_URL: 'https://linux.do' }, url: { URL: { parseURL: address => new URL(address) } } });
f.load('services/content/WebAddress');
f.load('services/credit/RedEnvelopeLink');
for (const name of ['html/HtmlLexer', 'html/HtmlAttrs', 'RichContentTypes', 'HtmlContentUtils', 'InlineHtmlParser', 'CookedHtmlParser']) {
  f.load(`services/content/${name}`);
}
const parse = html => f.run(`CookedHtmlParser.parse(${JSON.stringify(html)})`);
const inline = html => f.run(`parseInlines(${JSON.stringify(html)})`);

const communityEnvelope = 'https://hb.unsnow.org/hb/' + 'a'.repeat(32);

test('a community envelope embed makes its public fallback link tappable without loading the iframe', () => {
  const [before, card, after] = parse('<div><p>口令说明</p>' +
    '<iframe src="https://embed.example/view/example?theme=light">' +
    `<a href="${communityEnvelope}">红包卡片：点击查看剩余份数和领取状态</a></iframe>` +
    '<p>正文继续</p></div>');
  assert.equal(before.inlines[0].text, '口令说明');
  assert.equal(card.type, 'onebox');
  assert.equal(card.href, communityEnvelope);
  assert.equal(card.domain, 'hb.unsnow.org');
  assert.match(card.title, /积分红包/);
  assert.equal(card.src, undefined);
  assert.equal(card.thumbnailUrl, undefined);
  assert.equal(after.inlines[0].text, '正文继续');
});

test('the forum embed and its adjacent linked picture become a single tappable community envelope', () => {
  const picture = `<p><a href="${communityEnvelope}"><picture><source srcset="https://cdn.example/card.webp">` +
    '<img src="https://cdn.example/card.png" alt="红包卡片：点击查看剩余份数和领取状态"></picture></a></p>';
  const frame = '<iframe src="https://linux.do/embed/test?theme=light"></iframe>';
  const blocks = parse('<p>口令说明</p>' + frame + '\n' + picture + '<p>正文继续</p>');
  assert.deepEqual(Array.from(blocks, b => b.type), ['paragraph', 'onebox', 'paragraph']);
  assert.equal(blocks[1].href, communityEnvelope);
  assert.equal(blocks[1].thumbnailUrl, undefined);
  assert.equal(parse(picture)[0].href, communityEnvelope);
  const unrelated = parse(frame.replace('linux.do', 'video.example') + picture);
  assert.deepEqual(Array.from(unrelated, b => b.href), ['https://video.example/embed/test?theme=light', communityEnvelope]);
  const ordinaryImage = parse(frame + picture.replace('href="' + communityEnvelope, 'href="https://other.example/photo'));
  assert.deepEqual(Array.from(ordinaryImage, b => b.type), ['onebox', 'image']);
  assert.equal(ordinaryImage[0].href, 'https://linux.do/embed/test?theme=light');
  const [before, concealed] = parse(frame + `<div class="spoiler">${picture}</div>`);
  assert.equal(before.href, 'https://linux.do/embed/test?theme=light');
  assert.equal(concealed.type, 'spoiler');
  assert.equal(concealed.blocks[0].href, communityEnvelope);
});

test('only an exact HTTPS public share address is recovered from a community envelope embed', () => {
  const direct = `<iframe src="${communityEnvelope}"></iframe>`;
  assert.equal(parse(direct)[0].href, communityEnvelope);
  const [concealed] = parse(`<div class="spoiler">${direct}</div>`);
  assert.equal(concealed.type, 'spoiler');
  assert.equal(concealed.blocks[0].href, communityEnvelope);
  for (const href of [
    communityEnvelope.replace('https:', 'http:'),
    communityEnvelope.replace('hb.unsnow.org', 'hb.unsnow.org.example.com'),
    communityEnvelope.replace('hb.unsnow.org', 'hb.unsnow.org@other.example'),
    communityEnvelope.replace('https://', '//'),
    communityEnvelope + '?next=https://other.example',
    communityEnvelope + '/claim',
    'https://hb.unsnow.org/'
  ]) {
    const [frame] = parse(`<iframe src="${href}"><a href="${href}">other</a></iframe>`);
    assert.equal(frame.type, 'unsupported');
    assert.equal(frame.href, undefined);
  }
});

test('a frame becomes a native card showing the resolved host, with navigation only on tap', () => {
  const [card] = parse('<aside class="onebox"><iframe title="原声 &amp; 现场" src="//Video.Example/embed/abc?a=1&amp;b=2">' +
    '<a href="https://other.example"><img src="https://other.example/tracker"></a></iframe></aside>');
  assert.deepEqual({ ...card }, { type: 'onebox', domain: 'video.example', title: '原声 & 现场',
    href: 'https://Video.Example/embed/abc?a=1&b=2' });
  const source = readEts('views/components/PostRichContent');
  const ui = uiFixture({ Log: { i() {} }, LOG_TAG: '' });
  ui.context.Span = ui.component('Span');
  const methods = ['OneboxBlock', 'hasOneboxHeader', 'openTrackedLink', 'openLink', 'safeLinkLabel'];
  const code = methods.map(name => method(source, name)).join('\n').replace(/\bText\(\)\s*\{/g, 'Column() {');
  const view = ui.run('new class Card { ' + lower(code) + ' }()');
  const opened = [], tracked = [];
  Object.assign(view, { linkClicksOf: () => 0, ClicksBadgeTag() {}, onOpenLink: href => opened.push(href),
    onTrackLink: href => tracked.push(href) });
  view.OneboxBlock(card, 0);
  assert.deepEqual(opened, []);
  assert.deepEqual(tracked, []);
  assert.ok(ui.nodes.some(node => node.args.includes(card.domain)));
  assert.ok(ui.nodes.some(node => node.args.includes(card.title)));
  ui.nodes.find(node => node.props.onClick).props.onClick();
  assert.deepEqual(opened, [card.href]);
  assert.deepEqual(tracked, [card.href]);
});

test('paragraphs and lists keep embedded cards and their surrounding content in document order', () => {
  const frame = '<iframe src="/t/42"></iframe>';
  const blocks = parse('<p>前文' + frame + '后文<iframe src="https://video.example/embed/abc"></iframe></p>');
  assert.deepEqual(Array.from(blocks, b => b.inlines?.[0].text ?? b.href),
    ['前文', 'https://linux.do/t/42', '后文', 'https://video.example/embed/abc']);
  assert.equal(blocks[1].title, '打开嵌入内容');
  assert.equal(parse('<ul><li>' + frame + '</li></ul>')[0].items[0].blocks[0].href, blocks[1].href);
});

test('frame titles and links inside block and inline spoilers are revealed only with their parent', () => {
  const frame = '<iframe title="谜底" src="https://video.example/embed/abc"></iframe>';
  for (const html of ['<div class="spoiler">' + frame + '</div>', '<p><span class="spoiled">' + frame + '</span></p>',
    '<p class="spoiler">' + frame + '</p>', frame.replace('<iframe ', '<iframe class="spoiler" ')]) {
    const blocks = parse(html);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'spoiler');
    assert.equal(blocks[0].blocks[0].title, '谜底');
    assert.equal(blocks[0].blocks[0].href, 'https://video.example/embed/abc');
  }
});

test('invalid or missing frame URLs cannot expose arbitrary fallback markup or navigation', () => {
  const [incomplete] = parse('<iframe src="https://video.example"><img src="https://fallback.example/x">');
  assert.deepEqual({ ...incomplete }, { type: 'unsupported', unsupportedKind: '嵌入内容' });
  for (const src of ['', 'javascript:alert(1)', 'file:///a', 'data:text/html,hello', 'upload://x', '///bad.example',
    'https://linux.do@other.example/', 'https://bad.example:65536/', 'https://bad.example/a&#10;b', '/\\bad.example']) {
    const blocks = parse('<p><iframe data-src="https://other.example" src="' + src + '">' +
      '<a href="https://fallback.example"><img src="https://fallback.example/x">隐藏内容</a></iframe></p>');
    assert.equal(blocks.length, 1, src);
    assert.deepEqual({ ...blocks[0] }, { type: 'unsupported', unsupportedKind: '嵌入内容' }, src);
  }
});

test('a wrapper preserves paragraphs and media around multiple tables in document order', () => {
  const table = value => `<table><tr><td>${value}</td></tr></table>`;
  const blocks = parse(`<div><p>before</p>${table('one')}<p>middle</p><audio src="/a.mp3"></audio>` +
    `<div class="md-table">${table('two')}</div><p>after</p></div>`);
  assert.deepEqual(Array.from(blocks, b => b.type), ['paragraph', 'table', 'paragraph', 'audio', 'table', 'paragraph']);
  assert.deepEqual(Array.from(blocks, b => b.inlines?.[0].text ?? b.tableRows?.[0].cells[0].inlines[0].text ?? b.src),
    ['before', 'one', 'middle', 'https://linux.do/a.mp3', 'two', 'after']);
});

test('wrapped paragraphs keep their break and a lightbox keeps the full-size link, not its metadata', () => {
  const [text, picture] = parse('<div><p>first</p><p>second</p><div class="lightbox-wrapper">' +
    '<a class="lightbox" href="/full.png"><img src="/small.png"><div class="meta">filename</div></a></div></div>');
  assert.equal(text.inlines.map(t => t.text).join(''), 'first\nsecond');
  assert.equal(picture.href, 'https://linux.do/full.png');
  assert.equal(picture.src, 'https://linux.do/small.png');
});

test('a table inside a wrapped spoiler is not lifted out of its concealment', () => {
  const blocks = parse('<div><p>visible</p><div class="spoiler"><table><tr><td>hidden</td></tr></table></div></div>');
  assert.deepEqual(Array.from(blocks, b => b.type), ['paragraph', 'spoiler']);
  assert.equal(blocks[1].blocks[0].type, 'table');
});

test('numeric references support non-BMP characters and decoded entities are not reinterpreted', () => {
  const [line] = inline('&#x1F600; / &#128512; / &amp;lt; / &#0; / &#x110000; / &#xD800;');
  assert.equal(line.text, '😀 / 😀 / &lt; / � / � / �');
});

test('fenced code retains indentation, trailing newlines and literal escaped markup', () => {
  const [block] = parse('<pre><code class="language-js">  &amp;lt;tag&amp;gt;\n\tfoo()  \n</code></pre>');
  assert.equal(block.language, 'js');
  assert.equal(block.text, '  &lt;tag&gt;\n\tfoo()  \n');
});

test('inline code preserves significant spaces and consecutive breaks keep the blank line', () => {
  const nodes = inline('a <code> x  y </code><br>\n<br>b');
  assert.deepEqual(Array.from(nodes, token => token.text), ['a ', ' x  y ', '\n', '\n', 'b']);
});

test('link attributes are read from their own field, not a prefixed name or a quoted value', () => {
  const [fromData] = inline('<a data-href="/shadow" href="/real">link</a>');
  const [fromTitle] = inline(`<a title='contains href="/shadow"' href=/real>link</a>`);
  assert.equal(fromData.href, 'https://linux.do/real');
  assert.equal(fromTitle.href, 'https://linux.do/real');
});

test('inline spoilers keep their images and math concealed while ordinary images stay full size', () => {
  const html = '<span class="spoiler"><img width="640" src="/secret.png"><span class="math">x^2</span></span>';
  for (const wrapped of [html, `<p>${html}</p>`, `<p>${html}<img width="640" src="/public.png"></p>`]) {
    const blocks = parse(wrapped);
    assert.equal(blocks.some(block => block.src?.endsWith('/secret.png')), false);
    const concealed = Array.from(blocks).flatMap(block => Array.from(block.inlines ?? [])).filter(token => token.spoiler === true);
    assert.deepEqual(concealed.map(token => token.type), ['image', 'math']);
    if (wrapped.includes('public.png')) assert.equal(blocks.at(-1).src, 'https://linux.do/public.png');
  }
});

test('table headings and callout titles mask spoilers through the same inline renderer as body text', () => {
  const source = readEts('views/components/PostRichContent');
  const f = uiFixture({ TABLE_COL_WIDTH: 160, RichInlineType: { LINE_BREAK: 'line_break', IMAGE: 'image', MATH: 'math' },
    SPOILER_REDACT_CHAR: '░', FlexDirection: { Row: 0 }, ItemAlign: { Stretch: 0 }, ScrollDirection: { Horizontal: 0 } });
  for (const name of ['Span', 'ImageSpan', 'Flex']) f.context[name] = f.component(name);
  for (const name of ['TextAlign', 'CopyOptions', 'ImageSpanAlignment', 'FontStyle']) f.context[name] = {};
  const methods = ['TableBlock', 'safeTableRows', 'tableTotalWidth', 'InlineToken', 'CalloutTitleToken'];
  if (source.includes('private tableCellText(')) methods.push('tableCellText');
  const card = f.run(`new class Card { ${lower(methods.map(name => method(source, name)).join('\n').replace(/\bText\(\)\s*\{/g, 'Column() {'))} }()`);
  let revealed = false;
  Object.assign(card, { isSpoilerRevealed: () => revealed, toggleSpoiler: () => { revealed = true; }, redactChars: value => '░'.repeat(value.length),
    readingBodyFontSize: 16, inlineKey: () => 'key' });
  const token = { type: 'text', text: 'hidden', spoiler: true };
  for (const render of [() => card.TableBlock({ tableRows: [{ header: true, cells: [{ header: true, inlines: [token] }] }] }, 0, 'b0'),
    () => card.CalloutTitleToken(token, 'b1', 'red')]) {
    f.nodes.length = 0;
    revealed = false;
    render();
    assert.equal(f.nodes.some(node => node.args.includes('hidden')), false);
    const mask = f.nodes.find(node => node.args.includes('░░░░░░'));
    assert.equal(typeof mask?.props.onClick, 'function');
    mask.props.onClick();
    assert.equal(revealed, true);
  }
});

// Synthetic paths only. Do not record live envelope identifiers in fixtures.
const lafiShare = 'https://hb.lafi.sh/Abc.def%2B12/' + 'x'.repeat(160) + '3%3D=';
const pictureOnly = (href, alt = '红包卡片') => `<a href="${href}"><picture>` +
  `<source srcset="/preview.webp" type="image/webp"><img alt="${alt}"></picture></a>`;

test('linked picture without img src is actionable at top level, inside a paragraph and beside text', () => {
  for (const href of [lafiShare, communityEnvelope]) {
    const picture = pictureOnly(href);
    for (const html of [picture, `<p>${picture}</p>`, `<div>${picture}</div>`, `\n${picture}\n`]) {
      const cards = parse(html);
      assert.equal(cards.length, 1);
      assert.equal(cards[0].type, 'onebox');
      assert.equal(cards[0].href, href);
      assert.equal(cards[0].domain, new URL(href).hostname);
      assert.equal(cards[0].title, '积分红包 · 打开红包');
      assert.equal(cards[0].thumbnailUrl, undefined);
    }
    const adjacent = parse(`前文${picture}后文`);
    assert.deepEqual(Array.from(adjacent, block => block.type), ['paragraph', 'onebox', 'paragraph']);
    assert.equal(adjacent[0].inlines[0].text, '前文');
    assert.equal(adjacent[2].inlines[0].text, '后文');
    const [hidden] = parse(`<div class="spoiler">${picture}</div>`);
    assert.equal(hidden.type, 'spoiler');
    assert.equal(hidden.blocks[0].href, href);
  }
});

test('a share picture never authorizes arbitrary URLs, previews, unlabelled Lafi links or frames', () => {
  for (const href of [lafiShare.replace('https:', 'http:'), lafiShare.replace('sh/', 'sh.example/'),
    lafiShare.replace('sh/', 'sh@other.example/'), lafiShare + '?next=bad', lafiShare + '#x', lafiShare + '/claim',
    'https://hb.lafi.sh/', 'https://hb.lafi.sh/api/claim', 'https://hb.lafi.sh/../claim',
    'https://elsewhere.example/a/b', 'javascript:alert(1)']) {
    assert.ok(!parse(pictureOnly(href)).some(block => block.type === 'onebox'));
  }
  for (const html of [pictureOnly(lafiShare, '普通图片'), `<iframe src="${lafiShare}"></iframe>`,
    pictureOnly(lafiShare).replace('<a ', '<a class="spoiler" '), pictureOnly(lafiShare).replace('href=', 'data-href='),
    pictureOnly(lafiShare).replace('<picture>', '<picture class="spoiler">'),
    pictureOnly(lafiShare).replace('<img ', '<img class="spoiled" '),
    pictureOnly(lafiShare).replace('alt=', 'data-alt=')]) {
    assert.ok(!parse(html).some(block => block.type === 'onebox'));
  }
});
