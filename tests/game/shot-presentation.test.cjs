// Real coordinator + transport with controlled clocks and immutable prediction prefixes.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    const m = {exports:{}};
    const js = ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    vm.runInNewContext(js,{module:m,exports:m.exports,console,setTimeout,clearTimeout,require:id=>load(id.slice(2))});
    return cache[name] = m.exports;
}
const {ShotPresentation} = load('ShotPresentation'), {NetworkSession} = load('NetworkSession');
const {SIMULATION_ID} = load('SimulationIdentity'), {validateRoom} = load('AuthorityState');
const versions = {protocol:1,physics:4,rules:1,table:3,simulationId:SIMULATION_ID};
const balls = x => Array.from({length:16},(_,id)=>({id,x:id?.6:x,y:id?1:.4,active:true}));
const before = {versions,stateVersion:'1',phase:'AIM',rules:{turn:0,group0:0,group1:0,breaking:false,winner:-1,foul:0,outcome:0},balls:balls(.2)};
const aim = {schema:1,versions,instanceId:'game-1',id:'room-1',matchId:'m-11111111111111111111111111111111',revision:1,turnId:1,seats:['alice','bob'],ready:[true,true],phase:'aim',snapshot:before,trajectory:null,playbackStartMs:0,playbackEndMs:0,deadlineMs:130000};
const shot = {dx:1,dy:0,power:1,top:0,side:0};
const frames = [ [0,'CUE',.2],[.25,'BALL_CONTACT',.35],[.5,'CUSHION_CONTACT',.5],[1,'SETTLED',.3] ].map(([time,kind,x],i)=>({sequence:i+1,time,kind,ball:0,other:1,balls:balls(x)}));
const after = {...before,stateVersion:'2',rules:{...before.rules,turn:1},balls:balls(.3)};
const trajectory = {matchId:aim.matchId,operationId:'shot-1',turnId:'1',expectedVersion:'1',after,frames,duration:1,respotEight:false};
const playing = {...aim,revision:2,phase:'playing',snapshot:after,trajectory,playbackStartMs:100200,playbackEndMs:101200,deadlineMs:0};
const next = {...playing,revision:3,phase:'aim',turnId:2,deadlineMs:131200};
function fixture(prefixes=[{frames,complete:true,duration:1}], native=true) {
    let now=0, sync=0, starts=0;
    const shown=[],diagnostics=[],defects=[],cancelled=[],out=new Float64Array(80);
    const driver={start(){starts++;return 7;},poll(){return prefixes.shift()??{frames:[],complete:false,duration:-1};},cancel(g){cancelled.push(g);}};
    const p=new ShotPresentation({now:()=>now,serverNow:()=>101000,predictor:()=>native?driver:undefined,scale:()=>300,start(){},present:r=>shown.push(r),diagnostic:e=>diagnostics.push(e),defect:e=>defects.push(e),synchronize(){sync++;}});
    return {p,out,shown,diagnostics,defects,cancelled,advance(ms=16){now+=ms;return p.tick(out);},get sync(){return sync;},get starts(){return starts;}};
}
const ticket={operationId:'shot-1',room:aim,shot};
// Network latency is absent from normal playback time, even if next turn arrived already.
{
 const f=fixture([],false);f.p.receive(playing);f.p.receive(next);
 assert.equal(f.p.latest,next);assert.equal(f.shown.at(-1),playing);
 assert.equal(f.advance(500)[0].kind,'CUE');assert.equal(f.out[0],.2);assert.equal(f.p.seconds,0);
 f.advance(1000);assert(f.p.seconds<=1/30,'long frame advances at most a bounded segment');
 for(let i=0;i<80&&f.p.busy;i++)f.advance();
 assert.equal(f.p.busy,false);assert.equal(f.shown.at(-1),next);assert.equal(f.out[0],.3);
}
// First receipt can already be aim/finished: still render the carried shot from zero.
{
 const f=fixture([],false);f.p.receive(next);assert.equal(f.shown.at(-1).phase,'playing');
 assert.equal(f.advance(500)[0].kind,'CUE');assert.equal(f.out[0],.2);
 for(let i=0;i<80&&f.p.busy;i++)f.advance();assert.equal(f.shown.at(-1),next);
}
// Prediction is visible before ACK, switches at equal p and never repeats old sound events.
{
 const f=fixture();f.p.receive(aim);f.p.start(ticket);assert.equal(f.starts,1);
 assert.equal(f.advance()[0].kind,'CUE');for(let i=0;i<20;i++)f.advance();
 const p=f.p.seconds,x=f.out[0];f.p.receive(next);
 assert.equal(f.p.seconds,p);assert.equal(f.shown.at(-1),aim,'next phase stays queued');assert.equal(f.defects.length,0);
 assert.equal(f.advance(0).length,0);assert.equal(f.out[0],x);
 assert.deepEqual(f.cancelled,[7]);for(let i=0;i<80&&f.p.busy;i++)f.advance();assert.equal(f.shown.at(-1),next);
}
// Available prefix is a buffer limit, not a license to extrapolate or jump to server time.
{
 const f=fixture([{frames:frames.slice(0,2),complete:false,duration:-1}]);f.p.receive(aim);f.p.start(ticket);f.advance();
 for(let i=0;i<30;i++)f.advance();assert.equal(f.p.seconds,.25);
 f.p.receive(playing);assert.equal(f.p.seconds,.25);assert.equal(f.advance(0).length,0);
}
// Authority-first race does not launch or replace playback with a late prediction.
{
 const f=fixture();f.p.receive(playing);f.p.start(ticket);assert.equal(f.starts,0);assert.equal(f.advance()[0].kind,'CUE');
}
// Material divergence records reproducible input and corrects to authority at the same progress.
{
 const bad=structuredClone(frames);bad[1].balls[0].x+=.05;
 const f=fixture([{frames:bad,complete:true,duration:1}]);f.p.receive(aim);f.p.start(ticket);f.advance();for(let i=0;i<18;i++)f.advance();
 const p=f.p.seconds;f.p.receive(playing);assert.equal(f.p.seconds,p);assert.equal(f.defects.length,1);assert.equal(f.defects[0].before,before);assert.equal(f.defects[0].shot,shot);
 f.advance(0);assert(Math.abs(f.out[0]-(.35+(.5-.35)*(p-.25)/.25))<1e-10);
}
// Future unplayed prediction events are discarded without claiming an already displayed defect.
{
 const bad=structuredClone(frames);bad[2].kind='BALL_CONTACT';
 const f=fixture([{frames:bad,complete:true,duration:1}]);f.p.receive(aim);f.p.start(ticket);f.advance();
 f.p.receive(playing);assert.equal(f.p.seconds,0);assert.equal(f.defects.length,0);
 f.p.rejected('shot-1');assert(f.p.busy,'confirmed authority prevents contradictory late rollback');
}
// Definite rejection, instance replacement, destruction and background clean up native work.
{
 const f=fixture();f.p.receive(aim);f.p.start(ticket);f.advance();f.p.rejected('other');assert(f.p.busy);
 f.p.rejected('shot-1');assert(!f.p.busy);assert.equal(f.shown.at(-1),aim);assert.equal(f.sync,1);
 f.p.start(ticket);f.p.receive({...aim,instanceId:'game-2',revision:5});assert(!f.p.busy);
 f.p.start({...ticket,room:{...aim,instanceId:'game-2'}});f.p.suspend();assert(!f.p.busy);f.p.receive(playing);
 f.p.resume(playing);assert(f.p.seconds>=.8,'explicit resume may seek without historical sounds');assert.equal(f.advance(0).length,0);f.p.clear();assert(!f.p.busy);
}
{
 const f=fixture();f.p.receive(aim);f.p.start(ticket);f.advance();
 f.p.receive({...aim,revision:5,phase:'waiting',snapshot:null,trajectory:null,closed:true});
 assert(!f.p.busy);assert.equal(f.shown.at(-1).closed,true);assert.deepEqual(f.cancelled,[7]);
}
// Every queued rod begins at zero; final/waiting UI cannot interrupt the current rod.
{
 const f=fixture([],false), t2={...trajectory,operationId:'shot-2',expectedVersion:'2',turnId:'2',after:{...after,stateVersion:'3'}};
 const playing2={...playing,revision:4,turnId:2,trajectory:t2,snapshot:t2.after};
 f.p.receive(playing);f.p.receive(next);f.p.receive(playing2);f.p.receive({...aim,revision:5,phase:'waiting',snapshot:null,trajectory:null,turnId:0});
 f.advance();for(let i=0;i<80&&f.shown.at(-1)!==playing2;i++)f.advance();
 assert.equal(f.shown.at(-1),playing2);assert.equal(f.p.seconds,0);assert.equal(f.advance()[0].kind,'CUE');
 for(let i=0;i<80&&f.p.busy;i++)f.advance();assert.equal(f.shown.at(-1).phase,'waiting');
}
// Memory overflow is an explicit diagnostic/resync exception, never silent queue trimming.
{
 const f=fixture([],false);f.p.receive(playing);for(let i=0;i<10;i++)f.p.receive({...next,revision:3+i,turnId:2+i});
 assert(f.diagnostics.some(d=>d.event==='presentation_overflow'));
}
assert.throws(()=>validateRoom({...aim,versions:{...versions,simulationId:'sim-wrong'}},aim.id),/unsupported_game_version/);
(async()=>{
 const sockets=[],events=[];
 class Socket{readyState=1;sent=[];send(raw){this.sent.push(JSON.parse(raw));}close(){this.readyState=3;}latest(){return this.sent.at(-1);}respond(type,fields={},q=this.latest()){this.onmessage({data:JSON.stringify({type,protocol:2,hostContract:2,serverTimeMs:100000,requestId:q?.requestId,...fields})});}}
 const s=new NetworkSession({hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint:'wss://localhost/v2/ws',roomId:aim.id,token:'test'},e=>events.push(e),()=>{const socket=new Socket();sockets.push(socket);return socket;},()=>100000);
 try{
  let socket=sockets[0];const handshake=()=>{socket.onopen();socket.respond('authenticated',{mode:versions,userId:'alice',roomId:aim.id,expiresAt:400000,matchId:aim.matchId,revision:1});socket.respond('state',{state:aim});};handshake();
  const promise=s.command('shot',{shot});const command=socket.latest().command;
  assert.equal(events.filter(e=>e.type==='shot-started').length,1,'start follows local send before ACK');
  socket.onclose({code:1006});s.synchronize();socket=sockets[1];handshake();
  assert.equal(socket.latest().command.operationId,command.operationId);assert.equal(events.filter(e=>e.type==='shot-started').length,1);
  assert.equal(events.filter(e=>e.type==='shot-rejected').length,0,'disconnect is uncertain');
  socket.respond('error',{code:'stale_state'});await assert.rejects(promise,/stale_state/);
  assert.equal(events.filter(e=>e.type==='shot-rejected').length,1);
 }finally{s.destroy();}
 console.log('PASS presentation zero start, bounded gaps, prediction/handoff, prefix wait, authority-first, defect, rollback, lifecycle, queued rods, overflow and send/retry/rejection fences');
})().catch(e=>{console.error(e);process.exitCode=1;});
