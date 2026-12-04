const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const ts = require('typescript');
const { verifyPowerupBundle } = require('../scripts/verify-powerup-bundle.cjs');
const project = path.resolve(__dirname, '..');
const audioNames=['bgm','button','drop','merge','win','finish','shake','hammer','praise_cool','praise_sweet','praise_delicious','praise_fantastic'];
function productionClass(file, name) {
 const parsed=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 return parsed.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text===name);
}
function fixture(platform, edit = text => text) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wm-bundle-gate-'));
 const main=path.join(root,'assets/main'),resources=path.join(root,'assets/resources');fs.mkdirSync(main,{recursive:true});fs.mkdirSync(resources,{recursive:true});
 const numberFile=path.join(project,'assets/scripts/game/PowerupArt.ts');
 const number=productionClass(numberFile,'BitmapNumber');
 const configFile=path.join(project,'assets/scripts/game/WatermelonGame.ts'),game=productionClass(configFile,'WatermelonGame');
 const createScene=game.members.find(member=>member.name?.getText()==='createScene'),animateEvents=game.members.find(member=>member.name?.getText()==='animateEvents');
 const controlsFile=path.join(project,'assets/scripts/game/PowerupControls.ts'),controls=productionClass(controlsFile,'PowerupControls');
 const controlsParsed=ts.createSourceFile(controlsFile,fs.readFileSync(controlsFile,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const controlConstants=controlsParsed.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>declaration.name.getText()==='SHAKE_X')).map(node=>node.getText()).join('\n');
 const visualFile=path.join(project,'assets/scripts/game/PowerupVisualState.ts');
 const visual=ts.createSourceFile(visualFile,fs.readFileSync(visualFile,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const helpers=visual.statements.filter(node=>ts.isFunctionDeclaration(node)&&['comboPromptLayout','comboPromptDisplayScale','comboText','boardMotionFrame'].includes(node.name?.text)).map(node=>node.getText().replace(/^export /,''));
 const configFileForPowerups=path.join(project,'assets/scripts/core/config.ts'),powerupParsed=ts.createSourceFile(configFileForPowerups,fs.readFileSync(configFileForPowerups,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const powerups=powerupParsed.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>declaration.name.getText()==='POWERUPS')).getText().replace(/^export /,'');
 const render=game.members.find(member=>member.name?.getText()==='render');
 const coreFile=path.join(project,'assets/scripts/core/WatermelonSimulation.ts'),core=productionClass(coreFile,'WatermelonSimulation');
 const impacts=core.members.find(member=>ts.isMethodDeclaration(member)&&member.getText().includes('impactCandidates.values()'));
 assert.ok(number&&createScene&&impacts);
 const player=productionClass(path.join(project,'assets/scripts/network/PlayerBoard.ts'),'PlayerBoard');
 const source=`${powerups}\n${controlConstants}\n${helpers.join("\n")}\n${number.getText()}\n${controls.getText()}\n${player.getText()}\nclass Layout {${createScene.getText()}\n${animateEvents.getText()}\n${render.getText()}}\nclass Physics {${impacts.getText()}}`;
 const compilerOptions={module:ts.ModuleKind.None,downlevelIteration:true,target:platform==='web'?ts.ScriptTarget.ES5:ts.ScriptTarget.ES2015};
 const compiled=ts.transpileModule(source,{compilerOptions}).outputText;
 const identityPath=path.join(project,'assets/scripts/network/CoreIdentity.ts'),id=fs.readFileSync(identityPath,'utf8').match(/CORE_ID = "([a-f0-9]{64})"/)[1];
 fs.writeFileSync(path.join(main,'index.js'),edit(compiled+`\nconst CORE_ID="${id}";\n`));
 const configName=platform==='web'?'config.json':'cc.config.json';
 fs.writeFileSync(path.join(main,configName),JSON.stringify({scenes:{'db://assets/scenes/main.scene':'9a286e38-2238-4f04-9f70-694a645d3358'}}));
 const uuid=JSON.parse(fs.readFileSync(path.join(project,'assets/resources/ui/powerup-atlas.png.meta'))).uuid;
 const resourceConfig={paths:{[uuid]:['ui/powerup-atlas','cc.ImageAsset',1]}};
 for(const name of audioNames){
  const source=path.join(project,'assets/resources/audio',name+'.wav'),id=JSON.parse(fs.readFileSync(source+'.meta')).uuid;
  resourceConfig.paths[id]=['audio/'+name,'cc.AudioClip',1];
  const folder=path.join(resources,'native',id.slice(0,2));fs.mkdirSync(folder,{recursive:true});fs.copyFileSync(source,path.join(folder,id+'.wav'));
 }
 fs.writeFileSync(path.join(resources,configName),JSON.stringify(resourceConfig));
 const native=path.join(resources,'native',uuid.slice(0,2));fs.mkdirSync(native,{recursive:true});fs.copyFileSync(path.join(project,'assets/resources/ui/powerup-atlas.png'),path.join(native,uuid+'.png'));
 return {root,identityPath,run:()=>verifyPowerupBundle({platform,buildRoot:root,identityPath}),dispose:()=>fs.rmSync(root,{recursive:true,force:true})};
}
for(const platform of ['web','android'])test(`compiled production methods pass the persistent ${platform} artifact gate`,()=>{
 const f=fixture(platform);try{const report=f.run();assert.equal(report.numberCases,7);assert.equal(report.clipTop,640);assert.equal(report.platform,platform);assert.deepEqual(report.comboWidths,[300,304,308,310]);assert.deepEqual(report.badgeValues,[0,1,2,3]);assert.ok(report.shakeMouthMaxDx>=30)}finally{f.dispose()}
});
test('independent Bundle gate rejects dependencies and verifies compact asset/scene bindings',()=>{
 const f=fixture('android');try{
  const folder=path.join(f.root,'bundle');fs.mkdirSync(folder);
  fs.copyFileSync(path.join(f.root,'assets/main/index.js'),path.join(folder,'index.js'));
  fs.cpSync(path.join(f.root,'assets/resources/native'),path.join(folder,'native'),{recursive:true});
  const uuid=JSON.parse(fs.readFileSync(path.join(project,'assets/resources/ui/powerup-atlas.png.meta'))).uuid;
  const compact=id=>id.slice(0,2)+Buffer.from(id.replace(/-/g,'').slice(2),'hex').toString('base64');
  const config={name:'watermelon',deps:[],uuids:[compact('9a286e38-2238-4f04-9f70-694a645d3358'),compact(uuid)],types:['cc.ImageAsset','cc.AudioClip'],scenes:{main:0},paths:{1:['resources/ui/powerup-atlas',0,1]}};
  for(const name of audioNames){const id=JSON.parse(fs.readFileSync(path.join(project,'assets/resources/audio',name+'.wav.meta'))).uuid;const index=config.uuids.length;config.uuids.push(compact(id));config.paths[index]=['resources/audio/'+name,1,1];}
  const save=()=>fs.writeFileSync(path.join(folder,'cc.config.json'),JSON.stringify(config));save();
  assert.equal(verifyPowerupBundle({platform:'bundle',buildRoot:folder}).numberCases,7);
  config.deps=['resources'];save();assert.throws(()=>verifyPowerupBundle({platform:'bundle',buildRoot:folder}),/must not depend/);
  config.deps=[];config.uuids[1]=config.uuids[0];save();assert.throws(()=>verifyPowerupBundle({platform:'bundle',buildRoot:folder}),/atlas binding/);
 }finally{f.dispose()}
});
test('old Creator string-spread output is rejected even when entry, identity and resources are correct',()=>{
 const f=fixture('web',source=>source.replace('text.split("")','[].concat(text)'));
 try{assert.throws(f.run,/numeric glyph|concat\(text\)|glyph count/)}finally{f.dispose()}
});
test('loose Map.values concatenation and stale clipping/HUD layouts cannot pass',()=>{
 for(const [edit,error] of [
  [source=>source.replace('this.impactCandidates.values()', '[].concat(this.impactCandidates.values())'),/Map|impact/],
  [source=>source.replace('clipTop = 640','clipTop = 380'),/clipTop/],
  [source=>source.replace('CompactHUD','MissingHUD'),/HUD/],
 ]){const f=fixture('android',edit);try{assert.throws(f.run,error)}finally{f.dispose()}}
});
test('wrong identity, absent scene, or absent atlas data fail closed before artifact approval',()=>{
 for(const scenario of ['identity','scene','atlas']){
  const f=fixture('web');try{
   if(scenario==='identity')f.identityPath=path.join(f.root,'identity.ts'),fs.writeFileSync(f.identityPath,'export const CORE_ID = "'+'0'.repeat(64)+'";');
   if(scenario==='scene')fs.writeFileSync(path.join(f.root,'assets/main/config.json'),'{}');
   if(scenario==='atlas')fs.rmSync(path.join(f.root,'assets/resources/native'),{recursive:true});
   assert.throws(()=>verifyPowerupBundle({platform:'web',buildRoot:f.root,identityPath:f.identityPath}),/CORE_ID|scene|atlas/);
  }finally{f.dispose()}
 }
});
function buildScriptProject(f, platform) {
 const local=path.join(f.root,'local-project'),scripts=path.join(local,'scripts');fs.mkdirSync(scripts,{recursive:true});
 for(const file of ['verify-powerup-bundle.cjs',`build-${platform}.sh`])fs.copyFileSync(path.join(project,'scripts',file),path.join(scripts,file));
 fs.symlinkSync(path.join(project,'node_modules'),path.join(local,'node_modules'),'dir');
 const build=path.join(local,platform==='web'?'build/web':'build/android/data');fs.mkdirSync(build,{recursive:true});fs.cpSync(path.join(f.root,'assets'),path.join(build,'assets'),{recursive:true});
 const identity=path.join(local,'assets/scripts/network');fs.mkdirSync(identity,{recursive:true});fs.copyFileSync(f.identityPath,path.join(identity,'CoreIdentity.ts'));
 fs.cpSync(path.join(project,'assets/resources/audio'),path.join(local,'assets/resources/audio'),{recursive:true});
 const creator=path.join(local,'creator.sh');fs.writeFileSync(creator,'#!/bin/sh\nexit 36\n',{mode:0o755});
 const bin=path.join(local,'bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'rg'),'#!/bin/sh\necho "ripgrep is unavailable" >&2\nexit 127\n',{mode:0o755});
 return {local,build,script:path.join(scripts,`build-${platform}.sh`),env:{...process.env,PATH:bin+path.delimiter+process.env.PATH,WATERMELON_CREATOR_BIN:creator,WATERMELON_CREATOR_HOME:path.join(local,'work/home')}};
}
test('the Web build entry rejects the actual bad artifact even when Creator returns success 36',()=>{
 const {spawnSync}=require('node:child_process'),f=fixture('web');
 try{
  const p=buildScriptProject(f,'web');let run=spawnSync('bash',[p.script],{encoding:'utf8',env:p.env});assert.equal(run.status,0,run.stderr);
  const bundle=path.join(p.build,'assets/main/index.js');fs.writeFileSync(bundle,fs.readFileSync(bundle,'utf8').replace('text.split("")','[].concat(text)'));
  run=spawnSync('bash',[p.script],{encoding:'utf8',env:p.env});assert.notEqual(run.status,0);assert.match(run.stderr,/artifact gate failed.*concat\(text\)/);
 }finally{f.dispose()}
});
test('the Android build entry stops a bad bundle before invoking Gradle packaging',()=>{
 const {spawnSync}=require('node:child_process'),f=fixture('android',source=>source.replace('text.split("")','[].concat(text)'));
 try{
  const p=buildScriptProject(f,'android'),java=path.join(p.local,'java'),sdk=path.join(p.local,'sdk'),ndk=path.join(p.local,'ndk');
  for(const dir of [path.join(java,'bin'),path.join(sdk,'platforms'),ndk,path.join(p.local,'build-configs'),path.join(p.local,'build/android/proj')])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(java,'bin/java'),'');fs.writeFileSync(path.join(p.local,'build-configs/android.json'),JSON.stringify({packages:{android:{}}}));
  const marker=path.join(p.local,'gradle-called'),gradle=path.join(p.local,'build/android/proj/gradlew');fs.writeFileSync(gradle,'#!/bin/sh\ntouch "'+marker+'"\nexit 0\n',{mode:0o755});
  const run=spawnSync('bash',[p.script],{encoding:'utf8',env:{...p.env,WATERMELON_JAVA_HOME:java,WATERMELON_ANDROID_SDK:sdk,WATERMELON_ANDROID_NDK:ndk}});
  assert.notEqual(run.status,0);assert.match(run.stderr,/artifact gate failed.*concat\(text\)/);assert.equal(fs.existsSync(marker),false);
 }finally{f.dispose()}
});
if(process.env.WATERMELON_CORE_BUNDLE)test('an explicitly supplied real Creator bundle passes the complete artifact gate',()=>{
 const bundle=path.resolve(process.env.WATERMELON_CORE_BUNDLE),buildRoot=path.resolve(path.dirname(bundle),'../..');
 const platform=fs.existsSync(path.join(buildRoot,'assets/main/cc.config.json'))?'android':'web';
 const report=verifyPowerupBundle({platform,buildRoot});assert.equal(report.numberCases,7);assert.equal(report.clipTop,640);
});
test('actual compiled praise sizes and badge order are enforced, not just their source markers',()=>{
 for(const [edit,error]of [
  [source=>source.replace('300 :','430 :'),/praise tier width|55%/],
  [source=>source.replace('const count = new BitmapNumber(badgeNode, 23, 1);','const count = new BitmapNumber(badgeNode, 23, 1); node.children.reverse();'),/badge must draw after icon/],
 ]){const f=fixture('android',edit);try{assert.throws(f.run,error)}finally{f.dispose()}}
});

test('a stale eight-cycle display waveform cannot pass the final artifact gate',()=>{
 const f=fixture('android',source=>source.replace('p * Math.PI * 2 * cycles','p * Math.PI * 16'));
 try{assert.throws(f.run,/shake.*period|shake.*mouth/)}finally{f.dispose()}
});
