// Execute the pinned, adapted Cocos classes; the Native model preserves Cocos
// stopAll's ID-removal semantics. This is not a real-device audibility claim.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const base = process.argv[2], adapted = process.argv[3];
const ts = require(base + '/node_modules/typescript');
const settle = () => new Promise(setImmediate);
function fixture() {
 class EventTarget {
  constructor() { this.events = new Map(); }
  on(t, f, c) { const a=this.events.get(t)||[];a.push({f,c,once:false});this.events.set(t,a); }
  once(t, f, c) { const a=this.events.get(t)||[];a.push({f,c,once:true});this.events.set(t,a); }
  off(t, f, c) { if(!f) {this.events.delete(t);return;}this.events.set(t,(this.events.get(t)||[]).filter(x=>x.f!==f||(c&&x.c!==c))); }
  emit(t, ...args) { for(const x of [...(this.events.get(t)||[])]) {if(x.once)this.off(t,x.f,x.c);x.f.apply(x.c,args);} }
 }
 let serial=0, enabled=true, epoch=1;
 const voices=new Map(), preloads=[];
 const audio={preload(url,callback){preloads.push(callback);},getMaxAudioInstance(){return 32;},play2d(){if(!enabled)return -1;const id=++serial;voices.set(id,1);return id;},
  getState(id){return voices.has(id)?voices.get(id):-1;},
  pause(id){if(voices.has(id))voices.set(id,2);},resume(id){if(voices.get(id)===2)voices.set(id,1);},
  stop(id){voices.delete(id);},stopAll(){voices.clear();},setFinishCallback(){},setCurrentTime(){},uncache(){},
  setEnabled(v){if(!v){++epoch;voices.clear();}enabled=v;}};
 const game=new EventTarget();
 function mod(file,mocks){const m={exports:{}};const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true},reportDiagnostics:true});
  assert.equal((js.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,'TypeScript parse errors');
  vm.runInNewContext(js.outputText,{exports:m.exports,module:m,require(k){if(k in mocks)return mocks[k];throw Error('unmocked '+k);},
   hjGameCocosAudioState(){return enabled?epoch:-epoch;},jsb:{AudioEngine:audio},console},{filename:file});return m.exports;}
 const types=mod(base+'/pal/audio/type.ts',{});
 const queue=mod(base+'/pal/audio/operation-queue.ts',{'../../cocos/core':{EventTarget}});
 const {AudioPlayer}=mod(adapted+'/pal/audio/native/player.ts',{'pal/system-info':{systemInfo:{platform:'android'}},'../type':types,
  '../../../cocos/core/event':{EventTarget},'../../../cocos/core/global-exports':{legacyCC:{}},
  '../../../cocos/core':{clamp:(x,a,b)=>Math.min(b,Math.max(a,x)),clamp01:x=>Math.max(0,Math.min(1,x))},
  '../operation-queue':queue,'../../system-info/enum-type':{Platform:{WIN32:'win32'}},
  '../../../cocos/game':{Game:{EVENT_PAUSE:'pause',EVENT_RESUME:'resume'},game}});
 const noOpFactory=()=>()=>{};
 class Component {constructor(){this.node=new EventTarget();}}
 const decorators={ccclass:noOpFactory,help:noOpFactory,menu:noOpFactory,tooltip:noOpFactory,type:noOpFactory,range:noOpFactory,serializable(){}};
 class Asset {destroy(){return true;}}
 const {AudioClip}=mod(base+'/cocos/audio/audio-clip.ts',{'cc.decorator':{...decorators,override(){}},'pal/audio':{AudioPlayer},
  '../asset/assets/asset':{Asset},'../core':{cclegacy:{}},'../../pal/audio/type':types});
 const {AudioSource}=mod(adapted+'/cocos/audio/audio-source.ts',{'internal:constants':{NATIVE:true},'pal/audio':{AudioPlayer},'cc.decorator':decorators,
  '../../pal/audio/type':types,'../scene-graph/component':{Component},'../core':{clamp:(x,a,b)=>Math.min(b,Math.max(a,x)),warn(){}},
  './audio-clip':{AudioClip},'./audio-manager':{audioManager:{discardOnePlayingIfNeeded(){},addPlaying(){},removePlaying(){}}},'../scene-graph':{Node:class{}}});
 return {AudioPlayer,AudioSource,AudioClip,audio,voices,game,preloads};
}
const passed=[];
async function run(name,callback) {await callback(fixture());passed.push(name);}
(async()=>{
 await run('Native stop clears JS playing state and future explicit play creates a fresh voice',async({AudioPlayer,AudioSource,audio,voices})=>{
  const p=new AudioPlayer('probe.wav');await p.play();const source=new AudioSource();source._isLoaded=true;source._player=p;
  assert.equal(voices.size,1);audio.setEnabled(false);assert.equal(source.playing,false);assert.equal(voices.size,0);
  audio.setEnabled(true);source.play();await settle();assert.equal(voices.size,1);assert.equal(source.playing,true);
 });
 await run('Paused source can explicitly play after Native stop',async({AudioPlayer,AudioSource,audio,voices})=>{
  const p=new AudioPlayer('probe.wav');await p.play();const source=new AudioSource();source._isLoaded=true;source._player=p;
  source.pause();await settle();audio.setEnabled(false);audio.setEnabled(true);source.play();await settle();assert.equal(voices.size,1);
 });
 await run('Queued Native play intent cannot survive a closed playback gate',async({AudioPlayer,audio,voices})=>{
  const p=new AudioPlayer('probe.wav');await p.play();const pause=p.pause(), queued=p.play();
  audio.setEnabled(false);audio.setEnabled(true);await pause;await queued;assert.equal(voices.size,0);
  await p.play();assert.equal(voices.size,1);
 });
 await run('Pending clip load drops old queued play after mute/resume',async({AudioPlayer,AudioSource,audio,voices})=>{
  let release;AudioPlayer.load=()=>new Promise(resolve=>release=resolve);
  const pending=new AudioSource();pending.clip={_nativeAsset:{url:'late.wav'},loadMode:3};pending.play();
  assert.equal(pending._operationsBeforeLoading.length,1);audio.setEnabled(false);audio.setEnabled(true);
  release(new AudioPlayer('late.wav'));await settle();assert.equal(voices.size,0);assert.equal(pending.playing,false);
  pending.play();await settle();assert.equal(voices.size,1);
 });
 await run('Muted requests are not queued for the next clip load',async({AudioPlayer,AudioSource,audio,voices})=>{
  let release;AudioPlayer.load=()=>new Promise(resolve=>release=resolve);audio.setEnabled(false);
  const pending=new AudioSource();pending.clip={_nativeAsset:{url:'late.wav'},loadMode:3};pending.play();
  assert.equal(pending._operationsBeforeLoading.length,0);audio.setEnabled(true);release(new AudioPlayer('late.wav'));await settle();assert.equal(voices.size,0);
 });
 await run('One-shot load callbacks drop pre-mute requests and accept a later new request',async({AudioPlayer,AudioSource,audio})=>{
  let release,plays=0;AudioPlayer.loadOneShotAudio=()=>new Promise(resolve=>release=resolve);
  const source=new AudioSource(),clip={_nativeAsset:{url:'one.wav'},loadMode:3};source.playOneShot(clip);
  audio.setEnabled(false);audio.setEnabled(true);release({play(){++plays;}});await settle();assert.equal(plays,0);
  AudioPlayer.loadOneShotAudio=()=>Promise.resolve({play(){++plays;}});source.playOneShot(clip);await settle();assert.equal(plays,1);
 });
 await run('AudioClip one-shot loading cannot cross mute or a retired session',async({AudioClip,audio,voices,preloads})=>{
  const clip=new AudioClip();clip._nativeAsset={url:'clip-late.wav',player:null,type:3,duration:1};
  clip.playOneShot();assert.equal(preloads.length,1);audio.setEnabled(false);audio.setEnabled(true);
  preloads.shift()(true);await settle();assert.equal(voices.size,0);
  audio.setEnabled(false);clip.playOneShot();audio.setEnabled(true);preloads.shift()(true);await settle();assert.equal(voices.size,0);
  clip.playOneShot();preloads.shift()(true);await settle();assert.equal(voices.size,1);
 });
 await run('Engine pause/resume drops old sound without automatic replay',async({AudioPlayer,audio,voices,game})=>{
  const p=new AudioPlayer('probe.wav');await p.play();audio.setEnabled(false);game.emit('pause');await settle();
  audio.setEnabled(true);game.emit('resume');await settle();assert.equal(voices.size,0);await p.play();assert.equal(voices.size,1);
 });
 console.log(JSON.stringify({actualCocosSources:true,backend:'Cocos Native ID lifecycle model; no audible/device claim',passed},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
