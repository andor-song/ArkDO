import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
function method(source, name) {
  const start = source.search(new RegExp(`^  (?:private )?${name}\\(`, 'm'));
  assert.ok(start >= 0, `production method ${name}`);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
function closing(s, start, open, close) {
  let depth = 0, quote = '';
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
    else if (['"', "'", '`'].includes(c)) quote = c;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  throw Error('Unbalanced ArkUI container');
}
function lower(s) {
  s = s.replace(/^\s*\/\/.*$/gm, '').replaceAll('$$this.', 'this.');
  const edits = [];
  for (const m of s.matchAll(/\b(?:Stack|Column|Row|Button)\(/g)) {
    const open = m.index + m[0].length - 1, end = closing(s, open, '(', ')');
    const block = end + 1 + s.slice(end + 1).match(/^\s*/)[0].length;
    if (s[block] !== '{') continue;
    const close = closing(s, block, '{', '}');
    edits.push([end, block + 1, `${s.slice(open + 1, end).trim() ? ', ' : ''}() => {`], [close, close + 1, '})']);
  }
  for (const [a,b,v] of edits.sort((a,b) => b[0] - a[0])) s = s.slice(0,a) + v + s.slice(b);
  return s;
}
function fixture(kind, density = 2) {
  const source = read(`views/components/${kind}.ets`), nodes = [], storage = new Map(), states = new Map();
  const inert = new Proxy(() => inert, { get: () => inert });
  const windowBoundary = { AvoidAreaType: { TYPE_SYSTEM: 0, TYPE_KEYBOARD: 1 },
    getLastWindow: async () => ({ getWindowAvoidArea: () => ({ bottomRect: { height: 0 } }), on() {} }) };
  const context = vm.createContext({ $r: v => v, Log: { i() {} }, window: windowBoundary,
    KeyboardAvoidMode: { NONE: 0 }, SHADOW_SOFT: '',
    FontWeight: {}, HitTestMode: {}, Curve: {}, Alignment: {}, VerticalAlign: {}, ButtonType: {}, Color: {},
    TransitionEffect: inert, TransitionEdge: {}, SafeAreaType: {}, SafeAreaEdge: {}, EnterKeyType: {},
    ON_DARK_FG: '', SCRIM: '', INPUT_MIN_HEIGHT: 44, INPUT_MAX_HEIGHT: 160,
    IMMERSIVE_PANEL_BLUR_RADIUS: 12, COMPOSER_GEOMETRY_ID: '', INPUT_FOCUS_ID: '',
    NotificationEventBus: { current: () => ({ unread: 1, highPriority: 0 }), subscribe: () => () => {} }
  });
  vm.runInContext(stripTypeScriptTypes(read('common/utils/ImmersiveWindow.ets').split('\n').filter(l => l.startsWith('export const ')).join('\n').replaceAll('export ', '')), context);
  if (kind === 'MessageCutoutCapsule') {
    vm.runInContext(stripTypeScriptTypes(source.split('\n').filter(l => /^const \w+: number = /.test(l)).join('\n')), context);
  }
  for (const name of ['Stack','Column','Row','Button','SymbolGlyph','Text','TextArea','FaIconView','EmojiPicker','Blank','LoadingProgress']) {
    context[name] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type: name, args, props: {} }; nodes.push(node); children?.();
      let mods; mods = new Proxy({}, { get: (_, prop) => (...a) => { node.props[prop] = a[0]; return mods; } }); return mods;
    };
  }
  const names = kind === 'MessageCutoutCapsule' ? ['aboutToAppear','aboutToDisappear','build','hasCutout','capsuleCenterX','capsuleTop','formatCount'] : ['aboutToAppear','build','activeBottomOffset'];
  const Klass = vm.runInContext(stripTypeScriptTypes(`class Runtime { ${names.map(n => lower(method(source,n))).join('\n')} }; Runtime`, { mode: 'transform' }), context);
  const page = Object.assign(new Klass(), { getUIContext: () => ({ px2vp: v => v / density, setKeyboardAvoidMode() {}, getHostContext() { return {}; } }),
    accent: { fill: '#1264C5' }, initialText: '', richEmojiMode: false, hintText: '', mentionSuggestions: [], showExpand: false,
    text: '', keyboardHeight: 0, showEmojiKeyboard: false, emojiPanelHeight: 300, unread: 1, highPriority: 0,
    canSubmit: () => false, emojiToggleIcon: () => ({}), replyIcon: () => ({}), onOpen() {}, onLeadingEdgeChange() {} });
  let renderEnabled = false;
  const render = () => { nodes.length = 0; page.build(); renderEnabled = true; };
  // Wire only the actual ArkUI scalar declarations. A plain field intentionally
  // does not invalidate the rendered tree; StorageProp follows shared insets.
  for (const m of source.matchAll(/^\s*(?:(@State)|@StorageProp\((\w+)\))?\s*private (\w+): number = ([\d.]+);/gm)) {
    const [,state,key,name,value] = m;
    if (state || key) {
      const storageKey = key ? vm.runInContext(key,context) : name;
      const map = key ? storage : states; map.set(storageKey, Number(value));
      Object.defineProperty(page,name,{get: () => map.get(storageKey), set: v => { map.set(storageKey,v); if(renderEnabled) render(); }});
    } else page[name] = Number(value);
  }
  page.unread = 1;
  if (kind === 'MessageCutoutCapsule') {
    const bus = read('services/notification/NotificationEventBus.ets')
      .replace(/^import .*$/gm, '').replaceAll('export ', '');
    context.NotificationEventBus = vm.runInContext(stripTypeScriptTypes(`(() => { ${bus}
      return NotificationEventBus; })()`, { mode: 'transform' }), context);
    context.LOG_TAG = '[cutout]';
  }
  return { page, nodes, render, bus: context.NotificationEventBus, setInset(v) { storage.set('sysBottomInsetVp',v); if(renderEnabled) render(); },
    area(width) { nodes.find(n => n.type === 'Stack')?.props.onAreaChange?.({}, {width,height:800}); },
    badge(width) { nodes.find(n => n.type === 'Row')?.props.onAreaChange?.({}, {width,height:25}); } };
}

// Would fail if vp coordinates were divided by physical display density again,
// or if a resize/first measurement did not invalidate the visible position.
for (const density of [2,3]) test(`no-cutout capsule centers on first area and resize at density ${density}`, () => {
  const f=fixture('MessageCutoutCapsule',density); f.render(); f.area(400);
  assert.equal(f.nodes.find(n => n.props.position)?.props.position.x,200);
  f.area(600); assert.equal(f.nodes.find(n => n.props.position)?.props.position.x,300);
});
test('cutout geometry stays in vp and retains its anchor during resize',()=>{
  const f=fixture('MessageCutoutCapsule'); f.page.cutoutLeftVp=160; f.page.cutoutWidthVp=80; f.page.cutoutHeightVp=20; f.page.cutoutTopVp=5;
  f.render(); f.area(600); const pos=f.nodes.find(n=>n.props.position).props.position;
  assert.equal(pos.x,200); assert.equal(pos.y,28);
});
for (const [left, top] of [[0, 0], [344, 0], [0, 325], [170, 768], [560, 4]]) {
  test(`misaligned cutout at ${left},${top} leaves the badge visible and both title buttons free`, () => {
    const f = fixture('MessageCutoutCapsule');
    Object.assign(f.page, { sysTopInset: 39, cutoutLeftVp: left, cutoutTopVp: top, cutoutWidthVp: 16, cutoutHeightVp: 20 });
    f.bus.publish({ unread: 100, highPriority: 0 }); f.page.aboutToAppear();
    f.render(); f.area(360); f.badge(70);
    const pos = f.nodes.find(n => n.type === 'Row').props.position;
    assert.equal(pos.x, 180);
    assert.equal(pos.y, 43);
  });
}
test('a centered camera higher than the status bar does not place the tap target inside the system overlay', () => {
  const f = fixture('MessageCutoutCapsule');
  Object.assign(f.page, { sysTopInset: 39, cutoutLeftVp: 152, cutoutTopVp: 3, cutoutWidthVp: 16, cutoutHeightVp: 20 });
  f.bus.publish({ unread: 1, highPriority: 0 }); f.page.aboutToAppear();
  f.render(); f.area(360); f.badge(49);
  const pos = () => f.nodes.find(n => n.type === 'Row').props.position;
  assert.equal(pos().x, 160); assert.equal(pos().y, 43);
  f.page.cutoutHeightVp = 42;
  assert.equal(pos().y, 48);
});
test('a growing 99+ badge or a narrower split window leaves space for the native back and menu controls', () => {
  const f = fixture('MessageCutoutCapsule');
  Object.assign(f.page, { sysTopInset: 36, cutoutLeftVp: 274, cutoutWidthVp: 16, cutoutHeightVp: 20 });
  f.bus.publish({ unread: 2, highPriority: 0 }); f.page.aboutToAppear();
  f.render(); f.area(360); f.badge(48);
  const x = () => f.nodes.find(n => n.type === 'Row').props.position.x;
  assert.equal(x(), 282);
  f.badge(70); assert.equal(x(), 180);
  f.area(500); assert.equal(x(), 282);
  f.area(220); assert.equal(x(), 110);
  f.area(360); f.badge(48); assert.equal(x(), 282);
});
test('home receives a measured leading edge while the badge is present, never from a fading or detached row', () => {
  const f = fixture('MessageCutoutCapsule'), edges = [];
  f.page.onLeadingEdgeChange = value => edges.push(value);
  f.bus.publish({ unread: 2, highPriority: 0 }); f.page.aboutToAppear(); f.render();
  f.area(360); f.badge(48); assert.equal(edges.at(-1), 156);
  f.bus.publish({ unread: 100, highPriority: 0 }); f.badge(64); assert.equal(edges.at(-1), 148);
  f.area(300); f.badge(64); assert.equal(edges.at(-1), 118);
  const report = f.nodes.find(n => n.type === 'Row').props.onAreaChange;
  f.bus.publish({ unread: 0, highPriority: 0 }); assert.equal(edges.at(-1), 0);
  report({}, { width: 64 }); assert.equal(edges.at(-1), 0);
  f.bus.publish({ unread: 4, highPriority: 0 }); f.badge(48); assert.equal(edges.at(-1), 126);
  f.page.aboutToDisappear(); report({}, { width: 64 }); assert.equal(edges.at(-1), 0);
});
test('the top camera alone determines the anchor even if a foldable reports other cutouts', () => {
  const storage = new Map(), type = { TYPE_SYSTEM: 0, TYPE_NAVIGATION_INDICATOR: 1, TYPE_CUTOUT: 2 };
  const empty = { left: 0, top: 0, width: 0, height: 0 };
  const cut = { topRect: { left: 290, top: 6, width: 40, height: 48 },
    leftRect: { left: 0, top: 730, width: 48, height: 80 }, rightRect: empty,
    bottomRect: { left: 320, top: 1500, width: 80, height: 60 } };
  const win = { getWindowAvoidArea: key => key === type.TYPE_CUTOUT ? cut : { topRect: { height: 78 }, bottomRect: empty } };
  const source = read('common/utils/ImmersiveWindow.ets').replace(/^import .*$/gm, '').replaceAll('export ', '');
  const geom = vm.runInNewContext(stripTypeScriptTypes(`${source}\nImmersiveWindow`, { mode: 'transform' }), {
    window: { AvoidAreaType: type }, display: { getDefaultDisplaySync: () => ({ densityPixels: 2 }) },
    AppStorage: { setOrCreate: (k, v) => storage.set(k, v) }
  });
  const rect = () => ['Left', 'Top', 'Width', 'Height'].map(key => storage.get(`cutout${key}Vp`));
  geom.syncInsets(win); assert.deepEqual(rect(), [145, 3, 20, 24]);
  cut.topRect = empty; geom.syncInsets(win); assert.deepEqual(rect(), [0, 0, 0, 0]);
  assert.equal(storage.get('sysTopInsetVp'), 39);
});
test('comment bar follows shared navigation inset despite empty SYSTEM bottom area',async()=>{
  const f=fixture('CommentInputBar'); f.setInset(24); f.page.aboutToAppear(); await new Promise(resolve=>setImmediate(resolve)); f.render();
  const bar=()=>f.nodes.find(n=>n.props.geometryTransition!==undefined);
  assert.equal(bar().props.padding.bottom,32);
  f.setInset(12); assert.equal(bar().props.padding.bottom,20);
  f.page.keyboardHeight=250; f.render(); assert.equal(bar().props.padding.bottom,8); assert.equal(bar().props.margin.bottom,250);
  f.page.keyboardHeight=0; f.page.showEmojiKeyboard=true; f.render();
  assert.equal(bar().props.padding.bottom,8); assert.equal(bar().props.margin.bottom,312);
  const emoji=f.nodes.find(n=>n.type==='EmojiPicker'); assert.equal(emoji.props.height,312); assert.equal(emoji.props.padding.bottom,12);
});

test('cutout renders the same total as the message tab, including private messages only once', () => {
  const { bus, page, nodes, render } = fixture('MessageCutoutCapsule');
  bus.publish({ unread: 7, highPriority: 3 }); page.aboutToAppear(); render();
  const count = () => nodes.find(n => n.type === 'Text')?.args[0];
  assert.equal(count(), '7');
  bus.publish({ unread: 99, highPriority: 1 }); assert.equal(count(), '99');
  bus.publish({ unread: 100, highPriority: 2 }); assert.equal(count(), '99+');
  bus.publish({ unread: 1, highPriority: 1 }); assert.equal(count(), '1');
  bus.decrementUnread(true); assert.equal(count(), undefined);
  page.aboutToDisappear(); bus.publish({ unread: 4, highPriority: 1 }); assert.equal(count(), undefined);
});

test('last read cannot leave a priority-only ghost capsule if its priority flag was missing', () => {
  const { bus, page, nodes, render } = fixture('MessageCutoutCapsule');
  bus.publish({ unread: 1, highPriority: 1 }); page.aboutToAppear(); render();
  bus.decrementUnread(false);
  assert.equal(bus.current().highPriority, 0);
  assert.equal(nodes.filter(n => n.type === 'Text').length, 0);
  page.aboutToDisappear();
});

test('cutout announces the uncapped total and ignores a fading tap after the last read', () => {
  const { bus, page, nodes, render } = fixture('MessageCutoutCapsule');
  let opened = 0; page.onOpen = () => opened++;
  bus.publish({ unread: 103, highPriority: 2 }); page.aboutToAppear(); render();
  const row = nodes.find(n => n.type === 'Row').props;
  assert.equal(row.accessibilityGroup, true);
  assert.equal(row.accessibilityText, '103 条未读消息，打开消息中心');
  row.onClick(); assert.equal(opened, 1);
  bus.publish({ unread: 0, highPriority: 0 }); row.onClick(); assert.equal(opened, 1);
  bus.publish({ unread: 7, highPriority: 0 });
  const stale = nodes.find(n => n.type === 'Row').props.onClick;
  page.aboutToDisappear(); stale(); assert.equal(opened, 1);
});
