// Run the actual touch handlers, Session and wire commands with a controlled socket.
const assert=require('node:assert/strict'),test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const modules={};let timer=0;
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Color:class{},UITransform:class{},
  Vec3:class{constructor(x,y,z){Object.assign(this,{x,y,z});}}};
function load(name){
  if(modules[name])return modules[name];
  const code=ts.transpileModule(fs.readFileSync(path.join(root,'assets/scripts',name+'.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
  const m={exports:{}};
  vm.runInNewContext(code,{module:m,exports:m.exports,Date,Math,Uint8Array,
    crypto:require('node:crypto').webcrypto,setTimeout:()=>++timer,clearTimeout(){},setInterval:()=>++timer,clearInterval(){},
    require:id=>id==='cc'?cc:['./State','./Session','./Presentation'].includes(id)?load(id.slice(2)):{}},{filename:name+'.ts'});
  return modules[name]=m.exports;
}
const {Gomoku}=load('Gomoku'),{Session}=load('Session');
const config={hostContract:2,environment:'test',appId:'10000001',mgId:'20000002',module:'gomoku',
  endpoint:'ws://127.0.0.1:8789/v2/ws',roomId:'touch-room',instanceId:'1',token:'fixture',sessionId:'touch-session',
  clientId:'touch-client',generation:1,expectedUserId:'black'};
const selected=(row=7,column=7,id='selection-a')=>({row,column,selectionId:id,seat:1,commitAtMs:Date.now()+1000});
function room(selection=selected(),revision=1){return {schema:1,gameId:'gomoku',roomId:'touch-room',instanceId:'1',
  matchId:'m-'+'a'.repeat(32),revision,phase:'turn',board:Array(225).fill(0),moveCount:0,events:[],selection,
  seats:[{userId:'white',membershipId:'white-1',autoplay:{enabled:false}},{userId:'black',membershipId:'black-1',autoplay:{enabled:false}}],
  turn:{turnId:1,seat:1,mode:'manual',startedAtMs:Date.now(),deadlineAtMs:Date.now()+15000}};}
function fixture(initial=room(),size=675){
  const socket={readyState:1,sent:[],send(text){this.sent.push(JSON.parse(text));},close(){this.readyState=3;}};
  const session=new Session({...config},()=>{},()=>socket);
  const receive=message=>socket.onmessage({data:JSON.stringify({protocol:2,hostContract:2,serverTimeMs:Date.now(),...message})});
  session.start();socket.onopen();receive({type:'authenticated',userId:'black',roomId:'touch-room',expiresAt:Date.now()+300000});
  receive({type:'state',state:initial});
  const game=Object.create(Gomoku.prototype);
  Object.assign(game,{session,size,notice:'',renderStatus(){},camera:{screenToWorld:p=>p},
    board:{getComponent:()=>({convertToNodeSpaceAR:p=>p})}});
  return {game,session,socket,receive,commands:()=>socket.sent.filter(m=>m.type==='command')};
}
const step=size=>size*1131/1204/14;
function point(row=7,column=7,size=675){return {x:-size/2+size*(36+column*1131/14)/1204,y:size/2-size*(37+row*1131/14)/1204};}
function event(p,id=1){return {getID:()=>id,getUILocation:()=>p,getLocation:()=>p};}
function tap(f,down,up=down){f.game.touchStart(event(down));f.game.touchEnd(event(up));}
const flush=()=>new Promise(setImmediate);
function accept(f,command,next){f.receive({type:'ack',ack:{operationId:command.command.operationId,acceptedRevision:next.revision}});f.receive({type:'state',state:next});}

test('only the center quarter-circle confirms the displayed selection',async()=>{
  for(const size of [675,1204])for(const [dx,dy,confirm] of [[0,0,true],[.24,0,true],[.26,0,false],[.4,0,false],[.2,.2,false]]){
    const f=fixture(room(),size),p=point(7,7,size),pos={x:p.x+dx*step(size),y:p.y+dy*step(size)};
    tap(f,pos);await flush();
    assert.equal(f.commands().length,confirm?1:0,`size=${size}, offset=${dx},${dy}`);
    if(confirm){assert.equal(f.commands()[0].command.kind,'commit_move');assert.equal(f.commands()[0].command.selectionId,'selection-a');}
    f.session.destroy();
  }
});
test('all eight neighboring intersections retain the wide selection target',()=>{
  for(const dr of [-1,0,1])for(const dc of [-1,0,1]){
    if(!dr&&!dc)continue;
    const f=fixture(),p=point(7+dr,7+dc);p.x+=step(675)*.4;
    tap(f,p);const c=f.commands()[0]?.command;
    assert.equal(c?.kind,'select');assert.equal(c.row,7+dr);assert.equal(c.column,7+dc);f.session.destroy();
  }
});
test('both press and release must be in the confirmation center',async()=>{
  const p=point(),s=step(675);
  for(const [down,up] of [[.2,.3],[.3,.2]]){
    const f=fixture();tap(f,{x:p.x+s*down,y:p.y},{x:p.x+s*up,y:p.y});await flush();
    assert.equal(f.commands().length,0);f.session.destroy();
  }
});
test('a state arriving while the finger is down cannot turn selection into confirmation',()=>{
  const f=fixture(room(null));f.game.touchStart(event(point()));
  f.receive({type:'state',state:room(selected(),2)});f.game.touchEnd(event(point()));
  assert.equal(f.commands()[0]?.command.kind,'select');f.session.destroy();
});
test('a queued tap keeps its selection intent after the previous ACK and state',async()=>{
  const f=fixture(room(null));tap(f,point());tap(f,point());
  assert.equal(f.commands().length,1);
  const first=f.commands()[0];accept(f,first,room(selected(7,7,first.command.operationId),2));await flush();
  assert.equal(f.commands().length,2);assert.equal(f.commands()[1].command.kind,'select');f.session.destroy();await flush();
});
test('a queued confirmation cannot confirm or reselect a replaced selection',async()=>{
  const f=fixture();tap(f,point(7,8));tap(f,point());
  const first=f.commands()[0];accept(f,first,room(selected(7,8,first.command.operationId),2));await flush();
  assert.equal(f.commands().length,1);f.session.destroy();
});
test('presses from an old match, turn or membership cannot operate the new state',async()=>{
  for(const change of [r=>r.matchId='m-'+'b'.repeat(32),r=>r.turn.turnId=2,r=>r.seats[1].membershipId='black-2',r=>r.selection.selectionId='selection-b']){
    const f=fixture();f.game.touchStart(event(point()));const next=room(selected(),2);change(next);
    f.receive({type:'state',state:next});f.game.touchEnd(event(point()));await flush();
    assert.equal(f.commands().length,0);f.session.destroy();
  }
});
test('an old session completing cannot discard or misroute a new session tap',async()=>{
  const f=fixture(room(null)),other=fixture(room(null));tap(f,point());
  f.game.session=other.session;tap(f,point(7,8));f.session.destroy();await flush();
  assert.equal(f.commands().length,1);assert.equal(other.commands().length,1);
  assert.equal(other.commands()[0].command.kind,'select');assert.equal(other.commands()[0].command.column,8);
  assert.equal(f.game.notice,'');other.session.destroy();await flush();
});
test('session replacement, cancel, multiple fingers and release drift do not confirm',async()=>{
  for(const mode of ['session','cancel','multi','drift']){
    const f=fixture(),p=point();f.game.touchStart(event(p));
    let other;
    if(mode==='session'){other=fixture();f.game.session=other.session;}
    if(mode==='cancel')f.game.press.cancelled=true;
    if(mode==='multi')f.game.touchStart(event(p,2));
    f.game.touchEnd(event(mode==='drift'?{x:p.x+13,y:p.y}:p));await flush();
    assert.equal(f.commands().length,0);if(other){assert.equal(other.commands().length,0);other.session.destroy();}f.session.destroy();
  }
});
