// Actual draw renderer and session result handling, without a window.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
class UITransform{setContentSize(width,height){this.width=width;this.height=height;}}
class Graphics{clear(){}rect(x,y,width,height){this.rectArgs=[x,y,width,height];}roundRect(){}circle(){}moveTo(){}lineTo(){}close(){}fill(){}stroke(){}}
class Node{constructor(name){this.name=name;this.children=[];this.components=new Map();}setParent(p){this.parent=p;p.children.push(this);}setPosition(x,y){this.position={x,y};}setScale(){}on(){}addComponent(Type){const component=new Type();this.components.set(Type,component);return component;}getComponent(Type){return this.components.get(Type);}getChildByName(n){return this.children.find(c=>c.name===n);}removeFromParent(){this.parent.children=this.parent.children.filter(c=>c!==this);}destroy(){}getComponentInChildren(){return {};}}
Node.EventType={TOUCH_END:'end'};
let animations=0;
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Node,UITransform,Graphics,Color:class{constructor(r,g,b,a){this.a=a;}},Vec3:class{constructor(x,y,z){Object.assign(this,{x,y,z});}},tween:()=>({to(){return this;},start(){animations++;}}),sys:{localStorage:{getItem:()=>null}}};
const modules={};function load(name){if(modules[name])return modules[name];const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'assets/scripts',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText,{module:m,exports:m.exports,require:id=>id==='cc'?cc:id==='./Host'?{hostEvent(){}}:['./Presentation','./Dialogs'].includes(id)?load(id.slice(2)):{}});return modules[name]=m.exports;}
const {Gomoku}=load('Gomoku'),{UI,canEndGame,resultBaseReward,resultSoundId}=load('Presentation');
const result={matchId:'draw',reason:'board_full_draw',status:'completed',participants:[{userId:'w',membershipId:'mw'},{userId:'b',membershipId:'mb'}]};
function fixture(user='b'){
  const game=Object.create(Gomoku.prototype);Object.assign(game,{platformBridge:{event:()=>undefined},overlay:new Node('overlay'),result,resultStage:'result',resultClosed:new Set(),resultPresented:new Set(),resultEntryPlayed:new Set(),resultAge:0,resultDelay:0,height:850,images:[],labels:[],buttons:[],sounds:[]});
  game.session={userId:user,state:{room:{matchId:'draw',seats:[{userId:'w',membershipId:'mw'},{userId:'b',membershipId:'mb'}],result,phase:'waiting'}},seat:()=>user==='b'?1:user==='w'?0:-1,serverNow:()=>1000,querySettlement(){},settlementSeen(){}};
  game.nodeAt=(name,parent,x=0,y=0)=>{const n=new Node(name);n.setParent(parent);n.setPosition(x,y);return n;};
  game.image=(parent,key,x,y,w,h=w)=>{game.images.push({key,x,y,w,h});return game.nodeAt(key,parent,x,y);};
  game.label=(_p,text,x,y,font,width)=>{game.labels.push({text,x,y,font,width});return {};};
  game.button=(_p,text,_x,_y,_action,enabled,_width,_tone,clickSound)=>{game.buttons.push({text,enabled,clickSound});return new Node();};
  game.avatar=()=>{};game.confetti=()=>assert.fail('draw must not display winner confetti');game.publishPresentation=()=>{};
  game.playSound=id=>game.sounds.push(id);game.syncSoundGate=()=>{};game.clearTurnCue=()=>{};game.turnCueGate={accept:()=>false};game.render=()=>{};
  return game;
}
const game=fixture();game.renderResult();
const badge=game.images.find(i=>i.key==='UI032:draw-proposed');assert.equal(badge.w,450);assert.equal(badge.h,337.5);
assert.equal(game.images.filter(i=>i.key==='UI025:trophy').length,2);
assert.equal(game.images.filter(i=>i.key.includes('crown')||i.key.includes('mvp')).length,0);
const bars=game.images.filter(i=>i.key.startsWith('UI023:'));assert.equal(bars[0].y,UI.drawResult.redY);assert.equal(bars[1].y,UI.drawResult.blueY);assert(bars.every(i=>i.h===96));
assert.equal(game.labels.filter(l=>l.text==='基础 +2').length,1);assert(game.labels.some(l=>l.text==='奖励同步中'));
assert.equal(animations,3,'badge and two bars animate once on live draw entry');
game.settlement={status:'settled',settlementId:'one',grantedReward:2};game.renderResult();
assert(game.labels.some(l=>l.text==='到账 +2'));assert.equal(animations,3,'settlement repaint cannot restart the entry');
game.settlement={status:'settled',settlementId:'zero',grantedReward:0,limitedReward:2,baseReward:2};game.renderResult();assert(game.labels.some(l=>l.text==='到账 +0'));
const observer=fixture('observer');observer.resultEntryPlayed.add('draw');observer.renderResult();assert.equal(observer.labels.filter(l=>l.text==='基础 +2').length,2);assert.equal(observer.buttons.find(b=>b.text==='再来一局').enabled,false);assert.equal(animations,3);
for(const initial of [false,true]){const live=fixture();live.result=undefined;live.onSession({type:'state',value:{initial,events:[]}});live.onSession({type:'state',value:{initial:false,events:[]}});assert.equal(live.sounds.join(','),initial?'':'9','draw sound once on live result, never reconnect');assert.equal(live.resultStage,'result','draw skips five-line and MVP');}
console.log('Gomoku observed draw layout, 2/2 base rewards, zero credit, one-time entry/audio and reconnect guards passed.');
result.reason='captain_end_draw';
const ended=fixture();ended.renderResult();assert.equal(ended.images.find(i=>i.key==='UI032:draw-proposed').w,450);
for(const self of [0,1])assert.equal(resultBaseReward(result,self),2);
assert.equal(resultSoundId(result,'b'),9);
for(const phase of ['waiting','starting','turn','closed'])for(const seat of [-1,0,1]){
  const room={phase,seats:[{captain:true},{captain:false}]};
  assert.equal(canEndGame(room,seat),seat===0&&['starting','turn'].includes(phase));
}
for(const change of ['none','turn','match','membership','captain','phase']){
  const g=fixture('w'),r=g.session.state.room;r.phase='turn';r.seats[0].captain=true;
  let confirmText,confirmAction;g.busy=false;g.actions=[];g.notices=[];
  g.confirm=(text,action)=>{confirmText=text;confirmAction=action;};g.action=kind=>g.actions.push(kind);g.showNotice=text=>g.notices.push(text);
  g.tryEndGame();assert.equal(confirmText,'是否结束本局游戏？');assert.equal(g.actions.length,0,'opening/cancelling confirmation cannot end');
  if(change==='turn')r.turn={turnId:2};
  if(change==='match')r.matchId='new-match';
  if(change==='membership')r.seats[0].membershipId='new-member';
  if(change==='captain')r.seats[0].captain=false;
  if(change==='phase')r.phase='waiting';
  confirmAction();assert.equal(g.actions.join(','),['none','turn'].includes(change)?'end_game':'');
  assert.equal(g.notices.length,['none','turn'].includes(change)?0:1);
}
for(const user of ['b','observer']){const g=fixture(user);g.session.state.room.phase='turn';g.session.state.room.seats[0].captain=true;g.confirm=()=>assert.fail('noncaptain confirmation');g.tryEndGame();}
console.log('Captain-only active-game end, old match/membership confirmation guards and draw sound/reward mapping passed.');
const cover=fixture('b');let viewport={width:720,height:1560};cover.containerSize=()=>viewport;
cover.renderResult();
let layer=cover.overlay.getChildByName('Result');
assert.deepEqual([layer.getComponent(UITransform).width,layer.getComponent(UITransform).height],[720,1560]);
assert.deepEqual(layer.getComponent(Graphics).rectArgs,[-360,-780,720,1560],'settlement veil fills a tall container');
viewport={width:1480,height:850};cover.fitContainerLayers();
assert.deepEqual(layer.getComponent(Graphics).rectArgs,[-740,-425,1480,850],'settlement veil follows rotation without repainting the card');
const winner=fixture('b');winner.containerSize=()=>({width:720,height:1560});
winner.result={...result,matchId:'win',reason:'five_in_row',winnerSeat:1,loserSeat:0,winningLine:[]};
winner.session.state.room.matchId='win';winner.resultStage='mvp';winner.resultAge=3;
winner.avatar=()=>new Node('portrait');winner.opacity=()=>{};winner.confetti=()=>{};
winner.renderResult();
layer=winner.overlay.getChildByName('Result');
assert.equal(layer.getComponent(Graphics).fillColor.a,172,'MVP keeps its own veil opacity');
assert.deepEqual(layer.getComponent(Graphics).rectArgs,[-360,-780,720,1560],'MVP veil fills a tall container');
console.log('Settlement and MVP veils cover the full container and resize with it.');
