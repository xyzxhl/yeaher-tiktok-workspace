import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {openLoginWindow} from '../workbench/login-window.mjs';
import {accountLink} from '../workbench/account-link.mjs';
import {openStore} from '../workbench/store.mjs';
import {historyImporter,queueHistory,savedHistory} from '../workbench/history.mjs';

test('默认登录只启动 Chrome 无痕；两次登录各有自己的临时配置', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yeaher-browser-install-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const chrome = process.platform==='darwin'?join(root,'Google Chrome.app','Contents','MacOS','Google Chrome'):
    join(root,'Google','Chrome','Application','chrome.exe');
  const edge = join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const url = 'https://www.tiktok.com/v2/auth/authorize?state=synthetic';
  const profiles = new Set();
  const launch = (program, args) => {
    assert.equal(program, chrome);
    assert.ok(args.includes('--incognito'));
    assert.equal(args.at(-1), url);
    profiles.add(args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length));
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit('spawn'));
    t.after(async () => { for (const cleanup of child.listeners('close')) await cleanup(); });
    return child;
  };
  await mkdir(dirname(edge), {recursive: true});
  await writeFile(edge, '');
  assert.equal(await openLoginWindow(url, {installRoots: [root], launch}), false);
  assert.equal(profiles.size, 0);
  await mkdir(dirname(chrome), {recursive: true});
  await writeFile(chrome, '');
  const results = await Promise.all([1, 2].map(() => openLoginWindow(url, {installRoots: [root], launch})));
  assert.deepEqual(results, [true, true]);
  assert.equal(profiles.size, 2);
});

function fixture(t){
  const store=openStore(':memory:','live');
  t.after(()=>store.db.close());
  let clock=0,issued=0;
  const people={A:['@Alpha','阿尔法'],B:['beta','贝塔']};
  const flow=accountLink({
    store,now:()=>clock,seal:async v=>'encrypted:'+v.access_token,
    exchange:async code=>({open_id:code,access_token:code+':'+(++issued),expires_in:86400,scope:'video.publish,video.insights,video.list'}),
    profile:async(token,id)=>({user:{username:people[id][0],display_name:people[id][1]}}),
  });
  const inspect=(params,who)=>flow.inspect({state:flow.intent(params).state,auth_code:who});
  return {store,flow,inspect,people,advance:()=>clock+=600001};
}
test('选择后先展示实际账号，确认才添加；同一确认安全重试',async t=>{
  const f=fixture(t),p=await f.inspect({expected:' @aLPHa '},'A');
  assert.equal(p.handle,'Alpha');assert.equal(p.name,'阿尔法');assert.equal(p.access,true);
  assert.deepEqual(f.store.accounts(),[]);assert.ok(!JSON.stringify(p).includes('encrypted:'));
  assert.deepEqual(f.flow.confirm(p.ticket),{handle:'Alpha',access:true});assert.deepEqual(f.flow.confirm(p.ticket),{handle:'Alpha',access:true});
  assert.equal(f.store.accounts().length,1);
  assert.throws(()=>f.flow.intent({expected:'https://www.tiktok.com/@ALPHA/'}),/已经添加/);
  const original=f.store.one('SELECT credential FROM accounts WHERE id=?','A').credential;
  const duplicate=await f.inspect({},'A');assert.match(duplicate.reason,/已在账号列表/);assert.equal(duplicate.ticket,undefined);
  assert.equal(f.store.one('SELECT credential FROM accounts WHERE id=?','A').credential,original);
});
test('指定 @用户名与回跳不一致、取消、过期、回调重放均不写入',async t=>{
  const f=fixture(t);
  const mismatch=await f.inspect({expected:'alpha'},'B');assert.match(mismatch.reason,/@alpha.*@beta/);assert.ok(!mismatch.ticket);
  const state=f.flow.intent({}).state,p=await f.flow.inspect({state,auth_code:'B'});
  await assert.rejects(f.flow.inspect({state,auth_code:'A'}),/已过期或已使用/);
  f.flow.cancel(p.ticket);assert.throws(()=>f.flow.confirm(p.ticket),/确认已失效/);
  const old=await f.inspect({},'B');f.advance();assert.throws(()=>f.flow.confirm(old.ticket));
  const denied=await f.flow.inspect({state:f.flow.intent({}).state,error:'denied'});assert.match(denied.reason,/取消/);assert.equal(f.store.accounts().length,0);
});
test('同时添加同一账号只写入一次；换号只能绑定匹配的稳定标识',async t=>{
  const f=fixture(t),first=await f.inspect({},'A'),second=await f.inspect({},'A');
  f.flow.confirm(first.ticket);assert.throws(()=>f.flow.confirm(second.ticket),/已在账号列表/);
  f.store.run("UPDATE accounts SET persona='原人设' WHERE id='A'");
  const wrong=await f.inspect({account:'A'},'B');assert.match(wrong.reason,/原|重新授权/);assert.ok(!wrong.ticket);
  const renewals=await Promise.all([f.inspect({account:'A'},'A'),f.inspect({account:'A'},'A')]);
  f.flow.confirm(renewals[0].ticket);assert.throws(()=>f.flow.confirm(renewals[1].ticket),/已变更/);
  f.people.A[0]='newname';const changed=await f.inspect({account:'A'},'A');f.flow.confirm(changed.ticket);
  assert.equal(f.store.accounts()[0].handle,'newname');assert.equal(f.store.accounts()[0].persona,'原人设');
  f.flow.confirm((await f.inspect({},'B')).ticket);assert.equal(f.store.accounts().length,2);
});

test('历史导入可跳过或补导，分页进度持久化，重复运行按账号和视频更新',async t=>{
  const {store,flow,inspect}=fixture(t);
  flow.confirm((await inspect({},'A')).ticket);
  assert.equal(savedHistory(store,'A').job,undefined);
  const p=await inspect({},'B');assert.equal(p.canImportHistory,true);
  flow.confirm(p.ticket,true);flow.confirm(p.ticket,true);
  assert.equal(savedHistory(store,'B').job.state,'pending');
  const video=(id,views)=>({id,caption:'旧作品',posted:1100,url:null,video_views:views,likes:0,comments:null,shares:0});
  const next=historyImporter(store,async(_id,cursor)=>({at:1200,next:cursor?null:'12',posts:[video(cursor?'11':'10',0)]}));
  await next.tick();assert.equal(savedHistory(store,'B').total,1);
  const replay=historyImporter(store,async(id,cursor)=>{
    assert.equal(id,'B');assert.equal(cursor,'12');return {at:1400,next:null,posts:[video('11',3)]};
  });
  await replay.tick();assert.equal(savedHistory(store,'B').job.state,'done');
  store.tx(()=>queueHistory(store,'B'));
  await historyImporter(store,async()=>({at:1700,next:null,posts:[video('11',9)]})).tick();
  const saved=savedHistory(store,'B');assert.equal(saved.total,2);assert.equal(saved.posts[0].video_views,9);assert.equal(saved.posts[0].comments,null);
  assert.equal(savedHistory(store,'A').total,0);
  store.tx(()=>queueHistory(store,'A'));await next.tick();assert.equal(savedHistory(store,'A').total,1);
});

test('移除中断历史导入，保留旧数据，重新接入同一身份不接受过时操作',async t=>{
  const {store,flow,inspect,people}=fixture(t);
  const initial=await inspect({},'A');flow.confirm(initial.ticket,true);
  const renewal=await inspect({account:'A'},'A');
  const pending=Promise.withResolvers();
  const reader=historyImporter(store,()=>pending.promise);
  const run=reader.tick();
  const req={id:'A',last_removed:0,scheduled:[]};
  store.removeAccount(req);pending.resolve({next:null,posts:[],at:0});await run;
  assert.equal(savedHistory(store,'A').job.state,'stopped');
  assert.throws(()=>flow.confirm(renewal.ticket),/已变更/);assert.throws(()=>flow.confirm(initial.ticket),/已变更/);
  assert.equal(store.accounts().length,0);
  assert.equal(store.one('SELECT credential FROM accounts WHERE id=?','A').credential,null);
  people.B[0]='alpha';flow.confirm((await inspect({},'B')).ticket);
  people.A[0]='renamed';flow.confirm((await inspect({},'A')).ticket);
  assert.equal(store.accounts().length,2);
  assert.throws(()=>store.removeAccount(req),/重新连接/);
});

test('历史导入重启后从已提交页继续，重复游标报错且保留此前记录',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'yeaher-history-'));
  const file=join(dir,'store.sqlite');
  let store=openStore(file,'live');
  t.after(async()=>{store.db.close();await rm(dir,{recursive:true,force:true})});
  store.run("INSERT INTO accounts(id,handle,scopes) VALUES('A','alpha','video.list,video.insights')");
  store.tx(()=>queueHistory(store,'A'));
  const item={id:'9010000000000000123',posted:1000,caption:'旧视频',url:null,video_views:15,likes:0,comments:null,shares:0};
  await historyImporter(store,async()=>({posts:[item],at:3000,next:'11'})).tick();
  store.db.close();store=openStore(file,'live');
  await historyImporter(store,async(_id,cursor)=>{assert.equal(cursor,'11');return {posts:[],at:3200,next:'11'}}).tick();
  assert.match(savedHistory(store,'A').job.note,/重复页/);
  assert.equal(savedHistory(store,'A').posts[0].id,item.id);
  store.removeAccount({id:'A',last_removed:0,scheduled:[]});
  assert.equal(savedHistory(store,'A').total,1);assert.equal(store.accounts(true)[0].handle,'alpha');
  assert.throws(()=>store.tx(()=>queueHistory(store,'A')),/连接/);
});

