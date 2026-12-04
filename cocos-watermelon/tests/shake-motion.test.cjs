const {test}=require('node:test'),assert=require('node:assert/strict');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
const {FRUITS,POWERUPS,WORLD}=require('../temp/core-tests/core/config');
const body=(id,level,x,y)=>({id,level,x,y,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0});
function fixture(fruits){const sim=new Sim(719);sim.ticks=120;sim.nextId=fruits.length+1;sim.fruits.push(...fruits);return sim;}
test('two complete long-pulse shake cycles visibly rearrange landed fruit without changing acceleration',()=>{
 assert.equal(POWERUPS.shakeDirectionTicks,12);assert.equal(POWERUPS.shakeAcceleration,2800);
 assert.equal(POWERUPS.shakeActiveTicks/(4*POWERUPS.shakeDirectionTicks),2);
 const sim=fixture([[0,100],[2,292],[4,480]].map(([level,x],index)=>body(index+1,level,x,FRUITS[level].radius)));
 const starts=new Map(sim.fruits.map(fruit=>[fruit.id,fruit.x]));assert.equal(sim.shake(),true);let motion=0,peakX=0;
 for(let tick=0;tick<POWERUPS.shakeTicks;tick++){
  assert.equal(sim.drop(292),false);sim.step();sim.drainEvents();
  for(const fruit of sim.fruits){motion=Math.max(motion,Math.abs(fruit.x-starts.get(fruit.id)));peakX=Math.max(peakX,Math.abs(fruit.vx));
   assert.ok(fruit.x>=FRUITS[fruit.level].radius-.03&&fruit.x<=WORLD.width-FRUITS[fruit.level].radius+.03);}
 }
 assert.ok(motion>=70,`ordinary box shake must exceed the old 57px stroke, measured ${motion}`);
 assert.ok(peakX<1600);assert.equal(sim.phase,'playing');assert.equal(sim.shakeProtected,true);
});
test('a full box with real fruit above its mouth remains contained throughout shake and settling',()=>{
 const sim=fixture(Array.from({length:6},(_,index)=>body(index+1,10,index%2?456:128,128+Math.floor(index/2)*256)));
 assert.ok(sim.fruits.some(fruit=>fruit.y>WORLD.rimY));assert.equal(sim.shake(),true);
 for(let tick=0;tick<432;tick++){sim.step();sim.drainEvents();assert.equal(sim.phase,'playing');
  assert.ok(sim.fruits.every(fruit=>fruit.x>=128-.03&&fruit.x<=456+.03));}
 assert.equal(sim.shakeProtected,true);assert.equal(sim.drop(NaN),false);assert.equal(sim.shakeProtected,true);
 assert.equal(sim.drop(292),true);assert.equal(sim.shakeProtected,false);
});
test('the longer-pulse shake restores the same future state and events mid-cycle',()=>{
 const a=fixture([[0,100],[2,292],[4,480]].map(([level,x],index)=>body(index+1,level,x,FRUITS[level].radius)));
 a.shake();a.drainEvents();for(let tick=0;tick<57;tick++){a.step();a.drainEvents();}const b=Sim.restore(a.save());
 for(let tick=0;tick<300;tick++){a.step();b.step();assert.deepEqual(b.drainEvents(),a.drainEvents());assert.deepEqual(b.save(),a.save());}
 assert.equal(a.shakeRemaining,2);assert.equal(a.shakeProtected,true);
});
