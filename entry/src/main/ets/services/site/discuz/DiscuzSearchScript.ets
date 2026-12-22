// Read-only search DOM projection. Bing is used only when the forum itself redirects to its site search.
export function createDiscuzSearchScript(): string {
  return String.raw`(() => {
    const result={state:'unsupported',title:'吾爱破解搜索',items:[],pages:[],emptyReason:''};
    const own=/^https:\/\/(?:www\.)?52pojie\.cn$/i;
    const bingOrigin=origin=>/^https:\/\/(?:www|cn)\.bing\.com$/.test(origin);
    const bing=bingOrigin(location.origin);
    if (!own.test(location.origin) && !bing) return JSON.stringify(result);
    const clean=(value,max=600)=>String(value||'').replace(/\s+/g,' ').trim().slice(0,max);
    const visible=node=>{
      for(let n=node;n&&n.nodeType===1;n=n.parentElement){
        if(n.hidden||n.getAttribute('aria-hidden')==='true'||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute('style')||''))return false;
        try{const s=getComputedStyle(n);if(s.display==='none'||s.visibility==='hidden')return false;}catch(_){}
      }return true;
    };
    const text=node=>{
      if(!node)return '';
      if(node.nodeType===3)return node.textContent||'';
      if(node.nodeType!==1||node.matches('script,style,form,input,textarea,select,button,noscript,iframe')||!visible(node))return '';
      return Array.from(node.childNodes).map(text).join(' ');
    };
    const searchPage=raw=>{
      try{
        const u=new URL(raw,location.href);
        if(u.username||u.password||u.port||u.hash||u.href.length>4096)return '';
        const seen=new Set();
        if(bingOrigin(u.origin)&&u.pathname==='/search'){
          let scope='';
          for(const [rawKey,value] of u.searchParams){
            const key=rawKey.toLowerCase();
            if(seen.has(key)||/[\u0000-\u001f\u007f]/.test(value))return '';seen.add(key);
            if(key==='q'){scope=value;if(value.length>160)return '';}
            else if(key==='first'||key==='count'){if(!/^[1-9]\d{0,5}$/.test(value))return '';}
            else if(['form','sp','sc','qs','pq','sk','cvid','fpig'].includes(key)){if(value.length>160||/[<>]/.test(value))return '';}
            else return '';
          }
          return /(?:^|\s)site:52pojie\.cn\s*$/i.test(scope)?u.href:'';
        }
        if(!own.test(u.origin)||u.pathname!=='/search.php'||u.searchParams.get('mod')!=='forum')return '';
        for(const [key,value] of u.searchParams){
          if(seen.has(key)||/[\u0000-\u001f\u007f]/.test(value))return '';seen.add(key);
          if(key==='mod'){if(value!=='forum')return '';}
          else if(key==='searchid'){if(!/^[1-9]\d{0,9}$/.test(value))return '';}
          else if(key==='page'){if(!/^[1-9]\d{0,5}$/.test(value))return '';}
          else if(key==='srchtxt'){if(!value.trim()||value.length>120)return '';}
          else if(key==='searchsubmit'){if(!['yes','true'].includes(value))return '';}
          else if(key==='source'){if(value!=='hotsearch')return '';}
          else if(key==='srchtype'){if(value!=='title')return '';}
          else if(key==='orderby'){if(!['lastpost','dateline','replies','views'].includes(value))return '';}
          else if(key==='ascdesc'){if(!['asc','desc'].includes(value))return '';}
          else return '';
        }
        if(u.searchParams.has('searchid'))return u.searchParams.has('srchtxt')||u.searchParams.has('source')||u.searchParams.has('srchtype')?'':u.href;
        if(u.searchParams.has('srchtxt'))return u.searchParams.has('searchsubmit')&&!u.searchParams.has('page')?u.href:'';
        return seen.size===1?u.href:'';
      }catch(_){return '';}
    };
    if(!searchPage(location.href))return JSON.stringify(result);
    const message=clean(text(document.querySelector('#messagetext')),600);
    if(Array.from(document.querySelectorAll('#challenge-form,#challenge-running,#cf-challenge-running,#b_captcha,#captcha')).some(visible)||
      /Just a moment|Checking your browser|安全验证|Verify you are human/i.test(document.title||'')){
      result.state='challenge';return JSON.stringify(result);
    }
    if(!bing&&/登录|权限|访问受限/.test(message)){result.state='login';return JSON.stringify(result);}
    const topicUrl=raw=>{
      try{
        let u=new URL(raw,location.href);
        if(bing&&bingOrigin(u.origin)&&u.pathname==='/ck/a'){
          const values=u.searchParams.getAll('u');if(values.length!==1||!/^a1[A-Za-z0-9_-]+={0,2}$/.test(values[0])||values[0].length>3000)return '';
          let encoded=values[0].slice(2).replace(/-/g,'+').replace(/_/g,'/');encoded+='='.repeat((4-encoded.length%4)%4);
          const binary=atob(encoded);let percent='';for(let i=0;i<binary.length;i++)percent+='%'+binary.charCodeAt(i).toString(16).padStart(2,'0');
          u=new URL(decodeURIComponent(percent));
        }
        if(!own.test(u.origin)||u.username||u.password||u.port||u.href.length>2048||
          (u.hash&&!/^#(?:pid\d+|post_\d+|lastpost|top)$/.test(u.hash)))return '';
        if(/^\/thread-[1-9]\d*-\d+-\d+\.html$/.test(u.pathname))return u.search?'':u.href;
        if(u.pathname!=='/forum.php'||u.searchParams.get('mod')!=='viewthread'||!/^[1-9]\d{0,9}$/.test(u.searchParams.get('tid')||''))return '';
        const seen=new Set();for(const [key,value] of u.searchParams){
          if(seen.has(key))return '';seen.add(key);
          if(key==='mod'){if(value!=='viewthread')return '';}
          else if(['tid','page','authorid'].includes(key)){if(!/^[1-9]\d{0,9}$/.test(value))return '';}
          else if(key==='extra'){if(!/^page(?:=|%3D)\d{1,10}$/i.test(value))return '';}
          else return '';
        }return u.href;
      }catch(_){return '';}
    };
    const containers=Array.from(document.querySelectorAll(bing?'#b_results .b_algo':'#threadlist .pbw, #threadlist li, .slst .pbw'));
    let visibleCards=0;let recognizedCards=0;
    for(const node of containers){
      if(!visible(node)||result.items.length>=100)continue;
      visibleCards++;
      // Public mobile Bing samples use .b_algoheader > a > h2; desktop uses h2 > a.
      const heading=bing?node.querySelector('h2'):null;
      const link=bing?(heading?.querySelector('a[href]')||heading?.closest('a[href]')):
        node.querySelector('h3 a, .xs3 a, a.xst');
      if(!link||!node.contains(link)||!visible(link))continue;
      const title=clean(text(heading||link),500);if(!title)continue;
      recognizedCards++;
      const url=topicUrl(link.getAttribute('href')||'');
      if(!url||result.items.some(item=>item.url===url))continue;
      const summary=node.querySelector(bing?'.b_caption p, .b_lineclamp2, .b_lineclamp3':'p');
      result.items.push({title,url,meta:clean(text(summary),800)});
    }
    const query=u=>Array.from(u.searchParams.entries()).find(([key])=>key.toLowerCase()==='q')?.[1]||'';
    const pageKey=u=>bing?query(u)+':'+(u.searchParams.get('first')||'1')+':'+(u.searchParams.get('count')||''):
      (u.searchParams.get('searchid')||'')+':'+(u.searchParams.get('page')||'1');
    const current=new URL(location.href);const pageKeys=new Set([pageKey(current)]);
    for(const link of document.querySelectorAll(bing?'.b_pag a':'.pg a')){
      if(result.pages.length>=20||!visible(link))continue;
      const url=searchPage(link.getAttribute('href')||'');if(!url||result.pages.some(page=>page.url===url))continue;
      const next=new URL(url);
      if(bing&&(next.origin!==current.origin||query(next)!==query(current)))continue;
      if(!bing&&(next.origin!==current.origin||(current.searchParams.has('searchid')&&next.searchParams.get('searchid')!==current.searchParams.get('searchid'))))continue;
      const title=clean(text(link)||link.getAttribute('aria-label')||link.getAttribute('title'),40);
      const key=pageKey(next);if(!title||pageKeys.has(key))continue;pageKeys.add(key);
      result.pages.push({title:/^next(?: page)?$/i.test(title)?'下一页':/^previous(?: page)?$/i.test(title)?'上一页':title,url});
    }
    if(containers.length||document.querySelector(bing?'#b_results':'#threadlist,.slst')||/没有找到|没有搜索到|无相关/.test(message))result.state='ready';
    const unknownResult=node=>{
      if(!node)return false;
      if(node.nodeType===3)return !!clean(node.textContent);
      if(node.nodeType!==1||node.matches('.b_algo,.b_pag,.b_no,script,style,form,input,textarea,select,button,noscript,iframe')||!visible(node))return false;
      return Array.from(node.childNodes).some(unknownResult);
    };
    if(bing&&result.items.length===0&&(visibleCards>recognizedCards||unknownResult(document.querySelector('#b_results'))))result.state='unsupported';
    if(result.state==='ready'&&result.items.length===0){
      result.emptyReason=bing&&recognizedCards>0?'no_topics':'no_results';
      result.title=result.emptyReason==='no_topics'?'本页没有吾爱破解帖子':'没有找到相关帖子';
    }
    return JSON.stringify(result);
  })()`;
}
