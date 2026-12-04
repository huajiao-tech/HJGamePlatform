const path=require('node:path');
const coreBuild=process.env.WATERMELON_TEST_BUILD||path.resolve(__dirname,'../temp/core-tests');
const {test}=require('node:test');const assert=require('node:assert/strict');
const {serverOrigin}=require(path.join(coreBuild,'network/ClientConfig'));
const {NetworkSession}=require(path.join(coreBuild,'network/NetworkSession'));
test('only explicitly configured loopback HTTP is accepted',()=>{
 for(const server of ['http://example.com:80','http://127.0.0.1.evil:8130','http://user@127.0.0.1:8130','https://x/y','file:///x'])assert.throws(()=>serverOrigin({server,allowLoopbackHttp:true}));
 assert.throws(()=>serverOrigin({server:'http://127.0.0.1:8130',allowLoopbackHttp:false}));assert.equal(serverOrigin({server:'https://example.com',allowLoopbackHttp:false}),'https://example.com');

});
test('uncertain drop is persisted, sync precedes replay and score fences ignore older frames',()=>{
 const s=Object.create(NetworkSession.prototype);const writes=[];Object.assign(s,{config:{userId:'me'},pending:null,ready:true,room:{id:'r',matchId:'m',revision:10,phase:'playing',players:[{id:'me',status:'playing',left:false}]},self:{matchId:'m',revision:10,eventRevision:0,stateAgeMs:0,status:'playing'},storage:{setItem:(...v)=>writes.push(v)},key:'test',roomID:'r',onChange:()=>{},onEvents:()=>{},disposed:false,lastHeartbeat:Date.now(),authenticatedAt:Date.now(),socket:{readyState:1,send:v=>writes.push(JSON.parse(v))}});global.WebSocket={OPEN:1};
 assert.equal(s.command('drop',{x:100}),true);const original=s.pending.operationId;assert.equal(s.command('drop',{x:200}),false);
 s.ready=false;s.tick();assert.equal(s.pending.operationId,original);
 s.receive({protocol:1,type:'error',requestId:'heartbeat-id',data:{code:'not_member'}});assert.equal(s.pending.operationId,original);
 s.sync();s.receive({protocol:1,type:'synced',requestId:s.syncRequestId,data:{ok:true}});s.tick();assert.equal(writes.filter(v=>v.type==='command').at(-1).command.operationId,original);
 s.receive({protocol:1,type:'ack',data:{operationId:original,roomId:'r',matchId:'m',acceptedRevision:11}});assert.ok(s.pending);
 s.receive({protocol:1,type:'room_state',data:{id:'r',matchId:'m',revision:11,phase:'playing'}});assert.ok(s.pending);
 s.receive({protocol:1,type:'self_state',data:{matchId:'m',revision:11,eventRevision:0,score:4,stateAgeMs:0}});assert.equal(s.pending,null);
 s.receive({protocol:1,type:'self_state',data:{matchId:'m',revision:9,eventRevision:0,score:0,stateAgeMs:0}});assert.equal(s.self.score,4);
 s.receive({protocol:1,type:'room_state',data:{id:'r',matchId:'next',revision:12,phase:'waiting'}});assert.equal(s.self,null);
 s.receive({protocol:1,type:'self_state',data:{matchId:'m',revision:13,eventRevision:0,score:100,stateAgeMs:0}});assert.equal(s.self,null);
 delete global.WebSocket;
});

function networkFixture({ left = false, phase = 'finished', host = 'me', online = true, pending = null } = {}) {
 const sent = [], saved = []; let closed = 0, sequence = 0;
 const s = Object.create(NetworkSession.prototype);
 const room = { id:'room', matchId:'match', code:'ABC123', revision:10, phase, host,
  players:[{id:'me',name:'我',left,ready:true,status:phase === 'playing' ? 'playing' : 'finished'}] };
 Object.assign(s, { config:{userId:'me'}, room, self:{matchId:'match',revision:10,eventRevision:0,stateAgeMs:0,status:phase === 'playing' ? 'playing' : 'finished'},
  roomID:'room', key:'test', ready:online, synced:online, pending, ackRevision:0, requests:new Map(),
  membershipLostAt:'', disposed:false, generation:1, reconnectAt:Infinity, retryAt:0, lastSend:0,
  lastHeartbeat:Date.now(), authenticatedAt:Date.now(), authRequestId:'', syncRequestId:'', onChange:()=>{}, onEvents:()=>{},
  id:()=>`request-${++sequence}`, storage:{setItem:(_,v)=>saved.push(JSON.parse(v))},
  socket:online ? {readyState:1,send:value=>sent.push(JSON.parse(value)),close:()=>closed++} : null });
 global.WebSocket={OPEN:1};
 return {s,room,sent,saved,closed:()=>closed};
}

test('committed hammer busy rejection has a readable message and resolves the original command',()=>{
 const pending={kind:'shake',operationId:'busy-hammer',roomId:'room',matchId:'match'};
 const f=networkFixture({phase:'playing',pending});
 f.s.receive({protocol:1,type:'error',requestId:pending.operationId,data:{code:'removing'}});
 assert.equal(f.s.error,'锤子正在落下，请稍候');assert.equal(f.s.pending,null);
 delete global.WebSocket;
});

test('finished gameplay rejects new drops and tools before persistence, including a public finish before private state',()=>{
 for(const ended of ['room','private','public'])for(const kind of ['drop','shake','remove_fruit']){
  const f=networkFixture({phase:'playing'});
  if(ended==='room')f.room.phase='finished';
  if(ended==='private')f.s.self.status='finished';
  if(ended==='public')f.room.players[0].status='finished';
  assert.equal(f.s.command(kind,kind==='drop'?{x:120}:kind==='remove_fruit'?{fruitId:1}:{}),false,`${ended}: ${kind}`);
  assert.equal(f.s.pending,null);assert.equal(f.saved.length,0);assert.equal(f.sent.length,0);
 }
 delete global.WebSocket;
});

test('end-of-game rejections resolve in-flight gameplay silently before or after final state',()=>{
 for(const stateFirst of [true,false])for(const kind of ['drop','shake','remove_fruit']){
  const f=networkFixture({phase:'playing'}),resolved=[];
  f.s.onDropResolved=(...args)=>resolved.push(args);
  assert.equal(f.s.command(kind,kind==='drop'?{x:120}:kind==='remove_fruit'?{fruitId:1}:{}),true);
  const pending=f.s.pending;
  const result={...f.room,phase:'finished',revision:11,players:[{...f.room.players[0],status:'finished'}]};
  if(stateFirst){f.s.receive({protocol:1,type:'room_state',data:result});assert.equal(f.s.pending,pending,'final state cannot invent a receipt');}
  f.s.receive({protocol:1,type:'error',requestId:pending.operationId,data:{code:'invalid_drop'}});
  assert.equal(f.s.error,'');assert.equal(f.s.pending,null);assert.equal(f.saved.at(-1).pending,null);
  assert.equal(f.sent.at(-1).type,'sync');
  if(kind==='drop')assert.deepEqual(resolved,[[pending,'rejected','invalid_drop']]);else assert.deepEqual(resolved,[]);
  if(!stateFirst)f.s.receive({protocol:1,type:'room_state',data:result});
  assert.equal(f.s.error,'');assert.equal(f.s.room.phase,'finished');
 }
 delete global.WebSocket;
});

test('timed-out historical members dismiss results locally, online or offline', () => {
 for (const online of [true,false]) {
  const f=networkFixture({left:true,host:'',online});
  assert.equal(f.s.membershipLost,true);assert.equal(f.s.canNextRound,false);assert.equal(f.s.canLeaveLocally,true);
  assert.equal(f.s.command('leave'),true);
  assert.equal(f.s.room,null);assert.equal(f.s.self,null);assert.equal(f.s.roomID,'');assert.equal(f.s.pending,null);
  assert.equal(f.sent.length,0);assert.equal(f.closed(),online ? 1 : 0);
  assert.deepEqual(f.saved.at(-1),{roomID:'',pending:null});
 }
 const orphan=networkFixture({host:''});
 assert.equal(orphan.s.canLeaveLocally,true);assert.equal(orphan.s.command('leave'),true);
 delete global.WebSocket;
});

test('local dismissal fences actual old-socket callbacks before reconnecting without the old room', async () => {
 const f=networkFixture({left:true});const sockets=[];
 class Socket {
  static OPEN=1;
  constructor(){this.readyState=1;this.messages=[];this.closed=false;sockets.push(this);}
  send(value){this.messages.push(JSON.parse(value));}
  close(){this.closed=true;}
 }
 global.WebSocket=Socket;f.s.origin='http://127.0.0.1:8130';f.s.token=async()=>'short-test-token';
 await f.s.connect();const old=sockets[0],generation=f.s.generation;
 assert.equal(f.s.command('leave'),true);
 assert.equal(old.closed,true);assert.equal(f.s.generation,generation+1);assert.equal(f.s.reconnectAt,0);
 old.onmessage({data:JSON.stringify({protocol:1,type:'room_state',data:f.room})});old.onerror();old.onclose();
 assert.equal(f.s.room,null);assert.equal(f.s.status,'连接中');assert.equal(f.s.reconnectAt,0);
 f.s.tick();await Promise.resolve();await Promise.resolve();
 const replacement=sockets[1];assert.ok(replacement);replacement.onopen();
 assert.equal(replacement.messages.at(-1).type,'auth');assert.equal(replacement.messages.at(-1).roomId,'');
 assert.equal(replacement.messages.at(-1).presentationVersion,4);
 f.s.dispose();delete global.WebSocket;
});

test('obsolete token refresh completion cannot authenticate or close a replacement socket or reset its refresh', async () => {
 const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
 for(const outcome of ['resolve','reject']) {
  const pending={kind:'drop',operationId:'unknown-drop',roomId:'room',matchId:'match',x:100};
  const f=networkFixture({phase:'playing',pending});const sockets=[];let resolveOld,rejectOld,resolveFresh;
  class Socket {
   static OPEN=1;
   constructor(){this.readyState=1;this.messages=[];this.closed=false;sockets.push(this);}
   send(value){this.messages.push(JSON.parse(value));}
   close(){this.closed=true;}
  }
  global.WebSocket=Socket;f.s.authenticatedAt=0;f.s.lastSend=Date.now();
  f.s.token=()=>new Promise((resolve,reject)=>{resolveOld=resolve;rejectOld=reject;});
  f.s.tick();assert.equal(f.s.refreshing,true);
  f.s.origin='http://127.0.0.1:8130';f.s.token=async()=>'connection-token';
  await f.s.connect();assert.equal(f.s.refreshing,false);
  const replacement=sockets[0];replacement.onopen();
  replacement.onmessage({data:JSON.stringify({protocol:1,type:'authenticated',requestId:replacement.messages.at(-1).requestId,data:{presentationVersion:4}})});
  replacement.onmessage({data:JSON.stringify({protocol:1,type:'synced',requestId:replacement.messages.at(-1).requestId,data:{ok:true}})});replacement.messages.length=0;
  f.s.authenticatedAt=0;f.s.token=()=>new Promise(resolve=>{resolveFresh=resolve;});
  f.s.tick();assert.equal(f.s.refreshing,true);
  if(outcome==='resolve')resolveOld('obsolete-token');else rejectOld(Error('obsolete timeout'));
  await flush();
  assert.equal(replacement.closed,false);assert.equal(replacement.messages.filter(m=>m.type==='auth').length,0);
  assert.equal(f.s.refreshing,true);assert.equal(f.s.pending,pending);
  resolveFresh('fresh-token');await flush();
  assert.equal(f.s.refreshing,false);assert.equal(replacement.messages.filter(m=>m.type==='auth').length,1);
  assert.equal(replacement.messages.at(-1).token,'fresh-token');assert.equal(f.s.pending,pending);
  assert.equal(replacement.messages.at(-1).presentationVersion,4);
  f.s.dispose();
 }
 delete global.WebSocket;
});

test('current token refresh failure closes only its own connection and preserves an uncertain drop', async () => {
 const pending={kind:'drop',operationId:'unknown-current-drop',roomId:'room',matchId:'match',x:100};
 const f=networkFixture({phase:'playing',pending});let rejectToken;
 f.s.authenticatedAt=0;f.s.lastSend=Date.now();
 f.s.token=()=>new Promise((resolve,reject)=>{rejectToken=reject;});f.s.tick();
 rejectToken(Error('current timeout'));for(let i=0;i<8;i++)await Promise.resolve();
 assert.equal(f.closed(),1);assert.equal(f.s.refreshing,false);assert.equal(f.s.pending,pending);
 delete global.WebSocket;
});

test('only a live finished-room host may request the next round', () => {
 for(const options of [{left:true},{host:'other'},{phase:'playing'},{host:''}]) {
  const f=networkFixture(options);
  assert.equal(f.s.canNextRound,false);assert.equal(f.s.command('next_round'),false);
  assert.equal(f.s.pending,null);assert.equal(f.sent.length,0);
 }
 const host=networkFixture();assert.equal(host.s.canNextRound,true);assert.equal(host.s.command('next_round'),true);
 assert.equal(host.sent.filter(m=>m.type==='command').length,1);
 assert.equal(host.sent.at(-1).command.matchId,'match');
 delete global.WebSocket;
});

test('next-round receipts accept the new match before or after its single/multiplayer room state', () => {
 for(const [mode,phase] of [['single','playing'],['multiplayer','waiting']]) for(const ackFirst of [true,false]) {
  const f=networkFixture();f.room.mode=mode;
  assert.equal(f.s.command('next_round'),true);const pending=f.s.pending;
  const room={...f.room,matchId:'next-match',revision:11,phase,
   players:f.room.players.map(p=>({...p,ready:false,status:phase==='playing'?'playing':'waiting'}))};
  const ack={protocol:1,type:'ack',data:{operationId:pending.operationId,roomId:'room',matchId:'next-match',acceptedRevision:11}};
  const state={protocol:1,type:'room_state',data:room};
  if(ackFirst) {
   f.s.receive(ack);assert.equal(f.s.pending,pending);assert.equal(f.s.ackRevision,11);
   f.s.receive(state);
  } else {
   f.s.receive(state);assert.equal(f.s.pending,pending);
   f.s.receive(ack);
  }
  assert.equal(f.s.pending,null);assert.equal(f.s.room,room);assert.equal(f.s.busy,false);
  assert.equal(f.saved.at(-1).pending,null);
 }
 delete global.WebSocket;
});

test('receipt fences still reject wrong operations/rooms and foreign-match drop or leave acknowledgements', () => {
 const next=networkFixture();next.s.command('next_round');const original=next.s.pending;
 for(const patch of [{operationId:'other-op'},{roomId:'other-room'}]) {
  next.s.receive({protocol:1,type:'ack',data:{operationId:original.operationId,roomId:'room',matchId:'next-match',acceptedRevision:11,...patch}});
  assert.equal(next.s.pending,original);assert.equal(next.s.ackRevision,0);
 }
 for(const kind of ['drop','leave']) {
  const pending={kind,operationId:`pending-${kind}`,roomId:'room',matchId:'match',...(kind==='drop'?{x:100}:{})};
  const f=networkFixture({phase:'playing',pending});
  f.s.receive({protocol:1,type:'ack',data:{operationId:pending.operationId,roomId:'room',matchId:'foreign-match',acceptedRevision:11}});
  assert.equal(f.s.pending,pending);assert.equal(f.s.ackRevision,0);assert.equal(f.s.room,f.room);
 }
 delete global.WebSocket;
});

test('read-only dismissal never discards a same-room or unrelated uncertain operation', () => {
 for(const pending of [
  {kind:'drop',operationId:'unknown-drop',roomId:'room',matchId:'match',x:100},
  {kind:'join',operationId:'unknown-join',code:'654321'},
  {kind:'drop',operationId:'new-room-drop',roomId:'other-room',matchId:'other-match',x:100}
 ]) {
  const f=networkFixture({left:true,online:false,pending});
  assert.equal(f.s.command('leave'),false);assert.equal(f.s.pending,pending);assert.equal(f.s.room,f.room);
  assert.match(f.s.error,/仍待确认/);assert.equal(f.sent.length,0);assert.equal(f.saved.length,0);
 }
 delete global.WebSocket;
});

test('matching not_member rejection resolves only the pending command and makes the result dismissible', () => {
 const f=networkFixture();assert.equal(f.s.command('next_round'),true);const id=f.s.pending.operationId;
 f.s.receive({protocol:1,type:'error',requestId:id,data:{code:'not_member'}});
 assert.equal(f.s.pending,null);assert.equal(f.s.membershipLost,true);assert.equal(f.s.canNextRound,false);
 assert.equal(f.s.canLeaveLocally,true);assert.match(f.s.error,/成员身份已失效/);
 f.sent.length=0;f.s.lastHeartbeat=0;f.s.tick();assert.equal(f.sent.filter(m=>m.type==='heartbeat').length,0);
 assert.equal(f.s.command('leave'),true);assert.equal(f.sent.filter(m=>m.type==='command').length,0);
 delete global.WebSocket;
});

test('read-only results stop heartbeats, while short disconnections retain active membership', () => {
 const readonly=networkFixture({left:true});readonly.s.lastHeartbeat=0;readonly.s.tick();
 assert.equal(readonly.sent.filter(m=>m.type==='heartbeat').length,0);
 const f=networkFixture({phase:'playing'});f.s.ready=false;f.s.synced=false;
 f.s.sync();f.s.receive({protocol:1,type:'synced',requestId:f.s.syncRequestId,data:{ok:true}});f.s.lastHeartbeat=0;f.s.tick();
 assert.equal(f.s.room,f.room);assert.equal(f.s.membershipLost,false);assert.equal(f.sent.filter(m=>m.type==='heartbeat').length,1);
 delete global.WebSocket;
});

test('late old-match heartbeat and command errors cannot invalidate a newer room or clear its pending drop', () => {
 const f=networkFixture({phase:'playing'});f.s.lastHeartbeat=0;f.s.tick();
 const heartbeat=f.sent.find(m=>m.type==='heartbeat').requestId;
 f.s.command('drop',{x:100});const oldOperation=f.s.pending.operationId;
 const newer={...f.room,id:'new-room',matchId:'new-match',revision:1};
 f.s.receive({protocol:1,type:'room_state',data:newer});
 // The old operation has a definitive receipt; a new drop now has its own ID.
 f.s.receive({protocol:1,type:'ack',data:{operationId:oldOperation,roomId:'room',matchId:'match',acceptedRevision:11}});
 f.s.receive({protocol:1,type:'self_state',data:{matchId:'new-match',revision:1,stateAgeMs:0,status:'playing'}});
 assert.equal(f.s.pending,null);assert.equal(f.s.command('drop',{x:200}),true);const pending=f.s.pending;
 for(const requestId of [heartbeat,oldOperation]) f.s.receive({protocol:1,type:'error',requestId,data:{code:'not_member'}});
 assert.equal(f.s.room,newer);assert.equal(f.s.pending,pending);assert.equal(f.s.membershipLost,false);assert.equal(f.s.error,'');
 f.s.receive({protocol:1,type:'error',requestId:oldOperation,data:{code:'recovering'}});
 assert.equal(f.s.pending,pending);assert.equal(f.s.retryAt,0);
 delete global.WebSocket;
});

test('a stale leave receipt and a room-closed notification do not erase another unknown operation', () => {
 const pending={kind:'leave',operationId:'old-leave',roomId:'old-room',matchId:'old-match'};
 const f=networkFixture({phase:'playing',pending});
 f.s.receive({protocol:1,type:'ack',data:{operationId:'old-leave',roomId:'old-room',matchId:'old-match',acceptedRevision:3}});
 assert.equal(f.s.room,f.room);assert.equal(f.s.pending,null);
 f.s.command('drop',{x:100});const drop=f.s.pending;
 f.s.receive({protocol:1,type:'room_closed',data:{ok:true}});
 assert.equal(f.s.pending,drop);assert.equal(f.saved.at(-1).pending.operationId,drop.operationId);
 delete global.WebSocket;
});


test('drop presentation starts once after send and committed events never play in the receive callback', () => {
 const f=networkFixture({phase:'playing'});const started=[],resolved=[],premature=[];
 f.s.onDropSubmitted=c=>started.push(c.operationId);
 f.s.onDropResolved=(c,outcome,code)=>resolved.push({id:c.operationId,outcome,code});
 f.s.onEvents=events=>premature.push(...events);
 assert.equal(f.s.command('drop',{x:120}),true);const command=f.s.pendingDrop;
 assert.deepEqual(started,[command.operationId]);
 f.s.lastSend=0;f.s.tick();assert.deepEqual(started,[command.operationId]);
 f.s.receive({protocol:1,type:'error',requestId:command.operationId,data:{code:'recovering'}});
 assert.deepEqual(resolved,[]);assert.equal(f.s.pendingDrop,command);
 f.s.receive({protocol:1,type:'ack',data:{operationId:command.operationId,roomId:'room',matchId:'match',acceptedRevision:11}});
 assert.deepEqual(resolved,[]);
 f.s.receive({protocol:1,type:'room_state',data:{...f.room,revision:11}});
 f.s.receive({protocol:1,type:'self_state',data:{matchId:'match',revision:11,eventRevision:11,stateAgeMs:0,
  events:[{type:'merge',points:1}],frames:[],frameSequence:1}});
 assert.deepEqual(resolved,[{id:command.operationId,outcome:'accepted',code:undefined}]);
 assert.equal(f.s.pendingDrop,null);assert.deepEqual(premature,[]);
 delete global.WebSocket;
});

test('restored unknown drops do not restart presentation and only definitive rejection resolves it', () => {
 const command={kind:'drop',operationId:'unknown',roomId:'room',matchId:'match',x:120};
 const f=networkFixture({phase:'playing',pending:command});const started=[],resolved=[];
 f.s.onDropSubmitted=c=>started.push(c.operationId);
 f.s.onDropResolved=(c,outcome,code)=>resolved.push({id:c.operationId,outcome,code});
 f.s.tick();assert.deepEqual(started,[]);
 f.s.receive({protocol:1,type:'error',requestId:'unknown',data:{code:'temporarily_unavailable'}});
 assert.deepEqual(resolved,[]);assert.equal(f.s.pendingDrop,command);
 f.s.receive({protocol:1,type:'error',requestId:'unknown',data:{code:'drop_cooldown'}});
 assert.deepEqual(resolved,[{id:'unknown',outcome:'rejected',code:'drop_cooldown'}]);
 assert.equal(f.s.pendingDrop,null);
 delete global.WebSocket;
});

async function connectPresentationSocket(f) {
 const sockets=[];
 class Socket {
  static OPEN=1;
  constructor(){this.readyState=1;this.messages=[];this.closed=false;sockets.push(this);}
  send(value){this.messages.push(JSON.parse(value));}
  close(){this.closed=true;this.readyState=3;}
 }
 global.WebSocket=Socket;
 f.s.origin='http://127.0.0.1:8130';f.s.token=async()=>'presentation-test-token';
 await f.s.connect();
 const socket=sockets.at(-1);socket.onopen();
 const receive=(type,data,requestId)=>{
  const requestType=type==='authenticated'?'auth':type==='synced'?'sync':null;
  if(requestId===undefined&&requestType)requestId=socket.messages.filter(message=>message.type===requestType).at(-1)?.requestId;
  socket.onmessage({data:JSON.stringify({protocol:1,type,requestId,data})});
 };
 return {socket,receive};
}

test('creating a multiplayer room accepts the waiting null board and keeps sync gated until synced', async t => {
 t.after(()=>delete global.WebSocket);
 const f=networkFixture();f.s.room=null;f.s.self=null;f.s.roomID='';
 const {socket,receive}=await connectPresentationSocket(f);
 receive('authenticated',{presentationVersion:4});receive('synced',{ok:true});
 assert.equal(f.s.command('create',{mode:'multiplayer'}),true);const create=f.s.pending;
 const room={...f.room,mode:'multiplayer',phase:'waiting',revision:11,
  players:f.room.players.map(player=>({...player,ready:false,status:'waiting'}))};
 // A successful command sends ACK before flush's room_state/self_state pair.
 receive('ack',{operationId:create.operationId,roomId:room.id,matchId:room.matchId,acceptedRevision:11});
 assert.equal(f.s.pending,create);
 receive('room_state',room);receive('self_state',null);
 assert.equal(f.s.pending,null);assert.equal(f.s.self,null);
 assert.equal(socket.closed,false);assert.equal(f.s.disposed,false);assert.equal(f.s.ready,true);
 assert.equal(f.s.error,'');assert.equal(f.saved.at(-1).pending,null);
 f.s.sync();const syncId=socket.messages.at(-1).requestId;
 receive('room_state',room);receive('self_state',null);
 assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
 assert.equal(f.s.command('ready',{ready:true}),false);
 receive('synced',{ok:true},syncId);
 assert.equal(f.s.ready,true);assert.equal(f.s.synced,true);
 assert.equal(f.s.command('ready',{ready:true}),true);
 assert.equal(socket.messages.at(-1).command.kind,'ready');
 f.s.dispose();
});

test('next-round waiting null states preserve the original operation until its receipt in either delivery order', async t => {
 t.after(()=>delete global.WebSocket);
 for(const ackFirst of [false,true]) {
  const f=networkFixture();f.room.mode='multiplayer';
  const {socket,receive}=await connectPresentationSocket(f);
  receive('authenticated',{presentationVersion:4});receive('synced',{ok:true});
  assert.equal(f.s.command('next_round'),true);const next=f.s.pending;
  const room={...f.room,matchId:'next-match',revision:11,phase:'waiting',
   players:f.room.players.map(player=>({...player,ready:false,status:'waiting'}))};
  const ack={operationId:next.operationId,roomId:room.id,matchId:room.matchId,acceptedRevision:11};
  if(ackFirst)receive('ack',ack);
  receive('room_state',room);receive('self_state',null);
  assert.equal(f.s.self,null);assert.equal(socket.closed,false);assert.equal(f.s.disposed,false);
  assert.equal(f.s.pending,ackFirst?null:next);
  // Reconnect/sync has the same flush ordering, before the synced envelope.
  f.s.sync();const syncId=socket.messages.at(-1).requestId;
  receive('room_state',room);receive('self_state',null);
  assert.equal(f.s.ready,false);assert.equal(f.s.pending,ackFirst?null:next);
  receive('synced',{ok:true},syncId);
  assert.equal(f.s.ready,true);assert.equal(f.s.pending,ackFirst?null:next);
  if(!ackFirst) {
   f.s.lastSend=0;f.s.tick();
   assert.equal(socket.messages.at(-1).command.operationId,next.operationId);
   receive('ack',ack);
  }
  assert.equal(f.s.pending,null);assert.equal(f.saved.at(-1).pending,null);
  receive('self_state',{matchId:'match',revision:12,score:999,stateAgeMs:0});
  assert.equal(f.s.self,null);assert.equal(f.s.disposed,false);
  assert.equal(f.s.command('ready',{ready:true}),true);
  assert.equal(socket.messages.at(-1).command.matchId,'next-match');
  f.s.dispose();
 }
});

test('a waiting null board does not resolve or re-present an unknown prior-match drop during socket sync', async t => {
 t.after(()=>delete global.WebSocket);
 const pending={kind:'drop',operationId:'unknown-prior-drop',roomId:'room',matchId:'old-match',x:120};
 const f=networkFixture({phase:'waiting',pending}),submitted=[],resolved=[];
 f.s.onDropSubmitted=command=>submitted.push(command.operationId);
 f.s.onDropResolved=(...args)=>resolved.push(args);f.s.save();
 const {socket,receive}=await connectPresentationSocket(f);
 receive('authenticated',{presentationVersion:4});
 receive('room_state',f.room);receive('self_state',null);
 assert.equal(f.s.self,null);assert.equal(f.s.pendingDrop,pending);
 assert.equal(f.s.ready,false);assert.equal(f.s.disposed,false);
 receive('synced',{ok:true});f.s.lastSend=0;f.s.tick();
 assert.equal(f.s.ready,true);assert.equal(f.s.pendingDrop,pending);
 assert.equal(socket.messages.at(-1).command.operationId,pending.operationId);
 assert.deepEqual(submitted,[]);assert.deepEqual(resolved,[]);
 assert.equal(f.saved.at(-1).pending.operationId,pending.operationId);
 f.s.dispose();
});

test('presentation version 2 is advertised and matching authentication still waits for sync', async t => {
 t.after(()=>delete global.WebSocket);
 const f=networkFixture({phase:'playing'});
 const {socket,receive}=await connectPresentationSocket(f);
 assert.equal(socket.messages[0].type,'auth');assert.equal(socket.messages[0].presentationVersion,4);
 assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
 receive('authenticated',{userId:'me',presentationVersion:4});
 assert.equal(socket.closed,false);assert.equal(f.s.disposed,false);
 assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
 assert.deepEqual(socket.messages.map(message=>message.type),['auth','sync']);
 receive('synced',{ok:true});
 assert.equal(f.s.ready,true);assert.equal(f.s.synced,true);assert.equal(f.s.status,'已联网');
 assert.equal(f.s.command('drop',{x:120}),true);
 assert.equal(socket.messages.at(-1).command.kind,'drop');
 f.s.dispose();
});

test('missing or wrong presentation versions terminate authentication and fence queued socket callbacks', async t => {
 t.after(()=>delete global.WebSocket);
 for(const data of [undefined,null,{},{presentationVersion:0},{presentationVersion:1},{presentationVersion:2},{presentationVersion:'3'},
  {presentationVersion:null},{presentationVersion:true}]) {
  const pending={kind:'drop',operationId:'original-unknown-drop',roomId:'room',matchId:'match',x:120};
  const f=networkFixture({phase:'playing',pending});const submitted=[];
  f.s.onDropSubmitted=command=>submitted.push(command.operationId);
  const {socket,receive}=await connectPresentationSocket(f);
  receive('authenticated',data);
  assert.equal(f.s.ready,false,JSON.stringify(data));assert.equal(f.s.synced,false);
  assert.equal(f.s.disposed,true);assert.equal(socket.closed,true);
  assert.match(f.s.error,/画面协议版本不匹配/);
  const error=f.s.error,status=f.s.status;
  // Closing a WebSocket is asynchronous: already queued callbacks must not
  // turn the rejected connection ready or replace the actionable error.
  receive('synced',{ok:true});socket.onerror();socket.onclose();
  assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
  assert.equal(f.s.error,error);assert.equal(f.s.status,status);
  assert.equal(f.s.pendingDrop,pending);assert.equal(f.s.command('drop',{x:200}),false);
  f.s.lastSend=0;f.s.tick();
  assert.deepEqual(socket.messages.map(message=>message.type),['auth']);
  assert.deepEqual(submitted,[]);
 }
});

test('reauthentication keeps the original pending drop and does not restart submission presentation', async t => {
 t.after(()=>delete global.WebSocket);
 for(const restored of [false,true]) {
  const original={kind:'drop',operationId:'restored-drop',roomId:'room',matchId:'match',x:120};
  const f=networkFixture({phase:'playing',pending:restored?original:null});const submitted=[];
  f.s.onDropSubmitted=command=>submitted.push(command.operationId);
  if(!restored)assert.equal(f.s.command('drop',{x:120}),true);
  const command=f.s.pendingDrop;
  f.s.lastSend=Date.now();
  const {socket,receive}=await connectPresentationSocket(f);
  for(let authentication=0;authentication<2;authentication++) {
   f.s.ready=false;f.s.synced=false;
   if(authentication)f.s.send('auth',{token:'renewed-test-token',presentationVersion:4});
   const previousCommands=socket.messages.filter(message=>message.type==='command').length;
   receive('authenticated',{presentationVersion:4});f.s.tick();
   assert.equal(f.s.ready,false);
   assert.equal(socket.messages.filter(message=>message.type==='command').length,previousCommands);
   receive('synced',{ok:true});f.s.tick();
   // Authentication alone must not manufacture a new command. An explicit
   // retry below reuses the persisted operation and must not notify twice.
   assert.equal(socket.messages.filter(message=>message.type==='command').length,previousCommands);
   assert.equal(f.s.pendingDrop,command);assert.equal(f.s.command('drop',{x:250}),false);
   f.s.lastSend=0;f.s.tick();
   const wire=socket.messages.filter(message=>message.type==='command');
   assert.equal(wire.length,previousCommands+1);
   assert.ok(wire.every(message=>message.requestId===command.operationId));
   assert.ok(wire.every(message=>JSON.stringify(message.command)===JSON.stringify(command)));
   assert.deepEqual(submitted,restored?[]:[command.operationId]);
  }
  assert.equal(f.s.pendingDrop,command);
  f.s.dispose();
 }
});

test('synchronous socket send failure preserves the unknown drop without starting a new prediction after reconnect', async t => {
 t.after(()=>delete global.WebSocket);
 const f=networkFixture({phase:'playing'});const submitted=[];
 f.s.onDropSubmitted=command=>submitted.push(command.operationId);
 f.s.socket.send=()=>{throw Error('socket closed during send');};
 assert.doesNotThrow(()=>assert.equal(f.s.command('drop',{x:120}),true));
 const command=f.s.pendingDrop;
 assert.ok(command);assert.equal(command.x,120);
 assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
 assert.equal(f.s.disposed,false);assert.deepEqual(submitted,[]);
 assert.equal(f.saved.at(-1).pending.operationId,command.operationId);
 const {socket,receive}=await connectPresentationSocket(f);
 receive('authenticated',{presentationVersion:4});
 assert.equal(f.s.pendingDrop,command);assert.deepEqual(submitted,[]);
 receive('synced',{ok:true});f.s.lastSend=0;f.s.tick();
 assert.equal(socket.messages.filter(message=>message.type==='command').length,1);
 assert.deepEqual(socket.messages.at(-1).command,command);
 assert.deepEqual(submitted,[]);
 f.s.lastSend=0;f.s.tick();
 assert.equal(socket.messages.filter(message=>message.type==='command').length,2);
 assert.ok(socket.messages.filter(message=>message.type==='command').every(message=>message.requestId===command.operationId));
 assert.deepEqual(submitted,[]);
 f.s.dispose();
});

test('protocol 3 accepts nonnegative safe integer state ages without coercion or implicit clamping', t => {
 t.after(()=>delete global.WebSocket);
 const f=networkFixture({phase:'playing'});
 for(const [index,stateAgeMs] of [0,1,15,1000,Number.MAX_SAFE_INTEGER].entries()) {
  const state={matchId:'match',revision:11+index,eventRevision:0,stateAgeMs,score:index};
  f.s.receive({protocol:1,type:'self_state',data:state});
  assert.equal(f.s.self,state);assert.equal(f.s.self.stateAgeMs,stateAgeMs);
  assert.equal(f.s.ready,true);assert.equal(f.s.disposed,false);
 }
});

test('missing or invalid current state age terminates the stream without accepting a pending drop', async t => {
 t.after(()=>delete global.WebSocket);
 for(const stateAgeMs of [undefined,null,-1,2.5,Number.MAX_SAFE_INTEGER+1,NaN,Infinity,-Infinity,'0',false,{},[]]) {
  const pending={kind:'drop',operationId:'unresolved-age-drop',roomId:'room',matchId:'match',x:120};
  const f=networkFixture({phase:'playing',pending});const resolved=[];
  f.s.onDropResolved=(...args)=>resolved.push(args);f.s.save();
  const {socket,receive}=await connectPresentationSocket(f);
  receive('authenticated',{presentationVersion:4});receive('synced',{ok:true});
  receive('room_state',{...f.room,revision:11});
  receive('ack',{operationId:pending.operationId,roomId:'room',matchId:'match',acceptedRevision:11});
  const before=f.s.self;
  f.s.receive({protocol:1,type:'self_state',data:{matchId:'match',revision:11,stateAgeMs,score:999}});
  assert.equal(f.s.self,before);assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
  assert.equal(f.s.disposed,true);assert.equal(socket.closed,true);
  assert.match(f.s.error,/状态龄期无效/);
  assert.equal(f.s.pendingDrop,pending);assert.deepEqual(resolved,[]);
  assert.equal(f.saved.at(-1).pending.operationId,pending.operationId);
  const error=f.s.error;receive('synced',{ok:true});socket.onerror();socket.onclose();
  assert.equal(f.s.ready,false);assert.equal(f.s.error,error);
  f.s.lastSend=0;f.s.tick();
  assert.equal(socket.messages.filter(message=>message.type==='command').length,0);
 }
});

test('absent self-state payload terminates while obsolete match or revision packets remain fenced', t => {
 t.after(()=>delete global.WebSocket);
 for(const [phase,data] of [['playing',undefined],['playing',null],['waiting',undefined],['finished',null]]) {
  const f=networkFixture({phase});
  f.s.receive({protocol:1,type:'self_state',data});
  assert.equal(f.s.disposed,true);assert.equal(f.s.ready,false);
  assert.match(f.s.error,/状态龄期无效/);
 }
 const f=networkFixture({phase:'playing'}),before=f.s.self;
 for(const data of [{matchId:'obsolete',revision:11},{matchId:'match',revision:9}])
  f.s.receive({protocol:1,type:'self_state',data});
 assert.equal(f.s.self,before);assert.equal(f.s.disposed,false);assert.equal(f.s.ready,true);
 const waiting=networkFixture({phase:'waiting'}),old=waiting.s.self;
 waiting.s.receive({protocol:1,type:'self_state',data:{matchId:'match',revision:11}});
 assert.equal(waiting.s.self,old);assert.equal(waiting.s.disposed,true);
 assert.match(waiting.s.error,/状态龄期无效/);
});

test('committed drop callback carries the exact accepted revision after both room and self fences', t => {
 t.after(()=>delete global.WebSocket);
 for(const ackFirst of [false,true]) {
  const pending={kind:'drop',operationId:'drop-proof',roomId:'room',matchId:'match',x:120};
  const f=networkFixture({phase:'playing',pending});const resolved=[];
  f.s.onDropResolved=(command,outcome,code,acceptedRevision)=>resolved.push({command,outcome,code,acceptedRevision});
  const ack={protocol:1,type:'ack',data:{operationId:pending.operationId,roomId:'room',matchId:'match',acceptedRevision:11}};
  const room={protocol:1,type:'room_state',data:{...f.room,revision:11}};
  const self={protocol:1,type:'self_state',data:{matchId:'match',revision:11,eventRevision:11,stateAgeMs:12}};
  if(ackFirst) {
   f.s.receive(ack);f.s.receive(room);assert.deepEqual(resolved,[]);assert.equal(f.s.pendingDrop,pending);
   f.s.receive(self);
  } else {
   f.s.receive(room);f.s.receive(self);assert.deepEqual(resolved,[]);assert.equal(f.s.pendingDrop,pending);
   f.s.receive(ack);
  }
  assert.deepEqual(resolved,[{command:pending,outcome:'accepted',code:undefined,acceptedRevision:11}]);
  assert.equal(f.s.ackRevision,0);assert.equal(f.s.pendingDrop,null);
  f.s.receive(ack);f.s.receive(self);assert.equal(resolved.length,1);
 }
});

test('invalid matching ACK revision cannot become a prediction inclusion proof or clear pending', t => {
 t.after(()=>delete global.WebSocket);
 for(const acceptedRevision of [undefined,0,-1,NaN,Infinity,1.5,'11',Number.MAX_SAFE_INTEGER+1]) {
  const pending={kind:'drop',operationId:'drop-proof',roomId:'room',matchId:'match',x:120};
  const f=networkFixture({phase:'playing',pending});const resolved=[];
  f.s.onDropResolved=(...args)=>resolved.push(args);
  f.s.receive({protocol:1,type:'ack',data:{operationId:pending.operationId,roomId:'room',matchId:'match',acceptedRevision}});
  assert.equal(f.s.disposed,true);assert.equal(f.s.ready,false);
  assert.equal(f.s.pendingDrop,pending);assert.equal(f.s.ackRevision,0);assert.deepEqual(resolved,[]);
  assert.match(f.s.error,/操作收据版本无效/);
 }
});

test('token refresh gates drops from auth send until its own sync, preserving one prediction in either ordering', async t => {
 t.after(()=>delete global.WebSocket);
 const flush=async()=>{for(let index=0;index<8;index++)await Promise.resolve();};
 for(const dropBeforeAuth of [false,true]) {
  const f=networkFixture({phase:'playing'}),started=[],blockedDuringChange=[];
  f.s.onDropSubmitted=command=>started.push(command.operationId);
  const {socket,receive}=await connectPresentationSocket(f);
  receive('authenticated',{presentationVersion:4});receive('synced',{ok:true});
  const oldAuth=socket.messages.find(message=>message.type==='auth').requestId;
  const oldSync=socket.messages.find(message=>message.type==='sync').requestId;
  f.s.onChange=()=>{if(!f.s.ready)blockedDuringChange.push(f.s.command('drop',{x:555}));};
  let resolveToken;f.s.token=()=>new Promise(resolve=>{resolveToken=resolve;});
  f.s.authenticatedAt=0;f.s.tick();
  assert.equal(f.s.refreshing,true);assert.equal(f.s.ready,true);
  // Fetching a token is background work. Only putting auth on the socket
  // closes input; a pre-auth drop remains the same persisted operation.
  if(dropBeforeAuth)assert.equal(f.s.command('drop',{x:120}),true);
  const earlier=f.s.pendingDrop;
  resolveToken('renewed-token');await flush();
  const auth=socket.messages.filter(message=>message.type==='auth').at(-1);
  assert.equal(auth.token,'renewed-token');assert.equal(auth.presentationVersion,4);
  assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);
  assert.equal(f.s.command('drop',{x:250}),false);
  const beforeStale=socket.messages.length;
  receive('synced',{ok:true},oldSync);
  receive('authenticated',{presentationVersion:4},oldAuth);
  f.s.sync();
  assert.equal(socket.messages.length,beforeStale);
  assert.equal(f.s.ready,false);assert.equal(f.s.pendingDrop,earlier);
  receive('authenticated',{presentationVersion:4},auth.requestId);
  const sync=socket.messages.at(-1);assert.equal(sync.type,'sync');assert.notEqual(sync.requestId,oldSync);
  receive('synced',{ok:true},oldSync);
  socket.onmessage({data:JSON.stringify({protocol:1,type:'synced',data:{ok:true}})});
  assert.equal(f.s.ready,false);assert.equal(f.s.command('drop',{x:250}),false);
  receive('synced',{ok:true},sync.requestId);
  assert.equal(f.s.ready,true);assert.equal(f.s.synced,true);
  if(!dropBeforeAuth)assert.equal(f.s.command('drop',{x:120}),true);
  const command=f.s.pendingDrop;
  if(dropBeforeAuth)assert.equal(command,earlier);
  assert.deepEqual(started,[command.operationId]);
  f.s.lastSend=0;f.s.tick();
  assert.ok(socket.messages.filter(message=>message.type==='command').every(message=>message.requestId===command.operationId));
  assert.deepEqual(started,[command.operationId]);
  assert.ok(blockedDuringChange.length>0);assert.ok(blockedDuringChange.every(result=>result===false));
  // A replacement connection has its own auth/sync IDs. Even callbacks kept
  // from the old socket cannot restore ready or produce another prediction.
  const replacement=await connectPresentationSocket(f);
  receive('authenticated',{presentationVersion:4},auth.requestId);
  receive('synced',{ok:true},sync.requestId);socket.onerror();socket.onclose();
  assert.equal(f.s.ready,false);assert.equal(f.s.socket,replacement.socket);
  replacement.receive('authenticated',{presentationVersion:4});replacement.receive('synced',{ok:true});
  f.s.lastSend=0;f.s.tick();
  assert.equal(f.s.pendingDrop,command);assert.deepEqual(started,[command.operationId]);
  assert.equal(replacement.socket.messages.at(-1).command.operationId,command.operationId);
  f.s.dispose();
 }
});

test('synchronous auth send failure reconnects without discarding or presenting the existing drop again', async t => {
 t.after(()=>delete global.WebSocket);
 const f=networkFixture({phase:'playing'}),started=[];
 f.s.onDropSubmitted=command=>started.push(command.operationId);
 const {socket,receive}=await connectPresentationSocket(f);
 receive('authenticated',{presentationVersion:4});receive('synced',{ok:true});
 f.s.command('drop',{x:120});const command=f.s.pendingDrop;
 const send=socket.send.bind(socket);
 socket.send=value=>{if(JSON.parse(value).type==='auth')throw Error('auth socket write failed');send(value);};
 f.s.token=async()=>'renewed-token';f.s.authenticatedAt=0;f.s.tick();
 for(let index=0;index<8;index++)await Promise.resolve();
 assert.equal(f.s.ready,false);assert.equal(f.s.synced,false);assert.equal(f.s.disposed,false);
 assert.equal(f.s.socket,null);assert.equal(socket.closed,true);
 assert.equal(f.s.pendingDrop,command);assert.deepEqual(started,[command.operationId]);
 receive('synced',{ok:true});socket.onerror();socket.onclose();
 assert.equal(f.s.ready,false);assert.equal(f.s.pendingDrop,command);
 f.s.dispose();
});

test('unknown tool operations retain the exact ID and wait for both receipt and committed state without local prediction',()=>{
 for(const kind of ['shake','remove_fruit']){
  const f=networkFixture({phase:'playing'});f.s.self.status='playing';let predicted=0;f.s.onDropSubmitted=()=>predicted++;
  assert.equal(f.s.command(kind,kind==='shake'?{}:{fruitId:7}),true);
  const original=structuredClone(f.s.pending);assert.equal(f.s.command(kind,{fruitId:8}),false);assert.equal(predicted,0);
  f.s.receive({protocol:1,type:'error',requestId:original.operationId,data:{code:'temporarily_unavailable'}});
  f.s.lastSend=0;f.s.retryAt=0;f.s.tick();
  assert.deepEqual(f.sent.filter(m=>m.type==='command').at(-1).command,original);
  f.s.receive({protocol:1,type:'ack',data:{operationId:original.operationId,roomId:'room',matchId:'match',acceptedRevision:11}});
  assert.ok(f.s.pending);f.s.receive({protocol:1,type:'room_state',data:{...f.room,revision:11}});assert.ok(f.s.pending);
  f.s.receive({protocol:1,type:'self_state',data:{...f.s.self,revision:11,stateAgeMs:0}});
  assert.equal(f.s.pending,null);assert.equal(predicted,0);
 }
 delete global.WebSocket;
});

test('tool target shapes and member phases are checked before persisting a command',()=>{
 const f=networkFixture({phase:'playing'});f.s.self.status='playing';
 for(const fruitId of [-1,0,1.5,NaN,undefined])assert.equal(f.s.command('remove_fruit',{fruitId}),false);
 assert.equal(f.s.command('shake',{fruitId:1}),false);assert.equal(f.saved.length,0);
 f.s.self.status='finished';assert.equal(f.s.command('shake'),false);
 f.s.self.status='playing';f.room.phase='finished';assert.equal(f.s.command('remove_fruit',{fruitId:1}),false);
 delete global.WebSocket;
});


test('the public connection generation is read-only and ordinary ACK/state/sync cannot change socket identity',()=>{
 const f=networkFixture({phase:'playing'});assert.equal(f.s.connectionGeneration,1);
 const descriptor=Object.getOwnPropertyDescriptor(NetworkSession.prototype,'connectionGeneration');assert.equal(typeof descriptor.get,'function');assert.equal(descriptor.set,undefined);
 f.s.sync();assert.equal(f.s.ready,false);assert.equal(f.s.connectionGeneration,1);
 f.s.receive({protocol:1,type:'synced',requestId:f.s.syncRequestId,data:{ok:true}});assert.equal(f.s.ready,true);assert.equal(f.s.connectionGeneration,1);
 f.s.dispose();assert.equal(f.s.connectionGeneration,2);delete global.WebSocket;
});

test('matched gameplay receipt and private committed state finish input without waiting for a stale public projection',()=>{
 for(const kind of ['drop','shake','remove_fruit'])for(const privateFirst of [false,true]){
  const f=networkFixture({phase:'playing'}),resolved=[];f.s.onDropResolved=(...args)=>resolved.push(args);
  assert.equal(f.s.command(kind,kind==='drop'?{x:120}:kind==='remove_fruit'?{fruitId:7}:{}),true);
  const original=f.s.pending;
  const privateState={...f.s.self,revision:11,canDrop:false};
  const ack={operationId:original.operationId,roomId:'room',matchId:'match',acceptedRevision:11};
  if(privateFirst){f.s.receive({protocol:1,type:'self_state',data:privateState});assert.ok(f.s.pending);}
  f.s.receive({protocol:1,type:'ack',data:ack});
  if(!privateFirst){assert.ok(f.s.pending);f.s.receive({protocol:1,type:'self_state',data:privateState});}
  assert.equal(f.s.room.revision,10,'public scoreboard may still be behind');
  assert.equal(f.s.pending,null);assert.equal(f.s.busy,false);assert.equal(f.s.self.canDrop,false,'completion does not waive cooldown');
  assert.deepEqual(resolved,kind==='drop'?[[original,'accepted',undefined,11]]:[]);
  f.s.receive({protocol:1,type:'ack',data:ack});assert.equal(resolved.length,kind==='drop'?1:0);
 }
 delete global.WebSocket;
});

test('gameplay completion still requires a matched receipt and covering private state in the original match',()=>{
 const f=networkFixture({phase:'playing'});f.s.command('drop',{x:120});const original=f.s.pending;
 assert.equal(f.s.pendingDropStage,'receipt');
 f.s.receive({protocol:1,type:'ack',data:{operationId:original.operationId,roomId:'room',matchId:'match',acceptedRevision:11}});
 assert.equal(f.s.pendingDropStage,'private_state');assert.equal(f.s.pending,original);
 f.s.receive({protocol:1,type:'self_state',data:{...f.s.self,revision:10}});assert.equal(f.s.pending,original);
 f.s.receive({protocol:1,type:'self_state',data:{...f.s.self,matchId:'other',revision:12}});assert.equal(f.s.pending,original);
 f.s.receive({protocol:1,type:'self_state',data:{...f.s.self,revision:11}});assert.equal(f.s.pending,null);assert.equal(f.s.pendingDropStage,'none');
 delete global.WebSocket;
});

test('membership and round-control commands retain their public-state confirmation fence',()=>{
 for(const kind of ['join','ready','start','next_round']){
  const f=networkFixture({phase:kind==='next_round'?'finished':'waiting'});
  f.s.pending={kind,operationId:'control',roomId:'room',matchId:'match'};f.s.ackRevision=11;f.s.self.revision=11;
  f.s.finishPending();assert.ok(f.s.pending,kind);
  f.s.receive({protocol:1,type:'room_state',data:{...f.room,revision:11}});assert.equal(f.s.pending,null,kind);
 }
 delete global.WebSocket;
});
