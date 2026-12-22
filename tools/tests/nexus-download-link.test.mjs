import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const context = vm.createContext({});
for (const name of ['NexusSitePolicy', 'NexusDownloadLink']) {
  const file = new URL(`services/site/nexus/${name}.ets`, root);
  if (existsSync(file)) vm.runInContext(stripTypeScriptTypes(readFileSync(file, 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, ''), { mode: 'transform' }), context);
}
const Policy = vm.runInContext('NexusSitePolicy', context);
const Link = vm.runInContext('typeof NexusDownloadLink === "undefined" ? undefined : NexusDownloadLink', context);
const factory = vm.runInContext('typeof createNexusDownloadLinkScript === "undefined" ? undefined : createNexusDownloadLinkScript', context);
const detail = 'https://www.tangpt.top/details.php?id=42&hit=1';
// Synthetic opaque credentials only; no real account link is captured in fixtures.
const link = 'https://www.tangpt.top/download.php?downhash=7.synthetic.payload_signature';
const oldLink = 'https://www.tangpt.top/download.php?downhash=7%7CsyntheticHash';
const row = href => `<tr><td>种子链接</td><td><a href="${href}">右键查看。</a></td></tr>`;
function run(html = row(link), location = detail, body = '正文') {
  assert.equal(typeof factory, 'function', 'on-demand torrent-link extractor is required');
  const { document } = parseHTML(`<html><body><table>${html}<tr><td>简介</td><td id="kdescr">${body}</td></tr></table></body></html>`);
  let clicks = 0;
  for (const a of document.querySelectorAll('a')) a.click = () => clicks++;
  const raw = vm.runInNewContext(factory(), { document, location: new URL(location), URL,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
  assert.equal(clicks, 0, 'copy inspection must never activate a download or another action');
  return raw;
}

test('copies the site-provided temporary metadata link unchanged, including older encoded forms', () => {
  for (const url of [link, oldLink]) {
    const raw = run(row(url));
    assert.equal(Link.readResult(raw, detail), url);
    assert.equal(Link.readResult(JSON.stringify(raw), detail), url);
    assert.equal(Policy.isReadUrl(url), false, 'transfer permission must not widen reader routing');
    assert.equal(Policy.isDownloadUrl(url), false, 'transfer must not silently authorize document downloads');
  }
});

test('plain authenticated download and detail URLs are never presented as transferable links', () => {
  for (const url of ['https://www.tangpt.top/download.php?id=42', detail, '']) {
    assert.equal(Link?.readResult(run(row(url)), detail), '');
  }
});

test('description or nested metadata impersonation cannot replace the actual torrent metadata link', () => {
  assert.equal(Link?.readResult(run('', detail, `<table>${row(link)}</table>`), detail), '');
  assert.equal(Link.readResult(run(row(oldLink), detail, `<table>${row(link)}</table>`), detail), oldLink);
});

test('only a same-origin bounded single downhash URL can cross the clipboard boundary', () => {
  assert.ok(Link, 'native download-link validator is required');
  for (const url of [link.replace('www.tangpt.top', 'evil.test'), link.replace('https:', 'http:'),
    link.replace('www.', ''), link.replace('www.', 'user@www.'), `${link}#x`, `${link}&id=42`,
    `${link}&downhash=other`, link.replace('downhash=', 'passkey='),
    link.replace('downhash=', 'downhash=%0A'), link.replace('downhash=', 'downhash=%ZZ'),
    'https://www.tangpt.top/download.php?downhash=' + 'x'.repeat(5000)]) {
    assert.equal(Link.readResult(JSON.stringify({ documentUrl: detail, url }), detail), '');
    assert.equal(Link.readResult(run(row(url)), detail), '');
  }
});

test('missing metadata, wrong document, malformed JSON and conflicting links leave clipboard untouched', () => {
  assert.ok(Link);
  assert.equal(Link.readResult(run(''), detail), '');
  assert.equal(Link.readResult(run(row(link), 'https://www.tangpt.top/torrents.php'), detail), '');
  assert.equal(Link.readResult(run(row(link)), detail.replace('42', '43')), '');
  assert.equal(Link.readResult(run(row(link) + row(oldLink)), detail), '');
  for (const raw of ['', '{broken', '{}', 'null', '[]', 'x'.repeat(20000)]) assert.equal(Link.readResult(raw, detail), '');
});

test('hidden metadata rows and their hidden ancestors cannot supply a copy link', () => {
  assert.equal(Link.readResult(run(row(link).replace('<tr>', '<tr hidden>')), detail), '');
  assert.equal(Link.readResult(run(row(link).replace('<td><a', '<td aria-hidden="true"><a')), detail), '');
});

function pageHarness() {
  const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
  const methods = source.slice(source.indexOf('  private headerTitle()'), source.lastIndexOf('}'));
  const writes = [], toasts = [], timers = new Map();
  let serial = 0, token = 1, response = Promise.resolve(run());
  let failClipboard = false;
  const ctx = vm.createContext({ NexusDownloadLink: Link, createNexusDownloadLinkScript: factory,
    setTimeout(fn) { timers.set(++serial, fn); return serial; }, clearTimeout(id) { timers.delete(id); },
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: (type, value) => ({ type, value }),
      getSystemPasteboard: () => ({ async setData(data) { if (failClipboard) throw Error('controlled'); writes.push(data); } }) },
    promptToast: (_ctx, text) => toasts.push(text) });
  vm.runInContext(stripTypeScriptTypes(`class Page { ${methods} }`, { mode: 'transform' }), ctx);
  const Page = vm.runInContext('Page', ctx);
  const page = Object.assign(new Page(), { active: true, loading: false, copyingDownloadLink: false,
    page: { kind: 'detail', url: detail, actions: ['download'] },
    session: { token: () => token, isCurrent: value => value === token },
    controller: { getUrl: () => detail, runJavaScript: () => response }, getUIContext: () => ({}), isDiscuz: () => false,
    canReadAccount: () => true });
  assert.equal(typeof page.copyDownloadLink, 'function', 'native copy action is required');
  return { page, writes, toasts, timers, navigate: () => token++,
    respond: promise => { response = promise; }, rejectClipboard: () => { failClipboard = true; } };
}

test('native copy writes the transfer URL once and releases busy state', async () => {
  const h = pageHarness();
  const first = h.page.copyDownloadLink();
  await h.page.copyDownloadLink();
  await first;
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].value, link);
  assert.equal(h.page.copyingDownloadLink, false);
  assert.equal(h.timers.size, 0);
});

test('navigation, document changes and disposal discard a delayed copy result', async () => {
  for (const change of [h => h.navigate(), h => { h.page.active = false; },
    h => { h.page.canReadAccount = () => false; }, h => { h.page.libraryActive = true; },
    ...['webMode', 'webFallback', 'interactiveWeb'].map(flag => h => { h.page[flag] = true; }),
    h => { h.page.controller.getUrl = () => detail.replace('42', '43'); }]) {
    const h = pageHarness();
    let finish;
    h.respond(new Promise(resolve => { finish = resolve; }));
    const pending = h.page.copyDownloadLink();
    change(h); finish(run()); await pending;
    assert.equal(h.writes.length, 0);
    assert.equal(h.page.copyingDownloadLink, false);
  }
});

test('copy failures and timeouts do not report success and allow retry', async () => {
  for (const failure of ['invalid', 'script', 'clipboard', 'timeout']) {
    const h = pageHarness();
    if (failure === 'invalid') h.respond(Promise.resolve('{}'));
    if (failure === 'script') h.respond(Promise.reject(Error('controlled')));
    if (failure === 'clipboard') h.rejectClipboard();
    if (failure === 'timeout') h.respond(new Promise(() => {}));
    const pending = h.page.copyDownloadLink();
    if (failure === 'timeout') for (const callback of h.timers.values()) callback();
    await pending;
    assert.equal(h.writes.length, 0);
    assert.equal(h.page.copyingDownloadLink, false);
    assert.ok(h.toasts.length > 0);
    assert.equal(h.toasts.some(text => text.includes('已复制')), false);
    assert.equal(h.timers.size, 0);
  }
});

test('copy is unavailable on loading, non-detail, missing action or stale document', async () => {
  for (const change of [h => { h.page.loading = true; }, h => { h.page.page.kind = 'topic'; },
    h => { h.page.canReadAccount = () => false; }, h => { h.page.libraryActive = true; },
    h => { h.page.page.actions = []; }, h => { h.page.controller.getUrl = () => 'https://www.tangpt.top/'; }]) {
    const h = pageHarness(); change(h); await h.page.copyDownloadLink();
    assert.equal(h.writes.length, 0);
  }
});
