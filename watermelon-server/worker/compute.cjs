'use strict';
const {WatermelonSimulation:Simulation}=require('./core/WatermelonSimulation.js');

// Pure adapter shared by RPC requests and deterministic test replay.
function* calculation(q, checkCancellation = () => {}) {
  checkCancellation();
  if(!q || typeof q!=='object' || Array.isArray(q))throw Error('invalid_request');
  if(!q.state && (!Number.isSafeInteger(q.seed)||q.seed<0||q.seed>0xffffffff))throw Error('invalid_seed');
  if(Object.prototype.hasOwnProperty.call(q,'drop'))throw Error('invalid_action');
  const sim=q.state?Simulation.restore(q.state):new Simulation(q.seed);
  if(!Number.isSafeInteger(q.untilTick)||q.untilTick<sim.ticks||q.untilTick-sim.ticks>60)throw Error('tick_budget');
  const frames=[],events=[];
  const capture=batch=>frames.push({sequence:0,ticks:sim.ticks,score:sim.score,drops:sim.drops,
   currentLevel:sim.currentLevel,nextLevel:sim.nextLevel,canDrop:sim.canDrop,shakeProtected:sim.shakeProtected,pendingRemoval:sim.pendingRemoval,endReason:sim.endReason,
   shakeRemaining:sim.shakeRemaining,removeRemaining:sim.removeRemaining,shakeUntilTick:sim.shakeUntilTick,
   comboCount:sim.comboCount,lastMergeTick:sim.lastMergeTick,
   fruits:sim.fruits.map(({id,level,x,y,angle,bornAt})=>({id,level,x,y,angle,bornAt})),
   events:batch.map(event=>({...event,eventId:'',tick:sim.ticks}))});
  if(!q.state)capture([]);
  while(sim.ticks<q.untilTick&&sim.phase==='playing'){
   checkCancellation();
   sim.step();
   const batch=sim.drainEvents();events.push(...batch);
   if(batch.length||sim.ticks%3===0||sim.ticks===q.untilTick||sim.phase!=='playing')capture(batch);
   yield;
  }
  checkCancellation();
  let accepted=true;
  if(q.action!==undefined){
   const action=q.action;
   if(!action||typeof action!=='object'||Array.isArray(action))throw Error('invalid_action');
   const keys=Object.keys(action).sort().join(',');
   if(action.kind==='drop'&&keys==='kind,x'&&Number.isFinite(action.x))accepted=sim.drop(action.x);
   else if(action.kind==='shake'&&keys==='kind')accepted=sim.shake();
   else if(action.kind==='remove_fruit'&&keys==='fruitId,kind,operationId'&&Number.isSafeInteger(action.fruitId)&&action.fruitId>0&&typeof action.operationId==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(action.operationId))accepted=sim.removeFruit(action.fruitId,action.operationId);
   else if(action.kind==='finish'&&keys==='kind,reason'&&['left','idle','disconnected'].includes(action.reason)){accepted=sim.phase==='playing';if(accepted)sim.finish(action.reason);}
   else throw Error('invalid_action');
   const batch=sim.drainEvents();events.push(...batch);
   if(accepted||batch.length)capture(batch);
  }
  return {state:sim.save(),accepted,events,frames};
}
function compute(q, checkCancellation) {
  const steps = calculation(q, checkCancellation);
  let next; do { next = steps.next(); } while (!next.done);
  return next.value;
}
async function computeAsync(q, checkCancellation) {
  const steps = calculation(q, checkCancellation);
  let next = steps.next();
  while (!next.done) {
    // Let gRPC deliver cancellation/health/shutdown between bounded fixed ticks.
    await new Promise(resolve => setImmediate(resolve));
    next = steps.next();
  }
  return next.value;
}
module.exports={compute, computeAsync};
