const {test}=require('node:test');
const assert=require('node:assert/strict');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
test('a moving checkpoint preserves RNG, contacts, cooldown and terminal result',()=>{
 const a=new Sim(419), run=(s,t)=>{if(t%27===0)s.drop(45+(t*31)%480);s.step();s.drainEvents();};
 for(let t=0;t<173;t++)run(a,t);
 const saved=JSON.parse(JSON.stringify(a.save())), b=Sim.restore(saved);
 saved.fruits[0].x=-999; assert.notEqual(b.fruits[0].x,-999);
 for(let t=173;t<1800;t++){run(a,t);run(b,t);assert.deepEqual(b.save(),a.save());}
});
test('corrupt or foreign checkpoints are rejected rather than silently repaired',()=>{
 const good=new Sim(9).save();
 for(const change of [{schema:1},{rulesVersion:3},{rulesVersion:99},{randomState:-1},{ticks:0.5},{currentLevel:10},{fruits:[{id:1,level:99}]}])
   assert.throws(()=>Sim.restore({...good,...change}),/checkpoint/);
});
test('checkpoint keeps an in-progress drop cooldown and an imminent side spill',()=>{
 const a=new Sim(77);a.drop(100);const b=Sim.restore(a.save());assert.equal(b.canDrop,false);
 for(let i=0;i<23;i++){a.step();b.step();assert.deepEqual(b.save(),a.save());assert.equal(b.canDrop,a.canDrop)}
 assert.equal(a.canDrop,true);assert.equal(a.drop(300),true);assert.equal(b.drop(300),true);assert.deepEqual(a.save(),b.save());
 const danger=new Sim(12);danger.ticks=120;danger.nextId=2;danger.fruits.push({id:1,level:0,x:-45,y:621,vx:7,vy:-200,angle:.3,angularVelocity:2,bornAt:0});
 const restored=Sim.restore(JSON.parse(JSON.stringify(danger.save())));danger.step();restored.step();assert.equal(danger.phase,'over');assert.deepEqual(restored.save(),danger.save());assert.deepEqual(restored.drainEvents(),danger.drainEvents());
});
