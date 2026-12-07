import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {releaseFixture} from './release-fixture.mjs';

const run=promisify(execFile);
function alive(pid){try{process.kill(pid,0);return true}catch{return false}}

test('Windows 正式包后台启动、并发双击、端口冲突与数据隔离',{skip:process.platform!=='win32'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'Yeaher Desktop '));
  const log=join(dir,'pids.txt'),hook=join(dir,'record.cjs');
  // Only record server children launched from this test, so cleanup never targets an existing workbench.
  await writeFile(log,'');
  await writeFile(hook,`if(require('node:path').basename(process.argv[1]||'')==='server.mjs'){
    require('node:fs').appendFileSync(${JSON.stringify(log)},process.pid+'\\n');
  }`);
  const serverPids=async()=>(await readFile(log,'utf8')).trim().split(/\s+/).filter(Boolean).map(Number);
  const foreign=createServer((req,res)=>{res.writeHead(200);res.end('another app')});
  try{
    const {release}=await releaseFixture(dir);
    await new Promise(r=>foreign.listen(0,'127.0.0.1',r));
    const port=foreign.address().port,root=join(dir,'operational data'),other=join(dir,'other');
    const options={cwd:tmpdir(),windowsHide:true,timeout:25000,env:{...process.env,PORT:String(port),
      YEAHER_DATA_DIR:root,TIKTOK_APP_SECRET:'',YEAHER_MEDIA_UPLOAD_TOKEN:'',NODE_OPTIONS:'--require "'+hook.replaceAll('\\','/')+'"'}};
    const args=['//Nologo',join(release,'Start-Yeaher.wsf'),'/background'];
    await assert.rejects(run('cscript.exe',args,options),{code:3});
    assert.equal(existsSync(root),false);
    await new Promise(r=>foreign.close(r));
    await Promise.all([run('cscript.exe',args,options),run('cscript.exe',args,options)]);
    const live=(await serverPids()).filter(alive);
    assert.equal(live.length,1);
    // Exercise the GUI host used by Explorer without opening a browser on the test machine.
    await run('wscript.exe',['//B',...args],options);
    assert.deepEqual((await serverPids()).filter(alive),live);
    const processInfo=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '(Get-Process -Id '+live[0]+').MainWindowHandle.ToInt64()'],{windowsHide:true});
    assert.equal(processInfo.stdout.trim(),'0');
    const state=await (await fetch('http://127.0.0.1:'+port+'/api/live/state')).json();
    assert.equal(state.channel,'stable');assert.equal(state.accounts.length,0);
    const wrong={...options,env:{...options.env,YEAHER_DATA_DIR:other}};
    await assert.rejects(run('cscript.exe',args,wrong),{code:3});
    await assert.rejects(run(process.execPath,[join(release,'workbench/server.mjs')],wrong));
    assert.equal(existsSync(other),false);
    await new Promise(r=>foreign.listen(0,'127.0.0.1',r));
    const secondPort=foreign.address().port;
    await new Promise(r=>foreign.close(r));
    await assert.rejects(run('cscript.exe',args,{...options,env:{...options.env,PORT:String(secondPort)}}),{code:5});
    assert.deepEqual((await serverPids()).filter(alive),live);
  }finally{
    if(foreign.listening)await new Promise(r=>foreign.close(r));
    const pids=await serverPids();
    for(const pid of pids)if(alive(pid))process.kill(pid);
    for(let i=0;i<50 && pids.some(alive);i++)await delay(50);
    await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
});
