const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const file=path.join(__dirname,'../assets/scripts/diagnostics/FrameProfile.ts'),api={};
new Function('exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText)(api);
function fixture(options={}){let time=0;const reports=[],profile=new api.FrameProfile({coreId:'test',platform:'unit'},{warmupMs:0,windowMs:100,windows:1,capacity:16,clock:{now:()=>time},...options});profile.onReport=r=>reports.push(r);return{profile,reports,time:v=>{time=v}};}
test('draw timing separates preparation, pipeline and presentation tail without calling them GPU time',()=>{
 const {profile:p,reports,time}=fixture();p.beginFrame(20,0);p.beforeDraw();
 time(2);p.beforeRender();time(5);p.afterRender();time(16);p.afterDraw();
 time(100);p.beginFrame(20,6);
 const s=reports[0].stagesMs;
 assert.equal(s.draw_submit.max,16);assert.equal(s.render_prepare.max,2);
 assert.equal(s.render_pipeline.max,3);assert.equal(s.present_tail.max,11);
});
test('normal startup has no active sampler or implicit clock work',()=>{assert.equal(api.getFrameProfile(),null);const {profile}=fixture();api.setFrameProfile(profile);assert.equal(api.getFrameProfile(),profile);api.setFrameProfile(null);assert.equal(api.getFrameProfile(),null);});
test('warmup is excluded and exactly three independent windows are emitted',()=>{
 const {profile:p,reports,time}=fixture({warmupMs:100,windowMs:1000,windows:3,capacity:16});
 for(let t=0;t<=3300;t+=100){time(t);p.beginFrame(27,t/10);p.record('step',t-2);p.count('step_count');p.observePredictionDebt(3);p.beforeDraw();p.afterDraw();}
 assert.equal(reports.length,3);assert.equal(p.isComplete,true);
 reports.forEach((r,i)=>{assert.equal(r.windowIndex,i);assert.equal(r.complete,true);assert.equal(r.frames,10);assert.equal(r.droppedSamples,0);assert.equal(r.stagesMs.step.p95,2);assert.equal(r.counters.step_count,10);assert.equal(r.maxPredictionDebt,3);assert.equal(r.fruitCount.min,27);assert.match(r.scope,/not GPU\/presentation FPS/)});
});
test('network work between drawn frames belongs to the following sample',()=>{
 const {profile:p,reports,time}=fixture({windowMs:20});p.beginFrame(3,0);p.afterDraw();time(5);p.record('receive',2);time(10);p.beginFrame(4,1);p.afterDraw();time(20);p.beginFrame(5,2);
 assert.equal(reports.length,1);assert.equal(reports[0].stagesMs.receive.max,3);assert.equal(reports[0].fruitCount.min,3);assert.equal(reports[0].fruitCount.max,4);
});
test('sampling buffers and counter names remain bounded with honest dropped-sample counts',()=>{
 const {profile:p,reports,time}=fixture({capacity:2,windowMs:50});
 for(let t=0;t<=50;t+=10){time(t);p.beginFrame(159,t);for(let n=0;n<50;n++)p.count('counter_'+n);p.record('nodes',t);p.afterDraw();}
 assert.equal(reports[0].frames,5);assert.equal(reports[0].droppedSamples,3);assert.equal(reports[0].stagesMs.nodes.count,2);assert.equal(Object.keys(reports[0].counters).length,32);
});
test('drop retries cannot duplicate the input-to-draw measurement',()=>{
 const {profile:p,reports,time}=fixture();p.beginFrame(0,0);p.noteDropInput();time(2);p.dropSubmitted('drop-1');time(3);p.dropSubmitted('drop-1');p.dropVisible('drop-1');time(7);p.afterDraw();time(100);p.beginFrame(1,6);
 assert.equal(reports[0].inputToDrawSubmitMs.count,1);assert.equal(reports[0].inputToDrawSubmitMs.p95,7);
});
test('input during warmup cannot inflate the first timed window',()=>{
 const {profile:p,reports,time}=fixture({warmupMs:50});
 p.beginFrame(0,0);p.noteDropInput();p.dropSubmitted('warmup');p.dropVisible('warmup');p.afterDraw();
 time(50);p.beginFrame(1,3);p.noteDropInput();p.dropSubmitted('measured');p.dropVisible('measured');time(62);p.afterDraw();
 time(150);p.beginFrame(2,9);
 assert.deepEqual([reports[0].inputToDrawSubmitMs.count,reports[0].inputToDrawSubmitMs.p99],[1,12]);
});
test('interruption emits an incomplete window and never fabricates the remaining windows',()=>{
 const {profile:p,reports,time}=fixture({windows:3});p.beginFrame(11,0);time(20);p.stop('background');time(999);p.beginFrame(11,60);p.afterDraw();
 assert.equal(reports.length,1);assert.equal(reports[0].complete,false);assert.equal(reports[0].reason,'background');assert.equal(reports[0].requestedWindows,3);
});
test('invalid options fail before creating an unbounded allocation',()=>{for(const options of[{capacity:0},{capacity:20000},{windows:100},{windowMs:0},{warmupMs:-1}])assert.throws(()=>fixture(options),/Invalid frame profile/);});
function passiveRecorder(cc, logger=console) {
 const file=path.join(__dirname,'../assets/scripts/diagnostics/PassiveGameProfile.ts'),passive={};
 const imports={cc,'../network/CoreIdentity':{},'./FrameProfile':api};
 new Function('exports','require','console',ts.transpileModule(fs.readFileSync(file,'utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS},
 }).outputText)(passive,name=>imports[name],logger);
 return new passive.PassiveGameProfile();
}
test('passive diagnostics count new action-only packets without resetting the checkpoint interval',()=>{
 const {profile,reports,time}=fixture();
 const recorder=passiveRecorder({Director:{},director:{on(){},off(){}},game:{},sys:{isNative:false}});
 recorder.profile=profile;
 profile.beginFrame(10,0);
 const watch={clientBoard:{board:{stateSeq:1,actions:[]}}},network={watch};
 recorder.network(network);
 time(20);
 watch.clientBoard={board:{stateSeq:1,actions:[{}]}};
 recorder.network(network);
 recorder.network(network); // A public room update still references the same board packet.
 time(60);
 watch.clientBoard={board:{stateSeq:2,actions:[]}};
 recorder.network(network);
 profile.stop();
 assert.equal(reports[0].observations.actions_per_message.count,3);
 assert.equal(reports[0].observations.actions_per_message.max,1);
 assert.equal(reports[0].observations.checkpoint_interval_ms.count,1);
 assert.equal(reports[0].observations.checkpoint_interval_ms.max,60);
});
test('passive diagnostics sample through the last terminal tick and retain a bounded recovery trace',()=>{
 const files=new Map(), lines=[];
 const recorder=passiveRecorder({Director:{},director:{on(){},off(){}},game:{frameRate:60},sys:{isNative:true},
  native:{fileUtils:{getWritablePath:()=>'/private',writeStringToFile:(data,file)=>files.set(file,JSON.parse(data))}}},
  {log:value=>lines.push(value)});
 const network={ready:true,connectionGeneration:3,syncOrdinal:1,room:{phase:'playing',matchId:'m',mode:'single',players:[]},
  watch:{subscriptionId:'watch',clientBoard:{board:{status:'playing',stateSeq:1}}}};
 recorder.frame(network,15,300);
 const profile=api.getFrameProfile();
 const reports=[];
 profile.onReport=report=>reports.push(report);
 network.room.phase='finished';
 recorder.frame(network,15,301); // Public result arrived before the terminal board.
 assert.equal(api.getFrameProfile(),profile);
 network.watch.clientBoard.board.status='finished';
 recorder.board(network,'spectator',{kind:'terminal_start',clientTicks:{fromTick:301,toTick:310}});
 recorder.frame(network,15,305,true);
 recorder.board(network,'spectator',{kind:'terminal_complete',clientTicks:{fromTick:310,toTick:310}});
 recorder.frame(network,15,310,false);
 assert.equal(api.getFrameProfile(),profile,'the final displayed tick is sampled');
 recorder.frame(network,15,310,false);
 assert.equal(api.getFrameProfile(),null);
 assert.equal(reports[0].observations.watch_tick_interval_ms.count,3);
 assert.deepEqual(files.get('/private/watermelon-sync-profile.json').map(event=>[event.event,event.generation,event.toTick]),[
  ['terminal_start',3,310],['terminal_complete',3,310],
 ]);
 for(let ordinal=1;ordinal<=70;ordinal++)recorder.trace({event:'sync_request',reason:'watch_replay_gap',generation:4,syncOrdinal:ordinal});
 const stored=files.get('/private/watermelon-sync-profile.json');
 assert.equal(stored.length,64);assert.equal(stored[0].syncOrdinal,7);
 assert.equal(stored.at(-1).syncOrdinal,70);
 assert.match(lines[0],/^WATERMELON_V4_SYNC /);
});
test('Android normal-game sampling is a fixed consumed boolean gated by installed debuggable flag',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../native/engine/android/app/src/com/cocos/game/AppActivity.java'),'utf8');
 assert.match(source,/FRAME_PROFILE_EXTRA = "watermelon_frame_profile"/);assert.match(source,/frameProfileRequested = debug && intent != null/);assert.match(source,/consumeFrameProfileRequest\(\)[\s\S]*?frameProfileRequested = false/);assert.match(source,/ApplicationInfo\.FLAG_DEBUGGABLE/);
});
