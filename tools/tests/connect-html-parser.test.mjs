import assert from 'node:assert/strict';
import test from 'node:test';
import { stripTypeScriptTypes } from 'node:module';
import { posix } from 'node:path';
import { readEts } from './helpers/arkui-vm.mjs';

// Synthetic contract fixtures, hand-derived from CONNECT_EXTRACT_SCRIPT and
// models/ConnectLevel, NOT captured Connect pages or live acceptance evidence.
const bareRing = '<div class="tl3-rings"><div class="tl3-ring"></div></div>';
const card = (body = bareRing, title = '') =>
  `<article class="card">${title ? `<h2 class="card-title">${title}</h2>` : ''}${body}</article>`;
const bareData = {
  title: '信任级别要求', statusLabel: '', statusIsMet: false, subtitle: '',
  rings: [{ label: '', current: '', target: '', val: 0, max: 0, met: false }],
  bars: [], quotas: [], vetos: [], hint: '', conclusion: '', conclusionIsMet: false
};
const completeHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<main class="page-content"><div class="card">
  <div class="card-header"><h2 class="card-title"> 信任 <em>三级</em> &amp; 要求 </h2>
    <span class="badge badge-success"> 已达标 </span></div>
  <p class="card-subtitle"> 最近 <b>100</b> 天 </p>
  <section class="tl3-rings">
    <div class="tl3-ring"><div class="tl3-ring-circle met" style="--val: 45; --max: 50"></div>
      <span class="tl3-ring-current">45</span><small class="tl3-ring-target">/ 50</small>
      <span class="tl3-ring-label">访问天数</span></div>
    <div class="tl3-ring"><svg class="tl3-ring-circle" style="--max: 2; --val: .5"><circle r="2"/></svg>
      <span class="tl3-ring-label">阅读比例</span><span class="tl3-ring-current">半份</span>
      <span class="tl3-ring-target">/ 两份</span></div>
  </section>
  <div class="tl3-bar-item"><span class="tl3-bar-label">获赞</span>
    <span class="tl3-bar-nums met">157 / 10</span><div class="tl3-bar-fill" style="--val:157;--max:10"></div></div>
  <div class="tl3-bar-item met"><span class="tl3-bar-label">送赞</span>
    <span class="tl3-bar-nums">1 / 30</span><div class="tl3-bar-fill met" style="--val:1;--max:30"></div></div>
  <div class="tl3-quota-card met"><span class="tl3-quota-label">举报</span><span class="tl3-quota-nums">1 / 3</span>
    <i class="tl3-slot used"></i><i class="tl3-slot unused"></i><i class="tl3-slot"></i><i class="used"></i></div>
  <div class="tl3-veto-item met"><div class="tl3-veto-back"><b class="tl3-veto-value">错误背面</b></div>
    <div class="tl3-veto-front"><b class="tl3-veto-label">禁言</b><i class="tl3-veto-desc">从未</i><b class="tl3-veto-value">0 次</b></div></div>
  <div class="tl3-veto-item"><div class="tl3-veto-front"><b class="tl3-veto-value">错误正面</b></div>
    <div class="tl3-veto-back"><b class="tl3-veto-label">封禁</b><i class="tl3-veto-desc">记录</i><b class="tl3-veto-value">1 次</b></div></div>
  <p class="text-hint"> 保持 <b>友善</b>。 </p><div class="status-met">全部达标</div>
</div></main></body></html>`;
const completeData = {
  title: '信任 三级 & 要求', statusLabel: '已达标', statusIsMet: true, subtitle: '最近 100 天',
  rings: [
    { label: '访问天数', current: '45', target: '/ 50', val: 45, max: 50, met: true },
    { label: '阅读比例', current: '半份', target: '/ 两份', val: 0.5, max: 2, met: false }
  ],
  bars: [
    { label: '获赞', nums: '157 / 10', val: 157, max: 10, met: true },
    { label: '送赞', nums: '1 / 30', val: 1, max: 30, met: false }
  ],
  quotas: [{ label: '举报', nums: '1 / 3', slots: 3, used: 1, met: true }],
  vetos: [
    { label: '禁言', desc: '从未', value: '0 次', met: true },
    { label: '封禁', desc: '记录', value: '1 次', met: false }
  ],
  hint: '保持 友善。', conclusion: '全部达标', conclusionIsMet: true
};

// Run real production modules after type erasure. Only the @Concurrent marker
// and @kit.ArkTS OS import need adaptation; parser logic is never substituted.
function moduleUrl(path, osUrl = '') {
  let source;
  try { source = readEts(path); }
  catch (error) {
    if (error.code === 'ENOENT') assert.fail(`Missing native implementation: ${path}`);
    throw error;
  }
  source = source.replace(/^import\s+[^;]*?\s+from\s+['"][^'"]*models\/ConnectLevel['"];\s*$/gm, '');
  source = stripTypeScriptTypes(source.replace(/^@Concurrent\s*$/gm, ''), { mode: 'transform' });
  source = source.replace(/(from\s*|import\s*\()(['"])([^'"]+)\2/g, (_, prefix, quote, dependency) => {
    const url = dependency === '@kit.ArkTS' ? osUrl : moduleUrl(posix.join(posix.dirname(path), dependency), osUrl);
    assert.ok(url, `unprovided OS boundary: ${dependency}`);
    return `${prefix}${JSON.stringify(url)}`;
  });
  return `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
}
const parser = async () => (await import(moduleUrl('services/connect/ConnectHtmlParser'))).ConnectHtmlParser;
const parse = async html => (await parser()).parse(html);

// Catches dropped fields, wrong flag owners, wrong veto face, and rounded text/numbers.
test('extracts the complete Connect field contract from nested SSR markup', async () => {
  assert.deepEqual(await parse(completeHtml), completeData);
});

test('defaults missing optional fields without inventing successful progress', async () => {
  assert.deepEqual(await parse(card()), bareData);
});

test('preserves empty bar, quota and fallback veto fields', async () => {
  const result = await parse(card(bareRing + '<div class="tl3-bar-item"></div><div class="tl3-quota-card"></div>' +
    '<div class="tl3-veto-item met"><b class="tl3-veto-label">后备</b></div>'));
  assert.deepEqual(result.bars, [{ label: '', nums: '', val: 0, max: 0, met: false }]);
  assert.deepEqual(result.quotas, [{ label: '', nums: '', slots: 0, used: 0, met: false }]);
  assert.deepEqual(result.vetos, [{ label: '后备', desc: '', value: '', met: true }]);
});

test('reads reordered, quoted and unquoted attributes without treating quoted markup as elements', async () => {
  const html = `<DIV data-note='class="wrong" > <div class="card">' CLASS = 'card'>
    <DIV CLASS=tl3-rings><DIV class=tl3-ring><DIV title="class='met' style='--val:99'"
      style = '--max: 4; --val: 2.25' CLASS='tl3-ring-circle met'></DIV>
      <SPAN data-class=wrong CLASS=tl3-ring-label>属性</SPAN></DIV></DIV></DIV>`;
  assert.deepEqual((await parse(html)).rings, [{ label: '属性', current: '', target: '', val: 2.25, max: 4, met: true }]);
});

test('preserves internal whitespace and decodes text once without reinterpreting it as HTML', async () => {
  const result = await parse(card(bareRing,
    ' 甲  <b>乙</b>\n丙&nbsp;丁 &amp;lt;b&amp;gt; &lt;i&gt; &#x1F680; &#128512; &copy; &unknown; '));
  assert.equal(result.title, '甲  乙\n丙\u00a0丁 &lt;b&gt; <i> 🚀 😀 © &unknown;');
});

test('replaces invalid Unicode scalar entities rather than wrapping or throwing', async () => {
  assert.equal((await parse(card(bareRing, '&#0; &#xD800; &#1114112; &#999999999999999999999;'))).title, '� � � �');
});

test('decodes class and style entities before exact matching', async () => {
  const html = '<div class="c&#97;rd"><div class="tl3&#45;rings"><div class="tl3-ring">' +
    '<div class="tl3-ring-circle&#32;met" style="--val&#58;2;--max:3"></div></div></div></div>';
  assert.deepEqual((await parse(html)).rings, [{ label: '', current: '', target: '', val: 2, max: 3, met: true }]);
});

test('skips unrelated cards and takes the first proper TL3 card in page-content', async () => {
  const html = card(bareRing, '外部') + '<main class="page-content"><div class="card">广告</div>' +
    card('<div class="tl3-rings"></div>', '空标记') + card(bareRing, '第一个') + card(bareRing, '第二个') + '</main>';
  assert.equal((await parse(html)).title, '第一个');
});

test('falls back to the first proper card when page-content has no level card', async () => {
  assert.equal((await parse('<main class="page-content"><div class="card">广告</div></main>' +
    card(bareRing, '后备') + card(bareRing, '之后'))).title, '后备');
});

test('does not borrow level markers or fields from sibling cards', async () => {
  const result = await parse('<div class="card"><h2 class="card-title">无等级</h2></div>' +
    '<div class="tl3-rings"><div class="tl3-ring"></div></div>' + card(bareRing, '正确'));
  assert.equal(result.title, '正确');
  assert.equal(await parse('<div class="card"></div><div class="tl3-rings"><div class="tl3-ring"></div></div>'), null);
});

test('uses document order for combined conclusion selectors and header badge descendants', async () => {
  const result = await parse(card('<div class="card-header"></div><div class="card-header"><span>' +
    '<b class="badge badge-success">是</b></span></div>' + bareRing +
    '<div class="status-unmet">尚未</div><div class="status-met">后来</div>'));
  assert.equal(result.statusLabel, '是'); assert.equal(result.statusIsMet, true);
  assert.equal(result.conclusion, '尚未'); assert.equal(result.conclusionIsMet, false);
});

test('does not mistake class suffixes or uppercase tokens for exact CSS classes', async () => {
  assert.equal(await parse('<div class="card-ish"><div class="tl3-rings"><div class="tl3-ring"></div></div></div>'), null);
  assert.equal(await parse('<div class="CARD"><div class="tl3-rings"><div class="tl3-ring"></div></div></div>'), null);
  const result = await parse(card(bareRing + '<b class="text-hint-extra">错误</b><b class="TEXT-HINT">错误</b>' +
    '<div class="tl3-quota-card not-met"><i class="tl3-slot unused"></i></div>'));
  assert.equal(result.hint, ''); assert.equal(result.quotas[0].met, false); assert.equal(result.quotas[0].used, 0);
});

test('only ASCII HTML whitespace splits class tokens', async () => {
  assert.equal(await parse('<div class="card&nbsp;other">' + bareRing + '</div>'), null);
  assert.equal((await parse('<div class="other\tcard\nmore\f">' + bareRing + '</div>')).rings.length, 1);
});

test('does not invent a class attribute at non-ASCII whitespace inside an attribute name', async () => {
  assert.equal(await parse('<div data-x\u00a0class="card">' + bareRing + '</div>'), null);
});

test('retains non-ASCII whitespace inside unquoted attribute values', async () => {
  assert.equal(await parse('<div class=card\u00a0other>' + bareRing + '</div>'), null);
  const html = '<div class="card"><div class=tl3-rings><div class=tl3-ring>' +
    '<b class="tl3-ring-label">甲\u00a0乙</b></div></div></div>';
  assert.equal((await parse(html)).rings[0].label, '甲\u00a0乙');
});

test('does not read met from ring/bar parents or unrelated descendants', async () => {
  const result = await parse(card('<div class="tl3-rings"><div class="tl3-ring met">' +
    '<div class="tl3-ring-circle not-met"></div><i class="met"></i></div></div>' +
    '<div class="tl3-bar-item met"><div class="tl3-bar-fill met"></div></div>'));
  assert.equal(result.rings[0].met, false); assert.equal(result.bars[0].met, false);
});

for (const [name, wrapped] of [
  ['comment', `<!--${card()}-->`],
  ['script', `<script type="text/plain">${card()}</script>`],
  ['style', `<style>body::after { content:'${card()}'; }</style>`],
  ['template', `<template><template>${card()}</template></template>`],
  ['noscript', `<noscript>${card()}</noscript>`],
  ['xmp raw text', `<xmp>${card()}</xmp>`],
  ['noembed fallback', `<noembed>${card()}</noembed>`],
  ['noframes fallback', `<noframes>${card()}</noframes>`],
  ['textarea', `<textarea>${card()}</textarea>`],
  ['title', `<title>${card()}</title>`],
  ['iframe fallback', `<iframe>${card()}</iframe>`]
]) {
  test(`ignores fake level cards in ${name} content`, async () => {
    assert.equal(await parse(wrapped), null);
    assert.equal((await parse(wrapped + card(bareRing, '真实结构'))).title, '真实结构');
  });
}

test('skips raw script/style text and comments without polluting field text or nesting', async () => {
  const html = card(bareRing, '甲<script>if (a < b) { "</div>"; }</script><!-- </b> -->' +
    '<style>.a {content:"<p>"}</style>乙');
  assert.equal((await parse(html)).title, '甲乙');
});

// The same references are literal in RAWTEXT and decoded in RCDATA. Markup
// inside either stays text; deliberately inert script/style content stays out.
for (const [name, want] of [
  ['xmp', '甲&amp; &#65; &#x1F680; <b>literal</b>乙'],
  ['noembed', '甲&amp; &#65; &#x1F680; <b>literal</b>乙'],
  ['noframes', '甲&amp; &#65; &#x1F680; <b>literal</b>乙'],
  ['textarea', '甲& A 🚀 <b>literal</b>乙'],
  ['title', '甲& A 🚀 <b>literal</b>乙']
]) {
  test(`extracts field text with the correct character-reference context for ${name}`, async () => {
    const html = card(bareRing, `甲<${name}>&amp; &#65; &#x1F680; <b>literal</b></${name}>乙`);
    assert.equal((await parse(html)).title, want);
  });
}

// A textual </script> only exits the double-escaped state here; it must not
// expose the following SUCCESS card as DOM. Safe rejection is sufficient.
for (const [name, html] of [
  ['terminated', '<script><!--<script></script>' + card(bareRing +
    '<div class="status-met">SUCCESS</div>') + '<!--</script>-->'],
  ['EOF', '<script><!--<script></script>' + card(bareRing +
    '<div class="status-met">SUCCESS</div>')],
  ['mixed-case slash delimiter', '<SCRIPT><!--<ScRiPt/ ></sCrIpT>' + card(bareRing +
    '<div class="status-met">SUCCESS</div>') + '<!--</SCRIPT>-->']
]) {
  test(`does not promote ${name} double-escaped script text into level progress`, async () => {
    assert.equal(await parse(html), null);
  });
}

test('retains ordinary escaped scripts without a double-escape transition', async () => {
  const html = '<script><!--const literal = "<scripture>";--></script>' + card(bareRing, '真实结构');
  assert.deepEqual(await parse(html), { ...bareData, title: '真实结构' });
});

for (const [name, html] of [
  ['empty document', ''], ['plain text', '登录后查看等级'], ['login form', '<form><input type=password></form>'],
  ['challenge', '<html><body><form id="challenge-form">Just a moment</form></body></html>'],
  ['empty rings marker', card('<div class="tl3-rings"></div>')],
  ['non-descendant ring', card('<div class="tl3-rings"></div><div class="tl3-ring"></div>')],
  ['missing rings container', card('<div class="tl3-ring"></div>')],
  ['mismatched nesting', card().replace('</article>', '</section>')],
  ['truncated card', card().slice(0, -10)],
  ['unterminated attribute', card() + '<div title="unfinished>'],
  ['unterminated comment', card() + '<!-- unfinished'],
  ['unterminated script', card() + '<script>unfinished'],
  ['invalid attribute syntax', '<div class="card" =broken>' + bareRing + '</div>'],
  ['unclosed nonvoid slash tag', '<div class="card"/>' + bareRing],
  ['malformed trailing markup', card() + '</missing>'],
  ['plaintext content', '<plaintext>' + card() + '</plaintext>']
]) {
  test(`returns null for ${name} rather than a successful level model`, async () => {
    assert.equal(await parse(html), null);
  });
}

for (const [name, interstitial] of [
  ['password login', '<form><input TYPE="password"></form>'],
  ['Cloudflare form', '<form id="challenge-form"></form>'],
  ['Cloudflare script', '<script src="/cdn-cgi/challenge-platform/h/g/orchestrate"></script>'],
  ['SSO refresh', '<meta http-equiv="refresh" content="0;url=/login">']
]) {
  test(`rejects a ${name} interstitial even if it includes a sample level card`, async () => {
    assert.equal(await parse(interstitial + card()), null);
  });
}

test('does not mistake passive bot-management JavaScript for a challenge page', async () => {
  const html = '<script src="/cdn-cgi/challenge-platform/h/g/jsd/main.js"></script>' + card(bareRing, '有效 SSR');
  assert.deepEqual(await parse(html), { ...bareData, title: '有效 SSR' });
});

test('reads only complete exact numeric declarations rather than matching prefixes or quoted attributes', async () => {
  const html = card('<div class="tl3-rings"><div class="tl3-ring"><div class="tl3-ring-circle" ' +
    'title="--val: 99" style="--val-extra:99; --maximal:99; color:red; --val: 2.5; --max: 5"></div></div></div>');
  assert.equal((await parse(html)).rings[0].val, 2.5);
  assert.equal((await parse(html)).rings[0].max, 5);
});

for (const value of ['NaN', 'Infinity', '-1', '1e309', '3.4.5', '20px', 'calc(2 + 1)', '1000000001', '']) {
  test(`rejects unsafe numeric declaration ${JSON.stringify(value)} without partially accepting progress`, async () => {
    assert.equal(await parse(card(`<div class="tl3-rings"><div class="tl3-ring"><div class="tl3-ring-circle"
      style="--val:${value};--max:50"></div></div></div>`)), null);
    assert.equal(await parse(card(bareRing + `<div class="tl3-bar-item"><div class="tl3-bar-fill"
      style="--val:1;--max:${value}"></div></div>`)), null);
  });
}

test('retains legitimate zero, fractional and over-target values within numeric bounds', async () => {
  const result = await parse(card('<div class="tl3-rings"><div class="tl3-ring"><div class="tl3-ring-circle" ' +
    'style="--val:1000000000;--max:1"></div></div></div>' +
    '<div class="tl3-bar-item"><div class="tl3-bar-fill" style="--val:0;--max:0"></div></div>'));
  assert.equal(result.rings[0].val, 1000000000); assert.equal(result.rings[0].max, 1);
  assert.equal(result.bars[0].val, 0); assert.equal(result.bars[0].max, 0);
});

test('rejects rendering ratios that overflow even when both operands are finite', async () => {
  assert.equal(await parse(card(`<div class="tl3-rings"><div class="tl3-ring"><div class="tl3-ring-circle"
    style="--val:1000000000;--max:0.${'0'.repeat(310)}1"></div></div></div>`)), null);
});

test('does not skip an invalid first proper card in favor of a later successful one', async () => {
  assert.equal(await parse(card('<div class="tl3-rings"><div class="tl3-ring"><div class="tl3-ring-circle" ' +
    'style="--val:NaN"></div></div></div>') + card()), null);
});

test('bounds quota rendering without silently changing slot or used counts', async () => {
  const slots = '<i class="tl3-slot used"></i>'.repeat(64);
  const allowed = await parse(card(bareRing + `<div class="tl3-quota-card">${slots}</div>`));
  assert.equal(allowed.quotas[0].slots, 64); assert.equal(allowed.quotas[0].used, 64);
  assert.equal(await parse(card(bareRing + `<div class="tl3-quota-card">${slots}<i class="tl3-slot"></i></div>`)), null);
});

test('bounds each metric collection before it can flood the native UI', async () => {
  assert.equal((await parse(card(`<div class="tl3-rings">${'<i class="tl3-ring"></i>'.repeat(64)}</div>`))).rings.length, 64);
  assert.equal(await parse(card(`<div class="tl3-rings">${'<i class="tl3-ring"></i>'.repeat(65)}</div>`)), null);
  for (const cls of ['tl3-bar-item', 'tl3-quota-card', 'tl3-veto-item']) {
    assert.equal(await parse(card(bareRing + `<i class="${cls}"></i>`.repeat(65))), null);
  }
});

// Each emitted string has a 4,096 UTF-16-unit budget, after decoding; the
// aggregate is 65,536, charging repeated selections and the default title.
// These cases catch missing guards on any output path, not source constants.
for (const [name, html, field] of [
  ['title', text => card(bareRing, text), data => data.title],
  ['status label', text => card(bareRing + `<div class="card-header"><b class="badge">${text}</b></div>`),
    data => data.statusLabel],
  ['subtitle', text => card(bareRing + `<p class="card-subtitle">${text}</p>`), data => data.subtitle],
  ...['label', 'current', 'target'].map(name => [`ring ${name}`,
    text => card(`<div class="tl3-rings"><div class="tl3-ring"><b class="tl3-ring-${name}">${text}</b></div></div>`),
    data => data.rings[0][name]]),
  ...['label', 'nums'].map(name => [`bar ${name}`,
    text => card(bareRing + `<div class="tl3-bar-item"><b class="tl3-bar-${name}">${text}</b></div>`),
    data => data.bars[0][name]]),
  ...['label', 'nums'].map(name => [`quota ${name}`,
    text => card(bareRing + `<div class="tl3-quota-card"><b class="tl3-quota-${name}">${text}</b></div>`),
    data => data.quotas[0][name]]),
  ...['label', 'desc', 'value'].map(name => [`veto ${name}`,
    text => card(bareRing + `<div class="tl3-veto-item"><b class="tl3-veto-${name}">${text}</b></div>`),
    data => data.vetos[0][name]]),
  ['hint', text => card(bareRing + `<p class="text-hint">${text}</p>`), data => data.hint],
  ['conclusion', text => card(bareRing + `<p class="status-met">${text}</p>`), data => data.conclusion]
]) {
  test(`bounds ${name} text without truncation or counting encoded bytes`, async () => {
    const encoded = '&#x1F680;'.repeat(2048); // 2,048 supplementary scalars = 4,096 UTF-16 units.
    const result = await parse(html(encoded));
    assert.ok(result);
    assert.equal(field(result), '🚀'.repeat(2048));
    assert.ok(await parse(html(encoded + 'x')) === null, `${name} overflow must reject the whole model`);
  });
}

test('bounds one field across multiple descendant text nodes before joining', async () => {
  const title = `<b>${'a'.repeat(2048)}</b><i>${'b'.repeat(2048)}</i>`;
  assert.equal((await parse(card(bareRing, title))).title, 'a'.repeat(2048) + 'b'.repeat(2048));
  assert.ok(await parse(card(bareRing, title + '<span>x</span>')) === null);
});

const nestedRingText = text => card('<div class="tl3-rings">' + '<div class="tl3-ring">'.repeat(60) +
  `<span class="tl3-ring-label tl3-ring-current tl3-ring-target">${text}</span>` + '</div>'.repeat(60) + '</div>');

test('rejects nested ring amplification even when each selected field fits its budget', async () => {
  // Depth 63, 60 rings, 1 Ki-unit field: only ~3 KiB input, but 184,320
  // repeated output units before the default title. No maximal-memory probe.
  assert.ok(await parse(nestedRingText('a'.repeat(1024))) === null);
});

test('shares the aggregate text budget across metric kinds, card fields and the default title', async () => {
  const full = 'a'.repeat(4096);
  const body = '<div class="tl3-rings">' +
    `<div class="tl3-ring"><b class="tl3-ring-label">${full}</b></div>`.repeat(13) + '</div>' +
    `<div class="tl3-bar-item"><b class="tl3-bar-label">${full}</b></div>` +
    `<div class="tl3-quota-card"><b class="tl3-quota-label">${full}</b></div>` +
    `<div class="tl3-veto-item"><b class="tl3-veto-desc">${'b'.repeat(4090)}</b></div>`;
  // 15 * 4,096 + 4,090 + 6 default-title units = 65,536 exactly.
  const result = await parse(card(body));
  assert.ok(result);
  assert.equal(result.title, '信任级别要求');
  assert.deepEqual(result.rings.map(ring => ring.label), Array(13).fill(full));
  assert.equal(result.bars[0].label, full);
  assert.equal(result.quotas[0].label, full);
  assert.equal(result.vetos[0].desc, 'b'.repeat(4090));
  assert.ok(await parse(card(body + '<p class="text-hint">x</p>')) === null);
});

test('accepts 5 MiB ASCII input but rejects larger input by UTF-8 bytes, not UTF-16 length', async () => {
  const html = card();
  assert.deepEqual(await parse(' '.repeat(5 * 1024 * 1024 - html.length) + html), bareData);
  assert.equal(await parse(' '.repeat(5 * 1024 * 1024 - html.length + 1) + html), null);
  assert.equal(await parse('汉'.repeat(1800000) + html), null);
  assert.equal(await parse('🚀'.repeat(1400000) + html), null);
});

test('bounds nesting and total nodes without recursion overflow', async () => {
  assert.equal((await parse('<div>'.repeat(61) + card() + '</div>'.repeat(61))).rings.length, 1);
  assert.equal(await parse('<div>'.repeat(65) + card() + '</div>'.repeat(65)), null);
  assert.equal(await parse('<br>'.repeat(20001) + card()), null);
});

test('rejects overlong tags before allocating unbounded attribute collections', async () => {
  assert.equal(await parse(`<article class="card" title="${'x'.repeat(65536)}">${bareRing}</article>`), null);
});

let boundaryId = 0;
async function taskFixture(failure = '') {
  const key = `arkdo-connect-html-test-${++boundaryId}`;
  const tasks = [];
  globalThis[key] = {
    Task: class {
      constructor(fn, ...args) {
        if (failure === 'constructor') throw new Error('private HTML in SDK error');
        this.fn = fn; this.args = args;
      }
    },
    async execute(task, options) {
      tasks.push(task);
      assert.equal(options.timeout, 5000);
      assert.equal(task.args.length, 1);
      assert.equal(typeof task.args[0], 'string');
      if (failure === 'execute') throw new Error('private HTML in SDK error');
      return structuredClone(await task.fn(...structuredClone(task.args)));
    }
  };
  const osUrl = `data:text/javascript,export const taskpool = globalThis[${JSON.stringify(key)}];`;
  try {
    const module = await import(moduleUrl('services/connect/ConnectHtmlTask', osUrl));
    return { adapter: module.ConnectHtmlTask, tasks, cleanup: () => { delete globalThis[key]; } };
  } catch (error) { delete globalThis[key]; throw error; }
}

test('TaskPool adapter returns real parsed data from a standalone string worker', async t => {
  const f = await taskFixture(); t.after(f.cleanup);
  assert.deepEqual(await f.adapter.parse(completeHtml), completeData);
  assert.equal(f.tasks.length, 1);
  assert.equal(f.tasks[0].args[0], completeHtml);
});

test('TaskPool adapter retains null and independent results across consecutive calls', async t => {
  const f = await taskFixture(); t.after(f.cleanup);
  assert.equal(await f.adapter.parse('<form><input type=password></form>'), null);
  const [first, second] = await Promise.all([f.adapter.parse(card(bareRing, '甲')), f.adapter.parse(card(bareRing, '乙'))]);
  assert.equal(first.title, '甲'); assert.equal(second.title, '乙');
});

test('TaskPool worker rejects amplified output without leaking its budget to the next call', async t => {
  const f = await taskFixture(); t.after(f.cleanup);
  assert.ok(await f.adapter.parse(nestedRingText('a'.repeat(1024))) === null);
  assert.deepEqual(await f.adapter.parse(completeHtml), completeData);
});

for (const failure of ['constructor', 'execute']) {
  test(`TaskPool ${failure} failure returns null without exposing response text`, async t => {
    const f = await taskFixture(failure); t.after(f.cleanup);
    assert.equal(await f.adapter.parse(completeHtml), null);
  });
}
