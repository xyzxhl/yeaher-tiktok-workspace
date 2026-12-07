import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {localParts, matchHandle, nextSlot} from './schedule.mjs';
import {hostedUrl} from './r2-media.mjs';
import {postCaption} from './accounts-api.mjs';

export const fail = message=>{throw new Error(message)};
export function required(value,label,max=500){
  if(typeof value!=='string'||!value.trim()||value.length>max) fail('请检查'+label);
  return value.trim();
}
function key(value){return required(value,'提交标识',100)}
function minute(value){ return Math.floor(value/60000)*60000; }
export function mediaUrl(value,mode){
  if(!value)return '';
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.hash)fail('请提供 HTTPS 成片地址');
  if(mode==='live'){
    const prefixes=(process.env.TIKTOK_MEDIA_PREFIXES||'https://yeaher-tiktok-test-media.pages.dev/test-assets/').split(',').map(s=>new URL(s.trim()));
    if(!prefixes.some(p=>p.origin===u.origin && u.pathname.startsWith(p.pathname.replace(/\/?$/,'/'))))fail('素材不在已配置的 TikTok 验证前缀下');
  }
  return u.href;
}
export function openStore(path,mode,clock=Date.now){
  const db=new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  db.exec([
    "CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,handle TEXT NOT NULL COLLATE NOCASE UNIQUE,project TEXT NOT NULL DEFAULT '默认项目',zone TEXT NOT NULL DEFAULT 'Asia/Shanghai',slots TEXT NOT NULL DEFAULT '10:00,18:00',days TEXT NOT NULL DEFAULT '0,1,2,3,4,5,6',cap INTEGER NOT NULL DEFAULT 2,active INTEGER NOT NULL DEFAULT 1,access INTEGER NOT NULL DEFAULT 1,persona TEXT NOT NULL DEFAULT '',direction TEXT NOT NULL DEFAULT '',scopes TEXT NOT NULL DEFAULT '',credential TEXT,expiry INTEGER)",
    "CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS history_videos(account TEXT NOT NULL REFERENCES accounts(id),id TEXT NOT NULL,caption TEXT NOT NULL,posted INTEGER,url TEXT,video_views INTEGER,likes INTEGER,comments INTEGER,shares INTEGER,at INTEGER NOT NULL,PRIMARY KEY(account,id))",
    "CREATE INDEX IF NOT EXISTS history_date ON history_videos(account,posted DESC,id DESC)",
    "CREATE TABLE IF NOT EXISTS history_jobs(account TEXT PRIMARY KEY REFERENCES accounts(id),run TEXT NOT NULL,state TEXT NOT NULL,cursor TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS history_cursors(account TEXT NOT NULL REFERENCES accounts(id),cursor TEXT NOT NULL,PRIMARY KEY(account,cursor))",
    "CREATE TABLE IF NOT EXISTS r2_media(digest TEXT PRIMARY KEY,proof TEXT NOT NULL,pending INTEGER NOT NULL DEFAULT 0,retry_at INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS r2_quota_daily(day INTEGER PRIMARY KEY,bytes INTEGER NOT NULL DEFAULT 0,operations INTEGER NOT NULL DEFAULT 0,cleanup INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS contents(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY,content INTEGER NOT NULL REFERENCES contents(id),version INTEGER NOT NULL,title TEXT NOT NULL,filename TEXT NOT NULL,url TEXT NOT NULL,local TEXT NOT NULL,kind TEXT NOT NULL,caption TEXT NOT NULL,review TEXT NOT NULL DEFAULT 'pending',note TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,delivery_key TEXT UNIQUE NOT NULL,fingerprint TEXT NOT NULL,UNIQUE(content,version))",
    "CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,request_key TEXT UNIQUE NOT NULL,fingerprint TEXT NOT NULL,created INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,batch TEXT NOT NULL REFERENCES batches(id),version_id INTEGER NOT NULL REFERENCES versions(id),account TEXT NOT NULL REFERENCES accounts(id),due INTEGER NOT NULL,caption TEXT NOT NULL,brand INTEGER NOT NULL,paid INTEGER NOT NULL,state TEXT NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,share TEXT UNIQUE,post TEXT UNIQUE,posted INTEGER,url_out TEXT,raw_state TEXT,note TEXT NOT NULL DEFAULT '',next INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS task_slot ON tasks(account,due) WHERE state!='cancelled'",
    "CREATE UNIQUE INDEX IF NOT EXISTS task_pair ON tasks(account,version_id) WHERE state!='cancelled'",
    "CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,task TEXT NOT NULL REFERENCES tasks(id),at INTEGER NOT NULL,state TEXT NOT NULL,note TEXT NOT NULL,attempt INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS snapshots(task TEXT NOT NULL REFERENCES tasks(id),at INTEGER NOT NULL,video_views INTEGER,likes INTEGER,comments INTEGER,shares INTEGER,PRIMARY KEY(task,at))",
    "CREATE INDEX IF NOT EXISTS task_queue ON tasks(state,next,due)"
  ].join(';'));
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  function tx(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}
  tx(()=>{
    if(!one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='history_samples'")){
      db.exec(`CREATE TABLE history_samples(account TEXT NOT NULL,id TEXT NOT NULL,bucket INTEGER NOT NULL,at INTEGER NOT NULL,
        video_views INTEGER,likes INTEGER,comments INTEGER,shares INTEGER,PRIMARY KEY(account,id,bucket),
        FOREIGN KEY(account,id) REFERENCES history_videos(account,id));
        INSERT INTO history_samples SELECT account,id,at/900000,at,video_views,likes,comments,shares FROM history_videos`);
    }
    if(!all('PRAGMA table_info(history_videos)').some(c=>c.name==='next_metrics')){
      db.exec('ALTER TABLE history_videos ADD COLUMN next_metrics INTEGER NOT NULL DEFAULT 0');
      db.exec('CREATE INDEX history_metrics_due ON history_videos(next_metrics,account)');
      if(mode==='live')db.exec("UPDATE tasks SET next=0 WHERE state='published'");
    }
    if(!one("SELECT 1 FROM sqlite_schema WHERE name='history_first_day' AND type='table'")){
      db.exec(`CREATE TABLE history_first_day(account TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,video_views INTEGER NOT NULL,
        PRIMARY KEY(account,id),FOREIGN KEY(account,id) REFERENCES history_videos(account,id));
        INSERT INTO history_first_day SELECT account,id,at,video_views FROM history_videos
        WHERE video_views IS NOT NULL AND at BETWEEN posted+86400000 AND posted+93600000`);
    }
    const columns=new Set(all('PRAGMA table_info(r2_media)').map(c=>c.name));
    if(!columns.has('size'))db.exec('ALTER TABLE r2_media ADD COLUMN size INTEGER');
    if(!columns.has('verified'))db.exec('ALTER TABLE r2_media ADD COLUMN verified INTEGER NOT NULL DEFAULT 0');
    const accountColumns=new Set(all('PRAGMA table_info(accounts)').map(c=>c.name));
    if(!accountColumns.has('removed_handle'))db.exec('ALTER TABLE accounts ADD COLUMN removed_handle TEXT');
    if(!accountColumns.has('last_removed'))db.exec('ALTER TABLE accounts ADD COLUMN last_removed INTEGER NOT NULL DEFAULT 0');
    if(!all('PRAGMA table_info(versions)').some(c=>c.name==='assigned_account'))
      db.exec('ALTER TABLE versions ADD COLUMN assigned_account TEXT REFERENCES accounts(id)');
    if(!all('PRAGMA table_info(tasks)').some(c=>c.name==='ai_generated'))
      db.exec("ALTER TABLE tasks ADD COLUMN ai_generated INTEGER NOT NULL DEFAULT 0; ALTER TABLE tasks ADD COLUMN hashtags TEXT NOT NULL DEFAULT ''");
    for(const table of ['snapshots','history_videos','history_samples']){
      if(!all('PRAGMA table_info('+table+')').some(c=>c.name==='favorites'))db.exec('ALTER TABLE '+table+' ADD COLUMN favorites INTEGER');
    }
  });
  function event(id,state,note){
    run('INSERT INTO events(task,at,state,note,attempt) SELECT id,?,?,?,attempt FROM tasks WHERE id=?',clock(),state,note,id);
  }
  function config(k){return one('SELECT v FROM config WHERE k=?',k)?.v}
  function setting(k,v){run('INSERT INTO config VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',k,v)}
  function publicAccounts(includeHistory=false){
    const visible=includeHistory?'removed_handle IS NULL OR EXISTS(SELECT 1 FROM tasks WHERE account=accounts.id) OR EXISTS(SELECT 1 FROM history_videos WHERE account=accounts.id)':'removed_handle IS NULL';
    return all(`SELECT id,COALESCE(removed_handle,handle) AS handle,project,zone,slots,days,cap,active,access,persona,direction,scopes,
      last_removed,removed_handle IS NOT NULL AS removed FROM accounts WHERE ${visible} ORDER BY handle`);
  }
  function removeAccount({id,last_removed,scheduled}){
    return tx(()=>{
      const a=one('SELECT removed_handle,last_removed FROM accounts WHERE id=?',required(id,'账号'));
      if(!a)fail('账号不存在');
      if(a.removed_handle!==null)return {cancelled:0};
      if(a.last_removed!==last_removed)fail('账号已重新连接，请重新确认移除');
      const tasks=all("SELECT id FROM tasks WHERE account=? AND state='scheduled'",id);
      if(!Array.isArray(scheduled))fail('请重新确认受影响的排期');
      const confirmed=new Set(scheduled);
      if(tasks.some(t=>!confirmed.has(t.id)))fail('该账号有新增排期，请重新确认移除');
      const note='账号已从工作台移除，排期已取消';
      run("UPDATE tasks SET state='cancelled',note=? WHERE account=? AND state='scheduled'",note,id);
      for(const t of tasks)event(t.id,'cancelled',note);
      run("UPDATE history_jobs SET state='stopped',note='账号已移除，历史导入已停止',updated=? WHERE account=? AND state='pending'",clock(),id);
      run('DELETE FROM history_cursors WHERE account=?',id);
      // The foreign key stays stable. Release the public handle so TikTok can reassign it.
      run(`UPDATE accounts SET removed_handle=handle,handle='~removed:'||id,last_removed=MAX(?,last_removed+1),
        active=0,access=0,credential=NULL,expiry=NULL,scopes='' WHERE id=?`,clock(),id);
      return {cancelled:tasks.length};
    });
  }
  const versionSql='SELECT v.*,c.project FROM versions v JOIN contents c ON c.id=v.content';
  function versions(){const accounts=publicAccounts();return all(versionSql+' ORDER BY v.id DESC').map(v=>({...v,matched:v.assigned_account||matchHandle(v.filename,accounts,v.project)}))}
  function deliver(input,accountId=null){return tx(()=>{
    const account=accountId && publicAccounts().find(a=>a.id===accountId && a.active && a.access);
    if(accountId && !account)fail('请选择可发布的 TikTok 账号');
    const k=key(input.key),title=required(input.title,'成片标题',160),project=required(account?.project||input.project||'默认项目','项目',80);
    const filename=required(input.filename,'文件名',255),url=mediaUrl(input.url,mode),local=input.local||'';
    if(!url && !local)fail('请添加成片文件或视频链接');
    const kind=String(input.kind||'未分类').slice(0,80),caption=String(input.caption||'').slice(0,2200);
    const fingerprint=createHash('sha256').update(JSON.stringify([input.content??null,title,project,filename,url,local,kind,caption])).digest('hex');
    const existing=one('SELECT * FROM versions WHERE delivery_key=?',k);
    if(existing){if(existing.fingerprint!==fingerprint||existing.assigned_account!==accountId)fail('该行已提交，内容发生变化时请作为新版本交付');return existing}
    let content=input.content;
    if(content){if(one('SELECT project FROM contents WHERE id=?',Number(content))?.project!==project)fail('补交项目与原片不一致')}
    else content=Number(run('INSERT INTO contents(project) VALUES(?)',project).lastInsertRowid);
    const version=one('SELECT COALESCE(MAX(version),0)+1 AS n FROM versions WHERE content=?',content).n;
    const publishUrl=url||(mode==='live'&&local?hostedUrl(local):'');
    const result=run('INSERT INTO versions(content,version,title,filename,url,local,kind,caption,created,delivery_key,fingerprint) VALUES(?,?,?,?,?,?,?,?,?,?,?)',content,version,title,filename,publishUrl,local,kind,caption,clock(),k,fingerprint);
    if(account)run("UPDATE versions SET assigned_account=?,review='approved' WHERE id=?",account.id,result.lastInsertRowid);
    return one('SELECT * FROM versions WHERE id=?',Number(result.lastInsertRowid));
  })}
  function review(input){
    if(!['approved','returned'].includes(input.review))fail('请选择确认结果');
    const note=input.review==='returned'?required(input.note,'补件原因'):'';
    if(!run('UPDATE versions SET review=?,note=? WHERE id=?',input.review,note,Number(input.id)).changes)fail('成片不存在');
  }
  function rules(i){
    if(!one('SELECT id FROM accounts WHERE id=? AND removed_handle IS NULL',i.id))fail('账号已移除或不存在');
    const slots=[...new Set(String(i.slots).split(/[,， ]+/).filter(Boolean))].sort();
    const days=[...new Set(String(i.days).split(',').filter(Boolean))].sort();
    if(!slots.length||slots.some(s=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(s))||!days.length||days.some(d=>!(/^[0-6]$/).test(d)))fail('请检查发布日与固定时段');
    localParts(clock(),required(i.zone,'账号时区',80));
    if(!Number.isInteger(+i.cap)||+i.cap<1||+i.cap>100)fail('每日上限应在 1 至 100 之间');
    run('UPDATE accounts SET project=?,zone=?,slots=?,days=?,cap=?,active=?,persona=?,direction=? WHERE id=?',required(i.project,'项目',80),i.zone,slots.join(','),days.join(','),+i.cap,i.active?1:0,String(i.persona||'').slice(0,500),String(i.direction||'').slice(0,500),i.id);
  }
  function preview(rows,start,exclude=''){
    if(!Array.isArray(rows)||!rows.length||rows.length>200)fail('请选择 1 至 200 条成片');
    if(start && (!/^\d{4}-\d{2}-\d{2}$/.test(start)||!Number.isFinite(Date.parse(start+'T12:00Z'))))fail('起始日期无效');
    const accounts=publicAccounts(),occupied=all("SELECT account,due,version_id FROM tasks WHERE state!='cancelled' AND id!=?",exclude);
    return rows.map(r=>{
      const v=one(versionSql+' WHERE v.id=?',Number(r.version_id)||0);
      const a=accounts.find(a=>a.id===(r.account??v?.assigned_account??(v&&matchHandle(v.filename,accounts,v.project))));
      const row={version_id:v?.id||0,content:v?.content,version:v?.version,title:v?.title,account:a?.id||'',handle:a?.handle,zone:a?.zone,caption:String(r.caption??v?.caption??''),brand:r.brand,paid:r.paid,ai_generated:r.ai_generated??false,hashtags:'',due:null};
      try{
        if(typeof row.ai_generated!=='boolean')fail('AI 生成标记无效');
        const tags=String(r.hashtags??'').split(/[\s,，#＃]+/u).filter(Boolean);
        if(tags.some(t=>!/^[\p{L}\p{M}\p{N}_]+$/u.test(t)))fail('话题只支持文字、数字和下划线');
        const seenTags=new Set();
        row.hashtags=tags.filter(tag=>{
          const normalized=tag.toLowerCase();
          if(seenTags.has(normalized))return false;
          seenTags.add(normalized);return true;
        }).map(tag=>'#'+tag).join(' ');
        if(postCaption(row).length>2200)fail('文案和话题合计最多 2200 个字符');
        if(!v||v.review!=='approved')fail('成片尚未确认可排期');
        if(!a)fail('文件名未唯一匹配，请选择目标账号');
        if(v.assigned_account && v.assigned_account!==a.id)fail('素材已分配给其他账号');
        if(!a.active||!a.access||a.project!==v.project)fail('账号暂停、缺权限或项目不一致');
        if(mode==='live'&&!v.url)fail('请在视频预览中确认托管完成后再排期');
        const accountRows=occupied.filter(x=>x.account===a.id);
        const due=r.due==null?nextSlot(a,accountRows.map(x=>x.due),start,clock()):Number(r.due);
        if(!Number.isSafeInteger(due)||due<=clock()||!Number.isFinite(new Date(due).getTime()))fail('计划时间必须晚于当前时间');
        const date=localParts(due,a.zone).date;
        const dayRows=accountRows.filter(x=>localParts(x.due,a.zone).date===date);
        row.slot={due,booked:dayRows.filter(x=>!x.draft).length,batch:dayRows.filter(x=>x.draft).length,limit:a.cap};
        if(accountRows.some(x=>x.version_id===v.id))fail('该版本已在此账号排期');
        if(accountRows.some(x=>minute(x.due)===minute(due)))fail('该账号同一分钟已有任务');
        if(dayRows.length>=a.cap)fail('超过账号当日上限');
        occupied.push({account:a.id,due,version_id:v.id,draft:true});
        if(typeof r.brand!=='boolean'||typeof r.paid!=='boolean')fail('请确认两项商业披露');
        row.due=due;
      }catch(e){row.error=e.message}
      return row;
    });
  }
  function commit(i){return tx(()=>{
    const k=key(i.key),fingerprint=createHash('sha256').update(JSON.stringify(i.rows)).digest('hex');
    const existing=one('SELECT * FROM batches WHERE request_key=?',k);
    if(existing){if(existing.fingerprint!==fingerprint)fail('同一批次提交参数发生变化');return existing.id}
    if(!Array.isArray(i.rows)||i.rows.some(r=>r.due==null))fail('请先预览并确认具体发布时间');
    const rows=preview(i.rows,i.start);const bad=rows.find(r=>r.error);if(bad)fail(bad.title+' · '+bad.error);
    const id='B-'+randomUUID();run('INSERT INTO batches VALUES(?,?,?,?)',id,k,fingerprint,clock());
    for(const r of rows){const t='T-'+randomUUID();
      run('INSERT INTO tasks(id,batch,version_id,account,due,caption,hashtags,ai_generated,brand,paid,state,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',t,id,r.version_id,r.account,r.due,r.caption,r.hashtags,+r.ai_generated,+r.brand,+r.paid,'scheduled',clock());event(t,'scheduled','工作台已排期');
    }return id;
  })}
  function change(i){return tx(()=>{
    const t=one('SELECT * FROM tasks WHERE id=?',i.id);if(!t)fail('任务不存在');
    if(i.action==='retry' && t.state==='failed'){
      const account=one('SELECT active,access FROM accounts WHERE id=?',t.account);
      if(!account.active||!account.access)fail('请先恢复账号');
      if(!run("UPDATE tasks SET state='scheduled',share=NULL,raw_state=NULL,failures=0,next=0,note='' WHERE id=? AND state='failed'",t.id).changes)fail('任务状态已变');
      event(t.id,'scheduled','明确失败后重新排队');return;
    }
    if(t.state!=='scheduled')fail('任务已出站，当前状态不允许改动');
    if(i.action==='cancel'){run("UPDATE tasks SET state='cancelled' WHERE id=?",t.id);event(t.id,'cancelled','运营取消');return}
    if(i.action!=='reschedule')fail('操作无效');
    const [r]=preview([{version_id:i.version_id??t.version_id,account:t.account,due:i.due,brand:!!t.brand,paid:!!t.paid,caption:t.caption}],null,t.id);
    if(r.error)fail(r.error);
    const old=one('SELECT content FROM versions WHERE id=?',t.version_id);
    if(r.content!==old.content)fail('只能替换同一成片的版本');
    run('UPDATE tasks SET due=?,version_id=? WHERE id=?',r.due,r.version_id,t.id);event(t.id,'scheduled','更新排期或版本');
  })}
  function tasks(id){return all('SELECT t.*,COALESCE(a.removed_handle,a.handle) handle,a.removed_handle IS NOT NULL AS account_removed,a.zone,c.project,v.title,v.content,v.version,v.kind FROM tasks t JOIN accounts a ON a.id=t.account JOIN versions v ON v.id=t.version_id JOIN contents c ON c.id=v.content '+(id?'WHERE t.id=? ':'')+'ORDER BY t.due DESC',...(id?[id]:[]))}
  return {mode,db,clock,all,one,run,tx,event,config,setting,accounts:publicAccounts,removeAccount,versions,deliver,review,rules,preview,commit,change,tasks};
}

