import {createHash,createHmac} from 'node:crypto';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {reserveStage,reserveCleanup} from './r2-quota.mjs';

const origin = 'https://yeaher-tiktok-test-media.pages.dev';
const downloadLifetimeSeconds=48*3600;
export const maxVideoBytes = 256 * 1024 * 1024;
export const partBytes = 8 * 1024 * 1024;
export function hostedUrl(digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('视频文件编号无效');
  return origin+'/test-assets/r2/'+digest+'.mp4';
}
function pullUrl(digest,grant){
  const url=new URL(hostedUrl(digest));
  const expires=String(Math.floor(Date.now()/1000)+downloadLifetimeSeconds);
  url.searchParams.set('expires',expires);
  url.searchParams.set('sig',createHmac('sha256',grant).update(url.pathname+'\n'+expires).digest('hex'));
  return url.href;
}
export function r2Media(store, directory, getGrant, transport=fetch) {
  async function grantForMedia(){
    const grant=await getGrant();
    if(!grant)throw Error('视频已保存在本机，等待所有者连接 R2 素材托管');
    return grant;
  }
  async function request(grant,action,digest,proof,{uploadId='',part=0,body}={}) {
    const binary=Buffer.isBuffer(body);
    const headers={Authorization:'Bearer '+grant,'X-Media-Key':digest,'X-Media-Proof':proof,
      'Content-Type':binary?'application/octet-stream':'application/json'};
    if(uploadId)headers['X-Upload-Id']=uploadId;
    if(part)headers['X-Part-Number']=String(part);
    if(binary)headers['Content-Length']=String(body.length);
    const response=await transport(origin+'/api/media/'+action,{method:'POST',redirect:'error',
      headers,body:binary?body:JSON.stringify(body||{}),signal:AbortSignal.timeout(120000)});
    if(!response.ok||!response.headers.get('content-type')?.includes('application/json')){
      await response.body?.cancel();
      throw Error('R2 素材托管请求未完成（'+response.status+'），请检查托管配置或稍后再试');
    }
    return response.json();
  }
  async function stage(task){
    if(!task.local||task.url!==hostedUrl(task.local))return;
    const digest=task.local, file=await open(join(directory,digest),'r');
    try{
      const {size}=await file.stat();
      if(size<12||size>maxVideoBytes)throw Error('本地 MP4 大小无效');
      const grant=await grantForMedia();
      const {proof,reuse}=reserveStage(store,digest,size,partBytes,maxVideoBytes);
      const session=reuse?{exists:true}:await request(grant,'begin',digest,proof,{body:{size}});
      if(!session.exists){
        const uploadId=session.uploadId,parts=[];
        if(typeof uploadId!=='string'||!uploadId)throw Error('R2 未返回上传编号');
        try{
          for(let offset=0;offset<size;offset+=partBytes){
            const chunk=Buffer.alloc(Math.min(partBytes,size-offset));
            const {bytesRead}=await file.read(chunk,0,chunk.length,offset);
            if(bytesRead!==chunk.length)throw Error('未能读取完整成片');
            const part=parts.length+1;
            parts.push(await request(grant,'part',digest,proof,{uploadId,part,body:chunk}));
          }
          await request(grant,'complete',digest,proof,{uploadId,body:{parts}});
        }catch(err){
          await request(grant,'abort',digest,proof,{uploadId}).catch(()=>{});
          throw err;
        }
      }
      // Verify the exact public path that TikTok will fetch, including already-staged objects.
      const url=pullUrl(digest,grant);
      const res=await transport(url,{redirect:'error',signal:AbortSignal.timeout(120000)});
      if(!res.ok){
        await res.body?.cancel();
        if(res.status===404 && reuse)store.run('UPDATE r2_media SET verified=0 WHERE digest=?',digest);
        throw Error('TikTok 素材地址暂不可读');
      }
      const hash=createHash('sha256');let received=0;
      for await(const chunk of res.body){received+=chunk.length;if(received>size)throw Error('云端视频大小不一致');hash.update(chunk)}
      if(received!==size||hash.digest('hex')!==digest)throw Error('云端视频与本地原片不一致');
      store.run('UPDATE r2_media SET verified=1 WHERE digest=?',digest);
      return url;
    }finally{await file.close()}
  }
  let nextSweep=0;
  async function sweep(){
    const now=store.clock();
    if(now<nextSweep)return;
    nextSweep=now+60000;
    // A future slot can stage the local original again. An ambiguous receipt still holds a copy.
    const candidates=store.all(`SELECT m.* FROM r2_media m WHERE m.pending=1 AND m.retry_at<=?
      AND NOT EXISTS(SELECT 1 FROM tasks t JOIN versions v ON v.id=t.version_id JOIN accounts a ON a.id=t.account
        WHERE v.local=m.digest AND (a.removed_handle IS NULL OR a.last_removed>?)
          AND (t.state IN ('sending','processing','unknown')
          OR (t.state='scheduled' AND t.due<=?))) LIMIT 12`,now,now-downloadLifetimeSeconds*1000,now+60000);
    for(const row of candidates){
      try{
        const grant=await grantForMedia();
        reserveCleanup(store);
        await request(grant,'release',row.digest,row.proof);
        store.run('UPDATE r2_media SET pending=0,verified=0,retry_at=0 WHERE digest=?',row.digest);
      }
      catch{store.run('UPDATE r2_media SET retry_at=? WHERE digest=?',now+300000,row.digest)}
    }
  }
  return {stage,sweep};
}
