import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import worker from '../cloudflare/media-pages/_worker.js';
import {openStore} from '../workbench/store.mjs';
import {engine} from '../workbench/engine.mjs';
import {simulation} from '../workbench/accounts-api.mjs';
import {r2Media,hostedUrl,partBytes} from '../workbench/r2-media.mjs';
import {limits,reserveStage,reserveCleanup} from '../workbench/r2-quota.mjs';

test('云端暂存只在到点启动，多个账号共用，未知回执保留，清理后本地仍可再次发布',async t=>{
  let now=1800000000000,inits=0,releases=0,signed,heads=0;
  const dir=await mkdtemp(join(tmpdir(),'yeaher-r2-'));
  const store=openStore(':memory:','live',()=>now);
  t.after(async()=>{store.db.close();await rm(dir,{recursive:true,force:true})});
  const bytes=Buffer.alloc(partBytes+123);bytes.write('ftyp',4);
  const digest=createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(dir,digest),bytes);
  const objects=new Map(),uploads=new Map();
  const bucket={
    head:key=>{heads++;return objects.get(key)||null},
    get:(key,options)=>{const o=objects.get(key);return o&&{body:options?.range?o.body.subarray(options.range.offset,options.range.offset+options.range.length):o.body}},
    delete:key=>{objects.delete(key);releases++},
    createMultipartUpload:(key,options)=>{const uploadId=String(++inits);uploads.set(uploadId,{options,parts:[]});return {uploadId}},
    resumeMultipartUpload:(key,id)=>({
      uploadPart:(partNumber,chunk)=>{uploads.get(id).parts[partNumber-1]=Buffer.from(chunk);return {partNumber,etag:'part-'+partNumber}},
      complete:()=>{const u=uploads.get(id),body=Buffer.concat(u.parts);objects.set(key,{body,size:body.length,httpEtag:'"test"',...u.options});uploads.delete(id)},
      abort:()=>uploads.delete(id)
    })
  };
  const token='a'.repeat(40);
  const transport=(url,init)=>worker.fetch(new Request(url,init),{MEDIA:bucket,MEDIA_UPLOAD_TOKEN:token});
  const runner=engine(store,{...simulation,...r2Media(store,dir,()=>token,transport),
    publish:(a,task,cred)=>{signed=task.url;return simulation.publish(a,task,cred)}},{pollMs:1});
  for(const id of ['a','b'])store.run('INSERT INTO accounts(id,handle) VALUES(?,?)',id,id);
  const v=store.deliver({key:'original',title:'测试',filename:'@a__成片.mp4',local:digest});
  assert.equal(v.url,hostedUrl(digest));store.review({id:v.id,review:'approved'});
  store.commit({key:'batch',rows:['a','b'].map(account=>({version_id:v.id,account,due:now+120000,brand:false,paid:false}))});
  await runner.tick();assert.equal(inits,0);
  now+=120000;await runner.tick();assert.equal(inits,1);assert.equal(store.tasks().filter(t=>t.state==='processing').length,2);
  const before=heads;
  for(const url of [v.url,signed.replace(digest,'f'.repeat(64)),signed.replace(/expires=\d+/,'expires=1000000000')])
    assert.equal((await transport(url)).status,403);
  assert.equal(heads,before);
  const ranged=await transport(signed,{headers:{Range:'bytes=4-7'}});assert.equal(ranged.status,206);assert.equal(await ranged.text(),'ftyp');
  assert.equal((await transport(signed,{method:'HEAD'})).headers.get('content-length'),String(bytes.length));
  assert.equal(store.one('SELECT SUM(bytes) used FROM r2_quota_daily').used,bytes.length);
  store.run("UPDATE tasks SET state='unknown' WHERE account='b'");now+=61000;
  await runner.tick();assert.equal(releases,0);
  store.run("UPDATE tasks SET state='processing' WHERE account='b'");now+=61000;
  await runner.tick();assert.equal(releases,1);assert.equal((await transport(signed)).status,404);
  assert.equal(createHash('sha256').update(await readFile(join(dir,digest))).digest('hex'),digest);
  assert.equal(store.tasks().filter(t=>t.state==='published').length,2);
  const denied=await transport('https://yeaher-tiktok-test-media.pages.dev/api/media/release',{method:'POST'});
  assert.equal(denied.status,403);
});

test('后台额度跨重启保留，等于上限可用，超出时拦截，清理有独立预算',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'r2-quota-'));
  let now=Date.UTC(2026,11,1),store=openStore(join(dir,'test.sqlite'),'live',()=>now);
  t.after(async()=>{store.db.close();await rm(dir,{recursive:true,force:true})});
  const day=now/86400000;
  const reserve=(id,size)=>reserveStage(store,id,size,partBytes,256*1024*1024);
  store.run('INSERT INTO r2_quota_daily(day,bytes) VALUES(?,?)',day,limits.uploadBytes-12);
  reserve('first',12);
  store.db.close();store=openStore(join(dir,'test.sqlite'),'live',()=>now);
  assert.throws(()=>reserve('later',12),/上传量上限/);
  assert.equal(store.one('SELECT count(*) n FROM r2_media').n,1);
  store.run('UPDATE r2_media SET verified=1');
  assert.equal(reserve('first',12).reuse,true);
  store.run('UPDATE r2_quota_daily SET operations=?',limits.operations);
  assert.throws(()=>reserve('first',12),/请求次数上限/);
  reserveCleanup(store);
  assert.equal(store.one('SELECT cleanup FROM r2_quota_daily').cleanup,2);
  now+=31*86400000;
  store.run('UPDATE r2_media SET size=?',limits.activeBytes-11);
  assert.throws(()=>reserve('later',12),/暂存空间上限/);
  store.run('UPDATE r2_media SET pending=0,verified=0');
  reserve('later',12);
  assert.equal(store.one('SELECT SUM(bytes) n FROM r2_quota_daily').n,12);
});

test('超限只在受影响任务报错，不发云请求和帖子，失败重试保留原片和已预留额度',async t=>{
  let now=Date.UTC(2026,11,1),requests=0,posts=0;
  const dir=await mkdtemp(join(tmpdir(),'r2-block-')),s=openStore(':memory:','live',()=>now);
  t.after(async()=>{s.db.close();await rm(dir,{recursive:true,force:true})});
  const data=Buffer.from('0000ftyp0000'),digest=createHash('sha256').update(data).digest('hex');
  await writeFile(join(dir,digest),data);
  s.run("INSERT INTO accounts(id,handle) VALUES('a','a')");
  const v=s.deliver({key:'one',title:'视频',filename:'one.mp4',local:digest});
  s.review({id:v.id,review:'approved'});
  s.commit({key:'q',rows:[{version_id:v.id,account:'a',due:now+60000,brand:false,paid:false}]});
  s.run('INSERT INTO r2_quota_daily(day,bytes) VALUES(?,?)',now/86400000,limits.uploadBytes);
  const runner=engine(s,{...simulation,...r2Media(s,dir,()=> 't'.repeat(32),async()=>{requests++;throw Error('网络中断')}),
    publish:()=>{posts++}});
  now+=60000;await runner.tick();
  assert.equal(requests,0);assert.equal(posts,0);
  const [task]=s.tasks();assert.equal(task.state,'scheduled');assert.match(task.note,/上传量上限/);assert.equal(task.attempt,0);
  assert.deepEqual(await readFile(join(dir,digest)),data);
  now+=31*86400000;await runner.tick();assert.equal(requests,1);assert.equal(posts,0);
  assert.equal(s.one('SELECT SUM(bytes) used FROM r2_quota_daily').used,data.length);
});
