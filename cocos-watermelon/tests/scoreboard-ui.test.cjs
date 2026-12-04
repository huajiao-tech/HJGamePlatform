const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');

function controller(loadPortraitImage=()=>new Promise(()=>{})) {
 const file=path.join(__dirname,'../assets/scripts/game/WatermelonGame.ts');
 const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
 const game=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WatermelonGame');
 const methods=['updateScoreboard','updatePortrait','loadScorePortrait','releaseScoreEntry'];
 const code=ts.transpileModule(`class Controller {${game.members.filter(node=>methods.includes(node.name?.getText(source))).map(node=>node.getText(source)).join('\n')}}`,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
 class UITransform {setContentSize(width,height){this.width=width;this.height=height}}
 class Graphics {clear(){}circle(){}stroke(){}ellipse(){}fill(){}}
 class Mask {static Type={GRAPHICS_ELLIPSE:1}}
 class Sprite {static SizeMode={CUSTOM:1}}
 class ScrollView {}
 class Node {
  static EventType={TOUCH_START:1,TOUCH_CANCEL:2,TOUCH_END:3};
  constructor(name,parent){this.name=name;this.children=[];this.components=new Map();this.isValid=true;this.active=true;if(parent)parent.children.push(this);this.addComponent(UITransform)}
  getComponent(Type){return this.components.get(Type)}
  addComponent(Type){const value=new Type();value.node=this;this.components.set(Type,value);return value}
  setPosition(x,y){this.x=x;this.y=y}on(){}destroy(){this.isValid=false}
 }
 const Type=new Function('ScrollView','UITransform','Graphics','Mask','Sprite','Node','INK','GREEN','getFrameProfile','loadPortraitImage',code+';return Controller;')(ScrollView,UITransform,Graphics,Mask,Sprite,Node,'ink','green',()=>null,loadPortraitImage);
 const c=new Type(),content=new Node('Scores'),scoreboard=new Node('Scoreboard');scoreboard.addComponent(ScrollView).content=content;
 const scheduled=[];
 Object.assign(c,{scoreboard,scoreEntries:new Map(),scoreboardWidth:0,scoreboardIds:new Set(),simulation:{score:0,phase:'playing'},network:{config:{userId:'p0'},room:{phase:'playing',players:[]}},
  uiNode:(name,parent)=>new Node(name,parent),circle(){},color:value=>value,sceneAlive:()=>true,updateScoreboardInput(){},
  label(parent,string){const node=new Node('Text',parent);return {node,string}},scheduleOnce(callback,delay){scheduled.push({callback,delay})}});
 return {c,scheduled,content};
}

for(const count of [7,8])test(`${count} public scores render and update without a tool atlas, keeping existing portrait nodes`,()=>{
 const {c,content}=controller();
 c.network.room.players=Array.from({length:count},(_,i)=>({id:'p'+i,name:'玩家'+i,score:i*321,avatarUrl:''}));
 c.updateScoreboard();assert.equal(c.scoreEntries.size,count);assert.equal(content.getComponent([...content.components.keys()][0]).width,count*92);
 const entries=[...c.scoreEntries.values()];
 entries.forEach((entry,i)=>{assert.equal(entry.number.string,String(i*321));assert.equal(entry.number.enableWrapText,false);assert.ok(entry.root.children.includes(entry.number.node));assert.equal(entry.root.children.some(n=>n.name==='CartoonNumber'),false)});
 c.network.room.players[0].score=1357;c.network.room.players[count-1].score=2800;c.updateScoreboard();
 assert.equal(entries[0].number.string,'1357');assert.equal(entries[count-1].number.string,'2800');assert.deepEqual([...c.scoreEntries.values()],entries);
 c.network.room.players.pop();c.updateScoreboard();assert.equal(entries[count-1].root.isValid,false);
});

const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('one of eight scores changes without rewriting other labels, rings, portraits or layout',()=>{
 const {c}=controller();c.network.room.players=Array.from({length:8},(_,i)=>({id:'p'+i,name:'玩家'+i,score:i,avatarUrl:''}));
 c.updateScoreboard();const writes=[];
 for(const [id,entry]of c.scoreEntries){
  for(const [name,label]of [['score',entry.number],['name',entry.label]]){
   let text=label.string;Object.defineProperty(label,'string',{get:()=>text,set:value=>{writes.push([id,name]);text=value}});
  }
  entry.root.setPosition=()=>writes.push([id,'position']);entry.ring.clear=()=>writes.push([id,'ring']);
 }
 c.updatePortrait=()=>writes.push(['portrait']);
 c.updateScoreboard();assert.deepEqual(writes,[]);
 c.network.room.players[3].score=1357;c.updateScoreboard();assert.deepEqual(writes,[['p3','score']]);
 writes.length=0;c.network.room.players[5].name='新名字';c.updateScoreboard();assert.deepEqual(writes,[['p5','name']]);
});
test('a failed portrait retries the same URL and hides its neutral fallback after success',async()=>{
 let calls=0,released=0;const {c,scheduled}=controller(async()=>{if(++calls===1)throw Error('temporary image failure');return {value:'portrait-frame',release(){released++}}});
 c.network.room.players=[{id:'p0',name:'我的名字',score:10,avatarUrl:'https://example.test/me.png'}];c.updateScoreboard();await flush();
 const entry=c.scoreEntries.get('p0');assert.equal(entry.portraitFallback.active,true);assert.equal(scheduled.length,1);assert.equal(scheduled[0].delay,2);
 scheduled.shift().callback();await flush();assert.equal(calls,2);assert.equal(entry.avatar.spriteFrame,'portrait-frame');assert.equal(entry.portraitFallback.active,false);
 c.releaseScoreEntry(entry);assert.equal(released,1);
});
test('portrait retries stop after three attempts, and retired portraits cannot be updated by late callbacks',async()=>{
 let calls=0;const {c,scheduled}=controller(async()=>{calls++;throw Error('unavailable')});
 c.network.room.players=[{id:'p0',name:'名字',score:0,avatarUrl:'https://example.test/me.png'}];c.updateScoreboard();await flush();
 while(scheduled.length){scheduled.shift().callback();await flush()}
 assert.equal(calls,3);assert.equal(c.scoreEntries.get('p0').portraitFallback.active,true);
 let resolve,released=0;const pending=controller(()=>new Promise(done=>{resolve=done}));pending.c.network.room.players=c.network.room.players;pending.c.updateScoreboard();
 const entry=pending.c.scoreEntries.get('p0');pending.c.releaseScoreEntry(entry);resolve({value:'late-frame',release(){released++}});await flush();
 assert.equal(released,1);assert.equal(entry.avatar.spriteFrame,null);
});
