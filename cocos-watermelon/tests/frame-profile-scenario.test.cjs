const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),api={};
const file=path.resolve(__dirname,'../assets/scripts/diagnostics/FrameProfileScenario.ts');
new Function('exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(api);
const {FrameProfileScenario,frameProfileConfig}=api;
test('profile entry is explicit debug loopback only and replaces identity without touching the original configuration',()=>{
 const original={server:'http://127.0.0.1:52665',allowLoopbackHttp:true,userId:'user-real',nickname:'original',token:'secret',profile:true};
 assert.equal(frameProfileConfig(false,true,original,'run'),null);assert.equal(frameProfileConfig(true,false,original,'run'),null);
 assert.equal(frameProfileConfig(true,true,{...original,server:'https://remote.example.com'},'run'),null);
 const config=frameProfileConfig(true,true,original,'run');assert.equal(config.userId,'perf_run');assert.equal(config.token,undefined);
 assert.equal(original.token,'secret');assert.equal(original.userId,'user-real');assert.notEqual(config,original);
});
test('fixed script never enters another user room and only drives own single-player lifecycle',()=>{
 const script=new FrameProfileScenario(),state={ready:true,busy:false,ownRoom:true,roomPhase:'',selfReady:false,playing:false,dropReady:true,toolReady:true,fruits:2,shakeRemaining:3,removeRemaining:3};
 assert.equal(script.next(0,0,state),'create');script.accept('create',0);
 state.roomPhase='waiting';assert.equal(script.next(1000,0,state),'ready');state.selfReady=true;assert.equal(script.next(1000,0,state),'start');
 state.ownRoom=false;assert.equal(script.next(1001,0,state),null);assert.equal(script.stopReason,'foreign_room');
 state.ownRoom=true;assert.equal(script.next(1002,0,state),null,'cannot resume after scope violation');
});
test('three equal windows include drop, idle, one shake and one hammer without replaying skipped bursts',()=>{
 const script=new FrameProfileScenario(),state={ready:true,busy:false,ownRoom:true,roomPhase:'playing',selfReady:true,playing:true,dropReady:true,toolReady:true,fruits:10,shakeRemaining:3,removeRemaining:3};
 for(let window=0;window<3;window++){
  const base=5000+window*30000;
  assert.equal(script.next(base,base,state),'drop');const x=script.dropX;assert.ok(x>=.1&&x<=.9);script.accept('drop',base);
  assert.equal(script.next(base+100,base+100,state),null);
  assert.equal(script.next(base+13000,base+13000,state),null,'idle segment');
  assert.equal(script.next(base+18500,base+18500,state),'shake');script.accept('shake',base+18500);
  assert.equal(script.next(base+19000,base+19000,state),null,'no second shake');
  assert.equal(script.next(base+24500,base+24500,state),'remove');script.accept('remove',base+24500);
  assert.equal(script.next(base+25000,base+25000,state),null,'no second hammer');
 }
 assert.equal(script.next(95000,95000,state),null);assert.equal(script.stopReason,'complete');
});
