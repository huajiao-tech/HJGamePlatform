const {test}=require('node:test'), assert=require('node:assert/strict');
const {NetworkSession}=require('../temp/core-tests/network/NetworkSession');
const {CORE_ID}=require('../temp/core-tests/network/CoreIdentity');
const {platformNetwork,platformScope,publicRoom}=require('../temp/core-tests/network/PlatformWire');
const {PlatformHost}=require('../temp/core-tests/platform/PlatformHost');
const {SpectatorBoard}=require('../temp/core-tests/network/SpectatorBoard');
const config=()=>({hostContract:2,environment:'test',appId:'live',mgId:'20000003',module:'watermelon',endpoint:'wss://game.example/v2/ws',roomId:'public_instance_1',sessionId:'session',token:'ticket',expectedUserId:'viewer',clientId:'client',generation:1});
test('published Launcher owns host gain and initial mute; the game never squares its volume',t=>{
 const previous=global.cocosGameRuntime, audio=[];let dispatch;
 global.cocosGameRuntime={context:()=>({platform:{soundEnabled:false,volume:.5}}),attach(fn){dispatch=fn;return()=>{}},event(){},released(){}};
 const host=new PlatformHost(config(),{ticket(){},command(){},sync(){},audio:(...state)=>audio.push(state),destroy(){},viewport(){}});
 t.after(()=>{host.release();global.cocosGameRuntime=previous});
 assert.deepEqual(audio,[[false,1]],'initial mute prevents a fake successful BGM start');
 dispatch({type:'setAudio',enabled:true,volume:.5});assert.deepEqual(audio.at(-1),[true,1]);
 dispatch({type:'pause'});assert.deepEqual(audio.at(-1),[false,1]);
 dispatch({type:'resume'});assert.deepEqual(audio.at(-1),[true,1]);
 dispatch({type:'setAudio',volume:0});assert.deepEqual(audio.at(-1),[false,1]);
 dispatch({type:'platform',event:'set-audio',payload:{volume:.2}});assert.deepEqual(audio.at(-1),[true,1]);
 host.release();const count=audio.length;dispatch({type:'setAudio',enabled:false});assert.equal(audio.length,count);
});
test('public playback also covers batched delivery without repeated jitter stalls or private state',()=>{
 const view=new SpectatorBoard(),events=[];view.onDiagnostic=d=>events.push(d.kind);
 const frame=(sequence,ticks)=>({sequence,ticks,score:0,currentLevel:0,nextLevel:1,fruits:[{id:1,level:0,x:ticks,y:100,angle:0,bornAt:0}],events:[]});
 const send=(frames,reset=false)=>view.accept('s',{matchId:'m',status:'playing',ticks:frames.at(-1).ticks,score:0,
  fruits:frames.at(-1).fruits,frameSequence:frames.at(-1).sequence,presentationReset:reset,frames});
 send([frame(1,0)],true);let packet=1,sequence=1,last=0,maxLag=0;
 for(let wall=1;wall<1200;wall++){
  if(wall>=packet*6+[0,1,0,2,1,0][packet%6]){
   const frames=[];for(let i=0;i<3;i++)frames.push(frame(++sequence,packet*6-4+i*2));send(frames);packet++;
  }
  view.advance(1/60);assert.ok(view.displayedTick>=last&&view.displayedTick-last<=1.05000001);last=view.displayedTick;maxLag=Math.max(maxLag,view.lagTicks);
 }
 assert.ok(events.filter(x=>x==='buffering').length<=1);assert.ok(maxLag<=12);
 assert.equal(view.checkpoint,undefined);view.clear();assert.equal(view.targetBufferTicks,6);
});
const room=()=>({id:'public_instance_1',matchId:'match',revision:1,phase:'waiting',mode:'multiplayer',host:'owner',players:[{id:'owner',name:'主持人',score:0,ready:false,status:'waiting',left:false,rank:1}]});

async function spectatorFixture(t, initialRoom, uid='viewer') {
 const oldSocket=global.WebSocket,sockets=[];
 class Socket {static OPEN=1;constructor(){this.readyState=1;this.messages=[];sockets.push(this)}send(raw){this.messages.push(JSON.parse(raw))}close(){}}
 global.WebSocket=Socket;
 const v={...config(),expectedUserId:uid,endpoint:'ws://127.0.0.1:8130/v2/ws'},saved=new Map();
 const session=new NetworkSession({platform:v,server:'https://game.example',allowLoopbackHttp:false,userId:uid,nickname:uid},{getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)});
 t.after(()=>{session.dispose();global.WebSocket=oldSocket});
 await Promise.resolve();await Promise.resolve();let socket=sockets[0];socket.onopen();
 const receive=m=>socket.onmessage({data:JSON.stringify({protocol:2,hostContract:2,roomId:v.roomId,...m})});
 const authenticate=()=>{
  const auth=socket.messages.at(-1);
  receive({type:'authenticated',requestId:auth.requestId,userId:uid,mode:{coreId:CORE_ID,presentationVersion:4,authority:"client",checkpointSchema:3,gameRuleVersion:5}});
  const sync=socket.messages.at(-1);
  receive({type:'state',requestId:sync.requestId,state:{room:session.room||initialRoom,userId:uid}});
 };
 authenticate();
 return {session,socket,receive,authenticate,state:r=>receive({type:'state',state:{room:r,userId:uid}}),
  async reconnect(){socket.onclose();await session.connect();socket=sockets.at(-1);socket.onopen();authenticate();return socket;}};
}

test('single spectator automatically subscribes on first sync and receives committed falling poses',async t=>{
 const initial={...room(),phase:'playing',mode:'single',players:[{...room().players[0],status:'playing',avatarUrl:'https://example.com/owner.png'}]};
 const {session,socket,receive,state}=await spectatorFixture(t,initial);
 const subscription=socket.messages.at(-1).payload;
 assert.equal(subscription.kind,'watch_player');assert.equal(subscription.targetUserId,'owner');
 const { WatermelonSimulation }=require('../temp/core-tests/core/WatermelonSimulation.js');
 const core=new WatermelonSimulation(7);core.drop(200);for(let i=0;i<12;i++)core.step();
 receive({type:'game_event',payload:{kind:'watch_board',matchId:'match',targetUserId:'owner',subscriptionId:subscription.subscriptionId,
  reset:true,serverTimeMs:1200,board:{status:'playing',seed:7,startedAt:1000,revision:1,actionSeq:1,stateSeq:1,
   includedActionSeq:1,state:core.save(),actions:[]}}});
 const board=new SpectatorBoard();board.acceptClient(session.watch.subscriptionId,session.watch.clientBoard);
 assert.equal(board.fruits[0].y,core.fruits[0].y,'reset starts from the latest silent baseline');assert.equal(session.self,null);
 assert.equal(session.room.players[0].avatarUrl,'https://example.com/owner.png');
 const count=socket.messages.length;state({...initial,revision:2});assert.equal(socket.messages.length,count,'room refresh does not resubscribe or reset playback');
});

test('multiplayer default follows seat order rather than score, preserves avatar choice through renewal and resets next round',async t=>{
 const first={...room().players[0],status:'finished',score:1,rank:2},second={...first,id:'second',name:'第二位',status:'playing',score:100,rank:1};
 const initial={...room(),phase:'playing',players:[first,second]};
 const f=await spectatorFixture(t,initial);
 assert.equal(f.session.watch.targetUserId,'owner','the first seat stays default even after a personal finish');
 assert.equal(f.session.watchPlayer('second'),true);const subscription=f.session.watch.subscriptionId;
 f.state({...initial,revision:2});assert.equal(f.session.watch.subscriptionId,subscription);
 f.session.updateTicket('renewed');f.authenticate();
 assert.equal(f.session.watch.targetUserId,'second');assert.notEqual(f.session.watch.subscriptionId,subscription);
 f.state({...initial,revision:3,matchId:'next',phase:'waiting',players:[{...first,status:'waiting'},{...second,status:'waiting'}]});
 assert.equal(f.session.watch,null);
 f.state({...initial,revision:4,matchId:'next'});assert.equal(f.session.watch.targetUserId,'owner');
});

test('same-socket ticket renewal keeps the V4 board, buffered playback and subscription', async t => {
 const initial={...room(),phase:'playing',players:[{...room().players[0],status:'playing'}]};
 const f=await spectatorFixture(t,initial);
 const {WatermelonSimulation}=require('../temp/core-tests/core/WatermelonSimulation.js');
 const player=new WatermelonSimulation(7), spectator=new SpectatorBoard();
 f.session.onChange=()=>{
  const watch=f.session.watch;
  if (!watch) spectator.clear();
  else if (!f.session.ready && !f.session.retainingWatch) spectator.requireBaseline();
  if (watch?.clientBoard) spectator.acceptClient(watch.subscriptionId,watch.clientBoard);
 };
 const subscription=f.session.watch.subscriptionId;
 const receiveBoard=(tick,reset,state)=>f.receive({type:'game_event',payload:{kind:'watch_board',matchId:'match',targetUserId:'owner',
  subscriptionId:subscription,reset,serverTimeMs:1000+tick*1000/60,board:{status:'playing',seed:7,startedAt:1000,revision:1,
   actionSeq:0,stateSeq:1,includedActionSeq:0,committedTick:tick,state,actions:[]}}});
 while(player.ticks<300)player.step();
 receiveBoard(300,true,player.save());
 const oldCore=spectator.simulation.core, oldClock=spectator.simulation.clock;
 const generation=f.session.connectionGeneration, seen=[];
 f.session.onSyncDiagnostic=event=>seen.push(event);
 const sent=f.socket.messages.length;
 f.session.updateTicket('renewed');
 assert.equal(f.session.retainingWatch,true);
 assert.equal(spectator.displayedTick,300);
 const auth=f.socket.messages.at(-1);
 f.receive({type:'authenticated',requestId:auth.requestId,userId:'viewer',matchId:'match',streamRetained:true,
  mode:{coreId:CORE_ID,presentationVersion:4,authority:'client',checkpointSchema:3,gameRuleVersion:5}});
 f.state({...initial,revision:2});
 receiveBoard(396,false);
 assert.equal(f.session.ready,true);
 assert.equal(f.session.watch.subscriptionId,subscription);
 assert.equal(spectator.displayedTick,300);
 assert.equal(spectator.simulation.core,oldCore);
 assert.equal(spectator.simulation.clock,oldClock);
 assert.equal(spectator.simulation.awaitingBaseline,false);
 assert.deepEqual(f.socket.messages.slice(sent).map(value=>value.type),['auth']);
 assert.deepEqual(seen,[{event:'renewal_retained',reason:'ticket_renewal',generation,syncOrdinal:1}]);
 f.session.updateTicket('requires-baseline');
 assert.equal(f.session.retainingWatch,true);
 f.authenticate();
 assert.equal(f.session.ready,true);
 assert.notEqual(f.session.watch.subscriptionId,subscription,'a server that does not confirm retention still restores from a baseline');
});

test('reconnect and a later recovery sync get distinct ordinals on the same new connection', async t => {
 const f=await spectatorFixture(t,{...room(),phase:'playing',players:[{...room().players[0],status:'playing'}]});
 const events=[];
 f.session.onSyncDiagnostic=event=>events.push(event);
 const socket=await f.reconnect();
 f.session.sync('watch_replay_gap');
 const sync=socket.messages.at(-1);
 f.receive({type:'state',requestId:sync.requestId,state:{room:f.session.room,userId:'viewer'}});
 const generation=f.session.connectionGeneration;
 assert.deepEqual(events,[
  {event:'sync_request',reason:'reconnect',generation,syncOrdinal:1},
  {event:'sync_confirmed',reason:'reconnect',generation,syncOrdinal:1},
  {event:'sync_request',reason:'watch_replay_gap',generation,syncOrdinal:2},
  {event:'sync_confirmed',reason:'watch_replay_gap',generation,syncOrdinal:2},
 ]);
});

test('waiting and active participants do not auto-watch; finished participant may select and retain their own board',async t=>{
 const first={...room().players[0],status:'playing'},me={...first,id:'viewer',name:'我',rank:2};
 const f=await spectatorFixture(t,{...room(),players:[{...first,status:'waiting'}]});
 assert.equal(f.session.watch,null);assert.equal(f.session.watchPlayer('owner'),false,'waiting portraits cannot enter a board');
 f.state({...room(),revision:2,phase:'playing',players:[first,me]});assert.equal(f.session.watch,null);
 const finished={...room(),revision:3,phase:'playing',players:[first,{...me,status:'finished'}]};
 f.state(finished);assert.equal(f.session.watch,null,'finishing retains the private board until the player chooses to watch');
 assert.equal(f.session.watchPlayer('viewer'),true);f.state({...finished,revision:4});assert.equal(f.session.watch,null);
 f.session.updateTicket('renewed');f.authenticate();assert.equal(f.session.watch,null,'renewal respects explicit own-board choice');
 f.state({...finished,revision:5,matchId:'next',players:[first]});assert.equal(f.session.watch.targetUserId,'owner');
});

function hostFixture(t) {
 const previous=global.cocosGameRuntime, v=config(), events=[], commands=[];let dispatch, syncs=0;
 global.cocosGameRuntime={context:()=>({platform:{}}),attach(handler){dispatch=handler;return()=>{}},event:e=>events.push(e),ready(){},released(){}};
 const host=new PlatformHost(v,{ticket(){},command:(kind,payload)=>commands.push({kind,payload}),sync(){syncs++},audio(){},destroy(){},viewport(){}});
 t.after(()=>{host.release();global.cocosGameRuntime=previous});
 const message=(type,payload,context=platformScope(v))=>dispatch({type:'platform',event:'platform',payload:{schema:2,type,context,payload}});
 return {host,v,events,commands,message,syncs:()=>syncs};
}
test('participant aim is latest-only at 10Hz and never enters durable operations',async t=>{
 const initial={...room(),phase:'playing',players:[{...room().players[0],status:'playing'}]};
 const f=await spectatorFixture(t,initial,'owner');f.session.self={status:'playing'};
 assert.equal(f.session.sendAim(120,1000),true);assert.equal(f.session.sendAim(240,1050),false);
 assert.equal(f.session.sendAim(240,1100),true);assert.equal(f.session.sendAim(240,1200),false);
 const aims=f.socket.messages.filter(m=>m.payload?.kind==='aim');assert.deepEqual(aims.map(m=>m.payload.x),[120,240]);
 assert.equal(f.session.pending,null);assert.equal(f.session.sendAim(585,1300),false);
 f.session.ready=false;assert.equal(f.session.sendAim(200,1400),false);
});
test('matching watch aim updates without a new board frame and stale subscriptions cannot move the preview',async t=>{
 const f=await spectatorFixture(t,{...room(),phase:'playing',players:[{...room().players[0],status:'playing'}]});
 const watch=f.session.watch,send=(subscriptionId,x)=>f.receive({type:'game_event',payload:{kind:'watch_board',matchId:'match',targetUserId:'owner',subscriptionId,aimX:x,board:null}});
 send(watch.subscriptionId,100);assert.equal(f.session.watch.aimX,100);send('old',500);assert.equal(f.session.watch.aimX,100);
 assert.equal(f.session.command('leave'),false);assert.equal(f.session.error,'','spectator leave is ignored before an identity error can be sent');
});
test('SDK commands enter only the matching live session and keep unsupported control out of gameplay',t=>{
 const f=hostFixture(t), command=(name,payload,context)=>f.message('command',{name,payload},context);
 command('app_common_self_in',{isIn:true,seatIndex:-1,teamId:1});
 command('app_common_self_ready',{isReady:true});command('app_common_self_playing',{isPlaying:true});
 command('app_common_self_in',{isIn:false});f.message('sync',{});
 assert.deepEqual(f.commands,[{kind:'join',payload:{}},{kind:'ready',payload:{ready:true}},{kind:'start',payload:{}},{kind:'leave',payload:{}}]);assert.equal(f.syncs(),1);
 const before=f.commands.length;
 for(const [name,payload] of [['app_common_self_in',{isIn:'true'}],['app_common_self_in',{isIn:true,seatIndex:2}],['app_common_self_in',{isIn:true,teamId:2}],['app_common_self_ready',{isReady:1}],['app_common_self_playing',{isPlaying:false}],['app_common_self_playing',{isPlaying:true,reportGameInfoExtras:'x'}],['set_mode',{}]])command(name,payload);
 for(const key of Object.keys(platformScope(f.v)))command('app_common_self_in',{isIn:true},{...platformScope(f.v),[key]:'obsolete'});
 f.message('sync',{unknown:true});assert.equal(f.syncs(),1);assert.equal(f.commands.length,before);
 f.host.release();command('app_common_self_in',{isIn:true});assert.equal(f.commands.length,before);
});
test('SDK player states come from confirmed membership and personal status, with departed cache entries cleared',t=>{
 const f=hostFixture(t), publish=r=>f.host.event({schema:2,...platformScope(f.v),type:'state',room:publicRoom(r)});
 const player=(uid,state)=>f.events.findLast(e=>e.type==='player-state'&&e.payload.uid===uid&&e.payload.state===state)?.payload.value;
 publish(room());assert.equal(player('owner','mg_common_player_in').isIn,true);
 assert.equal(player('viewer','mg_common_player_in').isIn,false,'initial spectator has an explicit SDK membership state');
 f.message('command',{name:'app_common_self_in',payload:{isIn:false}});
 assert.equal(player('owner','mg_common_player_in').isIn,true,'dispatch alone is not authoritative leave');
 publish({...room(),phase:'playing',players:[{...room().players[0],status:'finished'},{id:'other',status:'playing',left:false,ready:true}]});
 assert.equal(f.events.findLast(e=>e.type==='game-state').payload.value.gameState,2);
 assert.equal(player('owner','mg_common_player_playing').isPlaying,false);assert.equal(player('other','mg_common_player_playing').isPlaying,true);
 publish({...room(),players:[{...room().players[0],left:true}]});
 for(const uid of ['owner','other']){
  assert.equal(player(uid,'mg_common_player_in').isIn,false);assert.equal(player(uid,'mg_common_player_in').seatIndex,-1);
  assert.equal(player(uid,'mg_common_player_ready').isReady,false);assert.equal(player(uid,'mg_common_player_playing').isPlaying,false);
 }
 assert.equal(JSON.stringify(f.events).includes('checkpoint'),false);
 const count=f.events.length;f.host.release();publish(room());assert.equal(f.events.length,count);
});

test('platform config admits only the V2 watermelon scope and secure endpoint',()=>{
 assert.equal(platformNetwork(config()).expectedUserId,'viewer');
 for(const patch of [{mgId:'20000002'},{module:'gomoku'},{appId:undefined},{token:7},{expectedUserId:''},{endpoint:'ws://remote.example/v2/ws'},{endpoint:'wss://game.example/old/ws'},{endpoint:'wss://user@game.example/v2/ws'},{generation:0}])assert.throws(()=>platformNetwork({...config(),...patch}));
 assert.equal(platformNetwork({...config(),endpoint:'ws://127.0.0.1:8130/v2/ws'}).module,'watermelon');
});
test('real session discovers its dedicated socket, then uses V2 auth, durable retry and renewal',async()=>{
 const oldSocket=global.WebSocket,oldXHR=global.XMLHttpRequest,sockets=[],events=[],saved=new Map(),discovery=[];
 const dedicated='wss://realtime.example/watermelon/v2/ws';
 global.XMLHttpRequest=class {
  open(method,url){assert.equal(method,'POST');assert.equal(url,'https://game.example/v2/sdk/session/connection')}
  setRequestHeader(name,value){assert.equal(name,'Content-Type');assert.equal(value,'application/json')}
  send(raw){discovery.push(JSON.parse(raw));this.status=200;this.responseText=JSON.stringify({ret_code:0,data:{wss_endpoint:dedicated}});this.onload()}
 };

 class Socket {static OPEN=1;constructor(url){this.url=url;this.readyState=1;this.messages=[];sockets.push(this)}send(raw){this.messages.push(JSON.parse(raw))}close(){this.closed=true}}
 global.WebSocket=Socket;
 const v=config(),session=new NetworkSession({server:'https://game.example',allowLoopbackHttp:false,userId:'viewer',nickname:'viewer',platform:v},{getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)});
 session.onPublicEvent=e=>events.push(e);
 try {
  await new Promise(setImmediate);const socket=sockets[0];
  assert.deepEqual(discovery,[{game:'watermelon'}]);assert.equal(socket.url,dedicated);
  session.updateTicket('latest-before-open');socket.onopen();
  assert.equal(socket.messages.at(-1).token,'latest-before-open');
  const auth=socket.messages.at(-1);assert.equal(auth.type,'auth');assert.equal(auth.sessionId,'session');assert.equal(auth.hostContract,2);assert.equal(auth.roomId,undefined);assert.equal(auth.coreId,undefined);
  const receive=m=>socket.onmessage({data:JSON.stringify({protocol:2,hostContract:2,...m})});
  receive({type:'authenticated',requestId:auth.requestId,userId:'viewer',roomId:v.roomId,mode:{coreId:CORE_ID,presentationVersion:4,authority:"client",checkpointSchema:3,gameRuleVersion:5}});
  const sync=socket.messages.at(-1);assert.equal(sync.type,'sync');
  receive({type:'state',requestId:sync.requestId,roomId:v.roomId,state:{room:room(),userId:'viewer'}});
  assert.equal(session.ready,true);assert.equal(session.self,null);assert.equal(session.command('create',{mode:'single'}),false);
  assert.equal(session.command('join'),true);const first=socket.messages.at(-1);assert.equal(first.command.roomId,v.roomId);assert.equal(first.command.matchId,'match');
  session.lastSend=0;session.tick();assert.equal(socket.messages.at(-1).command.operationId,first.command.operationId);
  receive({type:'ack',requestId:first.requestId,ack:{operationId:first.command.operationId,roomId:v.roomId,matchId:'match',acceptedRevision:2}});
  receive({type:'state',state:{userId:'viewer',room:{...room(),revision:2,players:[...room().players,{id:'viewer',name:'我',ready:false,left:false,status:'waiting',score:0,rank:2}]}}});
  assert.equal(session.busy,false);session.updateTicket('renewed');assert.equal(socket.messages.at(-1).token,'renewed');assert.equal(session.ready,false);
  receive({type:'state',state:{userId:'viewer',room:room()}});
  assert.equal(events.findLast(e=>e.type==='state').room.revision,2,'discarded old state cannot roll public SDK caches back');
  const published=JSON.stringify(events);for(const secret of ['checkpoint','randomState','"token"','"fruits"'])assert.equal(published.includes(secret),false);
  assert.ok(events.some(e=>e.type==='state'&&e.mgId==='20000003'));
   socket.onclose();
  await session.connect();
  assert.equal(sockets.at(-1).url,dedicated);
  assert.equal(discovery.length,1);
 } finally {session.dispose();global.WebSocket=oldSocket;global.XMLHttpRequest=oldXHR;}
});
test('disposing a session aborts discovery and ignores a late response',async t=>{
 const oldSocket=global.WebSocket,oldXHR=global.XMLHttpRequest;
 let xhr, sockets=0;
 global.WebSocket=class {constructor(){sockets++}};
 global.XMLHttpRequest=class {
  open(){} setRequestHeader(){} send(){xhr=this}
  abort(){this.aborted=true;this.onabort()}
 };
 t.after(()=>{global.WebSocket=oldSocket;global.XMLHttpRequest=oldXHR});
 const session=new NetworkSession({server:'https://game.example',allowLoopbackHttp:false,
  userId:'viewer',nickname:'viewer',platform:config()},{getItem:()=>null,setItem(){},removeItem(){}});
 session.dispose();
 assert.equal(xhr.aborted,true);
 xhr.status=200;
 xhr.responseText=JSON.stringify({ret_code:0,data:{wss_endpoint:'wss://realtime.example/watermelon/v2/ws'}});
 xhr.onload();
 await new Promise(setImmediate);
 assert.equal(sockets,0);
});
test('obsolete subscription cannot repaint a new target, and active player cannot subscribe',()=>{
 const s=Object.create(NetworkSession.prototype),v=config();
 Object.assign(s,{config:{platform:v,userId:'viewer'},room:room(),ready:true,disposed:false,watch:{targetUserId:'second',subscriptionId:'new',board:null},onChange(){}});
 const message={protocol:2,hostContract:2,type:'game_event',roomId:v.roomId,payload:{kind:'watch_board',matchId:'match',targetUserId:'owner',subscriptionId:'old',board:{score:99}}};
 s.receive(message);assert.equal(s.watch.board,null);
 s.receive({...message,payload:{...message.payload,targetUserId:'second',subscriptionId:'new',board:{score:7}}});assert.equal(s.watch.clientBoard.board.score,7);
 s.room.players.push({id:'viewer',status:'playing',left:false});assert.equal(s.watchPlayer('owner'),false);
});
test('spectator interpolates confirmed geometry and never imports another core state',()=>{
 const b=new SpectatorBoard(),fruit={id:1,level:0,x:0,y:10,angle:0,bornAt:0};
 const baseline={matchId:'m',status:'playing',ticks:0,score:0,fruits:[fruit],frameSequence:1,presentationReset:true,checkpoint:{randomState:7},frames:[{sequence:1,ticks:0,score:0,fruits:[fruit],events:[]}]};
 b.accept('first',baseline);
 b.accept('first',{...baseline,ticks:12,frameSequence:3,presentationReset:false,frames:[{sequence:2,ticks:6,score:0,fruits:[{...fruit,x:60}],events:[]},{sequence:3,ticks:12,score:8,fruits:[{...fruit,x:120}],events:[]}]});
 b.advance(.1);assert.equal(b.fruits[0].x,60);assert.equal(b.score,0);assert.equal(b.checkpoint,undefined);
 b.advance(.1);assert.equal(b.score,8);assert.equal(b.fruits[0].x,120);
 b.accept('another-player',null);assert.deepEqual(b.fruits,[]);assert.equal(b.score,0);
 b.clear();assert.deepEqual(b.fruits,[]);
});
test('finished player selecting their own board unsubscribes and leaves the private projection intact',()=>{
 const s=Object.create(NetworkSession.prototype),sent=[],self={matchId:'match',status:'finished',checkpoint:{owned:true}};
 Object.assign(s,{config:{platform:config(),userId:'viewer'},room:{...room(),phase:'playing',players:[...room().players,{id:'viewer',status:'finished',left:false}]},self,
  ready:true,watch:{targetUserId:'owner',subscriptionId:'observing',board:{score:7}},onChange(){},send:(kind,data)=>{sent.push({kind,...data});return true}});
 assert.equal(s.watchPlayer('viewer'),true);assert.equal(s.watch,null);assert.equal(s.self,self);
 assert.deepEqual(sent,[{kind:'game_message',payload:{kind:'unwatch_player',matchId:'match',subscriptionId:'observing'}}]);
});
test('host accepts only scoped ticket events and acknowledges release once after cleanup',()=>{
 const v=config(),callbacks=[],events=[];let handler,releases=0,detaches=0;
 global.cocosGameRuntime={context:()=>({gameId:'watermelon',platform:{network:v}}),attach:fn=>{handler=fn;return()=>detaches++},released:()=>releases++,ready:()=>callbacks.push('ready'),event:e=>events.push(e)};
 try {
  const host=new PlatformHost(v,{ticket:t=>callbacks.push(t),audio:e=>callbacks.push(e),destroy:()=>callbacks.push('cleanup'),viewport(){}});
  handler({type:'platform',event:'platform',payload:{schema:2,type:'ticket',context:{...platformScope(v),sessionId:'old'},payload:{token:'obsolete'}}});assert.deepEqual(callbacks,[true]);
  handler({type:'platform',event:'platform',payload:{schema:2,type:'ticket',context:platformScope(v),payload:{token:'fresh'}}});assert.deepEqual(callbacks,[true,'fresh']);
  handler({type:'platform',event:'set-audio',payload:{enabled:false}});handler({type:'pause'});handler({type:'resume'});assert.equal(callbacks.at(-1),false);handler({type:'destroy'});assert.equal(callbacks.at(-1),'cleanup');assert.equal(releases,0);
  host.release();host.release();assert.equal(releases,1);assert.equal(detaches,1);handler({type:'resume'});assert.equal(callbacks.at(-1),'cleanup');
 } finally {delete global.cocosGameRuntime;}
});


test('spectator fruit previews advance on the same committed presentation frame as the board',()=>{
 const view=new SpectatorBoard();
 const frame=(sequence,ticks,currentLevel,nextLevel)=>({sequence,ticks,currentLevel,nextLevel,score:0,fruits:[],events:[]});
 const board={matchId:'match',status:'playing',reason:'',ticks:0,score:0,currentLevel:2,nextLevel:3,fruits:[],frameSequence:1,presentationReset:true,frames:[frame(1,0,2,3)]};
 view.accept('subscription',board);assert.equal(view.ready,true);assert.equal(view.currentLevel,2);assert.equal(view.nextLevel,3);
 view.accept('subscription',{...board,ticks:6,currentLevel:3,nextLevel:4,presentationReset:false,frameSequence:2,frames:[frame(2,6,3,4)]});
 assert.equal(view.currentLevel,2);assert.equal(view.nextLevel,3,'receipt alone does not reveal the next displayed fruit early');
 view.advance(.1);assert.equal(view.currentLevel,2,'one sample interval still rebuilds the two-interval buffer');
 view.accept('subscription',{...board,ticks:12,currentLevel:4,nextLevel:5,presentationReset:false,frameSequence:3,frames:[frame(3,12,4,5)]});
 view.advance(.1);assert.equal(view.currentLevel,3);assert.equal(view.nextLevel,4);
 view.advance(.1);assert.equal(view.currentLevel,4);assert.equal(view.nextLevel,5);
 view.clear();assert.equal(view.ready,false);
});

test('unchanged public membership emits no repeated SDK state; sync and reconnect republish the full state',t=>{
 const f=hostFixture(t),publish=r=>f.host.event({schema:2,...platformScope(f.v),type:'state',room:publicRoom(r)});
 const states=()=>f.events.filter(e=>e.type==='game-state'||e.type==='player-state');
 publish(room());const initial=states().length;assert.equal(initial,7);
 publish({...room(),revision:2,players:[{...room().players[0],score:99}]});assert.equal(states().length,initial);
 publish({...room(),revision:3,players:[{...room().players[0],ready:true}]});assert.equal(states().length,initial+1);
 f.message('sync',{});publish(room());assert.equal(states().length,initial*2+1);
 f.host.event({schema:2,...platformScope(f.v),type:'connection',state:'connected'});publish(room());assert.equal(states().length,initial*3+1);
});

test('spectator shortest-angle interpolation reuses poses and consumes public effects once; reset is silent',()=>{
 const b=new SpectatorBoard(),events=[];b.onEvents=e=>events.push(...e);
 const fruit={id:1,level:0,x:0,y:10,angle:359*Math.PI/180,bornAt:0};
 const frame=(sequence,ticks,angle,list=[])=>({sequence,ticks,score:sequence,currentLevel:0,nextLevel:1,fruits:[{...fruit,angle}],events:list});
 const board={matchId:'m',status:'playing',ticks:0,score:1,currentLevel:0,nextLevel:1,fruits:[fruit],frameSequence:1,presentationReset:true,frames:[frame(1,0,fruit.angle)]};
 b.accept('s',board);const pose=b.fruits[0];
 const update={...board,presentationReset:false,frameSequence:3,frames:[frame(2,3,Math.PI/180,[{type:'drop',id:1,tick:3,eventId:'drop',operationId:'private'}]),frame(3,6,Math.PI/180)]};
 b.accept('s',update);b.advance(.025);assert.ok(Math.abs(b.fruits[0].angle-2*Math.PI)<1e-8);assert.equal(b.fruits[0],pose);assert.equal(events.length,0);
 b.accept('s',update);b.advance(.025);assert.equal(events.length,1);assert.equal(events[0].operationId,undefined);
 b.accept('s',{...update});assert.equal(events.length,1);
 const reset={...board,ticks:9,frameSequence:4,frames:[frame(4,9,0,[{type:'watermelon',tick:9,eventId:'old'}])]};
 b.accept('s',reset);b.accept('s',{...reset});assert.equal(events.length,1);assert.equal(b.displayedTick,9);
 b.accept('new-target',reset);assert.equal(events.length,1,'target baselines never replay old effects');
});

test('spectator accepts two full authority windows while retaining same-tick event boundaries',()=>{
 const b=new SpectatorBoard(),diagnostics=[],events=[];b.onDiagnostic=d=>diagnostics.push(d);b.onEvents=e=>events.push(...e);
 const frame=(sequence,ticks)=>({sequence,ticks,score:sequence,currentLevel:0,nextLevel:1,fruits:[],
  events:[{type:'watermelon',eventId:'event-'+sequence,tick:ticks}]});
 const baseline={matchId:'m',status:'playing',reason:'',ticks:0,score:0,currentLevel:0,nextLevel:1,fruits:[],
  frameSequence:1,presentationReset:true,frames:[frame(1,0)]};
 b.accept('s',baseline);diagnostics.length=0;
 for(let packet=0;packet<2;packet++){
  const frames=Array.from({length:64},(_,i)=>{const n=packet*64+i;return frame(n+2,Math.floor(n/2)*3+3);});
  b.accept('s',{...baseline,presentationReset:false,frameSequence:frames.at(-1).sequence,frames});
 }
 assert.deepEqual(diagnostics,[]);assert.equal(b.frames.length,129);
 assert.deepEqual(events,[],'future events wait for their display boundary');
 b.advance(.05);
 assert.deepEqual(events.map(e=>e.eventId),['event-2','event-3'],'same-tick confirmed boundaries retain their own events');
 let last=b.displayedTick;for(let i=0;i<220;i++){
  b.advance(1/60);assert.ok(b.displayedTick>=last);assert.ok(b.displayedTick-last<=1.05000001);last=b.displayedTick;
 }
 assert.equal(events.length,128);assert.equal(new Set(events.map(e=>e.eventId)).size,128);
 b.accept('s',{...baseline,presentationReset:false,frameSequence:132,frames:[frame(132,200)]});
 assert.equal(diagnostics.at(-1).reason,'sequence_gap','real missing frames remain fenced');
});

const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('host departure drains a pending join and requires leave receipt plus a fresh correlated state',async t=>{
 const f=await spectatorFixture(t,room());
 assert.equal(f.session.command('join'),true);const join=f.socket.messages.at(-1);
 let completed=false;const departure=f.session.leave().then(code=>{completed=true;return code;});
 assert.equal(f.session.command('join'),false,'new input cannot overtake departure');
 f.receive({type:'ack',requestId:join.requestId,ack:{operationId:join.command.operationId,roomId:f.session.room.id,matchId:'match',acceptedRevision:2}});
 await settle();assert.equal(completed,false);assert.equal(f.socket.messages.at(-1).command.kind,'join');
 const joined={...room(),revision:2,players:[...room().players,{id:'viewer',name:'我',status:'waiting',left:false,ready:false,score:0,rank:2}]};
 f.state(joined);await settle();const sync=f.socket.messages.at(-1);assert.equal(sync.type,'sync');
 f.receive({type:'state',requestId:'old-sync',state:{userId:'viewer',room:joined}});await settle();assert.equal(f.socket.messages.at(-1).type,'sync');
 f.receive({type:'state',requestId:sync.requestId,state:{userId:'viewer',room:joined}});await settle();
 const leave=f.socket.messages.at(-1);assert.equal(leave.command.kind,'leave');
 f.receive({type:'ack',requestId:leave.requestId,ack:{operationId:leave.command.operationId,roomId:joined.id,matchId:'match',acceptedRevision:3}});
 await settle();assert.equal(completed,false,'ACK without corresponding authority state cannot release the host');
 const after=f.socket.messages.at(-1);assert.equal(after.type,'sync');
 f.receive({type:'state',requestId:after.requestId,state:{userId:'viewer',room:joined}});await settle();assert.equal(completed,false,'a state below the receipt revision is insufficient');
 f.state({...joined,revision:3,players:joined.players.map(p=>p.id==='viewer'?{...p,status:'left',left:true}:p)});
 assert.equal(await departure,'left');assert.equal(f.session.command('join'),false,'the confirmed departure remains fenced until release');
});
test('spectator departure requires a new sync and disposal never reports a departure',async t=>{
 const f=await spectatorFixture(t,room());let completed=false;
 const departure=f.session.leave().then(code=>{completed=true;return code;});await settle();
 assert.equal(completed,false);const sync=f.socket.messages.at(-1);assert.equal(sync.type,'sync');
 f.receive({type:'state',requestId:sync.requestId,state:{userId:'viewer',room:room()}});
 assert.equal(await departure,'already_out');assert.equal(f.socket.messages.some(m=>m.command?.kind==='leave'),false);
 const g=await spectatorFixture(t,room());g.session.command('join');const waiting=g.session.leave();
 g.session.dispose();await assert.rejects(waiting,/not_ready/);
});
test('platform host forwards a scoped departure receipt only after the game fence',async t=>{
 const old=global.cocosGameRuntime,events=[];let dispatch,finish;
 global.cocosGameRuntime={context:()=>({platform:{}}),attach(fn){dispatch=fn;return()=>{}},event:e=>events.push(e),released(){}};
 const v=config(),scope=platformScope(v),host=new PlatformHost(v,{ticket(){},command(){throw Error('must use fence')},sync(){},audio(){},destroy(){},viewport(){},leave:()=>new Promise(resolve=>{finish=resolve;})});
 t.after(()=>{host.release();global.cocosGameRuntime=old;});
 const send=(context,payload)=>dispatch({type:'platform',event:'platform',payload:{schema:2,type:'command',context,payload:{name:'app_common_self_in',payload}}});
 send({...scope,roomId:'wrong'},{isIn:false,requestId:'r'});assert.equal(finish,undefined);
 send(scope,{isIn:true,requestId:'r'});assert.equal(finish,undefined);
 send(scope,{isIn:false,requestId:'r'});assert.equal(events.some(e=>e.payload?.state==='gp_host_departure'),false);
 finish('already_out');await settle();const receipt=events.find(e=>e.payload?.state==='gp_host_departure').payload.value;
 assert.deepEqual(receipt,{...scope,requestId:'r',acknowledged:true,code:'already_out'});
});
