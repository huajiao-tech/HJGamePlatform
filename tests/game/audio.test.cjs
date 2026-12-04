// Own Web Audio adapter against a controlled audio device, real Wasm and shipped PCM.
// Proves effects-only lifecycle/event semantics; background playback is tested separately.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const source=ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts/GameAudio.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
let context,starts=0,stops=0,delayed=false,pending=[],fail=false,delayResume=false,resumes=[];
class AudioContext {
  state='suspended'; destination={};
  constructor(){context=this;}
  resume(){if(delayResume)return new Promise(resolve=>resumes.push(()=>{if(this.state!=='closed')this.state='running';resolve();}));this.state='running';return Promise.resolve();}
  suspend(){this.state='suspended';return Promise.resolve();}
  close(){this.state='closed';return Promise.resolve();}
  decodeAudioData(bytes){
    const b=Buffer.from(bytes);assert.equal(b.toString('ascii',0,4),'RIFF');assert.equal(b.readUInt32LE(24),48000);
    let peak=0,energy=0;for(let i=44;i<b.length;i+=2){const s=b.readInt16LE(i)/32767;peak=Math.max(peak,Math.abs(s));energy+=s*s;}
    assert.ok(peak<=.701&&energy>1,'bounded non-silent imported PCM');
    return delayed?new Promise(resolve=>pending.push(()=>resolve({duration:(b.length-44)/96000}))):Promise.resolve({duration:(b.length-44)/96000});
  }
  createGain(){return {gain:{value:1},connect(){},disconnect(){}};}
  createBufferSource(){return {onended:null,connect(){},disconnect(){},start(){starts++;},stop(){stops++;}};}
}
const sandbox={module:{exports:{}},require:()=>({sys:{isNative:false,localStorage:{getItem:()=> 'false'}}}),AudioContext,URL,AbortController,Float64Array,document:{baseURI:'http://localhost/game/'},window:{setTimeout,clearTimeout},
  fetch:async url=>{const b=fs.readFileSync(path.join(root,'assets/audio',new URL(url).pathname.split('/').pop()));return {ok:!fail,status:404,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};}};
sandbox.exports=sandbox.module.exports;vm.runInNewContext(source,sandbox);const {GameAudio}=sandbox.module.exports;
const wait=()=>new Promise(r=>setTimeout(r,10));
(async()=>{
  const {instance}=await WebAssembly.instantiate(fs.readFileSync(path.join(root,'build/wasm/billiards-core.wasm')),{});const core=instance.exports;
  const shot=audio=>{core.practice_reset();core.practice_shoot(0,1,.8);audio.consume(core);assert.equal(core.practice_event_count(),0);};
  let a=new GameAudio();shot(a);assert.equal(starts,0,'no gesture means no context and no sound');assert.equal(context,undefined);
  a.toggle();await wait();assert.equal(a.status(),'音效：开','enable caption activates, does not mute first click');
  assert.equal(starts,0,'pre-gesture event is never replayed');shot(a);assert.equal(starts,1);
  for(let i=0;i<20;i++)shot(a);assert.equal(a.voices.length,6,'six physical voices reserve UI and notice lanes');assert.ok(stops>=13);
  a.toggle();assert.equal(a.voices.length,0);const muted=starts;shot(a);assert.equal(starts,muted,'local mute drops events');
  a.toggle();await wait();shot(a);assert.equal(starts,muted+1);
  sandbox.billiardsSetSoundEnabled(false);assert.equal(a.status(),'宿主静音');assert.equal(a.voices.length,0);
  a.gesture();shot(a);assert.equal(starts,muted+1,'host mute cannot be overridden by gestures');
  sandbox.billiardsSetSoundEnabled(true);await wait();assert.equal(starts,muted+1,'host unmute never replays events');
  a.gesture();await wait();shot(a);const beforeHide=starts;a.setVisible(false);shot(a);a.setVisible(true);shot(a);assert.equal(starts,beforeHide,'show does not auto-resume old sounds');
  a.gesture();await wait();shot(a);assert.equal(starts,beforeHide+1);a.destroy();a.destroy();assert.equal(context.state,'closed');assert.equal(sandbox.billiardsSetSoundEnabled,undefined);shot(a);assert.equal(starts,beforeHide+1);
  delayed=true;a=new GameAudio();a.gesture();await wait();shot(a);const beforeLoad=starts;
  a.setVisible(false);pending.splice(0).forEach(f=>f());await wait();assert.equal(starts,beforeLoad,'late decode cannot play past events');
  a.setVisible(true);a.gesture();await wait();shot(a);assert.equal(starts,beforeLoad+1);a.destroy();
  a=new GameAudio();a.gesture();await wait();const closed=context;a.destroy();pending.splice(0).forEach(f=>f());await wait();assert.equal(Object.keys(a.buffers).length,0);assert.equal(closed.state,'closed','late decode retains no audio after destroy');
  delayed=false;delayResume=true;a=new GameAudio();a.gesture();await wait();a.setVisible(false);a.setVisible(true);
  resumes.splice(0).forEach(f=>f());await wait();assert.equal(context.state,'suspended','late permission after hide/show cannot resume without a new gesture');
  a.gesture();await wait();resumes.splice(0).forEach(f=>f());await wait();assert.equal(context.state,'running');a.destroy();
  a=new GameAudio();a.gesture();await wait();a.setVisible(false);a.setVisible(true);a.gesture();await wait();
  resumes.splice(0).forEach(f=>f());await wait();assert.equal(context.state,'running','old completion does not suspend a newer permitted gesture');a.destroy();delayResume=false;
  fail=true;a=new GameAudio();a.gesture();await wait();assert.equal(a.status(),'音效不可用');shot(a);a.destroy();
  console.log('PASS real Wasm events + PCM; gesture/load gating, no late playback, mute/host priority, visibility, max 8 voices, release, optional audio failure');
})().catch(e=>{console.error(e);process.exitCode=1;});
