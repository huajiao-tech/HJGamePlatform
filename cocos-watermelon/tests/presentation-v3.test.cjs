const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validPowerupState}=require('../temp/core-tests/network/Presentation');
const {BoardView}=require('../temp/core-tests/network/BoardView');

const frame=(patch={})=>({sequence:1,ticks:12,score:0,drops:0,currentLevel:0,nextLevel:1,
 canDrop:false,shakeRemaining:2,removeRemaining:3,shakeUntilTick:144,shakeProtected:true,
 pendingRemoval:null,endReason:null,comboCount:0,lastMergeTick:-181,fruits:[],events:[],...patch});

test('v3 accepts the complete long shake and rejects missing or impossible protection state',()=>{
 assert.equal(validPowerupState(frame()),true);
 for(const patch of [{shakeProtected:undefined},{pendingRemoval:undefined},{endReason:undefined},
  {shakeProtected:'yes'},{shakeUntilTick:145},{shakeUntilTick:144,shakeProtected:false}])
  assert.equal(validPowerupState(frame(patch)),false,JSON.stringify(patch));
});

test('v3 pending hammer requires its original operation and consistent timing and reserved allowance',()=>{
 const pendingRemoval={id:7,operationId:'hammer-1',startedTick:2,impactTick:50};
 const valid=frame({shakeUntilTick:0,shakeProtected:false,removeRemaining:2,pendingRemoval});
 assert.equal(validPowerupState(valid),true);
 for(const patch of [{operationId:''},{id:-1},{startedTick:13},{impactTick:51},{impactTick:12}])
  assert.equal(validPowerupState({...valid,pendingRemoval:{...pendingRemoval,...patch}}),false);
 assert.equal(validPowerupState({...valid,removeRemaining:3}),false);
});

test('terminal shake samples clear protection even when the previously scheduled motion end is in the future',()=>{
 assert.equal(validPowerupState(frame({shakeProtected:false,endReason:'left'})),true);
 assert.equal(validPowerupState(frame({endReason:'spill'})),false);
});

test('spectator playback publishes durable protection and hammer at their committed boundary and restores silently',()=>{
 const view=new BoardView(),events=[];view.onEvents=items=>events.push(...items);
 const baseline=frame({ticks:0,shakeUntilTick:0,shakeProtected:false,canDrop:true});
 const update=(frames,reset=false)=>({matchId:'m',status:'playing',frameSequence:frames.at(-1).sequence,frames,presentationReset:reset});
 view.accept(update([baseline],true));
 const pendingRemoval={id:7,operationId:'hammer-1',startedTick:6,impactTick:54};
 const start={type:'remove_start',...pendingRemoval,eventId:'start',tick:6};
 const next=frame({sequence:2,ticks:6,shakeUntilTick:0,removeRemaining:2,pendingRemoval,events:[start]});
 view.accept(update([next,frame({sequence:3,ticks:12,shakeUntilTick:0,removeRemaining:2,pendingRemoval})]));view.animate(.099);
 assert.equal(view.pendingRemoval,null);assert.equal(view.shakeProtected,false);assert.equal(events.length,0);
 view.animate(.002);assert.deepEqual(view.pendingRemoval,pendingRemoval);assert.equal(view.shakeProtected,true);
 assert.deepEqual(events,[start]);
 view.accept(update([next],true));assert.deepEqual(view.pendingRemoval,pendingRemoval);assert.equal(events.length,1);
});
