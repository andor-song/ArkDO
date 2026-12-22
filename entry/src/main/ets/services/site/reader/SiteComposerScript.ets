export interface SiteComposerOption { value: string; label: string; }
export interface SiteComposerChoice { name: string; title: string; required: boolean; options: SiteComposerOption[]; }
export interface SiteComposerSelection { name: string; value: string; }

/** 原生编辑器只传用户输入。认证字段留在站点表单，站点自己的校验与提交事件继续生效。 */
function siteComposerPrelude(): string {
  return String.raw`const current = new URL(location.href);
    const tangpt = /^https:\/\/(?:www\.)?tangpt\.top$/i.test(current.origin);
    const discuz = /^https:\/\/(?:www\.)?52pojie\.cn$/i.test(current.origin);
    const out = (state, reason, extra = {}) => JSON.stringify({
      state, url: '', titleRequired: false, subjectMaxLength: 0, messageMaxLength: 0,
      submitted: false, reason, ...extra
    });
    const visible = node => {
      if (!node) return false;
      for (let n=node; n && n.nodeType===1; n=n.parentElement) {
        if (n.hidden || n.getAttribute('aria-hidden')==='true' ||
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute('style')||'')) return false;
        try { const s=getComputedStyle(n); if (s.display==='none' || s.visibility==='hidden') return false; } catch (_) {}
      }
      return true;
    };
    const usable = node => visible(node) && !node.disabled && !node.readOnly &&
      !node.hasAttribute('disabled') && !node.hasAttribute('readonly');
    const uniqueParams = url => {
      const seen=new Set();
      for (const key of url.searchParams.keys()) { if(seen.has(key)) return false; seen.add(key); }
      return true;
    };
    const positive = value => /^[1-9]\d{0,9}$/.test(value || '');
    const safeUrl = url => {
      if (url.origin!==current.origin || url.username || url.password || url.href.length>2048 || !uniqueParams(url)) return false;
      for (const key of url.searchParams.keys()) {
        if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response|formhash)/i.test(key)) return false;
      }
      return !url.hash || /^#(?:pid\d+|post_\d+|lastpost|top)?$/.test(url.hash);
    };
    const pageKind = () => {
      if ((!tangpt && !discuz) || !safeUrl(current)) return '';
      if (tangpt && current.pathname==='/forums.php') {
        const action=current.searchParams.get('action');
        if (['reply','viewtopic'].includes(action) && positive(current.searchParams.get('topicid'))) return 'reply';
        if (action==='newtopic' && positive(current.searchParams.get('forumid'))) return 'new';
      }
      if (discuz) {
        if (/^\/thread-[1-9]\d*-\d+-\d+\.html$/.test(current.pathname) && !current.search) return 'reply';
        if (current.pathname==='/forum.php') {
          const mod=current.searchParams.get('mod'); const action=current.searchParams.get('action');
          if (mod==='viewthread' && positive(current.searchParams.get('tid'))) return 'reply';
          if (mod==='post' && action==='reply' && positive(current.searchParams.get('tid'))) return 'reply';
          if (mod==='post' && action==='newthread' && positive(current.searchParams.get('fid'))) return 'new';
        }
      }
      return '';
    };
    const challenge = form => {
      if (/Just a moment|Checking your browser|安全验证/i.test(document.title||'') ||
        document.querySelector('#challenge-running,#challenge-form,#cf-challenge-running')) return true;
      const area=form || document;
      return Array.from(area.querySelectorAll('input[name^="seccode"],input[name^="secanswer"],input[name^="secqaa"],input[name*="captcha"],.g-recaptcha,.h-captcha,.cf-turnstile,iframe[src*="captcha"],iframe[src*="challenges.cloudflare.com"]'))
        .some(n=>visible(n) && (n.getAttribute('type')||'').toLowerCase()!=='hidden');
    };
    const login = () => {
      if (tangpt && /\/(?:login|takelogin)\.php$/.test(current.pathname)) return true;
      if (discuz && current.pathname==='/member.php' && current.searchParams.get('mod')==='logging') return true;
      const hint=document.querySelector('#fastpostform, #messagetext, #postform');
      return !!hint && /请先登录|登录后|需要登录|您需要先登录|You need to log in/i.test(hint.textContent||'');
    };
    const fieldLimit = (field, fallback) => {
      const value=Number(field?.getAttribute('maxlength'));
      return Number.isInteger(value) && value>0 ? Math.min(value,100000) : fallback;
    };
    const discover = () => {
      if (!tangpt && !discuz) return { state:'unsupported', reason:'此站点暂不支持原生编辑' };
      if (challenge()) return { state:'challenge', reason:'请先完成站点安全验证' };
      if (login()) return { state:'login', reason:'请先登录后再发布' };
      const kind=pageKind();
      if (!kind) return { state:'unsupported', reason:'此页面不是可发布的主题或编辑页面' };
      const forms=Array.from(document.querySelectorAll(tangpt?'form#compose':'form#postform,form#fastpostform'));
      const form=forms.find(visible);
      if (!form) return { state:document.readyState==='loading'?'loading':'unsupported', reason:'此页面没有可用的发布表单' };
      if ((form.getAttribute('method')||'get').toLowerCase()!=='post') return { state:'unsupported', reason:'此页面没有可用的发布表单' };
      if (challenge(form)) return { state:'challenge', reason:'此操作需要完成站点验证码' };
      const body=form.querySelector(tangpt?'textarea[name="body"]':'textarea[name="message"]');
      if (!usable(body)) {
        if (discuz && form.querySelector('button[onclick*="login"]')) return {state:'login',reason:'请先登录后再发布'};
        return { state:!body && document.readyState==='loading'?'loading':'unsupported', reason:'站点编辑器尚未就绪或当前账号不能发布' };
      }
      if (form.querySelectorAll(tangpt?'textarea[name="body"]':'textarea[name="message"]').length!==1) return {state:'unsupported',reason:'正文输入区域不唯一，请在站点编辑器中处理'};
      let action;
      try { action=new URL(form.getAttribute('action')||location.href,location.href); } catch (_) { return {state:'unsupported',reason:'无法识别发布地址'}; }
      if (!safeUrl(action) || action.hash) return {state:'unsupported',reason:'发布地址不属于当前站点'};
      if (tangpt) {
        if (action.pathname!=='/forums.php' || action.searchParams.get('action')!=='post' || Array.from(action.searchParams.keys()).some(k=>k!=='action')) return {state:'unsupported',reason:'此发布操作暂不支持'};
        const type=form.querySelector('input[type="hidden"][name="type"]');
        const id=form.querySelector('input[type="hidden"][name="id"]');
        const expected=current.searchParams.get(kind==='new'?'forumid':'topicid');
        if (!type || !id || form.querySelectorAll('[name="id"]').length!==1 || form.querySelectorAll('[name="type"]').length!==1 ||
          type.value!==kind || id.value!==expected) return {state:'unsupported',reason:'发布目标已变化，请重新打开编辑器'};
      } else {
        const expectedAction=kind==='new'?'newthread':'reply';
        const thread=current.pathname.match(/^\/thread-([1-9]\d*)-/);
        const expected=kind==='new'?current.searchParams.get('fid'):(thread?thread[1]:current.searchParams.get('tid'));
        if (action.pathname!=='/forum.php' || action.searchParams.get('mod')!=='post' ||
          action.searchParams.get('action')!==expectedAction || action.searchParams.get(kind==='new'?'fid':'tid')!==expected) return {state:'unsupported',reason:'发布目标已变化，请重新打开编辑器'};
        if (Array.from(action.searchParams.keys()).some(k=>!['mod','action','fid','tid','extra','replysubmit','topicsubmit','infloat','handlekey'].includes(k))) return {state:'unsupported',reason:'此发布操作暂不支持'};
      }
      const subject=kind==='new'?form.querySelector('input[name="subject"]'):undefined;
      if (kind==='new' && (!usable(subject) || form.querySelectorAll('[name="subject"]').length!==1)) return {state:'unsupported',reason:'此页面没有唯一可用的标题输入框'};
      const choiceNodes=[];
      const choices=[];
      if (discuz && kind==='new') {
        const selects=Array.from(form.querySelectorAll('select[name="typeid"]'));
        if (selects.length>1) return {state:'unsupported',reason:'主题分类不唯一，请重新打开编辑器'};
        if (selects.length) {
          const select=selects[0];
          if(select.disabled || select.hasAttribute('disabled') || select.multiple || select.hasAttribute('multiple') || form.querySelectorAll('[name="typeid"]').length!==1)
            return {state:'unsupported',reason:'当前分类无法在原生编辑器中选择'};
          let control=null, menu=null, nodes=[], options=[];
          if(usable(select)) {
            nodes=Array.from(select.querySelectorAll('option')).filter(n=>positive(n.value || n.getAttribute('value')) &&
              !n.disabled && !n.hasAttribute('disabled') && !n.closest('optgroup[disabled]') && visible(n));
            options=nodes.map(n=>({value:n.value || n.getAttribute('value'),label:(n.textContent||'').replace(/\s+/g,' ').trim().slice(0,80)}));
          } else {
            // Discuz simulateSelect keeps a hidden single-option select and a displayed control.
            // Its named menu is presentation data, never a source of authentication fields.
            control=form.querySelector('#typeid_ctrl'); menu=document.querySelector('#append_parent > #typeid_ctrl_menu.sltm');
            const all=menu?Array.from(menu.querySelectorAll(':scope > ul > li')):[];
            if(select.id!=='typeid' || !control || !visible(control) || !menu || all.length<2 || all.length>101 ||
              select.querySelectorAll('option').length!==1 ||
              all.some((n,i)=>n.k_id!==i || typeof n.k_value!=='string' || !/^(?:0|[1-9]\d{0,9})$/.test(n.k_value)))
              return {state:'unsupported',reason:'暂时无法读取站点分类控件'};
            nodes=all.filter(n=>positive(n.k_value) && !n.hidden && n.getAttribute('aria-disabled')!=='true' &&
              !n.hasAttribute('disabled') && !/display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute('style')||''));
            options=nodes.map(n=>({value:n.k_value,label:(n.textContent||'').replace(/\s+/g,' ').trim().slice(0,80)}));
          }
          if(!options.length || options.length>100 || options.some(n=>!n.label) || new Set(options.map(n=>n.value)).size!==options.length)
            return {state:'unsupported',reason:'暂时无法读取主题分类'};
          choices.push({name:'typeid',title:'主题分类',required:true,options});
          choiceNodes.push({select,control,menu,options:nodes});
        }
      }
      const required=Array.from(form.querySelectorAll('[required],select[name="typeid"],select[name="sortid"]'))
        .filter(n=>n!==subject && n!==body && !choiceNodes.some(c=>c.select===n) && usable(n) && (n.getAttribute('type')||'').toLowerCase()!=='hidden');
      if (required.length) return {state:'unsupported',reason:'此版块还需选择分类或完成其他必填项，请在站点编辑器中处理'};
      const submitter=Array.from(form.querySelectorAll('button,input')).find(n=> {
        const type=(n.getAttribute('type') || (n.tagName==='BUTTON'?'submit':'text')).toLowerCase();
        return type==='submit' && usable(n);
      });
      if (!submitter || typeof form.requestSubmit!=='function' || submitter.hasAttribute('formaction') ||
        submitter.hasAttribute('formmethod') || submitter.hasAttribute('formtarget') || submitter.hasAttribute('onclick') ||
        submitter.hasAttribute('formnovalidate') || form.hasAttribute('novalidate') ||
        (form.getAttribute('target') && form.getAttribute('target')!=='_self')) return {state:'unsupported',reason:'此表单需要站点自己的发布确认，请在站点编辑器中处理'};
      if (document.documentElement.hasAttribute('data-arkdo-composer-submitted')) return {state:'unsupported',reason:'已尝试提交，请等待站点反馈，不要重复发布'};
      return {state:'ready',reason:'',form,body,subject,submitter,action:action.href,kind,choices,choiceNodes,
        titleRequired:kind==='new',subjectMaxLength:kind==='new'?fieldLimit(subject,tangpt?100:80):0,
        messageMaxLength:fieldLimit(body,60000)};
    };
    const sameForm = (left,right) => !!left && !!right && left.form===right.form && left.body===right.body &&
      left.subject===right.subject && left.submitter===right.submitter && left.action===right.action &&
      JSON.stringify(left.choices)===JSON.stringify(right.choices) && left.choiceNodes.length===right.choiceNodes.length &&
      left.choiceNodes.every((c,i)=>c.select===right.choiceNodes[i].select && c.control===right.choiceNodes[i].control &&
        c.menu===right.choiceNodes[i].menu && c.options.length===right.choiceNodes[i].options.length &&
        c.options.every((n,j)=>n===right.choiceNodes[i].options[j]));
    const describe = found => out(found.state,found.reason,{url:found.state==='ready'?current.href:'',
      titleRequired:found.titleRequired||false,subjectMaxLength:found.subjectMaxLength||0,messageMaxLength:found.messageMaxLength||0,choices:found.choices||[],formRevision:found.formRevision||0});`;
}

export function createSiteComposerInspectScript(): string {
  return `(() => { ${siteComposerPrelude()}
    const found=discover();
    if(found.state==='ready') {
      const old=document.__arkdoComposerInspection;
      const revision=sameForm(old,found) ? old.formRevision : (Number(old?.formRevision)||0)+1;
      found.formRevision=revision;
      document.__arkdoComposerInspection=found;
    }
    return describe(found);
  })()`;
}

export function createSiteComposerSubmitScript(expectedUrl: string, subject: string, message: string,
  selections: SiteComposerSelection[] = [], expectedChoices: SiteComposerChoice[] = [], formRevision: number = 0): string {
  const payload: string = JSON.stringify({ expectedUrl, subject, message, selections, expectedChoices, formRevision });
  return `(() => { ${siteComposerPrelude()}
    const payload=${payload};
    if (location.href!==payload.expectedUrl) return out('error','页面已切换，请重新打开编辑器');
    const found=discover();
    if(found.state!=='ready') return describe(found);
    const inspected=document.__arkdoComposerInspection;
    if((found.choices.length || payload.formRevision) && (!sameForm(inspected,found) || inspected.formRevision!==payload.formRevision))
      return out('error','发布表单已变化，请重新检查分类');
    if(JSON.stringify(found.choices)!==JSON.stringify(payload.expectedChoices) || !Array.isArray(payload.selections) ||
      payload.selections.length!==found.choices.length || payload.selections.some((s,i)=>!s || s.name!==found.choices[i].name ||
        !found.choices[i].options.some(o=>o.value===s.value))) return out('error','请选择有效的主题分类');
    if (!payload.message.trim() || (found.titleRequired && !payload.subject.trim())) return out('error','请填写标题和正文');
    if (payload.message.length>found.messageMaxLength || (found.titleRequired && payload.subject.length>found.subjectMaxLength)) return out('error','内容超过站点允许的长度');
    const setValue=(node,value)=> {
      node.value=value;
      node.dispatchEvent(new Event('input',{bubbles:true}));
      node.dispatchEvent(new Event('change',{bubbles:true}));
    };
    for(let i=0;i<found.choiceNodes.length;i++) {
      const choice=found.choiceNodes[i], value=payload.selections[i].value;
      if(choice.control) {
        const option=choice.options.find(n=>n.k_value===value);
        if(!option || typeof option.click!=='function') return out('error','分类状态已变化，请重新检查');
        option.click();
        if(choice.select.value!==value) return out('error','站点没有确认分类，请重新检查');
      } else setValue(choice.select,value);
    }
    if(found.titleRequired) setValue(found.subject,payload.subject);
    setValue(found.body,payload.message);
    const checked=discover();
    if(location.href!==payload.expectedUrl || checked.state!=='ready' || !sameForm(checked,found) || checked.choiceNodes.some((c,i)=>c.select.value!==payload.selections[i].value)) return out('error','表单状态已变化，请重新检查后发布');
    if(typeof found.form.checkValidity==='function' && !found.form.checkValidity()) return out('error','站点表单校验未通过，请检查必填内容');
    document.documentElement.setAttribute('data-arkdo-composer-submitted','true');
    try {
      found.form.requestSubmit(found.submitter);
      return out('submitted','已提交，请等待站点返回结果',{submitted:true,url:current.href});
    } catch (_) {
      return out('unknown','无法确认提交结果，请先查看主题，避免重复发布');
    }
  })()`;
}

/** 只认站点专门反馈区域的明确成功消息，返回帖子页本身不能证明发布成功。 */
export function createSiteComposerResultScript(): string {
  return `(() => { ${siteComposerPrelude()}
    if(!tangpt && !discuz) return out('unknown','已离开站点，无法确认发布结果');
    if(challenge()) return out('challenge','请完成站点安全验证后检查发布结果');
    if(login()) return out('login','登录已失效，请登录后检查发布结果');
    const notices=Array.from(document.querySelectorAll('#messagetext,.alert_right,.alert_error,#error')).filter(visible);
    const text=notices.map(n=>n.textContent||'').join(' ').replace(/\\s+/g,' ').trim().slice(0,500);
    if(/等待审核|需要审核|审核后|待审核/.test(text)) return out('unknown','站点提示需要审核，请稍后检查主题');
    if(/失败|错误|抱歉|无权|权限|不能为空|字数|间隔|验证码|error|denied|failed/i.test(text)) return out('error','站点未确认发布，请打开站点编辑器查看提示');
    if(/(?:主题|帖子|回复)(?:已|已经)?(?:发表|发布|提交)成功|(?:您的|你的)(?:主题|帖子|回复)(?:已|已经)(?:发表|发布)|(?:post|reply|topic) (?:has been |was )?(?:posted|published) successfully/i.test(text)) return out('success','站点已确认发布成功');
    return out('unknown','尚未取得明确发布结果，请查看主题确认，避免重复发布');
  })()`;
}
