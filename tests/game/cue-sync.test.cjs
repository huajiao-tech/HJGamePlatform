const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const cache={};let timer=0;
function load(name){if(cache[name])return cache[name];const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8'),
 {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,console,require:id=>load(id.slice(2)),setTimeout:()=>++timer,clearTimeout(){}});
 return cache[name]=module.exports;}
const {RemoteCue,validCue}=load('CuePose'),{NetworkSession}=load('NetworkSession');
const {SIMULATION_ID}=load('SimulationIdentity');
const versions={protocol:1,physics:4,rules:1,table:3,simulationId:SIMULATION_ID},matchId='m-11111111111111111111111111111111';
const base={schema:1,versions,id:'room',matchId,revision:4,turnId:2,phase:'aim',seats:['alice','bob'],seatSessions:['alice-session','bob-session'],departed:[false,false],ready:[true,true],
 snapshot:{versions,stateVersion:'3',phase:'AIM',rules:{turn:0,group0:0,group1:0,breaking:false,winner:-1,foul:0,outcome:0},
 balls:Array.from({length:16},(_,id)=>({id,x:.635,y:1.27,active:true}))},trajectory:null,playbackStartMs:0,playbackEndMs:0,deadlineMs:200000};
const pose=(seq,angle=0,pullback=0)=>({matchId,revision:4,turnId:2,seq,dx:Math.cos(angle),dy:Math.sin(angle),pullback,visible:true,userId:'alice',clientId:'alice-session',streamId:'1'});
const close=(a,b)=>assert(Math.abs(a-b)<1e-6,`${a} != ${b}`);
{
 const remote=new RemoteCue();remote.receive(pose(1,Math.PI*179/180),base,100000,100000);
 close(Math.atan2(remote.sample(base,100000).dy,remote.sample(base,100000).dx),Math.PI*179/180);
 remote.receive(pose(2,-Math.PI*179/180,.2),base,100100,100100);
 const half=remote.sample(base,100150);close(Math.abs(Math.atan2(half.dy,half.dx)),Math.PI);close(half.pullback,.1);
 close(remote.sample(base,100200).pullback,.2);
 remote.receive(pose(1,0,1),base,100201,100201);close(remote.sample(base,100201).pullback,.2);
 for(const bad of [{...pose(3),userId:'bob'},{...pose(3),clientId:'old-session'},{...pose(3),turnId:1},{...pose(3),revision:3},{...pose(3),dx:5},{...pose(3),pullback:Infinity}]) {
  remote.receive(bad,base,100202,100202);close(remote.sample(base,100202).pullback,.2);
 }
 assert.equal(remote.sample(base,101600),undefined,'expired pose is hidden');
 remote.receive(pose(3),base,100000,101600);assert.equal(remote.sample(base,101600),undefined,'old server timestamp never refreshes TTL');
 remote.receive({...pose(4),visible:false},base,101601,101601);assert.equal(remote.sample(base,101601),undefined);
 remote.receive(pose(3),base,101602,101602);assert.equal(remote.sample(base,101602),undefined,'late visible cannot undo hide');
 remote.receive(pose(5),base,101603,101603);
 assert.equal(remote.sample({...base,phase:'playing'},101603),undefined,'playing clears cue');
 assert.equal(remote.sample(base,101604),undefined,'switching back does not resurrect old pose');
 for(const mutate of [r=>r.revision++,r=>r.turnId++,r=>r.matchId='m-22222222222222222222222222222222',r=>r.snapshot.rules.turn=1,r=>r.departed[0]=true,r=>r.seatSessions[0]='replacement',r=>r.deadlineMs=1]) {
  const r=structuredClone(base),view=new RemoteCue();view.receive(pose(1),r,100000,100000);mutate(r);assert.equal(view.sample(r,100001),undefined);
 }
 assert.equal(validCue({...pose(1),seq:NaN}),false);
}
class Socket {readyState=1;sent=[];send(s){this.sent.push(JSON.parse(s));}close(){this.readyState=3;}}
function session(user='alice') {
 let now=100000;const socket=new Socket(),events=[];
 const session=new NetworkSession({hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'alice-session',generation:1,expectedUserId:user,endpoint:'wss://test.invalid/v2/ws',roomId:'room',token:'private'},e=>events.push(e),()=>socket,()=>now);
 const response=(type,extra={},requestId)=>socket.onmessage({data:JSON.stringify({type,protocol:2,hostContract:2,serverTimeMs:now,requestId,...extra})});
 socket.onopen();const auth=socket.sent.at(-1),room=structuredClone(base);
 response('authenticated',{userId:user,roomId:'room',expiresAt:500000,mode:versions,matchId,revision:4},auth.requestId);
 if(user==='alice')room.seatSessions[0]=auth.clientId;
 if(user==='bob')room.seatSessions[1]=auth.clientId;
 response('state',{state:room},socket.sent.at(-1).requestId);
 return {session,socket,response,room,events,setNow:v=>{now=v;}};
}
(async()=>{
 for(const user of ['bob','viewer']) {
  const f=session(user),before=f.socket.sent.length;
  f.session.publishCue(1,0,0,true);assert.equal(f.socket.sent.length,before,'only actor may publish');
  f.response('cue_pose',{roomId:'room',cue:pose(1)});assert(f.session.cuePose,'opponent and observer see pose');
  f.response('cue_pose',{roomId:'room',cue:{...pose(2),dx:7}});assert.equal(f.session.connection,'connected','bad presentation cannot fail game');
  f.session.destroy(false);assert.equal(f.session.cuePose,undefined);
 }
 const f=session(),before=f.socket.sent.length;
 for(let t=0;t<=1000;t+=5){f.setNow(100000+t);f.session.publishCue(Math.cos(t/1000),Math.sin(t/1000),t/1000,true);}
 const cues=f.socket.sent.slice(before);assert(cues.length<=16&&cues.length>=14,'changed poses capped at 15Hz');
 assert(cues.every(m=>m.type==='cue_pose'&&m.cue.visible));assert.equal(f.session.requests.size,0,'no cue enters request watchdog');
 assert.equal(f.session.busy,false,'poses never block commands');
 const latest=cues.at(-1).cue;f.setNow(102000);f.session.publishCue(latest.dx,latest.dy,latest.pullback,true);
 assert.equal(f.socket.sent.at(-1).cue.seq,latest.seq+1,'stationary cue heartbeat');
 f.response('cue_pose',{roomId:'room',cue:{...pose(50),clientId:f.room.seatSessions[0]}});assert.equal(f.session.cuePose,undefined,'actor uses local input');
 const shot=f.session.command('shot',{shot:{dx:1,dy:0,power:.5,top:0,side:0}});
 const command=f.socket.sent.at(-1);assert.equal(command.type,'command');assert.equal(f.socket.sent.at(-2).cue.visible,false,'hide precedes shot');
 assert.equal(f.session.requests.size,1,'only shot waits for ACK');
 f.response('ack',{ack:{operationId:command.command.operationId,acceptedRevision:5}},command.requestId);await shot;
 f.session.destroy(false);
 const hidden=session();hidden.session.publishCue(1,0,.2,true);hidden.session.hideCue();assert.equal(hidden.socket.sent.at(-1).cue.visible,false);
 const count=hidden.socket.sent.length;hidden.session.hideCue();assert.equal(hidden.socket.sent.length,count,'duplicate hide suppressed');hidden.session.destroy(false);
 console.log('PASS cue sync: actor permission, 15Hz/no ACK, heartbeat, hide-before-shot, opponent/viewer, shortest-angle interpolation, TTL, identity/revision/turn/session fencing');
})().catch(e=>{console.error(e);process.exitCode=1;});
