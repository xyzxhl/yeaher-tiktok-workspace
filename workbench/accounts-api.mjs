export const appId = '7715481505002225671';
export const callback = 'https://yeaher-tiktok-oauth-callback.rui-lin.workers.dev/oauth/tiktok/accounts/callback/';
export const scopes = 'video.list,video.insights,user.info.basic,user.info.username,user.info.stats,user.info.profile,user.account.type,video.publish';
export const metrics = ['video_views', 'likes', 'comments', 'shares', 'favorites'];
export function postCaption(task){
  const caption=task.caption||'';
  const existing=new Set(Array.from(caption.matchAll(/[#＃]([\p{L}\p{M}\p{N}_]+)/gu),m=>m[1].toLowerCase()));
  const tags=(task.hashtags||'').split(' ').filter(tag=>tag && !existing.has(tag.slice(1).toLowerCase()));
  return [caption,...tags].filter(Boolean).join(' ');
}
export function consentUrl(state) {
  const url = new URL('https://www.tiktok.com/v2/auth/authorize');
  url.search = new URLSearchParams({client_key:appId,response_type:'code',redirect_uri:callback,state,scope:scopes,disable_auto_auth:'1'});
  return url.href;
}
export async function api(path, {params, body, token, transport = fetch} = {}) {
  const url = new URL(path, 'https://business-api.tiktok.com/open_api/v1.3/');
  url.search = new URLSearchParams(params).toString();
  const response = await transport(url, {method:body ? 'POST' : 'GET',signal:AbortSignal.timeout(20000),redirect:'error',
    headers:{...(body && {'Content-Type':'application/json'}),...(token && {'Access-Token':token})},...(body && {body:JSON.stringify(body)})});
  const payload = JSON.parse(await response.text(), (key,value,ctx) =>
    typeof value==='number' && Number.isInteger(value) && !Number.isSafeInteger(value) ? ctx.source : value);
  if (!response.ok || payload.code!==0) {
    const details={http:response.status,code:payload.code,requestId:payload.request_id};
    const error = new Error('TikTok API 请求失败（'+ String(payload.code ?? response.status)+'）');
    error.details = details;
    throw error;
  }
  return payload.data ?? {};
}
export function exchange(secret, code) {
  return api('tt_user/oauth2/token/', {body:{grant_type:'authorization_code',auth_code:code,client_secret:secret,client_id:appId,redirect_uri:callback}});
}
export function renew(secret, refreshToken) {
  return api('tt_user/oauth2/refresh_token/', {body:{grant_type:'refresh_token',refresh_token:refreshToken,client_secret:secret,client_id:appId}});
}
export function profile(token, id) {
  return api('business/get/',{token,params:{business_id:id,fields:JSON.stringify(['username','display_name'])}});
}
export function videoStats(row) {
  const stamp = Number(row.create_time);
  const posted = stamp < 1e12 ? stamp * 1000 : stamp;
  const stats = {};
  for (const key of metrics) {
    const raw = row[key];
    const number = Number(raw);
    stats[key] = (typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '')) &&
      Number.isSafeInteger(number) && number >= 0 ? number : null;
  }
  return {...stats, posted: posted > 0 && Number.isFinite(new Date(posted).getTime()) ? posted : null,
    url: typeof row.share_url === 'string' && /^https:\/\/(?:www\.)?tiktok\.com\//i.test(row.share_url) ? row.share_url : null};
}

async function videoList(token,id,query,transport){
  const params={business_id:id,max_count:20,fields:JSON.stringify(['item_id','caption','create_time','share_url',...metrics]),...query};
  const data = await api('business/video/list/', {token, params, transport});
  const videos = data.videos ?? data.posts;
  if (!Array.isArray(videos)) throw Error('TikTok 未返回视频列表，请重试');
  const posts = videos.map(row => {
    if (!row?.item_id) throw Error('TikTok 未返回视频编号，请重试');
    return {id: String(row.item_id), caption: String(row.caption || ''), ...videoStats(row)};
  });
  return {posts,paging:data.page_info??data,at:Date.now()};
}
export async function readVideoMetrics(token,id,ids,transport=fetch){
  if(!ids.length||ids.length>20||ids.some(x=>!/^\d{1,20}$/.test(x)))throw Error('无效的视频编号');
  const {posts,at}=await videoList(token,id,{filters:JSON.stringify({video_ids:ids})},transport);
  return {posts:posts.filter(p=>ids.includes(p.id)),at};
}
export async function listAccountVideos(token, id, cursor = '', transport = fetch) {
  if (cursor && !/^\d{1,20}$/.test(cursor)) throw Error('翻页位置无效，请重新打开历史视频');
  const {posts,paging,at}=await videoList(token,id,cursor?{cursor}:{},transport);
  const more = [true, 1, '1', 'true'].includes(paging.has_more);
  const next = more ? String(paging.cursor ?? '') : null;
  if (more && (!/^\d{1,20}$/.test(next) || next === cursor)) throw Error('TikTok 未返回新的翻页位置，请刷新重试');
  return {posts,next,at};
}
export function liveAdapter(credential) {
  return {
    prepare: account => credential(account.id),
    async publish(account, task, token) {
      const data = await api('business/video/publish/',{token,body:{business_id:account.id,video_url:task.url,
        post_info:{caption:postCaption(task),is_ai_generated:Boolean(task.ai_generated),is_brand_organic:Boolean(task.brand),is_branded_content:Boolean(task.paid)}}});
      return data.share_id;
    },
    async status(account, task, token) {
      const data = await api('business/publish/status/',{token,params:{business_id:account.id,publish_id:task.share}});
      return {state:data.status,ids:data.post_ids ?? [],reason:data.fail_reason ?? data.reason};
    },
    async read(account, task, token) {
      const params={business_id:account.id,fields:JSON.stringify(['item_id','create_time',...metrics,'share_url']),
        filters:JSON.stringify({video_ids:[task.post]})};
      const data=await api('business/video/list/',{token,params});
      return (data.videos ?? data.posts ?? []).find(row=>String(row.item_id)===task.post);
    }
  };
}
export const simulation = {
  async prepare(){return null},
  async publish(account,task){return 'sim-share-'+task.id+'-'+task.attempt},
  async status(account,task){return {state:'PUBLISH_COMPLETE',ids:['sim-post-'+task.id]}},
  async read(account,task){return {item_id:task.post,create_time:Math.floor(task.due/1000),video_views:0,likes:0,comments:0,shares:0,favorites:0}},
};

