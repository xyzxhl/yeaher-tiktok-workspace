import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../workbench/store.mjs';
import {engine} from '../workbench/engine.mjs';
import {report,postTrend} from '../workbench/report.mjs';
import {historyImporter,queueHistory,metricsCollector,metricsInterval} from '../workbench/history.mjs';
import {simulation,api,listAccountVideos,readVideoMetrics,liveAdapter} from '../workbench/accounts-api.mjs';
import {matchHandle,wallTimes,accountSchedule,nextSlot} from '../workbench/schedule.mjs';
let serial=0;
const initial=Date.parse('2026-12-06T08:00:00Z');
function env(path=':memory:',adapter=simulation){
  let time=initial;
  const s=openStore(path,'demo',()=>time);
  s.run("INSERT OR IGNORE INTO accounts(id,handle,zone,cap) VALUES('A','alpha','UTC',4),('B','beta','UTC',4)");
  const runner=engine(s,adapter,{pollMs:0,collectMs:5000});
  const deliver=(handle='alpha',extra={})=>s.deliver({key:'d'+(++serial),title:'test',project:'默认项目',filename:'@'+handle+'__clip.mp4',url:'https://example.com/clip.mp4',kind:'开箱',...extra});
  function approved(handle){const v=deliver(handle);s.review({id:v.id,review:'approved'});return v}
  const row=(v,account,due)=>({version_id:v.id,account,due,brand:false,paid:false});
  return {s,runner,deliver,approved,row,advance:(n=1000)=>time+=n};
}

test('缺片按当地发布日、占用分钟和日上限计算，暂停和未授权账号不参与',()=>{
  const a={id:'A',zone:'America/New_York',days:'1',slots:'09:00,11:00',cap:1,active:1,access:1};
  const monday=Date.parse('2026-12-07T14:00Z');
  const task={account:'A',state:'scheduled',due:monday+4900};
  assert.deepEqual(accountSchedule(a,[task],initial),{due:monday,booking:'scheduled',missing:false,count:1,through:task.due});
  assert.equal(accountSchedule(a,[{...task,state:'cancelled'}],initial).missing,true);
  assert.equal(accountSchedule(a,[{...task,due:monday+7200000}],initial).due,monday+7200000);
  assert.equal(nextSlot(a,[task.due],'',initial),monday+7*86400000);
  assert.equal(accountSchedule({...a,active:0},[],initial).missing,false);
  assert.equal(accountSchedule({...a,access:0},[],initial).due,null);
  const spring=Date.parse('2026-03-08T05:00Z');
  const sunday={...a,days:'0',slots:'02:30'};
  assert.equal(accountSchedule(sunday,[],spring).due,Date.parse('2026-03-15T06:30Z'));
});

test('追加时绑定指定账号，重试复用素材，发布请求使用该账号和逐条话题、AI 标记',async t=>{
  const {s,row}=env();t.after(()=>s.db.close());
  const file={key:'append-1',title:'素材',filename:'@alpha__clip.mp4',url:'https://example.com/clip.mp4'};
  const video=s.deliver(file,'B');
  assert.equal(video.review,'approved');
  assert.equal(s.deliver(file,'B').id,video.id);
  assert.throws(()=>s.deliver(file,'A'));
  assert.equal(s.versions().find(v=>v.id===video.id).matched,'B');
  assert.match(s.preview([row(video,'A',initial+60000)])[0].error,/其他账号/);
  const preview=s.preview([{...row(video,undefined,initial+60000),caption:'测试 #夏天',hashtags:'夏天 Test #TEST',ai_generated:true}]);
  assert.equal(preview[0].account,'B');assert.equal(preview[0].hashtags,'#夏天 #Test');
  s.commit({key:'commit-1',rows:preview});
  const task=s.tasks()[0];
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    assert.equal(url.pathname,'/open_api/v1.3/business/video/publish/');
    const body=JSON.parse(request.body);
    assert.equal(body.business_id,'B');assert.equal(body.video_url,file.url);
    assert.deepEqual(body.post_info,{caption:'测试 #夏天 #Test',is_ai_generated:true,is_brand_organic:false,is_branded_content:false});
    return Response.json({code:0,data:{share_id:'mock'}}); 
  });
  assert.equal(await liveAdapter().publish({id:task.account},{...task,url:file.url},'test'),'mock');
});

test('排期预览区分当天已排量与本批占用，冲突不部分提交',t=>{
  const {s,approved,row}=env();t.after(()=>s.db.close());
  s.run("UPDATE accounts SET cap=2 WHERE id='A'");
  const v1=approved('alpha'),v2=approved('alpha'),v3=approved('alpha');
  const fixed=initial+3600000;
  s.commit({key:'prior',rows:[row(v1,'A',fixed)]});
  const rows=[row(v2,'A',fixed+60000),row(v3,'A',fixed+120000)];
  const preview=s.preview(rows);
  assert.deepEqual(preview[0].slot,{due:fixed+60000,booked:1,batch:0,limit:2});
  assert.equal(preview[1].slot.batch,1);assert.match(preview[1].error,/上限/);
  assert.throws(()=>s.commit({key:'invalid',rows}));assert.equal(s.tasks().length,1);
});

test('两条零播放历史帖计入总览、趋势和复盘，重复补导保持两帖且不产生排期',async t=>{
  const {s}=env();t.after(()=>s.db.close());
  s.run("UPDATE accounts SET scopes='video.list,video.insights',project='历史项目' WHERE id='A'");
  const day=86400000;
  const videos=[{id:'7716000000000000001',posted:initial-2*day},{id:'7716000000000000002',posted:initial-day}].map(v=>({
    ...v,caption:'导入作品',url:null,video_views:0,likes:0,comments:0,shares:0
  }));
  const importer=historyImporter(s,async()=>({posts:videos,at:initial,next:null}));
  for(let i=0;i<2;i++){s.tx(()=>queueHistory(s,'A'));await importer.tick()}
  const r=report(s,{account:'A',project:'历史项目',kind:'未分类',zone:'UTC'});
  assert.equal(r.published,2);assert.equal(r.coverage.video_views,2);assert.equal(r.values.video_views,0);
  assert.equal(r.scheduled,0);assert.equal(r.planned,0);assert.equal(r.engagement,null);
  assert.equal(r.accounts[0].views,0);assert.equal(r.accounts[0].posts,2);assert.equal(r.types[0].count,2);
  assert.deepEqual(r.chart.filter(p=>p.posts).map(p=>p.views),[0,0]);assert.equal(s.tasks().length,0);
  assert.equal(report(s,{start:'2026-12-05',end:'2026-12-05',zone:'UTC'}).published,1);
  assert.equal(report(s,{project:'其他'}).published,0);
  assert.equal(report(s,{account:'B'}).values.video_views,null);
  assert.equal(r.posts.find(p=>p.post===videos[0].id).firstDay,null);
  s.removeAccount({id:'A',last_removed:0,scheduled:[]});
  assert.equal(report(s,{account:'A'}).published,2);
});

test('跨来源同帖取最新快照，用作品实际发布日期筛选，保留首日观测与原成片归属',async t=>{
  const {s,approved,row,advance}=env();t.after(()=>s.db.close());
  const ver=approved('alpha');
  s.commit({key:'joined',rows:[row(ver,'A',initial+1000)]});
  const task=s.tasks()[0],day=86400000,post='7716000000000000008',posted=initial-2*day;
  s.run("UPDATE tasks SET state='published',post=?,posted=NULL WHERE id=?",post,task.id);
  s.run('INSERT INTO snapshots(task,at,video_views,likes,comments,shares) VALUES(?,?,?,?,?,?)',task.id,posted+day+60000,12,1,0,0);
  s.run("UPDATE accounts SET scopes='video.list,video.insights',project='新项目' WHERE id='A'");
  const video={id:post,posted,caption:'公开文案',url:'https://www.tiktok.com/@alpha/video/'+post,video_views:10,likes:2,comments:0,shares:0};
  async function importAt(at){s.tx(()=>queueHistory(s,'A'));await historyImporter(s,async()=>({posts:[video],at,next:null})).tick()}
  await importAt(posted+day);
  let result=report(s);assert.equal(result.posts.length,1);assert.equal(result.values.video_views,12);
  video.video_views=30;video.comments=null;await importAt(initial);
  result=report(s,{start:'2026-12-04',end:'2026-12-04',zone:'UTC',project:'默认项目',kind:'开箱'});
  assert.equal(result.published,1);assert.equal(result.planned,0);assert.equal(result.coverage.comments,0);
  assert.equal(result.posts[0].id,task.id);assert.equal(result.posts[0].title,ver.title);
  assert.equal(result.posts[0].firstDay,10);assert.equal(result.values.video_views,30);
  assert.equal(report(s,{kind:'未分类'}).published,0);assert.equal(report(s,{project:'新项目'}).published,0);
  advance(60000);s.run('INSERT INTO snapshots(task,at,video_views,likes,comments,shares) VALUES(?,?,?,?,?,?)',task.id,s.clock(),44,6,2,0);
  assert.equal(report(s).values.video_views,44);assert.equal(report(s).engagement,100*8/44);
  const trend=postTrend(s,'A',post);
  assert.equal(trend.zone,'UTC');
  assert.deepEqual(trend.days.map(d=>[d.day,d.video_views]),[['2026-12-05',12],['2026-12-06',44]]);
  assert.deepEqual(postTrend(s,'B',post).days,[]);
  assert.equal(report(s,{account:'A',start:'2026-12-06'}).lastCollected,s.clock());
});

test('自动采集和按账号手动刷新共用同一帖子，历史记录、回执和报表同步更新',async t=>{
  const {s,approved,row,advance}=env();t.after(()=>s.db.close());
  const id='9010000000000000123';
  const video={id,caption:'同步验收',url:null,posted:initial-1000,video_views:0,likes:0,comments:0,shares:0};
  s.run("UPDATE accounts SET scopes='video.list,video.insights'");
  for(const account of ['A','B']){
    queueHistory(s,account);
    await historyImporter(s,async()=>({posts:[video],at:s.clock(),next:null})).tick();
  }
  s.commit({key:'auto-sync',rows:[row(approved('alpha'),'A',initial+5000)]});
  const task=s.tasks()[0];
  s.run("UPDATE tasks SET state='published',post=?,next=? WHERE id=?",id,initial+metricsInterval,task.id);
  const calls=[];
  let metrics={video_views:15,likes:2,comments:1,shares:3,favorites:1};
  const collector=metricsCollector(s,async(account,ids)=>{
    calls.push([account,ids]);return {posts:[{...video,...metrics}],at:s.clock()};
  });
  await collector.tick();assert.deepEqual(calls,[]);
  advance(metricsInterval);await Promise.all([collector.tick(),collector.tick()]);
  assert.deepEqual(calls,[['A',[id]]]);
  function assertObservation(){
    const values='video_views,likes,comments,shares,favorites';
    assert.deepEqual({...s.one('SELECT '+values+' FROM history_videos WHERE account=? AND id=?','A',id)},metrics);
    assert.deepEqual({...s.one('SELECT '+values+' FROM snapshots WHERE task=? ORDER BY at DESC LIMIT 1',task.id)},metrics);
    const result=report(s,{account:'A'});
    assert.equal(result.published,1);assert.deepEqual({...result.posts[0].latest},{...metrics,at:s.clock(),task:task.id});
  }
  assertObservation();
  advance(1000);metrics={video_views:18,likes:1,comments:0,shares:4,favorites:0};
  const refresh=collector.refresh('A');
  assert.equal(collector.refresh('A'),refresh);
  assert.deepEqual(await refresh,{updated:1,missing:0,failed:0,reason:''});
  assertObservation();assert.deepEqual(calls,[['A',[id]],['A',[id]]]);
  assert.equal(s.one("SELECT at FROM history_videos WHERE account='B'").at,initial);
  advance();await collector.tick();assert.equal(calls.at(-1)[0],'B');
  assert.equal((await collector.refresh()).updated,2);
});

test('按 20 个帖子分批，缺项或请求失败保留旧数值；移除中的账号不再写入',async t=>{
  const {s,advance}=env();t.after(()=>s.db.close());
  s.run("UPDATE accounts SET scopes='video.list,video.insights' WHERE id='A'");
  const videos=Array.from({length:21},(_,i)=>({id:String(100+i),caption:'历史视频',posted:initial-1000,url:null,video_views:1,likes:1,comments:1,shares:1}));
  queueHistory(s,'A');await historyImporter(s,async()=>({posts:videos,next:null,at:initial})).tick();
  const sizes=[];advance();
  const collector=metricsCollector(s,async(account,ids)=>{
    sizes.push(ids.length);
    if(ids.length===1)throw Error('接口暂不可用');
    return {posts:videos.filter(p=>ids.includes(p.id)&&p.id!=='100').map(p=>({...p,comments:5})),at:s.clock()};
  });
  assert.deepEqual(await collector.refresh(),{updated:19,missing:1,failed:1,reason:'接口暂不可用'});
  assert.deepEqual(sizes,[20,1]);
  assert.equal(s.one('SELECT COUNT(*) n FROM history_videos WHERE at=? AND comments=1',initial).n,2);
  await collector.tick();assert.deepEqual(sizes,[20,1]);
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  const pending=metricsCollector(s,async()=>{started.resolve();await gate.promise;return {posts:videos,at:s.clock()+1000}}).refresh('A');
  await started.promise;s.removeAccount({id:'A',last_removed:0,scheduled:[]});
  gate.resolve();assert.equal((await pending).updated,0);
  assert.equal(s.one('SELECT COUNT(*) n FROM history_videos WHERE comments=5').n,19);
  assert.equal((await collector.refresh()).updated,0);
});

test('定向读取准确传递 64 位编号，只采纳所请求帖子及真实返回的指标',async()=>{
  const id='9010000000000000123';
  const data=await readVideoMetrics('test','A',[id],async(url,init)=>{
    assert.equal(init.method,'GET');assert.deepEqual(JSON.parse(url.searchParams.get('filters')),{video_ids:[id]});
    return new Response('{"code":0,"data":{"videos":[{"item_id":9010000000000000123,"video_views":12,"likes":0,"comments":"1"},{"item_id":"99","likes":6}]}}');
  });
  assert.deepEqual(data.posts,[{id,caption:'',url:null,posted:null,video_views:12,likes:0,comments:1,shares:null,favorites:null}]);
  for(const ids of [[],['bad'],Array(21).fill(id)])await assert.rejects(readVideoMetrics('test','A',ids),/视频编号/);
});

test('成片重试、补件及版本不变，文件名只匹配一个可用账号',()=>{
  const {s,deliver}=env();const a=deliver('alpha',{key:'same'}),again=deliver('alpha',{key:'same'});
  assert.equal(a.id,again.id);assert.throws(()=>deliver('beta',{key:'same'}));
  const b=deliver('alpha',{content:a.content});assert.equal(b.version,2);
  assert.equal(matchHandle('@ALPHA__测试.mp4',s.accounts(),'默认项目'),'A');
  assert.equal(matchHandle('@alpha__@beta__测试.mp4',s.accounts(),'默认项目'),'');
  s.review({id:a.id,review:'returned',note:'补字幕'});assert.match(s.preview([{version_id:a.id}])[0].error,/尚未确认/);
  assert.equal(wallTimes('2026-03-08','02:30','America/New_York').length,0);
  assert.equal(wallTimes('2026-11-01','01:30','America/New_York').length,2);s.db.close();
});
test('批次重试、跨标签页冲突与整批回滚；改期和取消只作用于所选任务',()=>{
  const {s,approved,row}=env();const a=approved('alpha'),b=approved('beta');
  const plan=s.preview([row(a,'A'),row(b,'B')]);assert.ok(plan.every(r=>!r.error));
  const batch=s.commit({key:'once',rows:plan});assert.equal(s.commit({key:'once',rows:plan}),batch);
  assert.equal(s.tasks().length,2);const c=approved('alpha');
  assert.throws(()=>s.commit({key:'two',rows:[row(c,'A',plan[0].due),row(c,'B',initial+900000)]}));
  assert.equal(s.tasks().length,2);
  const id=s.tasks().find(t=>t.account==='A').id;s.change({id,action:'reschedule',due:initial+600000});
  s.change({id,action:'cancel'});assert.equal(s.tasks().find(t=>t.account==='B').due,plan[1].due);s.db.close();
});
test('移除只取消已确认的未发送任务，保留报表，正在暂存的任务也不能发帖',async t=>{
  const staging=Promise.withResolvers(),started=Promise.withResolvers();
  let publish=0;
  const f=env(':memory:',{...simulation,stage:async()=>{started.resolve();await staging.promise},publish:()=>{publish++}});
  t.after(()=>f.s.db.close());
  const v=f.approved('alpha'),already=f.approved('alpha'),other=f.approved('beta');
  f.s.commit({key:'b',rows:[f.row(v,'A',initial+1000),f.row(already,'A',initial+90000),f.row(other,'B',initial+600000)]});
  const posted=f.s.tasks().find(t=>t.version_id===already.id);
  f.s.run("UPDATE tasks SET state='published',posted=?,post='123',next=? WHERE id=?",initial,initial+3600000,posted.id);
  f.s.run('INSERT INTO snapshots(task,at,video_views,likes,comments,shares) VALUES(?,?,?,?,?,?)',posted.id,initial,13,1,0,0);
  f.advance();const run=f.runner.tick();await started.promise;
  assert.throws(()=>f.s.removeAccount({id:'A',last_removed:0,scheduled:[]}),/新增排期/);
  const scheduled=f.s.tasks().filter(t=>t.account==='A'&&t.state==='scheduled').map(t=>t.id);
  assert.equal(f.s.removeAccount({id:'A',last_removed:0,scheduled}).cancelled,1);
  staging.resolve();await run;assert.equal(publish,0);
  assert.deepEqual(f.s.accounts().map(a=>a.id),['B']);
  assert.equal(f.s.tasks().find(t=>t.account==='B').state,'scheduled');
  assert.equal(f.s.tasks().find(t=>t.id===scheduled[0]).state,'cancelled');
  assert.equal(report(f.s,{account:'A'}).values.video_views,13);
  assert.equal(f.s.versions().find(x=>x.id===v.id).matched,'');
});
test('持久化受理、重启继续轮询、最终 ID 与快照归属、零值和缺字段',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'yeaher-'));const path=join(folder,'test.sqlite');
  try{
    let calls=0;const adapter={...simulation,async publish(a,t){calls++;return simulation.publish(a,t)},async read(a,t){return {item_id:t.post,create_time:t.due/1000,video_views:0,likes:0,comments:0,shares:null}}};
    let f=env(path,adapter);const v=f.approved('alpha');f.s.commit({key:'once',rows:[f.row(v,'A',initial+1000)]});f.advance();await Promise.all([f.runner.tick(),f.runner.tick()]);assert.equal(calls,1);assert.equal(f.s.tasks()[0].state,'processing');f.s.db.close();
    f=env(path,adapter);f.runner.recover();f.advance(2000);await f.runner.tick();await f.runner.tick();await f.runner.tick();
    assert.equal(calls,1);const r=report(f.s);assert.equal(r.published,1);assert.equal(r.values.video_views,0);assert.equal(r.values.shares,null);assert.equal(r.complete,0);assert.equal(r.posts[0].posted,initial+1000);assert.equal(f.s.all('SELECT * FROM snapshots').length,1);f.s.db.close();
  }finally{await rm(folder,{force:true,recursive:true})}
});
test('未知结果不重发，已知参数拒绝可手动重试，旧尝试保留',async()=>{
  for(const [known,expected] of [[false,'unknown'],[true,'failed']]){
    let calls=0;const f=env(':memory:',{...simulation,async publish(){calls++;const e=new Error('channel');if(known)e.details={code:40002};throw e}});
    const v=f.approved('alpha');f.s.commit({key:'k',rows:[f.row(v,'A',initial+10)]});f.advance();await f.runner.tick();await f.runner.tick();
    const t=f.s.tasks()[0];assert.equal(calls,1);assert.equal(t.state,expected);
    if(known){f.s.change({id:t.id,action:'retry'});await f.runner.tick();assert.equal(calls,2);assert.equal(f.s.tasks()[0].attempt,2)}
    else assert.throws(()=>f.s.change({id:t.id,action:'retry'}));
    f.s.db.close();
  }
});
test('返回同一帖子 ID 时隔离冲突；暂停不出站，恢复后继续',async()=>{
  const f=env(':memory:',{...simulation,async status(){return {state:'PUBLISH_COMPLETE',ids:['one']}}});
  const a=f.approved('alpha'),b=f.approved('beta');
  f.s.commit({key:'k',rows:[f.row(a,'A',initial+500),f.row(b,'B',initial+500)]});
  f.s.run("UPDATE accounts SET active=0 WHERE id='A'");f.advance();await f.runner.tick();await f.runner.tick();
  assert.equal(f.s.tasks().find(t=>t.account==='A').state,'scheduled');f.s.run("UPDATE accounts SET active=1 WHERE id='A'");
  await f.runner.tick();await f.runner.tick();assert.equal(f.s.tasks().filter(t=>t.state==='published').length,1);assert.equal(f.s.tasks().find(t=>t.account==='A').state,'unknown');f.s.db.close();
});
test('API 传输保留 64 位帖子 ID，错误输出无凭据',async()=>{
  const data=await api('business/publish/status/',{transport:async()=>new Response('{"code":0,"data":{"post_ids":[9010000000000000123]}}')});
  assert.equal(data.post_ids[0],'9010000000000000123');
  await assert.rejects(api('tt_user/oauth2/token/',{transport:async()=>new Response('{"code":40002,"message":"test-sensitive-value"}')}),err=>!JSON.stringify(err).includes('test-sensitive-value')&&!err.message.includes('test-sensitive-value'));
});
test('历史视频按账号翻页，保留零和缺项，旧帖无需工作台任务', async () => {
  const page = (data) => new Response(JSON.stringify({code:0,data}));
  const first = await listAccountVideos('test-token','account-a','',async (url, init) => {
    assert.equal(init.method,'GET');
    assert.equal(url.searchParams.get('business_id'),'account-a');
    assert.equal(url.searchParams.has('filters'),false);
    assert.equal(url.searchParams.has('cursor'),false);
    return page({videos:[{item_id:'9010000000000000123',create_time:'1730000000',caption:'旧帖',video_views:0,likes:'3'}],has_more:true,cursor:'1730000000000'});
  });
  assert.deepEqual(first.posts[0],{id:'9010000000000000123',caption:'旧帖',posted:1730000000000,url:null,video_views:0,likes:3,comments:null,shares:null,favorites:null});
  const last=await listAccountVideos('test-token','account-a',first.next,async url=>{
    assert.equal(url.searchParams.get('cursor'),'1730000000000');
    return page({videos:[],has_more:false,cursor:0});
  });
  assert.equal(last.next,null);assert.deepEqual(last.posts,[]);
  await assert.rejects(listAccountVideos('test-token','account-a',first.next,async()=>page({videos:[],has_more:true,cursor:first.next})),/翻页位置/);
});

