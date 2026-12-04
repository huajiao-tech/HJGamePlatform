const {test}=require('node:test');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const m={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/launcher/LauncherProtocol.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports:m.exports,module:m});
const context={protocolVersion:1,gameId:'audio-probe',launchId:'probe',sessionId:'session',seq:1,bundleRoot:'/private/cache/bundle',bundleName:'audio-probe',entryScene:'Main',version:'1.0.0',platform:{}};
function fixture(platform={}){
 const audio=[],events=[];let api,completed;
 const protocol=new m.exports.LauncherProtocol({audio:s=>audio.push(JSON.parse(JSON.stringify(s))),send:()=>{},installApi:v=>api=v,load:(_c,_x,done)=>{completed=done;}});
 const command=(type,more={})=>protocol.receive(JSON.stringify({type,gameId:context.gameId,sessionId:context.sessionId,seq:context.seq,...more}));
 command('load',{context:{...context,platform}});
 return {audio,events,command,api,complete:()=>completed()};
}
test('private sound state applies before scene loading; late games need no new API',()=>{
 const f=fixture({soundEnabled:false,volume:.4});assert.deepEqual(f.audio[0],{enabled:false,volume:.4,paused:false});
 assert.equal('state' in f.api,false);f.command('platform',{event:'set-audio',payload:{enabled:true}});
 f.command('platform',{event:'set-audio',payload:{volume:.25}});assert.deepEqual(f.audio.at(-1),{enabled:true,volume:.25,paused:false});
});
test('wrong session, invalid payload and post-destroy callbacks cannot change sound state',()=>{
 const f=fixture();const before=f.audio.length;
 f.command('pause',{sessionId:'old'});f.command('setAudio',{enabled:'false'});assert.equal(f.audio.length,before);
 f.command('destroy');const count=f.audio.length;assert.equal(f.audio.at(-1).paused,true);
 f.command('resume');f.command('platform',{event:'set-audio',payload:{enabled:true}});assert.equal(f.audio.length,count);
});
test('mute, volume and visibility retain existing public game events',()=>{
 const f=fixture();f.api.attach(e=>f.events.push(e.type));
 f.command('setAudio',{enabled:false});assert.equal(f.audio.at(-1).enabled,false);
 f.command('platform',{event:'set-audio',payload:{volume:.5}});f.command('pause');assert.equal(f.audio.at(-1).paused,true);
 f.command('resume');assert.deepEqual(f.audio.at(-1),{enabled:false,volume:.5,paused:false});
 assert.deepEqual(f.events,['setAudio','platform','pause','resume']);
});
test('destroy stops generic sound even when a game has no event handler',()=>{
 const f=fixture();f.complete();f.command('destroy');assert.equal(f.audio.at(-1).paused,true);
});
test('a fresh session resets prior mute and volume; invalid volume cannot poison state',()=>{
 const f=fixture();f.command('platform',{event:'set-audio',payload:{enabled:false,volume:0}});
 const fresh=fixture();assert.deepEqual(fresh.audio[0],{enabled:true,volume:1,paused:false});
 fresh.command('platform',{event:'set-audio',payload:{volume:'bad'}});assert.equal(fresh.audio.at(-1).volume,1);
});
