const {test}=require('node:test'),assert=require('node:assert/strict');
const {WORLD,FRUITS}=require('../temp/core-tests/core/config');
const {FLOOR_Y,FOOTER_Y,MORE_BUTTON,NEXT_FRUIT_PREVIEW,fruitDisplayY,settlementRows,resultPanelLayout}=require('../temp/core-tests/game/GamePresentation');
test('the fixed menu has a centered 96-unit target below the player strip and clear of tools',()=>{
 assert.deepEqual(MORE_BUTTON,{x:270,y:-380,width:96,height:96});
 assert.ok(MORE_BUTTON.x+MORE_BUTTON.width/2<=360);
 assert.ok(MORE_BUTTON.y+MORE_BUTTON.height/2<FOOTER_Y-58,'no avatar or scroll hit-area overlap');
 assert.ok(MORE_BUTTON.y+MORE_BUTTON.height/2<FOOTER_Y-42,'no tool hit-area overlap');
 assert.ok(MORE_BUTTON.y-MORE_BUTTON.height/2>=-640);
 assert.ok(MORE_BUTTON.width*360/720>=48,'48 logical units on a 360-wide phone');
});
test('compact display lifts the box and compresses only empty spawn space without changing physical rules',()=>{
 assert.equal(WORLD.spawnY,706);assert.equal(WORLD.rimY,620);assert.equal(FLOOR_Y,-180);
 assert.equal(fruitDisplayY(0),FLOOR_Y);assert.equal(fruitDisplayY(300),FLOOR_Y+300);
 const spawnGap=fruitDisplayY(WORLD.spawnY)-fruitDisplayY(WORLD.rimY);
 assert.ok(spawnGap>68&&spawnGap<70);
 for(const level of [0,1,2,3,4]) {
  const radius=FRUITS[level].radius;
  assert.ok(spawnGap-radius>16,'even the largest held fruit leaves a visible gap above the rim');
  for(const x of [-WORLD.width/2+radius,WORLD.width/2-radius]) {
   assert.ok(Math.hypot(x-MORE_BUTTON.x,fruitDisplayY(WORLD.spawnY)-MORE_BUTTON.y)>radius+27,'held fruit stays clear of menu artwork');
   assert.ok(Math.hypot(x-NEXT_FRUIT_PREVIEW.x,fruitDisplayY(WORLD.spawnY)-NEXT_FRUIT_PREVIEW.y)>radius+NEXT_FRUIT_PREVIEW.radius,'held fruit stays clear of next-fruit artwork');
  }
 }
 assert.ok(FOOTER_Y+56<FLOOR_Y);
});
test('one through eight standings fit their list and share visible host button geometry with input',()=>{
 for(const host of [true,false])for(let count=1;count<=8;count++){
  const p=resultPanelLayout(count,host),last=p.firstRowY-(count-1)*p.rowPitch;
  assert.ok(p.height<1000);assert.ok(p.firstRowY+33<p.listTop);
  assert.ok(last-34>p.listTop-p.listHeight);
  if(host){assert.ok(p.buttonY-43>-p.height/2);assert.ok(p.buttonY+39<p.listTop-p.listHeight)}
 }
 assert.ok(resultPanelLayout(2,true).height<resultPanelLayout(8,true).height,'short rankings do not leave an eight-player-sized blank panel');
});
test('settlement preserves authority ranks, tied seat order and caller ownership',()=>{
 const rows=[{id:'b',rank:2,score:10},{id:'a',rank:1,score:20},{id:'c',rank:1,score:20}];
 assert.deepEqual(settlementRows(rows).map(x=>x.id),['a','c','b']);assert.equal(rows[0].id,'b');
});
