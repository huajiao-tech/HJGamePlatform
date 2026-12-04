const {test}=require('node:test'),assert=require('node:assert/strict');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
const {FRUITS}=require('../temp/core-tests/core/config');
const fixture=require('./fixtures/loaded-manifold-233-drops-ced783.json');

test('a real 233-drop loaded support stays visually still over every step of six seconds',()=>{
 const sim=Sim.restore(structuredClone(fixture)),initial=sim.fruits.find(body=>body.id===165);
 const start={x:initial.x,y:initial.y,angle:initial.angle};let last=initial.angle,anglePath=0,maxMotion=0;
 for(let tick=0;tick<360;tick++){
  sim.step();sim.drainEvents();const body=sim.fruits.find(body=>body.id===165);assert.ok(body);
  anglePath+=Math.abs(Math.atan2(Math.sin(body.angle-last),Math.cos(body.angle-last)));last=body.angle;
  maxMotion=Math.max(maxMotion,Math.hypot(body.x-start.x,body.y-start.y));
 }
 assert.ok(maxMotion<.5,`the recorded pinned fruit must remain stationary, moved ${maxMotion}`);
 assert.ok(anglePath<.02,`solver support jitter must not accumulate visible spin: ${anglePath}rad`);
});

const body=(id,level,x,y,angularVelocity=0)=>({id,level,x,y,vx:0,vy:0,angle:0,angularVelocity,bornAt:0});
function loadedFixture(impulse){
 const a=body(1,0,230-Math.sqrt(55**2-50**2),20),b=body(2,1,230+Math.sqrt(62**2-43**2)+1,27);
 const c=body(3,2,230,70,.2),sim=new Sim(719);sim.ticks=120;sim.nextId=4;sim.fruits.push(a,b,c);
 for(const fruit of sim.fruits){sim.contactStartX.set(fruit.id,fruit.x);sim.contactStartY.set(fruit.id,fruit.y);}
 sim.floorLoads.set(a.id,10000);sim.floorLoads.set(b.id,10000);
 for(const[key,left,right,load]of[[1,a,c,1000],[2,b,c,impulse]]){
  const dx=right.x-left.x,dy=right.y-left.y,distance=Math.hypot(dx,dy);
  sim.contactLoads.set(key,{a:left,b:right,impulse:load,normalX:dx/distance*load,normalY:dy/distance*load});
 }
 return{sim,c};
}
test('a positive-load manifold remains a support after later solver passes separate its final poses',()=>{
 const {sim,c}=loadedFixture(1000);sim.resistStationarySupportedSpin();
 assert.ok(c.angularVelocity>0&&c.angularVelocity<.2,'the real finite load must resist spin without snapping it');
});
test('a distant zero-load proximity never becomes a phantom static support',()=>{
 const {sim,c}=loadedFixture(0);sim.resistStationarySupportedSpin();assert.equal(c.angularVelocity,.2);
});

test('loaded manifold state recovers without retaining transient contact references',()=>{
 const a=Sim.restore(structuredClone(fixture));for(let tick=0;tick<17;tick++){a.step();a.drainEvents();}
 const b=Sim.restore(a.save());for(let tick=0;tick<120;tick++){
  a.step();b.step();assert.deepEqual(b.drainEvents(),a.drainEvents());assert.deepEqual(b.save(),a.save());
 }
});
