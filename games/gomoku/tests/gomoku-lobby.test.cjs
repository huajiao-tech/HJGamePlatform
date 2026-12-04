// Exercise the actual lobby renderer and touch handlers. Browser QA separately
// verifies Cocos hit testing against the visible avatar/+ artwork.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const ts=require(path.join(root,'node_modules/typescript'));
class Node {
  constructor(){this.events=new Map();}
  on(kind,handler){this.events.set(kind,handler);}
  setSiblingIndex(){}getComponent(){return {setContentSize(){}};}
  emit(kind,event=touch()){this.events.get(kind)?.(event);}
  addComponent(){return {setContentSize(){},circle(){},fill(){}};}
}
Node.EventType={TOUCH_START:'start',TOUCH_MOVE:'move',TOUCH_CANCEL:'cancel',TOUCH_END:'end'};
class Color {constructor(...rgba){this.rgba=rgba;}}
const savedSound=new Map();
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Color,Node,sys:{isNative:false,localStorage:{setItem:(k,v)=>savedSound.set(k,v)}}};
const modules={};
function load(name){
  if(modules[name])return modules[name];
  const code=ts.transpileModule(fs.readFileSync(path.join(root,'assets/scripts',name+'.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
  const m={exports:{}};
  vm.runInNewContext(code,{module:m,exports:m.exports,require:id=>id==='cc'?cc:
    ['./Presentation','./Dialogs'].includes(id)?load(id.slice(2)):{}}, {filename:name+'.ts'});
  return modules[name]=m.exports;
}
const {Gomoku}=load('Gomoku');
const {SEATS_FULL_TEXT}=load('Dialogs');
const member=id=>({userId:id,membershipId:'member-'+id,profile:{nickname:id},captain:false,ready:false});
function touch(id=1,x=0,y=0){return {getID:()=>id,getUILocation:()=>({x,y})};}
function lobby(seats=[null,null],self=-1,phase='waiting',connected=true){
  const game=Object.create(Gomoku.prototype), room={phase,seats,matchId:'test-match',revision:10};
  game.session={state:{room},connected,seat:()=>self,userId:self>=0?seats[self]?.userId:'observer',serverNow:()=>1000};
  game.content=new Node();game.lobbyTitleNode=new Node();game.lobbyTitle={};
  game.publishPresentation=()=>{};game.avatars=[];game.buttons=[];game.actions=[];
  game.avatar=()=>{const n=new Node();game.avatars.push(n);return n;};
  game.image=()=>new Node();game.label=()=>({});
  game.button=(_parent,text,_x,_y,action,enabled)=>game.buttons.push({text,action,enabled});
  game.action=kind=>game.actions.push(kind);
  game.notices=[];game.showNotice=text=>game.notices.push(text);
  game.renderLobby(room);
  return game;
}
const tap=node=>{node.emit('start');node.emit('end');};
for(const side of [0,1]){
  const game=lobby();tap(game.avatars[side]);assert.deepEqual(game.actions,['join'],`+ ${side} joins without ready/start or a requested seat`);
}
const button=lobby();button.buttons.find(b=>b.text==='加入游戏').action();assert.deepEqual(button.actions,['join'],'bottom button retains the same join path');
const full=lobby([member('a'),member('b')]);
const fullJoin=full.buttons.find(b=>b.text==='加入游戏');
assert.equal(fullJoin.enabled,true,'a third player can tap Join even when both seats are occupied');
fullJoin.action();assert.deepEqual(full.actions,[]);assert.deepEqual(full.notices,[SEATS_FULL_TEXT]);
assert.equal(SEATS_FULL_TEXT,'座位已经满啦！');
full.session.state.room.seats[1]=null;fullJoin.action();assert.deepEqual(full.actions,['join'],'a newly freed seat can be joined without refreshing');
const busy=lobby(),commands=[];busy.action=Gomoku.prototype.action;busy.render=()=>{};
busy.session.command=kind=>{commands.push(kind);return Promise.resolve();};
tap(busy.avatars[0]);tap(busy.avatars[1]);busy.buttons.find(b=>b.text==='加入游戏').action();
assert.deepEqual(commands,['join'],'rapid +/+ and bottom button taps share the existing in-flight command fence');
const one=lobby([member('a'),null]);tap(one.avatars[0]);assert.deepEqual(one.actions,[],'occupied avatar is not a join target');
tap(one.avatars[1]);assert.deepEqual(one.actions,['join'],'remaining empty avatar joins');
for(const game of [lobby([member('a'),null],0),lobby([member('a'),member('b')]),lobby([null,null],-1,'closed'),lobby([null,null],-1,'waiting',false)]){
  game.avatars.forEach(tap);assert.deepEqual(game.actions,[],'seated, full, closed or disconnected cannot join from +');
}
for(const phase of ['starting','turn','closed']){
  const game=lobby();game.session.state.room.phase=phase;tap(game.avatars[0]);assert.deepEqual(game.actions,[],'recheck current phase on release');
}
for(const change of [game=>game.session.state.room.seats=[member('a'),member('b')],game=>game.session.seat=()=>0,game=>game.session.connected=false]){
  const game=lobby();game.avatars[0].emit('start');change(game);game.avatars[0].emit('end');assert.deepEqual(game.actions,[],'stale touch cannot bypass updated eligibility');
}
for(const game of [lobby([null,null],-1,'waiting',false),lobby([null,null],-1,'closed')]){
  const join=game.buttons.find(b=>b.text==='加入游戏');if(join){assert.equal(join.enabled,false);join.action();}
  assert.deepEqual(game.actions,[]);assert.deepEqual(game.notices,[],'full-seat prompt cannot override connection/lifecycle guards');
}
for(const gesture of [
  n=>{n.emit('start');n.emit('move',touch(1,13,0));n.emit('end');},
  n=>{n.emit('start');n.emit('cancel');n.emit('end');},
  n=>{n.emit('start');n.emit('start',touch(2));n.emit('end',touch(2));n.emit('end');},
  n=>{n.emit('start');n.emit('end',touch(2));},
  n=>{n.emit('start');n.emit('end',touch(1,0,13));},
  n=>n.emit('end'),
]){
  const game=lobby();gesture(game.avatars[0]);assert.deepEqual(game.actions,[],'drag, cancellation, multi-touch or unmatched release must not join');
  tap(game.avatars[0]);assert.deepEqual(game.actions,['join'],'a fresh valid tap still joins after cancellation');
}
console.log('Gomoku lobby: both + hit targets, shared join, occupied/full/seated/closed/disconnected guards, stale release and cancelled gestures passed.');

// Exercise the real shared button and shortcut handlers: feedback is not
// emitted by repaint, disabled/cancelled gestures, or autoplay cancellation.
for(const enabled of [true,false]){
  const game=lobby();game.frames=new Map();game.sounds=[];game.playSound=id=>game.sounds.push(id);game.cancelAutoplayTap=fn=>fn();
  let clicked=0;
  const button=Gomoku.prototype.button.call(game,game.content,'确定',0,0,()=>clicked++,enabled,210,'green',true);
  tap(button);assert.deepEqual(game.sounds,enabled?[1]:[]);assert.equal(clicked,enabled?1:0);
  game.sounds=[];button.emit('start');button.emit('cancel');button.emit('end');assert.deepEqual(game.sounds,[]);
  game.busy=true;tap(button);assert.deepEqual(game.sounds,[]);
}
const help=lobby();help.nodeAt=()=>new Node();help.sounds=[];help.playSound=id=>help.sounds.push(id);help.cancelAutoplayTap=fn=>fn();
let helpOpened=0;
const hit=new Node();help.nodeAt=()=>hit;Gomoku.prototype.settingShortcut.call(help,'？',340,'玩法帮助',()=>helpOpened++);
hit.emit('end');assert.equal(helpOpened,1);assert.deepEqual(help.sounds,[1]);
help.sounds=[];help.cancelAutoplayTap=()=>{};hit.emit('end');assert.deepEqual(help.sounds,[]);
const toggle=lobby([member('a'),member('b')],0),toggleOrder=[];
toggle.sound=false;toggle.render=()=>{};toggle.syncSoundGate=()=>toggleOrder.push('gate:'+toggle.sound);
toggle.webAudio={unlockAndPlay:id=>toggleOrder.push('sound:'+id)};
toggle.toggleSound();assert.deepEqual(toggleOrder,['gate:true','sound:1']);assert.equal(savedSound.get('gomoku.sound.a'),'true');
toggleOrder.length=0;toggle.toggleSound();assert.deepEqual(toggleOrder,['gate:false']);

(async()=>{
  for(const code of ['room_full','stale_state']){
    const raced=lobby([member('a'),code==='room_full'?null:member('b')]);raced.action=Gomoku.prototype.action;raced.render=()=>{};
    raced.session.command=()=>Promise.reject(Error(code));raced.action('join');await new Promise(setImmediate);
    assert.deepEqual(raced.notices,[SEATS_FULL_TEXT],'server-rejected concurrent last-seat join uses the same dialog');
  }
  const stale=lobby();stale.action=Gomoku.prototype.action;stale.render=()=>{};
  stale.session.command=()=>Promise.reject(Error('stale_state'));stale.action('join');await new Promise(setImmediate);
  assert.deepEqual(stale.notices,[],'a stale revision with seats still available is not falsely reported full');
  const game=lobby([member('a'),member('b')],0);game.session.state.room.seats.forEach(s=>s.ready=true);
  game.sounds=[];game.playSound=id=>game.sounds.push(id);game.render=()=>{};game.resultClosed=new Set();game.action=Gomoku.prototype.action;
  let finish;game.session.command=()=>new Promise(resolve=>finish=resolve);
  game.readyAgain();game.readyAgain();assert.deepEqual(game.sounds,[1],'rematch tap sounds immediately, once while pending');
  const ready={kind:'ready',id:11,seat:0,atMs:1000},room=game.session.state.room;
  game.playRoomEvent({...ready,seat:1},room);assert.deepEqual(game.sounds,[1,1],'opponent ready still sounds');
  game.playRoomEvent(ready,room);assert.deepEqual(game.sounds,[1,1],'matching local ready echo is not a second click');
  finish();await new Promise(setImmediate);assert.equal(game.readyClickEcho,undefined);
  game.session.command=()=>Promise.reject(Error('stale_state'));game.readyAgain();await new Promise(setImmediate);
  assert.equal(game.readyClickEcho,undefined,'failed/no-op ready cannot suppress a later event');
  game.playRoomEvent({...ready,id:12},room);assert.deepEqual(game.sounds,[1,1,1,1]);
  game.readyClickEcho={matchId:'other',membershipId:'member-a',revision:10};game.playRoomEvent(ready,room);
  assert.equal(game.sounds.length,5,'a different match is never suppressed');
  game.readyClickEcho={matchId:room.matchId,membershipId:'old-membership',revision:10};game.playRoomEvent(ready,room);
  assert.equal(game.sounds.length,6,'a replacement member is never suppressed');
  console.log('Gomoku UI click feedback, unmute ordering and rematch ready echo/failure guards passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
