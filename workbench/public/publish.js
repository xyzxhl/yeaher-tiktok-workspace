import {ui,e,uid,code,dt,field,input,options,btn,api,toast,poster,modal,icon,table} from './common.js';

const storageKey=()=> 'yeaher-publish:'+ui.mode;
const activeAccounts=()=>ui.s.accounts.filter(a=>a.active&&a.access);
const version=id=>ui.s.versions.find(v=>v.id===id);
const root=()=>document.querySelector('#publishComposer');
let accountId='',rows=[],key='',busy=false,revision=0,timer,pending=null,loaded='';
let displayed=null;
let step=1;
const stages=['选择账号','追加素材','设置排期','提交发布'];

function restore(){
  if(loaded===storageKey())return;
  loaded=storageKey();displayed=null;revision++;
  let saved={};
  try{saved=JSON.parse(sessionStorage.getItem(loaded))||{}}catch{}
  accountId=saved.account||''; rows=saved.rows||[]; key=saved.key||uid(); pending=saved.pending||null;
  step=Math.min(rows.length?4:accountId?2:1,Math.max(1,Number(saved.step)||(rows.length?2:1)));
}
function save(){sessionStorage.setItem(loaded,JSON.stringify({account:accountId,rows,key,pending,step}))}
function changed(){pending=null;displayed=null;key=uid();revision++;save()}
export function selectPublisher(id,openMaterials=false){
  if(busy)return;
  restore();
  accountId=id;
  if(openMaterials)step=2;
  save();
}
function addRow(v,target){
  if(rows.some(r=>r.version_id===v.id&&r.account===target))return false;
  rows.push({version_id:v.id,account:target,caption:v.caption||'',hashtags:'',ai_generated:false,brand:false,paid:false,when:''});
  changed();return true;
}
function accountName(id){
  const handle=ui.s.accounts.find(a=>a.id===id)?.handle;
  return handle?'@'+handle:'账号已移除';
}
function postRow(r,index){
  const v=version(r.version_id);
  if(!v)return '<p class="formerr">素材已不可用 '+btn('移出','dropAssigned',index,'subtle')+'</p>';
  const check=(name,label)=>'<label class="pub-check"><input type="checkbox" name="'+name+'" '+(r[name]?'checked':'')+'>'+label+'</label>';
  const title='<div><strong>'+e(v.title)+'</strong><small>'+e(accountName(r.account))+' · '+e(code(v.content))+' · V'+e(v.version)+'</small></div>';
  if(step===3)return '<article class="publish-row timing-row" data-post="'+index+'">'+title+
    field('指定时间（本机时区）',input('when',r.when,'type="datetime-local"'))+
    '<small data-slot="'+index+'" aria-live="polite"></small></article>';
  return '<article class="publish-row" data-post="'+index+'"><header class="between">'+title+'<div class="actions">'+btn('预览','previewAssigned',v.id,'subtle')+btn('移出','dropAssigned',index,'subtle')+'</div></header>'+
    '<div class="formgrid">'+field('发布文案','<textarea name="caption" rows="2" maxlength="2200">'+e(r.caption)+'</textarea>',true)+
    field('话题',input('hashtags',r.hashtags,'placeholder="#话题1 #话题2"'),true)+'</div>'+
    '<div class="pub-checks">'+check('ai_generated','AI 生成内容')+check('brand','推广自有品牌')+check('paid','付费品牌合作')+'</div></article>';
}
function accountStage(){
  const accounts=activeAccounts();
  if(!accounts.length)return '<a href="#accounts">连接可发布的 TikTok 账号 ›</a>';
  return '<div class="publish-accounts" role="radiogroup" aria-label="目标 TikTok 账号">'+accounts.map(a=>{
    const handle='@'+a.handle;
    return '<label class="publish-account"><input type="radio" name="target" value="'+e(a.id)+'" aria-label="'+e(handle)+'" '+(a.id===accountId?'checked':'')+'><span class="accountmark">'+e(a.handle.slice(0,2).toUpperCase())+'</span><span><strong>'+e(handle)+'</strong><small>'+e(a.zone)+'</small><small>'+e(a.slots.split(',').join(' / '))+' · 每天最多 '+e(a.cap)+' 条</small></span></label>';
  }).join('')+'</div>';
}
function materialStage(account){
  const chosen=rows.filter(r=>r.account===accountId).map(r=>r.version_id);
  const used=new Set(ui.s.tasks.filter(t=>t.account===accountId&&t.state!=='cancelled').map(t=>t.version_id));
  const available=account?ui.s.versions.filter(v=>v.review!=='returned'&&v.project===account.project&&(!v.assigned_account||v.assigned_account===accountId)&&!used.has(v.id)&&!chosen.includes(v.id)):[];
  const target='<div class="publish-target"><span>追加到 <strong>'+e(account?accountName(account.id):'请选择账号')+'</strong></span>'+btn('切换账号','publishStep','1','subtle')+'</div>';
  const upload='<div class="append-tools"><label class="button file-pick">'+icon('plus')+'追加视频<input type="file" name="appendFiles" multiple accept=".mp4,video/mp4"></label><small>MP4 · 可多选 · 每条最多 256 MiB</small></div>';
  const previous=available.length?'<details class="saved-media"><summary>从待排素材中选择（'+available.length+'）</summary><div class="actions"><select name="saved" aria-label="待排素材">'+options(available.map(v=>[String(v.id),v.title+' · '+code(v.content)]),'')+'</select>'+btn('加入本批','useAssigned')+'</div></details>':'';
  return target+(account?upload+previous:'')+rows.map(postRow).join('');
}
function submissionStage(){
  return table(['视频 / 账号','文案与话题','发布标记','计划发布时间'],rows.map((r,index)=>{
    const v=version(r.version_id);
    const flags=[r.ai_generated&&'AI 生成内容',r.brand&&'推广自有品牌',r.paid&&'付费品牌合作'].filter(Boolean);
    return ['<strong>'+e(v?.title||'素材已不可用')+'</strong><small>'+e(accountName(r.account))+'</small>',
      '<span class="wrap">'+e(r.caption||'—')+'</span><small class="wrap" data-tags="'+index+'"></small>',e(flags.join(' · ')||'—'),'<span data-slot="'+index+'"></span>'];
  }));
}
function stepNav(){
  return '<nav class="publish-steps" aria-label="发布步骤">'+stages.map((name,i)=>{
    const stage=i+1,active=stage===step,done=stage<step;
    return '<button type="button" data-act="publishStep" data-id="'+stage+'" '+(active?'aria-current="step" ':'')+(done?'':'disabled')+'><span class="step-dot">'+(done?icon('check'):stage)+'</span><span>'+e(name)+'</span></button>';
  }).join('')+'</nav>';
}
function draw(){
  const box=root();if(!box)return;
  const account=activeAccounts().find(a=>a.id===accountId);
  const total=rows.length+' 条视频 · '+new Set(rows.map(r=>r.account)).size+' 个账号';
  let body;
  if(step===1)body=accountStage();
  if(step===2)body=materialStage(account);
  if(step===3)body='<p class="hint">留空按账号规则顺排。手动指定时间使用本机时区 '+e(Intl.DateTimeFormat().resolvedOptions().timeZone)+'，计划发布显示账号当地时间。</p>'+rows.map(postRow).join('');
  if(step===4)body=submissionStage();
  const canAdvance=step===1?Boolean(account||rows.length):rows.length>0;
  const next=step===4?btn('提交发布（'+rows.length+'）','sendAssigned','','primary'):
    '<button class="primary" data-act="publishStep" data-id="'+(step+1)+'" '+(canAdvance?'':'disabled')+'>下一步 · '+stages[step]+' ›</button>';
  box.innerHTML=stepNav()+'<div class="publish-stage"><h2 tabindex="-1">'+stages[step-1]+'</h2>'+body+'</div>'+
    '<p class="formerr" data-publish-message role="status"></p><footer class="publish-submit"><small>'+e(rows.length?total:'')+'</small><div class="actions">'+
    (step>1?btn('上一步','publishStep',String(step-1)):'')+next+'</div></footer>';
  box.oninput=event=>{
    const card=event.target.closest('[data-post]');if(!card)return;
    const el=event.target;
    rows[+card.dataset.post][el.name]=el.type==='checkbox'?el.checked:el.value;
    changed();message('');if(step===3){showSlots([]);schedulePreview()}
  };
  box.onchange=async event=>{
    const el=event.target;
    if(el.name==='target'){selectPublisher(el.value);box.querySelector('.publish-submit .primary').disabled=false}
    if(el.name==='appendFiles')await appendFiles(Array.from(el.files));
  };
  if(busy)lock(true);
  if(step>=3){
    if(pending||displayed)showSlots(pending?.rows||displayed);
    else{showSlots([]);schedulePreview()}
  }
}
export function mountPublisher(){restore();root().dataset.mode=ui.mode;draw()}
function message(text){const el=root()?.querySelector('[data-publish-message]');if(el)el.textContent=text}
function lock(flag){
  const box=root();if(!box)return;
  for(const el of box.querySelectorAll(flag?'input:enabled,textarea:enabled,select:enabled,button:enabled':'[data-publish-lock]')){
    el.disabled=flag;if(flag)el.dataset.publishLock='';else delete el.dataset.publishLock;
  }
}
const uploadKeys=new Map();
async function appendFiles(files){
  if(busy||!files.length)return;
  if(rows.length+files.length>200){message('每批最多 200 条视频');return}
  const account=accountId,mode=ui.mode;
  busy=true;lock(true);
  let added=0;const failures=[];
  try{
    for(const file of files){
      message('正在追加 '+file.name);
      try{
        if(!file.size||file.size>256*1024*1024||!/[.]mp4$/i.test(file.name))throw Error('请选择 256 MiB 以内的 MP4');
        const {local}=await api('upload',null,{method:'POST',headers:{'Content-Type':'video/mp4'},body:file});
        const signature=JSON.stringify([mode,account,local,file.name]);
        if(!uploadKeys.has(signature))uploadKeys.set(signature,uid());
        const v=await api('append',{account,local,key:uploadKeys.get(signature),filename:file.name,title:file.name.replace(/[.]mp4$/i,'').slice(0,160)||'视频'});
        if(!version(v.id))ui.s.versions.unshift({...v,project:ui.s.accounts.find(a=>a.id===account)?.project});
        if(addRow(v,account))added++;else failures.push(file.name+' 已在此账号的本批素材中');
      }catch(err){failures.push(file.name+' · '+err.message)}
    }
  }finally{busy=false;draw();message(failures.join('；'));if(added)toast('已给 @'+(activeAccounts().find(a=>a.id===account)?.handle||account)+' 追加 '+added+' 条视频')}
}
function payload(){return rows.map(({when,...r})=>({...r,due:when?new Date(when).getTime():null}))}
function showSlots(preview){
  const box=root();if(!box)return;
  box.querySelectorAll('[data-slot]').forEach(el=>{
    const r=preview[Number(el.dataset.slot)];el.textContent=r?.error||(r?.due?'计划发布 '+dt(r.due,r.zone)+' · '+r.zone:'正在计算排期…');
    el.classList.toggle('formerr',Boolean(r?.error));
  });
  box.querySelectorAll('[data-tags]').forEach(el=>{el.textContent=preview[Number(el.dataset.tags)]?.hashtags||''});
  const submit=box.querySelector('[data-act="sendAssigned"]');
  if(submit)submit.disabled=!pending&&(preview.length!==rows.length||preview.some(r=>r.error));
}
function schedulePreview(){
  clearTimeout(timer);
  if(!rows.length||busy)return;
  const current=++revision;
  timer=setTimeout(async()=>{
    try{
      const preview=await api('preview',{rows:payload()});
      if(current===revision){displayed=preview;showSlots(preview)}
    }
    catch(err){if(current===revision)message(err.message)}
  },180);
}
export function publisherBusy(){return busy}
export async function publishAction(act,id){
  if(busy)return;
  if(act==='publishStep'){
    const next=Number(id);
    if(next<1||next>4||next>step+1)return;
    if(next===2&&!rows.length&&!activeAccounts().some(a=>a.id===accountId))return;
    if(next>=3&&!rows.length)return;
    if(next===4){
      busy=true;lock(true);revision++;clearTimeout(timer);
      try{
        displayed=pending?.rows||await api('preview',{rows:payload()});
        showSlots(displayed);
        const invalid=displayed.find(row=>row.error);
        if(invalid){message(invalid.title+' · '+invalid.error);return}
      }catch(err){message(err.message);return}
      finally{busy=false;lock(false)}
    }
    step=next;save();draw();root()?.querySelector('h2')?.focus();return;
  }
  if(act==='dropAssigned'){rows.splice(Number(id),1);changed();draw();return}
  if(act==='previewAssigned'){const v=version(Number(id));modal(v.title,'<video controls preload="metadata" src="'+e(poster(v))+'"></video>');return}
  busy=true;lock(true);
  try{
    if(act==='useAssigned'){
      const v=version(Number(root().querySelector('[name=saved]').value));
      if(rows.length>=200)throw Error('每批最多 200 条视频');
      if(v.review==='pending'){await api('review',{id:v.id,review:'approved'});v.review='approved'}
      addRow(v,accountId);
    }else if(act==='sendAssigned'){
      if(!pending){
        const preview=displayed;if(!preview)throw Error('请等待排期计算完成');
        showSlots(preview);const problem=preview.find(r=>r.error);if(problem)throw Error(problem.title+' · '+problem.error);
        pending={key,rows:preview};save();
      }
      const {batch}=await api('commit',pending);
      rows=[];step=1;uploadKeys.clear();changed();
      location.hash='receipts';await ui.refresh();toast('已创建发布任务 · '+batch.slice(0,10));
    }
  }catch(err){
    if(err.status===400){changed();busy=false;showSlots([]);schedulePreview()}
    message(err.message);return;
  }
  finally{busy=false;lock(false)}
  draw();
}
