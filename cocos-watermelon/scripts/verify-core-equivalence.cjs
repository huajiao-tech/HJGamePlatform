#!/usr/bin/env node
// Compare two locally compiled cores; no clocks, network or live room mutation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index<0?undefined:args[index+1];};
if(!option('--baseline'))throw Error('Provide --baseline /absolute/path/WatermelonSimulation.js from frozen source');
const baseline=path.resolve(option('--baseline')),candidate=path.resolve(option('--candidate')||'temp/core-tests/core/WatermelonSimulation.js');
const {WatermelonSimulation:Old}=require(baseline),{WatermelonSimulation:New}=require(candidate);
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../tests/fixtures/loaded-manifold-233-drops-ced783.json')));
const rows=[];let comparisons=0,eventCount=0;
function run(name,initial,count,inputs=()=>{},restores=[]){
 let a=typeof initial==='number'?new Old(initial):Old.restore(structuredClone(initial));
 let b=typeof initial==='number'?new New(initial):New.restore(structuredClone(initial));
 let checks=0,events=0,steps=0;const digest=crypto.createHash('sha256');
 const compare=()=>{const state=a.save(),ordered=a.drainEvents();assert.deepEqual(b.save(),state,`${name}: complete state at tick ${a.ticks}`);
  assert.deepEqual(b.drainEvents(),ordered,`${name}: ordered events at tick ${a.ticks}`);
  digest.update(JSON.stringify({state,events:ordered}));checks++;events+=ordered.length;};
 const act=(method,...values)=>{assert.deepEqual(b[method](...values),a[method](...values),`${name}: ${method} result`);compare();};
 compare();
 for(let step=0;step<count;step++){
  if(restores.indexOf(step)!==-1){a=Old.restore(a.save());b=New.restore(b.save());compare();}
  inputs(a,act,step);a.step();b.step();steps++;compare();if(a.phase==='over')break;
 }
 rows.push({name,steps,comparisons:checks,orderedEvents:events,finalTick:a.ticks,finalPhase:a.phase,fullStateEventSha256:digest.digest('hex')});
 comparisons+=checks;eventCount+=events;
}
const xs=[48,536,160,424,292,104,480,216,368,76,508,244,340];
for(const seed of[0x5eed,20261022,0xc0ffee,...Array.from({length:97},(_,i)=>(Math.imul(i+1,0x9e3779b1)>>>0))]){
 let attempts=0;run(`trajectory-${seed}`,seed,1800,(a,act)=>{
  if(a.ticks%23===0)act('drop',xs[attempts++%xs.length]);
  if([240,720,1200].indexOf(a.ticks)!==-1)act('shake');
  if([420,900,1380].indexOf(a.ticks)!==-1)act('removeFruit',a.fruits[0]?.id||0,`trajectory-${seed}-${a.ticks}`);
 },[900]);
}
run('real-233-static-recovery',fixture,360,()=>{},[17]);
run('real-233-shake-recovery',fixture,432,(_a,act,step)=>{if(step===0)act('shake');},[57]);
run('real-233-hammer-recovery',fixture,120,(a,act,step)=>{if(step===0)act('removeFruit',a.fruits[0].id,'equivalence-hammer');},[17]);
const body=(id,level,x,y,patch={})=>({id,level,x,y,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0,...patch});
const state=(fruits)=>({...new Old(719).save(),ticks:120,nextId:Math.max(...fruits.map(f=>f.id))+1,fruits});
let y=0,priorRadius=0;const radii=[20,27,20,35,20,43,20],levels=[0,1,0,2,0,3,0];
const column=radii.map((radius,index)=>{y+=priorRadius+radius;priorRadius=radius;return body(index+1,levels[index],292,y);});
run('axial-column',state(column),300);
run('finite-side-spill',state([body(1,0,-45,615,{vy:-50})]),30);
run('finite-mouth-outside',state([body(1,0,-45,675,{vy:-100})]),120);
run('hammer-merge-cancel',state([body(1,0,250,20),body(2,0,289,20),body(3,5,330,170,{vy:-500,angularVelocity:.5})]),120,
 (_a,act,step)=>{if(step===0)act('removeFruit',1,'equivalence-cancel');},[17]);
const full=state(Array.from({length:6},(_,index)=>body(index+1,10,index%2?456:128,128+Math.floor(index/2)*256)));
run('full-box-shake',full,440,(_a,act,step)=>{if(step===0)act('shake');if(step===432){act('drop',NaN);act('drop',292);}},[57]);
const {makePhysicsBenchmarkFixture}=require(path.join(path.dirname(candidate),'PhysicsBenchmark.js'));
for(const n of [20,60,100,160])run(`dense-${n}`,makePhysicsBenchmarkFixture(n),180,(_a,act,step)=>{if(step===0)act('shake');},[17]);
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report={schema:1,kind:'watermelon-complete-core-equivalence',runtime:process.version,baseline,candidate,
 baselineModuleSha256:hash(baseline),candidateModuleSha256:hash(candidate),comparisons,orderedEvents:eventCount,rows,
 scope:'Strict deep equality of all declared checkpoint values and every ordered event after each action, fixed step and restore; no quantization/hash comparison shortcut. Digests are evidence labels, not the equality oracle.'};
if(option('--output'))fs.writeFileSync(option('--output'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
