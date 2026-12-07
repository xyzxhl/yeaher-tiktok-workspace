import {$,ui,development,e,n,code,date,dt,sampleTime,hh,inputTime,localDate,tag,stateName,icon,btn,panel,table,head,actlink,options,api,modal,close,toast,error,acc,paint,postUrl,linkedTitle} from './common.js';
import {mountPublisher,selectPublisher,publishAction,publisherBusy} from './publish.js';
import {action,submit,refreshReceipt} from './forms.js';
import {accountSchedule,addDay} from './schedule-utils.js';
const pages={overview:['运营总览','overview'],accounts:['TikTok 账号','users'],schedule:['排期发布','calendar'],receipts:['任务管理','receipt'],analytics:['数据复盘','chart'],settings:['应用设置','link']};
const accountCell=(a,i=0)=>`<div class="inline"><span class="accountmark v${i%3}">${e(a.handle.slice(0,2).toUpperCase())}</span><div><strong>@${e(a.handle)}</strong><small>${e(a.project)}${a.removed?' · 已移除':''}</small></div></div>`;
const content=t=>`<strong>${linkedTitle(t.title,postUrl(t.handle,t.post,t.url_out))}</strong><small>${t.source==='history'?'历史导入':code(t.content)+' · V'+t.version} · ${e(t.kind)}</small>`;
const actions=()=>'<a class="button primary" href="#schedule">'+icon('calendar')+'排期发布</a>';
const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
let calendarMonth=localDate().slice(0,7);
let receiptView='list';
const monthLabel=month=>Number(month.slice(0,4))+'年'+Number(month.slice(5))+'月';
function chooseMonth(year){
  const months=Array.from({length:12},(_,i)=>{
    const value=String(year).padStart(4,'0')+'-'+String(i+1).padStart(2,'0');
    return `<button type="button" data-act="setMonth" data-id="${value}" aria-pressed="${value===calendarMonth}">${i+1}月</button>`;
  });
  modal('选择月份',`<div class="monthyear"><button data-act="pickerYear" data-id="${year-1}" ${year<=1?'disabled':''} aria-label="上一年">‹</button>
    <strong aria-live="polite">${year}年</strong><button data-act="pickerYear" data-id="${year+1}" ${year>=9999?'disabled':''} aria-label="下一年">›</button></div>
    <div class="monthchoices">${months.join('')}</div>`);
}
function cards(r){
  return '<div class="cards">'+[['calendar','待发布任务',r.scheduled,'工作台内已确认的排期'],['check','已发布帖子',r.published,'含工作台发布和历史导入'],['eye','累计播放',r.values.video_views,'已取数 '+r.coverage.video_views+' / '+r.posts.length+' 帖'],['heart','互动率',r.engagement==null?'—':n(r.engagement)+'%','（点赞 + 评论 + 分享）/ 播放']].map(([glyph,title,value,note])=>`<section class="card"><div class="metricname"><span class="metricicon">${icon(glyph)}</span>${title}</div><div class="number">${typeof value==='string'?e(value):n(value)}</div><small>${e(note)}</small></section>`).join('')+'</div>';
}
function chart(rows){
  if(rows.every(p=>p.views==null))return '<div class="empty" style="min-height:175px;display:grid;place-items:center">首份帖子数据采集后显示播放趋势</div>';
  const width=620,h=170,x0=45,right=13,base=145,top=12;
  const max=Math.max(4,...rows.map(r=>r.views??0)),step=Math.max(1,Math.ceil(max/4/Math.pow(10,Math.max(0,Math.floor(Math.log10(max))-1)))*Math.pow(10,Math.max(0,Math.floor(Math.log10(max))-1)));
  const scale=step*4,x=i=>x0+(width-x0-right)*i/(rows.length-1),y=v=>base-v/scale*(base-top);
  let grid='',lines='',current=[];
  function flush(){if(!current.length)return;const points=current.map(([x,y])=>x+','+y).join(' ');
    lines+=`<polygon points="${current[0][0]},${base} ${points} ${current.at(-1)[0]},${base}" fill="url(#area)"/><polyline points="${points}" fill="none" stroke="#328965" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`;current=[]}
  for(let i=0;i<=4;i++){const v=step*i;grid+=`<line x1="${x0}" x2="${width-right}" y1="${y(v)}" y2="${y(v)}" stroke="#dbe5df" stroke-dasharray="3 5"/><text x="${x0-8}" y="${y(v)+4}" text-anchor="end" font-size="11" fill="#688076">${n(v)}</text>`}
  let dots='';rows.forEach((r,i)=>{if(r.views==null){flush();return}current.push([x(i),y(r.views)]);dots+=`<circle cx="${x(i)}" cy="${y(r.views)}" r="3.8" fill="#fff" stroke="#328965" stroke-width="2"><title>${r.day} · ${n(r.views)} 播放 / ${r.posts} 帖</title></circle>`});flush();
  return `<svg class="chart" viewBox="0 0 ${width} ${h}" preserveAspectRatio="none" role="img" aria-label="按发布日期分组的七天累计播放"><defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#a5d6ad" stop-opacity=".55"/><stop offset="100%" stop-color="#dcf0d8" stop-opacity=".18"/></linearGradient></defs>${grid}${lines}${dots}</svg><div class="axis">${rows.map(r=>'<span>'+r.day.slice(5).replace('-','/')+'</span>').join('')}</div>`;
}
function trends(r){return table(['TikTok 账号','已发帖子','播放量','近期单帖播放变化','连续低播'],r.accounts.map((a,i)=>[accountCell(a,i),n(a.posts),n(a.views),a.delta==null?'<small>样本不足</small>':'<span class="grow">'+(a.delta>0?'+':'')+n(a.delta)+'</span>',a.low==null?'<small>数据不足</small>':a.low?'<span class="tag amber">连续 3 帖</span>':'<span class="tag green">未命中</span>']),'连接账号后在此查看数据')}
function accountPlans(){
  const tasksByAccount=Map.groupBy(ui.s.tasks,t=>t.account);
  return ui.s.accounts.map(a=>({a,plan:accountSchedule(a,tasksByAccount.get(a.id)||[],ui.s.now)}));
}
const isMissingSlot=row=>row.plan.missing;
const receiptGroups=[['','全部'],['unknown','待核实'],['failed','失败'],['processing','处理中'],['published','已发布'],['scheduled','待发布'],['cancelled','已取消']];
const matchesReceipt=(task,state)=>!state||task.state===state||(state==='processing'&&task.state==='sending');
function inboxLink(page,filter,label,count,unit){
  return `<a class="inbox-link" href="#${page}?filter=${filter}">
    <span class="inbox-label">${label}</span><span class="inbox-value"><strong>${n(count)}</strong> ${unit}</span>
    <span class="inbox-arrow" aria-hidden="true">›</span></a>`;
}
function overview(){
  const r=ui.r,next=ui.s.tasks.filter(t=>t.state==='scheduled').sort((a,b)=>a.due-b.due).slice(0,4);
  const inbox='<nav class="overview-inbox" aria-label="运营待办">'+
    inboxLink('accounts','missing','下个时段缺片',accountPlans().filter(isMissingSlot).length,'个账号')+
    inboxLink('receipts','failed','发布失败',ui.s.tasks.filter(t=>matchesReceipt(t,'failed')).length,'条任务')+
    inboxLink('receipts','unknown','待核实',ui.s.tasks.filter(t=>matchesReceipt(t,'unknown')).length,'条任务')+'</nav>';
  return head('运营总览','跟进各账号的发布进度和内容表现。',actions())+inbox+(ui.mode==='live'&&!ui.s.accounts.length?'<div class="notice between"><span>连接第一个 TikTok 个人号，即可按账号排期和回收数据。</span>'+btn('连接账号','connect','','subtle','link')+'</div>':'')+cards(r)+
  '<div class="twocol">'+panel('播放趋势','近 7 天发布的帖子，按发布日期汇总最新播放量。',chart(r.chart),'<span class="legend"><i></i>播放量</span>')+
  panel('近期排期','按计划时间排列',next.length?'<div class="timeline">'+next.map(t=>`<div class="slot"><time>${hh(t.due)}<small>${date(t.due,{month:'2-digit',day:'2-digit'})}</small></time><div><button class="subtle" style="padding:0;color:inherit" data-act="detail" data-id="${e(t.id)}">${e(t.title)}</button><small>@${e(t.handle)}</small></div></div>`).join('')+'</div>':'<div class="empty">尚无待发布任务</div>',actlink('日历','receipts?view=calendar'))+'</div>'+
  panel('账号表现','近两周比较单帖首日播放中位数。连续低播按最近 3 帖均低于 100 播放计算。',trends(r),actlink('数据复盘','analytics'));
}
const searchRow=(x,fields)=>fields.some(k=>String(x[k]||'').toLowerCase().includes(ui.query.toLowerCase()))||code(x.content).toLowerCase().includes(ui.query.toLowerCase());
function choice(action,id,label,chosen,count){
  const badge=count==null?'':' <span class="choice-count">'+n(count)+'</span>';
  return '<button type="button" class="choice" data-act="'+e(action)+'" data-id="'+e(id)+'" aria-pressed="'+(chosen===id)+'">'+e(label)+badge+'</button>';
}
let accountFilter='';
function accounts(){
  const rows=accountPlans();
  const matching=accountFilter==='missing'?rows.filter(isMissingSlot):accountFilter==='auth'?rows.filter(({a})=>!a.access):rows;
  const chips='<div class="choices" role="group" aria-label="账号筛选">'+
    choice('accountFilter','','全部账号',accountFilter,rows.length)+choice('accountFilter','missing','下个时段缺片',accountFilter,rows.filter(isMissingSlot).length)+
    choice('accountFilter','auth','需重新授权',accountFilter,rows.filter(x=>!x.a.access).length)+'</div>';
  const body=table(['账号','连接状态','发布规则（账号当地）','下个应发时段','待发布','已排至','操作'],matching.map(({a,plan},i)=>{
    const status=!a.access?'<span class="tag red">需重新授权</span>':!a.active?'<span class="tag amber">已暂停</span>':'<span class="tag green">已连接</span>';
    const gap=plan.missing?btn('缺片 · 去排期','planAccount',a.id,'slot-action'):plan.booking?tag(plan.booking):'';
    const primary=ui.mode==='live'?(a.access?btn('历史视频','accountVideos',a.id,'subtle'):btn('重新授权','connect',a.id,'subtle')):btn('规则','rules',a.id,'subtle');
    const extra=(ui.mode==='live'?btn('规则','rules',a.id)+(a.access?btn('重新授权','connect',a.id):btn('历史视频','accountVideos',a.id)):'')+btn('移除','removeAccount',a.id,'danger-text');
    const more='<button class="quiet" type="button" popovertarget="account-actions-'+i+'" style="anchor-name:--account-'+i+'">更多</button>'+
      '<div class="account-menu" id="account-actions-'+i+'" popover style="position-anchor:--account-'+i+'">'+extra+'</div>';
    const days=a.days.split(',');
    const weekday=days.length===7?'每天':days.map(d=>'周'+'日一二三四五六'[Number(d)]).join('、');
    return [accountCell(a,i),status,e(weekday)+' · '+e(a.slots.split(',').join(' / '))+'<small>'+e(a.zone)+' · 每天上限 '+n(a.cap)+' 条</small>',
      (plan.due?dt(plan.due,a.zone):'—')+(gap?'<div>'+gap+'</div>':''),n(plan.count),plan.through?dt(plan.through,a.zone):'—',
      '<div class="row-actions">'+primary+more+'</div>'];
  }),accountFilter==='missing'?'暂无下个时段缺片的账号':accountFilter==='auth'?'暂无需要重新授权的账号':'尚未连接 TikTok 账号');
  return head('TikTok 账号','按账号当地发布规则查看排期和缺片情况。',btn('添加账号','connect','','primary','plus'))+
    panel('账号列表','',chips+body);
}
function taskTable(rows,empty='暂无符合条件的任务'){
  return table(['成片','目标账号','计划时间（账号当地）','状态与说明','原帖 / 回执','操作'],rows.map(t=>{
    const unknown=t.state==='unknown',failed=t.state==='failed';
    const note=t.note?'<small class="wrap">'+e(t.note)+'</small>':'';
    const next=unknown?'<small>先到 TikTok 核对原帖，再查看回执时间线。</small>':failed?
      '<small>'+(t.account_removed?'账号已移除，可查看已保存的回执。':'核对失败原因后可在详情中重新尝试。')+'</small>':'';
    return [content(t),'@'+e(t.handle),dt(t.due,t.zone)+'<small>'+e(t.zone)+'</small>',tag(t.state)+
      (t.state==='scheduled'&&t.due<Date.now()?'<small>已逾期</small>':'')+note+next,
      '<span class="mono">'+e(t.post||t.share||'—')+'</span>',btn('详情','detail',t.id,'subtle')];
  }),empty);
}
function schedule(){
  return head('排期发布','')+'<section class="panel publish-panel" aria-label="排期发布流程"><div id="publishComposer"></div></section>';
}
const matchingTasks=()=>ui.s.tasks.filter(t=>searchRow(t,['title','handle','post','share','id']));
const taskStatus=t=>t.state==='scheduled'?'待发布':stateName[t.state]||t.state;
function calendarDay(day){
  const rows=matchingTasks().filter(t=>matchesReceipt(t,ui.status)&&localDate(t.due)===day).sort((a,b)=>a.due-b.due);
  modal(day+' 的任务','<p class="hint">计划时间 · '+e(zone)+'</p><div class="day-agenda">'+rows.map(t=>
    '<button data-act="detail" data-id="'+e(t.id)+'"><time>'+e(hh(t.due))+'</time><span><strong>'+e(t.title)+'</strong><small>@'+e(t.handle)+'</small></span>'+tag(t.state)+'</button>'
  ).join('')+'</div>');
}
function taskCalendar(rows){
  const today=localDate(),first=new Date(calendarMonth+'-01T00:00:00Z'),last=new Date(first);
  last.setUTCMonth(last.getUTCMonth()+1,0);
  const offset=(first.getUTCDay()+6)%7,days=last.getUTCDate();
  const list=rows.slice().sort((a,b)=>a.due-b.due);
  const byDate=new Map();
  for(const task of list){
    const day=localDate(task.due);
    if(!day.startsWith(calendarMonth+'-'))continue;
    if(!byDate.has(day))byDate.set(day,[]);
    byDate.get(day).push(task);
  }
  const weekdays=['周一','周二','周三','周四','周五','周六','周日'].map(d=>'<div class="weekday">'+d+'</div>');
  const cells=Array.from({length:Math.ceil((offset+days)/7)*7},(_,i)=>{
    const day=i-offset+1;
    if(day<1||day>days)return '<div class="daypad" aria-hidden="true"></div>';
    const date=calendarMonth+'-'+String(day).padStart(2,'0');
    const onDay=byDate.get(date)||[];
    const tasks=onDay.slice(0,2).map(t=>{
      const label=hh(t.due)+' @'+t.handle+' · '+t.title+' · '+taskStatus(t);
      return `<button type="button" class="calendar-task" data-state="${e(t.state)}" data-act="detail" data-id="${e(t.id)}" title="${e(label)}" aria-label="${e(label)}"><strong>${e(hh(t.due)+' '+t.title)}</strong><small>${e('@'+t.handle+' · '+taskStatus(t))}</small></button>`;
    });
    const more=onDay.length?`<button class="day-total ${onDay.length>2?'has-more':''}" data-act="calendarDay" data-id="${date}" aria-label="${date} 查看全部 ${onDay.length} 条任务"><span>另有 ${onDay.length-2} 条</span><b>${onDay.length} 条</b></button>`:'';
    return `<div class="daycell"><time datetime="${date}" ${date===today?'aria-current="date"':''}>${day}</time>${tasks.join('')}${more}</div>`;
  });
  const cal='<div class="calendar">'+weekdays.join('')+cells.join('')+'</div>';
  const picker=`<button data-act="chooseMonth" aria-label="选择月份，${monthLabel(calendarMonth)}" aria-haspopup="dialog">${icon('calendar')}${monthLabel(calendarMonth)}</button>`;
  return panel('任务日历','按计划时间显示 · '+zone,(byDate.size?'':'<p class="calendar-empty">本月暂无符合条件的任务</p>')+cal,picker);
}
function receipts(){
  const all=matchingTasks();
  const tabs=receiptGroups.map(([key,label])=>choice('receiptStatus',key,label,ui.status,all.filter(t=>matchesReceipt(t,key)).length)).join('');
  const rows=all.filter(t=>matchesReceipt(t,ui.status)).sort((a,b)=>b.created-a.created);
  const empty=(!ui.query&&{failed:'暂无发布失败的任务',unknown:'暂无待核实的任务'}[ui.status])||'暂无符合条件的任务';
  const search='<input id="find" type="search" aria-label="搜索" placeholder="搜索成片、账号、帖子或受理号" value="'+e(ui.query)+'">';
  const views='<div class="view-switch" role="group" aria-label="任务视图">'+choice('receiptView','list','列表',receiptView)+choice('receiptView','calendar','日历',receiptView)+'</div>';
  const filters='<div class="choices" role="group" aria-label="回执状态">'+tabs+'</div>';
  return head('任务管理','查看发布进度、原帖与异常原因。',actions())+
    panel('任务记录','',filters+(receiptView==='list'?taskTable(rows,empty):''),'<div class="task-tools">'+search+views+'</div>')+
    (receiptView==='calendar'?taskCalendar(rows):'');
}
const postKey=post=>JSON.stringify([post.account,post.post]);
let refreshing=false;
async function refreshMetrics(){
  if(refreshing)return;
  refreshing=true;render();
  try{
    const {updated,missing,failed,reason}=await api('refresh-metrics',{account:ui.filters.account||''});
    await ui.refresh();
    const parts=['已更新 '+updated+' 条帖子'];
    if(missing)parts.push(missing+' 条暂不可见');
    if(failed)parts.push(failed+' 条刷新失败：'+reason);
    toast(parts.join('，'));
  }finally{refreshing=false;render()}
}
function reportPost(key,open=true){
  const post=ui.r.posts.find(p=>postKey(p)===key);
  if(!post)return;
  if(open){
    modal('帖子详情','<div id="reportPostDetail"></div>');
    $('#reportPostDetail').dataset.key=key;
  }
  const fields=[['账号','@'+post.handle],['帖子 ID',post.post],['实际发布',dt(post.posted)],
    ['最近采集',sampleTime(post.latest?.at)],['播放',n(post.latest?.video_views)],['点赞',n(post.latest?.likes)],
    ['评论',n(post.latest?.comments)],['分享',n(post.latest?.shares)],['收藏',n(post.latest?.favorites)]];
  const url=postUrl(post.handle,post.post,post.url_out);
  const original=url?`<a class="button" href="${e(url)}" target="_blank" rel="noreferrer">查看原帖</a>`:'';
  paint($('#reportPostDetail'),`<h3>${linkedTitle(post.title,url)}</h3><dl class="detailgrid">${fields.map(([k,v])=>'<dt>'+k+'</dt><dd>'+e(v)+'</dd>').join('')}</dl>
    <div class="modalfoot">${original}${post.id?btn('查看发布回执','detail',post.id):''}</div>`);
}
let range='all',postFilter='',expandedPost='',trendData=null,trendRequest=0,trendStamp;
const postMatches=(p,key)=>key==='zero'?p.latest?.video_views===0:key==='commented'?p.latest?.comments>0:true;
function setRange(key){
  range=key;
  delete ui.filters.start;delete ui.filters.end;
  if(key!=='all'){
    ui.filters.end=localDate();
    ui.filters.start=addDay(ui.filters.end,1-Number(key));
  }
}
function resetTrend(){
  expandedPost='';trendData=null;trendRequest++;trendStamp=undefined;
}
async function loadTrend(post){
  const id=++trendRequest;
  trendStamp=post.latest?.at;
  try{
    const result=await api('post-trend?'+new URLSearchParams({account:post.account,post:post.post}));
    if(id===trendRequest){trendData=result;render()}
  }catch(err){if(id===trendRequest){trendData={error:err.message};trendStamp=undefined;render()}}
}
function trendInline(){
  if(!trendData)return '<span>正在读取采集记录…</span>';
  if(trendData.error)return '<span>'+e(trendData.error)+'</span>';
  const {days,zone}=trendData;
  const scale=Math.max(1,...days.map(d=>d.video_views||0));
  const heading='<strong>近 7 天采集趋势</strong><small>按 '+e(zone)+' 取每天最后一次采集</small>';
  if(!days.length)return heading+'<p>近 7 天暂无采集记录。</p>';
  const list=days.map(d=>'<tr><td>'+sampleTime(d.at,zone)+'</td><td>'+n(d.video_views)+
    (d.video_views==null?'':'<span class="mini-track"><i style="width:'+Math.round(d.video_views/scale*100)+'%"></i></span>')+
    '</td>'+['likes','comments','shares','favorites'].map(k=>'<td>'+n(d[k])+'</td>').join('')+'</tr>').join('');
  return heading+(days.length===1?'<p>目前只有一天的观测值。</p>':'')+'<table class="trend-samples"><thead><tr><th>采集时间</th><th>播放</th><th>点赞</th><th>评论</th><th>分享</th><th>收藏</th></tr></thead><tbody>'+list+'</tbody></table>';
}
function analytics(){const r=ui.r,f=ui.filters;
  const pick=(k,label,values)=>`<select data-filter="${k}" aria-label="${label}">${options([['','全部'+label],...values],f[k]||'')}</select>`;
  const historyAccounts=new Map(ui.s.accounts.map(a=>[a.id,'@'+a.handle]));
  for(const a of ui.s.archivedAccounts||[])historyAccounts.set(a.id,'@'+a.handle+'（已移除）');
  const dates='<div class="choices" role="group" aria-label="发布时间范围">'+[['all','全部时间'],['7','近 7 天'],['30','近 30 天']].map(([k,title])=>choice('range',k,title,range)).join('')+'</div>';
  const bars=`<div class="tools report-tools">${pick('account','账号',[...historyAccounts])}${pick('project','项目',[...new Set([...ui.s.versions.map(v=>v.project),...(r.postFilters?.projects||[])])].map(k=>[k,k]))}${pick('kind','类型',[...new Set([...ui.s.versions.map(v=>v.kind),...(r.postFilters?.kinds||[])])].map(k=>[k,k]))}
    ${dates}<label>从 <input aria-label="起始日期" type="date" data-filter="start" value="${e(f.start)}"></label><label>至 <input aria-label="结束日期" type="date" data-filter="end" value="${e(f.end)}"></label></div>`;
  const live=ui.mode==='live';
  const refresh=live?'<small class="sync-time">最近成功采集 <strong>'+sampleTime(r.lastCollected)+'</strong></small><button data-act="refreshMetrics" '+(refreshing?'disabled':'')+'>'+(refreshing?'正在刷新…':'刷新数据')+'</button>':'';
  const chips='<div class="choices" role="group" aria-label="筛选帖子明细">'+[['','全部帖子'],['zero','零播放'],['commented','有评论']].map(([k,title])=>choice('postFilter',k,title,postFilter,r.posts.filter(p=>postMatches(p,k)).length)).join('')+'</div>';
  const posts=r.posts.filter(p=>postMatches(p,postFilter));
  const details=table(['成片','账号','实际发布','播放','点赞','评论','分享','收藏','最近采集','操作'],posts.map(t=>{
    const key=postKey(t),expanded=key===expandedPost;
    const trend='<button class="subtle" data-act="trend" data-id="'+e(key)+'" aria-expanded="'+expanded+'">'+(expanded?'收起趋势':'展开趋势')+'</button>';
    return [content(t),'@'+e(t.handle),dt(t.posted),...['video_views','likes','comments','shares','favorites'].map(k=>n(t.latest?.[k])),sampleTime(t.latest?.at),trend+btn('详情','reportPost',key,'subtle')];
  }),'暂无符合条件的帖子',i=>postKey(posts[i])===expandedPost?trendInline():'');
  return head('数据复盘',live?'后台约每分钟采集一次。刷新数据会采集所选账号的帖子。':'按实际发布时间查看帖子表现。',refresh+btn('导出明细','export','','','down'))+
    bars+cards(r)+panel('内容类型','首日播放取发帖满 24 至 26 小时内的第一份有效快照。',table(['内容类型','帖子数','首日播放中位数','累计评论'],r.types.map(x=>[e(x.kind),n(x.count),n(x.firstDay),n(x.comments)]),'暂无内容数据'))+
    panel('帖子明细','按实际发布时间排列，列表时间以本机时区 '+e(zone)+' 显示。',chips+details,live?(f.account?btn('历史视频','accountVideos',f.account,'subtle'):actlink('查看各账号历史视频','accounts')):'')+
    panel('账号趋势','比较窗口按账号当地日期计算。',trends(r));
}
function settings(){
  if(development)return head('应用设置','')+panel('开发演练版','发布和数据采集均使用模拟渠道。','版本 v'+e(ui.s.version));
  const live=ui.mode==='live',configured=live&&ui.s.configured;
  const setting=live?btn(configured?'更换密钥':'配置密钥','appSecret','','primary'):'<a class="button" href="/?mode=live#settings">进入真实运营设置</a>';
  const details='<dl class="detailgrid"><dt>应用名称</dt><dd>Yeaher Operations Workspace</dd><dt>App ID</dt><dd class="mono">7715481505002225671</dd><dt>应用密钥</dt><dd>'+(!live?'演练空间无需密钥':configured?'已配置':'待配置')+'</dd></dl>';
  return head('应用设置','管理 TikTok 应用和素材托管连接。')+panel('TikTok 应用','',details,setting)+
    (live?panel('R2 素材托管','由所有者配置。排期到点后上传，收到发布回执后清理云端副本。',ui.s.mediaConfigured?'已配置连接密钥':'等待所有者配置',btn('配置托管连接','mediaGrant')):'');
}
const renderers={overview,accounts,schedule,receipts,analytics,settings};
function render(){
  const name=pages[ui.page][0];$('#crumb').textContent=name;$('#env').value=ui.mode;$('#today').textContent=date(Date.now(),{year:'numeric',month:'long',day:'numeric'});
  paint($('#nav'),Object.entries(pages).map(([k,[label,glyph]])=>`<a href="#${k}" class="navitem ${k===ui.page?'active':''}" ${k===ui.page?'aria-current="page"':''}>${icon(glyph)}${label}</a>`).join(''));
  const composer=$('#publishComposer');
  paint($('#view'),renderers[ui.page]());
  const mount=$('#publishComposer');
  if(mount && mount.dataset.mode!==ui.mode && mount===composer)mountPublisher();
  if(mount && mount!==composer){
    if(composer?.dataset.mode===ui.mode)mount.replaceWith(composer);else mountPublisher();
  }
  document.title=name+' · Yeaher';
}
let seq=0;
ui.refresh=async()=>{
  const id=++seq;
  if(ui.page==='analytics'&&['7','30'].includes(range))setRange(range);
  const params=new URLSearchParams({...ui.page==='analytics'?ui.filters:{},zone});
  const [s,r]=await Promise.all([api('state'),api('report?'+params)]);
  if(id!==seq)return;
  ui.s=s;ui.r=r;render();
  if(ui.page==='analytics'&&expandedPost){
    const post=r.posts.find(p=>postKey(p)===expandedPost&&postMatches(p,postFilter));
    if(!post)resetTrend();else if(post.latest?.at!==trendStamp)loadTrend(post);
  }
  if($('#dialog').open && $('#reportPostDetail'))reportPost($('#reportPostDetail').dataset.key,false);
};
const narrow=matchMedia('(max-width:800px)');
function setMenu(open){
  const wasOpen=document.body.classList.contains('openmenu'),drawer=$('#sidebar'),toggle=$('.mobilemenu');
  open=narrow.matches&&open;
  document.body.classList.toggle('openmenu',open);
  drawer.inert=narrow.matches&&!open;
  $('main').inert=open;
  toggle.setAttribute('aria-expanded',String(open));
  if(open)drawer.querySelector('[data-act=closeMenu]').focus();
  else if(wasOpen&&narrow.matches)toggle.focus({preventScroll:true});
}
narrow.addEventListener('change',()=>setMenu(false));
$('#sidebar').addEventListener('click',ev=>{if(ev.target.closest('a'))setMenu(false)});
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&document.body.classList.contains('openmenu')){ev.preventDefault();setMenu(false)}});
function setListFilter(filter){
  if(ui.page==='accounts')accountFilter=filter;
  else if(ui.page==='receipts')ui.status=filter;
  updateListUrl();
  render();
}
function updateListUrl(){
  const p=new URLSearchParams(),filter=ui.page==='accounts'?accountFilter:ui.status;
  if(filter)p.set('filter',filter);
  if(ui.page==='receipts'&&receiptView==='calendar'){p.set('view','calendar');p.set('month',calendarMonth)}
  if(ui.page==='receipts'&&ui.query)p.set('q',ui.query);
  history.replaceState(history.state,'','#'+ui.page+(p.size?'?'+p:''));
}
async function navigate(){
  let [page,query]=location.hash.slice(1).split('?');
  if(page==='media'){page='schedule';history.replaceState(null,'','#schedule')}
  const params=new URLSearchParams(query),filter=params.get('filter')||'';
  ui.page=Object.hasOwn(pages,page)?page:'overview';
  ui.query=page==='receipts'?params.get('q')||'':'';
  receiptView=page==='receipts'&&params.get('view')==='calendar'?'calendar':'list';
  if(receiptView==='calendar'){
    const month=params.get('month')||'';
    calendarMonth=/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)?month:localDate().slice(0,7);
  }
  ui.status=page==='receipts'&&receiptGroups.some(([key])=>key===filter)?filter:'';
  accountFilter=page==='accounts'&&['missing','auth'].includes(filter)?filter:'';
  setMenu(false);
  await ui.refresh();
}
window.addEventListener('hashchange',()=>navigate().catch(e=>error(e.message)));
$('#dialog').addEventListener('close',()=>{
  if($('#receiptDetail'))ui.refresh().catch(err=>error(err.message));
});
if(development){
  $('#env').querySelector('[value=live]').remove();
  $('#env').options[0].textContent='开发演练';$('#env').disabled=true;
}
if(document.documentElement.dataset.version)$('.railfoot small').textContent=(development?'开发版':'正式版')+' v'+document.documentElement.dataset.version;
$('#env').addEventListener('change',ev=>{
  if(development){ev.target.value='demo';return}
  if(publisherBusy()){ev.target.value=ui.mode;toast('请等待当前排期操作完成');return}
  ui.mode=ev.target.value;localStorage.setItem('yeaher-mode',ui.mode);
  ui.filters={};range='all';postFilter='';accountFilter='';resetTrend();
  const url=new URL(location.href);url.searchParams.set('mode',ui.mode);url.hash=ui.page;
  history.replaceState(null,'',url);navigate().catch(e=>error(e.message));
});
document.addEventListener('change',ev=>{
  if(ev.target.id==='status'){ui.status=ev.target.value;render()}
  if(ev.target.id==='find'){ui.query=ev.target.value;updateListUrl();render()}
  if(ev.target.dataset.filter){const key=ev.target.dataset.filter;ui.filters[key]=ev.target.value;if(['start','end'].includes(key))range=ui.filters.start||ui.filters.end?'custom':'all';resetTrend();ui.refresh().catch(e=>error(e.message))}
  
});
document.addEventListener('keydown',ev=>{if(ev.target.id==='find'&&ev.key==='Enter'){ui.query=ev.target.value;updateListUrl();render()}});
function exportCsv(){const rows=[['成片编号','版本','标题','项目','内容类型','账号','帖子 ID','实际发布时间','播放','点赞','评论','分享','收藏','采集时间','来源'],...ui.r.posts.filter(p=>postMatches(p,postFilter)).map(t=>[t.content==null?'':code(t.content),t.version,t.title,t.project,t.kind,t.handle,t.post,t.posted?new Date(t.posted).toISOString():'',...['video_views','likes','comments','shares','favorites'].map(k=>t.latest?.[k]??''),t.latest?new Date(t.latest.at).toISOString():'',t.source==='history'?'TikTok 历史导入':ui.mode==='live'?'TikTok Accounts API':'演练数据'])];
  const csv=rows.map(r=>r.map(v=>{let s=String(v??'');if(/^[=+@\t\r-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}).join(',')).join('\r\n');
  const u=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=u;a.download='Yeaher-'+ui.mode+'-'+localDate()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)
}
document.addEventListener('click',async ev=>{
  const el=ev.target.closest('[data-act]');if(!el)return;ev.preventDefault();if(el.disabled)return;
  const act=el.dataset.act;el.disabled=true;
  try{
    el.closest(':popover-open')?.hidePopover();
    if(act==='menu')setMenu(!document.body.classList.contains('openmenu'));
    else if(act==='chooseMonth')chooseMonth(Number(calendarMonth.slice(0,4)));
    else if(act==='pickerYear'){chooseMonth(Number(el.dataset.id));document.querySelector('.monthyear button:not(:disabled)')?.focus()}
    else if(act==='setMonth'){calendarMonth=el.dataset.id;updateListUrl();close();render();document.querySelector('[data-act=chooseMonth]')?.focus()}
    else if(act==='receiptView'){receiptView=el.dataset.id;updateListUrl();render()}
    else if(act==='calendarDay')calendarDay(el.dataset.id);
    else if(act==='export')exportCsv();
    else if(act==='closeMenu')setMenu(false);
    else if(act==='accountFilter'||act==='receiptStatus')setListFilter(el.dataset.id);
    else if(act==='range'){setRange(el.dataset.id);resetTrend();await ui.refresh()}
    else if(act==='postFilter'){postFilter=el.dataset.id;resetTrend();render()}
    else if(act==='trend'){
      const key=el.dataset.id,collapse=key===expandedPost;
      resetTrend();if(!collapse)expandedPost=key;render();
      const post=ui.r.posts.find(p=>postKey(p)===key);
      if(post&&!collapse)await loadTrend(post);
    }
    else if(act==='planAccount'){selectPublisher(el.dataset.id,true);location.hash='schedule'}
    else if(['publishStep','previewAssigned','dropAssigned','useAssigned','sendAssigned'].includes(act))await publishAction(act,el.dataset.id);
    else if(act==='refreshMetrics')await refreshMetrics();
    else if(act==='reportPost')reportPost(el.dataset.id);
    else await action(act,el.dataset.id,el);
  }
  catch(err){error(err.message)}finally{el.disabled=false}
});
document.addEventListener('submit',async ev=>{
  const f=ev.target;if(!f.dataset.form)return;ev.preventDefault();const b=f.querySelector('[type=submit]');if(b.disabled)return;b.disabled=true;
  try{await submit(f)}catch(err){error(err.message)}finally{b.disabled=false}
});
setInterval(()=>{
  if(document.hidden)return;
  if(document.querySelector('.account-menu:popover-open'))return;
  if($('#receiptDetail') && $('#dialog').open){refreshReceipt().catch(err=>error(err.message));return}
  if($('#dialog').open && !$('#reportPostDetail'))return;
  if(!document.activeElement.matches('input,textarea'))ui.refresh().catch(()=>{});
},6000);
navigate().catch(err=>{$('#view').textContent=err.message});

