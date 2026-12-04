const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const get=require('../../tests/simulation/load-ts.cjs')({'cc':{sys:{isNative:false}}});
const load=n=>get(path.resolve(__dirname,'../assets/scripts',n));
const {available,createCore}=require('../../tests/simulation/client-wasm.cjs');
const {AuthorityPlayback,sampleFullPoses}=load('AuthorityPlayback');
const verify=(name, body)=>test(name,{skip:!available},body);
const {SIMULATION_ID}=load('SimulationIdentity'),{validateTrajectory}=load('AuthorityState');
const version={protocol:2,physics:5,table:4,rules:1,simulationId:SIMULATION_ID};
async function trajectory(){
 const physics=await createCore(),before={versions:version,stateVersion:'1',phase:'AIM',rules:{turn:0,group0:0,group1:0,breaking:true,winner:-1,foul:0,outcome:0},balls:physics.fullPoses()};
 const shot={dx:.04,dy:1,power:.75,top:.2,side:-.1},predictor=physics.predictor,id=predictor.start(before,shot),frames=[];let batch;
 do{batch=predictor.poll(id);assert.equal(batch.error,undefined);frames.push(...batch.frames);}while(!batch.complete);
 physics.practice_shoot_rule_spin(shot.dx,shot.dy,shot.power,shot.top,shot.side,1);
 while(physics.practice_moving()){physics.practice_step();physics.practice_clear_events();}
 return {matchId:'match',operationId:'rod',turnId:'1',expectedVersion:'1',after:{...before,stateVersion:'2',balls:physics.fullPoses()},frames,duration:batch.duration,respotEight:false};
}
verify('protocol2 presentation validates exact checkpoint against quantized endpoint and rejects invalid orientation/clock',async()=>{
 const t=await trajectory();assert.equal(validateTrajectory(t,version,'match'),t);
 const bad=structuredClone(t);bad.frames[3].balls[0].rot.w=20;assert.throws(()=>validateTrajectory(bad,version,'match'),/frame/);
 const clock=structuredClone(t);clock.frames[2].tick+=1;assert.throws(()=>validateTrajectory(clock,version,'match'),/frame/);
});
verify('three playback consumers show identical full poses at identical progress and emit each physical event once',async()=>{
 const t=await trajectory(),players=Array.from({length:3},()=>new AuthorityPlayback()),outs=players.map(()=>new Float64Array(80));
 const seen=players.map(()=>[]);for(const p of players)p.attach(t.frames,t.duration,true);
 for(let time=0;time<t.duration+.04;time+=1/60){
  players.forEach((p,i)=>seen[i].push(...p.sample(time,outs[i]).map(e=>e.sequence)));
  assert.deepEqual(players[0].poses,players[1].poses);assert.deepEqual(players[1].poses,players[2].poses);
 }
 assert.deepEqual(seen[0],seen[1]);assert.equal(new Set(seen[0]).size,seen[0].length);
 players[0].sample(t.duration,outs[0]);assert.equal(players[0].sample(t.duration,outs[0]).length,0);
 const pose=sampleFullPoses(t.frames,.123)[0];assert.ok(Math.abs(Math.hypot(...Object.values(pose.rot))-1)<1e-12);
});
verify('full trajectory serialized presentation stays within room byte budget for this dense opening',async()=>{
 const t=await trajectory();assert.ok(t.frames.length<=4096);assert.ok(Buffer.byteLength(JSON.stringify(t))<12*1024*1024);
});

verify('detail anchors keep reconstructed dense opening within half-pixel and 0.1 degree of every 5ms state',async()=>{
 const t=await trajectory(),physics=await createCore();physics.practice_shoot_rule_spin(.04,1,.75,.2,-.1,1);
 let position=0,rotation=0;
 for(let tick=1;physics.practice_moving();tick++){
  physics.practice_step();physics.practice_clear_events();const actual=physics.fullPoses(),display=sampleFullPoses(t.frames,tick*.005);
  for(let i=0;i<16;i++){
   const a=actual[i],b=display[i];position=Math.max(position,Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z));
   const x=a.rot,y=b.rot,dot=Math.abs(x.x*y.x+x.y*y.y+x.z*y.z+x.w*y.w)/(Math.hypot(...Object.values(x))*Math.hypot(...Object.values(y)));
   rotation=Math.max(rotation,2*Math.acos(Math.min(1,dot))*180/Math.PI);
  }
 }
 assert.ok(position*400<=.5,`position ${position*400} design pixels`);assert.ok(rotation<=.1,`rotation ${rotation} degrees`);
});
