import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const source = readFileSync(new URL('../../entry/src/main/ets/services/site/reader/SiteComposerScript.ets', import.meta.url), 'utf8')
  .replace(/^export /gm, '');
const factoryContext = vm.createContext({});
vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), factoryContext);
const inspect = vm.runInContext('createSiteComposerInspectScript', factoryContext);
const submit = vm.runInContext('createSiteComposerSubmitScript', factoryContext);
const result = vm.runInContext('createSiteComposerResultScript', factoryContext);
const tangTopic = 'https://www.tangpt.top/forums.php?action=viewtopic&topicid=42';
const discuzTopic = 'https://www.52pojie.cn/thread-42-1-1.html';

function tangForm({ kind = 'reply', id = '42', extra = '', action = '?action=post' } = {}) {
  return `<form id="compose" method="post" action="${action}">
    <input type="hidden" name="type" value="${kind}"><input type="hidden" name="id" value="${id}">
    <input type="hidden" name="formhash" value="PRIVATE_FORMHASH">
    ${kind === 'new' ? '<input name="subject" maxlength="90">' : ''}
    <textarea name="body" maxlength="5000"></textarea>${extra}<input type="submit" value="发布"></form>`;
}

function discuzForm({ kind = 'reply', extra = '', action = '' } = {}) {
  return `<form id="${kind === 'reply' ? 'fastpostform' : 'postform'}" method="post"
    action="${action || `forum.php?mod=post&action=${kind === 'reply' ? 'reply&tid=42&fid=16&replysubmit=yes&infloat=yes&handlekey=fastpost' : 'newthread&fid=16&topicsubmit=yes'}`}"
    onsubmit="return fastpostvalidate(this)">
    <input type="hidden" name="formhash" value="PRIVATE_FORMHASH">
    ${kind === 'new' ? '<input name="subject" maxlength="80">' : '<input type="hidden" name="subject" value=" ">'}
    <textarea name="message" maxlength="10000"></textarea>${extra}
    <button type="submit" name="replysubmit" value="yes">发表回复</button></form>`;
}

function documentFor(body, url = tangTopic, title = '论坛') {
  const { document, Event } = parseHTML(`<html><head><title>${title}</title></head><body>${body}</body></html>`);
  const requests = [];
  Object.defineProperty(document, 'cookie', { get() { throw new Error('cookie read forbidden'); } });
  for (const secret of document.querySelectorAll('input[name="formhash"],input[type="password"]')) {
    Object.defineProperty(secret, 'value', { get() { throw new Error('credential read forbidden'); } });
  }
  // Linkedom exposes only a select.value getter; emulate the standard browser setter.
  for (const select of document.querySelectorAll('select')) {
    Object.defineProperty(select, 'value', {
      get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? ''; },
      set(value) { for(const option of this.querySelectorAll('option')) {
        if(option.value===value) option.setAttribute('selected',''); else option.removeAttribute('selected');
      } }
    });
  }
  for (const form of document.querySelectorAll('form')) {
    form.checkValidity = () => true;
    form.requestSubmit = submitter => {
      requests.push({ form, submitter,
        message: form.querySelector('textarea')?.value,
        subject: form.querySelector('input[name="subject"]:not([type="hidden"])')?.value });
    };
  }
  const context = vm.createContext({ document, Event, location: new URL(url), URL,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    fetch() { throw new Error('fetch forbidden'); } });
  return { document, context, requests, run: script => JSON.parse(vm.runInContext(script, context)) };
}

test('known TangPT and Discuz replies inspect without exposing hidden fields or sending anything', () => {
  for (const [html, url, max] of [[tangForm(), tangTopic, 5000], [discuzForm(), discuzTopic, 10000]]) {
    const view = documentFor(html, url);
    const data = view.run(inspect());
    assert.equal(data.state, 'ready');
    assert.equal(data.url, url);
    assert.equal(data.titleRequired, false);
    assert.equal(data.messageMaxLength, max);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE|formhash|action=post/);
    assert.equal(view.requests.length, 0);
  }
});

test('new topics require titles and derive limits from the actual form', () => {
  for (const [html, url, max] of [
    [tangForm({ kind: 'new', id: '16' }), 'https://www.tangpt.top/forums.php?action=newtopic&forumid=16', 90],
    [discuzForm({ kind: 'new' }), 'https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=16', 80]
  ]) {
    const view = documentFor(html, url);
    assert.equal(view.run(inspect()).titleRequired, true);
    assert.equal(view.run(inspect()).subjectMaxLength, max);
    assert.equal(view.run(submit(url, '', '正文')).state, 'error');
    assert.equal(view.requests.length, 0);
    assert.equal(view.run(submit(url, '新主题', '正文')).state, 'submitted');
    assert.equal(view.requests[0].subject, '新主题');
  }
});

test('an unfinished document is transient but a complete NexusPHP compose form works before page load ends', () => {
  const newTopic = 'https://www.tangpt.top/forums.php?action=newtopic&forumid=16';
  const incomplete = documentFor('<h1>发表主题</h1>', newTopic);
  Object.defineProperty(incomplete.document, 'readyState', { value: 'loading', configurable: true });
  assert.equal(incomplete.run(inspect()).state, 'loading');
  Object.defineProperty(incomplete.document, 'readyState', { value: 'complete' });
  assert.equal(incomplete.run(inspect()).state, 'unsupported');
  const complete = documentFor(`<form id="compose" method="post" name="compose" action="?action=post">
    <input type="hidden" name="id" value="16"><input type="hidden" name="type" value="new">
    <table class="main"><tr><td>标题</td><td><input type="text" name="subject" maxlength="100"></td></tr>
    <tr><td>正文</td><td><span id="previewouter" style="display:none"></span><div id="editorouter">
    <textarea name="body"></textarea></div></td></tr><tr><td colspan="2"><table><tr><td>
    <input id="qr" type="submit" class="btn" value="提交"></td><td>
    <input type="button" id="previewbutton" onclick="preview(this.parentNode)" value="预览">
    </td></tr></table></td></tr></table></form>`, newTopic);
  Object.defineProperty(complete.document, 'readyState', { value: 'loading' });
  const status = complete.run(inspect());
  assert.equal(status.state, 'ready');
  assert.equal(status.titleRequired, true);
  assert.equal(status.subjectMaxLength, 100);
  assert.equal(complete.requests.length, 0);
});

test('submitting literal user text uses the existing form once and preserves input event validation', () => {
  const view = documentFor(discuzForm(), discuzTopic);
  const body = view.document.querySelector('textarea');
  const events = [];
  body.addEventListener('input', () => events.push('input'));
  body.addEventListener('change', () => events.push('change'));
  const message = '中文 "\\` ${globalThis.escape = true} </script>\n第二行';
  const submitted = view.run(submit(discuzTopic, '', message));
  assert.equal(submitted.state, 'submitted');
  assert.equal(submitted.submitted, true);
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(view.requests[0].message, message);
  assert.equal(view.requests[0].submitter.getAttribute('name'), 'replysubmit');
  assert.equal(view.context.escape, undefined);
  assert.equal(view.run(submit(discuzTopic, '', message)).state, 'unsupported');
  assert.equal(view.requests.length, 1);
});

test('form identity and target must match both the known site and the current document', () => {
  for (const [html, url] of [
    [tangForm(), 'https://www.tangpt.top.evil.test/forums.php?action=viewtopic&topicid=42'],
    [tangForm(), 'http://www.tangpt.top/forums.php?action=viewtopic&topicid=42'],
    [tangForm({ id: '43' }), tangTopic],
    [tangForm({ kind: 'edit' }), tangTopic],
    [tangForm({ extra: '<input type="hidden" name="id" value="99">' }), tangTopic],
    [tangForm({ extra: '<textarea name="body"></textarea>' }), tangTopic],
    [tangForm({ action: 'https://evil.test/forums.php?action=post' }), tangTopic],
    [tangForm({ action: '?action=delete' }), tangTopic],
    [discuzForm({ action: 'forum.php?mod=post&action=reply&tid=43&replysubmit=yes' }), discuzTopic],
    [discuzForm(), `${discuzTopic}?token=SECRET`],
    [discuzForm({ action: 'forum.php?mod=post&action=reply&tid=42&tid=43' }), discuzTopic],
    [discuzForm({ action: 'forum.php?mod=post&action=edit&tid=42' }), discuzTopic]
  ]) {
    const view = documentFor(html, url);
    assert.equal(view.run(inspect()).state, 'unsupported', url);
    assert.notEqual(view.run(submit(url, 'title', 'body')).state, 'submitted');
    assert.equal(view.requests.length, 0);
  }
  const view = documentFor(tangForm());
  assert.equal(view.run(submit(tangTopic.replace('42', '43'), '', '回复')).state, 'error');
  assert.equal(view.requests.length, 0);
});

test('login and captcha requirements remain explicit and cannot submit', () => {
  for (const [html, url, expected] of [
    ['<form><input type="password" value="PRIVATE"></form>', 'https://www.tangpt.top/login.php', 'login'],
    ['<form id="fastpostform" method="post"><button onclick="showWindow(\'login\')">登录</button></form>', discuzTopic, 'login'],
    [discuzForm({ extra: '<input name="seccodeverify">' }), discuzTopic, 'challenge'],
    [tangForm({ extra: '<div class="cf-turnstile"></div>' }), tangTopic, 'challenge']
  ]) {
    const view = documentFor(html, url);
    assert.equal(view.run(inspect()).state, expected);
    assert.equal(view.run(submit(url, 'title', 'body')).state, expected);
    assert.equal(view.requests.length, 0);
  }
});

test('required categories, disabled editors and custom submit confirmations are not bypassed', () => {
  const forms = [
    discuzForm({ extra: '<select name="typeid"><option value="1">分类</option></select>' }),
    discuzForm({ extra: '<input name="agreement" required type="checkbox">' }),
    discuzForm().replace('<textarea ', '<textarea disabled '),
    discuzForm().replace('<button type="submit"', '<button onclick="return confirm(\'发布?\')" type="submit"'),
    discuzForm().replace('<button type="submit"', '<button formaction="https://evil.test" type="submit"'),
    discuzForm().replace('<form ', '<form novalidate '),
    discuzForm().replace('<form ', '<form target="_blank" ')
  ];
  for (const html of forms) {
    const view = documentFor(html, discuzTopic);
    assert.equal(view.run(inspect()).state, 'unsupported');
    assert.equal(view.run(submit(discuzTopic, '', '正文')).state, 'unsupported');
    assert.equal(view.requests.length, 0);
  }
});

test('whitespace and overlong content never submit; validation is retained', () => {
  const view = documentFor(tangForm());
  assert.equal(view.run(submit(tangTopic, '', '  \n ')).state, 'error');
  assert.equal(view.run(submit(tangTopic, '', 'a'.repeat(5001))).state, 'error');
  view.document.querySelector('form').checkValidity = () => false;
  assert.equal(view.run(submit(tangTopic, '', '正常内容')).state, 'error');
  assert.equal(view.requests.length, 0);
});

test('input handlers changing the form cannot redirect a native submission', () => {
  const view = documentFor(tangForm());
  view.document.querySelector('textarea').addEventListener('input', () => {
    view.document.querySelector('form').setAttribute('action', 'https://evil.test/post');
  });
  assert.equal(view.run(submit(tangTopic, '', '正文')).state, 'error');
  assert.equal(view.requests.length, 0);
});

test('a throwing native submit keeps the document locked because the server result is unknown', () => {
  const view = documentFor(tangForm());
  let attempts = 0;
  view.document.querySelector('form').requestSubmit = () => { attempts++; throw new Error('navigation race'); };
  assert.equal(view.run(submit(tangTopic, '', '正文')).state, 'unknown');
  assert.equal(view.run(submit(tangTopic, '', '正文')).state, 'unsupported');
  assert.equal(attempts, 1);
});

test('result detection requires explicit station feedback and treats review and ordinary topics as unknown', () => {
  for (const [html, expected] of [
    ['<div id="messagetext">您的回复发表成功，现在将转入主题页</div>', 'success'],
    ['<div class="alert_right">主题发布成功</div>', 'success'],
    ['<div id="messagetext">回复提交成功，等待审核</div>', 'unknown'],
    ['<div id="messagetext">抱歉，您没有权限</div>', 'error'],
    ['<div id="messagetext">主题发布成功，但回复失败</div>', 'error'],
    ['<div id="postmessage_42">您的回复发表成功</div>', 'unknown'],
    ['<div id="messagetext" style="display:none">回复发表成功</div><div id="thread_subject">普通主题</div>', 'unknown']
  ]) {
    const view = documentFor(html, discuzTopic);
    assert.equal(view.run(result()).state, expected);
  }
});


const categoryUrl = 'https://www.52pojie.cn/forum.php?mod=post&action=newthread&fid=16';
// Synthetic DiscuzX261aa7de post_editor_extra.htm lines8-15: visible typeid options.
const categories = '<select name="typeid"><option value="0">选择分类</option><option value="7">原创</option><option value="9" disabled>受限</option></select>';
const picked = [{ name: 'typeid', value: '7' }];

test('a known new-thread category is described and requires an explicit valid selection', () => {
  const view = documentFor(discuzForm({kind:'new', extra:categories}), categoryUrl);
  const found = view.run(inspect());
  assert.equal(found.state, 'ready');
  assert.deepEqual(found.choices, [{name:'typeid', title:'主题分类', required:true, options:[{value:'7',label:'原创'}]}]);
  assert.equal(view.requests.length, 0);
  assert.equal(view.run(submit(categoryUrl, '合成标题', '合成正文', [], found.choices, found.formRevision)).state, 'error');
  assert.equal(view.requests.length, 0);
  const attempt=view.run(submit(categoryUrl, '合成标题', '合成正文', picked, found.choices, found.formRevision));
  assert.equal(attempt.state, 'submitted', JSON.stringify(attempt));
  assert.equal(view.document.querySelector('select').value, '7');
  assert.equal(view.requests.length, 1);
  view.run(submit(categoryUrl, '合成标题', '合成正文', picked, found.choices, found.formRevision));
  assert.equal(view.requests.length, 1);
});

for (const mutation of ['missing', 'disabled', 'replaced', 'target', 'added-required']) {
 test(`category submission refuses a ${mutation} contract after inspection`, () => {
  const view = documentFor(discuzForm({kind:'new', extra:categories}), categoryUrl);
  const found = view.run(inspect());
  assert.equal(found.state, 'ready');
  const option = view.document.querySelector('option[value="7"]');
  if (mutation === 'missing') option.remove();
  if (mutation === 'disabled') option.setAttribute('disabled', '');
  if (mutation === 'replaced') option.replaceWith(option.cloneNode(true));
  if (mutation === 'target') view.document.querySelector('form').setAttribute('action','forum.php?mod=post&action=newthread&fid=99&topicsubmit=yes');
  if (mutation === 'added-required') view.document.querySelector('form').insertAdjacentHTML('beforeend','<input name="agreement" required>');
  assert.notEqual(view.run(submit(categoryUrl,'标题','正文',picked,found.choices, found.formRevision)).state,'submitted');
  assert.equal(view.requests.length,0);
 });
}

test('category options changed by input validation cannot be submitted', () => {
 const view = documentFor(discuzForm({kind:'new', extra:categories}), categoryUrl);
 const found=view.run(inspect());
 assert.equal(found.state,'ready');
 view.document.querySelector('textarea').addEventListener('input',()=>view.document.querySelector('option[value="7"]').setAttribute('disabled',''));
 assert.notEqual(view.run(submit(categoryUrl,'标题','正文',picked,found.choices, found.formRevision)).state,'submitted');
 assert.equal(view.requests.length,0);
});

test('unknown fields, disabled options and uninspected categories are never accepted', () => {
 for (const values of [[{name:'typeid',value:'9'}],[{name:'formhash',value:'x'}],[{name:'typeid',value:'7'},{name:'typeid',value:'7'}]]) {
  const view=documentFor(discuzForm({kind:'new',extra:categories}),categoryUrl);
  const found=view.run(inspect());
  assert.equal(found.state,'ready');
  assert.notEqual(view.run(submit(categoryUrl,'标题','正文',values,found.choices, found.formRevision)).state,'submitted');
  assert.equal(view.requests.length,0);
 }
 const view=documentFor(discuzForm({kind:'new',extra:categories}),categoryUrl);
 assert.notEqual(view.run(submit(categoryUrl,'标题','正文',picked,[])).state,'submitted');
 assert.equal(view.requests.length,0);
});


// Runtime shape from pinned Discuz common.js simulateSelect(1349–1408), after post.htm372.
function initializedCategory() {
 const v=documentFor(discuzForm({kind:'new',extra:categories.replace('<select ', '<select id="typeid" ')}), categoryUrl);
 const select=v.document.querySelector('select');
 select.innerHTML='<option value="0"></option>'; select.setAttribute('style','display:none'); select.setAttribute('selecti','0');
 select.insertAdjacentHTML('afterend','<a href="javascript:;" id="typeid_ctrl">选择分类</a>');
 v.document.body.insertAdjacentHTML('beforeend','<div id="append_parent"><div id="typeid_ctrl_menu" class="sltm" style="display:none"><ul><li>选择分类</li><li>原创</li></ul></div></div>');
 const ctrl=v.document.querySelector('#typeid_ctrl');
 const entries=[...v.document.querySelectorAll('#typeid_ctrl_menu li')];
 for(const [index,entry] of entries.entries()) {
  entry.k_id=index; entry.k_value=index?'7':'0';
  entry.addEventListener('click',()=>{
   ctrl.textContent=entry.textContent; select.setAttribute('selecti',String(index));
   select.innerHTML=`<option value="${entry.k_value}" selected></option>`;
  });
 }
 return {...v,select,entries,ctrl};
}

test('initialized Discuz category menu remains native and uses its existing option handler once', () => {
 const v=initializedCategory(); const found=v.run(inspect());
 assert.equal(found.state,'ready');
 assert.deepEqual(found.choices,[{name:'typeid',title:'主题分类',required:true,options:[{value:'7',label:'原创'}]}]);
 assert.equal(v.requests.length,0);
 const attempt=v.run(submit(categoryUrl,'标题','正文',picked,found.choices,found.formRevision));
 assert.equal(attempt.state,'submitted',JSON.stringify(attempt));
 assert.equal(v.select.value,'7'); assert.equal(v.ctrl.textContent,'原创');
 assert.equal(v.requests.length,1);
});

for(const mutation of ['replace-menu','replace-option','hide-control','disable-option','change-value','change-on-select']) {
 test(`initialized category rejects ${mutation} after inspection`,()=>{
  const v=initializedCategory();const found=v.run(inspect());assert.equal(found.state,'ready');
  if(mutation==='replace-menu') {const n=v.document.querySelector('#typeid_ctrl_menu');n.replaceWith(n.cloneNode(true));}
  if(mutation==='replace-option') v.entries[1].replaceWith(v.entries[1].cloneNode(true));
  if(mutation==='hide-control') v.ctrl.setAttribute('hidden','');
  if(mutation==='disable-option') v.entries[1].setAttribute('aria-disabled','true');
  if(mutation==='change-value') v.entries[1].k_value='8';
  if(mutation==='change-on-select') v.entries[1].addEventListener('click',()=>v.document.querySelector('form').setAttribute('action','forum.php?mod=post&action=newthread&fid=99&topicsubmit=yes'));
  assert.notEqual(v.run(submit(categoryUrl,'标题','正文',picked,found.choices,found.formRevision)).state,'submitted');
  assert.equal(v.requests.length,0);
 });
}
