const {test}=require('node:test');
const assert=require('node:assert/strict');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
const {FRUITS,PHYSICS,POWERUPS,RULES_VERSION,WORLD}=require('../temp/core-tests/core/config');
const step=(sim,count)=>{for(let i=0;i<count;i++)sim.step();};
const body=(id,level,x=292,y=1000)=>({id,level,x,y,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0});
function fixture(...bodies){const sim=new Sim(419);sim.fruits.push(...bodies);sim.nextId=Math.max(0,...bodies.map(f=>f.id))+1;return sim;}

test('rules v5 starts each round with three of each tool and an explicit schema-3 combo baseline',()=>{
 const state=new Sim(1).save();assert.equal(RULES_VERSION,5);assert.equal(state.schema,3);
 assert.equal(state.shakeRemaining,3);assert.equal(state.removeRemaining,3);
 assert.equal(state.shakeUntilTick,0);assert.equal(state.comboCount,0);assert.equal(state.lastMergeTick,-181);
 assert.deepEqual(Sim.restore(state).save(),state);
});

test('empty, paused, finished, exhausted and malformed tool requests have no state or event side effects',()=>{
 const empty=new Sim(1),unchanged=empty.save();assert.equal(empty.shake(),false);assert.equal(empty.removeFruit(1,'empty'),false);
 assert.deepEqual(empty.save(),unchanged);assert.deepEqual(empty.drainEvents(),[]);
 for(const phase of ['paused','over']){
  const sim=fixture(body(1,0));sim.phase=phase;const before=sim.save();
  assert.equal(sim.shake(),false);assert.equal(sim.removeFruit(1,'inactive'),false);assert.deepEqual(sim.save(),before);
  assert.deepEqual(sim.drainEvents(),[]);
 }
 const sim=fixture(body(1,0)),before=sim.save();
 for(const id of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',2])assert.equal(sim.removeFruit(id,'invalid-id'),false);
 for(const operationId of [undefined,null,'','with space','x'.repeat(81),3])assert.equal(sim.removeFruit(1,operationId),false);
 assert.deepEqual(sim.save(),before);assert.deepEqual(sim.drainEvents(),[]);
 sim.removeRemaining=0;assert.equal(sim.removeFruit(1,'exhausted'),false);sim.shakeRemaining=0;assert.equal(sim.shake(),false);
});

test('shake lasts 132 steps with lift, symmetric inertial cycles and return, blocks actions and preserves RNG and substep cadence',()=>{
 const sim=fixture(body(1,0,200,4000),body(2,1,400,4000)),random=sim.save().randomState;
 const pair=sim.solveContact,merge=sim.mergeContacts;let pairs=0,merges=0;
 sim.solveContact=function(...args){pairs++;return pair.apply(this,args);};
 sim.mergeContacts=function(...args){merges++;return merge.apply(this,args);};
 assert.equal(sim.shake(),true);assert.equal(sim.shakeRemaining,2);assert.equal(sim.isShaking,true);
 assert.deepEqual(sim.drainEvents(),[{type:'shake',untilTick:132}]);
 const locked=sim.save();assert.equal(sim.drop(200),false);assert.equal(sim.shake(),false);assert.equal(sim.removeFruit(1,'locked'),false);
 assert.deepEqual(sim.save(),locked);assert.deepEqual(sim.drainEvents(),[]);
 let expectedVelocity=0;const dt=WORLD.fixedStep/WORLD.substeps,retention=Math.exp(-PHYSICS.linearDamping*dt);
 for(let tick=0;tick<132;tick++){
  const activeTick=tick-POWERUPS.shakeLiftTicks,section=Math.floor(activeTick/POWERUPS.shakeDirectionTicks)%4;
  const force=activeTick>=0&&activeTick<POWERUPS.shakeActiveTicks?POWERUPS.shakeAcceleration*(section===0||section===3?1:-1):0;
  for(let sub=0;sub<WORLD.substeps;sub++)expectedVelocity=(expectedVelocity+force*dt)*retention;
  sim.step();assert.ok(Math.abs(sim.fruits[0].vx-expectedVelocity)<1e-9);
  assert.equal(sim.isShaking,tick<131);assert.equal(sim.canDrop,tick===131);
 }
 assert.equal(pairs,0,'the separated circles retain their relative distance throughout the common shake acceleration');assert.equal(merges,132*WORLD.substeps);
 assert.equal(sim.save().randomState,random);assert.equal(sim.drops,0);assert.equal(sim.score,0);
 const velocity=sim.fruits[0].vx;sim.step();
 assert.ok(Math.abs(sim.fruits[0].vx-velocity*Math.exp(-PHYSICS.linearDamping*WORLD.fixedStep))<1e-9);
 assert.equal(sim.drop(200),true);assert.equal(sim.removeFruit(1,'after-shake'),true);
});

test('only successful shakes consume the three-round allowance and a new round replenishes it',()=>{
 const sim=fixture(body(1,10));
 for(let use=1;use<=3;use++){
  assert.equal(sim.shake(),true);assert.equal(sim.shakeRemaining,3-use);
  assert.equal(sim.shake(),false);step(sim,POWERUPS.shakeTicks);
 }
 const before=sim.save();assert.equal(sim.shake(),false);assert.deepEqual(sim.save(),before);
 assert.equal(sim.drainEvents().filter(e=>e.type==='shake').length,3);
 assert.equal(new Sim(419).shakeRemaining,3);
});

test('remove accepts every field fruit level including a watermelon, without score, sequence, RNG or cooldown changes',()=>{
 for(let level=0;level<FRUITS.length;level++){
  const sim=fixture(body(1,level,240,200));sim.score=23;sim.drops=7;sim.nextDropTick=30;
  const before=sim.save();assert.equal(sim.removeFruit(1,`level-${level}`),true);
  assert.equal(sim.fruits.length,1);assert.equal(sim.removeRemaining,2);
  assert.deepEqual(sim.drainEvents(),[{type:'remove_start',id:1,operationId:`level-${level}`,startedTick:0,impactTick:48}]);
  step(sim,48);assert.equal(sim.fruits.length,0);
  const hit=sim.drainEvents().filter(event=>event.type==='remove');assert.equal(hit.length,1);assert.equal(hit[0].level,level);
  const after=sim.save();for(const field of ['score','drops','currentLevel','nextLevel','randomState','nextDropTick'])assert.equal(after[field],before[field]);
  assert.equal(sim.removeFruit(1,'repeat'),false);assert.equal(sim.removeRemaining,2);
 }
 const sim=fixture(body(1,0,60,3000),body(2,1,180,3000),body(3,2,320,3000),body(4,3,480,3000));
 for(const id of [1,2,3]){assert.equal(sim.removeFruit(id,`use-${id}`),true);step(sim,48);}
 assert.equal(sim.removeFruit(4,'exhausted'),false);assert.equal(sim.removeRemaining,0);assert.equal(sim.fruits[0].id,4);
});

test('removing a supporting fruit allows ordinary gravity and subsequent merges without awarding tool points',()=>{
 const sim=fixture(body(1,10,292,128),body(2,0,280,276),body(3,0,130,20));
 assert.equal(sim.removeFruit(1,'support'),true);assert.equal(sim.score,0);assert.equal(sim.fruits.length,3);
 sim.drainEvents();step(sim,47);assert.equal(sim.score,0);assert.equal(sim.fruits.length,3);step(sim,133);
 assert.equal(sim.score,1);assert.equal(sim.fruits.length,1);assert.equal(sim.fruits[0].level,1);
 assert.equal(sim.drainEvents().filter(event=>event.type==='merge').length,1);
});

test('same-tick merges count individually and combo announcements start at three with no additional points',()=>{
 const fruits=[];for(let pair=0;pair<7;pair++)fruits.push(body(2*pair+1,0,250,100+pair*100),body(2*pair+2,0,289,100+pair*100));
 const sim=fixture(...fruits);sim.ticks=6;sim.step();const events=sim.drainEvents();
 assert.equal(events.filter(e=>e.type==='merge').length,7);assert.equal(sim.score,7);
 assert.equal(sim.comboCount,7);assert.equal(sim.lastMergeTick,7);
 assert.deepEqual(events.filter(e=>e.type==='combo').map(e=>e.count),[3,4,5,6,7]);
 for(let i=0;i<events.length;i++)if(events[i].type==='combo'){
  assert.equal(events[i-1].type,'merge');assert.equal(events[i].x,events[i-1].x);assert.equal(events[i].y,events[i-1].y);
 }
 assert.deepEqual(Sim.restore(sim.save()).save(),sim.save());
});

test('a gap of 59 ticks continues combo while 60 resets it, including after checkpoint restoration',()=>{
 let sim=new Sim(73);
 const mergeAt=tick=>{
  sim.ticks=tick-1;sim.fruits.splice(0,sim.fruits.length,
   {...body(sim.nextId++,0,250,100),bornAt:-10},{...body(sim.nextId++,0,289,100),bornAt:-10});
  sim.step();return sim.drainEvents();
 };
 assert.equal(mergeAt(1).filter(e=>e.type==='combo').length,0);assert.equal(sim.comboCount,1);
 mergeAt(60);assert.equal(sim.comboCount,2);sim=Sim.restore(sim.save());
 assert.deepEqual(mergeAt(119).filter(e=>e.type==='combo').map(e=>e.count),[3]);
 assert.equal(mergeAt(179).filter(e=>e.type==='combo').length,0);assert.equal(sim.comboCount,1);
 assert.equal(sim.score,4);assert.equal(sim.lastMergeTick,179);
});

test('a moving shake checkpoint resumes identical forces, future inputs, RNG and combo events for the whole trace',()=>{
 const a=fixture(body(1,0,250,400),body(2,0,289,400));a.ticks=6;
 a.step();a.drainEvents();assert.equal(a.comboCount,1);assert.equal(a.shake(),true);
 step(a,19);a.drainEvents();const saved=JSON.parse(JSON.stringify(a.save())),b=Sim.restore(saved);
 assert.equal(a.isShaking,true);assert.equal(b.isShaking,true);assert.equal(a.shakeUntilTick-a.ticks,113);
 let acceptedRemoves=0;const run=(sim,tick)=>{
  if(tick%27===0)sim.drop(50+(tick*31)%480);
  if(tick===120||tick===300)sim.shake();
  if(tick===450||tick===650)if(sim.removeFruit(sim.fruits[0]?.id??0,`trace-${tick}`))acceptedRemoves++;
  sim.step();return sim.drainEvents();
 };
 for(let tick=0;tick<1200;tick++){
  assert.deepEqual(run(b,tick),run(a,tick));assert.deepEqual(b.save(),a.save());
 }
 assert.ok(a.drops>10);assert.equal(a.shakeRemaining,0);assert.ok(acceptedRemoves>=2);assert.ok(a.removeRemaining<=2);
});

test('schema-3 restore rejects missing, fractional, out-of-range and internally inconsistent tool/combo fields',()=>{
 const good=new Sim(73).save();
 for(const field of ['shakeRemaining','removeRemaining','shakeUntilTick','comboCount','lastMergeTick']){
  for(const value of [undefined,NaN,Infinity,'1',.5])assert.throws(()=>Sim.restore({...good,[field]:value}),/checkpoint/);
 }
 for(const patch of [{shakeRemaining:-1},{shakeRemaining:4},{removeRemaining:-1},{removeRemaining:4},
  {shakeUntilTick:-1},{shakeUntilTick:0,shakeRemaining:2},{shakeUntilTick:49,shakeRemaining:2},{shakeUntilTick:48},
  {shakeUntilTick:1,shakeRemaining:2},{comboCount:-1},{lastMergeTick:-182},
  {comboCount:0,lastMergeTick:0},{comboCount:1,lastMergeTick:-1},{comboCount:1,lastMergeTick:1},{ticks:60,comboCount:1,lastMergeTick:0},
  {phase:'over',comboCount:1,lastMergeTick:0}]){
  assert.throws(()=>Sim.restore({...good,...patch}),/checkpoint/);
 }
 const sim=fixture(body(1,0));sim.shake();step(sim,20);const active=sim.save();
 assert.deepEqual(Sim.restore(active).save(),active);step(sim,112);
 assert.deepEqual(Sim.restore(sim.save()).save(),sim.save());
});
