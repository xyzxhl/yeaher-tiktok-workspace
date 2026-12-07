export const $=s=>document.querySelector(s);
export const development=document.documentElement.dataset.channel==='development';
export const ui={mode:development?'demo':new URLSearchParams(location.search).get('mode')||localStorage.getItem('yeaher-mode')||'live',s:{accounts:[],versions:[],tasks:[]},r:null,filters:{},query:'',status:'',page:'overview',refresh:async()=>{}};
if(!['live','demo'].includes(ui.mode))ui.mode='live';
export const e=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
export const n=v=>v==null?'—':Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2});
export const uid=()=>crypto.randomUUID();
export const code=v=>'C'+String(v).padStart(4,'0');
export function date(t,options={},zone){if(!t)return '—';return new Intl.DateTimeFormat('zh-CN',{...options,timeZone:zone||Intl.DateTimeFormat().resolvedOptions().timeZone,hourCycle:'h23'}).format(t)}
export const dt=(t,z)=>date(t,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'},z);
export const sampleTime=(t,z)=>date(t,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'},z);
export const hh=(t,z)=>date(t,{hour:'2-digit',minute:'2-digit'},z);
export function localDate(t=Date.now()){const d=new Date(t-delta(t));return d.toISOString().slice(0,10)}
const delta=t=>new Date(t).getTimezoneOffset()*60000;
export function inputTime(t){return new Date(t-delta(t)).toISOString().slice(0,16)}
export const stateName={pending:'待确认',approved:'可排期',returned:'待补件',scheduled:'工作台已排期',sending:'提交中',processing:'平台处理中',unknown:'待核实',failed:'发布失败',published:'已发布',cancelled:'已取消',collected:'已采集'};
export const tag=v=>`<span class="tag ${({pending:'amber',approved:'green',returned:'red',scheduled:'blue',sending:'amber',processing:'amber',unknown:'red',failed:'red',published:'green',collected:'green'})[v]||''}">${e(stateName[v]||v)}</span>`;
const paths={overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',media:'M4 5h16v14H4z M10 9l5 3-5 3z',users:'M15 20v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7 M16 4a3 3 0 0 1 0 6 M17 14a4 4 0 0 1 3 4v2',calendar:'M4 6h16v15H4z M8 3v6 M16 3v6 M4 11h16 M8 15h2 M14 15h2',receipt:'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h6',chart:'M4 4v16h17 M8 15l4-5 3 2 5-7',play:'M7 4l13 8-13 8z',check:'M4 12l5 5L20 6',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',heart:'M12 20 4 12C-1 5 7 1 12 7c5-6 13-2 8 5z',plus:'M12 5v14 M5 12h14',down:'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',link:'M8 14l7-7 M6 11l-2 2a4 4 0 0 0 6 6l2-2 M12 6l2-2a4 4 0 0 1 6 6l-2 2',clock:'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M12 6v6l4 2'};
export const icon=k=>`<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[k]||paths.media}"/></svg>`;
export const btn=(name,act,id='',cls='',glyph='')=>`<button class="${e(cls)}" data-act="${e(act)}" data-id="${e(id)}">${glyph?icon(glyph):''}${e(name)}</button>`;
export const options=(rows,chosen)=>rows.map(([v,name])=>`<option value="${e(v)}" ${v===chosen?'selected':''}>${e(name)}</option>`).join('');
export function table(heads,rows,empty='暂无记录',expanded){
  if(!rows.length)return '<div class="empty">'+e(empty)+'</div>';
  const body=rows.map((cells,i)=>{
    const detail=expanded?.(i);
    return '<tr>'+cells.map(x=>'<td>'+x+'</td>').join('')+'</tr>'+
      (detail?'<tr class="expanded-row"><td colspan="'+heads.length+'">'+detail+'</td></tr>':'');
  }).join('');
  return '<div class="tablewrap"><table><thead><tr>'+heads.map(h=>'<th>'+e(h)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
}
export const panel=(title,sub,body,action='')=>`<section class="panel"><div class="cardhead"><div><h2>${e(title)}</h2>${sub?'<p>'+e(sub)+'</p>':''}</div>${action}</div>${body}</section>`;
export const head=(title,sub,actions='')=>`<div class="pagehead"><div><h1>${e(title)}</h1><p>${e(sub)}</p></div><div class="actions">${actions}</div></div>`;
export const field=(title,control,full=false)=>`<label class="field ${full?'full':''}">${e(title)}${control}</label>`;
export const input=(name,value='',extra='')=>`<input name="${e(name)}" value="${e(value)}" ${extra}>`;
export const actlink=(name,page)=>`<a href="#${page}">${e(name)} ›</a>`;
export async function api(path,body,init){
  const res=await fetch('/api/'+ui.mode+'/'+path,init??(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
  const json=await res.json();if(!res.ok){const err=new Error(json.error||'操作失败');err.status=res.status;throw err}return json;
}
export function toast(msg){const el=$('#toast');el.textContent=msg;el.classList.add('visible');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('visible'),3400)}
const previousHTML=new WeakMap();
export function paint(root,html){
  if(previousHTML.get(root)===html)return;
  const tables=node=>Array.from(node.querySelectorAll('.tablewrap'));
  const key=el=>el.closest('section')?.querySelector('h2')?.textContent||el.querySelector('th')?.textContent;
  const offsets=new Map(tables(root).map(el=>[key(el),[el.scrollLeft,el.scrollTop]]));
  const active=document.activeElement;
  let selector='';
  if(root.contains(active)){
    if(active.id)selector='#'+CSS.escape(active.id);
    else for(const attr of ['data-act','data-filter','data-saved','data-id','href']){
      if(active.hasAttribute(attr))selector+='['+attr+'="'+CSS.escape(active.getAttribute(attr))+'"]';
    }
  }
  root.innerHTML=html;previousHTML.set(root,html);
  if(selector)root.querySelector(selector)?.focus({preventScroll:true});
  for(const el of tables(root)){
    const offset=offsets.get(key(el));
    if(offset){el.scrollLeft=offset[0];el.scrollTop=offset[1]}
  }
}
export function postUrl(handle,id,link){
  if(link){
    try{const u=new URL(link);if(u.protocol==='https:'&&['www.tiktok.com','tiktok.com'].includes(u.hostname)&&!u.username&&!u.password)return u.href}catch{}
  }
  return /^[\w.]+$/.test(handle||'')&&/^\d{1,20}$/.test(id||'')?'https://www.tiktok.com/@'+encodeURIComponent(handle)+'/video/'+id:'';
}
export function linkedTitle(title,url){
  return url?'<a href="'+e(url)+'" target="_blank" rel="noopener noreferrer">'+e(title)+'</a>':e(title);
}
export function modal(title,html){$('#modalTitle').textContent=title;$('#modalBody').innerHTML=html+'<div class="formerr" role="alert"></div>';if(!$('#dialog').open)$('#dialog').showModal()}
export function close(){$('#dialog').close()}
export function error(msg){const el=$('#dialog[open] .formerr');if(el)el.textContent=msg;else toast(msg)}
export const acc=id=>ui.s.accounts.find(a=>a.id===id);
export const ver=id=>ui.s.versions.find(v=>v.id===Number(id));
export function poster(v){return v.local?'/api/'+ui.mode+'/media?id='+encodeURIComponent(v.local):ui.mode==='demo'?'/demo-media.mp4':v.url}

