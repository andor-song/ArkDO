// 仅提取当前已加载文档，不发请求、不读取账号字段、不提交表单。
export function createDiscuzPageScript(): string {
  return String.raw`(() => {
    const result = { kind:'unsupported', url:'', title:'吾爱破解', meta:'', items:[], blocks:[], pages:[], actions:[], categories:[], sorts:[] };
    const own = /^https:\/\/(?:www\.)?52pojie\.cn$/i;
    if (!own.test(location.origin)) return JSON.stringify(result);
    const clean = (value, max=12000) => String(value || '').replace(/[\t\r ]+/g,' ').replace(/ *\n */g,'\n').trim().slice(0,max);
    const hidden = node => {
      for (let n=node; n && n.nodeType===1; n=n.parentElement) {
        if (n.hidden || n.getAttribute('aria-hidden')==='true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute('style')||'')) return true;
        try { const s=getComputedStyle(n); if (s.display==='none' || s.visibility==='hidden') return true; } catch (_) {}
      }
      return false;
    };
    const skip = 'script,style,form,input,textarea,select,button,iframe,noscript,.aimg_tip,.pstatus';
    const text = (node, omit='') => {
      if (!node) return '';
      if (node.nodeType===3) return node.textContent || '';
      if (node.nodeType!==1 || node.matches(skip) || (omit && node.matches(omit)) || hidden(node)) return '';
      if (node.tagName==='BR') return '\n';
      return Array.from(node.childNodes).map(child=>text(child,omit)).join('') + (/^(P|DIV|LI|TR|H[1-6])$/.test(node.tagName)?'\n':'');
    };
    const readExtra = value => {
      if (value.length>256) return false;
      let context=value;
      try { if (!context.includes('=')) context=decodeURIComponent(context); } catch (_) { return false; }
      const seen=new Set();
      for (const pair of context.split('&')) {
        const split=pair.indexOf('='); if (split<1) return false;
        const key=pair.slice(0,split), entry=pair.slice(split+1);
        if (seen.has(key)) return false; seen.add(key);
        if (['page','typeid','digest'].includes(key)) { if (!/^\d{1,10}$/.test(entry)) return false; }
        else if (key==='filter') { if (!['author','typeid','digest','heat','dateline','lastpost','hot'].includes(entry)) return false; }
        else if (key==='orderby') { if (!['dateline','lastpost','replies','views','heats'].includes(entry)) return false; }
        else return false;
      }
      return seen.has('page');
    };
    const readUrl = raw => {
      try {
        const u=new URL(raw,location.href);
        if (!own.test(u.origin) || u.username || u.password || u.href.length>2048 ||
          (u.hash && !/^#(?:pid\d+|post_\d+|lastpost|top)$/.test(u.hash))) return '';
        if (/^\/(?:thread-[1-9]\d*-\d+-\d+|forum-[1-9]\d*-\d+)\.html$/.test(u.pathname)) return u.search?'':u.href;
        if (!['/','/forum.php'].includes(u.pathname)) return '';
        const seen=new Map(), repeated=new Set();
        for (const [key,value] of u.searchParams) {
          if (seen.has(key)) {
            if (!['typeid','orderby'].includes(key) || seen.get(key)!==value || repeated.has(key)) return '';
            repeated.add(key); continue;
          }
          seen.set(key,value);
          if (key==='mod') { if (!['forumdisplay','viewthread','guide','index'].includes(value)) return ''; }
          else if (['fid','tid','page','gid','typeid','authorid','digest'].includes(key)) { if (!/^\d{1,10}$/.test(value)) return ''; }
          else if (key==='mobile') { if (!/^[12]$/.test(value)) return ''; }
          else if (key==='view') { if (!['new','newthread','hot','digest','tech','soft'].includes(value)) return ''; }
          else if (key==='filter') { if (!['author','typeid','digest','heat','dateline','lastpost','hot'].includes(value)) return ''; }
          else if (key==='orderby') { if (!['dateline','lastpost','replies','views','heats'].includes(value)) return ''; }
          else if (key==='extra') { if (!readExtra(value)) return ''; }
          else return '';
        }
        if (u.searchParams.get('mod')==='forumdisplay' && !/^[1-9]\d*$/.test(u.searchParams.get('fid')||'')) return '';
        if (u.searchParams.get('mod')==='viewthread' && !/^[1-9]\d*$/.test(u.searchParams.get('tid')||'')) return '';
        return u.href;
      } catch (_) { return ''; }
    };
    const publicUrl = raw => {
      try {
        const u=new URL(raw,location.href);
        if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port || u.href.length>2048 ||
          !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(u.hostname) || /(?:^|\.)(?:localhost|local|internal)$/i.test(u.hostname)) return '';
        for (const section of u.href.split(/[?#]/).slice(1)) {
          for (const pair of section.split('&')) {
            if (/(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(decodeURIComponent(pair.split('=')[0]))) return '';
          }
        }
        return u.href;
      } catch (_) { return ''; }
    };
    const imageUrl = node => {
      for (const key of ['zoomfile','file','data-original','data-src','data-lazy-src','src']) {
        const raw=publicUrl(node.getAttribute(key)||'');
        const url=raw.split('#')[0];
        if (!url || !/\.(?:png|jpe?g|gif|webp|avif|bmp)(?:\?|$)/i.test(url) ||
          /(?:^|\/)(?:track(?:er)?|announce|download)(?:[/.]|$)/i.test(new URL(url).pathname) ||
          /\/(?:none|loading|blank)\.(?:gif|png)(?:\?|$)/i.test(url)) continue;
        return url;
      }
      return '';
    };
    result.url=readUrl(location.href);
    if (/\/member\.php$/.test(location.pathname) && /(?:[?&])mod=logging(?:&|$)/.test(location.search)) {
      result.kind='login'; return JSON.stringify(result);
    }
    if (document.querySelector('#challenge-running, #challenge-form, #cf-challenge-running') ||
      /Just a moment|安全验证|Checking your browser/i.test(document.title || '')) {
      result.kind='challenge'; return JSON.stringify(result);
    }
    if (!result.url) return JSON.stringify(result);
    const accessMessage=clean(text(document.querySelector('#messagetext')),600);
    if (/登录|权限|访问受限/.test(accessMessage)) {
      result.kind='login'; result.meta=accessMessage; return JSON.stringify(result);
    }
    result.title=clean(document.title,240).replace(/\s*-\s*吾爱破解\s*-\s*52pojie\.cn.*$/i,'').trim() || '吾爱破解';
    const addItem = (a, meta='') => {
      const url=readUrl(a.getAttribute('href')||''); const title=clean(text(a),500);
      if (url && title && !result.items.some(i=>i.url===url) && result.items.length<200) result.items.push({title,url,meta:clean(meta,600).replace(/\s+/g,' ')});
    };
    const posts=Array.from(document.querySelectorAll('[id^="postmessage_"]')).filter(n=>!hidden(n));
    if (posts.length) {
      result.kind='detail';
      result.title=clean(text(document.querySelector('#thread_subject')),500) || result.title;
      const add = (type,value='',url='',dimensions={}) => {
        value=type==='code' ? String(value||'').replace(/^\n+|\n+$/g,'').slice(0,12000) : clean(value);
        if (result.blocks.length<400 && (value || url)) result.blocks.push({type,text:value,url,...dimensions});
      };
      const walk = node => {
        if (result.blocks.length>=400) return;
        if (node.nodeType===3) { add('text',node.textContent); return; }
        if (node.nodeType!==1 || node.matches(skip) || hidden(node)) return;
        if (node.tagName==='IMG') {
          const url=imageUrl(node); if (!url) return;
          const dimensions={};
          for (const name of ['width','height']) { const n=Number(node.getAttribute(name)); if (n>0 && n<=100000) dimensions[name]=n; }
          add('image',node.getAttribute('alt')||'',url,dimensions); return;
        }
        if (node.matches('blockquote,.quote')) { add('quote',text(node)); for(const img of node.querySelectorAll('img')) walk(img); return; }
        if (node.matches('pre,.blockcode')) { add('code',text(node)); return; }
        if (/^H[1-6]$/.test(node.tagName)) { add('heading',text(node)); return; }
        if (node.tagName==='A') {
          if (node.querySelector('img')) { for (const child of node.childNodes) walk(child); return; }
          const url=readUrl(node.getAttribute('href')||'');
          if (url) add('link',text(node),url);
          else { const outside=publicUrl(node.getAttribute('href')||'');
            if (outside && !own.test(new URL(outside).origin) && !/^https?:\/\/(?:www\.)?tangpt\.top(?:[/?#]|$)/i.test(outside)) add('webLink',text(node),outside); else add('text',text(node)); }
          return;
        }
        if (!node.querySelector('img,a,blockquote,.quote,pre,.blockcode,h1,h2,h3,h4,h5,h6,ul,ol,li')) {
          add(node.tagName==='LI'?'listItem':'text',text(node)); return;
        }
        let inline='';
        const flush=()=>{ add('text',inline); inline=''; };
        for (const child of node.childNodes) {
          if (child.nodeType===3) inline+=child.textContent||'';
          else if (child.nodeType===1 && child.tagName==='BR') inline+='\n';
          else if (child.nodeType===1 && /^(SPAN|B|STRONG|EM|I|FONT)$/.test(child.tagName) && !child.querySelector('a,img')) inline+=text(child);
          else { flush(); walk(child); }
        }
        flush();
      };
      for (const post of posts.slice(0,50)) {
        const pid=post.id.replace('postmessage_','');
        const container=document.querySelector('#post_'+pid) || post.closest('.plhin') || post.parentElement;
        const author=Array.from(container.querySelectorAll('.authi .xw1, .res-author a, .authi a'))
          .map(node=>clean(text(node),100)).find(Boolean) || '';
        const time=clean(text(document.querySelector('#authorposton'+pid)),100);
        const floor=clean(text(container.querySelector('.pi strong a em')),30);
        add('postHeader',[author||'楼层',time,floor?floor+' 楼':''].filter(Boolean).join(' · '));
        walk(post);
      }
    } else {
      const boardId = raw => {
        const safe=readUrl(raw); if (!safe) return '';
        const u=new URL(safe); const path=u.pathname.match(/^\/forum-([1-9]\d*)-\d+\.html$/);
        return path ? path[1] : u.searchParams.get('mod')==='forumdisplay' ? u.searchParams.get('fid')||'' : '';
      };
      const board=boardId(result.url);
      const threadList=document.querySelector('#threadlist');
      if (board && threadList && !hidden(threadList)) {
        const current=new URL(result.url).searchParams;
        const currentType=current.get('typeid')||'';
        const currentFilter=current.get('filter')||'';
        const currentSort=['lastpost','heat','hot','digest'].includes(currentFilter) ? currentFilter :
          (!currentFilter || currentFilter==='typeid') ? (current.get('orderby')==='heats' ? 'heat' :
            !current.get('orderby') || current.get('orderby')==='lastpost' ? 'lastpost' : '') : '';
        const collect=(selector,items,category,max) => {
          for (const a of document.querySelectorAll(selector)) {
            if (hidden(a)) continue;
            const url=readUrl(a.getAttribute('href')||'');
            const title=clean(text(a,'.num'),80).replace(/\s+/g,' ');
            if (!url || boardId(url)!==board || !title || items.some(item=>item.url===url && item.title===title) || items.length>=max) continue;
            const params=new URL(url).searchParams;
            if (!category && !['lastpost','heat','hot','digest'].includes(params.get('filter'))) continue;
            const selected=category ? (params.get('typeid')||'')===currentType : params.get('filter')===currentSort;
            const marked=a.matches('.a,.xw1,[aria-current="page"],[aria-current="true"]') || !!a.closest('li.a');
            items.push({title,url,selected,marked});
          }
          const chosen=items.find(item=>item.marked) || items.find(item=>item.selected);
          for (const item of items) { item.selected=item===chosen; delete item.marked; }
        };
        collect('#thread_types a[href], .ttp a[href]',result.categories,true,40);
        collect('#threadlist .tf a[href]',result.sorts,false,8);
      }
      const threadLinks=document.querySelectorAll('#threadlist a.xst');
      const emptyBoard=board && threadList && Array.from(threadList.querySelectorAll('.emp')).some(node=>!hidden(node) && /尚无主题/.test(text(node)));
      if (threadLinks.length || emptyBoard) {
        result.kind='listing';
        for (const a of threadLinks) {
          const row=a.closest('tr') || a.closest('tbody') || a.parentElement;
          const by=Array.from(row.querySelectorAll('.by')).find(n=>n.querySelector('cite')) || row.querySelector('.by');
          const board=Array.from(row.querySelectorAll('.by')).find(n=>!n.querySelector('cite') && n.querySelector('a[href^="forum-"]'));
          const num=row.querySelector('.num');
          const counts=num? [clean(text(num.querySelector('a')),30),clean(text(num.querySelector('em')),30)] : [];
          // The site's narrow-screen stylesheet hides desktop columns and exposes .res-ti instead.
          const authorMeta=clean(text(by),180) || clean(text(row.querySelector('.res-ti')),180);
          addItem(a,[authorMeta.replace(/\s+/g,' '),board?clean(text(board),80):'',counts[0]?'回复 '+counts[0]:'',counts[1]?'浏览 '+counts[1]:'',/^stickthread_/.test((a.closest('tbody')||row).id||'')?'置顶':''].filter(Boolean).join(' · '));
        }
      } else {
        for (const a of document.querySelectorAll('.fl .fl_tb h2 a, .fl .fl_tb dt a')) {
          const cell=a.closest('td'); addItem(a,cell?text(cell.querySelector('p,dd')):'');
        }
        if (result.items.length) { result.kind='listing'; result.title='吾爱破解 · 版块'; result.meta=clean(text(document.querySelector('#chart .chart')),400).replace(/\s+/g,' '); }
      }
    }
    if (result.kind!=='listing') { result.categories=[]; result.sorts=[]; }
    for (const a of document.querySelectorAll('.pg a')) {
      const url=readUrl(a.getAttribute('href')||'');
      if (url && !result.pages.some(p=>p.url===url) && result.pages.length<20) result.pages.push({title:clean(text(a),40),url});
    }
    if (result.kind==='unsupported' && /登录|权限|访问受限/.test(text(document.querySelector('#messagetext')))) result.kind='login';
    return JSON.stringify(result);
  })()`;
}

export function createDiscuzMobileLayoutScript(): string {
  return String.raw`(() => {
    if (!/^https:\/\/(?:www\.)?52pojie\.cn$/i.test(location.origin)) return false;
    let viewport=document.querySelector('meta[name="viewport"]');
    if (!viewport) { viewport=document.createElement('meta'); viewport.name='viewport'; document.head.appendChild(viewport); }
    viewport.content='width=device-width, initial-scale=1';
    return true;
  })()`;
}
