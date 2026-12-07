const partBytes=8*1024*1024, maxBytes=256*1024*1024;
const validDigest=value=>/^[a-f0-9]{64}$/.test(value||'');
const problem=(status,message)=>new Response(message,{status,headers:{'Cache-Control':'no-store'}});
async function proofHash(proof){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
async function validPull(request,grant){
  const url=new URL(request.url);
  const sig=url.searchParams.get('sig'),expires=url.searchParams.get('expires');
  if(!grant||!validDigest(sig)||!/^\d{10}$/.test(expires)||Number(expires)<=Date.now()/1000)return false;
  const encode=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encode.encode(grant),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,Uint8Array.from(sig.match(/../g),p=>parseInt(p,16)),encode.encode(url.pathname+'\n'+expires));
}
async function upload(request,env,action){
  if(request.method!=='POST')return problem(405,'POST required');
  if(!env.MEDIA_UPLOAD_TOKEN||env.MEDIA_UPLOAD_TOKEN.length<32||request.headers.get('Authorization')!=='Bearer '+env.MEDIA_UPLOAD_TOKEN)return problem(403,'Forbidden');
  const digest=request.headers.get('X-Media-Key'),proof=request.headers.get('X-Media-Proof');
  if(!validDigest(digest)||!validDigest(proof))return problem(400,'Invalid media identity');
  const key='videos/'+digest+'.mp4', bucket=env.MEDIA;
  if(!bucket)return problem(503,'Missing storage binding');
  if(['begin','release','complete'].includes(action)){
    const existing=await bucket.head(key);
    if(existing&&existing.customMetadata?.owner!==await proofHash(proof))return problem(403,'Ownership mismatch');
    if(action==='release'){
      if(existing)await bucket.delete(key);
      return Response.json({ok:true});
    }
    if(existing)return Response.json({exists:true});
    if(action==='begin'){
      const {size}=await request.json();
      if(!Number.isSafeInteger(size)||size<12||size>maxBytes)return problem(400,'Invalid size');
      const session=await bucket.createMultipartUpload(key,{httpMetadata:{contentType:'video/mp4'},
        customMetadata:{owner:await proofHash(proof)}});
      return Response.json({uploadId:session.uploadId});
    }
  }
  const id=request.headers.get('X-Upload-Id');
  if(!id||id.length>2048)return problem(400,'Invalid upload');
  const session=bucket.resumeMultipartUpload(key,id);
  if(action==='part'){
    const part=Number(request.headers.get('X-Part-Number')),size=Number(request.headers.get('Content-Length'));
    if(!Number.isInteger(part)||part<1||part>maxBytes/partBytes||size<1||size>partBytes)return problem(400,'Invalid part');
    const bytes=await request.arrayBuffer();
    if(bytes.byteLength!==size||(part===1&&new TextDecoder().decode(bytes.slice(4,8))!=='ftyp'))return problem(400,'Invalid MP4 part');
    return Response.json(await session.uploadPart(part,bytes));
  }
  if(action==='abort'){await session.abort();return Response.json({ok:true})}
  if(action==='complete'){
    const {parts}=await request.json();
    if(!Array.isArray(parts)||!parts.length||parts.length>maxBytes/partBytes||parts.some((p,i)=>p?.partNumber!==i+1||typeof p.etag!=='string'))return problem(400,'Invalid parts');
    await session.complete(parts);return Response.json({ok:true});
  }
  return problem(404,'Unknown operation');
}
async function readVideo(request,bucket,digest){
  if(!['HEAD','GET'].includes(request.method))return problem(405,'Read only');
  if(!bucket)return problem(503,'Missing storage binding');
  const key='videos/'+digest+'.mp4',meta=await bucket.head(key);
  if(!meta)return problem(404,'Video unavailable');
  const headers=new Headers({'Content-Type':'video/mp4','Content-Length':String(meta.size),'Accept-Ranges':'bytes',
    'ETag':meta.httpEtag,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(request.method==='HEAD')return new Response(null,{headers});
  const range=request.headers.get('Range');
  let options,status=200;
  if(range){
    const m=/^bytes=(\d*)-(\d*)$/.exec(range);
    const from=m&&(m[1]?Number(m[1]):Math.max(0,meta.size-Number(m[2])));
    const to=m&&(m[1]&&m[2]?Math.min(Number(m[2]),meta.size-1):meta.size-1);
    if(!m||(!m[1]&&!m[2])||!Number.isSafeInteger(from)||from>to||from>=meta.size)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+meta.size}});
    options={range:{offset:from,length:to-from+1}};status=206;
    headers.set('Content-Range','bytes '+from+'-'+to+'/'+meta.size);headers.set('Content-Length',String(to-from+1));
  }
  const obj=await bucket.get(key,options);
  return obj?new Response(obj.body,{status,headers}):problem(404,'Video unavailable');
}
export default {async fetch(request,env){
  const path=new URL(request.url).pathname;
  try{
    if(path.startsWith('/api/media/'))return await upload(request,env,path.slice('/api/media/'.length));
    const match=/^\/test-assets\/r2\/([a-f0-9]{64})\.mp4$/.exec(path);
    if(match){
      if(!await validPull(request,env.MEDIA_UPLOAD_TOKEN))return problem(403,'Invalid download link');
      return await readVideo(request,env.MEDIA,match[1]);
    }
    return env.ASSETS.fetch(request);
  }catch{return problem(502,'Storage request failed')}
}};
