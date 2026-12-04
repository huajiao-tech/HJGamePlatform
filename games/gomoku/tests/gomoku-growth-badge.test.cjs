// Exercise the real display component without a window; browser QA still owns
// font/texture/rasterization evidence. No fake growth is shipped into the game.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const ts=require(path.join(root,'node_modules/typescript'));
class Node {
  constructor(name){this.name=name;this.children=[];this.components=new Map();this.events=new Map();}
  setParent(p){this.parent=p;p.children.push(this);}setPosition(x,y){this.position={x,y};}
  addComponent(T){const c=new T();c.node=this;this.components.set(T,c);return c;}getComponent(T){return this.components.get(T);}
  on(kind,fn){this.events.set(kind,fn);}
}
Node.EventType={TOUCH_END:'touch-end'};
class UITransform {setContentSize(width,height){this.width=width;this.height=height;}setAnchorPoint(x,y){this.anchor={x,y};}}
class Color {constructor(...rgba){this.rgba=rgba;}}
class Graphics {
  commands=[];clears=0;
  rect(...v){this.commands.push(['rect',...v]);}circle(...v){this.commands.push(['circle',...v]);}
  roundRect(x,y,w,h,r){assert(w>0&&h>0&&r<=Math.min(w,h)/2);this.commands.push(['roundRect',x,y,w,h,r]);}
  fill(){}clear(){this.clears++;this.commands=[];}
}
class Label {}Label.HorizontalAlign={CENTER:1};Label.VerticalAlign={CENTER:1};Label.Overflow={CLAMP:1};
class Sprite {}Sprite.SizeMode={CUSTOM:1};
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Color,Graphics,Label,Layers:{Enum:{UI_2D:1}},Node,Sprite,UITransform};
const modules={};
function load(name){
  if(modules[name])return modules[name];
  const source=fs.readFileSync(path.join(root,'assets/scripts',name+'.ts'),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
  const m={exports:{}};vm.runInNewContext(code,{module:m,exports:m.exports,require:id=>id==='cc'?cc:load(id.replace('./',''))});return modules[name]=m.exports;
}
const {GrowthBadge}=load('GrowthBadge');
const node=new Node('GrowthBadge'),badge=node.addComponent(GrowthBadge),cup={},star={};let explanations=0,details=0;
badge.initialize(new Map([['UI025:trophy',cup],['PG002:star-filled',star]]),()=>explanations++,()=>details++);
function find(parent,name){if(parent.name===name)return parent;for(const child of parent.children){const found=find(child,name);if(found)return found;}}
const text=name=>find(node,name).getComponent(Label),fill=find(node,'MintProgressFill').getComponent(Graphics);
assert.equal(find(node,'UI025:trophy').getComponent(Sprite).spriteFrame,cup);
assert.equal(find(node,'PG002:star-filled').getComponent(Sprite).spriteFrame,star);
assert.equal(find(node,'TrophyExplanation').getComponent(Graphics).commands.filter(c=>c[0]==='circle').length,3,'reference badge has outer ring, inner rim and dark center');
assert(find(node,'ReferenceBackdrop').getComponent(Graphics).commands.length>50,'backdrop has a real fading capsule, not the old naked icon');
assert.equal(text('ProgressCount').string,'— / —');assert.equal(fill.commands.length,0);
const g={rank:'初段',level:10,stars:0,starProgress:10,starRequired:20,maxRank:false,lifetimeTrophies:10,todayEarned:10};
const before=JSON.stringify(g);badge.setGrowth(g);
assert.equal(text('Level').string,'十级');assert.equal(text('Stars').string,'0');assert.equal(text('ProgressCount').string,'10 / 20');
assert.equal(fill.commands[0][3],67,'half progress is exactly half of the track');
const clears=fill.clears;badge.setGrowth({...g,growthVersion:100});assert.equal(fill.clears,clears,'status polling cannot repaint unchanged geometry');
assert.equal(JSON.stringify(g),before,'presentation never awards trophies or mutates authoritative growth');
badge.setGrowth({...g,stars:1,starProgress:0,lifetimeTrophies:20});assert.equal(text('Stars').string,'1');assert.equal(fill.commands.length,0);
badge.setGrowth({...g,starProgress:1});assert.equal(fill.commands[0][3],6.7,'small rewards retain their true fraction without a minimum-width lie');
badge.setGrowth({...g,rank:'九段',level:1,stars:3,starProgress:0,maxRank:true,lifetimeTrophies:5401});
assert.equal(text('Level').string,'一级');assert.equal(text('Stars').string,'3');assert.equal(text('ProgressCount').string,'20 / 20');assert.equal(fill.commands[0][3],134);
find(node,'TrophyExplanation').events.get('touch-end')();find(node,'GrowthDetails').events.get('touch-end')();
assert.equal(explanations,1);assert.equal(details,1,'cup help and progress details retain separate interactions');
badge.setGrowth();assert.equal(text('ProgressCount').string,'— / —');assert.equal(fill.commands.length,0);
console.log('Gomoku reference growth badge: assets, borders, loading, proportional fill, promotion, max rank, repaint and hit targets passed.');
