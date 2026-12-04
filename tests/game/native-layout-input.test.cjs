// Exercise the shipped component handlers with the centered Cocos UI camera.
// Screen pixels, design/UI coordinates and node world coordinates are distinct.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'game/node_modules/typescript'));
class Vec3 { constructor(x=0,y=0,z=0) { Object.assign(this,{x,y,z}); } }
class UITransform {} class Canvas {}
const cc={_decorator:{ccclass:()=>T=>T},Component:class{},Color:class{},Vec3,UITransform,Canvas};
function load(file) {
 const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,require:id=>id==='cc'?cc:id==='./GameLayout'?load('game/assets/scripts/GameLayout.ts'):{}});
 return module.exports;
}
const billiards=load('game/assets/scripts/EmbeddingProbe.ts').EmbeddingProbe.prototype;
for (const [width,height,dpr] of [[428,926,3],[411.42856,898.2857,2.625],[926,428,3]]) {
 const design=[320,540], scale=Math.min((width-30)/design[0],(height-210)/design[1]);
 const rect={x:12+(width-30-design[0]*scale)/2,y:80+(height-210-design[1]*scale)/2,width:design[0]*scale,height:design[1]*scale};
 const origin={x:480,y:320};
 const camera={screenToWorld(p){return new Vec3(origin.x+(p.x/dpr-width/2)/scale,origin.y+(p.y/dpr-height/2)/scale,0);}};
 const transform={convertToNodeSpaceAR:p=>new Vec3(p.x-origin.x,p.y-origin.y,0)};
 const node={getComponent:T=>T===Canvas?{cameraComponent:camera}:transform};
 const c=Object.create(billiards);
 Object.assign(c,{node,sdkViewport:{offsetX:(rect.x+rect.width/2-width/2)/scale,offsetY:(height/2-rect.y-rect.height/2)/scale}});
 for(const [fx,fy] of [[.5,.5],[.5,.88],[.08,.1],[.92,.1]]) {
  const x=rect.x+fx*rect.width,y=rect.y+fy*rect.height;
  const p=c.local({getLocation:()=>new Vec3(x*dpr,(height-y)*dpr),getUILocation(){throw Error('camera must map screen pixels');}});
  assert(Math.abs(p.x-(fx-.5)*design[0])<1e-7&&Math.abs(p.y-(.5-fy)*design[1])<1e-7,`${width}x${height}@${dpr}: input matches rendered content`);
 }
}
console.log('Billiards camera input matches offset roots, device pixel ratios, safe insets and rotation without a new host layout protocol');
