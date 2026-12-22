import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const root = new URL('../../entry/src/main/ets/services/site/nexus/', import.meta.url);
const context = vm.createContext({});
for (const file of ['../discuz/DiscuzSitePolicy.ets', 'NexusSitePolicy.ets', 'NexusPageScript.ets', 'NexusReaderSession.ets']) {
  if (!existsSync(new URL(file, root))) continue;
  const source = readFileSync(new URL(file, root), 'utf8')
    .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context);
}
const Reader = vm.runInContext('typeof NexusReaderSession === "undefined" ? undefined : NexusReaderSession', context);
const pageScript = vm.runInContext('createNexusPageScript', context);
const home = 'https://www.tangpt.top/';
const listing = 'https://www.tangpt.top/torrents.php';
const detail = 'https://www.tangpt.top/details.php?id=42';
const page = (url = listing, kind = 'listing') => ({ kind, url, title: 'TangPT', meta: '', items: [], blocks: [], pages: [] });
function reader() {
  assert.equal(typeof Reader, 'function', 'native reader session is required');
  return new Reader(home);
}

test('navigation and refresh reject late extraction results even when the URL repeats', () => {
  const session = reader();
  session.navigate(listing);
  const old = session.token();
  session.navigate(detail);
  assert.equal(session.decode(old, listing, listing, JSON.stringify(page())), undefined);
  session.navigate(listing);
  const beforeRefresh = session.token();
  session.invalidate();
  assert.equal(session.decode(beforeRefresh, listing, listing, JSON.stringify(page())), undefined);
  assert.equal(session.decode(session.token(), listing, listing, JSON.stringify(page())).kind, 'listing');
});

test('a document swap during script execution and callbacks after leaving cannot update the reader', () => {
  const session = reader();
  session.navigate(listing);
  const token = session.token();
  assert.equal(session.decode(token, listing, detail, JSON.stringify(page())), undefined);
  session.dispose();
  assert.equal(session.decode(token, listing, listing, JSON.stringify(page())), undefined);
  assert.equal(session.navigate(detail), false);
});

test('native back history contains only explicitly visited read pages and refresh adds no entry', () => {
  const session = reader();
  assert.equal(session.navigate(listing), true);
  assert.equal(session.navigate(listing), true);
  assert.equal(session.navigate('https://evil.test/'), false);
  assert.equal(session.navigate('https://www.tangpt.top/logout.php'), false);
  session.navigate(detail);
  assert.equal(session.back(), listing);
  assert.equal(session.back(), home);
  assert.equal(session.back(), '');
});

test('login and challenge results survive ArkWeb string wrapping without importing a login URL into read history', () => {
  const session = reader();
  session.navigate(detail);
  const login = 'https://www.tangpt.top/login.php';
  const dto = page('', 'login');
  assert.equal(session.decode(session.token(), login, login, JSON.stringify(JSON.stringify(dto))).kind, 'login');
  assert.equal(session.targetUrl, detail);
  assert.equal(session.back(), home);
  assert.equal(session.decode(session.token(), home, home, JSON.stringify(page(home, 'challenge'))).kind, 'challenge');
});

test('access pages retain bounded visible reasons while discarding URL, content, actions and extra form data', () => {
  for (const kind of ['login', 'challenge']) {
    const session = reader();
    session.navigate(detail);
    const login = `${home}login.php`;
    const dto = { ...page(login, kind), title: '网页登录标题',
      meta: ' \u0000抱歉，\n\t阅读权限高于 10 才能浏览\u007f ',
      items: [{ title: '不得显示的主题', url: detail, meta: '隐藏行' }],
      blocks: [{ type: 'text', text: '不得显示的正文', url: '' }], pages: [{ title: '1', url: detail }],
      actions: ['reply'], formhash: 'hidden-form-token', html: '<form>hidden form</form>' };
    const decode = value => session.decode(session.token(), login, login, JSON.stringify(value));
    const result = decode(dto);
    assert.equal(result.meta, '抱歉， 阅读权限高于 10 才能浏览');
    assert.equal(result.url, '');
    assert.equal(result.title, 'TangPT');
    for (const field of ['items', 'blocks', 'pages', 'actions', 'featured', 'categories', 'sorts']) {
      assert.equal(result[field].length, 0, `${kind}: ${field}`);
    }
    assert.equal(result.formhash, undefined);
    assert.equal(result.html, undefined);
    assert.equal(session.targetUrl, detail);
    assert.equal(decode({ ...dto, meta: '限'.repeat(700) }).meta.length, 600);
    assert.equal(decode({ ...dto, meta: ' \n\u0000\t ' }).meta, '');
    assert.equal(decode({ ...dto, kind: 'unsupported' }).meta, '');
  }
});

test('invalid JSON, unrecognised shapes, foreign origins and mismatched page URLs stay unsupported', () => {
  const session = reader();
  const token = session.token();
  for (const raw of ['not JSON', 'null', '{}', '[]', JSON.stringify({ ...page(home), items: null }),
    JSON.stringify(page(detail)), JSON.stringify(page(home, 'invented'))]) {
    assert.equal(session.decode(token, home, home, raw), undefined, raw);
  }
  assert.equal(session.decode(token, 'https://evil.test/', 'https://evil.test/', JSON.stringify(page('https://evil.test/'))), undefined);
  assert.equal(session.decode(token, home, home, JSON.stringify(page(home, 'unsupported'))).kind, 'unsupported');
});

test('public poster thumbnails and sized body images pass the native boundary; malformed images do not', () => {
  const session = reader();
  const dto = { ...page(home, 'home'), items: [{ title: '电影', url: detail, meta: '',
    imageUrl: 'https://img.example.org/poster.jpg?w=600' }],
    blocks: [{ type: 'image', text: '', url: 'https://img.example.org/still.webp', width: 1280, height: 720 }] };
  const decode = value => session.decode(session.token(), home, home, JSON.stringify(value));
  assert.equal(decode(dto).items.length, 1);
  assert.equal(decode(dto).blocks[0].width, 1280);
  for (const width of [0, -1, '1280', 100001]) {
    assert.equal(decode({ ...dto, blocks: [{ ...dto.blocks[0], width }] }), undefined);
  }
  assert.equal(decode({ ...dto, items: [{ ...dto.items[0], imageUrl: 'https://127.0.0.1/private.jpg' }] }), undefined);
  assert.equal(decode({ ...dto, blocks: [{ ...dto.blocks[0], url: 'https://img.example.org/a.jpg?passkey=secret' }] }), undefined);
});

test('Discuz filter DTOs allow selected reset links and copy only native display fields', () => {
  const board = 'https://www.52pojie.cn/forum-16-1.html';
  const current = 'https://www.52pojie.cn/forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=232';
  const session = new Reader(current);
  const dto = { ...page(current), categories: [
    { title: '全部', url: board, selected: false },
    { title: 'Android', url: board, selected: true, html: '<script>hidden</script>' }
  ], sorts: [{ title: '热门', url: 'https://www.52pojie.cn/forum.php?mod=forumdisplay&fid=16&filter=heat&orderby=heats&typeid=232', selected: false }] };
  const decoded = session.decode(session.token(), current, current, JSON.stringify(dto));
  assert.equal(decoded.categories.length, 2);
  assert.equal(decoded.categories[1].selected, true);
  assert.equal(decoded.categories[1].html, undefined);
  assert.equal(decoded.sorts[0].url, dto.sorts[0].url);
});

test('filter DTO boundary rejects wrong board, malformed state, duplicates and oversized groups', () => {
  const board = 'https://www.52pojie.cn/forum-16-1.html';
  const session = new Reader(board);
  const valid = { title: '全部', url: board, selected: true };
  const decode = value => session.decode(session.token(), board, board, JSON.stringify({ ...page(board), ...value }));
  const malformed = [null, {}, [{ ...valid, selected: 'true' }], [{ ...valid, title: ' ' }],
    [{ ...valid, title: 'x'.repeat(81) }], [{ ...valid, url: 'https://www.52pojie.cn/forum-5-1.html' }],
    [{ ...valid, url: 'https://www.52pojie.cn/thread-42-1-1.html' }],
    [{ ...valid, url: 'https://www.tangpt.top/' }], [{ ...valid, url: 'https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=16' }],
    [valid, valid], [valid, { ...valid, title: '重复选中' }],
    Array.from({ length: 41 }, (_, index) => ({ ...valid, title: String(index), selected: false }))];
  for (const categories of malformed) assert.equal(decode({ categories }), undefined, JSON.stringify(categories));
  assert.equal(decode({ sorts: Array.from({ length: 9 }, (_, index) => ({ ...valid, title: String(index), selected: false })) }), undefined);
  assert.equal(decode({ kind: 'detail', categories: [valid] }), undefined);
  const tangpt = reader();
  assert.equal(tangpt.decode(tangpt.token(), home, home, JSON.stringify({ ...page(home), categories: [{ ...valid, url: home }] })), undefined);
  assert.ok(decode({ categories: [], sorts: [] }));
});

test('extracted TangPT floor headers pass decoding while article headings retain their own type', () => {
  for (const [url, html, types] of [
    [`${home}forums.php?action=viewtopic&topicid=7`,
      '<table id="pid99"><tr><td>作者甲</td><td><font class="big"><b>21</b></font></td></tr></table>' +
      '<div id="pid99body"><h2>安装步骤</h2><p>第一段正文</p></div><div id="pid100body"><p>下一楼正文</p></div>',
      ['postHeader', 'heading', 'text', 'postHeader', 'text']],
    [detail, '<div id="kdescr"><h2>安装步骤</h2><p>资源说明正文</p></div>', ['heading', 'text']]
  ]) {
    const { document } = parseHTML(`<html><head><title>测试内容</title></head><body>${html}</body></html>`);
    const raw = vm.runInNewContext(pageScript(), { document, location: new URL(url), URL,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) });
    const session = reader();
    assert.equal(session.navigate(url), true);
    const decoded = session.decode(session.token(), url, url, raw);
    assert.ok(decoded, 'the actual extracted document must pass the native reader boundary');
    assert.deepEqual(Array.from(decoded.blocks, block => block.type), types);
    assert.equal(decoded.blocks.find(block => block.type === 'heading').text, '安装步骤');
    if (url.includes('forums.php')) assert.match(decoded.blocks[0].text, /21.*作者甲/);
  }
});
