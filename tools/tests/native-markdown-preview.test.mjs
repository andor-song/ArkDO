import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { readEts, method, uiFixture } from './helpers/arkui-vm.mjs';

const composer = readEts('views/pages/ComposerPage');
const service = readEts('services/content/MarkdownRenderService');
const compiler = new URL('../../entry/src/main/ets/services/content/markdown/Compiler.js', import.meta.url);

test('composer preview no longer creates an ArkWeb host or builds executable strings', () => {
  for (const src of [composer, service]) {
    assert.doesNotMatch(src, /\bWeb\(|WebviewController|javaScriptProxy|runJavaScript|@ohos\.web\.webview/);
  }
  assert.equal(existsSync(new URL('../../entry/src/main/resources/rawfile/markdown/render.html', import.meta.url)), false);
  assert.match(service, /@Concurrent\s+(?:async )?function/);
});

test('local markdown compiler supports forum breaks, links, raw media, tables and verbatim code', async () => {
  const { compileMarkdown } = await import(compiler);
  assert.equal(compileMarkdown(''), '');
  assert.equal(compileMarkdown('**你好**\nhttps://linux.do/t/42'),
    '<p><strong>你好</strong><br>\n<a href="https://linux.do/t/42">https://linux.do/t/42</a></p>\n');
  assert.match(compileMarkdown('|项|值|\n|---|---|\n|甲|1|'), /<table>[\s\S]*<td>甲<\/td>/);
  assert.match(compileMarkdown('```ts\nconst s = "<b>";\n```'), /<code class="language-ts">const s = &quot;&lt;b&gt;&quot;;/);
  const video = '<video controls src="upload://hello.mp4"></video>';
  assert.equal(compileMarkdown(video).trim(), `<p>${video}</p>`);
  assert.equal(compileMarkdown('`**原文**`'), '<p><code>**原文**</code></p>\n');
});

test('local markdown preserves upload sizes, title and escaped attributes without changing ordinary alt text', async () => {
  const { compileMarkdown } = await import(compiler);
  assert.equal(compileMarkdown('![图" & 名|1200x800](upload://test.png "A & B")'),
    '<p><img src="upload://test.png" alt="图&quot; &amp; 名" width="1200" height="800" title="A &amp; B"></p>\n');
  assert.equal(compileMarkdown('![a|2x](upload://test.png)'), '<p><img src="upload://test.png" alt="a|2x"></p>\n');
});

function fixture() {
  const renders = [], errors = [], modes = [], uploads = [];
  let session = 7;
  const f = uiFixture({ ComposerMode: { Edit: 'edit', Preview: 'preview' }, CurrentSite: { isCurrentEpoch: () => true },
    SessionEventBus: { getCurrentVersion: () => session }, getEmojiUrl() {}, LOG_TAG: 'composer', Log: { i() {} },
    EmojiPreviewHtml: { render: html => html.replace(':wave:', '👋') } });
  const Page = f.run(`class Page { ${method(composer, 'enterPreview')} ${method(composer, 'canContinueEditing')} }; Page`);
  const page = Object.assign(new Page(), { composerActive: true, text: '正文', mode: 'edit', previewHtml: '',
    previewSeq: 0, draftOwnerSession: session, isPreviewLoading: false,
    showToast: msg => errors.push(msg), crossFadeTo: mode => modes.push(mode),
    mdService: { render(raw) { const task = Promise.withResolvers(); renders.push({ raw, ...task }); return task.promise; } } });
  const attachUploads = () => { page.uploadService = {
    prefetchShortUrls(raw) { const task = Promise.withResolvers(); uploads.push({ raw, ...task }); return task.promise; },
    resolvePreviewHtml: html => html.replace('upload://one', 'mapped') }; };
  return { page, renders, errors, modes, uploads, attachUploads, changeSession: () => session++ };
}

test('one tap or two makes one preview, with upload mapping before emoji substitution and no draft edits', async () => {
  const f = fixture(); f.attachUploads();
  const first = f.page.enterPreview(); const second = f.page.enterPreview();
  assert.equal(f.uploads.length, 1); assert.equal(f.page.isPreviewLoading, true);
  f.uploads[0].resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.renders[0].raw, '正文'); f.renders[0].resolve('upload://one :wave:');
  await Promise.all([first, second]);
  assert.equal(f.page.text, '正文'); assert.equal(f.page.previewHtml, 'mapped 👋');
  assert.equal(f.page.isPreviewLoading, false); assert.deepEqual(f.modes, ['preview']);
});

for (const boundary of ['edit', 'close', 'session', 'submit']) test(`preview result after ${boundary} cannot replace the editor`, async () => {
  const f = fixture(), result = f.page.enterPreview();
  if (boundary === 'edit') f.page.text = '已修改';
  if (boundary === 'close') f.page.composerActive = false;
  if (boundary === 'session') f.changeSession();
  if (boundary === 'submit') f.page.isSubmitting = true;
  f.renders[0].resolve('stale'); await result;
  assert.deepEqual(f.modes, []); assert.equal(f.page.previewHtml, ''); assert.deepEqual(f.errors, []);
  if (boundary !== 'close') assert.equal(f.page.isPreviewLoading, false);
});

test('closing during upload mapping does not enqueue a compiler task', async () => {
  const f = fixture(); f.attachUploads(); const result = f.page.enterPreview();
  f.page.composerActive = false; f.uploads[0].resolve(); await result;
  assert.equal(f.renders.length, 0); assert.deepEqual(f.modes, []);
});

test('a failed preview stays in edit mode and supports immediate retry', async () => {
  const f = fixture(); const first = f.page.enterPreview(); f.renders[0].reject(new Error('timeout')); await first;
  assert.equal(f.errors.length, 1); assert.deepEqual(f.modes, []); assert.equal(f.page.isPreviewLoading, false);
  const retry = f.page.enterPreview(); f.renders[1].resolve('ok'); await retry;
  assert.deepEqual(f.modes, ['preview']); assert.equal(f.page.previewHtml, 'ok');
});

function taskFixture() {
  const jobs = [], cancelled = [];
  const taskpool = {
    Task: class { constructor(fn, raw) { this.fn = fn; this.raw = raw; } },
    execute(task, config) {
      const deferred = Promise.withResolvers(); jobs.push({ task, config, ...deferred }); return deferred.promise;
    },
    cancel(task) { cancelled.push(task); throw new Error('already running'); }
  };
  const f = uiFixture({ taskpool });
  f.run(service.replace(/^import .*;$/gm, '').replace('@Concurrent', '').replace('export class', 'class'));
  return { jobs, cancelled, renderer: f.run('new MarkdownRenderService()') };
}

test('detaching or replacing a running TaskPool job ignores its late result without clearing its successor', async () => {
  const { jobs, cancelled, renderer } = taskFixture();
  assert.equal(await renderer.render(''), ''); assert.equal(jobs.length, 0);
  const first = renderer.render('one'), second = renderer.render('two');
  assert.equal(jobs.length, 2); assert.equal(jobs[0].config.timeout, 5000);
  assert.equal(jobs[1].task.raw, 'two'); assert.deepEqual(cancelled, [jobs[0].task]);
  jobs[0].resolve('old'); await assert.rejects(first);
  renderer.detach(); assert.deepEqual(cancelled, [jobs[0].task, jobs[1].task]);
  jobs[1].resolve('too late'); await assert.rejects(second);
  const third = renderer.render('three'); jobs[2].resolve('ok'); assert.equal(await third, 'ok');
  renderer.detach(); assert.equal(cancelled.length, 2);
});

test('TaskPool exceptions cannot propagate draft text to the caller and do not hold a pending task', async () => {
  const { jobs, renderer, cancelled } = taskFixture();
  const result = renderer.render('sensitive draft'); jobs[0].reject(new Error('error: sensitive draft'));
  await assert.rejects(result, err => !err.message.includes('sensitive draft'));
  renderer.detach(); assert.equal(cancelled.length, 0);
});

test('tapping preview during the cross-fade does not trigger another job or a blank editor', async () => {
  const f = fixture(); f.page.contentOpacity = 0;
  const result = f.page.enterPreview();
  assert.equal(f.renders.length, 0); await result;
});

test('editing during the preview animation cancels the pending switch', () => {
  const timers = [];
  const f = uiFixture({ ComposerMode: { Edit: 'edit', Preview: 'preview' }, Curve: {}, setTimeout: fn => timers.push(fn) });
  const View = f.run(`class View { ${method(composer, 'crossFadeTo')} ${method(composer, 'enterEdit')} }; View`);
  const page = Object.assign(new View(), { mode: 'edit', composerActive: true, previewSeq: 1, text: 'one',
    mdService: { detach() {} }, canContinueEditing: () => true, getUIContext: () => ({ animateTo: (_, fn) => fn() }) });
  page.crossFadeTo('preview'); page.enterEdit(); timers.shift()();
  assert.equal(page.mode, 'edit'); assert.equal(page.contentOpacity, 1);
  page.crossFadeTo('preview'); page.text = 'two'; timers.shift()();
  assert.equal(page.mode, 'edit'); assert.equal(page.contentOpacity, 1);
});
