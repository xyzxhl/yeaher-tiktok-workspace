import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,access,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {releaseFixture} from './release-fixture.mjs';
import {pathToFileURL} from 'node:url';

const run=promisify(execFile);
// Only opt in on a dedicated Mac with a disposable default keychain.
test('Mac 正式包、访达入口、后台复用及钥匙串跨进程读写',
  {skip:process.platform!=='darwin'||process.env.YEAHER_MAC_VAULT_QA!=='1'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'Yeaher Mac ')),pidfile=join(dir,'qa-pid');
  try{
    const {release}=await releaseFixture(dir),root=join(dir,'data'),socket=createServer();
    await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
    const hook=join(dir,'watch.cjs');
    await writeFile(hook,`if(require('node:path').basename(process.argv[1]||'')==='server.mjs')require('node:fs').appendFileSync(${JSON.stringify(pidfile)},process.pid+'\\n')`);
    const opts={cwd:release,env:{...process.env,PORT:String(port),YEAHER_DATA_DIR:root,NODE_OPTIONS:'--require "'+hook+'"',
      TIKTOK_APP_SECRET:'',YEAHER_MEDIA_UPLOAD_TOKEN:''},timeout:30000};
    const install=()=>run(process.execPath,['workbench/install-mac.mjs'],opts);
    const {stdout}=await install();assert.equal((await install()).stdout,stdout);
    await access(join(stdout.trim(),'Contents/MacOS/applet'));
    const launch=()=>run(process.execPath,['workbench/desktop.mjs'],opts);
    await launch();await launch();
    await run('/usr/bin/open',['-n','-W',stdout.trim()],opts);
    const pids=()=>readFile(pidfile,'utf8').then(v=>v.trim().split(/\s+/).map(Number));
    assert.equal((await pids()).length,1);
    const origin='http://127.0.0.1:'+port;
    const secret=randomUUID(),grant=randomUUID();
    for(const [path,body] of [['configure',{secret}],['configure-media',{grant}]]){
      const r=await fetch(origin+'/api/live/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert.equal(r.status,200);
    }
    const db=new DatabaseSync(join(root,'live.sqlite'),{readOnly:true});
    const rows=db.prepare("SELECT k,v FROM config WHERE k IN ('secret','media-grant')").all();db.close();
    assert.equal(rows.length,2);
    const {unseal,seal}=await import(pathToFileURL(join(release,'workbench/vault.mjs')));
    for(const row of rows){
      assert.match(row.v,/^mac-keychain-v1:/);
      assert.equal(await unseal(row.v),row.k==='secret'?secret:grant);
    }
    const tokens={access_token:randomUUID(),refresh_token:randomUUID()};
    const encrypted=await seal(tokens);assert.deepEqual(await unseal(encrypted),tokens);
    const corrupted=Buffer.from(encrypted.split(':')[1],'base64');corrupted[14]^=1;
    await assert.rejects(unseal('mac-keychain-v1:'+corrupted.toString('base64')));
  }finally{
    for(const pid of (await readFile(pidfile,'utf8').catch(()=>'')).trim().split(/\s+/).filter(Boolean))
      try{process.kill(Number(pid))}catch{}
    await rm(dir,{recursive:true,force:true});
  }
});
