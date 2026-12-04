const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..'),ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Vec3 {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}}
class Color {constructor(...v){this.value=v;}fromHEX(x){this.hex=x;return this;}}
const cc={_decorator:{ccclass:()=>c=>c},Component:class{},Vec3,Color,sys:{isNative:true,os:'Android'}};
const cache={},real=['CuePlacement','TargetGuide','GameLayout','EmbeddingProbe','AuthorityPlayback','AuthorityState','BallOrientation','TableArt'];
function load(name){if(cache[name])return cache[name];const m={exports:{}};
 const js=ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
 vm.runInNewContext(js,{module:m,exports:m.exports,console,require:id=>id==='cc'?cc:real.includes(id.slice(2))?load(id.slice(2)):{} });return cache[name]=m.exports;}
const {forbiddenFirstContact,targetGuide}=load('TargetGuide'),{embeddedViewport,tableRailRatio}=load('GameLayout');
const close=(a,b,why)=>assert(Math.abs(a-b)<1e-9,`${why}: ${a} != ${b}`);
const rack=new Float64Array(80);for(let id=1;id<=15;id++)rack[id*5+4]=1;
const contact=id=>[0,0,0,id];
assert.equal(forbiddenFirstContact(rack,contact(9),0,[1,2]),true,'solid player sees stripe warning');
assert.equal(forbiddenFirstContact(rack,contact(1),1,[1,2]),true,'stripe player sees solid warning');
assert.equal(forbiddenFirstContact(rack,contact(1),0,[1,2]),false,'own group is legal');
assert.equal(forbiddenFirstContact(rack,contact(9),0,[0,0]),false,'open table has no group warning');
assert.equal(forbiddenFirstContact(rack,contact(9),-1,[1,2]),false,'observer cannot own a target group');
assert.equal(forbiddenFirstContact(rack,contact(-1),0,[1,2]),false,'cushion first has no target warning');
assert.equal(forbiddenFirstContact(rack,contact(8),0,[1,2]),true,'eight is forbidden before own group clears');
assert.equal(forbiddenFirstContact(rack,contact(8),1,[1,2]),true,'stripe player also cannot target eight early');
for(let id=1;id<=7;id++)rack[id*5+4]=0;
assert.equal(forbiddenFirstContact(rack,contact(8),0,[1,2]),false,'eight becomes legal after own group clears');
assert.equal(forbiddenFirstContact(rack,contact(8),1,[1,2]),true,'opponent clearing solids does not qualify stripes for eight');
rack[9*5+4]=0;
assert.equal(forbiddenFirstContact(rack,contact(9),0,[1,2]),false,'pocketed ball cannot be targeted');
for(let id=10;id<=15;id++)rack[id*5+4]=0;
assert.equal(forbiddenFirstContact(rack,contact(8),1,[1,2]),false,'stripe player may target eight after own group clears');
const g=new Float64Array(128);g.set([3,1.27,2.54,.0381,4,0,4,8]);g.set([0,0,1.27,0,1.27,0,1.27,2.54,1.27,2.54,0,2.54,0,2.54,0,0],8);
function fixture(angle=0){const s=new Float64Array(80);s[5]=.635;s[6]=1.27;s[9]=1;return {s,hit:[s[5]-2*g[3]*Math.cos(angle),s[6]-2*g[3]*Math.sin(angle),.3,1]};}
for(let i=0;i<36;i++){const angle=i*Math.PI/18,{s,hit}=fixture(angle),line=targetGuide(s,hit,g);
 close(Math.hypot(line.x2-line.x1,line.y2-line.y1),6*g[3],'three diameters');
 close(line.x1,s[5]+g[3]*Math.cos(angle),'starts at surface x');close(line.y1,s[6]+g[3]*Math.sin(angle),'starts at surface y');
 close((line.x2-line.x1)*Math.sin(angle)-(line.y2-line.y1)*Math.cos(angle),0,'contact-normal direction');}
let {s,hit}=fixture();s[10]=.635+.15;s[11]=1.27;s[14]=1;
let line=targetGuide(s,hit,g);close(line.x2,s[10]-g[3],'first other ball clips line');
({s,hit}=fixture());s[5]=1.15;hit[0]=s[5]-2*g[3];line=targetGuide(s,hit,g);close(line.x2,1.27,'rail clips line');
const pocket=g.slice();pocket[5]=1;pocket.set([.80,1.27,.06,.06,1,0,.83,0],24);
({s,hit}=fixture());line=targetGuide(s,hit,pocket);close(line.x2,.74,'well clips line');
for(const invalid of [[0,0,0,-1],[0,0,0,99],[NaN,0,0,1],[s[5],s[6],0,1]])assert.equal(targetGuide(s,invalid,g),undefined);
s[9]=0;assert.equal(targetGuide(s,hit,g),undefined);
for(const [width,height] of [[376,360],[376,610],[320,540],[280,210],[430,500]]){
 const v=embeddedViewport(width,height,3),old=embeddedViewport(width,height,2);
 close(tableRailRatio(3),36/290,'reference rail ratio');close(v.outerWidth/v.layout.tableWidth,362/290,'reference frame bound');
 close((v.outerHeight-v.outerWidth)/v.layout.tableWidth,1,'2:1 cloth');close(v.tableTop,old.tableTop,'same top');
 assert(v.outerWidth<=v.width*.75+1e-8);assert(v.trayY+10<v.tableBottom);assert(v.trayY-10>=-v.height/2+2-1e-8);
 const pocketSpan=14*16+14,pocketScale=Math.min(1,(v.trayWidth-8)/pocketSpan);
 assert((v.trayWidth-pocketSpan*pocketScale)/2>=4-1e-8,'15 balls fit the table 3 tray with four-unit insets');
 if(v.trayWidth>=pocketSpan+8)close(pocketScale,1,'wide table 3 trays retain 14/16 ball geometry');
 if(width===320&&height===540){close(v.trayWidth,216,'normalized narrow table 3 tray width');assert(pocketScale<1);}
 assert(v.layout.spinTouchX-v.layout.spinTouchWidth/2>=v.outerWidth/2-1e-8);assert(v.layout.menuX-23>=v.outerWidth/2-1e-8);
}
// Actual component authority application must choose geometry even without a
// waiting-room snapshot, and must also select it on first mid-shot observation.
const proto=load('EmbeddingProbe').EmbeddingProbe.prototype,buffer=new ArrayBuffer(4096),geom=new Float64Array(buffer,640,128),state=new Float64Array(buffer,0,80);
let physics=4,table=3,resets=0;
const core={memory:{buffer},practice_physics_version:()=>physics,practice_table_version:()=>table,
 practice_table_geometry:()=>640,practice_state:()=>0,match_reset_config(p,t){resets++;physics=p;table=t;geom.set(g);geom[0]=t;geom[3]=t===3?.0381:.028575;state.fill(0);state[0]=.635;state[1]=.635;state[4]=1;return 1;},
 restoreSettled(p,t,balls){assert.equal(p,physics);assert.equal(t,table);state.set(balls);return true;}};
core.match_reset_config(4,3);
const c=Object.create(proto);Object.assign(c,{core,embeddedSDK:false,state:new Float64Array(80),meta:new Float64Array(20),network:{marker:1,serverNow:()=>0},rotations:[],pockets:{reset(){}},audio:{stop(){}},cancelInput(){}});
function room(p,t,id,phase='waiting'){return {matchId:id,versions:{protocol:1,physics:p,rules:1,table:t},phase,revision:1,ready:[false,false],turnId:0,snapshot:null,trajectory:null};}
c.applyAuthority(room(4,3,'new'));close(c.ballRadius,.0381,'new waiting room radius');assert.equal(c.tableGeometry[0],3);
const count=resets;c.applyAuthority(room(4,3,'new'));assert.equal(resets,count,'same room refresh does not reset core');assert.equal(c.network.marker,1,'no reconnect');
// A fresh observer may arrive while the authoritative trajectory is moving.
const moving=room(4,3,'new-playing','playing');moving.playbackStartMs=0;moving.trajectory={operationId:'shot',frames:[{time:0}],duration:1};
c.network.serverNow=()=>0;c.applyAuthority(moving);close(c.ballRadius,.0381,'mid-shot observer uses room geometry');assert.equal(c.networkGeometryReady,false,'cannot shoot during playback');
const beforeLegacy=resets;c.applyAuthority(room(3,2,'old'));assert.equal(c.unsupported,'room','unsupported legacy room is rejected explicitly');
assert.equal(resets,beforeLegacy,'unsupported room does not reset current geometry');assert.equal(c.network.marker,1,'unsupported room does not replace network session');
console.log('PASS native table3 geometry/layout, target ray length/direction/occlusion, waiting/mid-shot authority selection, unsupported version and session preservation');
