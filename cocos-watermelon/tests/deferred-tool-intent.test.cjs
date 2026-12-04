const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const file=path.join(__dirname,'../assets/scripts/game/DeferredToolIntent.ts'),api={};
new Function('exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(api);
const {DeferredToolIntent}=api;
function fixture(){const view=new DeferredToolIntent(),scope={session:{},connectionGeneration:2,userId:'me',roomId:'room',matchId:'match'};view.noteDrop(scope,'drop-1');return {view,scope};}
test('one deferred choice toggles or replaces without creating a server operation or changing uses',()=>{
 const {view,scope}=fixture();assert.equal(view.offer('shake',scope,100),'queued');assert.equal(view.current.kind,'shake');
 assert.equal(view.offer('remove',scope,200),'queued');assert.equal(view.current.kind,'remove');assert.equal(view.current.target,null);
 assert.equal(view.offer('remove',scope,300),'cancelled');assert.equal(view.current,null);assert.equal(view.canQueue(scope),true);
 assert.equal(view.offer('shake',scope,400),'queued');assert.equal(view.current.afterDropOperationId,'drop-1');
 assert.equal(view.canFlush,false);view.resolveDrop(scope,'different','accepted');assert.equal(view.canFlush,false);
 view.resolveDrop(scope,'drop-1','accepted');assert.equal(view.canFlush,true);
 const taken=view.consume();assert.equal(taken.kind,'shake');assert.equal(view.consume(),null);assert.equal(view.canQueue(scope),false);
});
test('five-second deadline does not extend with ACK or target changes and never cancels the original command',()=>{
 const {view,scope}=fixture();view.offer('remove',scope,0);view.select({id:'first'});view.resolveDrop(scope,'drop-1','accepted');
 assert.equal(view.reconcile(scope,4999),'valid');view.select({id:'second'});
 assert.equal(view.reconcile(scope,5000),'expired');assert.equal(view.current,null);assert.equal(view.canQueue(scope),true);
 assert.equal(view.offer('shake',scope,6000),'queued');assert.equal(view.current.afterDropOperationId,'drop-1');
});
test('rejected source clears its choice, late unrelated receipts and changed scopes cannot unlock it',()=>{
 const {view,scope}=fixture();view.offer('remove',scope,0);const chosen=view.current;
 for(const patch of [{session:{}},{connectionGeneration:3},{userId:'other'},{roomId:'other'},{matchId:'other'}]){
  view.resolveDrop({...scope,...patch},'drop-1','accepted');assert.equal(view.canFlush,false);
 }
 assert.equal(view.current,chosen);assert.equal(view.resolveDrop(scope,'drop-1','rejected'),true);assert.equal(view.current,null);assert.equal(view.canQueue(scope),false);
 view.noteDrop(scope,'drop-2');view.offer('shake',scope,10);view.resolveDrop(scope,'drop-1','accepted');assert.equal(view.canFlush,false);
 assert.equal(view.reconcile({...scope,matchId:'new'},11),'invalid');assert.equal(view.current,null);assert.equal(view.canQueue(scope),false);
});
test('ready loss clears the local slot and dependency; passing a mutable scope never retargets an existing choice',()=>{
 const {view,scope}=fixture();view.offer('shake',scope,0);scope.matchId='changed';assert.equal(view.reconcile(scope,1),'invalid');
 scope.matchId='match';view.noteDrop(scope,'drop-2');view.offer('remove',scope,2);assert.equal(view.reconcile(null,3),'invalid');assert.equal(view.canQueue(scope),false);
});
test('a proof-only wait accepts one local choice without fabricating a drop receipt',()=>{
 const {view,scope}=fixture();view.clear();assert.equal(view.offer('shake',scope,0),'unavailable');
 assert.equal(view.offer('shake',scope,0,true),'queued');assert.equal(view.current.afterDropOperationId,'');assert.equal(view.canFlush,true);
 assert.equal(view.offer('remove',scope,100,true),'queued');assert.equal(view.current.kind,'remove');
 assert.equal(view.reconcile({...scope,matchId:'other'},101),'invalid');assert.equal(view.canFlush,false);
 view.offer('shake',scope,200,true);assert.equal(view.reconcile(scope,5200),'expired');assert.equal(view.current,null);
 view.noteDrop(scope,'real-drop');view.offer('shake',scope,6000,true);
 assert.equal(view.canFlush,false,'an actual pending drop always retains its receipt fence');
 view.resolveDrop(scope,'real-drop','accepted');assert.equal(view.canFlush,true);
});
