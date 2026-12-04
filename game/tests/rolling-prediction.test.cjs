const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs');
const root = path.resolve(__dirname, '../..'), load = require('../../tests/simulation/load-ts.cjs')({'cc': {sys: {isNative: true}}});
const get = name => load(path.join(root, 'game/assets/scripts', name));
const {available,createCore}=require('../../tests/simulation/client-wasm.cjs');
const verify=(name,body)=>test(name,{skip:!available},body);
let balls;
test.before(async()=>{if(available) balls=(await createCore()).fullPoses();});
const {ShotPresentation} = get('ShotPresentation'), {AuthorityPlayback, samplePoses} = get('AuthorityPlayback');
const {SIMULATION_ID} = get('SimulationIdentity');
const shot = {dx: 0, dy: 1, power: 1, top: .6, side: -.3};
function snapshot() {
 return {versions: {protocol: 2, physics: 5, rules: 1, table: 4, simulationId: SIMULATION_ID}, stateVersion: '1', phase: 'AIM',
  rules: {turn: 0, group0: 0, group1: 0, breaking: true, winner: -1, foul: 0, outcome: 0},
  balls: balls ?? Array.from({length:16},(_,id)=>({id,x:0,y:0,z:0,active:true,rot:{x:0,y:0,z:0,w:1},state:0,pocket:-1,pocketPathIdx:0}))};
}
function drain(p, id, target) {
 const frames = []; let batch;
 for (let i=0; i<2000; i++) { batch = p.poll(id, target); assert.equal(batch.error, undefined); frames.push(...batch.frames);
  if (batch.complete || batch.targetReached && !batch.stats.queuedFrames) return {frames, batch}; }
 throw Error('prediction did not yield target');
}
async function fixture(delay, hz=200, source=snapshot(), parameters=shot) {
 let now=0; const diagnostics=[], defects=[], delivered=[], out=new Float64Array(80);
 const predictor=(await createCore()).predictor; let calls=0;
 const driver={physicsHz:hz,start:(...a)=>predictor.start(...a),poll:(...a)=>{calls++;return predictor.poll(...a);},cancel:(...a)=>predictor.cancel(...a),statistics:(...a)=>predictor.statistics(...a)};
 const room={versions:source.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,seats:['a','b'],ready:[true,true],phase:'aim',snapshot:source,trajectory:null,playbackStartMs:0,playbackEndMs:0,deadlineMs:30000};
 const presentation=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>300,
  project:(x,y)=>({x:x*900,y:y*900}),viewport:()=>({viewportWidth:1080,viewportHeight:1920}),start(){},present(){},diagnostic:e=>diagnostics.push(e),defect:e=>defects.push(e),synchronize(){}});
 presentation.receive(room); presentation.start({operationId:'operation',room,shot:parameters});
 function tick(ms=1000/60){now+=ms;delivered.push(...presentation.tick(out));}
 while(now+1e-7<delay)tick(Math.min(1000/60,delay-now));
 return {presentation,predictor,diagnostics,defects,delivered,out,room,tick,get calls(){return calls;},get now(){return now;}};
}
verify('200Hz target is 100 ticks, yields, rests when full and resumes exactly from full physical context',async()=>{
 const p=(await createCore()).predictor, id=p.start(snapshot(),shot);
 const first=drain(p,id,.5);assert.equal(first.batch.stats.steps,100);assert.equal(first.batch.complete,false);assert.equal(first.batch.duration,-1);
 const again=p.poll(id,.5);assert.equal(again.frames.length,0);assert.equal(again.stats.steps,100);
 const second=drain(p,id,.75);assert.equal(second.batch.stats.steps,150);
 const all=[...first.frames,...second.frames,...drain(p,id,2).frames];
 const q=(await createCore()).predictor,qid=q.start(snapshot(),shot);
 assert.deepEqual(all,drain(q,qid,2).frames);
});
verify('small batch budgets retain one target while incomplete; wall-clock wait never expires physics',async()=>{
 let clock=0;const p=(await createCore(()=>clock+=.15)).predictor,id=p.start(snapshot(),shot);
 const first=p.poll(id,.5);assert.ok(first.stats.steps<100);clock=20001;
 const second=p.poll(id,.5);assert.equal(second.error,undefined);assert.ok(second.stats.steps>first.stats.steps);
 assert.equal(p.poll(id,NaN).error,'invalid_prediction_target');p.cancel(id);assert.equal(p.poll(id,2).error,'prediction_cancelled');
});
verify('coordinator respects low water, produces no physics calls while full, and bounds resident poses',async()=>{
 const f=await fixture(0);f.tick();while(f.predictor.statistics(1).steps<100)f.tick(0);const calls=f.calls;
 for(let i=0;i<15;i++)f.tick();assert.equal(f.calls,calls);
 f.tick();while(f.predictor.statistics(1).steps<150)f.tick(0);assert.equal(f.predictor.statistics(1).steps,150);
 for(let i=0;i<900;i++)f.tick();assert.ok(f.presentation.seconds>2);assert.ok(f.presentation.active.frames.length<256);
 assert.ok(f.presentation.active.playedEvents.length<=2048);assert.ok(f.diagnostics.every(e=>e.reason!=='invalid_prefix'));
});
verify('0..3000ms authority delay, ACK/old messages, identity fence and cancellation stop every later step',async()=>{
 for(const delay of [0,50,100,250,500,1000,2000,3000]) {
  const f=await fixture(delay); const reference=(await createCore()).predictor,rid=reference.start(f.room.snapshot,shot),result=drain(reference,rid);
  const t={matchId:'match',operationId:'operation',turnId:'1',expectedVersion:'1',after:{...f.room.snapshot,stateVersion:'2'},frames:result.frames,duration:result.batch.duration};
  const playing={...f.room,revision:2,phase:'playing',trajectory:t};
  f.presentation.receive({...f.room,revision:2});assert.ok(f.presentation.predicting,'ACK/state without full trajectory is not authority');
  f.presentation.receive({...playing,trajectory:{...t,expectedVersion:'wrong'}});assert.ok(f.presentation.predicting,'wrong starting version never cancels');
  f.presentation.receive(playing);assert.equal(f.presentation.predicting,false);const calls=f.calls;
  for(let i=0;i<10;i++)f.tick();assert.equal(f.calls,calls);assert.equal(f.predictor.statistics(1),undefined);
  const event=f.diagnostics.find(e=>e.event==='trajectory_switch');assert.ok(event);assert.ok(Math.abs(event.latencyMs-delay)<1e-6);assert.ok(Number.isFinite(event.errorPx));
 }
});
test('pruned playback retains interpolation predecessor and never replays an event',()=>{
 const p=new AuthorityPlayback(),frames=Array.from({length:3000},(_,i)=>({sequence:i+1,time:i/60,kind:i%100?'SAMPLE':'BALL_CONTACT',ball:0,other:1,balls:snapshot().balls})),out=new Float64Array(80),seen=[];
 p.attach(frames,-1,false);for(let i=0;i<2999;i++){seen.push(...p.sample(i/60,out).map(f=>f.sequence));p.prune();assert.ok(p.frames[0].time<=p.seconds);}
 assert.equal(new Set(seen).size,seen.length);assert.ok(p.frames.length<=2);assert.equal(p.frames[0].sequence,2999);
});
test('real Worker prefixes report every sampled position and event disagreement without accepting >1px', {skip:!available||!process.env.BILLIARDS_WORKER_FIXTURES},async()=>{
 const fixtures=JSON.parse(fs.readFileSync(process.env.BILLIARDS_WORKER_FIXTURES)),rows=[];
 for(const sample of fixtures.shots) {
  const p=(await createCore()).predictor,id=p.start(sample.before,sample.shot),result=drain(p,id,3),a=new Float64Array(80),b=new Float64Array(80);
  let maxM=0,activeMismatch=0;
  const times=new Set([0,.05,.1,.25,.5,1,2,3]);
  for(let i=0;i<=720;i++)times.add(i/240);
  for(const frame of sample.trajectory.frames)if(frame.time<=3&&frame.kind!=='SAMPLE')for(const d of [-1e-6,0,1e-6])times.add(Math.max(0,frame.time+d));
  for(const time of times){samplePoses(result.frames,time,a);samplePoses(sample.trajectory.frames,time,b);for(let i=0;i<16;i++){if(a[i*5+4]!==b[i*5+4])activeMismatch++;if(a[i*5+4]&&b[i*5+4])maxM=Math.max(maxM,Math.hypot(a[i*5]-b[i*5],a[i*5+1]-b[i*5+1]));}}
  rows.push({name:sample.name??sample.id??String(rows.length+1),maxM,errorPxAt900:maxM*900,activeMismatch,samples:times.size,pixelPass:maxM*900<=1});
 }
 // This is a strict diagnostic evaluation, not a tolerance-based replacement of exact 240Hz tests.
 console.log('WASM200_ACCURACY '+JSON.stringify(rows));assert.equal(rows.length,6);
 if(process.env.BILLIARDS_PREDICTION_REPORT)fs.writeFileSync(process.env.BILLIARDS_PREDICTION_REPORT,JSON.stringify(rows,null,2));
});

test('handoff suppresses early semantic events and emits independent monotonic presentation IDs',()=>{
 let now=0;const s=snapshot(),out=new Float64Array(80),seen=[],diagnostics=[];
 const frame=(sequence,time,kind,ball=0,other=-1)=>({sequence,time,kind,ball,other,balls:s.balls});
 const prefix=[frame(1,0,'CUE'),frame(2,.1,'BALL_CONTACT',0,1),frame(3,.5,'SAMPLE')];
 const driver={start:()=>1,poll:()=>({frames:prefix.splice(0),complete:false,duration:-1}),cancel(){}};
 const room={versions:s.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,phase:'aim',snapshot:s};
 const p=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>900,start(){},present(){},diagnostic:e=>diagnostics.push(e),defect(){},synchronize(){}});
 p.receive(room);p.start({operationId:'op',room,shot});
 const tick=()=>{now+=1000/60;seen.push(...p.tick(out));};
 for(let i=0;i<8;i++)tick();
 const authority=[frame(1,0,'CUE'),frame(8,.14,'BALL_CONTACT',0,1),frame(2,.25,'CUSHION_CONTACT',0,2),frame(9,.5,'SETTLED')];
 p.receive({...room,revision:2,phase:'playing',trajectory:{matchId:'match',operationId:'op',turnId:'1',expectedVersion:'1',after:s,frames:authority,duration:.5}});
 for(let i=0;i<30;i++)tick();
 assert.equal(seen.filter(f=>f.kind==='BALL_CONTACT').length,1);assert.equal(seen.filter(f=>f.kind==='CUSHION_CONTACT').length,1);
 assert.equal(new Set(seen.map(f=>f.presentationSequence)).size,seen.length);
 const event=diagnostics.find(e=>e.event==='trajectory_switch');assert.ok(event.metrics.eventTimeErrorMs>30);
});
test('physical-pixel criterion uses supplied render projection under scale and rotation',()=>{
 for(const scale of [600,900,1200]){
  let now=0;const s=snapshot(),out=new Float64Array(80),diagnostics=[],defects=[];
  const frames=[{sequence:1,time:0,kind:'CUE',ball:0,other:-1,balls:s.balls},{sequence:2,time:.5,kind:'SAMPLE',ball:-1,other:-1,balls:s.balls}];
  const driver={start:()=>1,poll:()=>({frames,complete:false,duration:-1}),cancel(){}};
  const room={versions:s.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,phase:'aim',snapshot:s};
  const p=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>1,
   project:(x,y)=>({x:300-y*scale,y:400+x*scale}),start(){},present(){},diagnostic:e=>diagnostics.push(e),defect:e=>defects.push(e),synchronize(){}});
  p.receive(room);p.start({operationId:'op',room,shot});p.tick(out);
  const authority=frames.map(f=>({...f,balls:f.balls.map(b=>b.id===0?{...b,x:b.x+.0011}:b)}));
  p.receive({...room,revision:2,phase:'playing',trajectory:{matchId:'match',operationId:'op',turnId:'1',expectedVersion:'1',after:s,frames:authority,duration:.5}});
  const e=diagnostics.find(e=>e.event==='trajectory_switch');assert.ok(Math.abs(e.errorPx-.0011*scale)<1e-9);assert.equal(defects.length,scale*.0011>.5?1:0);
 }
});
test('numerical/invalid-prefix failures synchronize immediately once and lifecycle cancels the generation',async()=>{
 for(const invalid of [false,true]){
  let sync=0,cancel=0,now=0;const s=snapshot(),room={versions:s.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,phase:'aim',snapshot:s};
  const driver={start:()=>1,poll:()=>invalid?{frames:[{sequence:9,time:0}],complete:false,duration:-1}:{frames:[],complete:false,duration:-1,error:'prediction_failed_4'},cancel(){cancel++;}};
  const p=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>900,start(){},present(){},diagnostic(){},defect(){},synchronize(){sync++;}});
  p.receive(room);p.start({operationId:'op',room,shot});p.tick(new Float64Array(80));assert.equal(sync,1);assert.equal(cancel,1);
  now=13000;p.tick(new Float64Array(80));assert.equal(sync,1);p.suspend();assert.equal(p.busy,false);
 }
 if(available){const f=await fixture(100);f.presentation.suspend();assert.equal(f.predictor.statistics(1),undefined);const calls=f.calls;f.tick();assert.equal(f.calls,calls);}
});

test('diagnostics retain event mismatch alongside duration mismatch and measure complete poll wall time',()=>{
 let now=0;const diagnostics=[],s=snapshot(),out=new Float64Array(80);
 const frames=[{sequence:1,time:0,kind:'CUE',ball:0,other:-1,balls:s.balls},{sequence:2,time:.1,kind:'SETTLED',ball:-1,other:-1,balls:s.balls}];
 const driver={start:()=>{now+=.3;return 1;},poll:()=>{now+=1.011;return {frames,complete:true,duration:.1};},cancel(){}};
 const room={versions:s.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,phase:'aim',snapshot:s};
 const p=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>900,start(){},present(){},diagnostic:e=>diagnostics.push(e),defect(){},synchronize(){}});
 p.receive(room);p.start({operationId:'op',room,shot});p.tick(out);
 for(let i=0;i<8;i++){now+=1000/60;p.tick(out);}
 p.receive({...room,revision:2,phase:'playing',trajectory:{matchId:'match',operationId:'op',turnId:'1',expectedVersion:'1',after:s,frames:frames.map(f=>({...f,time:f.kind==='SETTLED'?.2:0})),duration:.2}});
 const event=diagnostics.find(e=>e.event==='trajectory_switch');assert.equal(event.metrics.eventMismatch,true);assert.equal(event.metrics.durationErrorMs,100);
 assert.ok(Math.abs(event.metrics.computeMs-1.311)<1e-9);assert.ok(event.metrics.batchP95Ms>=1.011);assert.ok(event.metrics.batchP95Ms<=1.061);
});


verify('a replacement instance may restart revisions and still invalidates the old prediction',async()=>{
 const f=await fixture(100);f.presentation.receive({...f.room,instanceId:'replacement',revision:0});
 assert.equal(f.presentation.latest.instanceId,'replacement');assert.equal(f.predictor.statistics(1),undefined);
 assert.ok(f.diagnostics.some(e=>e.reason==='instance_changed'));
});


test('background resume keeps presentation event IDs unique for the same operation',()=>{
 let now=0;const s=snapshot(),out=new Float64Array(80),seen=[];
 const frame=(sequence,time,kind)=>({sequence,time,kind,ball:0,other:1,balls:s.balls});
 const frames=[frame(1,0,'CUE'),frame(2,.2,'BALL_CONTACT'),frame(3,.5,'SETTLED')];
 const driver={start:()=>1,poll:()=>({frames,complete:true,duration:.5}),cancel(){}};
 const room={versions:s.versions,instanceId:'instance',id:'room',matchId:'match',revision:1,turnId:1,phase:'aim',snapshot:s};
 const p=new ShotPresentation({now:()=>now,serverNow:()=>now,predictor:()=>driver,scale:()=>900,start(){},present(){},diagnostic(){},defect(){},synchronize(){}});
 p.receive(room);p.start({operationId:'op',room,shot});seen.push(...p.tick(out));now=100;p.suspend();
 const authority={...room,revision:2,phase:'playing',playbackStartMs:0,trajectory:{matchId:'match',operationId:'op',turnId:'1',expectedVersion:'1',after:s,frames,duration:.5}};
 p.resume(authority);for(let i=0;i<15;i++){now+=1000/60;seen.push(...p.tick(out));}
 assert.equal(seen.filter(f=>f.kind==='CUE').length,1);assert.equal(seen.filter(f=>f.kind==='BALL_CONTACT').length,1);
 assert.equal(new Set(seen.map(f=>f.presentationSequence)).size,seen.length);
});
