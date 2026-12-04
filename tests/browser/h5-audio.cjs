// Actual browser input and Web Audio source starts; native output is verified separately.
const fs=require('fs'),assert=require('assert'),path=require('path');
const out=path.resolve(process.env.H5_EVIDENCE || 'work/h5-audio');fs.mkdirSync(out,{recursive:true});
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');
let browser;
(async()=>{
 const b=browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const p=await b.newPage({viewport:{width:390,height:844}}),errors=[],requests=[];
 p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(/\/audio\//.test(r.url()))requests.push(r.url());});
 await p.goto(process.env.H5_URL || 'http://127.0.0.1:8098/');await p.evaluate(async()=>window.__cc=await System.import('cc'));
 await p.waitForFunction(()=>{const c=window.__cc.director.getScene()?.getChildByName('Canvas')?.getComponent('EmbeddingProbe');return c?.core&&c.readyScene?.root.active&&c.readyState().primaryEnabled;},{},{timeout:60000});
 await p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');window.audioTrace=[];const play=c.audio.playEffect.bind(c.audio);c.audio.playEffect=(name,gain)=>{const played=play(name,gain);window.audioTrace.push({name,played});return played;};});
 const read=()=>p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');return {phase:c.meta[0],shots:c.shots,power:c.power,ready:c.ready(),placing:c.placing(),menu:c.readyScene.menuOpen,loaded:Object.keys(c.audio.buffers).length,trace:window.audioTrace,status:c.audio.status(),backgroundStatus:c.audio.backgroundStatus(),backgroundPlaying:!!c.audio.backgroundVoice};});
 async function click(x,y){const r=await p.locator('canvas').boundingBox(),k=Math.min(r.width/390,r.height/844);await p.mouse.click(r.x+r.width/2+x*k,r.y+r.height/2-y*k);}
 await click(164,35);await p.waitForFunction(()=>Object.keys(window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.buffers).length===17);

 await p.waitForFunction(()=>!!window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.backgroundVoice);
 await p.screenshot({path:path.join(out,'waiting-menu.png')});
 // Waiting menu: independent effect/background controls and persistence across a full reload.
 await click(95,-18);let before=await read();assert(before.backgroundPlaying);assert.equal(before.status,'音效：关');
 await click(95,-18);await click(95,-64);assert.equal((await read()).backgroundPlaying,false);
 await p.reload();await p.evaluate(async()=>window.__cc=await System.import('cc'));
 await p.waitForFunction(()=>window.__cc.director.getScene()?.getChildByName('Canvas')?.getComponent('EmbeddingProbe')?.readyState().primaryEnabled);
 assert.equal((await read()).backgroundStatus,'背景音乐：关');
 await p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');window.audioTrace=[];const play=c.audio.playEffect.bind(c.audio);c.audio.playEffect=(name,gain)=>{const played=play(name,gain);window.audioTrace.push({name,played});return played;};});
 await click(164,35);await click(95,-64);
 await p.waitForFunction(()=>!!window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.backgroundVoice);
 // Observe real signal on the same loop node beyond one complete 61-second track.
 const cycle=await p.evaluate(()=>{const a=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio;window.loopVoice=a.backgroundVoice;window.loopEnded=0;window.loopVoice.source.onended=()=>window.loopEnded++;window.loopAnalyser=a.context.createAnalyser();window.loopVoice.gain.connect(window.loopAnalyser);return {start:a.context.currentTime,duration:a.backgroundBuffer.duration};});
 await p.waitForFunction(({start,duration})=>window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.context.currentTime-start>duration+1,cycle,{timeout:90000});
 const loop=await p.evaluate(()=>{const a=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio,data=new Float32Array(window.loopAnalyser.fftSize);window.loopAnalyser.getFloatTimeDomainData(data);return {same:a.backgroundVoice===window.loopVoice,loop:a.backgroundVoice.source.loop,ended:window.loopEnded,rms:Math.sqrt(data.reduce((v,x)=>v+x*x,0)/data.length)};});
 assert(loop.same&&loop.loop&&loop.ended===0&&loop.rms>0,JSON.stringify(loop));
 await click(0,0);
 const button=await p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');return {x:83*c.readyScene.scale,y:c.readyScene.buttonY*c.readyScene.scale};});
 await click(button.x,button.y);await p.waitForTimeout(250);
 let s=await read();if(s.placing){const q=await p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');return {x:(c.state[0]-1.27/2)*c.scale,y:(c.state[1]-2.54/2)*c.scale+c.tableY};});await click(q.x,q.y);}
 await p.keyboard.down('Space');await p.waitForTimeout(1900);await p.keyboard.up('Space');await p.waitForTimeout(3000);
 s=await read();fs.writeFileSync(path.join(out,'playback.json'),JSON.stringify({...s,loop},null,2));assert(s.shots>=1,JSON.stringify(s));assert.equal(s.loaded,17);assert(s.trace.some(e=>e.name==='rack'&&e.played));assert(s.trace.some(e=>e.name==='cue_strong'&&e.played));assert(s.trace.some(e=>e.name==='ball'&&e.played));assert(s.trace.some(e=>e.name==='button_confirm'&&e.played));

 assert.equal(new Set(requests.map(x=>x.split('/').pop())).size,18);assert(requests.some(x=>x.endsWith('/background.mp3')));assert.deepEqual(errors,[]);
 // Host mute and hide/show create only the permitted fresh background voice.
 await p.evaluate(()=>window.billiardsSetSoundEnabled(false));assert.equal((await read()).backgroundPlaying,false);
 await p.evaluate(()=>window.billiardsSetSoundEnabled(true));await p.waitForFunction(()=>!!window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.backgroundVoice);
 await p.evaluate(()=>window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').hide());assert.equal((await read()).backgroundPlaying,false);
 await p.evaluate(()=>window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').show());await p.waitForFunction(()=>!!window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.backgroundVoice);
 // Gameplay menu is a separate overlay with its own transformed hit areas.
 const menu=await p.evaluate(()=>{const c=window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe');return {x:c.layout.menuX,y:c.layout.menuY,scale:c.layout.panelScale,offset:c.layout.panelY};});
 await click(menu.x,menu.y);await p.screenshot({path:path.join(out,'gameplay-menu.png')});
 await click(0,84*menu.scale+menu.offset);assert.equal((await read()).backgroundStatus,'背景音乐：关');
 await click(0,132*menu.scale+menu.offset);assert.equal((await read()).status,'音效：关');
 await click(0,84*menu.scale+menu.offset);await p.waitForFunction(()=>!!window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.backgroundVoice);
 assert.equal((await read()).status,'音效：关');
 await p.evaluate(()=>window.__cc.director.getScene().getChildByName('Canvas').getComponent('EmbeddingProbe').audio.destroy());
 assert.equal((await read()).backgroundPlaying,false);
 await p.screenshot({path:path.join(out,'shot.png')});fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({result:'PASS',...s,loop,requests:requests.map(x=>x.split('/').pop()),errors},null,2));console.log('PASS real Chrome: 17 effects + looping background beyond one cycle; independent waiting/gameplay menu switches, reload persistence, host mute, visibility and teardown');await b.close();
})().catch(async e=>{console.error(e);await browser?.close();process.exitCode=1});
