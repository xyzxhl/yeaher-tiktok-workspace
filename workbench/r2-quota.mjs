import {randomBytes} from 'node:crypto';

// Decimal GB match Cloudflare's units. Counts are conservative reservations made
// before contacting storage, including multipart overhead and an abort on failure.
export const limits = Object.freeze({activeBytes:4_000_000_000, uploadBytes:4_000_000_000,
  operations:50_000, cleanup:5_000});
const dayMs=86_400_000;
const blocked=reason=>new Error('视频托管已达'+reason+'上限，本条暂缓发布。原片已保留，额度恢复后自动重试。');

function reserveDaily(store,{bytes=0,operations=0,cleanup=0}){
  const day=Math.floor(store.clock()/dayMs);
  const used=store.one('SELECT COALESCE(SUM(bytes),0) bytes,COALESCE(SUM(operations),0) operations,COALESCE(SUM(cleanup),0) cleanup FROM r2_quota_daily WHERE day>=?',day-30);
  if(used.bytes+bytes>limits.uploadBytes)throw blocked('上传量');
  if(used.operations+operations>limits.operations)throw blocked('请求次数');
  if(used.cleanup+cleanup>limits.cleanup)throw blocked('清理请求');
  store.run('DELETE FROM r2_quota_daily WHERE day<?',day-30);
  store.run(`INSERT INTO r2_quota_daily(day,bytes,operations,cleanup) VALUES(?,?,?,?)
    ON CONFLICT(day) DO UPDATE SET bytes=bytes+excluded.bytes,operations=operations+excluded.operations,cleanup=cleanup+excluded.cleanup`,day,bytes,operations,cleanup);
}

export function reserveStage(store,digest,size,partBytes,maxVideoBytes){
  return store.tx(()=>{
    const row=store.one('SELECT * FROM r2_media WHERE digest=?',digest);
    if(row?.pending && row.verified){
      reserveDaily(store,{operations:2});
      return {proof:row.proof,reuse:true};
    }
    // Older databases didn't track sizes. Reserve the largest permitted file for those rows.
    const active=store.one('SELECT COALESCE(SUM(COALESCE(size,?)),0) total FROM r2_media WHERE pending=1 AND digest!=?',maxVideoBytes,digest);
    if(active.total+size>limits.activeBytes)throw blocked('暂存空间');
    reserveDaily(store,{bytes:size,operations:Math.ceil(size/partBytes)+8});
    const proof=row?.proof||randomBytes(32).toString('hex');
    store.run(`INSERT INTO r2_media(digest,proof,pending,size) VALUES(?,?,1,?)
      ON CONFLICT(digest) DO UPDATE SET pending=1,size=excluded.size,retry_at=0`,digest,proof,size);
    return {proof,reuse:false};
  });
}

export function reserveCleanup(store){
  // A full upload budget must still allow removal of staged objects.
  store.tx(()=>reserveDaily(store,{cleanup:2}));
}
