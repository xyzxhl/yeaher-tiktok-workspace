import {randomUUID} from 'node:crypto';
export const metricsInterval=60_000;

function saveVideo(store,account,p,at){
  store.run(`INSERT INTO history_videos(account,id,caption,posted,url,video_views,likes,comments,shares,favorites,at,next_metrics) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account,id) DO UPDATE SET caption=excluded.caption,posted=COALESCE(excluded.posted,history_videos.posted),
    url=COALESCE(excluded.url,history_videos.url),video_views=excluded.video_views,likes=excluded.likes,
    comments=excluded.comments,shares=excluded.shares,favorites=excluded.favorites,at=excluded.at,next_metrics=excluded.next_metrics WHERE excluded.at>=history_videos.at`,
  account,p.id,p.caption,p.posted,p.url,p.video_views,p.likes,p.comments,p.shares,p.favorites??null,at,at+metricsInterval);
  // Quarter-hour buckets also preserve local midnights in half- and quarter-hour zones.
  const bucket=Math.floor(at/900000);
  store.run(`INSERT INTO history_samples(account,id,bucket,at,video_views,likes,comments,shares,favorites) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account,id,bucket) DO UPDATE SET at=excluded.at,video_views=excluded.video_views,likes=excluded.likes,
      comments=excluded.comments,shares=excluded.shares,favorites=excluded.favorites WHERE excluded.at>=history_samples.at`,
    account,p.id,bucket,at,p.video_views,p.likes,p.comments,p.shares,p.favorites??null);
  store.run('DELETE FROM history_samples WHERE account=? AND id=? AND bucket<?',account,p.id,bucket-8*96);
  store.run(`INSERT INTO history_first_day(account,id,at,video_views)
    SELECT account,id,at,video_views FROM history_videos WHERE account=? AND id=?
    AND video_views IS NOT NULL AND at BETWEEN posted+86400000 AND posted+93600000
    ON CONFLICT(account,id) DO UPDATE SET at=excluded.at,video_views=excluded.video_views
    WHERE excluded.at<history_first_day.at`,account,p.id);
}

// Both entry points read the same saved posts. Workbench posts also keep a snapshot timeline.
export function metricsCollector(store,fetchBatch){
  let scheduled=null;
  const manual=new Map();
  let tail=Promise.resolve();
  function serialize(fn){
    const result=tail.then(fn);
    tail=result.catch(()=>{});
    return result;
  }
  function targets(account,until,limit=-1){
    return store.all(`SELECT v.account,v.post,MIN(v.next) due FROM (
      SELECT account,id post,next_metrics next FROM history_videos WHERE next_metrics<=?
      UNION ALL SELECT account,post,next FROM tasks WHERE state='published' AND post IS NOT NULL AND next<=?
    ) v JOIN accounts a ON a.id=v.account WHERE a.removed_handle IS NULL AND (?='' OR v.account=?)
      AND instr(','||a.scopes||',',',video.list,')>0 AND instr(','||a.scopes||',',',video.insights,')>0
      GROUP BY v.account,v.post ORDER BY due,v.account,v.post LIMIT ?`,until,until,account,account,limit);
  }
  async function collect(account,ids){
    const connection=store.one('SELECT last_removed FROM accounts WHERE id=? AND removed_handle IS NULL',account);
    if(!connection)return {updated:0,missing:ids.length};
    const retryAt=store.clock()+5*metricsInterval;
    store.tx(()=>{for(const id of ids){
      store.run('UPDATE history_videos SET next_metrics=? WHERE account=? AND id=?',retryAt,account,id);
      store.run("UPDATE tasks SET next=? WHERE account=? AND post=? AND state='published'",retryAt,account,id);
    }});
    const page=await fetchBatch(account,ids);
    return store.tx(()=>{
      let updated=0;
      if(store.one('SELECT last_removed FROM accounts WHERE id=? AND removed_handle IS NULL',account)?.last_removed!==connection.last_removed)return {updated,missing:ids.length};
      const rows=new Map(page.posts.map(p=>[p.id,p]));
      for(const id of ids){
        const p=rows.get(id);if(!p)continue;
        if(store.one('SELECT 1 FROM history_videos WHERE account=? AND id=?',account,id))saveVideo(store,account,p,page.at);
        const task=store.one("SELECT id FROM tasks WHERE account=? AND post=? AND state='published'",account,id);
        if(task){
          store.run('INSERT OR IGNORE INTO snapshots(task,at,video_views,likes,comments,shares,favorites) VALUES(?,?,?,?,?,?,?)',task.id,page.at,p.video_views,p.likes,p.comments,p.shares,p.favorites??null);
          store.run("UPDATE tasks SET posted=COALESCE(?,posted),url_out=COALESCE(?,url_out),next=?,failures=0,note=? WHERE id=?",
            p.posted,p.url,page.at+metricsInterval,[p.video_views,p.likes,p.comments,p.shares].includes(null)?'部分指标待回收':'',task.id);
          if(!store.one("SELECT 1 FROM events WHERE task=? AND state='collected'",task.id))store.event(task.id,'collected','已采集首份帖子指标');
        }
        updated++;
      }
      return {updated,missing:ids.length-updated};
    });
  }
  async function tick(){
    if(scheduled||manual.size)return scheduled;
    scheduled=serialize(async()=>{
      const now=store.clock(),first=targets('',now,1)[0];
      if(first)await collect(first.account,targets(first.account,now,20).map(t=>t.post));
    }).finally(()=>{scheduled=null});
    return scheduled;
  }
  function refresh(account=''){
    if(manual.has(account))return manual.get(account);
    const result=serialize(async()=>{
      const accounts=new Map();
      for(const t of targets(account,Number.MAX_SAFE_INTEGER)){
        if(!accounts.has(t.account))accounts.set(t.account,[]);
        accounts.get(t.account).push(t.post);
      }
      let updated=0,missing=0,failed=0,reason='';
      for(const [id,posts] of accounts){
        for(let i=0;i<posts.length;i+=20){
          try{const batch=await collect(id,posts.slice(i,i+20));updated+=batch.updated;missing+=batch.missing}
          catch(err){failed+=posts.length-i;reason=err.message;break}
        }
      }
      return {updated,missing,failed,reason};
    }).finally(()=>manual.delete(account));
    manual.set(account,result);return result;
  }
  return {tick,refresh};
}

export function canReadHistory(scopes){
  return ['video.list','video.insights'].every(s=>scopes.includes(s));
}

// Runs in the caller's transaction when queuing is part of account confirmation.
export function queueHistory(store,id){
  const a=store.one('SELECT scopes,removed_handle FROM accounts WHERE id=?',id);
  if(!a||a.removed_handle!==null)throw Error('请先连接这个账号');
  if(!canReadHistory(a.scopes.split(',')))throw Error('请重新授权读取公开视频和数据分析权限');
  if(store.one('SELECT state FROM history_jobs WHERE account=?',id)?.state==='pending')return;
  store.run('DELETE FROM history_cursors WHERE account=?',id);
  store.run(`INSERT INTO history_jobs(account,run,state,updated) VALUES(?,?,'pending',?)
    ON CONFLICT(account) DO UPDATE SET run=excluded.run,state='pending',cursor='',note='',updated=excluded.updated`,id,randomUUID(),store.clock());
}

export function savedHistory(store,id,page=1){
  if(!Number.isSafeInteger(page)||page<1)throw Error('历史视频页码无效');
  const total=store.one('SELECT COUNT(*) n FROM history_videos WHERE account=?',id).n;
  const pages=Math.max(1,Math.ceil(total/20)),current=Math.min(page,pages);
  const posts=store.all('SELECT * FROM history_videos WHERE account=? ORDER BY posted DESC,id DESC LIMIT 20 OFFSET ?',id,(current-1)*20);
  const job=store.one('SELECT state,note,updated FROM history_jobs WHERE account=?',id);
  return {total,page:current,pages,posts,job};
}

export function historyImporter(store,fetchPage){
  let busy=false;
  async function tick(){
    if(busy)return;
    const job=store.one("SELECT * FROM history_jobs WHERE state='pending' ORDER BY updated,account LIMIT 1");
    if(!job)return;
    busy=true;
    try{
      const page=await fetchPage(job.account,job.cursor);
      store.tx(()=>{
        const current=store.one("SELECT cursor FROM history_jobs WHERE account=? AND run=? AND state='pending'",job.account,job.run);
        if(current?.cursor!==job.cursor)return;
        store.run('INSERT INTO history_cursors(account,cursor) VALUES(?,?)',job.account,job.cursor);
        if(page.next!==null && store.one('SELECT 1 FROM history_cursors WHERE account=? AND cursor=?',job.account,page.next))
          throw Error('TikTok 返回了重复页，请稍后重新导入');
        for(const p of page.posts)saveVideo(store,job.account,p,page.at);
        store.run('UPDATE history_jobs SET cursor=?,state=?,updated=? WHERE account=?',page.next??'',page.next===null?'done':'pending',store.clock(),job.account);
        if(page.next===null)store.run('DELETE FROM history_cursors WHERE account=?',job.account);
      });
    }catch(err){
      store.run("UPDATE history_jobs SET state='failed',note=?,updated=? WHERE account=? AND run=? AND state='pending' AND cursor=?",
        err.message,store.clock(),job.account,job.run,job.cursor);
    }finally{busy=false}
  }
  return {tick};
}
