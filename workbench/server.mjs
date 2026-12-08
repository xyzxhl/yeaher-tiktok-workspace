import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {open, mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {basename,join,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {openStore,fail,required,mediaUrl} from './store.mjs';
import {engine} from './engine.mjs';
import {report,postTrend} from './report.mjs';
import {seed} from './demo.mjs';
import {exchange,renew,profile,liveAdapter,simulation,listAccountVideos,readVideoMetrics} from './accounts-api.mjs';
import {accountLink} from './account-link.mjs';
import {canReadHistory,historyImporter,queueHistory,savedHistory,metricsCollector} from './history.mjs';
import {openLoginWindow} from './login-window.mjs';
import {seal,unseal} from './vault.mjs';
import {hostedUrl,maxVideoBytes,r2Media} from './r2-media.mjs';
import {runtime} from './runtime.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
if(process.platform==='darwin')process.umask(0o077);
const {channel,version,stable,port,root,identity}=runtime(resolve(here,'..'));
const host='127.0.0.1:'+port,origin='http://'+host;
// Reserve the port before touching the databases or recovering in-flight tasks.
function warmingUp(req,res){res.writeHead(503,{'Retry-After':'1','X-Yeaher-Starting':'1'});res.end()}
const server=createServer(warmingUp);
await new Promise((ready,reject)=>{
  server.once('error',reject);
  server.listen({port,host:'127.0.0.1',exclusive:true},()=>{server.off('error',reject);ready()});
});
const mediaDir=join(root,'media');
await mkdir(mediaDir,{recursive:true});
if(stable){
  // A second port must not start another scheduler against the same operational data.
  // SQLite releases this filesystem lock even if Windows terminates the process.
  const lock=new DatabaseSync(join(root,'.instance.sqlite'));
  try{lock.exec('BEGIN EXCLUSIVE')}
  catch(err){
    if(err.errcode!==5)throw err;
    console.error('另一个工作台正在使用这个数据目录。');process.exit(5);
  }
  process.once('exit',()=>lock.close());
}
if(!stable)await writeFile(join(root,'.yeaher-development'),'development\n');
const live=stable?openStore(join(root,'live.sqlite'),'live'):null,demo=openStore(join(root,'demo.sqlite'),'demo');
const spaces={live,demo};
seed(demo);
let cachedSecret=stable&&!live.config('secret')?process.env.TIKTOK_APP_SECRET||'':'';
async function secret(){if(!cachedSecret&&live.config('secret'))cachedSecret=await unseal(live.config('secret'));return cachedSecret}
const refreshes=new Map();
async function credential(id, {history=false}={}){
  const a=live.one('SELECT * FROM accounts WHERE id=?',id);
  if(a?.removed_handle)fail('账号已移除，请重新添加');
  if(!a?.credential)fail('请重新授权该 TikTok 账号');
  if(history){
    const scopes=a.scopes.split(',');
    if(!canReadHistory(scopes))fail('请重新授权并开启读取公开视频和数据分析权限');
  }else if(!a.access)fail('请重新授权该 TikTok 账号');
  const saved=await unseal(a.credential);
  if(!live.one('SELECT id FROM accounts WHERE id=? AND removed_handle IS NULL AND last_removed=?',id,a.last_removed))fail('账号连接已变更');
  if(!a.expiry||a.expiry>Date.now()+120000)return saved.access_token;
  if(!refreshes.has(id)){
    const pending=(async()=>{
      const next=await renew(await secret(),saved.refresh_token);
      if(!next.access_token || (next.open_id&&next.open_id!==id))fail('续期结果无效，请重新授权');
      const encrypted=await seal({...saved,...next,refresh_token:next.refresh_token||saved.refresh_token});
      const ok=live.run('UPDATE accounts SET credential=?,expiry=? WHERE id=? AND credential=?',encrypted,Date.now()+Number(next.expires_in||86400)*1000,id,a.credential);
      if(!ok.changes)fail('授权已更新，请重试');
      return next.access_token;
    })().catch(e=>{if([401,403].includes(e.details?.http)||[40002,40105].includes(e.details?.code))live.run('UPDATE accounts SET access=0 WHERE id=? AND credential=?',id,a.credential);throw e}).finally(()=>refreshes.delete(id));
    refreshes.set(id,pending);
  }
  return refreshes.get(id);
}
let cachedMediaGrant=stable?process.env.YEAHER_MEDIA_UPLOAD_TOKEN||'':'';
function mediaConfigured(){return Boolean(cachedMediaGrant||live.config('media-grant'))}
async function mediaGrant(){
  if(!cachedMediaGrant&&live.config('media-grant'))cachedMediaGrant=await unseal(live.config('media-grant'));
  return cachedMediaGrant;
}
const engines={demo:engine(demo,simulation,{pollMs:1000})};
if(stable)engines.live=engine(live,{...liveAdapter(credential),...r2Media(live,mediaDir,mediaGrant)},{collectPublished:false});
const linking=stable?accountLink({store:live,exchange:async code=>exchange(await secret(),code),profile,seal}):null;
const historySync=stable?historyImporter(live,async(id,cursor)=>listAccountVideos(await credential(id,{history:true}),id,cursor)):null;
const liveMetrics=stable?metricsCollector(live,async(id,posts)=>readVideoMetrics(await credential(id,{history:true}),id,posts)):null;
if(stable)setInterval(linking.prune,60000).unref();
const callbackPath='/oauth/tiktok/accounts/callback/';
const bodyLimit=maxVideoBytes;
async function readBody(req){
  let bytes=0;const chunks=[];
  for await(const c of req){bytes+=c.length;if(bytes>2*1024*1024)fail('导入数据过大');chunks.push(c)}
  return JSON.parse(Buffer.concat(chunks).toString()||'{}');
}
async function upload(req){
  const temp=join(mediaDir,randomUUID()+'.part'),hash=createHash('sha256');let count=0,first=Buffer.alloc(0);
  try{
    const file=await open(temp,'wx');try{
      for await(const chunk of req){
        count+=chunk.length;
        if(count>bodyLimit)fail('单个视频须小于 256 MB');
        if(first.length<12)first=Buffer.concat([first,chunk.subarray(0,12-first.length)]);
        hash.update(chunk);await file.writeFile(chunk);
      }
    }finally{await file.close()}
    if(first.subarray(4,8).toString()!=='ftyp')fail('请上传 MP4 成片');
    const id=hash.digest('hex');
    try{await stat(join(mediaDir,id))}catch{await rename(temp,join(mediaDir,id))}
    return {local:id};
  }finally{await rm(temp,{force:true}).catch(()=>{})}
}
async function checkSource(v){
  if(!v.url)fail('尚未取得素材托管地址');
  const url=mediaUrl(v.url,'live');
  if(v.local&&url===hostedUrl(v.local)){
    if(!mediaConfigured())fail('视频已保存在本机，等待所有者连接 R2 素材托管');
    await stat(join(mediaDir,v.local));
    return;
  }
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(45000),headers:v.local?{}:{Range:'bytes=0-127'}});
  if(!response.ok){await response.body?.cancel();fail('TikTok 可访问的视频地址返回 '+response.status)}
  const hash=createHash('sha256');let size=0,first=Buffer.alloc(0);
  for await(const chunk of response.body){
    size+=chunk.length;if(size>bodyLimit)fail('视频超过 256 MB');
    if(first.length<12)first=Buffer.concat([first,chunk.subarray(0,12-first.length)]);
    if(!v.local&&first.length>=12)break;hash.update(chunk);
  }
  if(first.subarray(4,8).toString()!=='ftyp')fail('素材地址未返回 MP4 文件');
  if(v.local&&hash.digest('hex')!==v.local)fail('托管地址的内容与交付文件不一致');
}
function send(res,status,type,body){res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' https: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});res.end(body)}
const json=(res,value,status=200)=>send(res,status,'application/json; charset=utf-8',JSON.stringify(value));
async function fileResponse(req,res,path,type){
  const {size}=await stat(path);let start=0,end=size-1;
  if(req.headers.range){
    const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    if(!match||+match[1]>=size){res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return}
    start=+match[1];end=Math.min(size-1,match[2]?+match[2]:size-1);
    if(end<start){res.writeHead(416);res.end();return}
  }
  res.writeHead(req.headers.range?206:200,{'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':end-start+1,...(req.headers.range&&{'Content-Range':'bytes '+start+'-'+end+'/'+size}),'Cache-Control':'private, max-age=86400'});
  const stream=createReadStream(path,{start,end});res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res);
}
const staticFiles={'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],'/callback.js':['callback.js','text/javascript']};
for(const file of ['common.js','forms.js','publish.js'])staticFiles['/'+file]=[file,'text/javascript'];
staticFiles['/schedule-utils.js']=['../schedule.mjs','text/javascript'];
server.off('request',warmingUp);
server.on('request',async(req,res)=>{
  if(req.headers.host!==host)return json(res,{error:'本地地址无效'},403);
  try{
    const url=new URL(req.url,origin),path=url.pathname;
    if(req.method==='GET'&&path==='/api/health')return json(res,{app:'yeaher-operations-workspace',identity});
    if(!stable&&(path.startsWith('/api/live/')||path===callbackPath))return json(res,{error:'开发版仅支持演练空间'},403);
    if(req.method==='GET'&&path==='/'){
      const page=await readFile(join(here,'public','index.html'),'utf8');
      return send(res,200,'text/html; charset=utf-8',page.replace('<html lang="zh-CN">','<html lang="zh-CN" data-channel="'+channel+'" data-version="'+version+'">'));
    }
    if(req.method==='GET'&&staticFiles[path]){const [file,type]=staticFiles[path];return send(res,200,type+'; charset=utf-8',await readFile(join(here,'public',file)))}
    if(req.method==='GET'&&path===callbackPath)return send(res,200,'text/html; charset=utf-8',await readFile(join(here,'public','callback.html')));
    if(req.method==='GET'&&path==='/demo-media.mp4')return await fileResponse(req,res,join(here,'../testing/tiktok-black-upload-test.mp4'),'video/mp4');
    const match=/^\/api\/(live|demo)\/([a-z-]+)$/.exec(path);
    if(!match)return json(res,{error:'页面不存在'},404);
    const [,mode,action]=match,s=spaces[mode];
    if(req.method==='GET'){
      if(action==='state')return json(res,{mode,channel,version,accounts:s.accounts(),archivedAccounts:s.accounts(true).filter(a=>a.removed),versions:s.versions(),tasks:s.tasks(),configured:mode==='demo'||!!cachedSecret||!!live.config('secret'),mediaConfigured:mode==='live'&&mediaConfigured(),now:Date.now()});
      if(mode==='live'&&action==='saved-history')return json(res,savedHistory(s,required(url.searchParams.get('account'),'账号'),Number(url.searchParams.get('page')||1)));
      if(action==='report')return json(res,report(s,Object.fromEntries(url.searchParams)));
      if(action==='post-trend')return json(res,postTrend(s,required(url.searchParams.get('account'),'账号'),required(url.searchParams.get('post'),'帖子')));
      if(action==='detail'){
        const id=url.searchParams.get('id');
        return json(res,{task:id?s.tasks(id)[0]:null,events:s.all('SELECT * FROM events WHERE task=? ORDER BY id',id),snapshots:s.all('SELECT * FROM snapshots WHERE task=? ORDER BY at DESC',id)});
      }
      if(action==='media'){
        const id=url.searchParams.get('id')||'';
        if(!/^[a-f0-9]{64}$/.test(id)||!s.one('SELECT id FROM versions WHERE local=?',id))fail('文件不存在');
        return await fileResponse(req,res,join(mediaDir,id),'video/mp4');
      }
      return json(res,{error:'接口不存在'},404);
    }
    if(req.method!=='POST'||req.headers.origin!==origin)return json(res,{error:'请从本机工作台操作'},403);
    if(action==='upload')return json(res,await upload(req));
    if(!req.headers['content-type']?.startsWith('application/json'))return json(res,{error:'格式无效'},415);
    const i=await readBody(req);
    if(mode==='live'&&action==='refresh-metrics')return json(res,await liveMetrics.refresh(i.account?required(i.account,'账号'):''));
    if(mode==='live'&&action==='account-videos'){
      const id=required(i.account,'账号');
      return json(res,await listAccountVideos(await credential(id,{history:true}),id,i.cursor||''));
    }
    if(mode==='live'&&action==='import-history'){
      const id=required(i.account,'账号');
      s.tx(()=>queueHistory(s,id));
      return json(res,{ok:true});
    }
    if(action==='append'){
      const account=required(i.account,'目标账号'),local=required(i.local,'本机素材编号');
      if(!/^[0-9a-f]{64}$/.test(local))fail('上传编号无效');
      await stat(join(mediaDir,local));
      if(mode==='live')await checkSource({local,url:hostedUrl(local)});
      return json(res,s.deliver({local,filename:i.filename,title:i.title,key:i.key},account));
    }
    if(action==='deliver'){
      if(i.local){
        if(!/^[0-9a-f]{64}$/.test(i.local))fail('上传编号无效');
        await stat(join(mediaDir,i.local));
      }
      return json(res,s.deliver(i));
    }
    if(action==='review'){
      const v=s.one('SELECT * FROM versions WHERE id=?',Number(i.id));if(!v)fail('成片不存在');
      if(mode==='live'&&i.review==='approved'){
        if(v.local&&!v.url){
          const generated=hostedUrl(v.local);
          await checkSource({...v,url:generated});
          s.run("UPDATE versions SET url=? WHERE id=? AND url=''",generated,v.id);
        }else await checkSource(v);
      }
      s.review(i);return json(res,{ok:true});
    }
    if(action==='remove-account')return json(res,s.removeAccount(i));
    if(action==='rules'){s.rules(i);return json(res,{ok:true})}
    if(action==='preview')return json(res,s.preview(i.rows,i.start));
    if(action==='commit')return json(res,{batch:s.commit(i)});
    if(action==='change'){s.change(i);return json(res,{ok:true})}
    if(action==='collect'){
      if(!s.run("UPDATE tasks SET next=0 WHERE id=? AND state='published' AND EXISTS(SELECT 1 FROM accounts WHERE accounts.id=tasks.account AND removed_handle IS NULL)",i.id).changes)fail('请选择已连接账号的已发布帖子');
      return json(res,{ok:true});
    }
    if(mode==='live'&&action==='configure'){
      const value=required(i.secret,'应用密钥',512);live.setting('secret',await seal(value));cachedSecret=value;return json(res,{ok:true});
    }
    if(mode==='live'&&action==='configure-media'){
      const grant=required(i.grant,'素材托管连接密钥',256);
      if(grant.length<32)fail('连接密钥至少 32 个字符');
      live.setting('media-grant',await seal(grant));cachedMediaGrant=grant;return json(res,{ok:true});
    }
    if(mode==='live'&&action==='authorize'){
      if(port!==3000)fail('已获批回调需要工作台在 127.0.0.1:3000 运行');
      if(!await secret())fail('请先配置应用密钥');
      const flow=linking.intent(i);
      try{
        const opened=i.window==='isolated'&&await openLoginWindow(flow.url);
        if(i.window==='isolated'&&!opened)fail('未能启动 Chrome 无痕窗口。请检查 Chrome 安装，或在添加账号时选择「使用当前浏览器的 TikTok 登录」。');
        return json(res,{url:flow.url,opened});
      }catch(e){linking.abandon(flow.state);throw e}
    }
    if(mode==='live'&&action==='callback')return json(res,await linking.inspect(i));
    if(mode==='live'&&action==='confirm-account')return json(res,linking.confirm(i.ticket,i.importHistory));
    if(mode==='live'&&action==='cancel-account'){linking.cancel(i.ticket);return json(res,{ok:true})}
    return json(res,{error:'操作不存在'},404);
  }catch(e){if(!res.headersSent)json(res,{error:e.code?.startsWith('SQLITE')||e.code==='ERR_SQLITE_ERROR'?'数据冲突，请刷新后重试':(e.message||'请求失败')},400);else res.end()}
});
function startWorkers(){
  for(const e of Object.values(engines))e.recover();
  console.log('Yeaher '+(stable?'正式版':'开发演练版')+' v'+version+' '+origin);
  const tick=()=>{for(const e of Object.values(engines))e.tick().catch(()=>console.error('任务处理暂时失败，将在下一轮继续'))};
  tick();setInterval(tick,1000).unref();
  if(!stable)return;
  setInterval(()=>historySync.tick().catch(()=>console.error('历史视频导入暂时失败')),2000).unref();
  const collect=()=>liveMetrics.tick().catch(()=>console.error('指标采集暂时失败，将于稍后重试'));
  collect();setInterval(collect,2000).unref();
}
startWorkers();

