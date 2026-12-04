const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
let clockNow=1000;const playbackClock={now:()=>clockNow};
let WebSoundBank;
if(process.argv[2]){
  // Exercise the exact Creator/Babel artifact too: TS transpile alone does not
  // reproduce Creator's iterable-is-array loose transform.
  const output=path.resolve(process.argv[2]),definitions=new Map(),instances=new Map();
  const scope=vm.createContext({console,Promise,Date:playbackClock,System:{register(name,deps,declare){
    if(Array.isArray(name)){deps(()=>{},{id:'test-bundle'}).execute();return;}
    definitions.set(name,{deps,declare});
  }}});
  function script(directory,stem){
    const folder=path.join(output,directory),names=fs.readdirSync(folder).filter(n=>new RegExp('^'+stem+'(?:\\.[a-zA-Z0-9_-]+)?\\.js$').test(n));
    assert.equal(names.length,1,'one exported '+directory+'/'+stem+' script');
    return fs.readFileSync(path.join(folder,names[0]),'utf8');
  }
  vm.runInContext(script('src/chunks','bundle'),scope);
  vm.runInContext(script('assets/gomoku','index'),scope);
  // Validate the exported WAV bytes, not only the checked-in source bank.
  const crypto=require('node:crypto'),shipped=new Set();
  function walk(folder){for(const item of fs.readdirSync(folder,{withFileTypes:true})){
    const file=path.join(folder,item.name);if(item.isDirectory())walk(file);
    else if(item.name.endsWith('.wav'))shipped.add(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  }}
  walk(path.join(output,'assets/gomoku'));
  const policy=JSON.parse(fs.readFileSync(path.join(root,'assets/resources/asset-provenance.json'),'utf8'));
  for(const choice of policy.files.filter(item=>item.key.startsWith('SFX')))assert(shipped.has(choice.sha256),'export missing selected WAV bytes: '+choice.key);
  function load(id){
    if(id==='cc')return {cclegacy:{_RF:{push(){},pop(){}}}};
    if(instances.has(id))return instances.get(id);
    const definition=definitions.get(id);assert(definition,'missing exported module '+id);
    const exports={};instances.set(id,exports);
    const declaration=definition.declare((key,value)=>{if(typeof key==='object')Object.assign(exports,key);else exports[key]=value;return value;});
    definition.deps.forEach((dep,i)=>declaration.setters[i](load(dep.startsWith('./')?'chunks:///_virtual/'+dep.slice(2):dep)));
    declaration.execute();return exports;
  }
  ({WebSoundBank}=load('chunks:///_virtual/Audio.ts'));
}else{
  const ts=require(path.join(root,'node_modules/typescript'));
  const code=ts.transpileModule(fs.readFileSync(path.join(root,'assets/scripts/Audio.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,strict:true}}).outputText;
  const mod={exports:{}};vm.runInNewContext(code,{module:mod,exports:mod.exports,console,Promise,Date:playbackClock});
  ({WebSoundBank}=mod.exports);
}
function context(){
  const gain={value:0,cancelScheduledValues(){},setValueAtTime(v){this.value=v;}};
  return {gain,state:'suspended',currentTime:0,destination:{},sources:[],closed:false,
    createGain(){return {gain,connect(){},disconnect(){}};},
    createBufferSource(){const s={buffer:null,onended:null,started:false,stopped:false,disconnected:false,connect(){},disconnect(){this.disconnected=true;},start(){this.started=true;},stop(){this.stopped=true;}};this.sources.push(s);return s;},
    decodeAudioData:async()=>({duration:2.81}),resume(){this.state='running';return Promise.resolve();},close(){this.closed=true;return Promise.resolve();}};
}
(async()=>{
  const c=context(),snapshots=[];let resolveRead;
  const bank=new WebSoundBank(c,()=>new Promise(resolve=>resolveRead=resolve),s=>snapshots.push(s));
  bank.setAllowed(true);bank.unlock();
  const loading=bank.load(6,'existing-SFX006.wav');
  assert.equal(bank.play(6),false,'not-yet-decoded effects are dropped, never queued');
  bank.setAllowed(false);resolveRead(new ArrayBuffer(0));await loading;
  assert.equal(c.sources.length,0,'a decode finishing after mute cannot create a voice');
  assert.equal(bank.play(6),false);assert.equal(c.gain.value,0);
  bank.setAllowed(true);assert.equal(c.sources.length,0,'unmute does not replay previous effects');
  assert.equal(bank.play(6),true);assert.equal(bank.play(6),true);
  assert.equal(snapshots.at(-1).activeVoices,2);
  bank.setAllowed(false);
  assert.equal(c.gain.value,0,'master game gain is silenced before stop/cleanup');
  assert(c.sources.every(s=>s.stopped&&s.disconnected));assert.equal(snapshots.at(-1).activeVoices,0);
  assert.equal(bank.play(6),false,'all future muted effects are blocked');
  bank.setAllowed(true);bank.play(6);assert.equal(snapshots.at(-1).started,3,'only a new explicit event can sound');
  c.sources.at(-1).onended();assert.equal(snapshots.at(-1).activeVoices,0);
  for(let i=0;i<10;i++)bank.play(6);
  assert.equal(snapshots.at(-1).activeVoices,6,'overlap stays bounded without a delayed queue');
  bank.destroy();assert.equal(c.closed,true);assert.equal(snapshots.at(-1).activeVoices,0);assert.equal(bank.play(6),false);
  const failedCleanup=context(),cleanupSnapshots=[];
  const cleanupBank=new WebSoundBank(failedCleanup,async()=>new ArrayBuffer(0),s=>cleanupSnapshots.push(s));
  await cleanupBank.load(6,'existing.wav');cleanupBank.setAllowed(true);cleanupBank.unlock();cleanupBank.play(6);
  failedCleanup.sources.at(-1).disconnect=()=>{throw Error('audio backend already disposed node');};
  assert.doesNotThrow(()=>cleanupBank.setAllowed(false),'a teardown error cannot abort mute UI state');
  assert.equal(cleanupSnapshots.at(-1).activeVoices,0);assert.equal(failedCleanup.gain.value,0);cleanupBank.destroy();
  const late=context();let complete,markDecoding;
  const decoding=new Promise(resolve=>markDecoding=resolve);
  late.decodeAudioData=()=>{markDecoding();return new Promise(resolve=>complete=resolve);};
  const destroyed=new WebSoundBank(late,async()=>new ArrayBuffer(0));
  const pending=destroyed.load(3,'existing-SFX003.wav');await decoding;destroyed.destroy();complete({});await pending;
  assert.equal(destroyed.play(3),false,'destroy invalidates late decoder completions');assert.equal(late.sources.length,0);
  const unmute=context(),unmuteBank=new WebSoundBank(unmute,async()=>new ArrayBuffer(0));
  await unmuteBank.load(1,'SFX001.wav');unmuteBank.setAllowed(true);unmuteBank.unlockAndPlay(1);await Promise.resolve();
  assert.equal(unmute.sources.length,1,'fresh unmute can sound after its first context resume');
  unmuteBank.setAllowed(false);assert(unmute.sources[0].stopped);
  const pendingContext=context();let resume;
  pendingContext.resume=()=>new Promise(resolve=>resume=()=>{pendingContext.state='running';resolve();});
  const pendingBank=new WebSoundBank(pendingContext,async()=>new ArrayBuffer(0));await pendingBank.load(1,'SFX001.wav');
  pendingBank.setAllowed(true);pendingBank.unlockAndPlay(1);pendingBank.setAllowed(false);resume();await Promise.resolve();
  assert.equal(pendingContext.sources.length,0,'muting/hiding while resume is pending invalidates the click');
  pendingContext.state='suspended';pendingBank.setAllowed(true);pendingBank.unlockAndPlay(1);clockNow+=300;resume();await Promise.resolve();
  assert.equal(pendingContext.sources.length,0,'late activation cannot replay an expired unmute click');
  pendingContext.state='suspended';pendingBank.unlockAndPlay(1);pendingBank.destroy();resume();await Promise.resolve();
  assert.equal(pendingContext.sources.length,0,'destroyed game never plays its pending unmute click');
  console.log('Gomoku audio mute, active stop, pending decode, no stale replay, channel cap and destruction checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
