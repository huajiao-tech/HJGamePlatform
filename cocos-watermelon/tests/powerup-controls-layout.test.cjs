const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
function controls(){
 const counts={nodes:0,clears:0,colors:0,opacityChanges:0,opacityWrites:0,paints:0};
 class Node{
  static EventType={ACTIVE_IN_HIERARCHY_CHANGED:'active'};
  constructor(name){counts.nodes++;this.name=name;this.children=[];this.components=new Map();this.active=true;this.x=0;this.y=0;this.handlers={}}
  get activeInHierarchy(){return this.active&&(!this.parent||this.parent.activeInHierarchy)}
  setParent(parent){this.parent=parent;parent.children.push(this)}
  addComponent(Type){const component=new Type();component.node=this;this.components.set(Type,component);return component}
  getComponent(Type){return this.components.get(Type)}
  setPosition(x,y){this.x=x;this.y=y}setScale(x,y){this.sx=x;this.sy=y}
  on(type,callback){this.handlers[type]=callback}
 }
 class UITransform{setContentSize(width,height){this.width=width;this.height=height}}
 class Graphics{clear(){counts.clears++}circle(){}fill(){}stroke(){}}
 class Color{constructor(){counts.colors++}static fromHEX(color,hex){color.hex=hex}}
 class Sprite{static SizeMode={CUSTOM:0}}
 class UIOpacity{constructor(){this.value=255}get opacity(){return this.value}set opacity(value){counts.opacityWrites++;if(value!==this.value)counts.opacityChanges++;this.value=value}}
 const cc={Node,UITransform,Graphics,Color,Sprite,UIOpacity,Layers:{Enum:{UI_2D:1}}},apis={};
 for(const name of ['PowerupVisualState','PowerupAtlasLayout','PowerupArt','PowerupControls']){
  const file=path.join(__dirname,`../assets/scripts/game/${name}.ts`),api={};
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText;
  new Function('require','exports',code)(id=>id==='cc'?cc:id==='./GamePresentation'?require('../temp/core-tests/game/GamePresentation'):apis[id.slice(2)],api);apis[name]=api;
 }
 const view=new apis.PowerupControls.PowerupControls(new Node('root'));
 view.setArt({frame:name=>name});const paint=view.updateTool.bind(view);view.updateTool=(...args)=>{counts.paints++;return paint(...args)};
 return {view,cc,counts};
}
const state={visible:true,enabled:true,selecting:false,busy:false,shaking:false,shakeRemaining:3,removeRemaining:3};
test('each golden count badge is a separate sibling above the icon, with its number above the gold',()=>{
 const {view,cc}=controls();view.update(state);
 for(const name of ['PowerupShake','PowerupRemove']){
  const button=view.root.children.find(node=>node.name===name),icon=button.children.find(node=>node.name==='ToolSticker');
  const badge=button.children.find(node=>node.name==='UseCountBadge');assert.ok(badge,'independent badge container');
  assert.ok(button.children.indexOf(badge)>button.children.indexOf(icon),'badge renders after the full icon');
  assert.ok(badge.getComponent(cc.Graphics));
  const number=badge.children.find(node=>node.name==='CartoonNumber');assert.ok(number&&number.children.some(node=>node.active));
  assert.equal(number.x,0);assert.equal(number.y,0);
 }
});
test('counts 0 through 3 remain visible over both icons and every badge edge is inside its own hit area',()=>{
 const {view,cc}=controls();
 for(let remaining=0;remaining<=3;remaining++){
  view.update({...state,shakeRemaining:remaining,removeRemaining:remaining});
  for(const [name,action]of [['PowerupShake','shake'],['PowerupRemove','remove']]){
   const button=view.root.children.find(node=>node.name===name),badge=button.children.find(node=>node.name==='UseCountBadge');assert.ok(badge);
   const digits=badge.children[0].children.filter(node=>node.active);assert.equal(digits.length,1);assert.equal(digits[0].getComponent(cc.Sprite).spriteFrame,String(remaining));
   assert.equal(button.getComponent(cc.UIOpacity).opacity,255,'zero charges keep an opaque readable badge');
   const radius=badge.getComponent(cc.UITransform).width/2,edge={x:button.x+badge.x+radius/Math.SQRT2,y:button.y+badge.y-radius/Math.SQRT2};
   assert.equal(view.action(edge,edge),remaining? action:null);
   assert.ok(button.x+badge.x+radius<-34,'badge leaves right scoreboard clear');
  }
 }
 view.update({...state,selecting:true});const remove=view.root.children.find(node=>node.name==='PowerupRemove');
 const p={x:remove.x,y:remove.y};assert.equal(view.action(p,p),'cancel');
});
test('ordinary drop permission transitions do not repaint or dim either icon, and steady updates reuse owned state',()=>{
 const {view,cc,counts}=controls(),input={...state,visualEnabled:true,deferAllowed:false};view.update(input);
 const owned=view.state,before={...counts};
 for(let frame=0;frame<60;frame++)view.update(input);
 view.update({...input,enabled:false,busy:true,deferAllowed:true});
 view.update({...input,enabled:false,busy:false,deferAllowed:true}); // Receipt arrived, prediction proof still pending.
 view.update(input);
 assert.equal(view.state,owned,'one owned state object, not one copy per frame');
 assert.notEqual(view.state,input,'do not retain mutable caller state');
 assert.deepEqual(counts,before,'permission-only transitions create no nodes, Graphics, colors or opacity changes');
 for(const button of view.root.children){assert.equal(button.children[0].getComponent(cc.UIOpacity).opacity,255)}
 const point={x:-179,y:require('../temp/core-tests/game/GamePresentation').FOOTER_Y};input.enabled=false;input.visualEnabled=false;
 assert.equal(view.action(point,point),'shake','caller mutation cannot silently change the stored live permission');
});
test('only a deliberate selection changes halo; static badges survive count changes and repaint on native reactivation',()=>{
 const {view,cc,counts}=controls();view.update({...state,visualEnabled:true});const before={...counts};
 view.update({...state,visualEnabled:true,shakeRemaining:2});assert.equal(counts.clears,before.clears);
 view.update({...state,visualEnabled:true,shakeRemaining:2,queued:'shake'});assert.equal(counts.clears,before.clears+1,'only selected halo redraws');
 const active=view.root.handlers[cc.Node.EventType.ACTIVE_IN_HIERARCHY_CHANGED];
 view.root.active=false;active();const hidden=counts.clears;view.root.active=true;active();
 assert.equal(counts.clears,hidden+4,'both Native badge and halo drawInfos restored exactly once');
 const p={x:-179,y:require('../temp/core-tests/game/GamePresentation').FOOTER_Y};assert.equal(view.action(p,p),'cancel');
});
test('deferred click detection does not grant a real action and stays blocked outside a known drop wait',()=>{
 const {view}=controls(),point={x:-179,y:require('../temp/core-tests/game/GamePresentation').FOOTER_Y};
 view.update({...state,visualEnabled:true,enabled:false,busy:true});assert.equal(view.action(point,point),null);
 view.update({...state,visualEnabled:true,enabled:false,busy:true,deferAllowed:true});assert.equal(view.action(point,point),'shake');
 view.update({...state,visualEnabled:true,enabled:false,busy:true,deferAllowed:true,shaking:true});assert.equal(view.action(point,point),null);
});
test('both visible sticker corners are clickable without overlapping neighboring tool targets',()=>{
 const {view}=controls();view.update(state);
 for(const [x,kind] of [[-179,'shake'],[-94,'remove']])for(const dx of [-35,35])for(const dy of [-35,35]){
  const p={x:x+dx,y:-252+dy};assert.equal(view.action(p,p),kind);
 }
 const gap={x:(-179-94)/2,y:-252};assert.equal(view.action(gap,gap),null);
});
test('connection/proof permission jitter changes live hit testing without painting the footer',()=>{
 const {view,counts}=controls(),input={...state,visualEnabled:true};assert.equal(view.update(input),true);const before={...counts};
 for(let i=0;i<100;i++){
  assert.equal(view.update({...input,enabled:false,busy:true}),false);
  const p={x:-179,y:-252};assert.equal(view.action(p,p),null);
  assert.equal(view.update({...input,enabled:false,deferAllowed:true}),false);assert.equal(view.action(p,p),'shake');
  assert.equal(view.update(input),false);
 }
 assert.deepEqual(counts,before);
});
