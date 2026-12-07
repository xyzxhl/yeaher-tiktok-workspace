import {metrics} from './accounts-api.mjs';
import {localParts,addDay} from './schedule.mjs';
export const median=values=>{if(!values.length)return null;const v=[...values].sort((a,b)=>a-b),i=Math.floor(v.length/2);return v.length%2?v[i]:(v[i-1]+v[i])/2};
const sum=values=>values.length?values.reduce((a,b)=>a+b,0):null;
export function postTrend(s,account,post){
  const zone=s.one('SELECT zone FROM accounts WHERE id=?',account)?.zone;
  if(!zone)throw Error('账号不存在');
  const now=s.clock(),today=localParts(now,zone).date,start=addDay(today,-6);
  const lower=now-8*86400000;
  const observations=s.all(`SELECT at,video_views,likes,comments,shares,favorites FROM history_samples
    WHERE account=? AND id=? AND bucket BETWEEN ? AND ? AND at<=?
    UNION ALL SELECT s.at,s.video_views,s.likes,s.comments,s.shares,s.favorites FROM snapshots s
    JOIN tasks t ON t.id=s.task WHERE t.account=? AND t.post=? AND s.at BETWEEN ? AND ? ORDER BY at`,
    account,post,Math.floor(lower/900000),Math.floor(now/900000),now,account,post,lower,now);
  const days=new Map();
  for(const sample of observations){
    const day=localParts(sample.at,zone).date;
    if(day>=start)days.set(day,{day,...sample});
  }
  return {zone,days:[...days.values()]};
}
function publishedPosts(s,tasks,now){
  const latestSample=s.db.prepare('SELECT * FROM snapshots WHERE task=? AND at<=? ORDER BY at DESC LIMIT 1');
  const firstDaySample=s.db.prepare('SELECT at,video_views FROM snapshots WHERE task=? AND at BETWEEN ? AND ? AND video_views IS NOT NULL ORDER BY at LIMIT 1');
  const key=(account,post)=>JSON.stringify([account,post]);
  const imports=new Map();
  for(const video of s.all(`SELECT h.*,COALESCE(a.removed_handle,a.handle) handle,a.project,
      d.at first_at,d.video_views first_views FROM history_videos h JOIN accounts a ON a.id=h.account
      LEFT JOIN history_first_day d ON d.account=h.account AND d.id=h.id WHERE h.at<=?`,now)){
    imports.set(key(video.account,video.id),video);
  }

  function summarize(task,video){
    const posted=task?.posted??video?.posted??null;
    let latest=task?latestSample.get(task.id,now)??null:null;
    if(video && (!latest||video.at>latest.at)){
      const {at,video_views,likes,comments,shares,favorites}=video;
      latest={at,video_views,likes,comments,shares,favorites};
    }
    const inFirstDay=r=>r?.video_views!=null && posted!=null && r.at<=now && r.at>=posted+86400000 && r.at<=posted+93600000;
    const importedFirst=video && {at:video.first_at,video_views:video.first_views};
    const taskFirst=task && posted!=null && firstDaySample.get(task.id,posted+86400000,Math.min(posted+93600000,now));
    const first=[taskFirst,importedFirst,video].filter(inFirstDay).sort((a,b)=>a.at-b.at)[0];
    const identity=task?{...task,source:'workbench'}:{
      source:'history',id:null,post:video.id,account:video.account,handle:video.handle,project:video.project,
      title:video.caption||'视频 '+video.id,kind:'未分类',content:null,version:null
    };
    return {...identity,posted,url_out:task?.url_out||video?.url||null,latest,firstDay:first?.video_views??null};
  }

  const posts=[];
  for(const task of tasks){
    if(task.state!=='published')continue;
    const id=key(task.account,task.post);
    posts.push(summarize(task,imports.get(id)));
    imports.delete(id);
  }
  for(const video of imports.values())posts.push(summarize(null,video));
  return posts.sort((a,b)=>(b.posted??0)-(a.posted??0));
}
export function report(s,{account='',project='',kind='',start='',end='',zone='Asia/Shanghai'}={}){
  const now=s.clock(),today=localParts(now,zone).date;
  const tasks=s.tasks();
  const matches=t=>(!account||t.account===account)&&(!project||t.project===project)&&(!kind||t.kind===kind);
  const inRange=t=>{if(!t)return !start&&!end;const date=localParts(t,zone).date;return (!start||date>=start)&&(!end||date<=end)};
  const planned=tasks.filter(t=>matches(t)&&t.state!=='cancelled'&&inRange(t.due));
  const allPosts=publishedPosts(s,tasks,now);
  const lastCollected=allPosts.reduce((last,p)=>(!account||account===p.account)&&p.latest?Math.max(last,p.latest.at):last,0)||null;
  const postFilters={projects:[...new Set(allPosts.map(p=>p.project))],kinds:[...new Set(allPosts.map(p=>p.kind))]};
  const posts=allPosts.filter(t=>matches(t)&&inRange(t.posted));
  const values=Object.fromEntries(metrics.map(k=>[k,sum(posts.map(p=>p.latest?.[k]).filter(x=>x!=null))]));
  const coverage=Object.fromEntries(metrics.map(k=>[k,posts.filter(p=>p.latest?.[k]!=null).length]));
  const complete=posts.map(t=>t.latest).filter(row=>row&&['video_views','likes','comments','shares'].every(k=>row[k]!=null));
  const plays=sum(complete.map(r=>r.video_views));
  const engagement=plays?100*complete.reduce((n,r)=>n+r.likes+r.comments+r.shares,0)/plays:null;
  const chart=Array.from({length:7},(_,i)=>{const day=addDay(end||today,i-6);
    const sample=posts.filter(p=>p.posted&&localParts(p.posted,zone).date===day);
    return {day,posts:sample.length,views:sum(sample.map(p=>p.latest?.video_views).filter(x=>x!=null))};
  });
  const accounts=s.accounts(true).filter(a=>(!account||account===a.id)&&(!project||a.project===project||posts.some(p=>p.account===a.id))).map(a=>{
    const sample=posts.filter(p=>p.account===a.id).sort((x,y)=>(y.posted||0)-(x.posted||0));
    const day=localParts(now,a.zone).date;
    const windows=[[-14,-8],[-7,-1]].map(([from,to])=>sample.filter(p=>p.posted&&localParts(p.posted,a.zone).date>=addDay(day,from)&&localParts(p.posted,a.zone).date<=addDay(day,to)).map(p=>p.firstDay).filter(x=>x!=null));
    const med=windows.map(median),last=sample.filter(p=>p.posted&&now-p.posted>=93600000).slice(0,3);
    return {...a,posts:sample.length,views:sum(sample.map(p=>p.latest?.video_views).filter(x=>x!=null)),delta:med.every(x=>x!=null)?med[1]-med[0]:null,coverage:windows.map(w=>w.length),
      low:last.length<3||last.some(p=>p.firstDay==null)?null:last.every(p=>p.firstDay<100)};
  }).sort((a,b)=>(b.delta??-Infinity)-(a.delta??-Infinity));
  const types=[...new Set(posts.map(p=>p.kind))].map(kind=>{const rows=posts.filter(p=>p.kind===kind);return {kind,count:rows.length,firstDay:median(rows.map(p=>p.firstDay).filter(n=>n!=null)),comments:sum(rows.map(p=>p.latest?.comments).filter(n=>n!=null))}});
  return {planned:planned.length,published:posts.length,overdue:planned.filter(t=>t.due<now&&t.state!=='published').length,
    scheduled:planned.filter(t=>t.state==='scheduled').length,values,coverage,engagement,complete:complete.length,posts,postFilters,chart,accounts,types,now,zone,lastCollected};
}

