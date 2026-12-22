import { SiteAccountPageKind } from './SiteAccountPagePolicy';
import { createSiteAccountScript } from './SiteAccountScript';

/** Public-upstream synthetic contracts; no requests, controls, hidden values or HTML cross the bridge. */
export function createSiteAccountPageScript(kind: SiteAccountPageKind, uid: string, revision: number): string {
  return `(() => { const kind = ${JSON.stringify(kind)}; const expectedUid = ${JSON.stringify(uid)}; const revision = ${revision}; const account = JSON.parse(${createSiteAccountScript()});` + String.raw`
    const tang = /^https:\/\/(?:www\.)?tangpt\.top(?::443)?$/i.test(location.origin);
    const out = { kind, state:'unsupported', url:location.href, title:'账号页面', meta:'', fields:[],blocks:[],items:[],pages:[],
      provider:tang?'tangpt':'discuz', accountUid:expectedUid, sessionRevision:revision };
    const finish = () => JSON.stringify(out);
    if (account.state === 'guest') { out.state='login'; return finish(); }
    if (account.state !== 'signedIn' || account.uid !== expectedUid) return finish();
    const visible = n => {
      if (!n) return false;
      for (let p=n.nodeType === 1?n:n.parentElement;p;p=p.parentElement) {
        if (p.hidden || p.getAttribute('aria-hidden') === 'true') return false;
        const s=getComputedStyle(p); if (s.display==='none' || s.visibility==='hidden') return false;
      }
      return true;
    };
    const forbiddenNode = n => n.nodeType===1 && n.matches('script,style,input,select,textarea,button,noscript,iframe,object,embed,.pm_o,.o,.p_pop');
    let visited=0, overflow=false;
    const text = (n, bodyMode=false) => {
      if (!n || !visible(n) || forbiddenNode(n)) return '';
      if (++visited>50000) { overflow=true; return ''; }
      if (n.nodeType===3) return n.textContent||'';
      if (n.nodeType!==1) return '';
      if (n.tagName==='BR') return '\n';
      if (n.tagName==='A' && !bodyMode && !link(n)) return '';
      return Array.from(n.childNodes).map(child=>text(child,bodyMode)).join('') + (/^(P|DIV|LI|TR|DD|DT)$/.test(n.tagName)?'\n':'');
    };
    const fieldText = n => {
      if(!n||!visible(n)||forbiddenNode(n))return '';
      if(n.nodeType===3)return n.textContent||'';
      return n.nodeType===1?Array.from(n.childNodes).map(fieldText).join(''):'';
    };
    const clean = (n,max=600) => text(n).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
    const resolve = n => {
      if (!n || !visible(n)) return null;
      try { const u=new URL(n.getAttribute('href')||'',location.href);
        if (u.origin!==location.origin || u.username || u.password || u.href.length>2048) return null;
        const keys=Array.from(u.searchParams.keys()); if (new Set(keys).size!==keys.length) return null;
        if (keys.some(k=>/auth|pass|token|formhash|delete|ignore|submit|logout/i.test(k))) return null;
        return u;
      } catch (_) { return null; }
    };
    const publicUrl = value => {
      try {const u=new URL(value,location.href);
        if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.href.length>2048||u.port&&!['80','443'].includes(u.port)||
          !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(u.hostname)||/(?:^|\.)(?:localhost|local|internal)$/i.test(u.hostname))return null;
        for(const key of u.searchParams.keys())if(/passkey|password|token|api[_-]?key|auth|csrf|response/i.test(key))return null;
        if(/[?#].*(?:passkey|password|token|api[_-]?key|auth|csrf|response)/i.test(u.href))return null;
        return u;
      }catch(_){return null;}
    };
    const link = n => {
      if(!n||!visible(n))return null;
      const external=publicUrl(n.getAttribute('href')||'');
      if(external&&!/^(?:www\.)?(?:tangpt\.top|52pojie\.cn)$/i.test(external.hostname))return {url:external.href,target:'web'};
      const u=resolve(n); if(!u) return null;
      const p=u.searchParams, keys=Array.from(p.keys()); const only=ks=>keys.every(k=>ks.includes(k));
      const pos=k=>/^[1-9]\d{0,9}$/.test(p.get(k)||'');
      if (tang && u.pathname==='/details.php' && only(['id','hit']) && pos('id')) return {url:u.href,target:'reader'};
      if (tang && u.pathname==='/forums.php' && only(['action','topicid','forumid','page']) &&
        ((p.get('action')==='viewtopic'&&pos('topicid')) || (p.get('action')==='viewforum'&&pos('forumid')))) return {url:u.href,target:'reader'};
      if (!tang && u.pathname==='/forum.php') {
        if (p.get('mod')==='redirect' && p.get('goto')==='findpost' && only(['mod','goto','ptid','pid']) && pos('ptid') && pos('pid'))
          return {url:u.origin+'/forum.php?mod=viewthread&tid='+p.get('ptid')+'#pid'+p.get('pid'),target:'reader'};
        if ((p.get('mod')==='viewthread'&&pos('tid') || p.get('mod')==='forumdisplay'&&pos('fid')) && only(['mod','tid','fid','page'])) return {url:u.href,target:'reader'};
      }
      if (!tang && /^\/(?:thread-\d+-\d+-\d+|forum-\d+-\d+)\.html$/.test(u.pathname) && keys.length===0) return {url:u.href,target:'reader'};
      if (tang && u.pathname==='/userdetails.php' && only(['id']) && pos('id')) return {url:u.href,target:'account'};
      if (tang && u.pathname==='/messages.php' && p.get('action')==='viewmessage' && only(['action','id']) && pos('id')) return {url:u.href,target:'account'};
      if (!tang && u.pathname==='/home.php' && p.get('mod')==='space') {
        if (only(['mod','uid','do']) && pos('uid') && (!p.has('do') || p.get('do')==='profile')) return {url:u.origin+'/home.php?mod=space&uid='+p.get('uid')+'&do=profile',target:'account'};
        if (p.get('do')==='pm' && ((p.get('subop')==='view' && only(['mod','do','subop','touid','plid','type','page']) &&
          (pos('touid')&&!p.has('plid')&&!p.has('type') || pos('plid')&&!p.has('touid')&&p.get('type')==='1')) ||
          (p.get('subop')==='viewg' && only(['mod','do','subop','pmid']) && pos('pmid')))) return {url:u.href,target:'account'};
      }
      return null;
    };
    const title = document.querySelector(tang?'h1':'#ct h1,.u_profile h2');
    if (title && visible(title)) out.title=clean(title,240)||out.title;
    const denied=document.querySelector('#messagetext,.error');
    if (denied && /没有权限|无权|权限不足|permission denied|access denied/i.test(clean(denied))) {out.state='forbidden';out.meta=clean(denied);return finish();}
    let recognized=false;
    const addItem = (id,title,summary,url,meta,hasUnread,target) => {
      if (!id || !title || !url || out.items.some(x=>x.id===id&&x.url===url)) return;
      out.items.push({id,title:title.slice(0,240),summary:summary.slice(0,1200),url,meta:meta.slice(0,600),hasUnread:!!hasUnread,target});
    };
    let bodyLength=0;
    const bodyText=n=>text(n,true).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,' ').trim();
    const addBody = (node, excluded=[]) => {
      bodyLength+=bodyText(node).length;
      if (bodyLength>200000) {overflow=true;return;}
      let buffer='';
      const flush=()=>{const value=buffer.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,' ').trim();if(value)out.blocks.push({type:'text',text:value,url:''});buffer='';};
      const walk=n=>{
        if(!n||excluded.includes(n)||!visible(n)||forbiddenNode(n))return;
        if(n.nodeType===3){buffer+=n.textContent||'';return;}
        if(n.nodeType!==1)return;
        if(n.tagName==='A') {
          const target=link(n);
          if(target) {
            flush();const value=bodyText(n);if(value)out.blocks.push({type:target.target==='web'?'webLink':'link',text:value,url:target.url});
            const images=child=>{
              if(!child||excluded.includes(child)||!visible(child)||forbiddenNode(child))return;
              if(child.tagName==='IMG')walk(child);else Array.from(child.children).forEach(images);
            };
            Array.from(n.children).forEach(images);
          } else Array.from(n.childNodes).forEach(walk);
          return;
        }
        if(n.tagName==='IMG') {
          flush();const u=publicUrl(n.getAttribute('src')||'');const label=(n.getAttribute('alt')||'图片').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,240);
          if(u&&!u.hash&&(/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(u.pathname)||u.hostname==='dbimgs.audiences.me'&&u.pathname==='/'&&u.search)&&
            !/(?:^|\/)(?:track(?:er)?|announce|download)(?:[/.]|$)/i.test(u.pathname)) {
            const block={type:'image',text:label,url:u.href};
            const width=Number(n.getAttribute('width')),height=Number(n.getAttribute('height'));
            if(Number.isFinite(width)&&width>0&&width<=100000)block.width=width;
            if(Number.isFinite(height)&&height>0&&height<=100000)block.height=height;
            out.blocks.push(block);
          }else out.blocks.push({type:'text',text:'图片暂无法显示：'+label,url:''});
          return;
        }
        if(n.tagName==='BLOCKQUOTE'||n.tagName==='PRE'){flush();const value=bodyText(n);if(value)out.blocks.push({type:n.tagName==='PRE'?'code':'quote',text:value,url:''});return;}
        if(n.tagName==='BR'){buffer+='\n';return;}
        Array.from(n.childNodes).forEach(walk);
        if(/^(P|DIV|LI|TR|DD)$/.test(n.tagName))buffer+='\n';
      };
      walk(node);flush();
    };
    if (kind==='profile') {
      const allowed=/^(注册时间|注册日期|加入日期|等级|用户组|上传量|上传|下载量|下载|分享率|魔力|最后活动|最后活动时间|最后访问|在线时间|积分|Join date|Class|Uploaded|Downloaded|Ratio|Bonus|Last seen)$/i;
      const nodes=Array.from(document.querySelectorAll(tang?'td.rowhead':'.u_profile li > em'));
      recognized=tang?!!title&&nodes.length>0:!!document.querySelector('.u_profile h2');
      for (const labelNode of nodes) {
        const label=clean(labelNode,80).replace(/[:：]$/,''); if(!allowed.test(label)) continue;
        const valueNode=tang?labelNode.nextElementSibling:labelNode.parentElement;
        if (!valueNode || tang&&!valueNode.classList.contains('rowfollow')) continue;
        let value=fieldText(valueNode).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,1000); if(!tang) value=value.slice(clean(labelNode,80).length).trim();
        if(value && !out.fields.some(x=>x.label===label)) out.fields.push({label,value});
      }
    } else if (tang && kind==='messages') {
      for (const a of document.querySelectorAll('a[href]')) {
        const target=link(a), row=a.closest('tr');
        if(!target || target.target!=='account' || !/\/messages\.php\?/.test(target.url) || !row) continue;
        const cells=Array.from(row.children).filter(n=>n.tagName==='TD'); if(cells.length!==5 || !visible(row)) continue;
        recognized=true; const id=new URL(target.url).searchParams.get('id');
        addItem(id,clean(a,240),'',target.url,clean(cells[2])+' · '+clean(cells[3]),!!row.querySelector('img.unreadpm'),'account');
      }
    } else if (tang && kind==='message') {
      for(const table of document.querySelectorAll('table')) {
        const rows=Array.from(table.querySelectorAll('tr')).filter(n=>n.closest('table')===table);
        if(rows.length<3)continue;
        const head=Array.from(rows[0].children), values=Array.from(rows[1].children), body=Array.from(rows[2].children);
        if(head.length!==2 || !head.every(n=>n.classList.contains('colhead')) || values.length!==2 ||
          !values.every(n=>n.classList.contains('rowfollow')) || body.length!==1 || body[0].getAttribute('colspan')!=='2' || !visible(table)) continue;
        recognized=!!title; out.meta=clean(values[0])+' · '+clean(values[1]); addBody(body[0]); break;
      }
    } else if (!tang && kind==='message') {
      const box=document.querySelector('#pm_ul');
      if(box && visible(box)) {
        for(const row of box.querySelectorAll('dl[id^="pmlist_"]')) {
          const body=row.querySelector('dd.ptm'); if(!body || !visible(body))continue;
          const author=body.querySelector(':scope > .xw1'), date=body.querySelector(':scope > .xg1');
          const heading=clean(author)+' · '+clean(date); if(heading.trim()!=='·')out.blocks.push({type:'postHeader',text:heading,url:''});
          addBody(body,[author,date]); recognized=true;
        }
        const announcement=box.querySelector('.pm_smry');
        if(!recognized && announcement && visible(announcement)){addBody(announcement);recognized=true;}
      }
    } else if (!tang && kind==='notifications') {
      for(const row of document.querySelectorAll('#ct .nts dl[notice]')) {
        if(!visible(row))continue; const body=row.querySelector('.ntc_body'); if(!body)continue;
        recognized=true;
        const a=Array.from(body.querySelectorAll('a[href]')).find(n=>link(n)?.target==='reader');
        const target=link(a); if(!target) { const value=clean(body,1200); if(value)out.blocks.push({type:'text',text:value,url:''});continue; }
        addItem(row.getAttribute('notice'),clean(body,240),clean(body,1200),target.url,clean(row.querySelector('dt .xg1')),/font-weight\s*:\s*bold/.test(body.getAttribute('style')||''),target.target);
      }
    } else if (!tang && kind==='messages') {
      const form=document.querySelector('#deletepmform');
      if(form) for(const row of form.querySelectorAll('dl[id^="pmlist_"],dl[id^="gpmlist_"]')) {
        if(!visible(row))continue; const id=(row.id.match(/^(?:gpmlist|pmlist)_(\d+)$/)||[])[1];
        const a=row.querySelector('a[id="'+row.id+'_a"]') || Array.from(row.querySelectorAll('a[href]')).find(n=>link(n)?.target==='account'&&/subop=viewg/.test(n.getAttribute('href')||''));
        const target=link(a), body=row.querySelector('.pm_c'); if(!id || !target || !body)continue;
        recognized=true; const summary=clean(body,1200);
        addItem(id,summary.slice(0,80)||clean(a),summary,target.url,clean(body.querySelector('.xg1')),row.classList.contains('newpm'),'account');
      }
    } else if (!tang && kind==='favorites') {
      const list=document.querySelector('#favorite_ul');
      if(list) for(const row of list.querySelectorAll(':scope > li[id^="fav_"]')) {
        if(!visible(row))continue; const a=Array.from(row.querySelectorAll('a[href]')).find(n=>!n.id.startsWith('a_delete_')&&link(n)?.target==='reader');
        const target=link(a); if(!target)continue; recognized=true;
        addItem(row.id.slice(4),clean(a,240),clean(row.querySelector('.quote'),1200),target.url,clean(row.querySelector('.xg1')),false,'reader');
      }
    } else if (!tang && (kind==='topics'||kind==='replies')) {
      for(const row of document.querySelectorAll('#ct .tl #delform tr')) {
        const a=row.querySelector('th a[href]'),target=link(a); if(!target||target.target!=='reader')continue;
        recognized=true;addItem(target.url,clean(a,240),'',target.url,clean(row.querySelector('.num,.by')),false,'reader');
      }
    } else if(tang && kind==='favorites') {
      for(const a of document.querySelectorAll('table.torrents a[href]')) {
        const target=link(a);if(!target||!target.url.includes('/details.php?'))continue;recognized=true;
        addItem(new URL(target.url).searchParams.get('id'),clean(a,240),'',target.url,clean(a.closest('tr')),false,'reader');
      }
    }
    let empty=null;
    if(tang && kind==='messages' && document.querySelector('td.colhead')) {
      empty=Array.from(document.querySelectorAll('p[align="center"]')).find(n=>/^(?:No messages[.!]?|没有.*消息[。！]?|无消息[。！]?)$/i.test(clean(n)));
    } else if(tang && kind==='favorites' && title && visible(title)) {
      // Pinned NexusPHP torrents.php emits this own-account heading immediately before stdmsg().
      const current=new URL(location.href), p=current.searchParams, keys=Array.from(p.keys());
      const own=resolve(title.querySelector('a[href]'));
      const table=title.nextElementSibling;
      const pairs=[['收藏的种子','没有结果！','没有种子:('],['收藏的種子','沒有結果！','沒有種子:('],["'s Bookmarked Torrents",'Nothing found!','No Torrents :(']];
      const contract=pairs.find(pair=>clean(title,240)===account.name+pair[0]);
      if(current.pathname==='/torrents.php' && new Set(keys).size===keys.length &&
        keys.every(key=>['inclbookmarked','allsec','incldead','spstate','page'].includes(key)) &&
        p.get('inclbookmarked')==='1' && p.get('allsec')==='1' && p.get('incldead')==='0' &&
        (!p.has('spstate')||p.get('spstate')==='0') && (!p.has('page')||/^(?:0|[1-9]\d{0,7})$/.test(p.get('page'))) &&
        own && own.pathname==='/userdetails.php' && own.searchParams.get('id')===expectedUid && contract &&
        table && table.matches('table.main[align="center"][width="500"]') && visible(table)) {
        const rows=Array.from(table.querySelectorAll('tr')).filter(row=>row.closest('table')===table);
        const cell=rows.length===1&&rows[0].children.length===1?rows[0].children[0]:null;
        const children=cell?Array.from(cell.children):[];
        if(cell && cell.matches('td.embedded') && children.length===2 && children[0].tagName==='H2' &&
          children[1].matches('table[width="100%"][border="1"][cellpadding="10"]') &&
          visible(children[0]) && clean(children[0])===contract[1]) {
          const bodyTable=children[1];
          const bodyRows=Array.from(bodyTable.querySelectorAll('tr')).filter(row=>row.closest('table')===bodyTable);
          const body=bodyRows.length===1&&bodyRows[0].children.length===1?bodyRows[0].children[0]:null;
          if(body && body.matches('td.text') && visible(body) && clean(body)===contract[2])empty=body;
        }
      }
    } else if(!tang) {
      const contract=(kind==='topics'||kind==='replies') ? ['#ct > .mn .tl > #delform > table td > p.emp','还没有相关的帖子'] : {
        favorites:['#ct > .mn > .bm > p.emp','您还没有添加任何收藏'],
        notifications:['#ct > .mn > .bm > div.emp','暂时没有提醒内容'],
        messages:['#ct > .mn > .bm > div.emp','当前没有相应的短消息'],
        message:['#ct > .mn > .bm > div.emp','当前没有相应的短消息']
      }[kind];
      if(contract) empty=Array.from(document.querySelectorAll(contract[0])).find(n=>visible(n)&&clean(n)===contract[1]);
    }
    if(!recognized && empty && visible(empty)) {out.state='empty';out.meta=clean(empty);}
    else if(recognized) out.state='ready';
    const family = u => { const copy=new URL(u.href);copy.hash='';copy.searchParams.delete('page');copy.searchParams.delete('from');
      if(tang&&copy.pathname==='/messages.php'&&!copy.searchParams.has('id')){
        if(!copy.searchParams.has('action'))copy.searchParams.set('action','viewmailbox');
        if(!copy.searchParams.has('box')||copy.searchParams.get('box')==='0')copy.searchParams.set('box','1');
      }
      if(tang&&copy.pathname==='/torrents.php'&&copy.searchParams.get('inclbookmarked')==='1'&&!copy.searchParams.has('spstate'))copy.searchParams.set('spstate','0');
      if(!tang&&copy.searchParams.get('do')==='pm'&&!copy.searchParams.has('subop')&&!copy.searchParams.has('filter'))copy.searchParams.set('filter','privatepm');
      if(!tang&&['favorite','thread'].includes(copy.searchParams.get('do'))&&!copy.searchParams.has('uid'))copy.searchParams.set('uid',expectedUid);
      if(!tang&&copy.searchParams.get('do')==='thread'&&!copy.searchParams.has('order'))copy.searchParams.set('order','dateline');
      if(!tang&&copy.searchParams.get('do')==='notice'){
        if(!copy.searchParams.has('view'))copy.searchParams.set('view','all');
        if(!copy.searchParams.has('type'))copy.searchParams.set('type','');
        if(!copy.searchParams.has('isread'))copy.searchParams.set('isread','1');
      }
      copy.searchParams.sort();return copy.href; };
    for(const a of document.querySelectorAll('.pg a[href],.nexus-pagination a[href],a.pgb[href],a.nxt[href]')) {
      const u=resolve(a); if(!u || !u.searchParams.has('page') || family(u)!==family(new URL(location.href)))continue;
      const title=Array.from(a.childNodes).map(child=>text(child)).join('').replace(/\s+/g,' ').trim().slice(0,80); if(title&&!out.pages.some(p=>p.url===u.href))out.pages.push({title,url:u.href});
    }
    if (overflow || out.items.length>200 || out.blocks.length>400 || out.fields.length>30 || out.pages.length>20) {
      out.state='unsupported';out.meta='页面内容超过当前支持范围';
    }
    if(!['ready','empty'].includes(out.state)) {out.fields=[];out.blocks=[];out.items=[];out.pages=[];}
    return finish();
  })()`;
}
