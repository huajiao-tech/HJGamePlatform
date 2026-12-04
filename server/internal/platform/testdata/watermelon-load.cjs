// Owned-fixture V2 soak using the production TS client; stdout contains only metrics.
const path=require('node:path');const {AuthRenewalWindow}=require('./watermelon-auth-window.cjs');let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>input+=v);
process.stdin.on('end',()=>run(JSON.parse(input)).catch(e=>{console.error(e.stack);process.exitCode=1}));
async function run(c){
 const {NetworkSession}=require(path.join(c.client,'network/NetworkSession'));
 const {platformNetwork}=require(path.join(c.client,'network/PlatformWire'));
 const sessions=[],ack=[],ages=[],effective=[],fruits=[],errors={},authTransitions={},starts=new Map();let measuring=false,renewals=0,renewalError=null;
 const wait=async(f,label)=>{const end=Date.now()+15000;while(!f()){if(Date.now()>end)throw Error('Timed out: '+label+' '+JSON.stringify(sessions.map(s=>({uid:s.config.userId,status:s.status,error:s.error,room:s.room?.id,ready:s.ready}))));for(const s of sessions)s.tick();await new Promise(r=>setTimeout(r,20));}};
 const command=async(s,kind,args={})=>{if(!s.command(kind,args))throw Error('Command refused: '+kind);await wait(()=>!s.busy,kind);if(s.error)throw Error('Rejected '+kind+': '+s.error+' '+JSON.stringify(s.room?.players));};
 try{
  for(const room of c.rooms){
   const pair=room.players.map(p=>{
    const profile=platformNetwork({hostContract:2,environment:'test',appId:c.appId||'10000001',mgId:'20000003',module:'watermelon',endpoint:c.endpoint,roomId:room.id,sessionId:p.id,token:p.ticket,expectedUserId:p.uid,clientId:p.clientId,generation:1});
    const storage=new Map(),s=new NetworkSession({platform:profile,server:c.endpoint.replace(/^ws/,'http').replace('/v2/ws',''),allowLoopbackHttp:true,userId:p.uid,nickname:p.uid},{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)});
    s.authRenewal=new AuthRenewalWindow();const send=s.send.bind(s);s.send=(kind,data={})=>{if(measuring&&kind==='command'&&data.command?.kind==='drop'&&!starts.has(data.command.operationId))starts.set(data.command.operationId,performance.now());const result=send(kind,data);if(kind==='auth')s.authRenewal.sent(s.authRequestId);return result;};
    const receive=s.receive.bind(s);s.receive=m=>{
     if(m.type==='authenticated')s.authRenewal.authenticated(m.requestId);
     if(measuring){
      if(m.type==='ack'&&starts.has(m.ack?.operationId)){ack.push(performance.now()-starts.get(m.ack.operationId));starts.delete(m.ack.operationId);}
      if(m.type==='error'){const target=s.authRenewal.expected(m,Date.now())?authTransitions:errors;target[m.code||'unknown']=(target[m.code||'unknown']||0)+1;if(!['temporarily_unavailable','worker_busy','worker_unavailable','recovering'].includes(m.code))starts.delete(m.requestId);}
      const v=m.type==='game_event'&&m.payload?.kind==='self_state'?m.payload.self:null;
      if(v?.status==='playing'){ages.push(v.stateAgeMs);effective.push(v.stateAgeMs+Math.max(0,Date.now()-m.serverTimeMs));fruits.push(v.checkpoint.fruits.length);}
     }
     return receive(m);
    };s.loadRefreshAt=Date.now()+(c.refreshIntervalMs||180000);sessions.push(s);return s;
   });room.sessions=pair;
   await wait(()=>pair.every(s=>s.ready&&s.room),'room authentication');
   for(const s of pair.slice(1))await command(s,'join');
   for(const s of pair)await command(s,'ready',{ready:true});
   await wait(()=>pair[0].room.players.every(p=>p.ready),'ready projection');
   await command(pair[0],'start');
   await wait(()=>pair.every(s=>s.self?.status==='playing'),'private baselines');
  }
  measuring=true;const began=Date.now(),lastDrop=new Map(),rounds=new Map();
  while(Date.now()-began<c.durationMs){
   for(const s of sessions){
    s.tick();s.authRenewal.check(Date.now());
    if(Date.now()>=s.loadRefreshAt&&!s.loadRenewing){
     s.authRenewal.begin(Date.now());s.loadRenewing=(async()=>{
      const response=await fetch(c.endpoint.replace(/^ws/,'http').replace('/v2/ws','/v2/sdk/session/refresh'),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+s.config.platform.token},body:JSON.stringify({session_id:s.config.platform.sessionId})});
      const reply=await response.json();if(!response.ok||reply.ret_code!==0||!reply.data?.ticket)throw Error('SDK refresh failed');
      s.updateTicket(reply.data.ticket);renewals++;s.loadRefreshAt=Date.now()+(c.refreshIntervalMs||Math.min(180000,Math.max(1000,reply.data.refresh_after_ms)));
     })().catch(e=>{renewalError=e;}).finally(()=>{s.loadRenewing=null;});
    }
   }
   if(renewalError)throw renewalError;
   for(const room of c.rooms){
    const [owner]=room.sessions;
    if(room.transition)continue;
    if(room.sessions.every(s=>s.room?.phase==='finished')&&room.sessions.every(s=>!s.busy)){
     room.transition=(async()=>{await command(owner,'next_round');for(const s of room.sessions)await command(s,'ready',{ready:true});await wait(()=>owner.room.players.every(p=>p.ready),'next ready');await command(owner,'start');rounds.set(room.id,(rounds.get(room.id)||0)+1);})().finally(()=>{room.transition=null;});
     continue;
    }
    for(const s of room.sessions)if(!s.busy&&s.self?.status==='playing'&&s.self.canDrop&&Date.now()-(lastDrop.get(s)||0)>=750){
     const n=s.self.checkpoint.drops;
     if(s.command('drop',{x:[60,520,180,400,292,120,460][n%7]}))lastDrop.set(s,Date.now());
    }
   }
   await new Promise(r=>setTimeout(r,20));
  }
  await Promise.all(c.rooms.map(r=>r.transition).filter(Boolean));
  await Promise.all(sessions.map(s=>s.loadRenewing).filter(Boolean));if(renewalError)throw renewalError;
  await wait(()=>sessions.every(s=>!s.authRenewal.active),'refresh reauthentication');
  await wait(()=>starts.size===0,'outstanding receipts');
  const percentile=(a,p)=>{a.sort((a,b)=>a-b);return a.length?a[Math.max(0,Math.ceil(a.length*p)-1)]:null};
  const p95=percentile(ack,.95),p99=percentile(ack,.99),age95=percentile(ages,.95),age99=percentile(ages,.99);
  const report={schema:1,kind:'watermelon-v2-owned-soak',players:sessions.length,rooms:c.rooms.length,durationMs:Date.now()-began,startedAtMs:began,endedAtMs:Date.now(),dropAcks:ack.length,ackP95Ms:p95,ackP99Ms:p99,stateAgeP95Ms:age95,stateAgeP99Ms:age99,effectiveAgeP95Ms:percentile(effective,.95),fruitCount:{samples:fruits.length,min:fruits.reduce((a,b)=>Math.min(a,b),Infinity),p50:percentile(fruits,.5),p95:percentile(fruits,.95),max:fruits[fruits.length-1]},errors,authTransitions,renewalAttempts:sessions.reduce((n,s)=>n+s.authRenewal.attempts,0),renewalAuthenticated:sessions.reduce((n,s)=>n+s.authRenewal.completed,0),unresolvedDrops:starts.size,renewals,nextRounds:[...rounds.values()].reduce((a,b)=>a+b,0),workers:c.workers,scope:c.scope||'Real loopback V2 gateway + MySQL + five mTLS Node Workers + production TS network client. No CPU quotas, rendering, TLS gateway, real billiards/gomoku, or production capacity assertion.'};
  report.latencyTargetsPassed=ack.length>0&&p95<=200&&p99<=500&&age95<=200&&age99<=500&&Object.keys(errors).length===0&&starts.size===0&&report.renewalAttempts===report.renewalAuthenticated;
  console.log(JSON.stringify(report));
 }finally{for(const s of sessions)s.dispose();}
}
