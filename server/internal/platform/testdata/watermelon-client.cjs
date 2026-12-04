// Runs the exact compiled Cocos network client against the real V2 gateway.
const assert=require('node:assert/strict'),path=require('node:path');
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>input+=v);
process.stdin.on('end',()=>run(JSON.parse(input)).catch(e=>{console.error(e.stack||e.message);process.exitCode=1}));
async function run(config){
 const {NetworkSession}=require(path.join(config.client,'network/NetworkSession'));
 const {ClientBoard}=require(path.join(config.client,'network/ClientBoard'));
 const {platformNetwork}=require(path.join(config.client,'network/PlatformWire'));
 const {PlatformHost}=require(path.join(config.client,'platform/PlatformHost'));
 const sessions=[],published=[];
 const wait=async(predicate,label)=>{const until=Date.now()+10000;while(!predicate()){if(Date.now()>until)throw Error('Timed out: '+label);await new Promise(r=>setTimeout(r,20));}};
 const create=(uid,credentials)=>{
  const v=platformNetwork({hostContract:2,environment:'test',appId:'10000001',mgId:'20000003',module:'watermelon',endpoint:config.endpoint,roomId:config.roomId,sessionId:credentials.ID,token:credentials.Ticket,expectedUserId:uid,clientId:'client-'+uid,generation:1});
  const storage=new Map(),s=new NetworkSession({platform:v,server:config.endpoint.replace(/^ws/,'http').replace('/v2/ws',''),allowLoopbackHttp:true,userId:uid,nickname:uid},{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)});
  const events=[];let handler;
  global.cocosGameRuntime={context:()=>({platform:{}}),attach(fn){handler=fn;return()=>{handler=undefined}},event:e=>events.push(e),ready(){},released(){}};
  const host=new PlatformHost(v,{ticket:token=>s.updateTicket(token),command:(kind,payload)=>s.command(kind,payload),sync:()=>s.sync(),audio(){},destroy:()=>s.dispose(),viewport(){}});
  s.sdk=(name,payload)=>handler({type:'platform',event:'platform',payload:{schema:2,type:'command',context:require(path.join(config.client,'network/PlatformWire')).platformScope(v),payload:{name,payload}}});
  s.sdkPlayer=(uid,state)=>events.findLast(e=>e.type==='player-state'&&e.payload.uid===uid&&e.payload.state===state)?.payload.value;
  s.sdkGame=()=>events.findLast(e=>e.type==='game-state')?.payload.value;
  let board = s.board = new ClientBoard(false);
  let watchBoard = s.watchBoard = new ClientBoard(true);
  let watchKey = '';
  let pending;
  let sentAt = 0;
  let dueAt = 0;
  let playerGaps = 0;
  s.playerGaps = () => playerGaps;
  const receiveBoards = () => {
   if (!s.ready) {
    board.requireBaseline();
    pending = undefined;
    if (!s.retainingWatch) return;
   }
   if (watchKey !== s.watch?.subscriptionId) {
    watchKey = s.watch?.subscriptionId;
    watchBoard = s.watchBoard = new ClientBoard(true);
    watchBoard.onGap = () => s.sync();
   }
   if (s.watch?.clientBoard) watchBoard.accept(s.watch.clientBoard);
   if (!s.ready || !s.clientSelf) return;
   if (s.clientSelf.matchId !== board.matchId) {
    board = s.board = new ClientBoard(false);
    board.onGap = () => { playerGaps++; s.sync(); };
   }
   if (s.clientSelf.reset && board.awaitingBaseline) {
    pending = undefined;
    dueAt = 0;
   }
   board.accept(s.clientSelf, s.pendingClientAction);
  };
  s.onChange = receiveBoards;
  const clientTimers = setInterval(() => {
   if (s.ready || s.retainingWatch) watchBoard.advance();
   if (!s.ready) return;
   board.advance();
   if (s.busy || !board.core || board.status !== 'playing' || board.awaitingBaseline || !board.hasAppliedActions) return;
   if (!pending) {
    if (board.stateSeq !== 0 && board.core.phase !== 'over' && Date.now() < dueAt) return;
    pending = {stateSeq:board.stateSeq+1,includedActionSeq:board.appliedSeq,tick:board.core.ticks,state:board.core.save()};
    sentAt = 0;
   }
   if (Date.now() - sentAt >= 1000 && s.reportCheckpoint(board.matchId,pending)) sentAt = Date.now();
  }, 16);
  s.stopClientTimers = () => clearInterval(clientTimers);
  s.prepareAction = (kind,args) => board.describe(kind,args);
  s.onActionSubmitted = command => board.submit(command);
  s.onCheckpointAck = seq => {
   if (seq !== pending?.stateSeq) return;
   board.checkpointAcknowledged(seq);
   pending = undefined;
   dueAt = sentAt + 1000;
  };
  s.platformHost=host;s.onPublicEvent=e=>{published.push(e);host.event(e)};sessions.push(s);return s;
 };
 try {
  const owner=create('owner',config.owner),viewer=create('viewer',config.viewer);
  await wait(()=>owner.ready&&viewer.ready&&owner.room&&viewer.room,'V2 first state');
  assert.equal(viewer.room.host,'owner');assert.equal(owner.room.mode,'multiplayer');assert.equal(viewer.clientSelf,null);
  owner.sdk('app_common_self_ready',{isReady:true});
  await wait(()=>!owner.busy&&owner.room.players[0].ready,'owner ready before another join');
  viewer.sdk('app_common_self_in',{isIn:true,seatIndex:-1,teamId:1});
  await wait(()=>!viewer.busy&&owner.room.players.some(p=>p.id==='viewer'),'join default multiplayer without reselecting mode');
  assert.equal(owner.room.players.find(p=>p.id==='owner').ready,true,'join preserves another ready player');
  viewer.sdk('app_common_self_in',{isIn:false});
  await wait(()=>!viewer.busy&&owner.room.players.filter(p=>!p.left).length===1,'viewer leaves waiting room');
  assert.equal(owner.room.players.find(p=>p.id==='owner').ready,true,'leave preserves another ready player');
  viewer.sdk('app_common_self_in',{isIn:true});
  await wait(()=>!viewer.busy&&owner.room.players.some(p=>p.id==='viewer'&&!p.left),'viewer explicitly rejoins');
  assert.equal(owner.command('set_mode',{mode:'single'}),true);
  await wait(()=>!owner.busy&&owner.room.mode==='single'&&owner.room.players.length===1,'single clears other seats');
  await wait(()=>viewer.room.matchId===owner.room.matchId,'viewer leaves the previous match');
  assert.equal(owner.room.phase,'waiting');owner.sdk('app_common_self_playing',{isPlaying:true});
  await wait(()=>!owner.busy&&owner.board.ready,'own private baseline');
  assert.ok(owner.board.core);assert.equal(viewer.clientSelf,null);
  await wait(()=>owner.sdkPlayer('owner','mg_common_player_playing')?.isPlaying===true,'SDK authoritative start callback');
  assert.equal(owner.command('drop',{x:200}),true);
  await wait(()=>!owner.busy&&owner.board.core?.drops===1,'client drop receipt');
  owner.lastHeartbeat=0;owner.tick();
  await new Promise(r=>setTimeout(r,250));
  assert.equal(owner.clientSelf.reset,false,'lease heartbeat must preserve presentation cursor');
  await wait(()=>viewer.room.matchId===owner.room.matchId,'viewer next match');
  await wait(()=>viewer.watch?.targetUserId==='owner','automatic single-player spectator subscription');
  await wait(()=>viewer.watchBoard.core?.fruits.length===1,'confirmed spectator board');
  assert.equal(viewer.clientSelf,null);
  const serialized=JSON.stringify(viewer.watch.clientBoard);
  assert.ok(Number.isInteger(viewer.watchBoard.core.currentLevel)&&Number.isInteger(viewer.watchBoard.core.nextLevel),'public confirmed fruit preview');
  for(const secret of ['operationId','sessionId','clientId','token'])assert.equal(serialized.includes(secret),false,secret);
  for(const event of published)for(const secret of ['checkpoint','randomState','"token"','"fruits"'])assert.equal(JSON.stringify(event).includes(secret),false,'public bridge '+secret);
  const previousSubscription=viewer.watch.subscriptionId;
  const previousWatchBoard=viewer.watchBoard, watchSocket=viewer.socket, watchSync=[];
  viewer.onSyncDiagnostic=event=>watchSync.push(event);
  viewer.updateTicket(config.viewer.Ticket);
  await wait(()=>viewer.ready&&watchSync.some(event=>event.event==='renewal_retained'),'spectator retained renewal');
  assert.equal(viewer.socket,watchSocket);
  assert.equal(viewer.watchBoard,previousWatchBoard);
  assert.equal(viewer.watch.subscriptionId,previousSubscription);
  assert.equal(viewer.watch.targetUserId,'owner');
  assert.deepEqual(watchSync.map(event=>event.event),['renewal_retained']);
  // Own-board renewal continues to reconcile through a private baseline.
  owner.updateTicket(config.owner.Ticket);await wait(()=>owner.ready&&owner.board.ready&&owner.board.core?.drops===1,'renewal sync');
  // Drop the original send before it reaches Go. The real reconnect returns a
  // baseline without the action. The original ID must execute at its old tick.
  await wait(()=>owner.board.core.canDrop,'next drop cooldown');
  const oldCore = owner.board.core, oldSocket = owner.socket;
  const playerSync=[];
  owner.onSyncDiagnostic=event=>playerSync.push(event);
  const send = oldSocket.send.bind(oldSocket);
  let originalRequest;
  oldSocket.send = data => {
   const packet = JSON.parse(data);
   if (!originalRequest && packet.type === 'command' && packet.command.kind === 'drop') {
    originalRequest = packet.command;
    return;
   }
   send(data);
  };
  assert.equal(owner.command('drop',{x:360}),true);
  assert.ok(originalRequest);
  oldSocket.close();
  await wait(()=>owner.board.core!==oldCore&&owner.board.core.ticks===originalRequest.tick&&
   owner.pendingClientAction?.operationId===originalRequest.operationId&&!owner.board.ready,'recovery waits at unconfirmed action');
  await wait(()=>!owner.busy&&owner.board.ready&&owner.board.core?.drops===2,'original drop retry applied once');
  assert.equal(owner.playerGaps(),0,'retry must not force another baseline');
  assert.deepEqual(playerSync.filter(event=>event.event==='sync_request').map(event=>[event.reason,event.syncOrdinal]),[['reconnect',1]]);
  assert.equal(owner.board.appliedSeq,2);
  owner.sdk('app_common_self_in',{isIn:false});
  await wait(()=>!owner.busy&&viewer.room.phase==='finished'&&!viewer.room.host,'finished room without successor');
  const finishedMatch=viewer.room.matchId;
  await wait(()=>owner.sdkPlayer('owner','mg_common_player_in')?.isIn===false,'SDK authoritative leave callback');
  viewer.sdk('app_common_self_in',{isIn:true});
  await wait(()=>!viewer.busy&&viewer.room.host==='viewer'&&viewer.room.matchId!==finishedMatch,'explicit spectator takeover');
  assert.equal(viewer.room.phase,'waiting');assert.equal(viewer.watch,null);
  assert.equal(viewer.command('set_mode',{mode:'multiplayer'}),true);
  await wait(()=>!viewer.busy&&viewer.room.mode==='multiplayer'&&owner.room.mode==='multiplayer','multiplayer waiting');
  owner.sdk('app_common_self_in',{isIn:true});
  await wait(()=>!owner.busy&&owner.sdkPlayer('owner','mg_common_player_in')?.isIn===true&&viewer.room.players.filter(p=>!p.left).length===2,'SDK join confirmation');
  owner.sdk('app_common_self_ready',{isReady:true});
  await wait(()=>!owner.busy&&owner.sdkPlayer('owner','mg_common_player_ready')?.isReady===true,'SDK ready confirmation');
  viewer.sdk('app_common_self_ready',{isReady:true});
  await wait(()=>!viewer.busy&&viewer.room.players.every(p=>p.ready),'all ready');
  viewer.sdk('app_common_self_playing',{isPlaying:true});
  await wait(()=>!viewer.busy&&owner.sdkPlayer('owner','mg_common_player_playing')?.isPlaying===true,'SDK multiplayer start');
  owner.sdk('app_common_self_in',{isIn:false});
  await wait(()=>!owner.busy&&owner.sdkPlayer('owner','mg_common_player_in')?.isIn===false,'SDK multiplayer leave');
  assert.equal(owner.sdkGame().gameState,2);assert.equal(owner.sdkPlayer('owner','mg_common_player_playing').isPlaying,false);
  assert.equal(owner.sdkPlayer('viewer','mg_common_player_playing').isPlaying,true);
  viewer.sdk('app_common_self_in',{isIn:false});
  await wait(()=>!viewer.busy&&!owner.room.host&&owner.room.phase==='finished','finish before capacity baseline');
  owner.sdk('app_common_self_in',{isIn:true});await wait(()=>!owner.busy&&owner.room.host==='owner','new host for baseline');
  const extra=config.participants.map(v=>create(v.uid,v));
  await wait(()=>extra.every(s=>s.ready&&s.room),'eight additional authenticated connections');
  const players=[owner,viewer,...extra.slice(0,6)],observers=extra.slice(6);
  await wait(()=>players.every(s=>s.room.matchId===owner.room.matchId),'new waiting match on every connection');
  for(const player of players.slice(1)){
   player.sdk('app_common_self_in',{isIn:true});
   await wait(()=>!player.busy&&player.sdkPlayer(player.config.userId,'mg_common_player_in')?.isIn===true,'capacity join '+player.config.userId);
  }
  await wait(()=>players.every(s=>s.room.players.filter(p=>!p.left).length===8),'eight participant states');
  for(const player of players){player.sdk('app_common_self_ready',{isReady:true});await wait(()=>!player.busy&&player.sdkPlayer(player.config.userId,'mg_common_player_ready')?.isReady===true,'capacity ready');}
  await wait(()=>owner.room.players.every(p=>p.ready),'capacity all ready');
  owner.sdk('app_common_self_playing',{isPlaying:true});
  // Private start baselines can precede the throttled public room state.
  // Wait for both confirmations before exercising the production drop guard.
  await wait(()=>players.every(s=>!s.busy&&s.board.ready&&s.room?.phase==='playing'&&s.room.players.find(p=>p.id===s.config.userId)?.status==='playing'),'capacity authoritative private and public baselines');
  await wait(()=>observers.every(s=>s.watch?.targetUserId==='owner'),'multiplayer spectators default to first game seat');
  for(const player of players)assert.equal(player.command('drop',{x:200}),true,'capacity drop '+player.config.userId);
  await wait(()=>players.every(s=>!s.busy&&s.board.core?.drops===1),'eight client drop receipts');
  for(const [i,observer] of observers.entries()){
   assert.equal(observer.watchPlayer(players[i].config.userId),true);
   assert.equal(observer.sdkPlayer(observer.config.userId,'mg_common_player_in').isIn,false);
  }
  await wait(()=>observers.every(s=>s.watchBoard.core?.fruits.length===1),'two confirmed spectator boards');
  for(const observer of observers){assert.equal(observer.clientSelf,null);assert.equal(JSON.stringify(observer.watch.clientBoard).includes('checkpoint'),false);}
  let attempts = 0, admitted = 0;
  const burstStart = Date.now();
  const counts = players.map(() => 0);
  for (let press = 0; press < 40; press++) {
   for (let index = 0; index < players.length; index++) {
    attempts++;
    const player = players[index];
    if (player.command('drop', { x: 100 + 48 * ((press + index) % 8) })) {
     admitted++;
     counts[index]++;
    }
   }
   await new Promise(resolve => setTimeout(resolve, Math.max(0, burstStart + (press + 1) * 50 - Date.now())));
  }
  await wait(() => players.every(s => !s.busy), 'burst receipts');
  players.forEach((player, index) => assert.equal(player.board.core.drops, 1 + counts[index], 'one local drop per forwarded input'));
  await new Promise(resolve => setTimeout(resolve, 450));
  players.forEach((player, index) => assert.equal(player.board.core.drops, 1 + counts[index], 'blocked presses never queue later drops'));
  assert.ok(admitted > 0 && admitted < attempts);
  console.log(JSON.stringify({ targetAttemptsPerSecond: 20, players: players.length, observers: observers.length, attempts, admitted, counts }));
  console.log('Basic load: 8 participants, 2 spectators, SDK join/ready/start, 8 client drops and confirmed watch streams passed (no production capacity claim)');
  console.log('Cocos V2 client: Runtime SDK commands and authoritative callbacks, trusted owner, single/multi start, client drop, spectator renewal passed');
 } finally {for(const s of sessions){s.stopClientTimers();s.platformHost.release();s.dispose();}delete global.cocosGameRuntime;}
}
