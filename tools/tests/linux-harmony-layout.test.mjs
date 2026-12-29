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
    KeyboardAvoidMode: { NONE: 0 }, SHADOW_SOFT: '', CUTOUT_GAP_VP: 3, NO_CUTOUT_FALLBACK_GAP_VP: 4,
    FontWeight: {}, HitTestMode: {}, Curve: {}, Alignment: {}, VerticalAlign: {}, ButtonType: {}, Color: {},
    TransitionEffect: inert, TransitionEdge: {}, SafeAreaType: {}, SafeAreaEdge: {}, EnterKeyType: {},
    ON_DARK_FG: '', SCRIM: '', INPUT_MIN_HEIGHT: 44, INPUT_MAX_HEIGHT: 160,
    IMMERSIVE_PANEL_BLUR_RADIUS: 12, COMPOSER_GEOMETRY_ID: '', INPUT_FOCUS_ID: '',
    NotificationEventBus: { current: () => ({ unread: 1, highPriority: 0 }), subscribe: () => () => {} }
  });
  vm.runInContext(stripTypeScriptTypes(read('common/utils/ImmersiveWindow.ets').split('\n').filter(l => l.startsWith('export const ')).join('\n').replaceAll('export ', '')), context);
  for (const name of ['Stack','Column','Row','Button','SymbolGlyph','Text','TextArea','FaIconView','EmojiPicker','Blank','LoadingProgress']) {
    context[name] = (...args) => {
      const children = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const node = { type: name, args, props: {} }; nodes.push(node); children?.();
      let mods; mods = new Proxy({}, { get: (_, prop) => (...a) => { node.props[prop] = a[0]; return mods; } }); return mods;
    };
  }
  const names = kind === 'MessageCutoutCapsule' ? ['build','hasCutout','capsuleCenterX','capsuleTop','formatCount'] : ['aboutToAppear','build','activeBottomOffset'];
  const Klass = vm.runInContext(stripTypeScriptTypes(`class Runtime { ${names.map(n => lower(method(source,n))).join('\n')} }; Runtime`, { mode: 'transform' }), context);
  const page = Object.assign(new Klass(), { getUIContext: () => ({ px2vp: v => v / density, setKeyboardAvoidMode() {}, getHostContext() { return {}; } }),
    accent: { fill: '#1264C5' }, initialText: '', richEmojiMode: false, hintText: '', mentionSuggestions: [], showExpand: false,
    text: '', keyboardHeight: 0, showEmojiKeyboard: false, emojiPanelHeight: 300, unread: 1, highPriority: 0,
    canSubmit: () => false, emojiToggleIcon: () => ({}), replyIcon: () => ({}), onOpen() {} });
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
  return { page, nodes, render, setInset(v) { storage.set('sysBottomInsetVp',v); if(renderEnabled) render(); },
    area(width) { nodes.find(n => n.props.onAreaChange)?.props.onAreaChange({}, {width,height:800}); } };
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
