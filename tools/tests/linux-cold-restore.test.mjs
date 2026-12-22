import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
const root=new URL('../../entry/src/main/ets/',import.meta.url);

for (const boundary of ['session', 'site', 'unchanged']) test(`first cold restore respects ${boundary} ownership`, async()=>{
 const site={epoch:1,host:'forum.test',isCurrentEpoch:e=>site.epoch===e};
 const jar=new Map([['_t','synthetic-current-token'],['_forum_session','synthetic-bootstrap-session']]);
 const prefs=new Map();
 let release, observedSecondRead;
 const secondRead=new Promise(resolve=>{observedSecondRead=resolve;});
 const held=new Promise(resolve=>{release=resolve;});
 const writes=[];
 const context=vm.createContext({Log:{i(){}},CurrentSite:site,AppConstants:{BASE_URL:'https://forum.test'},
   AppSettingsStore:{getString:(_c,k)=>prefs.get(k),putString:(_c,k,v)=>prefs.set(k,v),remove:(_c,k)=>prefs.delete(k)},
   AuthSecretStore:{load:async alias=>{if(alias.endsWith('_forum_session')){observedSecondRead();await held;return 'synthetic-old-session';}return 'synthetic-old-token';}},
   WebSessionManager:{readCookieValue:(_u,n)=>jar.get(n),restoreCookie:(_u,n,v)=>{writes.push(n);jar.set(n,v);return true;}}
 });
 function load(file,names){const source=readFileSync(new URL(file,root),'utf8').replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];\s*$/gm,'').replace(/^export /gm,'');Object.assign(context,vm.runInContext(stripTypeScriptTypes(`(()=>{${source}\nreturn {${names.join(',')}};})()`,{mode:'transform'}),context));}
 load('services/web/CookieProbe.ets',['credentialFingerprint','NO_COOKIE','CookiePresence','presenceFromHeader']);
 load('services/session/SessionEventBus.ets',['SessionEventBus']);
 load('services/session/AuthTokenStore.ets',['AuthTokenStore']);
 const restoring=context.AuthTokenStore.restoreIntoCookieJar({});
 await secondRead;
 if (boundary !== 'unchanged') {
   jar.set('_t','synthetic-new-token');jar.set('_forum_session','synthetic-new-session');
   if (boundary === 'session') context.SessionEventBus.notifySessionChanged(); else site.epoch++;
 }
 release();await restoring;
 assert.equal(jar.get('_forum_session'),boundary === 'unchanged' ? 'synthetic-old-session' : 'synthetic-new-session');
 assert.equal(jar.get('_t'),boundary === 'unchanged' ? 'synthetic-current-token' : 'synthetic-new-token');
});
