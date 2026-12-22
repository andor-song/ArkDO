import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const source = readFileSync(new URL('views/pages/NexusSitePage.ets', root), 'utf8');
const home = 'https://www.tangpt.top/';
const detailUrl = `${home}details.php?id=42`;
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));

function closing(source, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; }
    else if (['"', "'", '`'].includes(char)) quote = char;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced builder at ${start}`);
}

function lowerColumns(source) {
  const edits = [];
  for (const match of source.matchAll(/\bColumn\(/g)) {
    const open = match.index + match[0].length - 1;
    const end = closing(source, open, '(', ')');
    const block = end + 1 + source.slice(end + 1).match(/^\s*/)[0].length;
    if (source[block] !== '{') continue;
    const close = closing(source, block, '{', '}');
    edits.push([end, block + 1, `${source.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + value + source.slice(end);
  return source;
}

// This boundary double preserves a mounted by-value @Builder's original argument.
// It does not eagerly rerun child builders with fresh arguments as the style tests do.
// The behavior is characterized independently by the saved Hvigor-compiled repro:
// selfcheck/render-refresh/compiled-repro.mjs, and HarmonyOS's @Builder documentation.
// Execute the production surface selection and key generators, so removing/changing
// the remount boundary makes these tests display the original document again.
function mountedSurface(context, page) {
  const start = source.indexOf("          if (this.page?.url.includes('/torrents.php')");
  const end = source.indexOf('          Blank().height', start);
  assert.ok(start >= 0 && end > start);
  const render = vm.runInContext(stripTypeScriptTypes(`(function() {${lowerColumns(source.slice(start, end))}})`, { mode: 'transform' }), context);
  const mounted = new Map();
  let seen, scope, loop, nextInstance = 0, display;
  const bind = (name, argument) => {
    const key = `${scope}/${name}`;
    seen.add(key);
    if (!mounted.has(key)) mounted.set(key, { instance: ++nextInstance, argument });
    display[name] = mounted.get(key);
  };
  for (const name of ['ListingContent', 'DetailContent', 'HomeContent', 'DownloadStatus']) {
    page[name] = argument => bind(name, argument);
  }
  page.AccessPageContent = (message, label, detail) => bind('AccessPageContent', { message, label, detail });
  page.SearchBar = () => {};
  page.UnsupportedContent = () => {};
  context.Column = (...args) => {
    if (typeof args.at(-1) === 'function') args.at(-1)();
    const modifiers = new Proxy({}, { get: () => () => modifiers });
    return modifiers;
  };
  context.ForEach = (values, create, keyFor) => {
    const parent = scope, id = ++loop;
    for (let index = 0; index < values.length; index++) {
      scope = `${parent}/loop${id}:${keyFor ? keyFor(values[index], index) : index}`;
      create(values[index], index);
    }
    scope = parent;
  };
  return () => {
    seen = new Set(); scope = 'native'; loop = 0; display = {};
    render.call(page);
    for (const key of mounted.keys()) if (!seen.has(key)) mounted.delete(key);
    return display;
  };
}

function fixture(base = home, initialUrl = detailUrl, savedPosition = 0) {
  let live = initialUrl;
  let raw = '';
  let nextTimer = 0;
  const timers = new Map(), writes = [];
  const context = vm.createContext({
    setTimeout: (callback, delay) => { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
    clearTimeout: id => timers.delete(id), Log: { i() {}, w() {} }, promptToast() {},
    createNexusPageScript: () => '', createDiscuzPageScript: () => '',
    SiteLibraryPrefs: { readPosition: () => savedPosition, read: () => [], visit: async () => {},
      savePosition: async (_context, base, url, offset) => { writes.push({ base, url, offset }); } }
  });
  for (const file of ['discuz/DiscuzSitePolicy', 'nexus/NexusSitePolicy', 'nexus/NexusReaderSession']) {
    const body = readFileSync(new URL(`services/site/${file}.ets`, root), 'utf8').replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(body, { mode: 'transform' }), context);
  }
  const methods = source.slice(source.indexOf('  private headerTitle()'), source.lastIndexOf('}'));
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page {${methods}}; Page`, { mode: 'transform' }), context);
  const Session = vm.runInContext('NexusReaderSession', context);
  const page = Object.assign(new Page(), {
    url: base, active: true, loading: false, refreshing: false, page: undefined, primaryRoot: true,
    loadTimer: -1, documentTimer: -1, extractionSerial: 0, pendingDocumentUrl: '', terminalDocumentError: false,
    failureTitle: '', failureDetail: '', libraryActive: false, webMode: false, webFallback: false, interactiveWeb: false,
    session: new Session(initialUrl), scrollPositions: new Map(), pendingScrollOffset: -1, restoreTimer: -1,
    restoreInProgress: false, progressUrl: '', resumeOffset: 0, downloadTimer: -1, downloadSerial: 0,
    scroller: { offset: 420, currentOffset() { return { yOffset: this.offset }; }, scrollTo({ yOffset }) { this.offset = yOffset; } },
    canReadAccount: () => true, getUIContext: () => ({ getHostContext: () => ({}) }),
    controller: { getUrl: () => live, getOriginalUrl: () => live, runJavaScript: async () => raw,
      refresh() {}, loadUrl(url) { live = url; } },
    readAccountSnapshot() {}, onConsumeBack: () => false
  });
  for (const match of source.matchAll(/@State private (\w+): number = (\d+);/g)) page[match[1]] = Number(match[2]);
  const render = mountedSurface(context, page);
  return { page, render, context, timers, writes, async accept(document) {
    live = document.url || live;
    raw = JSON.stringify(document);
    page.extractDocument(page.session.token(), live);
    await settle();
  } };
}

function document(kind = 'detail', changes = {}) {
  return { kind, url: detailUrl, title: 'Original title', meta: 'Original metadata',
    items: [], blocks: [{ type: 'postHeader', text: 'Same author and floor', url: '' },
      { type: 'text', text: 'Original body', url: '' },
      { type: 'image', text: '', url: 'https://img.example.org/old.png', width: 640, height: 480 }],
    pages: [], actions: [], featured: [], categories: [], sorts: [], ...changes };
}

test('refresh replaces the mounted detail including same-floor text, images, metadata and pagination', async () => {
  const view = fixture();
  await view.accept(document());
  const initial = view.render().DetailContent;
  view.page.refresh();
  assert.equal(view.render().DetailContent.instance, initial.instance, 'loading retains the current readable subtree');
  const updated = document('detail', { title: 'Updated title', meta: 'Updated metadata',
    blocks: [{ type: 'postHeader', text: 'Same author and floor', url: '' },
      { type: 'text', text: 'Updated body', url: '' },
      { type: 'image', text: '', url: 'https://img.example.org/new.png', width: 900, height: 600 }],
    pages: [{ title: '2', url: `${home}details.php?id=42&page=1` }], actions: ['download'] });
  await view.accept(updated);
  const visible = view.render().DetailContent;
  assert.equal(visible.argument.title, 'Updated title');
  assert.equal(visible.argument.meta, 'Updated metadata');
  assert.equal(visible.argument.blocks[1].text, 'Updated body');
  assert.equal(visible.argument.blocks[2].url, 'https://img.example.org/new.png');
  assert.deepEqual(plain(visible.argument.pages), [{ title: '2', url: `${home}details.php?id=42&page=1` }]);
  assert.deepEqual(plain(visible.argument.actions), ['download']);
  assert.notEqual(visible.instance, initial.instance, 'all nested by-value builders receive the new projection');
  assert.equal(view.page.scroller.offset, 420, 'the document subtree must not reset the outer reader offset');
});

test('identical probes retain the mounted subtree and its image instances', async () => {
  const view = fixture();
  await view.accept(document());
  const initial = view.render().DetailContent.instance;
  await view.accept(document());
  assert.equal(view.render().DetailContent.instance, initial);
  await view.accept(document());
  assert.equal(view.render().DetailContent.instance, initial);
});

test('a later complete document displays new same-floor blocks after an early projection', async () => {
  const view = fixture();
  await view.accept(document('detail', { blocks: [{ type: 'text', text: 'First part', url: '' }] }));
  view.render();
  await view.accept(document('detail', { blocks: [{ type: 'text', text: 'First part', url: '' },
    { type: 'text', text: 'Late complete part', url: '' }] }));
  assert.equal(view.render().DetailContent.argument.blocks[1]?.text, 'Late complete part');
});

test('listing refresh updates existing row metadata, recommendations and list paging', async () => {
  const view = fixture();
  const item = { title: 'Original row', meta: 'Replies 1', url: detailUrl };
  const listing = document('listing', { url: `${home}torrents.php`, blocks: [], items: [item] });
  await view.accept(listing); view.render();
  await view.accept({ ...listing, meta: 'Updated listing', items: [{ ...item, title: 'Updated row', meta: 'Replies 2' }],
    featured: [{ ...item, title: 'Updated cover', imageUrl: 'https://img.example.org/new.png' }],
    pages: [{ title: '2', url: `${home}torrents.php?page=1` }] });
  const visible = view.render().ListingContent.argument;
  assert.equal(visible.meta, 'Updated listing');
  assert.equal(visible.items[0].title, 'Updated row');
  assert.equal(visible.items[0].meta, 'Replies 2');
  assert.equal(visible.featured[0].imageUrl, 'https://img.example.org/new.png');
  assert.equal(visible.pages[0].url, `${home}torrents.php?page=1`);
});

test('home refresh replaces announcement and recommendation data', async () => {
  const view = fixture();
  const initial = document('home', { url: home });
  await view.accept(initial); view.render();
  await view.accept({ ...initial, blocks: [{ type: 'text', text: 'Updated announcement', url: '' }],
    items: [{ title: 'Updated home cover', meta: '', url: detailUrl, imageUrl: 'https://img.example.org/new.png' }] });
  const visible = view.render().HomeContent.argument;
  assert.equal(visible.blocks[0].text, 'Updated announcement');
  assert.equal(visible.items[0].title, 'Updated home cover');
});

test('Discuz refresh replaces selected categories and sort choices with unchanged filter URLs', async () => {
  const base = 'https://www.52pojie.cn/';
  const board = `${base}forum-16-1.html`;
  const categoryUrl = `${base}forum.php?mod=forumdisplay&fid=16&filter=typeid&typeid=2`;
  const orderUrl = `${base}forum.php?mod=forumdisplay&fid=16&orderby=dateline`;
  const view = fixture(base, board);
  const listing = document('listing', { url: board, blocks: [],
    categories: [{ title: 'Tools', url: categoryUrl, selected: false }],
    sorts: [{ title: 'Latest', url: orderUrl, selected: false }] });
  await view.accept(listing); view.render();
  await view.accept({ ...listing,
    categories: [{ title: 'Tools updated', url: categoryUrl, selected: true }],
    sorts: [{ title: 'Latest updated', url: orderUrl, selected: true }] });
  const visible = view.render().ListingContent.argument;
  assert.equal(visible.categories[0].title, 'Tools updated');
  assert.equal(visible.categories[0].selected, true);
  assert.equal(visible.sorts[0].title, 'Latest updated');
  assert.equal(visible.sorts[0].selected, true);
});

test('a repeated access document updates its visible permission explanation', async () => {
  const view = fixture();
  await view.accept(document('login', { url: '', meta: 'Original explanation' })); view.render();
  await view.accept(document('login', { url: '', meta: 'Updated explanation' }));
  assert.equal(view.render().AccessPageContent.argument.detail, 'Updated explanation');
});

test('new navigation and back remount the correct document even when the projection is identical', async () => {
  const view = fixture();
  await view.accept(document());
  const initial = view.render().DetailContent.instance;
  view.page.navigateTo(`${home}details.php?id=99`);
  assert.equal(view.render().DetailContent, undefined);
  await view.accept(document('detail', { url: `${home}details.php?id=99`, title: 'Another document' }));
  assert.equal(view.render().DetailContent.argument.title, 'Another document');
  assert.equal(view.page.consumeBack(), true);
  assert.equal(view.render().DetailContent, undefined);
  await view.accept(document());
  assert.equal(view.render().DetailContent.argument.title, 'Original title');
  assert.notEqual(view.render().DetailContent.instance, initial);
});

test('download status changes from progress to completed save controls on the same mounted reader', () => {
  const view = fixture();
  view.page.downloadEvent = { state: 'downloading', progress: 15, fileName: '', filePath: '', message: 'Downloading' };
  const initial = view.render().DownloadStatus;
  view.page.downloadEvent = { state: 'complete', progress: 100, fileName: 'sample.torrent', filePath: '/cache/sample.torrent', message: 'Complete' };
  const visible = view.render().DownloadStatus;
  assert.equal(visible.argument.state, 'complete');
  assert.equal(visible.argument.fileName, 'sample.torrent');
  assert.equal(visible.argument.progress, 100);
  assert.notEqual(visible.instance, initial.instance);
  assert.equal(view.render().DownloadStatus.instance, visible.instance, 'unchanged status does not remount');
});

// Exercise NexusImage's actual reset/complete/dispose methods. The only layout
// substitute is Scroll's documented clamping to content height minus viewport.
// Three width-300, height-1200 images temporarily become height 200 each after
// remount because the DOM did not provide dimensions, reducing maxOffset to 300.
function imageLayout(view) {
  const imageSource = readFileSync(new URL('views/components/NexusImage.ets', root), 'utf8');
  const methods = imageSource.slice(imageSource.indexOf('  aboutToAppear()'), imageSource.indexOf('  build()'));
  view.context.PublicSiteImageCache = { supports: () => false };
  const Image = vm.runInContext(stripTypeScriptTypes(`class Image {${methods}}; Image`, { mode: 'transform' }), view.context);
  const handlers = Array.from(source.matchAll(/\.onAreaChange\(\(\) => (.+)\)/g), match =>
    vm.runInContext(stripTypeScriptTypes(`(function(revision: number) {${match[1]};})`, { mode: 'transform' }), view.context));
  let instance, images = [], maximum = 0;
  const scrollCalls = [];
  view.page.scroller.scrollTo = function({ yOffset }) {
    scrollCalls.push(yOffset);
    this.offset = Math.min(maximum, yOffset);
  };
  const applyLayout = (revision = view.page.pageRenderRevision) => {
    maximum = Math.max(0, images.reduce((height, image) => height + 300 / image.ratio, 0) - 300);
    view.page.scroller.offset = Math.min(maximum, view.page.scroller.offset);
    for (const handler of handlers) handler.call(view.page, revision);
  };
  return {
    scrollCalls,
    get images() { return images; },
    get maximum() { return maximum; },
    mount() {
      const surface = view.render().DetailContent;
      if (surface?.instance !== instance) {
        for (const image of images) image.aboutToDisappear();
        images = (surface?.argument.blocks ?? []).filter(block => block.type === 'image').map(block => {
          const image = Object.assign(new Image(), { url: block.url, imageWidth: block.width ?? 0, imageHeight: block.height ?? 0,
            active: false, visible: false, attempt: 0, timerSerial: 0, loadTimer: -1, publicFile: '', publicLoading: false,
            getUIContext: () => ({ getHostContext: () => ({}) }) });
          image.aboutToAppear();
          return image;
        });
        instance = surface?.instance;
      }
      applyLayout();
    },
    decode() {
      for (const image of images) image.completeImage(image.attempt, 300, 1200, 1);
      applyLayout();
    },
    applyLayout
  };
}

const imageDocument = (meta = 'Original metadata') => document('detail', { meta,
  blocks: [1, 2, 3].map(index => ({ type: 'image', text: '', url: `https://img.example.org/tall-${index}.png` })) });

async function readingImages() {
  const view = fixture();
  const layout = imageLayout(view);
  await view.accept(imageDocument()); layout.mount(); layout.decode();
  view.page.onReaderTouch(); view.page.scroller.offset = 2400; view.page.onReadingScrollStop();
  assert.deepEqual(view.writes.map(write => write.offset), [2400]);
  return { view, layout };
}

test('same-document remount waits for new image layout and never persists its temporary clamp', async () => {
  const { view, layout } = await readingImages();
  const oldImages = layout.images;
  const priorCalls = layout.scrollCalls.length;
  await view.accept(imageDocument('Updated metadata'));
  assert.equal(view.page.scroller.offset, 2400);
  assert.equal(layout.scrollCalls.length, priorCalls, 'accepting DOM must not scroll against the still-old layout');
  view.page.restoreReadingPosition();
  assert.equal(layout.scrollCalls.length, priorCalls, 'an old outer layout callback must not consume the new restore target');
  layout.mount();
  assert.notEqual(layout.images[0], oldImages[0]);
  assert.equal(oldImages[0].active, false);
  assert.equal(layout.maximum, 300);
  assert.equal(view.page.scroller.offset, 300);
  view.page.onReadingScrollStop();
  assert.deepEqual(view.writes.map(write => write.offset), [2400], 'temporary image collapse must not overwrite reading progress');
  layout.decode();
  assert.equal(view.page.scroller.offset, 2400);
  assert.equal(view.page.pendingScrollOffset, -1);
  view.page.onReadingScrollStop();
  assert.equal(view.writes.at(-1).offset, 2400);
});

test('identical probes keep decoded image components and the current reading position', async () => {
  const { view, layout } = await readingImages();
  const images = layout.images;
  await view.accept(imageDocument()); layout.mount();
  assert.equal(layout.images, images);
  assert.equal(images[0].ratio, 0.25);
  assert.equal(view.page.scroller.offset, 2400);
  assert.equal(view.page.pendingScrollOffset, -1);
});

test('touch cancels a pending remount restore before the images expand', async () => {
  const { view, layout } = await readingImages();
  await view.accept(imageDocument('Updated metadata')); layout.mount();
  view.page.onReaderTouch();
  view.page.scroller.offset = 150;
  view.page.onReadingScrollStop();
  layout.decode();
  assert.equal(view.page.scroller.offset, 150);
  assert.equal(view.page.pendingScrollOffset, -1);
  assert.equal(view.writes.at(-1).offset, 150);
});

test('pausing during remount retains an explicit resume offer instead of a clamped position', async () => {
  const { view, layout } = await readingImages();
  await view.accept(imageDocument('Updated metadata')); layout.mount();
  view.page.pauseReading();
  assert.equal(view.page.resumeOffset, 2400);
  layout.decode();
  view.page.onReadingScrollStop();
  assert.equal(view.page.scroller.offset, 300);
  assert.deepEqual(view.writes.map(write => write.offset), [2400]);
  view.page.resumeReading();
  assert.equal(view.page.scroller.offset, 2400);
});

test('navigation cancels the old remount target and late layout cannot move the new document', async () => {
  const { view, layout } = await readingImages();
  await view.accept(imageDocument('Updated metadata')); layout.mount();
  const revision = view.page.pageRenderRevision;
  view.page.navigateTo(`${home}details.php?id=99`); layout.mount();
  assert.equal(view.page.pendingScrollOffset, -1);
  await view.accept({ ...imageDocument(), url: `${home}details.php?id=99` });
  layout.mount(); layout.decode(); layout.applyLayout(revision);
  assert.equal(view.page.scroller.offset, 0);
  assert.equal(view.writes.filter(write => write.url === detailUrl).at(-1).offset, 2400);
});

test('an unaccepted saved resume offer survives image remount without scrolling or writing', async () => {
  const view = fixture(home, detailUrl, 2400), layout = imageLayout(view);
  view.page.scroller.offset = 0;
  await view.accept(imageDocument()); layout.mount(); layout.decode();
  assert.equal(view.page.resumeOffset, 2400);
  await view.accept(imageDocument('Updated metadata')); layout.mount();
  view.page.onReadingScrollStop(); layout.decode(); view.page.onReadingScrollStop();
  assert.equal(view.page.scroller.offset, 0);
  assert.equal(view.page.resumeOffset, 2400);
  assert.equal(view.page.pendingScrollOffset, -1);
  assert.deepEqual(view.writes, []);
});

test('an existing restore target takes precedence over the clamped offset across another remount', async () => {
  const view = fixture(), layout = imageLayout(view);
  await view.accept(imageDocument()); layout.mount();
  view.page.resumeOffset = 3000;
  view.page.resumeReading();
  assert.equal(view.page.scroller.offset, 300);
  const timer = view.page.restoreTimer;
  await view.accept(imageDocument('Updated metadata')); layout.mount();
  assert.equal(view.page.pendingScrollOffset, 3000);
  assert.equal(view.page.restoreTimer, timer, 'another projection must not extend the bounded restoration');
  layout.decode();
  assert.equal(view.page.scroller.offset, 3000);
  assert.equal(view.page.pendingScrollOffset, -1);
});

test('remount restoration expires even when no subsequent area change arrives', async () => {
  const { view, layout } = await readingImages();
  await view.accept(imageDocument('Updated metadata'));
  const timeout = view.timers.get(view.page.restoreTimer);
  assert.equal(timeout?.delay, 10000);
  timeout.callback();
  assert.equal(view.page.pendingScrollOffset, -1);
  layout.mount(); layout.decode();
  assert.equal(view.page.scroller.offset, 300);
});

for (const coveredBy of ['image viewer', 'My page']) {
  test(`a late projection after opening ${coveredBy} retains the last confirmed position as an explicit offer`, async () => {
    const { view, layout } = await readingImages();
    view.page.onReaderTouch(); // The tap that opens the overlay must not become a later reader scroll.
    view.page.pauseReading();
    if (coveredBy === 'image viewer') view.page.canReadAccount = () => false;
    else view.page.libraryActive = true;
    const writesBefore = view.writes.length;
    const scrollsBefore = layout.scrollCalls.length;
    await view.accept(imageDocument('Late while covered')); layout.mount();
    assert.equal(view.page.scroller.offset, 300);
    view.page.onReadingScrollStop(); layout.decode();
    assert.equal(layout.scrollCalls.length, scrollsBefore, 'a covered document never scrolls itself');
    assert.equal(view.writes.length, writesBefore, 'hidden layout never saves its clamped position');
    view.page.canReadAccount = () => true;
    view.page.libraryActive = false;
    layout.applyLayout(); view.page.onReadingScrollStop();
    assert.equal(view.page.resumeOffset, 2400);
    assert.equal(view.page.scroller.offset, 300, 'returning waits for an explicit continue action');
    assert.equal(view.writes.length, writesBefore, 'returning does not persist the temporary clamp');
    view.page.resumeReading();
    assert.equal(view.page.scroller.offset, 2400);
    view.page.onReadingScrollStop();
    assert.equal(view.writes.at(-1).offset, 2400);
  });

  test(`an unaccepted resume offer takes precedence over older confirmed position while covered by ${coveredBy}`, async () => {
    const { view, layout } = await readingImages();
    view.page.resumeOffset = 3000;
    view.page.onReaderTouch();
    view.page.pauseReading();
    if (coveredBy === 'image viewer') view.page.canReadAccount = () => false;
    else view.page.libraryActive = true;
    const writesBefore = view.writes.length;
    await view.accept(imageDocument('Late with unaccepted offer')); layout.mount(); layout.decode();
    view.page.canReadAccount = () => true;
    view.page.libraryActive = false;
    view.page.onReadingScrollStop();
    assert.equal(view.page.resumeOffset, 3000);
    assert.equal(view.writes.length, writesBefore);
    view.page.resumeReading();
    assert.equal(view.page.scroller.offset, 3000);
  });
}
