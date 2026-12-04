const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PlayerBoard}=require('../temp/core-tests/network/PlayerBoard');
const {WatermelonSimulation:Sim}=require('../temp/core-tests/core/WatermelonSimulation');
const {WORLD}=require('../temp/core-tests/core/config');
const STEP=WORLD.fixedStep;
const body=(id=1,x=120,y=600)=>({id,level:0,x,y,vx:0,vy:0,angle:0,angularVelocity:0,bornAt:0});
function stream() {
 let sequence=0,revision=0;
 const source=new Sim(73).save();source.fruits=[body()];source.nextId=2;source.drops=1;
 return (ticks,patch={},reset=false,events=[])=>{
  const cp={...structuredClone(source),ticks,...patch};
  const frame={sequence:++sequence,ticks,score:cp.score,drops:cp.drops,currentLevel:cp.currentLevel,nextLevel:cp.nextLevel,
   canDrop:cp.phase==='playing'&&ticks>=cp.nextDropTick&&!cp.pendingRemoval&&ticks>=cp.shakeUntilTick,
   shakeRemaining:cp.shakeRemaining,removeRemaining:cp.removeRemaining,shakeUntilTick:cp.shakeUntilTick,
   shakeProtected:cp.shakeProtected,pendingRemoval:cp.pendingRemoval,endReason:cp.endReason,
   comboCount:cp.comboCount,lastMergeTick:cp.lastMergeTick,fruits:cp.fruits.map(({id,level,x,y,angle,bornAt})=>({id,level,x,y,angle,bornAt})),
   events:events.map((e,i)=>({...e,eventId:`e:${sequence}:${i}`,tick:ticks}))};
  return {matchId:'match',revision:++revision,status:cp.phase==='over'?'finished':'playing',checkpoint:cp,stateAgeMs:100,
   frameSequence:sequence,frames:[frame],presentationReset:reset,canDrop:frame.canDrop,lastDropOperationId:'',lastDropTick:0};
 };
}
function fixture(){const next=stream(),view=new PlayerBoard();view.setConnected(true);view.accept(next(0,{},true));return {next,view};}
const command=id=>({kind:'drop',roomId:'room',matchId:'match',operationId:id,x:220});

test('player playback never constructs, restores, or steps a physics world, including dense boards and rapid requests',()=>{
 const {next,view}=fixture(),step=Sim.prototype.step,restore=Sim.restore;
 Sim.prototype.step=()=>{throw Error('client physics step')};Sim.restore=()=>{throw Error('client restore')};
 try{
  for(let tick=3;tick<=180;tick+=3){
   const fruits=Array.from({length:100},(_,i)=>body(i+1,20+i%12*45,20+Math.floor(i/12)*45));
   view.accept(next(tick,{fruits,nextId:101,drops:100}));
   view.animate(.05);view.submitDrop(command('op-'+tick));view.resolveDrop(command('op-'+tick),'accepted');
  }
  assert.equal(view.fruits.length,100);assert.ok(view.displayedTick>0);
 }finally{Sim.prototype.step=step;Sim.restore=restore;}
});

test('latest authority permits the next request while presentation remains buffered behind lastDropTick',()=>{
 const {next,view}=fixture();assert.equal(view.submitDrop(command('one')),true);assert.equal(view.canDrop,false);
 const accepted=next(3,{fruits:[body(),{...body(2,220,706),bornAt:.05}],nextId:3,drops:2},false,
  [{type:'drop',id:2,operationId:'one'}]);accepted.lastDropOperationId='one';accepted.lastDropTick=3;
 view.accept(accepted);view.resolveDrop(command('one'),'accepted');
 assert.equal(view.displayedTick,0);assert.equal(view.isCaughtUp,false);assert.equal(view.canDrop,true);
 assert.equal(view.submitDrop(command('two')),true);assert.equal(view.canDrop,false);
 assert.equal(view.fruits.length,1,'requests do not invent falling bodies');
});

test('a six-player-sized 52-frame batch does not lock input after the original drop is confirmed',()=>{
 const {next,view}=fixture(),diagnostics=[];view.onDiagnostic=d=>diagnostics.push(d);
 const operation=command('one');view.submitDrop(operation);
 const samples=Array.from({length:52},(_,i)=>next((i+1)*3));
 const latest={...samples.at(-1),frames:samples.flatMap(s=>s.frames),lastDropOperationId:'one',lastDropTick:3};
 view.accept(latest);
 assert.deepEqual(diagnostics,[],'legal authority frames do not force sync or cancel a gameplay gesture');
 assert.equal(view.canDrop,false,'receiving newer frames alone cannot resolve an unknown request');
 view.resolveDrop(operation,'accepted');
 assert.equal(view.canDrop,true);assert.equal(view.toolReady,true);
 assert.equal(view.displayedTick,0,'input permission is independent of delayed artwork');
 assert.equal(view.submitDrop(command('two')),true);assert.equal(view.canDrop,false);
});

test('cooldown, unknown request, disconnect, tools and terminal authority still fence input',()=>{
 const {next,view}=fixture();view.accept(next(3,{nextDropTick:23}));assert.equal(view.canDrop,false);
 assert.equal(view.toolReady,true,'drop cooldown does not prevent a tool');
 view.accept(next(24));assert.equal(view.canDrop,true);view.setConnected(false);assert.equal(view.canDrop,false);
 view.setConnected(true);view.submitDrop(command('pending'));assert.equal(view.toolReady,false);
 view.resolveDrop(command('pending'),'rejected');assert.equal(view.canDrop,true);
 view.accept(next(27,{shakeUntilTick:100,shakeProtected:true}));assert.equal(view.canDrop,false);assert.equal(view.toolReady,false);
 view.accept(next(30,{pendingRemoval:{id:1,operationId:'hammer',startedTick:30,impactTick:78},removeRemaining:2}));
 assert.equal(view.canDrop,false);assert.equal(view.toolReady,false);
 view.accept(next(33,{phase:'over',endReason:'left'}));assert.equal(view.canDrop,false);assert.equal(view.toolReady,false);
});

test('continuous authority playback is monotonic and a long render delta cannot fast-forward the falling fruit',()=>{
 const {next,view}=fixture();const list=view.fruits,fruit=list[0];let last=0;
 for(let tick=3;tick<=90;tick+=3){
  view.accept(next(tick,{fruits:[body(1,120,600-tick*2)]}));
  for(let i=0;i<3;i++){
   view.animate(STEP);assert.ok(view.displayedTick>=last);assert.ok(view.displayedTick-last<=1.05000001);
   last=view.displayedTick;assert.equal(view.fruits,list);assert.equal(view.fruits[0],fruit);
  }
 }
 const before=view.displayedTick;view.animate(1);assert.ok(view.displayedTick-before<=6.3000001);
 assert.equal(view.fruits[0].x,120,'aim and request tracking cannot bend a committed falling path');
});

test('merge score, praise, hammer and sound events share the displayed clock and are emitted once',()=>{
 const {next,view}=fixture(),seen=[];view.onEvents=events=>seen.push({events,score:view.score,ids:view.fruits.map(f=>f.id)});
 view.accept(next(3));view.accept(next(6,{score:5,fruits:[{...body(2,140,500),level:1,bornAt:.1}]},false,
  [{type:'merge',x:140,y:500,level:1,points:5},{type:'combo_prompt',count:5,effectType:'cool'}]));
 assert.equal(view.score,0);assert.equal(seen.length,0);
 for(let i=0;i<20;i++)view.animate(STEP);
 assert.equal(view.score,5);assert.deepEqual(seen[0].ids,[2]);assert.equal(seen[0].score,5);
 assert.deepEqual(seen[0].events.map(e=>e.type),['merge','combo_prompt']);
 for(let i=0;i<20;i++)view.animate(STEP);assert.equal(seen.length,1);
});

test('local drop audio is deduplicated without suppressing unrelated committed effects',()=>{
 const {next,view}=fixture(),seen=[];view.onEvents=items=>seen.push(...items);
 assert.equal(view.submitDrop(command('local')),true);assert.equal(view.submitDrop(command('local')),false);
 view.accept(next(3,{},false,[{type:'drop',id:1,operationId:'local'},{type:'impact',id:1,nx:0,ny:1,strength:.2}]));
 view.accept(next(6));for(let i=0;i<20;i++)view.animate(STEP);
 assert.deepEqual(seen.map(e=>e.type),['drop','impact']);
 assert.equal(view.shouldPlayDropSound('local'),false);assert.equal(view.shouldPlayDropSound('other'),true);
});

test('recovery and new-match baselines skip historical effects; stale callbacks cannot rewind the board',()=>{
 const {next,view}=fixture(),seen=[];view.onEvents=items=>seen.push(...items);
 view.accept(next(3));view.accept(next(6));view.animate(.05);const before=view.displayedTick;
 const stale=next(0,{},true);stale.revision=1;view.accept(stale);assert.equal(view.displayedTick,before);
 const reset=next(30,{score:7},true,[{type:'combo_prompt',count:5,effectType:'sweet'}]);view.accept(reset);
 assert.equal(view.score,7);assert.equal(view.displayedTick,30);assert.equal(seen.length,0);
 view.accept(reset);assert.equal(seen.length,0);
 const newMatch={...next(0,{score:0},true),matchId:'next'};view.accept(newMatch);
 assert.equal(view.displayedTick,0);assert.equal(view.score,0);view.accept(reset);assert.equal(view.displayedTick,0);
});

test('stream gaps disable input until a silent explicit baseline, without extrapolation or repeated recovery requests',()=>{
 const {next,view}=fixture(),diagnostics=[];view.onDiagnostic=d=>diagnostics.push(d);
 next(3);const gap=next(6);view.accept(gap);view.accept(gap);assert.equal(view.canDrop,false);
 view.animate(1);assert.equal(view.displayedTick,0);assert.equal(diagnostics.length,1);
 view.accept(next(9,{},true));assert.equal(view.canDrop,true);assert.equal(view.displayedTick,9);
});

test('tool targets are displayed authority identities that still exist in latest authority, without catch-up waits',()=>{
 const {next,view}=fixture(),anchor=view.captureRemovalTarget(1);assert.equal(anchor.kind,'confirmed');
 view.accept(next(3));assert.equal(view.isCaughtUp,false);assert.equal(view.confirmedFruitId(1),1);
 assert.deepEqual(view.resolveRemovalTarget(anchor),{status:'valid',visualId:1,confirmedId:1});
 view.submitDrop(command('pending'));assert.equal(view.resolveRemovalTarget(anchor).status,'waiting');
 view.resolveDrop(command('pending'),'accepted');view.accept(next(6,{fruits:[],nextId:3}));
 assert.equal(view.hasDisplayedFruit(1),true);assert.equal(view.confirmedFruitId(1),null);
 assert.equal(view.resolveRemovalTarget(anchor).status,'gone');assert.equal(view.captureRemovalTarget(-1),null);
});

test('final presentation finishes even with less than a target buffer remaining',()=>{
 const {next,view}=fixture();view.accept(next(1,{phase:'over',endReason:'left',score:9}));
 assert.equal(view.canDrop,false);assert.equal(view.phase,'playing');
 view.animate(STEP);assert.equal(view.phase,'over');assert.equal(view.score,9);assert.equal(view.isCaughtUp,true);
});

test('malformed consumed input state requests recovery once and cannot poison a later valid baseline',()=>{
 const {next,view}=fixture(),seen=[];view.onDiagnostic=d=>seen.push(d);
 const bad=next(3);bad.checkpoint.currentLevel=99;
 view.accept(bad);view.accept(bad);assert.equal(view.canDrop,false);assert.equal(seen.length,1);
 view.accept(next(6,{},true));assert.equal(view.canDrop,true);assert.equal(view.displayedTick,6);
});

test('known authority cooldown expires by sample age and a monotonic input timer without advancing the board',()=>{
 let now=0;const next=stream(),view=new PlayerBoard({now:()=>now});view.setConnected(true);
 const sample=next(0,{nextDropTick:23},true);sample.stateAgeMs=100;view.accept(sample);
 const pose=structuredClone(view.fruits),tick=view.displayedTick;
 assert.equal(view.canDrop,false);now=283;assert.equal(view.canDrop,false);
 view.accept(sample);now=284;assert.equal(view.canDrop,true,'duplicate callbacks cannot restart the cooldown');
 assert.equal(sample.canDrop,false,'do not mutate or invent an authority sample');
 assert.equal(view.displayedTick,tick);assert.deepEqual(view.fruits,pose);
 assert.equal(view.submitDrop(command('after-cooldown')),true);assert.equal(view.canDrop,false,'unknown request still fences input');
 view.resolveDrop(command('after-cooldown'),'accepted');assert.equal(view.canDrop,true);
});

test('elapsed cooldown cannot authorize a tool freeze, recovery, disconnect, terminal board or unrelated denial',()=>{
 let now=0;const next=stream(),view=new PlayerBoard({now:()=>now});view.setConnected(true);
 view.accept(next(0,{nextDropTick:23},true));now=10000;assert.equal(view.canDrop,true);
 view.setConnected(false);assert.equal(view.canDrop,false);view.setConnected(true);
 view.accept(next(3,{nextDropTick:23,shakeUntilTick:60,shakeProtected:true}));now+=10000;assert.equal(view.canDrop,false);
 view.accept(next(6,{nextDropTick:23,pendingRemoval:{id:1,operationId:'hammer',startedTick:6,impactTick:54},removeRemaining:2}));now+=10000;assert.equal(view.canDrop,false);
 const denied=next(9,{nextDropTick:0});denied.canDrop=false;view.accept(denied);now+=10000;assert.equal(view.canDrop,false);
 view.accept(next(12,{phase:'over',endReason:'left',nextDropTick:23}));now+=10000;assert.equal(view.canDrop,false);
});
