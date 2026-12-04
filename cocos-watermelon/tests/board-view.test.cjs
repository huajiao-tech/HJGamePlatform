const {test}=require('node:test');
const assert=require('node:assert/strict');
const {BoardView}=require('../temp/core-tests/network/BoardView');
const {MAX_BUFFERED_PRESENTATION_FRAMES}=require('../temp/core-tests/network/Presentation');
const fruit=(id=1,x=0,angle=0)=>({id,level:0,x,y:100,angle,bornAt:0});
const frame=(sequence,ticks,patch={})=>({sequence,ticks,score:0,drops:0,currentLevel:0,nextLevel:1,
 canDrop:true,shakeRemaining:3,removeRemaining:3,shakeUntilTick:0,shakeProtected:false,pendingRemoval:null,endReason:null,
 comboCount:0,lastMergeTick:-181,fruits:[fruit(1,ticks*10)],events:[],...patch});
const update=(frames,presentationReset=false,status='playing',patch={})=>({matchId:'match',status,
 frameSequence:frames.at(-1)?.sequence||0,frames,presentationReset,...patch});
const begin=(baseline=frame(1,0))=>{const view=new BoardView();view.accept(update([baseline],true));return view;};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);

test('playback waits for two sample intervals, independent of network message grouping',()=>{
 const view=begin();view.accept(update([frame(2,3)]));view.animate(.05);close(view.displayedTick,0);
 view.accept(update([frame(3,6)]));view.animate(.05);close(view.displayedTick,3);close(view.fruits[0].x,30);
 const list=view.fruits,pose=list[0];view.animate(.025);close(view.displayedTick,4.5);
 assert.equal(view.fruits,list);assert.equal(view.fruits[0],pose);
});

test('100ms batches with up to 33ms delivery jitter do not repeatedly exhaust playback',()=>{
 const view=begin(),diagnostics=[];view.onDiagnostic=d=>diagnostics.push(d.kind);
 let sequence=1,packet=1,last=0,maxLag=0;
 for(let wall=1;wall<1200;wall++){
  const arrival=packet*6+[0,1,0,2,1,0][packet%6];
  if(wall>=arrival){
   const frames=[];
   for(let i=0;i<3;i++)frames.push(frame(++sequence,packet*6-4+i*2));
   view.accept(update(frames));packet++;
  }
  view.animate(1/60);
  assert.ok(view.displayedTick>=last,'playback never rewinds');
  assert.ok(view.displayedTick-last<=1.05000001,'no sudden fast-forward');
  last=view.displayedTick;maxLag=Math.max(maxLag,view.lagTicks);
 }
 assert.ok(diagnostics.filter(x=>x==='buffering').length<=1,'one startup underrun at most');
 assert.ok(maxLag<=12,'delivery smoothing stays within 200ms of the newest sample');
 assert.equal(view.targetBufferTicks,6);
 assert.equal(diagnostics.filter(x=>x==='buffer_ready').length,diagnostics.filter(x=>x==='buffering').length);
});

test('a delayed batch cannot teach a long buffer target, and reset clears delivery history',()=>{
 const view=begin(),frames=[];
 for(let i=1;i<=24;i++)frames.push(frame(i+1,i));
 view.accept(update(frames));assert.ok(view.targetBufferTicks<=12);
 view.accept(update([frame(30,40)],true));assert.equal(view.targetBufferTicks,6);
 view.accept(update([frame(31,43)]));view.accept(update([frame(32,46)]));
 view.animate(.05);assert.ok(view.displayedTick>40,'normal small packets resume after reset');
});

test('committed topology, score, counters and effects cross the same display boundary',()=>{
 const view=begin(frame(1,0,{fruits:[fruit(1),fruit(2,40)]})),seen=[];
 view.onEvents=events=>seen.push({events,ids:view.fruits.map(f=>f.id),score:view.score,remaining:view.removeRemaining});
 const event={type:'merge',x:20,y:100,level:1,points:1,eventId:'merge',tick:3};
 view.accept(update([frame(2,3,{fruits:[{...fruit(3,20),level:1,bornAt:.05}],score:1,drops:2,
  currentLevel:2,nextLevel:3,removeRemaining:2,events:[event]}),frame(3,6,{fruits:[{...fruit(3,20),level:1,bornAt:.05}],score:1,removeRemaining:2})]));
 view.animate(.049);assert.equal(seen.length,0);assert.equal(view.score,0);
 view.animate(.001);assert.deepEqual(seen,[{events:[event],ids:[3],score:1,remaining:2}]);
});

test('falling fruit first appears at its drop boundary and its event is not replayed',()=>{
 const view=begin(frame(1,0,{fruits:[]})),seen=[];view.onEvents=e=>seen.push(...e);
 const drop={type:'drop',id:7,eventId:'drop-7',tick:3,operationId:'op-7'},body={...fruit(7,20),y:706,bornAt:.05};
 const message=update([frame(2,3,{fruits:[body],events:[drop]}),frame(3,6,{fruits:[{...body,y:680}]})]);
 view.accept(message);view.animate(.049);assert.equal(view.hasDisplayedFruit(7),false);
 view.animate(.001);assert.equal(view.hasDisplayedFruit(7),true);close(view.fruits[0].y,706);assert.deepEqual(seen,[drop]);
 view.accept(message);for(let i=0;i<20;i++)view.animate(1/60);assert.deepEqual(seen,[drop]);
});

test('shortest-angle interpolation preserves input samples and reuses surviving fruit objects',()=>{
 const a=frame(1,0,{fruits:[fruit(1,0,Math.PI-.1)]}),b=frame(2,3,{fruits:[fruit(1,30,-Math.PI+.1)]});
 const original=structuredClone([a,b]),view=begin(a),list=view.fruits,pose=list[0];
 view.accept(update([b,frame(3,6)]));view.animate(.025);close(view.fruits[0].angle,Math.PI);
 assert.deepEqual([a,b],original);assert.equal(view.fruits,list);assert.equal(view.fruits[0],pose);
});

test('normal catch-up stays within 1.05x and a long callback cannot skip more than 100ms of playback',()=>{
 const view=begin(),samples=[];for(let i=1;i<=12;i++)samples.push(frame(i+1,i*3));view.accept(update(samples));
 let last=0;for(let i=0;i<10;i++){view.animate(1/60);assert.ok(view.displayedTick-last<=1.05000001);last=view.displayedTick;}
 view.animate(.5);assert.ok(view.displayedTick-last<=6.30000001);
});

test('an empty buffer holds the last frame and rebuilds before resuming, without extrapolation',()=>{
 const view=begin();view.accept(update([frame(2,3),frame(3,6)]));
 for(let i=0;i<30;i++)view.animate(1/60);close(view.displayedTick,6);const y=view.fruits[0].y;
 for(let i=0;i<30;i++)view.animate(1/60);close(view.displayedTick,6);assert.equal(view.fruits[0].y,y);
 view.accept(update([frame(4,9)]));view.animate(.05);close(view.displayedTick,6);
 view.accept(update([frame(5,12)]));view.animate(.05);close(view.displayedTick,9);
});

test('terminal frame drains at normal speed without requiring another sample',()=>{
 const view=begin();view.accept(update([frame(2,1,{score:9,endReason:'left',canDrop:false})],false,'finished'));
 assert.equal(view.phase,'playing');view.animate(1/60);assert.equal(view.phase,'over');assert.equal(view.score,9);
 const caught=begin();caught.accept(update([],false,'finished',{frameSequence:1}));assert.equal(caught.phase,'over');
});

test('explicit reset skips historical effects and duplicate or stale callbacks cannot rewind interpolation',()=>{
 const view=begin(),seen=[];view.onEvents=e=>seen.push(...e);const reset=update([frame(1,0)],true);
 view.accept(update([frame(2,3),frame(3,6)]));view.animate(.025);close(view.displayedTick,1.5);
 view.accept(reset);close(view.displayedTick,1.5);
 view.accept(update([frame(4,9,{score:7,events:[{type:'drop',id:7,eventId:'old',tick:9}]})],true));
 assert.equal(view.score,7);assert.equal(view.displayedTick,9);assert.deepEqual(seen,[]);
});

test('new-match baseline retires old presentation state and event identifiers',()=>{
 const view=begin(),seen=[];view.onEvents=e=>seen.push(...e);
 view.accept(update([frame(2,0,{events:[{type:'drop',id:2,eventId:'same',tick:0}]})]));
 view.accept(update([frame(1,0,{fruits:[]})],true,'playing',{matchId:'next'}));assert.deepEqual(view.fruits,[]);
 view.accept(update([frame(2,0,{events:[{type:'drop',id:3,eventId:'same',tick:0}]})],false,'playing',{matchId:'next'}));
 assert.deepEqual(seen.map(e=>e.id),[2,3]);
});

test('two complete 64-frame authority batches fit without recovery, replay or fast-forward',()=>{
 const view=begin(),diagnostics=[],events=[];view.onDiagnostic=d=>diagnostics.push(d);view.onEvents=e=>events.push(...e);
 for(let packet=0;packet<2;packet++){
  const frames=Array.from({length:64},(_,i)=>{
   const n=packet*64+i+1;
   return frame(n+1,n*3,{events:[{type:'impact',id:1,nx:0,ny:1,strength:.2,eventId:'impact-'+n,tick:n*3}]});
  });
  view.accept(update(frames));
 }
 assert.equal(view.frames.length,MAX_BUFFERED_PRESENTATION_FRAMES);
 assert.deepEqual(diagnostics,[],'a legal delayed batch must not reset the connection');
 assert.deepEqual(events,[],'receiving a batch does not play effects before their display boundary');
 assert.equal(view.displayedTick,0);
 let last=0;for(let i=0;i<400;i++){
  view.animate(1/60);assert.ok(view.displayedTick>=last);assert.ok(view.displayedTick-last<=1.05000001);last=view.displayedTick;
 }
 assert.equal(events.length,128);assert.equal(new Set(events.map(e=>e.eventId)).size,128);
});

test('bounded capacity and real sequence gaps still request one recovery and release unplayed events',()=>{
 const view=begin(),diagnostics=[],events=[];view.onDiagnostic=d=>diagnostics.push(d);view.onEvents=e=>events.push(...e);
 view.accept(update(Array.from({length:MAX_BUFFERED_PRESENTATION_FRAMES-1},(_,i)=>frame(i+2,(i+1)*3))));
 assert.equal(view.frames.length,MAX_BUFFERED_PRESENTATION_FRAMES);
 const overflow=update([frame(MAX_BUFFERED_PRESENTATION_FRAMES+1,MAX_BUFFERED_PRESENTATION_FRAMES*3)]);
 view.accept(overflow);view.accept(overflow);view.animate(1);
 assert.equal(diagnostics.length,1);assert.equal(diagnostics[0].reason,'buffer_budget');assert.equal(view.frames.length,1);
 assert.equal(view.isCaughtUp,false);assert.equal(view.canDrop,false);assert.deepEqual(events,[]);
 const sequence=MAX_BUFFERED_PRESENTATION_FRAMES+8,ticks=sequence*3;
 view.accept(update([frame(sequence,ticks)],true));assert.equal(view.isCaughtUp,true);
 view.accept(update([frame(sequence+2,ticks+6)]));assert.equal(diagnostics.at(-1).reason,'sequence_gap');
});

test('reentrant gap handling and malformed powerup state remain fenced until a valid baseline',()=>{
 const view=begin(),diagnostics=[],gap=update([frame(3,6)]);
 view.onDiagnostic=d=>{diagnostics.push(d);view.accept(gap)};view.accept(gap);assert.equal(diagnostics.length,1);
 const broken=frame(3,6);delete broken.shakeRemaining;
 view.accept(update([broken],true));assert.equal(diagnostics.length,1);assert.equal(view.isCaughtUp,false);
 view.onDiagnostic=d=>diagnostics.push(d);view.accept(update([frame(3,6)],true));assert.equal(view.canDrop,true);
 for(const delta of [NaN,Infinity,-1])view.animate(delta);close(view.displayedTick,6);
});

test('a missing advertised suffix triggers recovery instead of silently waiting for absent frames',()=>{
 const view=begin(),seen=[];view.onDiagnostic=d=>seen.push(d);
 view.accept(update([frame(2,3)],false,'playing',{frameSequence:4}));assert.equal(seen.length,1);assert.equal(view.isCaughtUp,false);
 view.accept(update([frame(3,6)],true));assert.equal(view.lastDisplayedSequence,3);
});
