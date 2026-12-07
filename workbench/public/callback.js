const el=id=>document.getElementById(id);
const cache='yeaher-account-preview';
let preview=null,busy=false;
async function post(path,data){
  const res=await fetch('/api/live/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await res.json();if(!res.ok)throw Error(result.error);return result;
}
function show(data){
  preview=data;sessionStorage.setItem(cache,JSON.stringify(data));
  const renew=Boolean(data.retry?.account);
  el('heading').textContent=data.reason?'账号未添加':renew?'确认重新授权':'确认添加 TikTok 账号';
  el('status').textContent=data.reason||'请核对 TikTok 实际授权的账号。';
  el('identity').hidden=!data.handle;el('handle').textContent=data.handle?'@'+data.handle:'';
  el('display').textContent=data.name||'';
  el('permissions').textContent=data.ticket?(data.access?'已授予发布和读取数据权限':'授权范围不完整，连接后仍需补齐权限'):'';
  el('confirm').textContent=renew?'确认更新授权':'确认添加';
  const offer=Boolean(data.ticket)&&!renew;
  el('historyChoice').hidden=el('historyHelp').hidden=!offer;
  el('importHistory').disabled=!data.canImportHistory;
  el('importHistory').checked=offer&&Boolean(data.canImportHistory&&data.importHistory);
  el('historyHelp').textContent=data.canImportHistory?'读取以前发布的公开视频及播放、点赞、评论、分享。也可稍后在账号页补充导入。':'补齐读取视频和数据分析权限后，可在账号页补充导入。';
  el('confirm').hidden=!data.ticket;el('switch').hidden=!data.retry;
}
function clear(){preview=null;sessionStorage.removeItem(cache)}
el('importHistory').onchange=()=>{
  if(preview){preview.importHistory=el('importHistory').checked;sessionStorage.setItem(cache,JSON.stringify(preview))}
};
async function run(fn){
  if(busy)return;busy=true;el('confirm').disabled=el('switch').disabled=true;el('error').textContent='';
  try{await fn()}catch(e){el('error').textContent=e.message}
  finally{busy=false;el('confirm').disabled=el('switch').disabled=false}
}
el('confirm').onclick=()=>run(async()=>{
  if(!preview?.ticket)return;
  await post('confirm-account',{ticket:preview.ticket,importHistory:el('importHistory').checked});clear();location.replace('/?mode=live#accounts');
});
el('switch').onclick=()=>run(async()=>{
  if(!preview?.retry)return;
  const {retry,ticket}=preview;
  if(ticket)await post('cancel-account',{ticket});
  show({retry,reason:'请选择要登录的 TikTok 账号。'});
  const result=await post('authorize',{...retry,window:'isolated'});
  if(!result.opened)throw Error('未能启动 Chrome 无痕窗口。请返回账号列表重新选择登录方式。');
  clear();location.replace('/?mode=live#accounts');
});
el('leave').onclick=async event=>{
  event.preventDefault();if(busy)return;
  await run(async()=>{if(preview?.ticket)await post('cancel-account',{ticket:preview.ticket});clear();location.replace('/?mode=live#accounts')});
};
(async()=>{
  const q=new URLSearchParams(location.hash.slice(1));history.replaceState(null,'',location.pathname);
  try{
    if(q.size){clear();show(await post('callback',Object.fromEntries(q)))}
    else if(sessionStorage.getItem(cache))show(JSON.parse(sessionStorage.getItem(cache)));
    else el('status').textContent='请从工作台的「添加账号」开始。';
  }catch(e){clear();el('status').textContent=e.message}
})();

