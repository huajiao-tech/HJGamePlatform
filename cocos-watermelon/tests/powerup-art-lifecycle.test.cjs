const { test }=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
function adapter(creatorLoose=false){
 const requests=[],timers=new Map(),destroyed=[];let timerId=0;
 class ImageAsset {constructor(width=1024,height=1024){this.width=width;this.height=height;this.refs=0}addRef(){this.refs++}decRef(){this.refs--}}
 class Texture2D {destroy(){destroyed.push('texture')}}
 class SpriteFrame {destroy(){destroyed.push('frame')}}
 class Rect {constructor(x,y,width,height){Object.assign(this,{x,y,width,height})}}
 class Size {constructor(width,height){Object.assign(this,{width,height})}}
 class UITransform {setContentSize(width,height){this.width=width;this.height=height}}
 class Sprite {static SizeMode={CUSTOM:0};constructor(){this.spriteFrame=null}}
 class Node {constructor(name){this.name=name;this.children=[];this.active=true;this.components=new Map()}setParent(parent){this.parent=parent;parent.children.push(this)}addComponent(Type){const value=new Type();value.node=this;this.components.set(Type,value);return value}setPosition(x,y){this.x=x;this.y=y}setScale(x,y){this.scaleX=x;this.scaleY=y}}
 const cc={ImageAsset,Texture2D,SpriteFrame,Rect,Size,Node,UITransform,Sprite,Layers:{Enum:{UI_2D:1}},resources:{load:(name,type,done)=>requests.push({name,type,done})}};
 const apis={};for(const name of ['GameResources','PowerupVisualState','PowerupAtlasLayout','PowerupArt']){
  const api={},file=path.join(__dirname,`../assets/scripts/game/${name}.ts`);
  let source=fs.readFileSync(file,'utf8');
  if(creatorLoose){
   // Reproduce the actual Creator 3.8.8 artifact's iterableIsArray assumption:
   // its Babel pass compiled [...text] to [].concat(text), not string iteration.
   const parsed=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
   const transformed=ts.transform(parsed,[context=>{
    const visit=node=>ts.isArrayLiteralExpression(node)&&node.elements.length===1&&ts.isSpreadElement(node.elements[0])
      ?ts.factory.createCallExpression(ts.factory.createPropertyAccessExpression(ts.factory.createArrayLiteralExpression([]),'concat'),undefined,[node.elements[0].expression])
      :ts.visitEachChild(node,visit,context);
    return node=>ts.visitNode(node,visit);
   }]);
   source=ts.createPrinter().printFile(transformed.transformed[0]);transformed.dispose();
  }
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  new Function('require','exports','setTimeout','clearTimeout',code)(id=>id==='cc'?cc:apis[id.slice(2)],api,fn=>{timers.set(++timerId,fn);return timerId},id=>timers.delete(id));apis[name]=api;
 }
 return {...apis.PowerupArt,cc,requests,timers,destroyed};
}
test('all seventeen atlas frames use their own dimensions and share one retained texture released exactly once',async()=>{
 const a=adapter(),loading=a.PowerupArt.load(),image=new a.cc.ImageAsset();assert.equal(a.requests[0].name,'ui/powerup-atlas');a.requests[0].done(null,image);
 const art=await loading,hammer=art.frame('hammer'),cool=art.frame('COOL');assert.equal(hammer.texture,cool.texture);assert.equal(hammer.originalSize.width,160);assert.equal(cool.originalSize.width,504);assert.equal(image.refs,1);assert.equal(a.timers.size,0);
 art.release();art.release();assert.equal(image.refs,0);assert.equal(a.destroyed.filter(x=>x==='texture').length,1);assert.equal(a.destroyed.filter(x=>x==='frame').length,17);
});
test('failed or late UI assets cannot leak or construct textures',async()=>{
 const a=adapter(),loading=a.PowerupArt.load(),rejected=assert.rejects(loading,/超时/);[...a.timers.values()][0]();await rejected;
 const late=new a.cc.ImageAsset();a.requests[0].done(null,late);assert.equal(late.refs,0);assert.deepEqual(a.destroyed,[]);
 const invalid=a.PowerupArt.load(),image=new a.cc.ImageAsset(512,1024);a.requests[1].done(null,image);await assert.rejects(invalid,/尺寸/);assert.equal(image.refs,0);assert.deepEqual(a.destroyed,[]);
});

for(const creatorLoose of [false,true]) test(`production BitmapNumber splits scores and +points into reusable glyphs (${creatorLoose?'Creator loose spread':'TypeScript'})`,()=>{
 const a=adapter(creatorLoose),parent=new a.cc.Node('root'),number=new a.BitmapNumber(parent,49);
 const art={frame:char=>/^[0-9+]$/.test(char)?char:null};
 number.setText('0');number.setArt(art);
 const objects=[...number.glyphs];
 for(const text of ['0','3','20','3082','+2','+128','9007199254740991']){
  number.setText(text);const active=number.glyphs.filter(glyph=>glyph.node.active);
  assert.equal(active.length,text.length,`visible glyph count for ${text}`);
  assert.equal(active.map(glyph=>glyph.spriteFrame).join(''),text,`one atlas key per glyph for ${text}`);
  assert.ok(active.every(glyph=>glyph.spriteFrame!==null));
 }
 number.advance(.11);assert.ok(number.node.scaleX>1&&number.node.scaleX<=1.12);number.advance(.11);assert.equal(number.node.scaleX,1);
 assert.deepEqual(number.glyphs,objects);number.setText('');assert.ok(number.glyphs.every(glyph=>!glyph.node.active));
});

function loadingController(a){
 const file=path.join(__dirname,'../assets/scripts/game/WatermelonGame.ts'),source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const game=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WatermelonGame');
 const method=game.members.find(node=>node.name?.getText(source)==='loadInitialAppearance');assert.ok(method);
 const code=ts.transpileModule(`class LoadingController {${method.getText(source)}}`,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.None}}).outputText;
 const Type=new Function('PowerupArt','Sprite',code+';return LoadingController;')(a.PowerupArt,a.cc.Sprite),controller=new Type();
 Object.assign(controller,{network:{error:''},scoreEntries:new Map(),bursts:[],powerups:{setArt(){}},hammerArt:{getComponent:()=>({})},
  updateEntryScreen(){},sceneAlive:()=>true,appearance:{load:async()=>true},commitAppearance(){},networkChanged(){}});
 return controller;
}
test('an atlas arriving after scene disposal releases itself without binding retired scores',async()=>{
 const a=adapter(),c=loadingController(a);let binds=0;
 c.scoreEntries.set('retired',{number:{setArt(){binds++}}});const loading=c.loadInitialAppearance();c.sceneAlive=()=>false;
 const image=new a.cc.ImageAsset();a.requests[0].done(null,image);await loading;
 assert.equal(binds,0);assert.equal(image.refs,0);assert.equal(c.uiArt,undefined);
});
