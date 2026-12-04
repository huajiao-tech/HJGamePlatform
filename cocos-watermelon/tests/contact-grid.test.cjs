const {test}=require('node:test');
const assert=require('node:assert/strict');
const {WatermelonSimulation:Simulation}=require('../temp/core-tests/core/WatermelonSimulation');
const {makePhysicsBenchmarkFixture}=require('../temp/core-tests/core/PhysicsBenchmark');
// A brute-force candidate provider exercises the unchanged narrow phase with
// every original (i,j). It is a test oracle, never a runtime option.
function brute(state){const sim=Simulation.restore(state);sim.contactGrid={candidates:new Uint32Array(5).fill(0xffffffff),rebuild(){},query(){},update(){}};return sim;}
test('dynamic broad phase retains all narrow-phase results and ordered events across correction chains and restores',()=>{
 for(let seed=1;seed<=24;seed++)for(const n of [60,63,64,65,100,160]){
  const state=makePhysicsBenchmarkFixture(n===60||n===100||n===160?n:100);state.fruits=state.fruits.slice(0,n);state.nextId=n+1;state.drops=n;state.seed=seed;
  for(const f of state.fruits){f.x+=(seed%5-2)*3;f.y+=(f.id%3-1)*(seed%7);f.vx+=(seed%7-3)*19;}
  let a=Simulation.restore(state),b=brute(state);
  for(let tick=0;tick<24;tick++){
   if(tick===7){a=Simulation.restore(a.save());b=brute(b.save());}
   if(tick===0)assert.equal(a.shake(),b.shake());
   if(tick===12)assert.equal(a.removeFruit(a.fruits[0]?.id||0,'grid-hammer'),b.removeFruit(b.fruits[0]?.id||0,'grid-hammer'));
   a.step();b.step();assert.deepEqual(a.save(),b.save(),`state seed=${seed} N=${n} tick=${tick}`);
   assert.deepEqual(a.drainEvents(),b.drainEvents(),`ordered events seed=${seed} N=${n} tick=${tick}`);
  }
 }
});
test('large finite coordinates retain the bounded all-pair path',()=>{
 const state=makePhysicsBenchmarkFixture(60);for(const f of state.fruits)f.x+=1e10;
 const a=Simulation.restore(state),b=brute(state);a.step();b.step();
 assert.deepEqual(a.save(),b.save());assert.deepEqual(a.drainEvents(),b.drainEvents());
});
test('sparse small boards do not send clearly separated circles through the narrow phase',()=>{
 const state=makePhysicsBenchmarkFixture(20);
 state.fruits.forEach((f,i)=>Object.assign(f,{level:0,x:100+(i%4)*130,y:200+Math.floor(i/4)*130,vx:0,vy:0,angularVelocity:0}));
 const sim=Simulation.restore(state);let calls=0;const resolve=sim.solveContact;
 sim.solveContact=function(...args){calls++;return resolve.apply(this,args);};
 sim.step();assert.equal(sim.fruits.length,20);assert.equal(sim.phase,'playing');
 assert.equal(calls,0,'far-apart small-board pairs should be culled before narrow-phase dispatch');
});
