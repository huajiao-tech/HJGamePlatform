// Exercise the actual viewport callback with Canvas' 3.8.8 window/scale fit.
// GPU output and on-device layout remain separate verification.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const modules={},camera={orthoHeight:0},background={width:0,height:0};
let windowWidth=0,windowHeight=0,designWidth=0,designHeight=0,scale=0,rootSize;
class UITransform{};class Graphics{};
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Color:class{},UITransform,Graphics,Camera:class{},
  ResolutionPolicy:{SHOW_ALL:2},screen:{windowSize:{width:0,height:0}},view:{setDesignResolutionSize(width,height,policy){
    assert.equal(policy,2);designWidth=width;designHeight=height;
    scale=Math.min(windowWidth/width,windowHeight/height);
    camera.orthoHeight=windowHeight/scale/2;
  },getScaleX:()=>scale,getScaleY:()=>scale,getVisibleSize(){throw Error('SHOW_ALL visible size omits container margins');}}};
function load(name){
  if(modules[name])return modules[name];
  const code=ts.transpileModule(fs.readFileSync(path.join(root,'assets/scripts',name+'.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
  const m={exports:{}};
  vm.runInNewContext(code,{module:m,exports:m.exports,require:id=>id==='cc'?cc:id==='./Presentation'?load('Presentation'):{}});
  return modules[name]=m.exports;
}
const {Gomoku}=load('Gomoku'),{UI}=load('Presentation');
const game=Object.create(Gomoku.prototype);
game.root={getComponent:()=>({setContentSize(width,height){rootSize=[width,height];}}),getComponentInChildren:()=>camera};
game.containerBackground={isValid:true,getComponent:()=>({setContentSize(width,height){background.width=width;background.height=height;}})};
function layer(withInk=false){const n={children:new Map(),getChildByName(name){return this.children.get(name);},setPosition(x,y){this.position=[x,y];}};
  n.transform={setContentSize(width,height){n.size=[width,height];}};
  if(withInk)n.ink={fillColor:'shade',clear(){},rect(x,y,width,height){n.rect=[x,y,width,height];},fill(){}};
  n.getComponent=Type=>Type===UITransform?n.transform:Type===Graphics?n.ink:undefined;
  return n;
}
game.overlay=layer();
for(const name of ['Confirmation','Result','Autoplay'])game.overlay.children.set(name,layer(true));
const opening=layer(),intro=layer();opening.children.set('UI028:intro-background',intro);game.overlay.children.set('Opening',opening);
game.status={node:{setPosition(){}}};game.render=()=>{};
// Includes the supplied 1284x2778 iPhone image, a voice-room panel, and rotation.
for(const [width,height] of [[1284,2538],[393,852],[430,932],[393,464],[390,360],[852,393],[720,850]]){
  windowWidth=width;windowHeight=height;
  cc.screen.windowSize={width,height};
  game.resize();
  assert.equal(designWidth,UI.width);assert.equal(designHeight,UI.height);
  assert.deepEqual(rootSize,[UI.width,UI.height]);
  assert.equal(game.size,UI.board);
  const fullWidth=width/scale,fullHeight=height/scale;
  assert.deepEqual(game.overlay.size,[fullWidth,fullHeight],`${width}x${height}: Overlay covers the container`);
  for(const name of ['Confirmation','Result','Autoplay']){
    const panel=game.overlay.getChildByName(name);
    assert.deepEqual(panel.size,[fullWidth,fullHeight],`${width}x${height}: ${name} hit area covers the container`);
    assert.deepEqual(panel.rect,[-fullWidth/2,-fullHeight/2,fullWidth,fullHeight],`${width}x${height}: ${name} tint covers the container`);
  }
  assert.deepEqual(opening.size,[fullWidth,fullHeight],`${width}x${height}: opening mask covers the container`);
  assert(intro.size[0]+1e-7>=fullWidth && intro.size[1]+1e-7>=fullHeight,`${width}x${height}: opening artwork covers the container`);
  assert(Math.abs(intro.size[0]/intro.size[1]-UI.width/UI.backgroundHeight)<1e-10,`${width}x${height}: opening artwork keeps its aspect ratio`);
  assert.deepEqual(intro.position,[0,0]);
  const halfHeight=camera.orthoHeight,halfWidth=halfHeight*width/height;
  assert(halfWidth+1e-7>=UI.width/2,`${width}x${height}: full UI width must fit, including settings and both buttons`);
  assert(halfHeight+1e-7>=UI.height/2,`${width}x${height}: full UI height must fit`);
  assert(background.width+1e-7>=width/scale,`${width}x${height}: background must cover container width`);
  assert(background.height+1e-7>=height/scale,`${width}x${height}: background must cover container height`);
  assert(Math.abs(background.width/background.height-UI.containerBackground.width/UI.containerBackground.height)<1e-10,
    `${width}x${height}: background must keep its aspect ratio`);
}
console.log('Gomoku viewport keeps its UI fit and covers tall, panel and rotated containers with background and overlays');
