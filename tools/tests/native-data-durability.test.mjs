import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../entry/src/main/ets/', import.meta.url);
const dz = 'https://www.52pojie.cn';
const tang = 'https://www.tangpt.top';
const editor = `${tang}/forums.php?action=newtopic&forumid=16`;
const turn = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

// Preferences changes its shared cache before flush. Only a resolved flush reaches a restarted process.
function fixture() {
  const caches = new Map(), disk = new Map(), timers = new Map();
  const io = { failReadOnce: false, paused: false, failNext: false, pending: [], puts: 0 };
  const context = vm.createContext({
    clearTimeout: id => timers.delete(id),
    setTimeout: callback => { const id = timers.size + 1; timers.set(id, callback); return id; },
    preferences: { getPreferencesSync(_context, {name}) {
      if (!caches.has(name)) caches.set(name, new Map());
      const cache = caches.get(name);
      return {
        getSync(key, fallback) {
          if (io.failReadOnce) { io.failReadOnce = false; throw new Error('temporary read failure'); }
          return cache.has(key) ? cache.get(key) : fallback;
        },
        hasSync: key => cache.has(key), getAllSync: () => Object.fromEntries(cache),
        putSync(key, value) { io.puts++; cache.set(key, value); }, deleteSync: key => cache.delete(key),
        flush() {
          const snapshot = new Map(cache);
          if (io.failNext) { io.failNext = false; return Promise.reject(new Error('storage full')); }
          if (io.paused) return new Promise((resolve, reject) => io.pending.push({
            resolve() { disk.set(name, snapshot); resolve(); }, reject() { reject(new Error('storage full')); }
          }));
          disk.set(name, snapshot); return Promise.resolve();
        }
      };
    } },
    WebSessionManager: { configureCookieAccess() {} },
    createSiteComposerSubmitScript: () => 'submit'
  });
  for (const file of ['SiteUrl', 'ForumProvider', 'nexus/NexusSitePolicy', 'discuz/DiscuzSitePolicy',
    'reader/SiteLibraryPrefs', 'reader/SiteDraftPrefs']) {
    const source = readFileSync(new URL(`services/site/${file}.ets`, root), 'utf8')
      .replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
    vm.runInContext(stripTypeScriptTypes(source, {mode:'transform'}), context);
  }
  return {context, caches, disk, io, timers,
    library: vm.runInContext('SiteLibraryPrefs', context), drafts: vm.runInContext('SiteDraftPrefs', context)};
}

for (const site of [dz,tang]) {
  const first = site === dz ? `${site}/thread-1-1-1.html` : `${site}/details.php?id=1`;
  const second = site === dz ? `${site}/thread-2-1-1.html` : `${site}/details.php?id=2`;
  for (const operation of ['visit','toggle','removeSaved','removeHistory','savePosition','clearHistory']) {
    test(`${site}: ${operation} rejects an unreadable snapshot without losing persisted entries`, async () => {
      const {library, io, disk, caches} = fixture();
      await library.visit({},site,first,'Old history');
      await library.savePosition({},site,first,620);
      await library.toggle({},site,first,'Old bookmark');
      const before = Array.from(disk.get('app_settings'));
      io.failReadOnce = true;
      const action = operation === 'visit' || operation === 'toggle' ? library[operation]({},site,second,'New item') :
        operation === 'clearHistory' ? library.clearHistory({},site) :
        operation === 'savePosition' ? library.savePosition({},site,first,900) : library[operation]({},site,first);
      await assert.rejects(action);
      assert.deepEqual(Array.from(disk.get('app_settings')),before);
      assert.deepEqual(Array.from(caches.get('app_settings')),before);
      assert.equal(library.readPosition({},site,first),620);
      await library.visit({},site,second,'After recovery');
      assert.equal(library.read({},site,false).length,2,'a rejected operation must not poison the mutation queue');
    });
  }
}

for (const invalid of ['{broken', '{}', 'null']) {
  test(`unparseable library ${invalid} is preserved through attempted visit and bookmark writes`, async () => {
    const {library,io,caches} = fixture();
    await library.visit({},dz,`${dz}/thread-1-1-1.html`,'Seed');
    const cache = caches.get('app_settings');
    for (const saved of [false,true]) {
      const key = `native_library_discuz_${saved ? 'saved' : 'history'}`;
      cache.set(key,invalid);
      const beforePuts = io.puts;
      assert.deepEqual(plain(library.read({},dz,saved)),[], 'display reads retain their safe empty fallback');
      await assert.rejects(saved ? library.toggle({},dz,`${dz}/thread-2-1-1.html`,'New') :
        library.visit({},dz,`${dz}/thread-2-1-1.html`,'New'));
      assert.equal(cache.get(key),invalid);
      assert.equal(io.puts,beforePuts);
    }
  });
}

function composer(harness) {
  const source = readFileSync(new URL('views/pages/SiteComposerPage.ets',root),'utf8');
  const methods = source.slice(source.indexOf('  private context()'),source.lastIndexOf('}'));
  const lifecycle = source.slice(source.indexOf('  aboutToAppear()'),source.indexOf('  build()'));
  const Page = vm.runInContext(stripTypeScriptTypes(`class Page {${lifecycle} ${methods}}; Page`,{mode:'transform'}),harness.context);
  const scripts = []; let backs = 0;
  const page = Object.assign(new Page(), {
    url:editor,active:true,phase:'ready',generation:0,inspectSerial:0,saveSerial:0,
    closing:false,draftReadFailed:false,submittedIntent:false,restoredSubmission:false,subject:'Old title',message:'Old text',
    choices:[],selections:[],formRevision:0,titleRequired:true,subjectLimit:120,messageLimit:20000,
    getUIContext:()=>({getHostContext:()=>({})}),onBackReady(){},
    controller:{loadUrl(){},runJavaScript(script){scripts.push(script);return Promise.resolve('{}');}},
    onBack(){backs++;page.aboutToDisappear();}
  });
  // Execute the actual native input callbacks, including any future guards.
  for (const field of ['subject','message']) {
    const marker = `.onChange((text: string) => { this.${field}`;
    const start = source.indexOf(marker);
    assert.ok(start >= 0);
    const bodyStart = source.indexOf('{',start)+1, end = source.indexOf('})',bodyStart);
    page[`change_${field}`] = vm.runInContext(stripTypeScriptTypes(`(function(text:string) {${source.slice(bodyStart,end)}})`,{mode:'transform'}),harness.context);
  }
  return {page,scripts,backs:()=>backs};
}

async function beginEditedExit(harness,page) {
  harness.io.paused=true;
  const leaving=page.requestBack();
  await turn();
  assert.equal(harness.io.pending.length,1);
  page.change_message('Newest text');
  page.change_subject('Newest title');
  harness.io.pending.shift().resolve();
  await turn();
  return {leaving};
}

test('exit waits until edits made during its first save are durable before popping once',async()=>{
  const harness=fixture(),{page,backs}=composer(harness);
  const {leaving}=await beginEditedExit(harness,page);
  assert.equal(backs(),0);
  assert.equal(page.active,true);
  assert.equal(harness.io.pending.length,1);
  const secondBack=page.requestBack();
  harness.io.paused=false;
  harness.io.pending.shift().resolve();
  await leaving; await secondBack; await turn();
  assert.equal(backs(),1);
  assert.equal(JSON.parse(harness.disk.get('native_drafts').get(editor)).message,'Newest text');
  assert.equal(JSON.parse(harness.disk.get('native_drafts').get(editor)).subject,'Newest title');
});

test('a failed newer exit snapshot leaves latest text visible and retryable',async()=>{
  const harness=fixture(),{page,backs}=composer(harness);
  const {leaving}=await beginEditedExit(harness,page);
  assert.equal(harness.io.pending.length,1);
  harness.io.pending.shift().reject();
  await leaving; await turn();
  assert.equal(backs(),0);
  assert.equal(page.active,true);
  assert.equal(page.closing,false);
  assert.equal(page.draftFailed,true);
  assert.equal(page.message,'Newest text');
  harness.io.paused=false;
  await page.requestBack(); await turn();
  assert.equal(backs(),1);
  assert.equal(JSON.parse(harness.disk.get('native_drafts').get(editor)).message,'Newest text');
});

test('publishing cannot start while an exit is saving, and a failed exit allows recovery',async()=>{
  const harness=fixture(),{page,scripts,backs}=composer(harness);
  harness.io.paused=true;
  const leaving=page.requestBack(); await turn();
  const publish=page.submit();
  await turn();
  assert.equal(page.submittedIntent,false);
  assert.equal(page.phase,'ready');
  assert.equal(scripts.length,0);
  harness.io.pending.shift().reject();
  await leaving; await publish;
  assert.equal(backs(),0);
  assert.equal(page.closing,false);
});

test('disposing the editor during an exit drain never pops another route',async()=>{
  const harness=fixture(),{page,backs}=composer(harness);
  const {leaving}=await beginEditedExit(harness,page);
  page.aboutToDisappear();
  harness.io.paused=false;
  harness.io.pending.shift().resolve();
  await leaving; await turn();
  assert.equal(backs(),0);
  assert.equal(page.active,false);
});
