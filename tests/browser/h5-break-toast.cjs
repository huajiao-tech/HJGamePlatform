const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const url=process.env.H5_URL||'http://127.0.0.1:8098/',out=process.env.H5_EVIDENCE||'work/break-browser';
const rows=[],errors=[];fs.mkdirSync(out,{recursive:true});
async function read(page){return page.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');return {phase:c.meta[0],turn:c.meta[1],foul:c.meta[5],shots:c.shots,power:c.power,canShoot:c.ready(),halfH:c.halfH,scale:c.scale,tableY:c.tableY,status:c.status.string,statusActive:c.status.node.active,topNoticeExists:!!c.gameplayRoot.getChildByName('GameplayToast'),physics:c.core?.practice_physics_version()};});}
async function until(page,fn,timeout=25000){const end=Date.now()+timeout;while(Date.now()<end){const s=await read(page);if(fn(s))return s;await page.waitForTimeout(40);}throw Error('State timeout '+JSON.stringify(await read(page)));}
function point(v,x,y){const k=Math.min(v.width/390,v.height/844);return {x:v.width/2+x*k,y:v.height/2-y*k};}
(async()=>{const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});try{
for(const viewport of [{width:390,height:844},{width:1280,height:720}]){
 const context=await browser.newContext({viewport}),page=await context.newPage(),name=`${viewport.width}x${viewport.height}`;
 page.on('pageerror',e=>errors.push(e.message));await page.goto(url);await page.locator('canvas[aria-label]').waitFor({timeout:45000});await page.evaluate(async()=>window.__cc=await System.import('cc'));
 await until(page,s=>s.phase===0&&s.physics===3);await page.keyboard.press('Enter');await until(page,s=>s.canShoot);
 assert.equal((await read(page)).topNoticeExists,false,'routine actions do not create a timed top notice');
 await page.keyboard.press('Space');await until(page,s=>s.statusActive&&s.status.includes('力度不足'));
 assert.equal((await read(page)).shots,0);await page.screenshot({path:path.join(out,`${name}-insufficient.png`)});
 await page.waitForTimeout(3300);assert.match((await read(page)).status,/力度不足/,'actionable error remains until the next action');
 // Real held key from zero to full charge. No component handler calls.
 await page.keyboard.down('Space');await until(page,s=>s.power===1);await page.keyboard.up('Space');
 await until(page,s=>s.phase===2);const legal=await until(page,s=>s.shots===1&&s.phase!==2);
 assert.equal(legal.phase,1);assert.equal(legal.turn,1);assert.equal(legal.foul,0);assert.equal(legal.power,0);assert.ok(!legal.status.includes('自由球'));
 await page.screenshot({path:path.join(out,`${name}-legal-pass.png`)});
 await page.keyboard.press('r');await page.mouse.click(point(viewport,0,-66).x,point(viewport,0,-66).y);await until(page,s=>s.phase===0);await page.keyboard.press('Enter');await until(page,s=>s.canShoot);
 await page.keyboard.down('Space');await until(page,s=>s.power>=.03);await page.keyboard.up('Space');
 const foul=await until(page,s=>s.phase===3&&s.statusActive&&s.status.includes('未碰到目标球'));assert.equal(foul.turn,1);assert.equal(foul.power,0);
 await page.screenshot({path:path.join(out,`${name}-foul.png`)});
 await page.waitForTimeout(4300);const persistent=await read(page);assert.match(persistent.status,/未碰到目标球/,'ruling remains visible through the placement phase');assert.equal(persistent.statusActive,true);
 const ball=point(viewport,0,(1.778-1.27)*foul.scale+foul.tableY);await page.mouse.click(ball.x,ball.y);await page.keyboard.press('Space');
 await until(page,s=>s.status.includes('此处不能放白球'));assert.equal((await read(page)).phase,3);
 await page.screenshot({path:path.join(out,`${name}-invalid-placement.png`)});
 const valid=point(viewport,0,foul.tableY-foul.halfH/2);await page.mouse.click(valid.x,valid.y);await until(page,s=>s.phase===1);assert.equal((await read(page)).shots,1,'placing does not fire');
 await page.keyboard.press('r');await page.mouse.click(point(viewport,0,-66).x,point(viewport,0,-66).y);await until(page,s=>s.phase===0);
 rows.push({name,result:'PASS',checks:['no timed top notice','insufficient power remains visible until next action','full break legal pass without placement','weak break foul reason and beneficiary','persistent foul state','invalid placement status','status does not intercept placement','reset clears error']});await context.close();}
assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({url,browser:browser.version(),rows,errors},null,2));console.log(JSON.stringify({rows,errors}));
}finally{await browser.close();}})().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
