import {randomBytes} from 'node:crypto';
import {required,fail} from './store.mjs';
import {consentUrl} from './accounts-api.mjs';
import {canReadHistory,queueHistory} from './history.mjs';

const nonce=()=>randomBytes(32).toString('base64url');
const lifetime=10*60*1000;
function targetName(value){
  let raw=String(value||'').trim();
  if(/^https?:\/\//i.test(raw)){
    let url;
    try{url=new URL(raw)}catch{fail('请填写有效的 TikTok 主页链接')}
    const path=/^\/@([a-z0-9_.]+)\/?$/i.exec(url.pathname);
    if(!/^(?:www\.|m\.)?tiktok\.com$/i.test(url.hostname)||url.username||url.password||!path)fail('请填写有效的 TikTok 主页链接');
    raw=path[1];
  }
  const name=raw.replace(/^@/,'').toLowerCase();
  if(name && !/^[a-z0-9_.]{1,24}$/.test(name))fail('请填写有效的 TikTok @用户名');
  return name;
}

export function accountLink({store,exchange,profile,seal,now=Date.now}){
  const requests=new Map(), previews=new Map();
  function prune(){
    for(const map of [requests,previews])for(const [id,v] of map)if(v.until<=now())map.delete(id);
  }
  function intent({account,expected}){
    prune();
    const entry=account && store.one('SELECT id,credential FROM accounts WHERE id=? AND removed_handle IS NULL',String(account));
    if(account&&!entry)fail('原账号不存在，请刷新账号列表');
    const target=entry?'':targetName(expected);
    if(target&&store.one('SELECT id FROM accounts WHERE handle=?',target))fail('这个账号已经添加，可以从账号列表重新授权');
    const state=nonce();
    requests.set(state,{account:entry?.id||null,original:entry?.credential??null,expected:target,until:now()+lifetime});
    return {url:consentUrl(state),state};
  }
  function problem(flow,id,handle){
    if(flow.account && flow.account!==id)return 'TikTok 返回的账号与要重新授权的账号不一致';
    if(flow.expected && flow.expected!==handle.toLowerCase())return '你选择的是 @'+flow.expected+'，TikTok 返回的是 @'+handle;
    const entry=store.one('SELECT credential,removed_handle,last_removed FROM accounts WHERE id=?',id);
    if(flow.generation!==undefined && (entry?.last_removed??0)!==flow.generation)return '这个账号的连接已变更，请重新添加';
    if(!flow.account && entry && entry.removed_handle===null)return '@'+handle+' 已在账号列表中';
    if(flow.account && (!entry||entry.removed_handle!==null||entry.credential!==flow.original))return '这个账号的授权记录已变更，请从账号列表重新开始';
    if(store.one('SELECT id FROM accounts WHERE handle=? AND id!=?',handle,id))return '该用户名已绑定其他账号，请核对账号列表';
    return '';
  }
  async function inspect(data){
    prune();
    const flow=requests.get(data.state);
    requests.delete(data.state);
    if(!flow)fail('授权会话已过期或已使用，请重新选择账号');
    const retry={account:flow.account,expected:flow.expected};
    if(!data.auth_code)return {reason:'已取消 TikTok 授权',retry};
    const token=await exchange(required(data.auth_code,'授权结果',2048));
    if(!token.open_id||!token.access_token)fail('TikTok 未返回账号标识或令牌');
    const id=String(token.open_id),response=await profile(token.access_token,id),user=response.user??response;
    const handle=required(user.username,'TikTok 用户名',100).replace(/^@/,'');
    flow.generation=store.one('SELECT last_removed FROM accounts WHERE id=?',id)?.last_removed??0;
    const reason=problem(flow,id,handle);
    if(reason)return {reason,handle,retry};
    const raw=token.scope??token.scopes??'';
    const scopes=Array.isArray(raw)?raw:String(raw).split(/[\s,]+/).filter(Boolean);
    const access=['video.publish','video.insights','video.list'].every(k=>scopes.includes(k));
    const credential=await seal({access_token:token.access_token,refresh_token:token.refresh_token});
    if(flow.until<=now())fail('授权已超时，请重新选择账号');
    const ticket=nonce();
    previews.set(ticket,{flow,id,handle,credential,scopes,access,expiry:now()+Number(token.expires_in||86400)*1000,until:now()+lifetime});
    return {ticket,handle,name:String(user.display_name||''),access,canImportHistory:canReadHistory(scopes),retry};
  }
  function confirm(ticket,importHistory=false){
    prune();const p=previews.get(ticket);if(!p)fail('确认已失效，请重新选择账号');
    if(p.result){
      const entry=store.one('SELECT last_removed FROM accounts WHERE id=? AND removed_handle IS NULL',p.id);
      if(entry?.last_removed!==p.generation)fail('这个账号的连接已变更，请重新添加');
      return p.result;
    }
    const result=store.tx(()=>{
      const reason=problem(p.flow,p.id,p.handle);if(reason)fail(reason);
      const fields=[p.handle,p.scopes.join(','),p.credential,p.expiry,+p.access,p.id];
      if(p.flow.account)store.run('UPDATE accounts SET handle=?,scopes=?,credential=?,expiry=?,access=? WHERE id=?',...fields);
      else store.run(`INSERT INTO accounts(handle,scopes,credential,expiry,access,id) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET handle=excluded.handle,scopes=excluded.scopes,credential=excluded.credential,
        expiry=excluded.expiry,access=excluded.access,active=1,removed_handle=NULL WHERE accounts.removed_handle IS NOT NULL`,...fields);
      if(importHistory===true)queueHistory(store,p.id);
      return {handle:p.handle,access:p.access};
    });
    previews.set(ticket,{result,until:p.until,id:p.id,generation:p.flow.generation});return result;
  }
  return {intent,inspect,confirm,cancel:ticket=>previews.delete(ticket),abandon:state=>requests.delete(state),prune};
}

