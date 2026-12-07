import {randomUUID} from 'node:crypto';
export function seed(s){
  if(s.config('seed'))return;
  const now=s.clock(),hour=3600000,day=24*hour;
  s.tx(()=>{
    const accounts=[['atlas','atlas.studio','产品实拍'],['dawn','dawn.daily','生活方式'],['mori','mori.notes','使用教程']];
    accounts.forEach(([id,handle,direction])=>s.run("INSERT INTO accounts(id,handle,direction,zone,cap,scopes) VALUES(?,?,?,'Asia/Shanghai',8,'video.list,video.insights,video.publish')",id,handle,direction));
    s.run('INSERT INTO batches VALUES(?,?,?,?)','B-demo','seed','seed',now-15*day);
    const titles=['通勤杯的三种用法','晨间咖啡记录','工作日收纳清单','随行杯开箱','桌面好物实测','周末咖啡角','一杯冰拿铁的做法','户外使用体验'];
    for(let i=0;i<33;i++){
      const [id,handle]=accounts[i%3],title=titles[i%titles.length],kind=['开箱','生活记录','教程'][i%3];
      const v=s.run('INSERT INTO contents(project) VALUES(?)','默认项目').lastInsertRowid;
      const ver=s.run("INSERT INTO versions(content,version,title,filename,url,local,kind,caption,review,created,delivery_key,fingerprint) VALUES(?,1,?,?,?,'',?,? ,?,?,?,?)",v,title,'@'+handle+'__'+title+'.mp4','https://media.example.invalid/demo.mp4',kind,title,i===32?'pending':'approved',now-(33-i)*hour,'demo-'+i,'seed').lastInsertRowid;
      if(i>27)continue;
      const published=i<24,due=published?now-(25-i)*day/1.8:now+(i-23)*hour*3;
      const task='T-'+randomUUID(),post=published?'sim-history-'+i:null;
      s.run('INSERT INTO tasks(id,batch,version_id,account,due,caption,brand,paid,state,attempt,share,post,posted,next,created) VALUES(?,?,?,?,?,?,0,0,?,?,?,?,?,?,?)',task,'B-demo',ver,id,Math.round(due),title,published?'published':'scheduled',+published,published?'sim-share-'+i:null,post,published?Math.round(due):null,published?now+365*day:0,Math.round(due-2*hour));
      s.run("INSERT INTO events(task,at,state,note,attempt) VALUES(?,?, 'scheduled','工作台已排期',0)",task,Math.round(due-2*hour));
      if(published){
        const plays=350+((i*617+128)%2400)+i*56;
        s.run("INSERT INTO events(task,at,state,note,attempt) VALUES(?,?,'published','演练渠道确认已发布',1)",task,Math.round(due+10000));
        for(const [delta,f] of [[hour,0.18],[day,0.76],[2*day,1]])if(due+delta<now){
          s.run('INSERT INTO snapshots(task,at,video_views,likes,comments,shares) VALUES(?,?,?,?,?,?)',task,Math.round(due+delta),Math.floor(plays*f),Math.floor(plays*f*.051),Math.floor(plays*f*.006),Math.floor(plays*f*.004));
        }
      }
    }
    s.setting('seed','1');
  });
}

