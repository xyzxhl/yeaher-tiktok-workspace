import {metrics,videoStats} from './accounts-api.mjs';

export function engine(s, adapter, {pollMs=5000,collectMs=3600000,collectPublished=true}={}){
  let busy=false;
  const states=['scheduled','processing','published'];
  function recover(){
    s.tx(()=>{for(const t of s.all("SELECT id FROM tasks WHERE state='sending'")){
      s.run("UPDATE tasks SET state='unknown',note='服务重启时发送结果未知，请核对渠道记录' WHERE id=?",t.id);
      s.event(t.id,'unknown','服务重启，保留发送尝试，停止重发');
    }});
  }
  function defer(t,note,min=pollMs){
    const count=t.failures+1;
    const updated=s.run('UPDATE tasks SET failures=?,next=?,note=? WHERE id=? AND state=?',count,s.clock()+Math.min(3600000,min*2**Math.min(count-1,8)),note,t.id,t.state);
    if(updated.changes&&t.note!==note)s.event(t.id,t.state,note);
  }
  async function handle(t){
    const a=s.one('SELECT * FROM accounts WHERE id=?',t.account);
    if(!a?.access||a.removed_handle!==null)return;
    let token;
    try{token=await adapter.prepare(a)}catch(e){defer(t,e.message,30000);return}
    if(!s.one('SELECT id FROM accounts WHERE id=? AND removed_handle IS NULL AND last_removed=? AND access=1',a.id,a.last_removed))return;
    if(t.state==='scheduled'){
      if(adapter.stage)t.url=(await adapter.stage(t))||t.url;
      const claimed=s.tx(()=>{
        const change=s.run("UPDATE tasks SET state='sending',attempt=attempt+1,note='',failures=0 WHERE id=? AND state='scheduled' AND due=? AND version_id=? AND due<=? AND EXISTS (SELECT 1 FROM accounts WHERE id=tasks.account AND active=1 AND access=1)",t.id,t.due,t.version_id,s.clock());
        if(change.changes)s.event(t.id,'sending','已保存发布尝试，开始发送');return change.changes;
      });
      if(!claimed)return;
      t.attempt++;
      try{
        const share=await adapter.publish(a,t,token);
        if(typeof share!=='string'||!share)throw new Error('未取得受理号');
        s.tx(()=>{s.run("UPDATE tasks SET share=?,state='processing',next=? WHERE id=?",share,s.clock()+pollMs,t.id);
          s.event(t.id,'processing','TikTok 已受理 · '+share)});
      }catch(e){
        const known=e.details?.code===40002;
        const state=known?'failed':'unknown';
        const note=known?'渠道明确拒绝参数（40002），请检查素材及披露':('发送结果待核实 · '+e.message);
        s.tx(()=>{s.run('UPDATE tasks SET state=?,note=? WHERE id=?',state,note,t.id);s.event(t.id,state,note)});
      }
      return;
    }
    if(t.state==='processing'){
      const r=await adapter.status(a,t,token);
      if(r.state==='FAILED'||r.state==='PUBLISH_FAILED'){
        const note=String(r.reason||'渠道确认发布失败').slice(0,300);
        s.tx(()=>{s.run("UPDATE tasks SET state='failed',raw_state=?,note=? WHERE id=?",r.state,note,t.id);s.event(t.id,'failed',note)});return;
      }
      if(r.state==='PUBLISH_COMPLETE'&&r.ids.length===1){
        const post=String(r.ids[0]);
        if(!post)throw new Error('缺少帖子 ID');
        const owner=s.one('SELECT id FROM tasks WHERE post=?',post);
        if(owner&&owner.id!==t.id){
          s.tx(()=>{s.run("UPDATE tasks SET state='unknown',note='帖子 ID 与另一任务冲突' WHERE id=?",t.id);s.event(t.id,'unknown','帖子归属冲突')});return;
        }
        s.tx(()=>{s.run("UPDATE tasks SET state='published',post=?,raw_state=?,note='',next=0,failures=0 WHERE id=?",post,r.state,t.id);
          s.event(t.id,'published','发布完成 · '+post)});return;
      }
      if(r.state==='PUBLISH_COMPLETE'&&r.ids.length>1){
        s.tx(()=>{s.run("UPDATE tasks SET state='unknown',note='返回多个帖子，归属待核实' WHERE id=?",t.id);s.event(t.id,'unknown','返回多个帖子 ID')});return;
      }
      if(r.state!==t.raw_state)s.event(t.id,'processing',String(r.state||'等待渠道回执'));
      s.run("UPDATE tasks SET raw_state=?,next=?,failures=0,note=? WHERE id=?",r.state||'',s.clock()+pollMs,r.state==='PUBLISH_COMPLETE'?'终态已到，等待帖子 ID':'',t.id);return;
    }
    const row=await adapter.read(a,t,token);
    if(!row || String(row.item_id)!==t.post){defer(t,'原帖暂不可见，稍后重试',30000);return}
    const now=s.clock();
    const stats=videoStats(row),posted=stats.posted,link=stats.url;
    const values=metrics.map(k=>stats[k]);
    s.tx(()=>{
      s.run('INSERT OR IGNORE INTO snapshots(task,at,video_views,likes,comments,shares,favorites) VALUES(?,?,?,?,?,?,?)',t.id,now,...values);
      s.run('UPDATE tasks SET posted=COALESCE(?,posted),url_out=COALESCE(?,url_out),next=?,failures=0,note=? WHERE id=?',posted,link,now+collectMs,values.includes(null)?'部分指标待回收':(posted?'':'实际发布时间待回收'),t.id);
      if(!s.one("SELECT id FROM events WHERE task=? AND state='collected'",t.id))s.event(t.id,'collected','已自动采集首份帖子指标');
    });
  }
  async function tick(){
    if(busy)return;
    busy=true;
    try{
      const now=s.clock();
      const queue=s.all("SELECT t.*,v.url,v.local FROM tasks t JOIN versions v ON v.id=t.version_id JOIN accounts a ON a.id=t.account WHERE a.access=1 AND t.next<=? AND ((t.state='scheduled' AND t.due<=? AND a.active=1) OR t.state='processing' OR (? AND t.state='published')) ORDER BY CASE t.state WHEN 'published' THEN 1 ELSE 0 END,t.next,t.due LIMIT 60",now,now,+collectPublished);
      for(const t of queue){
        try{await handle(t)}catch(e){if(states.includes(t.state))defer(t,e.message,10000)}
      }
      if(adapter.sweep)await adapter.sweep();
    }finally{busy=false}
  }
  return {tick,recover};
}

