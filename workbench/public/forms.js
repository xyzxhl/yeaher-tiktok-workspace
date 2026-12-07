import {$,ui,development,e,n,code,dt,sampleTime,date,tag,btn,options,table,field,input,api,modal,close,toast,error,acc,inputTime,paint,linkedTitle,postUrl} from './common.js';
const footer=(s,id='')=>`<div class="modalfoot"><button type="button" data-act="close">关闭</button><button type="submit" class="primary" ${id}>${e(s)}</button></div>`;
const complete=async msg=>{await ui.refresh();close();toast(msg)};
const task=id=>ui.s.tasks.find(t=>t.id===id);
function rules(id){const a=acc(id);
  modal('@'+a.handle+' · 账号规则',`<form data-form="rules" data-id="${e(id)}"><div class="formgrid">
  ${field('项目',input('project',a.project,'required'))}${field('账号时区（IANA）',input('zone',a.zone,'required'))}
  ${field('固定时段',input('slots',a.slots,'required'))}${field('每日上限',input('cap',a.cap,'type="number" min="1" max="100" required'))}
  ${field('发帖日（0 为周日，逗号分隔）',input('days',a.days,'required'),true)}
  ${field('账号人设',input('persona',a.persona))}${field('拍摄方向',input('direction',a.direction))}
  <label class="listcheck"><input type="checkbox" name="active" ${a.active?'checked':''}>启用账号</label></div>${footer('保存规则')}</form>`)
}
async function removeAccountDialog(id){
  await ui.refresh();
  const a=acc(id);
  if(!a)throw Error('该账号已移除');
  const tasks=ui.s.tasks.filter(t=>t.account===id);
  const scheduled=tasks.filter(t=>t.state==='scheduled').map(t=>t.id);
  const inFlight=tasks.some(t=>['sending','processing','unknown'].includes(t.state));
  modal('从工作台移除 @'+a.handle+'？',`<form data-form="removeAccount" data-id="${e(id)}" data-generation="${a.last_removed}" data-scheduled="${e(JSON.stringify(scheduled))}">
    <p>${scheduled.length?'确认后将取消 <strong>'+scheduled.length+' 条</strong>待发布排期。':'该账号当前没有待发布排期。'}</p>
    ${inFlight?'<p>已提交的任务可能仍会在 TikTok 发布。重新添加同一账号后，工作台可继续查询已有受理号。</p>':''}
    <p>工作台将清除本机授权并停止采集。TikTok 账号和已发视频仍在，已有回执和数据快照可继续查看。</p>
    <div class="modalfoot"><button type="button" data-act="close">保留账号</button><button type="submit">确认移除</button></div></form>`);
}
async function detail(id){
  modal('发布任务详情','<div id="receiptDetail">正在读取回执…</div>');
  $('#receiptDetail').dataset.id=id;
  await refreshReceipt();
}
export async function refreshReceipt(){
  const body=$('#receiptDetail');
  if(!body||body.dataset.loading)return;
  body.dataset.loading='1';
  try{
    const d=await api('detail?id='+encodeURIComponent(body.dataset.id));
    if(!body.isConnected||!$('#dialog').open)return;
    if(!d.task){paint(body,'任务不存在');return}
    paintReceipt(body,d.task,d);
  }finally{delete body.dataset.loading}
}
function paintReceipt(body,t,d){
  const id=t.id,url=postUrl(t.handle,t.post,t.url_out);
  const item=(k,v)=>'<dt>'+e(k)+'</dt><dd>'+e(v??'—')+'</dd>';
  paint(body,`<h3>${linkedTitle(t.title,url)}　${tag(t.state)}</h3><dl class="detailgrid">
  ${item('成片',code(t.content)+' V'+t.version)}${item('目标账号','@'+t.handle)}${item('计划时间',dt(t.due,t.zone)+' '+t.zone)}${item('任务 ID',t.id)}${item('批次',t.batch)}${item('渠道受理号',t.share)}${item('最终帖子 ID',t.post)}${item('实际发布',t.posted?dt(t.posted,t.zone):null)}${item('文案',t.caption)}${item('话题',t.hashtags||'—')}${item('AI 生成标记',t.ai_generated?'是':'否')}${item('处理说明',t.note||null)}</dl>
  ${t.account_removed?'<p class="hint">账号已移除，以下为工作台已保存的记录。</p>':''}
  <h3>回执时间线</h3>${d.events.map(x=>`<div class="listing"><small>${dt(x.at)} · 尝试 ${x.attempt}</small>　${tag(x.state)} <span class="wrap">${e(x.note)}</span></div>`).join('')}
  <h3>数据快照</h3>${table(['采集时间','播放','点赞','评论','分享','收藏'],d.snapshots.map(x=>[sampleTime(x.at),n(x.video_views),n(x.likes),n(x.comments),n(x.shares),n(x.favorites)]),'等待首份快照')}
  <div class="modalfoot">${url?`<a class="button" href="${e(url)}" target="_blank" rel="noreferrer">查看原帖</a>`:''}
  ${t.state==='scheduled'?btn('取消排期','cancel',id)+btn('改期 / 换版','reschedule',id):''}${!t.account_removed&&t.state==='failed'?btn('重新尝试','retry',id):''}${!t.account_removed&&t.state==='published'?btn('再次采集','collect',id):''}</div>`)
}
function videoTable(posts,account,empty,showSavedAt=false){
  const zone=account.zone;
  const headers=['视频','发布时间','播放','点赞','评论','分享','收藏'];
  if(showSavedAt)headers.push('数据采集时间');
  return table(headers,posts.map(p=>{
    const title='<span class="wrap">'+linkedTitle(p.caption||('视频 '+p.id),postUrl(account.handle,p.id,p.url))+'</span>';
    const row=[title,date(p.posted,{dateStyle:'medium',timeStyle:'short'},zone),n(p.video_views),n(p.likes),n(p.comments),n(p.shares),n(p.favorites)];
    if(showSavedAt)row.push(sampleTime(p.at,zone));
    return row;
  }),empty);
}
async function savedVideos(id){
  const account=acc(id)||ui.s.archivedAccounts?.find(a=>a.id===id);
  if(!account)throw Error('账号列表已变更，请刷新');
  modal('@'+account.handle+' · 历史视频','<div id="savedVideos" aria-live="polite">正在读取已导入的视频…</div>');
  const body=$('#savedVideos');
  let timer,sequence=0;
  const open=()=>body.isConnected&&$('#dialog').open;
  async function load(page=1){
    clearTimeout(timer);
    const current=++sequence;
    try{
      const result=await api('saved-history?'+new URLSearchParams({account:id,page}));
      if(!open()||current!==sequence)return;
      const {job,total,posts,pages}=result;
      const running=job?.state==='pending';
      const status=running?'正在导入，已保存 '+total+' 条。':job?.state==='done'?'已导入 '+total+' 条 · 最近完成于 '+dt(job.updated,account.zone):job?.note||'';
      const controls=[];
      if(!account.removed){
        controls.push(running?'<button disabled>正在导入</button>':'<button data-saved="import">补充导入历史视频</button>');
        controls.push(btn('实时查看','liveVideos',id,'subtle'));
      }
      if(result.page>1)controls.push('<button data-saved="page" data-page="'+(result.page-1)+'">上一页</button>');
      if(result.page<pages)controls.push('<button data-saved="page" data-page="'+(result.page+1)+'">下一页</button>');
      const empty=job?.state==='done'?'TikTok 未返回公开视频':running?'正在读取 TikTok 公开视频…':'暂无已导入的视频';
      paint(body,'<p class="hint">'+e(status)+'</p>'+videoTable(posts,account,empty,true)+
        (total?'<small>第 '+result.page+' / '+pages+' 页 · '+e(account.zone)+'</small>':'')+'<div class="modalfoot">'+controls.join('')+'</div>');
      if(!account.removed)timer=setTimeout(()=>{if(open())load(result.page)},running?2000:6000);
    }catch(err){if(open()&&current===sequence)paint(body,'<p>'+e(err.message)+'</p><button data-saved="page" data-page="'+page+'">重新读取</button>')}
  }
  body.onclick=async ev=>{
    const button=ev.target.closest('[data-saved]');
    if(!button||button.disabled)return;
    button.disabled=true;
    try{
      if(button.dataset.saved==='import')await api('import-history',{account:id});
      await load(Number(button.dataset.page||1));
    }catch(err){if(open())error(err.message)}finally{button.disabled=false}
  };
  await load();
}
async function showAccountVideos(account){
  modal('@'+account.handle+' · 历史视频','<p class="hint">账号公开发布的视频，包含接入前的作品。指标为查询时的累计值。</p><div id="accountVideos"></div>');
  const body=$('#accountVideos');
  const pages=[];
  let busy=false;
  const buttons=(page)=>'<div class="modalfoot">'+(pages.length>1?'<button data-history="back">上一页</button>':'')+
    '<button data-history="refresh">刷新本页</button>'+(page?.next?'<button data-history="next">下一页</button>':'')+'</div>';
  function show(page){
    const list=videoTable(page.videos,account,page.next?'本页没有可见视频，可继续翻页':'TikTok 在此页未返回公开视频');
    body.innerHTML='<small>第 '+pages.length+' 页 · 发布时间按 '+e(account.zone)+' 显示 · 读取于 '+e(dt(page.at))+'</small>'+list+buttons(page);
  }
  async function load(cursor,replace){
    if(busy)return;
    busy=true;
    const current=pages.at(-1);
    if(!current)body.innerHTML='<p role="status">正在读取 TikTok 视频…</p>';
    body.querySelectorAll('button').forEach(b=>{b.disabled=true});
    try{
      const result=await api('account-videos',{account:account.id,cursor});
      if(!body.isConnected||!$('#dialog').open)return;
      if(result.next && pages.some(p=>p.cursor===result.next))throw Error('TikTok 返回了重复页，请刷新重试');
      const page={cursor,videos:result.posts,next:result.next,at:result.at};
      if(replace&&pages.length)pages.pop();
      pages.push(page);show(page);
    }catch(err){
      if(!body.isConnected||!$('#dialog').open)return;
      if(current)show(current);else body.innerHTML=buttons(null);
      body.insertAdjacentHTML('afterbegin','<p class="formerr" role="alert">'+e(err.message)+'</p>');
    }finally{busy=false}
  }
  body.onclick=async ev=>{
    const act=ev.target.closest('[data-history]')?.dataset.history;
    if(!act||busy)return;
    if(act==='back'){pages.pop();show(pages.at(-1))}
    else if(act==='next')await load(pages.at(-1).next,false);
    else await load(pages.at(-1)?.cursor||'',true);
  };
  await load('',false);
}
export async function action(act,id,el){
  if(act==='close'){close();return true}
  if(act==='accountVideos')await savedVideos(id);
  else if(act==='liveVideos')await showAccountVideos(acc(id));
  else if(act==='rules')rules(id);
  else if(act==='removeAccount')await removeAccountDialog(id);
  else if(act==='mediaGrant')modal('连接 R2 素材托管','<form data-form="mediaGrant"><p class="hint">由所有者配置 Pages 素材服务的连接密钥。</p>'+field('素材托管连接密钥',input('grant','','type="password" required minlength="32" autocomplete="new-password"'))+footer('保存连接密钥')+'</form>');
  else if(act==='appSecret'){
    if(ui.mode!=='live')return true;
    modal(ui.s.configured?'更换应用密钥':'配置应用密钥','<form data-form="secret"><p class="hint">Yeaher Operations Workspace 的密钥由当前 Windows 用户加密保存。</p>'+field('应用密钥',input('secret','','type="password" required autocomplete="new-password"'))+footer('保存密钥')+'</form>');
  }
  else if(act==='connect'){
    if(development){modal('演练账号','<p>开发版使用预置的模拟账号。真实账号授权请使用正式发行包。</p>');return true}
    if(ui.mode==='demo'){modal('添加 TikTok 账号','<p>请在真实运营空间添加个人号。</p><div class="modalfoot">'+btn('进入真实运营','goLive','','primary')+'</div>');return true}
    if(!ui.s.configured){
      modal('先配置应用','<p>请先在「应用设置」保存一次密钥，再回来添加账号。</p><div class="modalfoot">'+btn('去应用设置','settings','','primary')+'</div>');return true;
    }
    const a=id?acc(id):null;
    modal(a?'重新授权 @'+a.handle:'添加 TikTok 账号','<form data-form="chooseAccount" data-id="'+e(id||'')+'">'+
      field('登录方式','<select name="window"><option value="isolated">使用 Chrome 无痕窗口登录</option><option value="current">使用当前浏览器的 TikTok 登录</option></select>')+
      '<p class="hint">每次无痕登录都从新的会话开始。授权返回后，请核对实际 @用户名，再确认添加。</p>'+footer('前往 TikTok 选择账号')+'</form>');
  }
  else if(act==='settings'){close();location.hash='settings'}
  else if(act==='goLive'){location.assign('/?mode=live#accounts')}
  else if(act==='detail')await detail(id);
  else if(act==='collect'){await api('collect',{id});toast('已加入采集队列');close()}
  else if(act==='retry'){await api('change',{id,action:'retry'});await complete('任务已重新排队')}
  else if(act==='cancel'){modal('取消这条排期？',`<p>${e(task(id).title)} · @${e(task(id).handle)}</p><div class="modalfoot">${btn('保留任务','close')}${btn('确认取消','doCancel',id,'primary')}</div>`)}
  else if(act==='doCancel'){await api('change',{id,action:'cancel'});await complete('已取消排期')}
  else if(act==='reschedule'){const t=task(id);modal('改期 / 换版',`<form data-form="reschedule" data-id="${e(id)}">${field('本机计划时间',input('when',inputTime(t.due),'type="datetime-local" required'))}${field('成片版本','<select name="version_id">'+options(ui.s.versions.filter(v=>v.content===t.content&&v.review==='approved').map(v=>[String(v.id),'V'+v.version+' · '+v.title]),String(t.version_id))+'</select>')}${footer('保存')}</form>`)}
  else return false;
  return true;
}
export async function submit(f){
  const data=new FormData(f),v=Object.fromEntries(data),type=f.dataset.form;
  if(type==='rules'){await api('rules',{...v,id:f.dataset.id,active:data.has('active')});await complete('账号规则已保存')}
  else if(type==='removeAccount'){
    const result=await api('remove-account',{id:f.dataset.id,last_removed:Number(f.dataset.generation),scheduled:JSON.parse(f.dataset.scheduled)});
    await complete(result.cancelled?'账号已移除，已取消 '+result.cancelled+' 条排期':'账号已移除');
  }
  else if(type==='secret'){await api('configure',{secret:v.secret});f.reset();await complete('应用密钥已保存')}
  else if(type==='mediaGrant'){await api('configure-media',{grant:v.grant});f.reset();await complete('素材托管连接密钥已保存')}
  else if(type==='chooseAccount'){
    const r=await api('authorize',{account:f.dataset.id||null,window:v.window});
    if(r.opened){close();toast('已打开 Chrome 无痕窗口，请在新窗口登录所选账号')}
    else if(v.window==='isolated'){throw Error('未能启动 Chrome 无痕窗口，请重新选择登录方式。')}
    else location.assign(r.url);
  }
  else if(type==='reschedule'){await api('change',{id:f.dataset.id,action:'reschedule',version_id:+v.version_id,due:new Date(v.when).getTime()});await complete('计划已更新')}
}

