const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');

function fixture(){
 const counts={nodes:0,destroyed:0};
 class Node{
  static EventType={ACTIVE_IN_HIERARCHY_CHANGED:'active'};
  constructor(name){this.name=name;this.children=[];this.components=new Map();this.active=true;counts.nodes++;}
  get activeInHierarchy(){return this.active&&(!this.parent||this.parent.activeInHierarchy)}
  setParent(parent){this.removeFromParent();this.parent=parent;parent.children.push(this)}
  removeFromParent(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null}
  destroy(){counts.destroyed++;this.active=false}setPosition(x,y){this.x=x;this.y=y}setScale(){}on(){}
  addComponent(Type){const value=new Type();value.node=this;this.components.set(Type,value);return value}
  getComponent(Type){return this.components.get(Type)}
 }
 class UITransform{setContentSize(){}}
 class Graphics{clear(){}roundRect(){}circle(){}ellipse(){}moveTo(){}lineTo(){}close(){}fill(){}}
 class Color{static fromHEX(){}}
 class Label{static HorizontalAlign={CENTER:0};static VerticalAlign={CENTER:0};static Overflow={SHRINK:0};}
 class EditBox{static InputMode={SINGLE_LINE:0};static KeyboardReturnType={DONE:0};}
 const cc={Node,UITransform,Graphics,Color,Label,EditBox,Layers:{Enum:{UI_2D:1}}},api={};
 const source=fs.readFileSync(path.join(__dirname,'../assets/scripts/game/EntryScreen.ts'),'utf8');
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText)(()=>cc,api);
 const screen=new api.EntryScreen(new Node('Root'),()=>new Node('Fruit'));
 const state={phase:'waiting',mode:'multiplayer',publicRoom:true,canSelectMode:false,progress:1,nickname:'观众',connected:true,busy:false,error:'',loadingFailed:false,roomCode:'',userId:'viewer',hostId:'owner',players:[{id:'owner',name:'房主',ready:false,left:false}],primaryLabel:'加入游戏',primaryEnabled:true,status:'等待好友加入'};
 screen.update(state);return {screen,state,counts};
}

test('waiting ACK, error and connection refreshes retain the actual rendered join button and fruit nodes',()=>{
 const {screen,state,counts}=fixture(),button=screen.buttons.get('primary'),before={...counts};
 const point={x:145,y:-230};assert.equal(screen.action(point,point),'primary');
 for(let frame=0;frame<60;frame++){
  const busy=frame%2===0;
  screen.update({...state,busy,status:'heartbeat '+frame,progress:frame/60,error:frame===30?'请重试':''});
  assert.equal(screen.buttons.get('primary'),button);
  assert.equal(screen.action(point,point),busy?null:'primary');
 }
 assert.deepEqual(counts,before,'temporary permission changes never destroy/recreate the native UI tree');
 screen.update({...state,primaryLabel:'准备'});assert.equal(button.label.string,'准备');
 assert.equal(screen.action(point,point),'primary');
});

test('mode changes rebuild seats once while busy loss and recovery preserve mode and button targets',()=>{
 const {screen,state,counts}=fixture();state.canSelectMode=true;state.userId='owner';screen.update(state);
 const before={...counts};screen.update({...state,busy:true});screen.update({...state,busy:false});
 assert.deepEqual(counts,before);
 const point={x:140,y:205};assert.equal(screen.action(point,point),'single');
 screen.update({...state,mode:'single'});assert.ok(counts.destroyed>before.destroyed);
 const after={...counts};screen.update({...state,mode:'single',busy:true});screen.update({...state,mode:'single',busy:false});
 assert.deepEqual(counts,after);
});

test('a resource retry stays available before the room connection is ready',()=>{
 const {screen,state}=fixture(),point={x:0,y:-268};
 screen.update({...state,phase:'loading',connected:false,loadingFailed:true,error:'missing image'});
 assert.equal(screen.action(point,point),'retry');
});
test('a nonparticipant cannot press leave, and joining enables the same button in place',()=>{
 const {screen,state,counts}=fixture(),point={x:-145,y:-230};
 screen.update({...state,secondaryEnabled:false});const button=screen.buttons.get('secondary'),before={...counts};
 assert.equal(button.target.enabled,false);assert.equal(screen.action(point,point),null);
 screen.update({...state,secondaryEnabled:true});assert.equal(screen.buttons.get('secondary'),button);
 assert.equal(screen.action(point,point),'secondary');assert.deepEqual(counts,before);
});
