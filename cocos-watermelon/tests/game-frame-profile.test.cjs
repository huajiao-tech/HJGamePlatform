const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
function fixture(debug=true){
 class Events {constructor(){this.events=new Map()}on(k,f){const list=this.events.get(k)||[];list.push(f);this.events.set(k,list)}once(k,f){this.on(k,f)}off(k,f){this.events.set(k,(this.events.get(k)||[]).filter(x=>x!==f))}emit(k){for(const f of this.events.get(k)||[])f()}}
 class Opacity {constructor(){this.value=255}get opacity(){return this.value}set opacity(v){this.value=v}}
 const director=new Events(),game=new Events(),node=new Events();
 const cc={Director:{EVENT_BEFORE_DRAW:'before',EVENT_AFTER_DRAW:'after',EVENT_BEFORE_RENDER:'before-render',EVENT_AFTER_RENDER:'after-render'},director,Game:{EVENT_HIDE:'hide'},game,Node:{EventType:{NODE_DESTROYED:'destroyed'}},sys:{isNative:true,os:'android',OS:{ANDROID:'android'}},native:{reflection:{callStaticMethod:()=>true}}};
 const apis={};for(const name of ['FrameProfile','FrameProfileScenario','GameFrameProfile']){
  const api={},source=fs.readFileSync(path.join(__dirname,'../assets/scripts/diagnostics',name+'.ts'),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  new Function('require','exports','globalThis',code)(id=>id==='cc'?cc:id.includes('CoreIdentity')?{CORE_ID:'test'}:apis[id.slice(2)],api,{CC_DEBUG:debug});apis[name]=api;
 }
 const button=()=>({graphics:{clear(){}},badge:{clear(){}},opacity:new Opacity(),iconOpacity:new Opacity()});
 const simulation=()=>({animate(){},fruits:[],displayedTick:0});
 const owner={node,simulation:simulation(),powerups:{shake:button(),remove:button(),node(){},setArt(){},update(){}},
  network:{receive(){},onDropSubmitted(){},command(){}},render(){},end(){},update(){},bindSimulation(value){return value}};
 return{...apis.GameFrameProfile,...apis.FrameProfile,owner,game,director,simulation};
}
test('normal-game diagnostic is unavailable outside Debug and never installs itself by default',()=>{
 const f=fixture(false);assert.equal(f.diagnosticConfig(),null);assert.equal(f.getFrameProfile(),null);
});
test('background cleanup restores methods, setters and listeners without wrapping the independently instrumented player clock',()=>{
 const f=fixture(),o=f.owner,update=o.update,end=o.end,receive=o.network.receive,opacity=o.powerups.shake.opacity;
 f.attachGameFrameProfile(o,{userId:'perf_test'});assert.ok(f.getFrameProfile());assert.notEqual(o.update,update);assert.notEqual(o.end,end);
 const replacement=f.simulation(),animate=replacement.animate;o.bindSimulation(replacement);assert.equal(replacement.animate,animate);
 f.game.emit('hide');assert.equal(f.getFrameProfile(),null);assert.equal(o.update,update);assert.equal(o.end,end);assert.equal(o.network.receive,receive);
 assert.equal(replacement.animate,animate);assert.equal(Object.hasOwn(opacity,'opacity'),false);
 assert.ok(Array.from(f.game.events.values()).every(list=>list.length===0));assert.ok(Array.from(f.director.events.values()).every(list=>list.length===0));
 f.game.emit('hide');o.node.emit('destroyed');assert.equal(f.getFrameProfile(),null);
});
