const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const source = fs.readFileSync(require('node:path').join(__dirname, '../assets/scripts/game/PowerupVisualState.ts'), 'utf8');
const exportsObject = {};
new Function('exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(exportsObject);
const { boardMotionFrame, inverseBoardPoint, hammerFrame, impactScale } = exportsObject;
const timingExports={};new Function('exports',ts.transpileModule(fs.readFileSync(require('node:path').join(__dirname,'../assets/scripts/core/config.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(timingExports);
const TIMING=timingExports.POWERUPS;
test('shake lifts, moves widely and returns exactly to identity over 132 confirmed ticks', () => {
  const frame = { x: 0, y: 0, angle: 0 };
  boardMotionFrame(132, 0, frame, TIMING); assert.deepEqual(frame, { x: 0, y: 0, angle: 0 });
  boardMotionFrame(132, 18, frame, TIMING); assert.equal(frame.y, 35);
  let range = 0;
  for (let tick = 18; tick <= 114; tick++) { boardMotionFrame(132, tick, frame, TIMING); range = Math.max(range, Math.abs(frame.x)); assert.equal(frame.y, 35); assert.ok(Math.abs(frame.angle) <= 3); }
  assert.ok(range >= 17.9);
  assert.equal(boardMotionFrame(132, 132, frame, TIMING), frame); assert.deepEqual(frame, { x: 0, y: 0, angle: 0 });
});
test('selection applies the complete inverse lift, horizontal and angular board transform', () => {
  const frame = { x: 18, y: 35, angle: 3 }, point = { x: 0, y: 0 };
  const x = 267, y = -202, a = frame.angle * Math.PI / 180;
  const result = inverseBoardPoint(x * Math.cos(a) - y * Math.sin(a) + frame.x, x * Math.sin(a) + y * Math.cos(a) + frame.y, frame, point);
  assert.equal(result, point); assert.ok(Math.abs(point.x - x) < 1e-9); assert.ok(Math.abs(point.y - y) < 1e-9);
});
test('hammer windup resumes from authority ticks, impacts only at 48, and has bounded smoke', () => {
  const frame = { angle: 0, lift: 0, smoke: 0, visible: false };
  hammerFrame({ startedTick: 100, impactTick: 148 }, 100, frame); assert.equal(frame.smoke, 0); assert.equal(frame.visible, true);
  hammerFrame({ startedTick: 100, impactTick: 148 }, 130, frame); assert.ok(frame.lift > 0); assert.equal(frame.smoke, 0);
  hammerFrame({ startedTick: 100, impactTick: 148 }, 148, frame); assert.equal(frame.lift, 0); assert.equal(frame.smoke, 1);
  hammerFrame({ startedTick: 100, impactTick: 148 }, 172, frame); assert.equal(frame.visible, false); assert.equal(frame.smoke, 0);
  hammerFrame(null, 0, frame); assert.equal(frame.visible, false);
});
test('impact squash is brief and area preserving without changing the physical radius', () => {
  const frame = { x: 1, y: 1 };
  impactScale(0.08, 1, frame); assert.ok(frame.x > 1); assert.ok(frame.y < 1); assert.ok(Math.abs(frame.x * frame.y - 1) < 1e-9);
  impactScale(0.18, 1, frame); assert.deepEqual(frame, { x: 1, y: 1 });
});
test('a squashed rotated fruit uses its true inverse visual shape for picking',()=>{
 const { pickFruitVisualId }=exportsObject;
 const fruit={id:7,x:0,y:0,radius:10,scaleX:2,scaleY:.5,angle:Math.PI/2};
 assert.equal(pickFruitVisualId([fruit],0,19),7);assert.equal(pickFruitVisualId([fruit],6,0),null);
 assert.equal(pickFruitVisualId([{...fruit,scaleX:0}],0,0),null);
});
test('squash rotation aligns its compression axis with impact normal while retaining fruit artwork angle',()=>{
 const frame={outer:0,inner:0};
 exportsObject.collisionArtAngles(1,0,37,frame);assert.equal(frame.outer,-90);assert.equal(frame.outer+frame.inner,37);
 exportsObject.collisionArtAngles(0,1,-25,frame);assert.equal(frame.outer,0);assert.equal(frame.inner,-25);
 exportsObject.collisionArtAngles(Math.SQRT1_2,Math.SQRT1_2,42,frame);assert.ok(Math.abs(frame.outer+45)<1e-9);assert.equal(frame.outer+frame.inner,42);
});
test('score update bounce is bounded, returns to identity and expires without allocating another sprite',()=>{
 assert.equal(exportsObject.scorePulseScale(0),1);assert.equal(exportsObject.scorePulseScale(.22),1);
 assert.ok(exportsObject.scorePulseScale(.11)>1);assert.ok(exportsObject.scorePulseScale(.11)<=1.12);
 for(const life of [NaN,Infinity,-1])assert.equal(exportsObject.scorePulseScale(life),1);
});
test('open-box viewport includes the full visible canvas above the rim and keeps the fixed HUD above fruit motion',()=>{
 const scenePath=require('node:path').join(__dirname,'../assets/scripts/game/WatermelonGame.ts');
 const parsed=ts.createSourceFile(scenePath,fs.readFileSync(scenePath,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const klass=parsed.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WatermelonGame');
 const scene=klass.members.find(member=>member.name?.getText(parsed)==='createScene');assert.ok(scene);
 const text=scene.getText(parsed),top=text.match(/const clipTop = (\d+)/);assert.ok(top);assert.ok(Number(top[1])>=640);
 assert.match(text,/headerRoot\.setSiblingIndex\(this\.contentRoot\.children\.length - 1\)/);
 assert.doesNotMatch(text,/HeaderSelectionShade/);
 assert.ok(text.indexOf('this.drawSelectionShade()')<text.indexOf('this.boardClip ='),'full-view dimmer stays below every fruit, including above the rim');
});
test('all praise words shrink by about 28-30 percent and even the pop peak fits 55 percent of the box',()=>{
 const boxWidth=584,frame={width:0,height:0,maxScale:0},widths=[];
 for(const effect of ['cool','sweet','delicious','fantastic']){
  assert.equal(exportsObject.comboPromptLayout(effect,boxWidth,frame),frame);widths.push(frame.width);
  assert.ok(frame.width<=430*.73&&frame.width>=430*.69);assert.ok(frame.width*frame.maxScale<=boxWidth*.55+1e-9);
  assert.ok(Math.abs(frame.width/frame.height-3)<1e-9);
 }
 assert.ok(widths.every((width,i)=>i===0||width>widths[i-1]));
});

test('praise overshoot keeps a smooth smaller peak instead of clipping a plateau',()=>{
 const layout=exportsObject.comboPromptLayout('fantastic',584,{width:0,height:0,maxScale:0});
 const first=exportsObject.comboPromptDisplayScale(1.06,layout.maxScale),second=exportsObject.comboPromptDisplayScale(1.12,layout.maxScale);
 assert.ok(first>1&&second>first);assert.equal(exportsObject.comboPromptDisplayScale(1.18,layout.maxScale),layout.maxScale);
 assert.equal(exportsObject.comboPromptDisplayScale(.72,layout.maxScale),.72);assert.equal(exportsObject.comboPromptDisplayScale(1,layout.maxScale),1);
});
test('shake tilt reinforces the visible open mouth instead of cancelling its horizontal movement',()=>{
 const frame={x:0,y:0,angle:0},point={x:0,y:0};let mouth=0,body=0,floor=0;
 for(let tick=18;tick<=114;tick+=.125){
  exportsObject.boardMotionFrame(132,tick,frame,TIMING);const angle=frame.angle*Math.PI/180;
  const mouthX=frame.x-240*Math.sin(angle),bodyX=frame.x+70*Math.sin(angle),floorX=frame.x+380*Math.sin(angle);
  assert.ok(mouthX*frame.x>=-1e-9);assert.ok(bodyX*frame.x>=-1e-9);
  mouth=Math.max(mouth,Math.abs(mouthX));body=Math.max(body,Math.abs(bodyX));floor=Math.max(floor,Math.abs(floorX));
  for(const [x,y]of [[-292,-380],[292,-380],[-292,240],[292,240]]){
   const visualX=x*Math.cos(angle)-y*Math.sin(angle)+frame.x,visualY=x*Math.sin(angle)+y*Math.cos(angle)+frame.y;
   assert.ok(Math.abs(visualX)<360&&visualY>-640&&visualY<640,'box corners stay inside the visible canvas');
   exportsObject.inverseBoardPoint(visualX,visualY,frame,point);assert.ok(Math.abs(point.x-x)<1e-9&&Math.abs(point.y-y)<1e-9);
  }
 }
 assert.ok(mouth>=30&&mouth<=31,'open mouth visibly swings about 30.6 pixels');
 assert.ok(body>=14&&body<=15,'box body follows the mouth');assert.ok(floor<2,'floor remains a small rocking pivot');
});

test('visual shake periods follow all four core pulse sections for both 6- and 12-tick directions',()=>{
 for(const direction of [6,12]){
  const timing={...TIMING,shakeDirectionTicks:direction},frame={x:0,y:0,angle:0};
  const period=direction*4,cycles=timing.shakeActiveTicks/period;assert.equal(cycles,direction===6?4:2);
  for(let cycle=0;cycle<cycles;cycle++){
   exportsObject.boardMotionFrame(132,timing.shakeLiftTicks+cycle*period+direction,frame,timing);assert.ok(Math.abs(frame.x-18)<1e-9);assert.ok(Math.abs(frame.angle+3)<1e-9);assert.equal(frame.y,35);
   exportsObject.boardMotionFrame(132,timing.shakeLiftTicks+cycle*period+direction*3,frame,timing);assert.ok(Math.abs(frame.x+18)<1e-9);assert.ok(Math.abs(frame.angle-3)<1e-9);
  }
  for(const tick of [0,timing.shakeLiftTicks,timing.shakeLiftTicks+timing.shakeActiveTicks,132]){
   exportsObject.boardMotionFrame(132,tick,frame,timing);assert.ok(Math.abs(frame.x)<1e-9);assert.ok(Math.abs(frame.angle)<1e-9);
  }
 }
});
