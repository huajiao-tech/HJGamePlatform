const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const root=path.resolve(__dirname,'../..');
function load(game,extras={}) {
  const file=path.join(root,game,'assets/scripts/ConnectionDiscovery.ts');
  const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,Promise,...extras});return exports;
}
const config={endpoint:'wss://platform.test.example/v2/ws',token:'ticket',sessionId:'session'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
for(const game of ['game']) {
  test(`${game}: field and old-SDK lookup choose identical cross-origin endpoint`,async()=>{
    const {ConnectionDiscovery,connectionURL}=load(game),ready=[],errors=[],calls=[];
    const target='wss://billiards.example/billiards/v2/ws';
    const d=new ConnectionDiscovery(c=>ready.push(c),c=>errors.push(c),(url)=>{calls.push([url]);return {promise:Promise.resolve(target),cancel(){}}});
    d.load({...config,wss_endpoint:target});await flush();assert.equal(calls.length,0);assert.equal(ready[0].endpoint,target);
    d.load(config);await flush();assert.equal(ready[1].endpoint,target);assert.equal(ready[1].wss_endpoint,target);
    assert.deepEqual(calls,[['https://platform.test.example/v2/sdk/session/connection']]);
    assert.equal(connectionURL('wss://prod.example:443/v2/ws'),'https://prod.example:443/v2/sdk/session/connection');assert.deepEqual(errors,[]);
  });
  test(`${game}: query failure and invalid explicit field never connect to the original endpoint`,async()=>{
    const {ConnectionDiscovery}=load(game),ready=[],errors=[];let queries=0;
    const d=new ConnectionDiscovery(c=>ready.push(c),c=>errors.push(c),()=>{queries++;return {promise:Promise.reject(Error('failed')),cancel(){}}});
    d.load(config);await flush();d.load({...config,wss_endpoint:''});await flush();
    assert.equal(queries,1);assert.equal(ready.length,0);assert.equal(errors.length,2);
  });
  test(`${game}: ticket rotation, replacement and cancellation fence late results`,async()=>{
    const {ConnectionDiscovery}=load(game),ready=[],errors=[],requests=[];
    const d=new ConnectionDiscovery(c=>ready.push(c),c=>errors.push(c),(url)=>{
      const r={aborted:false};r.promise=new Promise((resolve,reject)=>Object.assign(r,{resolve,reject}));r.cancel=()=>r.aborted=true;requests.push(r);return r;
    });
    d.load(config);d.ticket('new-ticket');assert.equal(requests.length,1);assert.equal(requests[0].aborted,false);
    requests[0].resolve('wss://game.example/new');await flush();
    assert.equal(ready.length,1);assert.equal(ready[0].token,'new-ticket');assert.equal(ready[0].endpoint,'wss://game.example/new');
    d.load(config);d.cancel();requests[1].reject(Error('late'));await flush();assert.equal(ready.length,1);assert.deepEqual(errors,[]);
  });
  test(`${game}: actual XHR envelope, timeout and abort are handled`,async()=>{
    const requests=[],ready=[],errors=[];
    class XHR {constructor(){requests.push(this);}open(method,url){Object.assign(this,{method,url});}setRequestHeader(name,value){(this.headers??=[]).push([name,value]);}send(body){this.body=body;}abort(){this.onabort();}}
    const {ConnectionDiscovery}=load(game,{XMLHttpRequest:XHR});const d=new ConnectionDiscovery(c=>ready.push(c),c=>errors.push(c));
    d.load(config);assert.deepEqual(JSON.parse(requests[0].body),{game:'billiards'});assert.deepEqual(requests[0].headers,[['Content-Type','application/json']]);Object.assign(requests[0],{status:200,responseText:JSON.stringify({ret_code:0,data:{wss_endpoint:'wss://game.example/new'}})});requests[0].onload();await flush();assert.equal(ready.length,1);
    d.load(config);requests[1].ontimeout();await flush();assert.equal(errors.length,1);assert.equal(ready.length,1);
    d.load(config);Object.assign(requests[2],{status:200,responseText:JSON.stringify({ret_code:0,data:{wss_endpoint:'wss://game.example/new?token=secret'}})});requests[2].onload();await flush();assert.equal(errors.length,2);assert.equal(ready.length,1);
  });
}
