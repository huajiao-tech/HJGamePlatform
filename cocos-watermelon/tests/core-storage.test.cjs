const {test}=require('node:test'),assert=require('node:assert/strict');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
const {PHYSICS,WORLD}=require('../temp/core-tests/core/config');
const fixture=require('./fixtures/loaded-manifold-233-drops-ced783.json');

test('saveInto reuses only its owned snapshot storage and writes the complete current checkpoint',()=>{
 const sim=Sim.restore(structuredClone(fixture)),target=sim.save(),array=target.fruits,body=target.fruits[0];
 const untouched=sim.save(),recorded=structuredClone(untouched);
 for(let tick=0;tick<10;tick++){sim.step();sim.drainEvents();}
 assert.equal(sim.saveInto(target),target);assert.equal(target.fruits,array);assert.equal(target.fruits[0],body);
 assert.deepEqual(target,sim.save());assert.deepEqual(untouched,recorded);
 assert.notEqual(target.fruits,sim.fruits);assert.notEqual(target.fruits[0],sim.fruits[0]);
 target.fruits[0].x+=100;assert.notEqual(target.fruits[0].x,sim.fruits[0].x);
});

test('saveInto replaces pending metadata and truncates stale fruit when a private slot changes owner',()=>{
 const a=Sim.restore(structuredClone(fixture)),target=a.save();
 assert.equal(a.removeFruit(a.fruits[0].id,'owned-slot'),true);a.saveInto(target);
 assert.deepEqual(target.pendingRemoval,a.pendingRemoval);assert.notEqual(target.pendingRemoval,a.pendingRemoval);
 const pending=target.pendingRemoval;for(let tick=0;tick<3;tick++){a.step();a.drainEvents();}a.saveInto(target);
 assert.equal(target.pendingRemoval,pending,'a slot can reuse its private pending record');
 const b=new Sim(19);b.drop(292);b.saveInto(target);assert.equal(target.fruits.length,1);assert.equal(target.pendingRemoval,null);
 assert.deepEqual(target,b.save());b.finish('left');b.saveInto(target);assert.deepEqual(target,b.save());
});

test('save and restore preserve independent ownership after a reusable checkpoint changes',()=>{
 const a=Sim.restore(structuredClone(fixture)),target=a.save(),b=Sim.restore(target),before=b.save();
 a.shake();for(let tick=0;tick<20;tick++){a.step();a.drainEvents();}a.saveInto(target);
 assert.deepEqual(b.save(),before);assert.notDeepEqual(target,before);
 const first=a.save(),second=a.save();assert.notEqual(first,second);assert.notEqual(first.fruits,second.fruits);
 assert.notEqual(first.fruits[0],second.fruits[0]);
});

test('scratch pools are lazy and release body references after live contacts, merges and removal',()=>{
 const empty=new Sim(9);assert.equal(empty.contactPool.length,0);assert.equal(empty.wallPool.length,0);
 const sim=Sim.restore(structuredClone(fixture));sim.step();sim.drainEvents();
 const allocated=sim.contactPool.slice();assert.ok(allocated.length>0);
 sim.removeFruit(sim.fruits[0].id,'pool-removal');
 for(let tick=0;tick<60;tick++){
  sim.step();sim.drainEvents();
  assert.equal(sim.contactLoads.size,0);assert.equal(sim.contactPoolUsed,0);
  assert.ok(sim.contactPool.every(row=>row.a===null&&row.b===null));
  assert.equal(sim.mergeCreated.length,0);
 }
 for(let index=0;index<allocated.length;index++)assert.equal(sim.contactPool[index],allocated[index]);
 assert.ok(sim.contactPool.length<=160*159/2);assert.ok(sim.wallPool.length<=160);
});

test('event objects retained by a caller never change when scratch storage is reused',()=>{
 const sim=Sim.restore(structuredClone(fixture));sim.shake();const held=sim.drainEvents(),copy=structuredClone(held);
 for(let tick=0;tick<180;tick++){sim.step();held.push(...sim.drainEvents());}
 const recorded=structuredClone(held);for(let tick=0;tick<180;tick++){sim.step();sim.drainEvents();}
 assert.deepEqual(held,recorded);assert.deepEqual(held[0],copy[0]);
});

test('instant axis exclusion preserves the skin boundary and an earlier loaded manifold',()=>{
 const body=(id,level,x,y)=>({id,level,x,y,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0});
 const sim=new Sim(9),a=body(1,0,0,0),skin=2*(PHYSICS.staticContactSpeed*WORLD.fixedStep+2*PHYSICS.contactSlop)+PHYSICS.contactSlop;
 sim.solvingContacts=true;
 const boundary=body(2,1,47+skin,0);sim.resolvePair(a,boundary,1);
 assert.ok(sim.contactLoads.has(1),'strict exclusion must retain a zero-load constraint exactly on the skin');
 const loaded=sim.contactLoads.get(1);loaded.impulse=1000;loaded.normalX=1000;
 boundary.x=1000;sim.resolvePair(a,boundary,1);assert.equal(sim.contactLoads.get(1),loaded);assert.equal(loaded.impulse,1000);
 const far=body(3,1,0,1000),before=structuredClone(far);sim.resolvePair(a,far,2);
 assert.deepEqual(far,before);assert.equal(sim.contactLoads.has(2),false);
});
