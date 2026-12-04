// Geometry and actual component input handlers; engine/physics are isolated doubles.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const resolutions=[];
class Vec3 {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}}
const cc={_decorator:{ccclass:()=>c=>c},Component:class{},Vec3,sys:{isNative:true,os:'iOS'},view:{setDesignResolutionSize:(...args)=>resolutions.push(args)},ResolutionPolicy:{SHOW_ALL:1}};
const modules={};
function load(name){
 if(modules[name])return modules[name];
 const source=fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
 const module={exports:{}};
 vm.runInNewContext(code,{module,exports:module.exports,require:id=>id==='cc'?cc:['./GameLayout','./CuePlacement'].includes(id)?load(id.slice(2)):{},console});
 return modules[name]=module.exports;
}
const {embeddedViewport,expandedEmbeddedViewport,widthLockedViewport,STANDARD_LAYOUT,LIVE_ROOM_LAYOUT}=load('GameLayout');
const readyProto=load('ReadyPresentation').ReadyPresentation.prototype;
const close=(a,b,message)=>assert(Math.abs(a-b)<1e-6,`${message}: ${a} != ${b}`);
for(const [w,h] of [[376,360],[376.3,423.6],[376.3,570],[390,610],[390,430],[430,500],[320,360],[320,540],[280,240],[260,210],[640,360],[376,812]]){
 const v=embeddedViewport(w,h),l=v.layout;
 close(v.width*v.scale,w,'physical width');close(v.height*v.scale,h,'physical height');
 close(v.height/2-v.tableTop,8,'top margin');
 assert(v.outerWidth<=v.width*.75+1e-6,'outer table respects target width');
 assert(v.width/2-v.outerWidth/2>=46-1e-6,'side lanes fit real control hit regions');
 close(2*.028575/1.27*l.ballScale,.045,'ball diameter / playable width is unchanged');
 close((v.outerHeight-v.outerWidth)/l.tableWidth,1,'playable table keeps 2:1 proportions');
 close(l.tableY+v.outerHeight/2,v.tableTop,'top alignment');
 assert(v.trayY+10<v.tableBottom,'expanded tray clears the table');
 assert(v.trayY-10>=-v.height/2+2-1e-6,'expanded tray remains inside short viewport');
 const pocketSpan=14*16+14,pocketScale=Math.min(1,(v.trayWidth-8)/pocketSpan);
 assert((v.trayWidth-pocketSpan*pocketScale)/2>=4-1e-6,'15 balls retain four-unit tray side insets');
 if(v.trayWidth>=pocketSpan+8)close(pocketScale,1,'wide trays retain 14/16 ball geometry');
 if(w===320&&h===540){close(v.trayWidth,216,'normalized narrow tray width');assert(pocketScale<1,'narrow tray scales the row');}
 assert(l.buttonY+l.buttonHeight/2<l.statusY-12,'status and action panel remain separate');
 assert(l.buttonY-l.buttonHeight/2>v.tableTop-v.outerHeight*.35,'actions stay in upper table, clear of host chat');
 assert(l.buttonWidth<l.tableWidth,'action panel stays within table width');
 assert(l.menuX-23>=v.outerWidth/2 && l.menuX+23<=v.width/2,'menu hit area avoids table and viewport edge');
 assert(l.spinTouchX-l.spinTouchWidth/2>=v.outerWidth/2,'spin hit area avoids table');
 assert(l.fineAimX-l.fineAimTouchWidth/2>=v.outerWidth/2,'fine aim hit area avoids table');
 assert(l.fineAimX+l.fineAimTouchWidth/2<=v.width/2,'fine aim hit area stays in side lane');
 assert(l.fineAimY+l.fineAimHeight/2<=l.spinY-l.spinTouchHeight/2-4,'fine aim clears spin control');
 assert(l.fineAimY-l.fineAimHeight/2>=-v.height/2+6,'fine aim stays visible in short viewport');
 assert(-l.cueX-19>=v.outerWidth/2,'power hit area avoids table');
 assert(l.playerY+25*l.playerScale<=v.height/2,'portrait inside viewport');
 close(v.groupStep,24,'side-ball centers leave four units around 20-unit balls');
 assert(v.groupY+10<l.playerY-30-8.5,'first side ball clears the nickname');
 assert(v.groupY-6*v.groupStep-10>l.menuY+23,'menu below remaining balls');
 assert(l.spinTouchY+l.spinTouchHeight/2+2<=l.menuY-l.menuTouchSize/2,'spin and menu touch regions stay distinct');
 assert(l.cueY+l.cueHeight/2<v.groupY-6*v.groupStep-10,'cue below remaining balls');
 assert(l.cueY-l.cueHeight/2-20>=-v.height/2,'cancel label inside viewport');
 assert(440*l.panelScale<=v.height-16+1e-6 && 332*l.panelScale<=v.width-16+1e-6,'modal fits');
 assert(l.panelY+220*l.panelScale<v.tableTop,'modal clears top edge');
 assert(l.panelY-220*l.panelScale>=v.height/2-v.height*.62,'modal stays in upper viewport');
}
for(const dims of [[0,360],[376,0],[-1,360],[NaN,300],[300,Infinity]])assert.equal(embeddedViewport(...dims),undefined);
const photographed=embeddedViewport(376.3,423.6);
const oldOuterWidth=138*(1+2*3.8*.028575/1.27)*376.3/390;
assert(photographed.outerWidth>oldOuterWidth*1.15,'photographed viewport should enlarge table by at least 15%');
const tall=embeddedViewport(376.3,570);
close(tall.outerWidth*tall.scale/376.3,.75,'live-room table reaches 75% width');
const full=expandedEmbeddedViewport(376,812,{x:0,y:220,width:376,height:360});
const playable=embeddedViewport(376,360);
close(full.layout.tableWidth,playable.layout.tableWidth,'expanded surface preserves table width');
close(full.layout.tableY,playable.layout.tableY,'expanded surface preserves table position');
close(full.renderWidth*full.scale,376,'full surface width in UIKit points');
close(full.renderHeight*full.scale,812,'full surface height in UIKit points');
close(full.offsetY*full.scale,812/2-220-360/2,'playable center offset');
const android=widthLockedViewport(1080,2340);
close(android.width,390,'Android design width remains fixed');
close(android.height,845,'Android height follows full native surface');
const androidGroupBottom=LIVE_ROOM_LAYOUT.playerY-62-6*24-10;
assert(androidGroupBottom>LIVE_ROOM_LAYOUT.menuY+23,'Android menu clears seven spaced side balls');
assert(LIVE_ROOM_LAYOUT.cueY+LIVE_ROOM_LAYOUT.cueHeight/2<androidGroupBottom,'Android cue clears side balls');
assert(LIVE_ROOM_LAYOUT.spinTouchY+LIVE_ROOM_LAYOUT.spinTouchHeight/2+2<=LIVE_ROOM_LAYOUT.menuY-LIVE_ROOM_LAYOUT.menuTouchSize/2,'Android spin clears menu');
assert(LIVE_ROOM_LAYOUT.menuY-LIVE_ROOM_LAYOUT.spinY<=50,'Android right controls form a compact stack');
assert(LIVE_ROOM_LAYOUT.fineAimHeight>=96,'roller retains the enlarged vertical travel surface');
assert(LIVE_ROOM_LAYOUT.fineAimY+LIVE_ROOM_LAYOUT.fineAimHeight/2<=LIVE_ROOM_LAYOUT.spinY-LIVE_ROOM_LAYOUT.spinTouchHeight/2-4,'Android wheel clears spin');
assert(LIVE_ROOM_LAYOUT.fineAimY-LIVE_ROOM_LAYOUT.fineAimHeight/2>=-208,'Android wheel clears the photographed floating ad');
assert(LIVE_ROOM_LAYOUT.fineAimX+LIVE_ROOM_LAYOUT.fineAimTouchWidth/2<=android.width/2,'Android wheel stays in side lane');
for(const region of [{x:-1,y:0,width:376,height:360},{x:0,y:500,width:376,height:360},
                     {x:0,y:0,width:0,height:360}])
 assert.equal(expandedEmbeddedViewport(376,812,region),undefined,'reject invalid playable rect');
const proto=load('EmbeddingProbe').EmbeddingProbe.prototype;
function component(){
 const c=Object.create(proto);
 c.resultFlow=new (load('ResultFlow').ResultFlow)();
 const readyScene=Object.create(readyProto);Object.assign(readyScene,{root:{active:false},scale:1,width:390,height:540,menuOpen:false,lastKey:'',primaryShown:true,buttonY:-205});
 Object.assign(c,{embeddedSDK:true,sdkViewportWidth:0,sdkViewportHeight:0,held:new Set(),releasedBeforeReuse:new Set(),pressedPointer:null,queueRedraw(){},state:new Float64Array(80),meta:new Float64Array(20),panel:'',audio:{gesture(){},playEffect(){},aimWheel(){}},sdkConfig:{},network:{marker:'same-session'},readyScene});
 return c;
}
for(const [width,height] of [[376,360],[376.3,423.6],[280,240],[430,500]]){
 const c=component(),network=c.network;
 c.charging=true;c.pressedPointer={id:3,source:'touch'};c.touchId=3;c.resizeSDKViewport(width,height);
 assert.equal(c.network,network,'resize must not replace network');assert.equal(c.charging,false);assert.equal(c.touchId,null);assert.equal(c.pressedPointer,null);
 const l=c.layout;
 for(const [x,y] of [[-.45,-.92],[.45,-.92],[-.45,.92],[.45,.92]]){
  const p=new Vec3(x*c.scale,y*c.scale+c.tableY);
  assert(c.insideTable(p),'all four table corners accept touch');
  c.place(p);close(c.placement.x,x,'placement x round trip');close(c.placement.y,y,'placement y round trip');
  c.ready=()=>true;c.state[0]=0;c.state[1]=0;c.aim(p);close(c.angle,Math.atan2(y,x),'aim round trip');
 }
 assert(!c.insideTable(new Vec3(0,c.sdkViewport.tableTop+1)));
 c.openPanel=name=>{c.panel=name;};c.ready=()=>false;c.core={};c.meta[0]=0;
 c.downAt({id:1,p:new Vec3(l.menuX,l.menuY),source:'touch'});assert.equal(c.panel,'menu');
 c.panel='';c.downAt({id:2,p:new Vec3(l.spinTouchX,l.spinTouchY),source:'touch'});assert.equal(c.panel,'spin');
 c.panel='';
 for(const phase of [1,2,3,4]){c.meta[0]=phase;assert.equal(c.primaryVisible(),false,'native online gameplay uses result and ready scenes, not a bottom primary');}
 c.meta[0]=0;c.readyScene.root.active=true;c.readyScene.width=c.sdkViewport.width;c.readyScene.height=c.sdkViewport.height;
 c.readyScene.scale=Math.min(1,c.readyScene.width/390,c.readyScene.height/540);
 c.readyPrimary=()=>{c.joined=true;};
 c.downAt({id:3,p:new Vec3(83*c.readyScene.scale,-205*c.readyScene.scale),source:'touch'});assert(c.joined,'waiting primary routes through ready view');
 c.readyScene.root.active=false;
 c.ready=()=>true;c.beginCharge=source=>{c.charging=true;c.chargeSource=source;};
 c.downAt({id:4,p:new Vec3(l.cueX,l.cueY),source:'touch'});assert.equal(c.chargeSource,'slider');
 c.dragSlider(new Vec3(l.cueX,l.cueY-l.cueTravel));assert.equal(c.power,1);assert.equal(c.cancelCharge,false);
 const resolutionCount=resolutions.length;c.resizeSDKViewport(width,height);assert.equal(resolutions.length,resolutionCount,'same size is idempotent');
 c.resizeSDKViewport(0,0);assert.equal(c.charging,false);assert.equal(resolutions.length,resolutionCount,'zero size does not create invalid Cocos resolution');
 c.joined=false;c.panel='';c.readyScene.root.active=true;
 c.downAt({id:5,p:new Vec3(83*c.readyScene.scale,-205*c.readyScene.scale),source:'touch'});assert.equal(c.joined,false,'zero viewport blocks ready actions');
 c.resizeSDKViewport(width,height);assert.equal(resolutions.length,resolutionCount+1,'same dimensions restore after zero size');
 assert.equal(c.network,network);
 // Free-ball placement remains drag/release, without an action panel covering cloth.
 c.readyScene.root.active=false;c.meta[0]=3;c.panel='';c.touchId=null;c.charging=false;
 c.placing=()=>true;c.currentGesture=()=>true;c.confirmPlace=()=>{c.confirmed=true;};
 const placePoint=new Vec3(0,c.tableY);
 c.downAt({id:6,p:placePoint,source:'touch'});assert.equal(c.chargeSource,'placement');
 c.upAt({id:6,p:placePoint,source:'touch'});assert(c.confirmed);
 const panelPoint=new Vec3(30*c.layout.panelScale,c.layout.panelY+70*c.layout.panelScale);
 const local=c.panelPoint(panelPoint);close(local.x,30,'modal x hit transform');close(local.y,70,'modal y hit transform');
 c.resizeSDKViewport(width+1,height);assert.equal(c.network,network);
}
{
 const c=component();
 c.gameplayRoot={x:0,y:0,setPosition(x,y){this.x=x;this.y=y;}};
 c.readyScene.root.setPosition=(x,y)=>{c.readyScene.root.x=x;c.readyScene.root.y=y;};
 c.node={getComponent(){return {convertToNodeSpaceAR:p=>p};}};
 c.resizeSDKViewport(376,812,0,220,376,360);
 close(c.gameplayRoot.y,full.offsetY,'table root follows playable rect');
 close(c.readyScene.root.y,full.offsetY,'ready view follows playable rect');
 const pointer=c.local({getUILocation:()=>new Vec3(18,29+full.offsetY)});
 close(pointer.x,18,'touch x maps to playable coordinates');
 close(pointer.y,29,'touch y maps to playable coordinates');
}
// A touch beginning inside an iOS control remains owned beyond the table and
// viewport. Exercise MOVE and END separately, including END without a MOVE.
for(const [width,height] of [[376,360],[376,570]]){
 const c=component();c.resizeSDKViewport(width,height);
 const l=c.layout,at=(id,x,y)=>({id,source:'touch',p:new Vec3(x,y)});
 c.core={};c.meta[0]=1;c.ready=()=>true;c.placing=()=>false;
 c.state[0]=0;c.state[1]=0;c.angle=.4;
 const start=at(10,0,c.tableY+20),outside=at(10,c.sdkViewport.width,c.tableY-100);
 c.receiveDown(start);c.moveAt(outside);
 assert.equal(c.touchId,10,'aim remains owned outside viewport');
 const draggedAngle=.4+Math.atan2(-100,outside.p.x)-Math.PI/2;
 close(c.angle,draggedAngle,'relative aim continues beyond viewport');
 c.moveAt(at(11,0,c.tableY+50));
 close(c.angle,draggedAngle,'second touch cannot steer captured aim');
 c.receiveUp(outside);assert.equal(c.touchId,null);assert.equal(c.charging,false,'aim release never shoots');
 c.receiveDown(outside);assert.equal(c.touchId,null,'outside start cannot initiate aim');c.receiveUp(outside);
 c.receiveDown(start);c.meta[8]++;c.moveAt(outside);assert.equal(c.touchId,null,'changed turn cancels captured aim');c.receiveUp(outside);
 const shots=[];c.shoot=function(){shots.push(this.power);this.charging=false;this.chargeSource='';};
 const grab=at(20,l.cueX,l.cueY-l.cueHeight/2+2);
 const over=at(20,l.cueX,Math.min(-c.sdkViewport.height,l.cueY-l.cueTravel-100));
 c.receiveDown(grab);c.moveAt(over);
 assert.equal(c.power,1,'over-pull beyond viewport saturates');assert.equal(c.cancelCharge,false);
 c.moveAt(at(20,l.cueX,grab.p.y-l.cueTravel*.4));close(c.power,.4,'return from over-pull reduces power');
 c.receiveUp(over);assert.deepEqual(shots,[1],'END uses final power');
 c.receiveUp(over);assert.equal(shots.length,1,'duplicate END cannot shoot');
 c.receiveDown(grab);c.receiveUp(over);assert.deepEqual(shots,[1,1],'over-pull END works without MOVE');
 c.receiveDown(grab);c.receiveUp(at(20,l.cueX+70,over.p.y));assert.equal(shots.length,2,'sideways release still cancels');
 c.receiveDown(grab);c.receiveUp(at(20,l.cueX,grab.p.y+25));assert.equal(shots.length,2,'upward release still cancels');
 c.receiveDown(grab);c.moveAt(over);c.pointerCancel({getID:()=>21});assert.equal(c.touchId,20,'other cancel cannot steal touch');
 c.pointerCancel({getID:()=>20});c.receiveUp(over);assert.equal(shots.length,2,'system cancel never shoots');
 c.receiveDown(start);c.moveAt(outside);c.resizeSDKViewport(width+1,height);assert.equal(c.touchId,null,'resize still cancels');
}
for(const layout of [STANDARD_LAYOUT,LIVE_ROOM_LAYOUT]){
 const c=component();c.embeddedSDK=false;c.network=undefined;c.layout=layout;const count=resolutions.length;c.resizeSDKViewport(376,360);
 assert.equal(c.layout,layout);assert.equal(resolutions.length,count,'Android/Web keep original layout');
 c.core={};c.meta[0]=3;assert(c.primaryVisible(),'standalone free-ball confirmation button unchanged');
 c.sliderStartY=layout.cueY;
 assert.equal(c.outsideSlider(new Vec3(layout.cueX,layout.cueY-layout.cueTravel-25)),false,'over-pull has no lower cancel boundary in any layout');
 c.ready=()=>true;c.currentGesture=()=>true;c.pressedPointer={id:1,source:'touch'};c.touchId=1;c.chargeSource='table-pending';
 c.insideTable=()=>false;c.moveAt({id:1,source:'touch',p:new Vec3(500,500)});
 assert.equal(c.touchId,null,'non-iOS table exit still cancels');
}
// All native slider entrypoints share the same captured-drag policy, without
// changing embedded layout selection or the separate cloth-aim boundaries.
for(const os of ['Android','iOS','OpenHarmony'])for(const embedded of [false,true]){
 cc.sys.os=os;cc.sys.platform=os==='OpenHarmony'?'OPENHARMONY':os.toUpperCase();
 const c=component();c.embeddedSDK=embedded;
 if(embedded)c.resizeSDKViewport(376,360);
 else{c.layout=LIVE_ROOM_LAYOUT;c.scale=c.layout.tableWidth/1.27;c.halfH=c.layout.tableWidth;}
 c.core={};c.meta[0]=1;c.ready=()=>true;c.placing=()=>false;c.charging=false;c.touchId=null;
 const l=c.layout,at=(id,x,y)=>({id,source:'touch',p:new Vec3(x,y)});
 const startY=l.cueY-l.cueHeight/2+2,grab=at(30,l.cueX,startY);
 const point=(fraction,x=l.cueX)=>at(30,x,startY-l.cueTravel*fraction);
 const over=point(5),shots=[],label=`${os} embedded=${embedded}`;
 c.shoot=function(){shots.push(this.power);this.charging=false;this.chargeSource='';};
 c.receiveDown(grab);c.moveAt(point(1));close(c.power,1,label+' reaches full power');
 c.moveAt(over);close(c.power,1,label+' over-pull stays full');assert.equal(c.cancelCharge,false,label);
 c.moveAt(point(.4));close(c.power,.4,label+' pullback reduces power');
 c.receiveUp(point(.6));close(shots[0],.6,label+' END uses final force');
 c.receiveUp(over);assert.equal(shots.length,1,label+' duplicate END cannot shoot');
 c.receiveDown(grab);c.receiveUp(over);assert.equal(shots.at(-1),1,label+' over-pull END without MOVE');
 for(const dx of [-32,32]){
  const count=shots.length;
  c.receiveDown(grab);c.receiveUp(point(.5,l.cueX+dx));close(shots.at(-1),.5,label+' side boundary is inclusive');
  assert.equal(shots.length,count+1,label+' each inclusive side boundary releases once');
 }
 for(const dx of [-32.01,32.01]){
  const count=shots.length;c.receiveDown(grab);c.receiveUp(point(.5,l.cueX+dx));
  assert.equal(shots.length,count,label+' release beyond side boundary cancels');
 }
 c.receiveDown(grab);c.moveAt(at(30,l.cueX,startY+24));
 assert.equal(c.cancelCharge,false,label+' upward boundary is inclusive');close(c.power,0,label+' upward movement clamps to zero');
 c.moveAt(at(30,l.cueX,startY+24.01));assert.equal(c.cancelCharge,true,label+' beyond upward boundary cancels');
 c.moveAt(point(.3));assert.equal(c.cancelCharge,false,label+' returning from upward cancellation restores drag');
 c.moveAt(point(.5,l.cueX+32.01));assert.equal(c.cancelCharge,true,label+' sideways MOVE cancels');
 c.moveAt(over);assert.equal(c.cancelCharge,false,label+' returning from sideways cancellation restores over-pull');
 c.receiveUp(point(.7));close(shots.at(-1),.7,label+' recovered drag uses final force');
 const count=shots.length;c.receiveDown(grab);c.receiveUp(at(30,l.cueX,startY+24.01));
 assert.equal(shots.length,count,label+' upward END without MOVE cancels');
 c.receiveDown(grab);c.moveAt(over);
 const other=at(31,l.cueX,startY-l.cueTravel*.2);
 c.receiveDown(other);c.moveAt(other);c.receiveUp(other);c.pointerCancel({getID:()=>31});
 assert.equal(c.touchId,30,label+' other pointer cannot change ownership');close(c.power,1,label+' other pointer cannot change force');
 c.pointerCancel({getID:()=>30});c.receiveUp(over);assert.equal(shots.length,count,label+' system cancel prevents late release');
 // Exercise the real shot submission guards as well as the drag geometry.
 c.ready=proto.ready;c.shoot=proto.shoot;c.core={practice_fault:()=>0};c.networkGeometryReady=true;
 for(const loss of ['turn','revision','expired','disconnected','busy']){
  let submitted=0;
  const room={id:'slider',matchId:'match',turnId:1,phase:'aim',deadlineMs:10000,snapshot:{stateVersion:'10',rules:{turn:0}}};
  c.meta[0]=1;c.meta[1]=0;c.meta[8]=10;
  c.network={room,seat:0,connection:'connected',busy:false,serverNow:()=>0,
   command(){submitted++;return Promise.resolve();}};
  c.autoAimKey=JSON.stringify([room.id,room.matchId,room.turnId,room.snapshot.stateVersion,0]);
  c.receiveDown(grab);c.moveAt(over);assert.equal(c.charging,true,label+' starts eligible network over-pull');
  if(loss==='turn')room.snapshot.rules.turn=1;
  if(loss==='revision')c.meta[8]++;
  if(loss==='expired')c.network.serverNow=()=>10000;
  if(loss==='disconnected')c.network.connection='reconnecting';
  if(loss==='busy')c.network.busy=true;
  c.receiveUp(over);assert.equal(submitted,0,label+' '+loss+' cannot submit an over-pull');
 }
}
cc.sys.os='iOS';cc.sys.platform=undefined;
console.log('PASS embedded proportions, overlay/HUD separation, input transforms, free-ball release, zero-size recovery, cloth-aim isolation and all-platform slider over-pull');
