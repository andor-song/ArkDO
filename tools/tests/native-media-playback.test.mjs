import test from 'node:test';
import assert from 'node:assert/strict';
import { readEts, uiFixture, lower, method } from './helpers/arkui-vm.mjs';
import { mediaFixture, forumFile, tick, deferred } from './helpers/native-media-network.mjs';

// Break caught: a remote media URL reaches an OS player instead of the
// controlled native transfer, bypassing strict DNS, MIME and credential policy.
function playback(name, src = 'https://external.test/media.mp4?keep=1#time') {
  const download = deferred(), opened = [], networkSources = [], creations = [], pages = [], logs = [], closed = [];
  download.promise.catch(() => {}); // Old direct-play branches never observe this controlled-transfer promise.
  const f = uiFixture({
    canIUse: () => true,
    AppConstants: { BASE_URL: 'https://linux.do' }, Log: { i() {}, e: value => logs.push(value) },
    ON_DARK_FG: '#fff', BRAND_BLUE: '#00f', $rawfile: value => value,
    ImageFit: { Contain: 0 }, ImageRenderMode: { Template: 0 },
    VideoController: class { pause() {} },
    fileUri: { getUriFromPath: path => 'file://' + path },
    fs: { OpenMode: { READ_ONLY: 0 }, openSync(path) { opened.push(path); return { fd: 7 }; },
      closeSync: file => closed.push(file.fd) },
    url: { URL: { parseURL: value => new URL(value) } },
    media: { createMediaSourceWithUrl: url => url, async createAVPlayer() {
      const player = { on() {}, async release() {}, setMediaSource: source => networkSources.push(source) };
      creations.push(player); return player;
    } }
  });
  for (const node of ['Image', 'Slider', 'Video']) f.context[node] = f.component(node);
  f.load('services/content/MediaPlaybackCoordinator');
  f.load('services/content/MediaSource');
  f.load('services/content/WebAddress');
  const code = readEts(`views/components/${name}`)
    .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace('@Component', '').replace('export struct', 'class')
    .replaceAll('@State ', '').replaceAll('@Builder', '');
  const page = f.run(`(() => { ${lower(code)}\nreturn new ${name}(); })()`);
  page.src = src;
  page.onResolveMedia = () => download.promise;
  page.onOpenSource = value => pages.push(value);
  page.aboutToAppear();
  return { f, page, download, opened, networkSources, creations, pages, logs, closed,
    start: () => name === 'AudioPlayer' ? page.onPrimaryTap() : page.start() };
}

for (const missing of ['AVPlayer', 'Core']) {
  test(`missing ${missing} cannot start an audio download, silence another player or force a webpage`, async () => {
    const h = playback('AudioPlayer', forumFile);
    h.f.context.canIUse = key => key !== `SystemCapability.Multimedia.Media.${missing}`;
    let reads = 0, paused = 0;
    const coordinator = h.f.run('MediaPlaybackCoordinator');
    coordinator.notifyStarted(coordinator.register(() => paused++));
    h.page.onResolveMedia = async () => { reads++; return '/fake.mp3'; };
    h.start(); await tick();
    assert.equal(reads, 0); assert.equal(paused, 0); assert.equal(h.creations.length, 0);
    assert.equal(h.page.status, 'error'); assert.equal(h.pages.length, 0);
    h.page.build(); assert.ok(h.f.nodes.some(n => n.name === 'Text' && n.args[0] === '此设备不支持音频播放'));
    h.page.aboutToDisappear();
  });
}

test('unavailable or failing native seek restores audio position without leaking SDK detail', async () => {
  const h = playback('AudioPlayer', forumFile);
  h.f.context.SliderChangeMode = { Begin: 1, Moving: 2, End: 3 };
  h.f.context.media.SeekMode = { SEEK_CLOSEST: 2 };
  let seeks = 0;
  h.page.status = 'paused'; h.page.durationMs = 4000; h.page.currentMs = 1500;
  h.page.player = { seek() { seeks++; throw Error('file:///private.mp3'); } };
  for (const supported of [false, true]) {
    h.f.context.canIUse = () => supported;
    h.page.onSliderChange(35, 1); h.page.onSliderChange(70, 2); h.page.onSliderChange(75, 3);
    assert.equal(h.page.currentMs, 1500); assert.equal(h.page.seeking, false); assert.equal(h.page.status, 'paused');
    assert.equal(seeks, Number(supported)); assert.doesNotMatch(h.logs.join(' '), /private/);
  }
  const seek = []; h.page.player = { seek: (...args) => seek.push(args) };
  h.page.onSliderChange(35, 1); h.page.onSliderChange(75, 3);
  assert.deepEqual(seek, [[3000, 2]]); assert.equal(h.page.currentMs, 3000);
  h.page.aboutToDisappear();
});

// Break caught: tapping the explicit webpage also restarts native download
// through its ancestor. ArkUI ClickEvent has no DOM stopPropagation method.
test('video error separates native retry from the explicit webpage action', async () => {
  const h = playback('VideoPlayer');
  let transfers = 0;
  h.page.onResolveMedia = () => { transfers++; return h.download.promise; };
  h.start(); h.download.reject(new Error('unavailable')); await tick();
  h.page.build();
  const retry = h.f.nodes.find(node => node.name === 'Button' && node.args[0] === '重试加载');
  const webpage = h.f.nodes.find(node => node.name === 'Button' && node.args[0] === '在应用内查看');
  assert.ok(retry, 'native retry remains an explicit separate action');
  assert.ok(webpage);
  webpage.props.onClick({});
  for (let parent = webpage.parent; parent; parent = parent.parent) parent.props.onClick?.({});
  assert.equal(transfers, 1);
  assert.equal(h.page.status, 'error');
  assert.equal(h.pages.length, 1);
  retry.props.onClick({});
  for (let parent = retry.parent; parent; parent = parent.parent) parent.props.onClick?.({});
  assert.equal(transfers, 2, 'one explicit native retry, no ancestor duplicate');
  await tick();
  h.page.aboutToDisappear();
});

for (const name of ['AudioPlayer', 'VideoPlayer']) {
  test(`${name} shows a safe storage message and clears it on retry even if the next error contains a URL`, async t => {
    const transport = mediaFixture(t), h = playback(name, forumFile);
    transport.f.context.fs.writeSync = () => { throw new Error('failed at ' + transport.root); };
    h.page.onResolveMedia = url => transport.bridge.downloadMedia(url);
    h.start(); await tick(); h.page.build();
    const texts = () => h.f.nodes.filter(n => n.name === 'Text').map(n => n.args[0]).join(' ');
    assert.match(texts(), /文件保存失败，请检查存储空间/);
    assert.equal(transport.wire.length, 1); assert.equal(h.pages.length, 0);
    const before = h.f.nodes.length;
    h.page.onResolveMedia = async () => { throw new Error('文件保存失败，请检查存储空间 https://private.test/?token=hidden'); };
    h.start(); await tick(); h.page.build();
    assert.doesNotMatch(JSON.stringify(h.f.nodes.slice(before).map(n => n.args[0])), /文件保存失败|private.test|hidden/);
    assert.equal(texts().includes(transport.root), false); assert.equal(h.logs.join('\n').includes(transport.root), false);
    assert.equal(h.pages.length, 0); h.page.aboutToDisappear();
  });

  for (const src of [forumFile, 'https://external.test/media.mp4', '//cdn.example.test/song.mp3', 'http://example.test/a.mp4']) {
    test(`${name} waits for the native local file for ${src}`, async () => {
      const h = playback(name, src);
      h.start(); await tick();
      assert.equal(h.page.status, 'loading');
      assert.equal(h.creations.length, 0);
      assert.equal(h.page.localUri ?? '', '');
      h.download.resolve('/sandbox/media_cache/validated.bin'); await tick();
      assert.deepEqual(h.networkSources, []);
      if (name === 'AudioPlayer') {
        assert.deepEqual(h.opened, ['/sandbox/media_cache/validated.bin']);
        assert.equal(h.creations[0].fdSrc.fd, 7);
      } else {
        assert.equal(h.page.localUri, 'file:///sandbox/media_cache/validated.bin');
        assert.equal(h.page.status, 'ready');
      }
      h.page.aboutToDisappear();
    });
  }

  for (const path of ['https://evil.test/stream', 'http://evil.test/stream', '//evil.test/stream',
    'file:///sandbox/a', 'relative.mp4', '/sandbox/../private', '/sandbox/a?network', '/sandbox/a\nsecret', '/', '/sandbox/']) {
    test(`${name} rejects a non-committed/local resolver result ${JSON.stringify(path)}`, async () => {
      const h = playback(name, forumFile);
      h.start(); h.download.resolve(path); await tick();
      assert.equal(h.page.status, 'error');
      assert.deepEqual(h.opened, []);
      assert.deepEqual(h.networkSources, []);
      assert.equal(h.creations.length, 0);
      assert.equal(h.page.localUri ?? '', '');
      h.page.aboutToDisappear();
    });
  }

  test(`${name} offers a manual in-app page after failure, never an automatic network fallback`, async () => {
    const h = playback(name);
    h.start(); h.download.reject(new Error('secret URL https://private.test/?token=hidden')); await tick();
    assert.equal(h.page.status, 'error');
    assert.deepEqual(h.pages, []);
    assert.deepEqual(h.networkSources, []);
    assert.equal(h.creations.length, 0);
    h.page.build();
    const action = h.f.nodes.find(node => node.name === 'Button' && node.args[0] === '在应用内查看');
    assert.ok(action, 'rendered explicit webpage action');
    action.props.onClick({ stopPropagation() {} });
    assert.deepEqual(h.pages, ['https://external.test/media.mp4?keep=1#time']);
    assert.equal(h.logs.join('\n').includes('token=hidden'), false);
    h.page.aboutToDisappear();
    action.props.onClick({ stopPropagation() {} });
    assert.equal(h.pages.length, 1, 'a retired component cannot navigate');
  });

  for (const src of ['javascript:alert(1)', 'https://u:p@example.test/a', '/ok\nInjected: data']) {
    test(`${name} does not navigate an unsafe failed source ${JSON.stringify(src)}`, async () => {
      const h = playback(name, src);
      h.start(); h.download.reject(new Error('unsupported')); await tick();
      h.page.build();
      const action = h.f.nodes.find(node => node.name === 'Button' && node.args[0] === '在应用内查看');
      assert.ok(action);
      action.props.onClick({ stopPropagation() {} });
      assert.deepEqual(h.pages, []);
      h.page.aboutToDisappear();
    });
  }

  test(`${name} cannot use an external player to escape strict native DNS failure`, async t => {
    const transport = mediaFixture(t), h = playback(name, forumFile);
    transport.state.addresses = [];
    h.page.onResolveMedia = url => transport.bridge.downloadMedia(url);
    h.start(); await tick();
    assert.equal(h.page.status, 'error');
    h.page.build();
    assert.ok(h.f.nodes.some(n => n.name === 'Text' && n.args[0] === '域名解析失败，请检查 DoH 设置'));
    assert.equal(transport.wire.length, 0);
    assert.equal(transport.web.length, 0);
    assert.equal(h.creations.length, 0);
    assert.deepEqual(h.networkSources, []);
    assert.deepEqual(h.pages, []);
    h.page.aboutToDisappear();
  });

  // The real rich-content builder instantiates the real child; only ArkUI's
  // component constructor boundary is adapted to run outside HarmonyOS.
  test(`rich-content ${name} fallback reaches the owning page only on the rendered button`, () => {
    const h = playback(name);
    const child = h.page;
    h.f.context[name] = props => {
      Object.assign(child, props);
      child.status = 'error';
      child.build();
    };
    const source = readEts('views/components/PostRichContent');
    const builder = name === 'AudioPlayer' ? 'AudioBlock' : 'VideoBlock';
    const parent = h.f.run(lower(`new class {
      onResolveMedia = async () => '/sandbox/valid';
      onOpenLink = (value: string) => {};
      hasImageSize() { return false; }
      ${method(source, builder)}
    }()`));
    parent.onOpenLink = value => h.pages.push(value);
    parent[builder]({ src: 'https://example.test/media?query=1#position' }, 0);
    assert.deepEqual(h.pages, []);
    const action = h.f.nodes.find(node => node.name === 'Button' && node.args[0] === '在应用内查看');
    assert.ok(action);
    action.props.onClick({ stopPropagation() {} });
    assert.deepEqual(h.pages, ['https://example.test/media?query=1#position']);
    child.aboutToDisappear();
  });
}
