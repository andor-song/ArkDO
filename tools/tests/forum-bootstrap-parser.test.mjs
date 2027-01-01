import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Synthetic literals derived from MessageBusScriptTemplate's field contract,
// not captured forum HTML. Type erasure runs the entire real native parser;
// no production logic or dependencies are mocked.
let loaded;
async function parse(html) {
  if (!loaded) {
    let source;
    try {
      source = readFileSync(new URL('../../entry/src/main/ets/services/message/ForumBootstrapParser.ets', import.meta.url), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') assert.fail('Missing native implementation: ForumBootstrapParser.ets');
      throw error;
    }
    loaded = import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source, { mode: 'strip' })).toString('base64')}`);
  }
  return (await loaded).parseForumBootstrap(html);
}

const preload = '<div id="data-preloaded">{"siteSettings":{"long_polling_base_url":"/bus/"},"currentUser":{"id":42}}</div>';
const expected = { userId: 42, pollingBase: '/bus/', sharedSessionKey: '' };
const plain = raw => `<div id="data-preloaded">${raw}</div>`;
const attribute = raw => `<div id="data-preloaded" data-preloaded='${raw}'></div>`;
const script = raw => `<script id="data-preloaded" type="application/json">${raw}</script>`;

test('extracts the complete contract from active HTML without URL or token normalization', async () => {
  const html = '<!DOCTYPE html><html><head><meta content="  exact&#9;&amp;lt;密钥  " name="shared_session_key"></head><body>' +
    '<section hidden id="data-preloaded" data-preloaded=\'{"siteSettings":{"long_polling_base_url":"https://poll.example.test/sub?x=1&amp;y=2"},"currentUser":{"id":42}}\'></section>' +
    '</body></html>';
  assert.deepEqual(await parse(html), {
    userId: 42, pollingBase: 'https://poll.example.test/sub?x=1&y=2', sharedSessionKey: '  exact\t&lt;密钥  '
  });
});

test('accepts independently stringified siteSettings and currentUser', async () => {
  assert.deepEqual(await parse(plain(String.raw`{"siteSettings":"{\"long_polling_base_url\":\"/nested/\"}","currentUser":"{\"id\":77}"}`)),
    { userId: 77, pollingBase: '/nested/', sharedSessionKey: '' });
  assert.deepEqual(await parse(plain(String.raw`{"siteSettings":{"long_polling_base_url":"/object/"},"currentUser":"{\"id\":78}"}`)),
    { userId: 78, pollingBase: '/object/', sharedSessionKey: '' });
  assert.deepEqual(await parse(plain(String.raw`{"siteSettings":"{\"long_polling_base_url\":\"/string/\"}","currentUser":{"id":79}}`)),
    { userId: 79, pollingBase: '/string/', sharedSessionKey: '' });
});

for (const [name, raw, userId] of [
  ['absent settings and user', '{}', 0],
  ['absent currentUser', '{"siteSettings":{}}', 0],
  ['null user', '{"currentUser":null}', 0],
  ['stringified null user', '{"currentUser":"null"}', 0],
  ['absent polling base', '{"siteSettings":{},"currentUser":{"id":42}}', 42],
  ['empty polling base', '{"siteSettings":{"long_polling_base_url":""}}', 0]
]) {
  test(`uses the forum default for ${name}`, async () => {
    assert.deepEqual(await parse(plain(raw)), { userId, pollingBase: '/', sharedSessionKey: '' });
  });
}

test('reads only the top-level siteSettings property, never arbitrary content or user fields', async () => {
  const html = plain('{"siteSettings":{"nested":{"long_polling_base_url":"/bad-a/"}},' +
    '"currentUser":{"id":42,"long_polling_base_url":"/bad-b/"},' +
    '"topic":{"siteSettings":{"long_polling_base_url":"/bad-c/"}},' +
    '"payload":"{\\"long_polling_base_url\\":\\"/bad-d/\\"}"}');
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('returns an untrusted polling string exactly, leaving dispatch validation to the caller', async () => {
  assert.deepEqual(await parse(plain(String.raw`{"siteSettings":{"long_polling_base_url":" javascript:untrusted\r\n "}}`)),
    { userId: 0, pollingBase: ' javascript:untrusted\r\n ', sharedSessionKey: '' });
});

test('keeps a decoded meta token exact rather than trimming or sanitizing it', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key content="  a&#10;b&#13;c&#9;&quot;&amp;  ">' + preload),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: '  a\nb\rc\t"&  ' });
});

test('accepts the largest safe positive user id without rounding it', async () => {
  assert.deepEqual(await parse(plain('{"currentUser":{"id":9007199254740991}}')),
    { userId: 9007199254740991, pollingBase: '/', sharedSessionKey: '' });
});

for (const [name, raw] of [
  ['array root', '[]'], ['null root', 'null'], ['string root', '"{}"'], ['number root', '42'],
  ['invalid JSON', '{broken}'], ['truncated JSON', '{"currentUser":'], ['trailing JSON', '{}{}'],
  ['empty JSON', ''], ['array settings', '{"siteSettings":[]}'], ['null settings', '{"siteSettings":null}'],
  ['boolean settings', '{"siteSettings":false}'], ['number settings', '{"siteSettings":1}'],
  ['invalid settings JSON', '{"siteSettings":"broken"}'], ['stringified settings array', '{"siteSettings":"[]"}'],
  ['double-stringified settings', String.raw`{"siteSettings":"\"{}\""}`],
  ['numeric polling base', '{"siteSettings":{"long_polling_base_url":1}}'],
  ['null polling base', '{"siteSettings":{"long_polling_base_url":null}}'],
  ['array polling base', '{"siteSettings":{"long_polling_base_url":[]}}'],
  ['array user', '{"currentUser":[]}'], ['number user', '{"currentUser":42}'],
  ['boolean user', '{"currentUser":false}'], ['missing user id', '{"currentUser":{}}'],
  ['invalid user JSON', '{"currentUser":"broken"}'], ['stringified user array', '{"currentUser":"[]"}'],
  ['stringified scalar user', '{"currentUser":"42"}'], ['string id', '{"currentUser":{"id":"42"}}'],
  ['null id', '{"currentUser":{"id":null}}'], ['boolean id', '{"currentUser":{"id":true}}'],
  ['zero id', '{"currentUser":{"id":0}}'], ['negative id', '{"currentUser":{"id":-1}}'],
  ['fractional id', '{"currentUser":{"id":1.5}}'], ['unsafe id', '{"currentUser":{"id":9007199254740992}}'],
  ['overflowing id', '{"currentUser":{"id":1e309}}'],
  ['duplicate root field', '{"currentUser":null,"currentUser":{"id":42}}'],
  ['escaped duplicate root field', String.raw`{"currentUser":null,"current\u0055ser":{"id":42}}`],
  ['duplicate polling field', '{"siteSettings":{"long_polling_base_url":"/a/","long_polling_base_url":"/b/"}}'],
  ['duplicate stringified user id', String.raw`{"currentUser":"{\"id\":41,\"id\":42}"}`]
]) {
  test(`fails closed for ${name}`, async () => {
    assert.equal(await parse(plain(raw)), undefined);
  });
}

test('does not inherit configuration or user id from a JSON __proto__ property', async () => {
  assert.deepEqual(await parse(plain('{"__proto__":{"siteSettings":{"long_polling_base_url":"/bad/"},"currentUser":{"id":99}}}')),
    { userId: 0, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse(plain('{"currentUser":{"__proto__":{"id":42}}}')), undefined);
});

for (const tag of ['div', 'span', 'article', 'pre', 'custom-element']) {
  test(`reads plain text and attribute JSON on an active ${tag} element`, async () => {
    assert.deepEqual(await parse(`<${tag} id=data-preloaded>{"currentUser":{"id":42}}</${tag}>`),
      { userId: 42, pollingBase: '/', sharedSessionKey: '' });
    assert.deepEqual(await parse(`<${tag} data-preloaded='{"currentUser":{"id":42}}' id=data-preloaded> \n </${tag}>`),
      { userId: 42, pollingBase: '/', sharedSessionKey: '' });
  });
}

test('accepts attribute JSON on a void element without looking for a close tag', async () => {
  assert.deepEqual(await parse('<meta id=data-preloaded data-preloaded="&#123;&#125;">'),
    { userId: 0, pollingBase: '/', sharedSessionKey: '' });
});

test('handles quoted greater-than signs, mixed-case names and ASCII attribute separators', async () => {
  assert.deepEqual(await parse('<DIV title=\'quoted > id="wrong" <span>\'\tID \n=\f"data-preloaded"\rDATA-PRELOADED = \'{"currentUser":{"id":42}}\'></DIV>'),
    { userId: 42, pollingBase: '/', sharedSessionKey: '' });
  assert.deepEqual(await parse('<meta NAME=shared_session_key content="a > b">' + preload),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: 'a > b' });
});

test('does not invent target attributes at Unicode whitespace or inside quoted attributes', async () => {
  for (const html of [
    '<div data-x\u00a0id="data-preloaded">{}</div>',
    '<div id=data-preloaded\u00a0other>{}</div>',
    '<div id="DATA-PRELOADED">{}</div>',
    '<div data-id="data-preloaded">{}</div>',
    '<div title=\'id="data-preloaded" data-preloaded="{}"\'></div>'
  ]) assert.equal(await parse(html), undefined);
  assert.deepEqual(await parse('<meta data-x\u00a0name="shared_session_key" content=bad>' + preload), expected);
  assert.deepEqual(await parse('<meta name=shared_session_key\u00a0other content=bad>' + preload), expected);
});

test('decodes attribute JSON, ids and meta names once, including supplementary numeric entities', async () => {
  const html = '<META NAME="shared_session_&#107;ey" content="&#x1F680; &#128512; &amp;lt; &#38;quot;">' +
    '<div id="data&#45;preloaded" data-preloaded="{&quot;siteSettings&quot;:{&quot;long_polling_base_url&quot;:&quot;/&amp;lt;/&quot;},&quot;currentUser&quot;:{&quot;id&quot;:42}}"></div>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/&lt;/', sharedSessionKey: '🚀 😀 &lt; &quot;' });
});

test('decodes ordinary text exactly once without reparsing decoded markup', async () => {
  assert.deepEqual(await parse(plain('{&quot;siteSettings&quot;:{&quot;long_polling_base_url&quot;:&quot;/&amp;lt;&lt;i&gt;/&quot;}}')),
    { userId: 0, pollingBase: '/&lt;<i>/', sharedSessionKey: '' });
  assert.equal(await parse(attribute('{&amp;quot;currentUser&amp;quot;:{&amp;quot;id&amp;quot;:42}}')), undefined);
  assert.equal(await parse(plain('{&amp;quot;currentUser&amp;quot;:{&amp;quot;id&amp;quot;:42}}')), undefined);
});

test('accepts only explicit application/json script targets and does not entity-decode their raw text', async () => {
  assert.deepEqual(await parse(script('{"siteSettings":{"long_polling_base_url":"/&amp;/"},"currentUser":{"id":42}}')),
    { userId: 42, pollingBase: '/&amp;/', sharedSessionKey: '' });
  assert.deepEqual(await parse('<SCRIPT TYPE=" \tAPPLICATION/JSON\r\n" ID=data-preloaded>{"currentUser":{"id":42}}</SCRIPT>'),
    { userId: 42, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse(script('{&quot;currentUser&quot;:{&quot;id&quot;:42}}')), undefined);
});

for (const attrs of ['', 'type=""', 'type=module', 'type=text/javascript', 'type=text/plain', 'type=application/ld+json', 'type="\u00a0application/json"']) {
  test(`ignores script targets without the explicit JSON type (${attrs || 'absent'})`, async () => {
    const decoy = `<script id=data-preloaded ${attrs}>{"currentUser":{"id":99}}</script>`;
    assert.equal(await parse(decoy), undefined);
    assert.deepEqual(await parse(decoy + preload), expected);
  });
}

for (const [name, wrapped] of [
  ['comment', `<!--${preload}-->`],
  ['executable script', `<script>const x = '${preload}';</script>`],
  ['JSON script without target id', `<script type=application/json>${preload}</script>`],
  ['style', `<style>p:after { content:'${preload}'; }</style>`],
  ['nested templates', `<template><template>${preload}</template></template>`],
  ['noscript', `<noscript>${preload}</noscript>`],
  ['iframe', `<iframe>${preload}</iframe>`],
  ['textarea', `<textarea>${preload}</textarea>`],
  ['title', `<title>${preload}</title>`],
  ['xmp', `<xmp>${preload}</xmp>`],
  ['noembed', `<noembed>${preload}</noembed>`],
  ['noframes', `<noframes>${preload}</noframes>`],
  ['inert attribute', `<section inert>${preload}</section>`],
  ['foreign SVG', `<svg><foreignObject>${preload}</foreignObject></svg>`],
  ['foreign MathML', `<math><mtext>${preload}</mtext></math>`]
]) {
  test(`never promotes preload decoys in ${name}`, async () => {
    assert.equal(await parse(wrapped), undefined);
    assert.deepEqual(await parse(wrapped + preload), expected);
  });
}

test('ignores inert elements even when the container itself has the target id', async () => {
  for (const tag of ['template', 'noscript', 'iframe', 'textarea', 'title', 'style', 'svg', 'math']) {
    assert.equal(await parse(`<${tag} id=data-preloaded data-preloaded='{}'>{}</${tag}>`), undefined);
  }
  assert.equal(await parse('<div inert id=data-preloaded>{}</div>'), undefined);
});

test('never reads shared session tokens from inert, foreign, or non-meta content', async () => {
  const meta = '<meta name=shared_session_key content=decoy>';
  const decoys = '<!--' + meta + '--><script>' + meta + '</script><style>' + meta + '</style>' +
    '<template>' + meta + '</template><noscript>' + meta + '</noscript><iframe>' + meta + '</iframe>' +
    '<textarea>' + meta + '</textarea><title>' + meta + '</title><svg>' + meta + '</svg><math>' + meta + '</math>' +
    '<section inert>' + meta + '</section><div name=shared_session_key content=decoy></div>';
  assert.deepEqual(await parse(decoys + preload), expected);
  assert.deepEqual(await parse(decoys + preload + '<meta name=shared_session_key content=real>'),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: 'real' });
});

test('defaults absent meta content but matches the meta name exactly', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key>' + preload), expected);
  assert.deepEqual(await parse('<meta name=SHARED_SESSION_KEY content=bad><meta name=shared_session_key_extra content=bad>' + preload), expected);
});

test('does not promote script double-escaped data after its first apparent closing tag', async () => {
  for (const html of [
    '<script><!--<script></script>' + preload + '<!--</script>-->',
    '<script><!--<script></script>' + preload,
    '<SCRIPT><!--<ScRiPt/ ></sCrIpT>' + preload + '<!--</SCRIPT>-->',
    '<script><!--<script\f></script>' + preload + '</script>'
  ]) assert.equal(await parse(html), undefined);
});

test('allows ordinary escaped scripts that never enter the double-escaped state', async () => {
  assert.deepEqual(await parse('<script><!--const x="<scripture>";--></script>' + preload), expected);
  assert.deepEqual(await parse('<script>if (a < b) { "</div>"; }</script>' + preload), expected);
});

for (const [name, html] of [
  ['two text preloads', preload + preload],
  ['mixed text and JSON script preloads', preload + script('{}')],
  ['two meta tokens', '<meta name=shared_session_key content=a>' + preload + '<meta name=shared_session_key content=a>'],
  ['duplicate id with target first', '<div id=data-preloaded ID=other>{}</div>'],
  ['duplicate id with target last', '<div id=other ID=data-preloaded>{}</div>'],
  ['duplicate payload attribute', '<div id=data-preloaded data-preloaded="{}" DATA-PRELOADED="{}"></div>'],
  ['duplicate script type', '<script id=data-preloaded type=application/json TYPE=text/javascript>{}</script>'],
  ['duplicate meta name', '<meta name=other NAME=shared_session_key content=bad>' + preload],
  ['duplicate meta content', '<meta name=shared_session_key content=a CONTENT=b>' + preload],
  ['both attribute and text payloads', '<div id=data-preloaded data-preloaded="{}">{}</div>'],
  ['empty attribute payload', '<div id=data-preloaded data-preloaded=""></div>'],
  ['nested markup in targeted text', '<div id=data-preloaded><span>{}</span></div>'],
  ['comment embedded in targeted text', '<div id=data-preloaded>{<!--split-->}</div>'],
  ['empty document', ''], ['plain text document', 'not configuration'],
  ['truncated target', '<div id=data-preloaded>{}'],
  ['truncated trailing attribute', preload + '<div title="unfinished>'],
  ['truncated trailing comment', preload + '<!--unfinished'],
  ['truncated trailing script', preload + '<script>unfinished'],
  ['mismatched full HTML', '<main>' + preload + '</section>'],
  ['unmatched trailing close', preload + '</missing>'],
  ['self-closing nonvoid HTML', '<div id=data-preloaded data-preloaded="{}"/>'],
  ['plaintext remainder', '<plaintext>' + preload + '</plaintext>'],
  ['plaintext after valid target', preload + '<plaintext>rest'],
  ['invalid attribute syntax', '<div id=data-preloaded =broken>{}</div>'],
  ['embedded NUL', preload + '\0'],
  ['unsupported ambiguous character reference', '<meta name=shared_session_key content="&NotEqualTilde;">' + preload],
  ['invalid numeric character reference', '<meta name=shared_session_key content="&#xD800;">' + preload]
]) {
  test(`rejects ${name} without returning partial configuration`, async () => {
    assert.equal(await parse(html), undefined);
  });
}

test('does not manufacture targets from HTML select insertion-mode text', async () => {
  assert.equal(await parse('<select>' + preload + '</select>'), undefined);
});

for (const [name, html] of [
  ['frameset-discarded markup', '<frameset>' + preload + '</frameset>'],
  ['nested form start tag', '<form id=outer><form id=data-preloaded data-preloaded="{}"></form></form>'],
  ['nested html start tag', '<html id=outer><html id=data-preloaded data-preloaded="{}"></html></html>'],
  ['repeated body start tag', '<body id=outer></body><body id=data-preloaded data-preloaded="{}"></body>'],
  ['repeated head start tag', '<head id=outer></head><head id=data-preloaded data-preloaded="{}"></head>']
]) {
  test(`fails closed instead of selecting a browser-ignored ${name}`, async () => {
    assert.equal(await parse(html), undefined);
  });
}

const reviewActive = '<div id=data-preloaded>{"siteSettings":{"long_polling_base_url":"/bus/"},"currentUser":{"id":42}}</div>';

test('F2 rejects the literal --!> comment that hides the first of two active preloads', async () => {
  assert.equal(await parse('<!--x--!>' + reviewActive + '<!-- -->' + reviewActive), undefined);
});

test('F2 rejects the literal <!--> comment that hides the first of two active preloads', async () => {
  assert.equal(await parse('<!-->' + reviewActive + '<!-- -->' + reviewActive), undefined);
});

test('F2 rejects an abrupt empty dash comment before duplicate active preloads', async () => {
  assert.equal(await parse('<!--->' + reviewActive + '<!-- -->' + reviewActive), undefined);
});

test('F2 keeps an ordinary comment inert before one active preload', async () => {
  assert.deepEqual(await parse('<!--' + reviewActive + '-->' + reviewActive), expected);
});

test('F2 accepts ordinary comment text without an alternate effective ending', async () => {
  assert.deepEqual(await parse('<!--x--!not-an-end-->' + reviewActive), expected);
});

test('F2 still counts ordinary comments against the existing HTML token budget', async () => {
  assert.deepEqual(await parse('<!-- -->'.repeat(19998) + reviewActive), expected);
  assert.equal(await parse('<!-- -->'.repeat(19999) + reviewActive), undefined);
});

test('F3 normalizes the literal review CRLF meta token to LF', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key content="a\r\nb">' + reviewActive),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: 'a\nb' });
});

test('F3 normalizes a literal lone CR meta token to LF', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key content="a\rb">' + reviewActive),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: 'a\nb' });
});

test('F3 preserves decimal and hexadecimal entity CR after input preprocessing', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key content="a&#13;b&#xD;c">' + reviewActive),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: 'a\rb\rc' });
});

test('F3 preprocesses literal newlines before entities without trimming the meta token', async () => {
  assert.deepEqual(await parse('<meta name=shared_session_key content=" \ra\r\nb&#13;c\nd&#10;\t ">' + reviewActive),
    { userId: 42, pollingBase: '/bus/', sharedSessionKey: ' \na\nb\rc\nd\n\t ' });
});

test('F3 enforces the original UTF-8 size before CRLF contraction', async () => {
  const budget = 5 * 1024 * 1024;
  const paddingBytes = budget - reviewActive.length;
  const exact = '\r\n'.repeat(Math.floor(paddingBytes / 2)) + (paddingBytes % 2 ? '\r' : '') + reviewActive;
  assert.equal(Buffer.byteLength(exact, 'utf8'), budget);
  assert.deepEqual(await parse(exact), expected);
  assert.equal(await parse('\r' + exact), undefined);
});

test('F1 rejects the literal standalone td attribute-only phantom target', async () => {
  assert.equal(await parse('<td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td>'), undefined);
});

test('F1 rejects the literal head attribute-only phantom target after visible text', async () => {
  assert.equal(await parse('visible<head id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></head>'), undefined);
});

for (const tag of ['caption', 'colgroup', 'tbody', 'thead', 'tfoot', 'tr', 'th', 'col']) {
  test(`F1 rejects standalone table-only ${tag} attribute targets`, async () => {
    const close = tag === 'col' ? '' : `</${tag}>`;
    assert.equal(await parse(`<${tag} id=data-preloaded data-preloaded='{"currentUser":{"id":42}}'>${close}`), undefined);
  });
}

for (const [name, html] of [
  ['cell under div', '<div><td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td></div>'],
  ['table section under div', '<div><tbody id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></tbody></div>'],
  ['cell directly under table', '<table><td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td></table>'],
  ['cell behind a nonstructural row child', '<table><tbody><tr><div><td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td></div></tr></tbody></table>']
]) {
  test(`F1 fails closed on unsupported table context: ${name}`, async () => {
    assert.equal(await parse(html), undefined);
  });
}

for (const [name, html] of [
  ['html after visible text', 'visible<html id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></html>'],
  ['body after visible text', 'visible<body id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></body>'],
  ['head after visible text inside html', '<html>visible<head id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></head></html>']
]) {
  test(`F1 rejects document start tags after non-whitespace text: ${name}`, async () => {
    assert.equal(await parse(html), undefined);
  });
}

test('F1 still accepts ASCII whitespace before an active head attribute target', async () => {
  assert.deepEqual(await parse(' \t\r\n\f<head id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></head>'),
    { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1 still accepts visible text before ordinary active markup', async () => {
  assert.deepEqual(await parse('visible' + preload), expected);
});

test('F1 accepts a cell attribute target in an explicit table hierarchy', async () => {
  assert.deepEqual(await parse('<table><thead><tr><th>label</th></tr></thead><tbody><tr>' +
    '<td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td>' +
    '</tr></tbody><tfoot><tr><td>footer</td></tr></tfoot></table>'),
  { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1 accepts ordinary JSON text in an explicitly nested table cell', async () => {
  assert.deepEqual(await parse('<table><caption>label</caption><tbody><tr><td id=data-preloaded>' +
    '{"currentUser":{"id":42}}</td></tr></tbody></table>'),
  { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1 accepts a void col attribute target under an explicit colgroup', async () => {
  assert.deepEqual(await parse('<table><colgroup><col id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></colgroup></table>'),
    { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1-R1 accepts review Repro A: inert template row before an active target', async () => {
  const active = '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  const html = '<template><tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'><td>row</td></tr></template>' + active;
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1-R1 accepts review Repro B: application/json script directly in a table', async () => {
  const html = '<table><script id=data-preloaded type=application/json>{"currentUser":{"id":42}}</script>' +
    '<tbody><tr><td>row</td></tr></tbody></table>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1-R1 keeps table-row targets inert through nested templates', async () => {
  const html = '<template><template><tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'>' +
    '<td>row</td></tr></template></template><div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1-R1 permits an inert row template directly inside an active table', async () => {
  const html = '<table><template><tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'>' +
    '<td>row</td></tr></template><tbody><tr><td>row</td></tr></tbody></table>' +
    '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

for (const [name, before, after] of [
  ['thead', '<table><thead>', '</thead></table>'],
  ['tbody', '<table><tbody>', '</tbody></table>'],
  ['tfoot', '<table><tfoot>', '</tfoot></table>'],
  ['tr', '<table><tbody><tr>', '</tr></tbody></table>']
]) {
  test('F1-R1 accepts a legal JSON script child of ' + name, async () => {
    assert.deepEqual(await parse(before + '<script id=data-preloaded type=application/json>{"currentUser":{"id":42}}</script>' + after),
      { userId: 42, pollingBase: '/', sharedSessionKey: '' });
  });
}

test('F1-R1 still ignores an executable table script before an active target', async () => {
  const html = '<table><script id=data-preloaded type=text/javascript>{"currentUser":{"id":99}}</script>' +
    '<tbody><tr><td>row</td></tr></tbody></table><div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('F1-R1 still enforces HTML depth while scanning inert template rows', async () => {
  const row = '<tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'><td>row</td></tr>';
  const active = '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.deepEqual(await parse('<template>'.repeat(62) + row + '</template>'.repeat(62) + active),
    { userId: 42, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse('<template>'.repeat(63) + row + '</template>'.repeat(63) + active), undefined);
});

for (const [name, html] of [
  ['template row without an active target', '<template><tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'><td>row</td></tr></template>'],
  ['standalone cell after leaving a template', '<template><tr><td>row</td></tr></template><td id=data-preloaded data-preloaded=\'{"currentUser":{"id":42}}\'></td>'],
  ['active duplicates after a template row', '<template><tr id=data-preloaded data-preloaded=\'{"currentUser":{"id":99}}\'><td>row</td></tr></template>' +
    '<div id=data-preloaded>{"currentUser":{"id":42}}</div><div id=data-preloaded>{"currentUser":{"id":43}}</div>'],
  ['table JSON script plus an external active duplicate', '<table><script id=data-preloaded type=application/json>{"currentUser":{"id":42}}</script></table>' +
    '<div id=data-preloaded>{"currentUser":{"id":43}}</div>'],
  ['nonstructural table child beside a legal script', '<table><script id=data-preloaded type=application/json>{"currentUser":{"id":42}}</script>' +
    '<div id=data-preloaded data-preloaded=\'{"currentUser":{"id":43}}\'></div></table>']
]) {
  test('F1-R1 preserves rejection of ' + name, async () => {
    assert.equal(await parse(html), undefined);
  });
}

test('F1-R2 rejects review literal: an inert row can implicitly close before an active duplicate', async () => {
  const html =
    `<table><tbody><tr inert><tr id=data-preloaded data-preloaded='{"currentUser":{"id":99}}'></tr></tr></tbody></table>`
    + '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.equal(await parse(html), undefined);
});

test('F1-R2 also checks table transitions under an inherited ordinary inert ancestor', async () => {
  const html =
    `<table><tbody><tr inert><td><tr id=data-preloaded data-preloaded='{"currentUser":{"id":99}}'></tr></td></tr></tbody></table>`
    + '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.equal(await parse(html), undefined);
});

test('F1-R2 still ignores an ordinary inert row with supported explicit cell structure', async () => {
  const html =
    `<table><tbody><tr inert><td id=data-preloaded data-preloaded='{"currentUser":{"id":99}}'></td></tr></tbody></table>`
    + '<div id=data-preloaded>{"currentUser":{"id":42}}</div>';
  assert.deepEqual(await parse(html), { userId: 42, pollingBase: '/', sharedSessionKey: '' });
});

test('bounds UTF-8 input at exactly 5 MiB, not UTF-16 code units', async () => {
  assert.deepEqual(await parse(' '.repeat(5 * 1024 * 1024 - preload.length) + preload), expected);
  assert.equal(await parse(' '.repeat(5 * 1024 * 1024 - preload.length + 1) + preload), undefined);
  assert.equal(await parse('汉'.repeat(1800000) + preload), undefined);
  assert.equal(await parse('🚀'.repeat(1400000) + preload), undefined);
});

test('bounds tag size before allocating attributes', async () => {
  const start = '<div id=data-preloaded data-preloaded="{}" title="';
  const exact = start + 'x'.repeat(65536 - start.length - 2) + '"></div>';
  assert.deepEqual(await parse(exact), { userId: 0, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse(exact.replace('title="', 'title="x')), undefined);
});

test('bounds attribute collections even inside an otherwise small tag', async () => {
  const attrs = Array.from({ length: 257 }, (_, i) => ` x${i}=""`).join('');
  assert.equal(await parse('<div' + attrs + '></div>' + preload), undefined);
});

test('bounds nesting depth without recursion or leaking state between calls', async () => {
  assert.deepEqual(await parse('<section>'.repeat(63) + preload + '</section>'.repeat(63)), expected);
  assert.equal(await parse('<section>'.repeat(64) + preload + '</section>'.repeat(64)), undefined);
  assert.deepEqual(await parse(preload), expected);
});

test('bounds all tag tokens across the document, not just targeted elements', async () => {
  assert.deepEqual(await parse('<br>'.repeat(19998) + preload), expected);
  assert.equal(await parse('<br>'.repeat(19999) + preload), undefined);
});

test('bounds preload JSON text before parsing rather than truncating it', async () => {
  const prefix = '{"ignored":"';
  const raw = prefix + 'x'.repeat(1024 * 1024 - prefix.length - 2) + '"}';
  assert.deepEqual(await parse(plain(raw)), { userId: 0, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse(plain(raw.replace('ignored', 'ignoredx'))), undefined);
});

test('bounds JSON depth and breadth before allocating parsed trees', async () => {
  const within = '{"ignored":' + '['.repeat(31) + '0' + ']'.repeat(31) + '}';
  assert.deepEqual(await parse(plain(within)), { userId: 0, pollingBase: '/', sharedSessionKey: '' });
  assert.equal(await parse(plain('{"ignored":' + '['.repeat(32) + '0' + ']'.repeat(32) + '}')), undefined);
  assert.equal(await parse(plain('{"ignored":[' + '0,'.repeat(20000) + '0]}')), undefined);
});

test('applies the JSON resource guard to stringified fields as well as the root', async () => {
  const deepSettings = '{"ignored":' + '['.repeat(32) + '0' + ']'.repeat(32) + '}';
  // JSON.stringify only transports a literal fixture through one string layer;
  // expected failure does not depend on the implementation or its helpers.
  assert.equal(await parse(script('{"siteSettings":' + JSON.stringify(deepSettings) + '}')), undefined);
});

test('bounds decoded polling-base output without truncation', async () => {
  assert.deepEqual(await parse(plain('{"siteSettings":{"long_polling_base_url":"' + 'x'.repeat(4096) + '"}}')),
    { userId: 0, pollingBase: 'x'.repeat(4096), sharedSessionKey: '' });
  assert.equal(await parse(plain('{"siteSettings":{"long_polling_base_url":"' + 'x'.repeat(4097) + '"}}')), undefined);
  assert.equal(await parse(plain('{"siteSettings":{"long_polling_base_url":"' + '🚀'.repeat(2049) + '"}}')), undefined);
});

test('bounds decoded shared-session output and the total two-string output', async () => {
  const token = '&#x1F680;'.repeat(2048); // 4,096 UTF-16 units, not encoded characters.
  assert.deepEqual(await parse('<meta name=shared_session_key content="' + token + '">' +
    plain('{"siteSettings":{"long_polling_base_url":"' + 'p'.repeat(4096) + '"}}')),
  { userId: 0, pollingBase: 'p'.repeat(4096), sharedSessionKey: '🚀'.repeat(2048) });
  assert.equal(await parse('<meta name=shared_session_key content="' + token + 'x">' + preload), undefined);
});
