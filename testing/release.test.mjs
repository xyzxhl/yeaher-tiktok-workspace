import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {buildRelease} from '../scripts/build-release.mjs';
import {runtime} from '../workbench/runtime.mjs';
import {releaseFixture} from './release-fixture.mjs';

async function start(t,cwd,env){
  const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,['workbench/server.mjs'],{cwd,windowsHide:true,stdio:'ignore',
    env:{...process.env,...env,PORT:String(port),YEAHER_DEV_PORT:String(port),TIKTOK_APP_SECRET:'',YEAHER_MEDIA_UPLOAD_TOKEN:''}});
  const exit=new Promise(r=>child.once('exit',r));
  t.after(async()=>{if(child.exitCode===null)child.kill();await exit});
  const base='http://127.0.0.1:'+port;
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)throw Error('隔离工作台启动失败');
    try{if((await fetch(base+'/')).ok)return base}catch{}
    await delay(40);
  }
  throw Error('工作台启动超时');
}

test('发行白名单、版本校验、开发与正式进程和数据隔离',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'yeaher-distribution-'));
  try{
    const {archive,repo,release,version}=await releaseFixture(dir);
    assert.deepEqual((await readdir(release)).sort(),['README.md','Start-Yeaher.wsf','package.json','testing','workbench']);
    assert.deepEqual(await readdir(join(release,'testing')),['tiktok-black-upload-test.mp4']);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(join(release,'package.json'))).scripts),['start']);
    const hash=createHash('sha256').update(await readFile(archive)).digest('hex');
    assert.ok((await readFile(archive+'.sha256','utf8')).startsWith(hash+'  '));
    assert.throws(()=>buildRelease(repo,'v'+version),/已存在/);
    assert.throws(()=>buildRelease(repo,'main'),/标签/);
    execFileSync('git',['-c','tag.gpgSign=false','tag','v99.99.99'],{cwd:repo,windowsHide:true});
    assert.throws(()=>buildRelease(repo,'v99.99.99'),/不一致/);
    const env={LOCALAPPDATA:dir};
    const target=runtime(release,env).root;
    assert.equal(target,join(process.platform==='darwin'?join(homedir(),'Library','Application Support'):dir,'Yeaher','data'));assert.equal(runtime(release,env).port,3000);
    assert.equal(runtime(repo,{...env,PORT:'3000',YEAHER_DATA_DIR:target}).port,3100);
    const mixed=join(repo,'workbench','RELEASE');
    await writeFile(mixed,'v'+version);
    assert.throws(()=>runtime(repo,env),/源码目录混用/);
    await rm(mixed);
    assert.throws(()=>runtime(repo,{YEAHER_DEV_PORT:'3000'}),/端口/);
    await mkdir(join(release,'local-data'));await writeFile(join(release,'local-data','live.sqlite'),'old');
    assert.throws(()=>runtime(release,env),/旧版运营数据/);
    await t.test('实际启动两种发行形态',async st=>{
      const isolated=join(dir,'private-runtime');
      const runtimeEnv={...env,YEAHER_DATA_DIR:isolated},dev=await start(st,repo,runtimeEnv);
      assert.equal(existsSync(isolated),false);
      const demo=await (await fetch(dev+'/api/demo/state')).json();
      assert.equal(demo.channel,'development');assert.ok(demo.accounts.length);
      assert.match(await (await fetch(dev+'/?mode=live')).text(),/data-channel="development"/);
      for(const [path,method] of [['/api/live/state','GET'],['/api/live/commit','POST'],['/api/live/configure-media','POST'],['/oauth/tiktok/accounts/callback/','GET']]){
        assert.equal((await fetch(dev+path,{method,headers:{Origin:dev}})).status,403);
      }
      assert.equal(existsSync(join(repo,'local-data-dev','live.sqlite')),false);
      assert.throws(()=>runtime(release,{YEAHER_DATA_DIR:join(repo,'local-data-dev')}),/开发数据/);
      const stable=await start(st,release,runtimeEnv),s=await (await fetch(stable+'/api/live/state')).json();
      assert.equal(s.channel,'stable');assert.equal(s.version,version);assert.equal(s.accounts.length,0);
      assert.equal(s.configured,false);assert.equal(s.mediaConfigured,false);
      assert.ok(existsSync(join(isolated,'live.sqlite')));
      assert.equal((await fetch(stable+'/demo-media.mp4')).status,200);
    });
  }finally{await rm(dir,{force:true,recursive:true})}
});
