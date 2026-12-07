import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {runtime} from './runtime.mjs';

// The Windows GUI entry translates these exit codes into operator-facing messages.
async function probe(url,identity){
  let response;
  try{
    response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(900)});
    if(response.status===503 && response.headers.get('x-yeaher-starting')==='1')return 'starting';
    if(!response.ok || !response.headers.get('content-type')?.startsWith('application/json'))return 'occupied';
    const result=await response.json();
    return result?.app==='yeaher-operations-workspace' && result.identity===identity?'ready':'occupied';
  }catch(err){
    if(response)return 'occupied';
    return err.cause?.code==='ECONNREFUSED'?'absent':'unreachable';
  }finally{if(response&&!response.bodyUsed)await response.body?.cancel()}
}

async function launch(){
  if(Number(process.versions.node.split('.')[0])<24)return 2;
  const project=fileURLToPath(new URL('../',import.meta.url));
  const {stable,port,identity}=runtime(project);
  if(!stable)return 4;
  const url='http://127.0.0.1:'+port+'/api/health';
  let child,failed=false;
  const deadline=Date.now()+15000;
  do{
    const status=await probe(url,identity);
    if(status==='ready')return 0;
    if(child?.exitCode===5)return 5;
    if(status==='occupied'||(!child&&status==='unreachable'))return 3;
    if(status==='absent'){
      if(failed || (child && child.exitCode!==null))return 4;
      if(!child){
        child=spawn(process.execPath,[join(project,'workbench','server.mjs')],{
          cwd:project,detached:true,windowsHide:true,stdio:'ignore',
        });
        child.once('error',()=>{failed=true});
        child.unref();
      }
    }
    await delay(150);
  }while(Date.now()<deadline);
  return 4;
}

try{process.exitCode=await launch()}catch{process.exitCode=4}
