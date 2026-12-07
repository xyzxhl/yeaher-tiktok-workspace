const formats=new Map();
export function localParts(time,zone) {
  if (!formats.has(zone)) formats.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));
  const p=Object.fromEntries(formats.get(zone).formatToParts(time).map(x=>[x.type,x.value]));
  return {date:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute};
}
export function addDay(date,n) { return new Date(Date.parse(date+'T12:00Z')+n*86400000).toISOString().slice(0,10); }
export function wallTimes(date,time,zone) {
  const wall=Date.parse(date+'T'+time+'Z');
  const offsets=new Set();
  for(const probe of [wall-86400000,wall,wall+86400000]){
    const parts=localParts(probe,zone);
    offsets.add(Date.parse(parts.date+'T'+parts.time+'Z')-probe);
  }
  return [...offsets].map(offset=>wall-offset).filter(t=>{const p=localParts(t,zone);return p.date===date&&p.time===time}).sort((a,b)=>a-b);
}
export function matchHandle(filename, accounts, project) {
  const tags=filename.replace(/\.[^.]+$/,'').split('__').filter(s=>s.startsWith('@'));
  if(tags.length!==1) return '';
  return accounts.find(a=>a.active && a.project===project && a.handle.toLowerCase()===tags[0].slice(1).toLowerCase())?.id ?? '';
}
export function nextSlot(account, occupied, start, now, includeBooked=false) {
  const first=localParts(now,account.zone).date;
  let date=start && start>first ? start : first;
  const counts=new Map(),times=new Set(occupied.map(t=>Math.floor(t/60000)*60000));
  for(const t of occupied){const d=localParts(t,account.zone).date;counts.set(d,(counts.get(d)??0)+1)}
  for(let i=0;i<370;i++,date=addDay(date,1)){
    if(!account.days.split(',').includes(String(new Date(date+'T12:00Z').getUTCDay())))continue;
    const full=(counts.get(date)??0)>=account.cap;
    if(full&&!includeBooked)continue;
    for(const slot of account.slots.split(',')){
      const candidates=wallTimes(date,slot,account.zone);
      if(candidates.length!==1 || candidates[0]<=now)continue;
      const booked=times.has(candidates[0]);
      if(booked?includeBooked:!full)return candidates[0];
    }
  }
  throw new Error('未来一年没有可用时段');
}

export function accountSchedule(account,tasks,now){
  const reserved=tasks.filter(t=>t.account===account.id && t.state!=='cancelled');
  const pending=reserved.filter(t=>t.state==='scheduled');
  const through=pending.reduce((last,t)=>Math.max(last,t.due),0);
  let due=null;
  if(account.active && account.access){
    try{due=nextSlot(account,reserved.map(t=>t.due),'',now,true)}catch{ /* No eligible slot in the planning horizon. */ }
  }
  const booking=due && reserved.find(t=>Math.floor(t.due/60000)===Math.floor(due/60000));
  return {due,missing:Boolean(due&&!booking),booking:booking?.state,count:pending.length,through};
}

