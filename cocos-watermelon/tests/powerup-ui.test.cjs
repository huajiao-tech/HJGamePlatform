const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

// Compile only this pure helper in memory. No Cocos mocks, project compilation,
// generated files, or shared Creator temp directory are involved.
const filename = path.resolve(__dirname, '../assets/scripts/game/PowerupVisualState.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  reportDiagnostics: true,
});
assert.equal((compiled.diagnostics || []).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error).length, 0);
const memoryModule = new Module(filename, module);
memoryModule.filename = filename;
memoryModule.paths = Module._nodeModulePaths(path.dirname(filename));
memoryModule._compile(compiled.outputText, filename);
const { RemoveFruitSelection, pickFruitVisualId, comboText, comboPromptFrame, COMBO_PROMPT_SECONDS,
  ScoreFloatPool, SCORE_FLOAT_SECONDS, SCORE_FLOAT_CAPACITY, inverseBoardPoint, boardMotionFrame, hammerFrame, comboPromptLayout } = memoryModule.exports;
const intentApi={};new Function('exports',ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../assets/scripts/game/DeferredToolIntent.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText)(intentApi);
const {DeferredToolIntent}=intentApi;

// Exercise the production input methods without loading a Cocos scene or
// recreating their branches in the test. AST extraction keeps reset and
// permission-loss cancellation connected to the real release handler.
const gameFilename = path.resolve(__dirname, '../assets/scripts/game/WatermelonGame.ts');
const gameSource = ts.createSourceFile(gameFilename, fs.readFileSync(gameFilename, 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const gameClass = gameSource.statements.find(statement => ts.isClassDeclaration(statement) && statement.name?.text === 'WatermelonGame');
assert.ok(gameClass);
const inputMembers = new Set(['presentationDiagnostic', 'update', 'selfStatus', 'pumpCheckpoint', 'begin', 'move', 'end', 'cancelRemoveSelection',
  'canSubmitDrop', 'dropBlockReason', 'canUseTools', 'hit', 'inBoard', 'inFruitBoard', 'animateEvents',
  'clearVisualEffects', 'onHide', 'onShow', 'targetAt', 'renderRemoval', 'releaseFruitVisual', 'cancelLayoutGesture', 'layoutGeneration',
  'currentToolScope','toolNow','noteToolDrop','resolveToolDrop','clearToolIntent','pumpToolIntent','handleToolAction','renderHud','renderDropPreview','networkChanged',
  'scoreboardIds','resultReady','showFinishedResult','showPlayerResult','shownPlayerResults','endedPlayerId','updateScoreboard','sceneAlive','pressScope','pointerIsGameplay','pointerIsTool','pressScopeMatches','cancelGameplayPointer','updateEntryScreen','newRound','selectWatchPlayer']);
const selectedMembers = gameClass.members.filter(member => member.name && inputMembers.has(member.name.getText(gameSource)));
assert.equal(selectedMembers.length, inputMembers.size);
const inputCode = ts.transpileModule(`class GestureController {\n${selectedMembers.map(member => member.getText(gameSource)).join('\n')}\n}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
  reportDiagnostics: true,
});
assert.equal((inputCode.diagnostics || []).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error).length, 0);
const configFilename = path.resolve(__dirname, '../assets/scripts/core/config.ts');
const configCode = ts.transpileModule(fs.readFileSync(configFilename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
const configExports = {};
new Function('exports', configCode)(configExports);
const footerApi = {}; new Function('exports', ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../assets/scripts/game/FooterActions.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(footerApi);
const presentation = require('../temp/core-tests/game/GamePresentation');
const GestureController = new Function('WORLD', 'FRUITS', 'pickFruitVisualId', 'comboText', 'COMBO_PROMPT_SECONDS', 'inverseBoardPoint', 'hammerFrame', 'comboPromptLayout', 'FLOOR_Y', 'MUTED', 'GREEN', 'isValid', 'PlayerBoard', 'MENU_ACTIONS', 'MORE_BUTTON', 'fruitDisplayY', 'FOOTER_Y', 'resultPanelLayout', 'getFrameProfile', 'ScrollView', 'UITransform',
  `${inputCode.outputText}\nreturn GestureController;`)(
  configExports.WORLD, configExports.FRUITS, pickFruitVisualId, comboText, COMBO_PROMPT_SECONDS, inverseBoardPoint, hammerFrame, comboPromptLayout, presentation.FLOOR_Y, "958875", "548C63", () => true,
  class { setConnected() {} accept() {} }, footerApi.MENU_ACTIONS, presentation.MORE_BUTTON, presentation.fruitDisplayY, presentation.FOOTER_Y, presentation.resultPanelLayout, () => null, class {}, class {});

// Use the real tab targets and hit testing, without constructing a Cocos scene.
const entryFilename = path.resolve(__dirname, '../assets/scripts/game/EntryScreen.ts');
const entrySource = ts.createSourceFile(entryFilename, fs.readFileSync(entryFilename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const entryClass = entrySource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'EntryScreen');
const entryMethods = entryClass.members.filter(node => node.name && ['tabs', 'action'].includes(node.name.getText(entrySource)));
const entryCode = ts.transpileModule(`class TabTargets {${entryMethods.map(node => node.getText(entrySource)).join('\n')}}`,
  {compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.None}}).outputText;
const TabTargets = new Function('CREAM', `${entryCode};return TabTargets;`)('FFF9EB');

function gestureFixture() {
  const controller = new GestureController(), sent = [];
  Object.assign(controller, {
    displayedSubscription:'', spectatorBoard:{currentLevel:0,nextLevel:1,ready:false,clear(){},accept(){},advance(){}}, heldTouches:new Set(), motion: {x:0,y:0,angle:0}, pickPoint:{x:0,y:0}, fruitNodes:new Map(), targetId:null, pointer: null, modal: 'none', appearanceReady: true, aimX: 0, toolHint: '', presentationSyncPending: false,
    removeSelection: new RemoveFruitSelection(), dropPreview: { held: null },
    deferredTools:new DeferredToolIntent(),toolScopeRecord:{session:null,connectionGeneration:0,userId:'',roomId:'',matchId:''},
    simulation: { isShaking: false, canDrop: true, toolReady: true, phase: 'playing', displayedTick: 1, fruits: [], pendingRemoval: null,
      score: 0, removeRemaining: 3, shakeRemaining: 3, animate: () => {}, clampDropX: x => x },
    network: { ready: true, busy: false, connectionGeneration:1,config:{userId:'me'},room: { id:'room',matchId:'match',phase: 'playing' }, self: { status: 'playing', canDrop: true },
      sendAim(){}, command: (kind, args) => { sent.push({ kind, args }); return true; } },
    entryScreen: { animate: () => {} }, scoreFloats: new ScoreFloatPool(), celebration: 0, comboLife: 0,
    scoreboardScore: 0, scoreboardPhase: 'playing', clearVisualEffects: () => {},
    showFinishedResult: () => {}, showPlayerResult: () => {}, updateScoreboard: () => {}, render: () => {}, play: () => {},
    powerups: { action: () => null },
  });
  return { controller, sent };
}

test('spawn artwork stays visible through command waits, prediction catch-up and cooldown without admitting a drop', () => {
  const { controller: c, sent } = gestureFixture();
  const paints = [];
  Object.assign(c, {
    preview: { setPosition(x, y) { this.position = { x, y }; } }, previewOpacity: { opacity: 0 },
    nextFruit: {}, previewLevel: -1, nextLevel: -1, previewX: NaN, fruitArt: new Map(),
    makeFruit(level) { const node = { level, setParent() {} }; paints.push(node); return node; },
    drawFruit(node, level) { node.level = level; },
  });
  Object.assign(c.simulation, { currentLevel: 2, nextLevel: 3 });
  c.aimX = 150;
  c.renderDropPreview();
  const art = c.previewArt;
  assert.equal(c.previewOpacity.opacity, 255);
  for (const reason of ['busy', 'prediction', 'authority']) {
    for (let frame = 0; frame < 60; frame++) {
      c.network.busy = reason === 'busy' && frame % 2 === 0;
      c.simulation.canDrop = !((reason === 'prediction' || reason === 'authority') && frame % 2 === 0);
      c.network.self.canDrop = !(reason === 'authority' && frame % 2 === 0);
      c.renderDropPreview();
      assert.equal(c.previewOpacity.opacity, 255, reason + ' frame ' + frame);
      assert.equal(c.previewArt, art);
      if (frame % 2 === 0) assert.equal(c.canSubmitDrop(), false, 'input remains fenced');
    }
  }
  assert.equal(paints.length, 2, 'one spawn visual and one next-fruit visual');
  assert.deepEqual(sent, []);
  c.dropPreview.held = { operationId: 'drop', level: 1, x: 100, accepted: true };
  c.renderDropPreview(); assert.equal(c.previewLevel, 1); assert.equal(c.preview.position.x, 100 - configExports.WORLD.width / 2);
  c.dropPreview.held = null; c.renderDropPreview(); assert.equal(c.previewLevel, 2);
  for (const patch of [{ modal: 'rules' }, { appearanceReady: false }]) {
    Object.assign(c, patch); c.renderDropPreview(); assert.equal(c.previewOpacity.opacity, 0);
    c.modal = 'none'; c.appearanceReady = true;
  }
  for (const patch of [{ watch: {} }, { membershipLost: true }, { self: { status: 'finished' } }]) {
    const before = { ...c.network }; Object.assign(c.network, patch);
    c.renderDropPreview(); assert.equal(c.previewOpacity.opacity, 0);
    c.network = before;
  }
});

function entryFixture(phase = 'lobby') {
  const result = gestureFixture(), c = result.controller, calls = [];
  const tabs = new TabTargets();
  Object.assign(tabs, {root:{activeInHierarchy:true},targets:[],graphics:()=>({}),rect(){},ellipse(){},text(){},roomInput:{string:'ABC123'}});
  c.modal = phase; c.entryMode = 'multiplayer'; c.connectedLabel = {string:''};
  c.network.room = phase === 'lobby' ? null : {id:'room',matchId:'match',phase:phase==='waiting'?'waiting':phase==='over'?'finished':'playing',
    host:'me',players:[{id:'me',ready:false,left:false}]};
  c.network.self = null; c.seenMatch = c.network.room?.matchId || '';
  c.simulation.setConnected = () => {}; c.dropPreview.clear = () => {};
  c.bindSimulation = simulation => simulation;
  c.entryScreen = tabs; tabs.animate = () => {};
  c.updateRoomModal = () => {};
  c.updateEntryScreen = () => {
    calls.push('entry'); tabs.targets = [];
    tabs.tabs({mode:c.entryMode,busy:c.network.busy}, c.modal === 'waiting');
  };
  c.openModal = modal => { calls.push(['modal',modal]); c.modal=modal; c.pointer=null; };
  c.primaryEnabled = true;
  c.newRound = () => calls.push('round');
  c.updateEntryScreen();
  return {...result,tabs,calls};
}
test('personal and room finish lock actual release handlers even while the private preview can still drop',()=>{
 for(const ended of ['room','private','public','prediction']){
  const {controller:c,sent}=gestureFixture();
  assert.equal(c.canSubmitDrop(),true);assert.equal(c.canUseTools(),true);
  c.begin({x:0,y:0},7);
  if(ended==='room')c.network.room.phase='finished';
  if(ended==='private')c.network.self.status='finished';
  if(ended==='public')c.network.room.players=[{id:'me',status:'finished',left:false},{id:'other',status:'playing',left:false}];
  if(ended==='prediction')c.simulation.phase='finished';
  assert.equal(c.canSubmitDrop(),false,ended);assert.equal(c.canUseTools(),false,ended);
  c.end({x:0,y:0},7);c.handleToolAction('shake');
  assert.deepEqual(sent,[]);assert.equal(c.deferredTools.current,null);
  const aim=c.aimX;c.begin({x:100,y:0},8);assert.equal(c.aimX,aim,'ended input cannot move the held preview');
 }
});
test('the spectator held-fruit preview follows the subscribed aim without recreating its artwork',()=>{
 const {controller:c}=gestureFixture();Object.assign(c,{preview:{setPosition(x,y){this.x=x;this.y=y}},previewOpacity:{opacity:0},
  nextFruit:{},previewLevel:-1,nextLevel:-1,previewX:NaN,fruitArt:new Map(),makeFruit:()=>({setParent(){}}),drawFruit(){}});
 Object.assign(c.spectatorBoard,{ready:true,currentLevel:2,nextLevel:3});c.network.watch={aimX:100};
 c.renderDropPreview();const art=c.previewArt;assert.equal(c.preview.x,100-configExports.WORLD.width/2);
 c.network.watch.aimX=400;c.renderDropPreview();assert.equal(c.preview.x,400-configExports.WORLD.width/2);assert.equal(c.previewArt,art);
});

for(const watch of [false,true])test(`the ${watch?'spectator':'player'} held fruit stays screen-fixed through every shake pose and aim change`,()=>{
 const {controller:c}=gestureFixture();Object.assign(c,{
  preview:{angle:0,setPosition(x,y){this.x=x;this.y=y}},previewOpacity:{opacity:0},
  nextFruit:{},previewLevel:-1,nextLevel:-1,previewX:NaN,previewY:NaN,fruitArt:new Map(),makeFruit:()=>({setParent(){}}),drawFruit(){},
 });
 const source=watch?c.spectatorBoard:c.simulation;
 Object.assign(source,{ready:true,currentLevel:2,nextLevel:3});
 if(watch)c.network.watch={aimX:200};else c.aimX=200;
 for(const level of [0,4])for(const aim of [100,200,450]){
  source.currentLevel=level;
  if(watch)c.network.watch.aimX=aim;else c.aimX=aim;
  for(let tick=0;tick<=132;tick++){
   boardMotionFrame(132,tick,c.motion,configExports.POWERUPS);
   c.removeSelection.active=tick%2===0;c.renderDropPreview();
   const a=c.motion.angle*Math.PI/180,p=c.preview;
   assert.ok(Math.abs(p.x*Math.cos(a)-p.y*Math.sin(a)+c.motion.x-(aim-configExports.WORLD.width/2))<1e-8);
   assert.ok(Math.abs(p.x*Math.sin(a)+p.y*Math.cos(a)+c.motion.y-presentation.fruitDisplayY(configExports.WORLD.spawnY))<1e-8);
   assert.ok(Math.abs(p.angle+c.motion.angle)<1e-8);
   assert.equal(c.previewOpacity.opacity,c.removeSelection.active?140:255);
  }
 }
});

for (const frames of [1, 3, 30]) test(`lobby single/multiplayer tabs survive ${frames} actual update frames between press and release`, () => {
  const {controller:c,sent} = entryFixture();
  for (const [point,mode] of [[{x:140,y:85},'single'],[{x:-140,y:85},'multiplayer']]) {
    c.begin(point,7);
    for(let frame=0;frame<frames;frame++)c.update(1/60);
    c.end(point,7); assert.equal(c.entryMode,mode); assert.deepEqual(sent,[]);
  }
});

for(const action of ['primary','join'])test(`lobby ${action} remains clickable across frame updates`,()=>{
 const {controller:c,sent,tabs}=entryFixture();const point={x:0,y:-350};
 tabs.targets=[{action,...point,width:560,height:66,enabled:true}];
 c.begin(point,8);for(let i=0;i<4;i++)c.update(1/60);c.end(point,8);
 assert.deepEqual(sent,action==='primary'?[{kind:'create',args:{mode:'multiplayer'}}]:[{kind:'join',args:{code:'ABC123'}}]);
});

for(const [action,ready,expected]of [['primary',false,{kind:'ready',args:{ready:true}}],['primary',true,{kind:'start',args:undefined}],['secondary',false,{kind:'leave',args:undefined}]])
 test(`waiting ${action} ready=${ready} remains clickable without enabling a mode change`,()=>{
  const {controller:c,sent,tabs}=entryFixture('waiting');assert.equal(tabs.action({x:140,y:85},{x:140,y:85}),null,'waiting has no mode tab targets');
  c.network.room.players[0].ready=ready;const point={x:action==='secondary'?-145:145,y:-350};
  tabs.targets.push({action,...point,width:260,height:66,enabled:true});
  c.begin(point,9);for(let i=0;i<3;i++)c.update(1/60);c.end(point,9);assert.deepEqual(sent,[expected]);
 });

for(const phase of ['pause','rules','over'])test(`${phase} primary button survives a held touch across frames`,()=>{
 const {controller:c,calls}=entryFixture(phase),point=phase==='over'?{x:145,y:presentation.resultPanelLayout(c.network.room.players.length,true).buttonY}:{x:0,y:-128};
 c.begin(point,10);for(let i=0;i<3;i++)c.update(1/60);c.end(point,10);
 assert.deepEqual(calls.at(-1),phase==='over'?'round':['modal','none']);
});

for(const phase of ['lobby','waiting','pause','rules','over'])test(`${phase} stable network callback preserves its existing UI press`,()=>{
 const {controller:c,sent,tabs,calls}=entryFixture(phase);
 const point=phase==='lobby'?{x:140,y:85}:phase==='waiting'?{x:-145,y:-350}:phase==='over'?{x:145,y:presentation.resultPanelLayout(c.network.room.players.length,true).buttonY}:{x:0,y:-128};
 if(phase==='waiting')tabs.targets.push({action:'secondary',...point,width:260,height:66,enabled:true});
 c.begin(point,11);c.networkChanged();c.end(point,11);
 if(phase==='lobby')assert.equal(c.entryMode,'single');
 else if(phase==='waiting')assert.deepEqual(sent,[{kind:'leave',args:undefined}]);
 else assert.deepEqual(calls.at(-1),phase==='over'?'round':['modal','none']);
});

for(const change of ['account','connection','room','match','ready','session'])test(`an old UI press cannot cross a real ${change} scope change`,()=>{
 const {controller:c,sent,tabs}=entryFixture('waiting'),point={x:145,y:-350};
 tabs.targets.push({action:'primary',...point,width:260,height:66,enabled:true});c.begin(point,12);
 if(change==='account')c.network.config.userId='another-user';
 if(change==='connection')c.network.connectionGeneration++;
 if(change==='room')c.network.room.id='another-room';
 if(change==='match')c.network.room.matchId='another-match';
 if(change==='ready')c.network.ready=false;
 if(change==='session')c.network={...c.network};
 c.end(point,12);assert.deepEqual(sent,[]);
});

test('a same-socket ready loss and recovery between frames still retires the old waiting-button press',()=>{
 const {controller:c,sent,tabs}=entryFixture('waiting'),point={x:145,y:-350};
 tabs.targets.push({action:'primary',...point,width:260,height:66,enabled:true});c.begin(point,13);
 c.network.ready=false;c.networkChanged();c.network.ready=true;c.networkChanged();
 c.end(point,13);assert.deepEqual(sent,[]);
});

for(const state of ['shake','synchronizing'])test(`the in-game room menu remains clickable while ${state} disables gameplay`,()=>{
 const {controller:c,sent}=gestureFixture(),opened=[],point={x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y};
 c.openModal=modal=>opened.push(modal);
 if(state==='shake')c.simulation.isShaking=true;
 else c.network.ready=false;
 c.begin(point,14);for(let i=0;i<3;i++)c.update(1/60);c.end(point,14);
 assert.deepEqual(opened,['pause']);assert.deepEqual(sent,[]);
});

test('the centered footer menu opens with finger drift and never aims or drops',()=>{
 const {controller:c,sent}=gestureFixture(),opened=[],button=presentation.MORE_BUTTON;
 const start={x:button.x-button.width/2+2,y:button.y},end={x:start.x+8,y:start.y-8};
 assert.equal(c.inBoard(start),false,'the footer target stays outside the drop area');
 c.openModal=modal=>opened.push(modal);const aim=c.aimX;
 c.begin(start,92);c.move(end,92);assert.equal(c.aimX,aim);c.end(end,92);
 assert.deepEqual(opened,['pause']);assert.deepEqual(sent,[]);
});

test('dragging out of the menu cancels instead of submitting a board drop',()=>{
 const {controller:c,sent}=gestureFixture(),opened=[],button=presentation.MORE_BUTTON;
 c.openModal=modal=>opened.push(modal);
 c.begin({x:button.x-button.width/2+2,y:button.y},93);
 c.move({x:180,y:button.y},93);c.end({x:180,y:button.y},93);
 assert.deepEqual(opened,[]);assert.deepEqual(sent,[]);
});

for(const state of ['shake','synchronizing'])test(`the footer menu's lower edge remains clickable while ${state}`,()=>{
 const {controller:c,sent}=gestureFixture(),opened=[],point={x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y-30};
 assert.equal(c.inBoard(point),false,'footer menu stays clear of the drop area');c.openModal=modal=>opened.push(modal);
 if(state==='shake')c.simulation.isShaking=true;else c.network.ready=false;
 c.begin(point,16);for(let i=0;i<3;i++)c.update(1/60);c.end(point,16);
 assert.deepEqual(opened,['pause']);assert.deepEqual(sent,[]);
});

for(const event of ['shake','remove_start'])for(const [name,point]of [['center',{x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y}],['edge',{x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y-30}]])
 test(`a committed ${event} preserves an already pressed ${name} menu`,()=>{
  const {controller:c,sent}=gestureFixture(),opened=[];c.openModal=modal=>opened.push(modal);
  c.begin(point,17);c.animateEvents([{type:event}]);c.end(point,17);
  assert.deepEqual(opened,['pause']);assert.deepEqual(sent,[]);
 });

for(const event of ['shake','remove_start'])test(`a committed ${event} still cancels an already pressed board gesture`,()=>{
 const {controller:c,sent}=gestureFixture(),point={x:0,y:0};
 c.simulation.isShaking=event==='shake';c.simulation.isRemoving=event==='remove_start';
 c.begin(point,18);c.animateEvents([{type:event}]);c.end(point,18);assert.deepEqual(sent,[]);assert.equal(c.pointer,null);
});

for(const event of ['shake','remove_start'])test(`delayed ${event} artwork cannot cancel a new authority-allowed drop`,()=>{
 const {controller:c,sent}=gestureFixture(),point={x:0,y:0};
 c.simulation.isShaking=false;c.simulation.isRemoving=false;
 c.begin(point,19);c.animateEvents([{type:event}]);c.end(point,19);
 assert.equal(sent.length,1);assert.equal(sent[0].kind,'drop');
});

test('buffered last-drop artwork and an older lastDropTick do not block latest authority permission',()=>{
 const {controller:c,sent}=gestureFixture(),point={x:0,y:0};
 c.simulation.displayedTick=1;c.network.self.lastDropTick=30;
 c.dropPreview.held={operationId:'already-accepted',level:0,x:200};
 assert.equal(c.canSubmitDrop(),true);c.begin(point,20);c.end(point,20);
 assert.equal(sent.length,1);assert.equal(sent[0].kind,'drop');
});

for(const state of ['shake','synchronizing'])test(`a pressed board drop cannot resume after transient ${state} invalidates gameplay`,()=>{
 const {controller:c,sent}=gestureFixture(),point={x:0,y:0};c.begin(point,15);
 if(state==='shake')c.simulation.isShaking=true;
 else c.network.ready=false;
 c.update(1/60);c.simulation.isShaking=false;c.network.ready=true;c.end(point,15);
 assert.deepEqual(sent,[]);assert.equal(c.pointer,null);
});
function pendingDropFixture(){
 const f=gestureFixture(),c=f.controller;c.toolNow=()=>100;c.network.pendingDrop={kind:'drop',operationId:'drop-1',roomId:'room',matchId:'match'};
 c.noteToolDrop(c.network.pendingDrop);c.network.busy=true;c.simulation.toolReady=false;return f;
}
for(const tool of ['shake','remove'])for(const [name,point]of [['center',{x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y}],['edge',{x:presentation.MORE_BUTTON.x,y:presentation.MORE_BUTTON.y-30}]])
 test(`rejecting the drop cancels a queued ${tool} without swallowing the ${name} menu press`,()=>{
  const {controller:c,sent}=pendingDropFixture(),opened=[];c.openModal=modal=>opened.push(modal);
  c.handleToolAction(tool);assert.equal(c.deferredTools.current.kind,tool);c.begin(point,19);
  c.resolveToolDrop(c.network.pendingDrop,'rejected');
  assert.equal(c.deferredTools.current,null);assert.equal(c.removeSelection.active,false);
  c.end(point,19);assert.deepEqual(opened,['pause']);assert.deepEqual(sent,[]);
 });
test('shake waits for the original accepted drop AND prediction proof, then flushes once without spending a local use',()=>{
 const {controller:c,sent}=pendingDropFixture();c.handleToolAction('shake');assert.equal(c.canSubmitDrop(),false);assert.equal(c.deferredTools.current.kind,'shake');
 c.pumpToolIntent();assert.deepEqual(sent,[]);c.resolveToolDrop(c.network.pendingDrop,'accepted');c.network.pendingDrop=null;c.network.busy=false;
 c.pumpToolIntent();assert.deepEqual(sent,[],'network receipt alone does not bypass toolReady');
 c.simulation.toolReady=true;c.pumpToolIntent();c.pumpToolIntent();assert.deepEqual(sent,[{kind:'shake',args:undefined}]);
 assert.equal(c.simulation.shakeRemaining,3);assert.equal(c.deferredTools.current,null);
});
test('deferred hammer can hover immediately but only release captures its safe anchor; confirmation follows exact target',()=>{
 const {controller:c,sent}=pendingDropFixture(),point={x:0,y:0},anchor={kind:'pending-drop',operationId:'drop-1'};
 c.handleToolAction('remove');assert.equal(c.removeSelection.active,true);
 c.simulation.fruits=[{id:-7,level:0,x:configExports.WORLD.width/2,y:-presentation.FLOOR_Y}];let captures=0;
 c.simulation.captureRemovalTarget=(id,operation)=>{assert.equal(id,-7);assert.equal(operation,'drop-1');captures++;return anchor};
 c.simulation.resolveRemovalTarget=()=>({status:'waiting',visualId:-7,confirmedId:null});
 c.begin(point,71);assert.equal(captures,0);assert.equal(c.deferredTools.current.target,null);c.end(point,71);
 assert.equal(captures,1);assert.equal(c.deferredTools.current.target,anchor);assert.deepEqual(sent,[]);
 c.resolveToolDrop(c.network.pendingDrop,'accepted');c.network.pendingDrop=null;c.network.busy=false;c.simulation.toolReady=true;
 c.simulation.resolveRemovalTarget=()=>({status:'valid',visualId:-7,confirmedId:42});c.simulation.confirmedFruitId=()=>42;
 c.pumpToolIntent();assert.deepEqual(sent,[{kind:'remove_fruit',args:{fruitId:42}}]);assert.equal(c.simulation.removeRemaining,3);
});
test('a disappeared queued target becomes normal selection, never another fruit or an automatic drop',()=>{
 const {controller:c,sent}=pendingDropFixture();c.handleToolAction('remove');c.deferredTools.select({id:'target'});
 c.simulation.resolveRemovalTarget=()=>({status:'gone',visualId:null,confirmedId:null});
 c.resolveToolDrop(c.network.pendingDrop,'accepted');c.network.pendingDrop=null;c.network.busy=false;c.simulation.toolReady=true;
 c.pumpToolIntent();assert.deepEqual(sent,[]);assert.equal(c.deferredTools.current,null);assert.equal(c.removeSelection.active,true);assert.match(c.toolHint,/重新选择/);
 assert.equal(c.canSubmitDrop(),false);
});
test('ready loss, timeout, rejection and same-tool cancellation discard the old gesture and never resume it',()=>{
 for(const reason of ['disconnect','timeout','rejected','cancel']){
  const {controller:c,sent}=pendingDropFixture();c.handleToolAction('remove');c.begin({x:0,y:0},10);
  if(reason==='disconnect'){c.network.ready=false;c.pumpToolIntent()}
  if(reason==='timeout'){c.toolNow=()=>5100;c.pumpToolIntent()}
  if(reason==='rejected')c.resolveToolDrop(c.network.pendingDrop,'rejected');
  if(reason==='cancel')c.handleToolAction('cancel');
  assert.equal(c.deferredTools.current,null,reason);assert.equal(c.pointer,null,reason);assert.equal(c.removeSelection.active,false,reason);
  c.network.ready=true;c.network.busy=false;c.simulation.toolReady=true;c.end({x:0,y:0},10);assert.deepEqual(sent,[],reason);
 }
});
test('ordinary reset discards hover without swallowing a queued tool; explicit recovery ready loss still cancels it',()=>{
 const {controller:c}=pendingDropFixture();c.handleToolAction('remove');c.begin({x:0,y:0},12);const queued=c.deferredTools.current;
 c.presentationDiagnostic({kind:'reset'});assert.equal(c.deferredTools.current,queued);assert.equal(c.removeSelection.active,true);assert.equal(c.pointer,null);
 c.network.ready=false;c.pumpToolIntent();assert.equal(c.deferredTools.current,null);assert.equal(c.removeSelection.active,false);
});
test('a queued action cannot flush while a finger is held, including a prediction reset that retires the gesture',()=>{
 const {controller:c,sent}=pendingDropFixture();c.handleToolAction('shake');
 const op=c.network.pendingDrop;c.resolveToolDrop(op,'accepted');c.network.pendingDrop=null;c.network.busy=false;c.simulation.toolReady=true;
 c.heldTouches.add(19);c.begin({x:0,y:0},19);c.pumpToolIntent();assert.deepEqual(sent,[]);
 c.presentationDiagnostic({kind:'reset'});assert.equal(c.pointer,null);c.pumpToolIntent();assert.deepEqual(sent,[]);
 c.heldTouches.delete(19);c.pumpToolIntent();c.pumpToolIntent();assert.deepEqual(sent,[{kind:'shake',args:undefined}]);
});
test('a footer click survives a same-session prediction reset and submits once when proof catches up',()=>{
 const {controller:c,sent}=gestureFixture(),p={x:-179,y:presentation.FOOTER_Y};
 c.powerups.action=(a,b)=>Math.abs(a.x-p.x)<=42&&Math.abs(b.x-p.x)<=42?'shake':null;
 c.simulation.toolReady=false;c.toolNow=()=>100;c.begin(p,70);c.presentationDiagnostic({kind:'reset'});
 assert.equal(c.pointer,70);c.end(p,70);assert.equal(c.deferredTools.current.kind,'shake');assert.deepEqual(sent,[]);
 c.pumpToolIntent();assert.deepEqual(sent,[]);c.simulation.toolReady=true;c.pumpToolIntent();c.pumpToolIntent();
 assert.deepEqual(sent,[{kind:'shake',args:undefined}]);
});
test('proof-only tool intent is cancelled by ready loss and cannot queue behind an unrelated command',()=>{
 const {controller:c,sent}=gestureFixture();c.simulation.toolReady=false;c.toolNow=()=>100;
 c.network.busy=true;c.handleToolAction('shake');assert.equal(c.deferredTools.current,null);
 c.network.busy=false;c.handleToolAction('remove');assert.equal(c.removeSelection.active,true);assert.ok(c.deferredTools.current);
 c.network.ready=false;c.pumpToolIntent();c.network.ready=true;c.simulation.toolReady=true;c.pumpToolIntent();
 assert.equal(c.deferredTools.current,null);assert.equal(c.removeSelection.active,false);assert.deepEqual(sent,[]);
});
test('consuming before the real command entry prevents storage-failure callbacks from retrying a tool',()=>{
 const {NetworkSession}=require('../temp/core-tests/network/NetworkSession');
 const {controller:c}=pendingDropFixture();c.handleToolAction('shake');c.resolveToolDrop(c.network.pendingDrop,'accepted');
 let ids=0,writes=0,sends=0;c.network.room.players=[{id:'me',left:false,status:'playing'}];const real=Object.create(NetworkSession.prototype);
 Object.assign(real,{config:{userId:'me'},room:c.network.room,self:{status:'playing'},generation:1,ready:true,synced:true,
  pending:null,storageFailed:false,storage:{setItem(){writes++;throw Error('quota')}},key:'test',roomID:'room',
  id(){return `once-${++ids}`},onChange(){c.pumpToolIntent()},socket:{readyState:1,send(){sends++}},disposed:false});
 c.network=real;c.simulation.toolReady=true;
 // Scope is intentionally attached to the exact NetworkSession instance.
 c.deferredTools.clear();const scope=c.currentToolScope();c.deferredTools.noteDrop(scope,'drop-1');c.deferredTools.offer('shake',scope,100);c.deferredTools.resolveDrop(scope,'drop-1','accepted');
 c.pumpToolIntent();c.pumpToolIntent();assert.equal(ids,1);assert.equal(writes,1);assert.equal(sends,0);
 assert.equal(c.deferredTools.current,null);assert.equal(real.ready,false);assert.equal(c.simulation.shakeRemaining,3);
});

function visualFixture() {
  const { controller } = gestureFixture(), sounds = [], connections = [];
  let syncs = 0;
  // Use the real clear method; these are plain text/opacity state holders,
  // with no Cocos scene, Node implementation, or rendering substitute.
  delete controller.clearVisualEffects;
  Object.assign(controller, {
    comboLayout:{width:300,height:100,maxScale:1.07},comboFrame:{scale:0,rise:0,opacity:0},
    comboTransform:{setContentSize(width,height){this.width=width;this.height=height}},
    uiArt: {frame: text => text}, comboLabel: { spriteFrame: null,node:{setScale(x,y){this.xScale=x;this.yScale=y},setPosition(){}} }, comboOpacity: { opacity: 0 }, bursts: [], effectsDrawn: false,
    play: key => sounds.push(key),
  });
  controller.simulation.setConnected = value => connections.push(value);
  controller.network.sync = () => { syncs++; };
  return { controller, sounds, connections, syncs: () => syncs };
}
test('inactive removal never clears empty Graphics; ending a selection clears its drawing once',()=>{
 const {controller:c}=visualFixture();let outlines=0,smoke=0;
 Object.assign(c,{targetOutline:{clear(){outlines++},circle(){},stroke(){}},hammerSmoke:{clear(){smoke++}},hammerOpacity:{opacity:0},pendingHammer:null,
  color:()=>({}),hammerVisual:{angle:0,lift:0,smoke:0,visible:false}});
 for(let i=0;i<60;i++)c.renderRemoval();assert.equal(outlines,0);assert.equal(smoke,0);
 c.removeSelection.begin(true);c.simulation.fruits=[{id:1,level:0}];c.fruitNodes.set(1,{x:0,y:0});c.renderRemoval();assert.equal(outlines,1);
 c.removeSelection.cancel();c.renderRemoval();c.renderRemoval();assert.equal(outlines,2);assert.equal(smoke,0);
});
test('ordinary HUD has no persistent instructions or connection text; removal alone shows its contextual prompt',()=>{
 const {controller:c}=visualFixture();let writes=0,colors=0,numbers=0,positions=0;
 const label=()=>{let text='';return {get string(){return text},set string(value){writes++;text=value},node:{setPosition(){positions++}}}};
 Object.assign(c,{bestLabel:label(),soundLabel:label(),hintLabel:label(),statusLabel:label(),scoreNumber:{setText(){numbers++}},host:{readSoundEnabled:()=>true},color:()=>{colors++;return{}},hudScore:-1,hudSelecting:null});
 c.renderHud();const before={writes,colors,numbers,positions};for(let i=0;i<60;i++)c.renderHud();
 assert.deepEqual({writes,colors,numbers,positions},before);
 assert.equal(c.hintLabel.node.active,false);assert.equal(c.hintLabel.string,'');
 c.network.status='已联网';c.renderHud();assert.equal(c.hintLabel.node.active,false);assert.equal(c.hintLabel.string,'');
 c.removeSelection.begin(true);c.renderHud();assert.equal(c.hintLabel.node.active,true);
 assert.equal(c.hintLabel.string,'点击任意水果可将其消除');
 c.renderHud();assert.equal(colors,before.colors);assert.equal(positions,before.positions);
 c.removeSelection.cancel();c.renderHud();assert.equal(c.hintLabel.node.active,false);
});

test('a reset cancels the pressed removal gesture so a recovered release cannot submit a drop', () => {
  const { controller, sent } = gestureFixture(), point = { x: 0, y: 0 };
  controller.removeSelection.begin(true);
  controller.begin(point, 7);
  assert.equal(controller.pointer, 7);
  controller.network.ready = false;
  controller.presentationDiagnostic({ kind: 'reset' });
  controller.network.ready = true;
  assert.equal(controller.canSubmitDrop(), true); // Recovery restored normal permission.
  controller.end(point, 7);
  assert.deepEqual(sent, []);
  assert.equal(controller.pointer, null); assert.equal(controller.removeSelection.active, false);
  assert.equal(controller.simulation.removeRemaining, 3);
  // Cancelling the old gesture must not leave input permanently disabled.
  controller.begin(point, 8); controller.end(point, 8);
  assert.deepEqual(sent, [{ kind: 'drop', args: { x: configExports.WORLD.width / 2 } }]);
});

test('disconnect permission loss discards a pressed removal gesture across reconnect before release', () => {
  const { controller, sent } = gestureFixture(), point = { x: 10, y: 0 };
  controller.removeSelection.begin(true); controller.begin(point, 9);
  controller.network.ready = false; controller.network.busy = true;
  controller.update(1 / 60); // Actual per-frame permission-loss cancellation.
  assert.equal(controller.removeSelection.active, false);
  controller.network.ready = true; controller.network.busy = false;
  assert.equal(controller.canSubmitDrop(), true);
  controller.end(point, 9);
  assert.deepEqual(sent, []); assert.equal(controller.pointer, null);
  assert.equal(controller.simulation.removeRemaining, 3);
});

test('cancelling an inactive removal selection preserves an ordinary drop gesture', () => {
  const { controller, sent } = gestureFixture(), point = { x: 30, y: 0 };
  controller.begin(point, 10);
  controller.cancelRemoveSelection();
  assert.equal(controller.pointer, 10);
  controller.end(point, 10);
  assert.deepEqual(sent, [{ kind: 'drop', args: { x: configExports.WORLD.width / 2 + point.x } }]);
});

test('remove selection requires permission, cancels locally and reconciles lost permission', () => {
  const selection = new RemoveFruitSelection();
  assert.equal(selection.active, false);
  assert.equal(selection.begin(false), false);
  selection.reconcile(true);
  assert.equal(selection.active, false);
  assert.equal(selection.begin(true), true);
  selection.reconcile(true);
  assert.equal(selection.active, true);
  selection.cancel();
  assert.equal(selection.active, false);
  selection.begin(true);
  selection.reconcile(false); // Disconnect, finish, or a changed gameplay guard.
  assert.equal(selection.active, false);
  selection.begin(true);
  assert.equal(selection.begin(false), false);
  assert.equal(selection.active, false);
});

test('remove resolves only active safe visual IDs to positive safe trusted IDs without spending a use', () => {
  const selection = new RemoveFruitSelection(), calls = [];
  const resolve = id => { calls.push(id); return id === -7 ? 42 : id; };
  assert.equal(selection.trustedId(-7, resolve), null);
  assert.deepEqual(calls, []);
  selection.begin(true);
  assert.equal(selection.trustedId(-7, resolve), 42);
  assert.equal(selection.trustedId(9, resolve), 9);
  assert.deepEqual(calls, [-7, 9]);
  assert.equal(selection.active, true);
  for (const id of [NaN, Infinity, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, '4', null])
    assert.equal(selection.trustedId(id, resolve), null);
  assert.deepEqual(calls, [-7, 9]);
  for (const id of [null, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '42'])
    assert.equal(selection.trustedId(-7, () => id), null);
  selection.reconcile(false);
  assert.equal(selection.trustedId(9, resolve), null);
});

test('fruit picking rejects blank and invalid geometry and includes the circle boundary', () => {
  assert.equal(pickFruitVisualId([], 0, 0), null);
  const fruits = [{ id: 1, x: 20, y: 30, radius: 10 }];
  assert.equal(pickFruitVisualId(fruits, 20, 30), 1);
  assert.equal(pickFruitVisualId(fruits, 30, 30), 1);
  assert.equal(pickFruitVisualId(fruits, 30.001, 30), null);
  for (const [x, y] of [[NaN, 30], [20, Infinity], [-Infinity, 30]])
    assert.equal(pickFruitVisualId(fruits, x, y), null);
  for (const patch of [{ x: NaN }, { y: Infinity }, { radius: 0 }, { radius: -2 },
    { radius: NaN }, { radius: Infinity }, { id: 1.5 }])
    assert.equal(pickFruitVisualId([{ ...fruits[0], ...patch }], 20, 30), null);
  assert.equal(pickFruitVisualId([{ id: 1, x: -1e308, y: 0, radius: 1e308 }], 1e308, 0), null);
  assert.equal(pickFruitVisualId([{ id: 1, x: 0, y: 0, radius: 1e308 }], 1e308, 0), 1);
});

test('overlap picks normalized distance and uses later draw order for ties, without mutating fruits', () => {
  const fruits = [{ id: -2, x: 0, y: 0, radius: 10 }, { id: 5, x: 2, y: 0, radius: 20 }];
  const original = structuredClone(fruits);
  // Absolute distance is 4 versus 6, normalized distance is .4 versus .3.
  assert.equal(pickFruitVisualId(fruits, -4, 0), 5);
  const tied = [{ id: 11, x: -5, y: 0, radius: 10 }, { id: -12, x: 10, y: 0, radius: 20 }];
  assert.equal(pickFruitVisualId(tied, 0, 0), -12);
  assert.equal(pickFruitVisualId([...tied].reverse(), 0, 0), 11);
  assert.deepEqual(fruits, original);
});

test('English combo words follow only the exact confirmed effect whitelist and never append a count', () => {
  for (const [effect, word] of [['cool', 'COOL'], ['sweet', 'SWEET'], ['delicious', 'DELICIOUS'], ['fantastic', 'FANTASTIC']]) {
    assert.equal(comboText(effect), word);
    assert.ok(!/[×x\d]/.test(comboText(effect)));
  }
  for (const effect of [undefined, null, 'Cool', 'COOL', 'sweet ×5', 'fantastic\n', '', 'unknown',
    3, 5, NaN, Infinity, {}, { effectType: 'cool' }, ['cool']]) assert.equal(comboText(effect), '');
});

test('combo prompt animation uses .3s entrance, .8s stationary hold, and .3s exit within 1.4s', () => {
  assert.equal(COMBO_PROMPT_SECONDS, 1.4);
  const frame = { scale: -1, rise: -1, opacity: -1 };
  const at = elapsed => comboPromptFrame(COMBO_PROMPT_SECONDS - elapsed, frame);
  assert.equal(at(0), frame);
  assert.equal(frame.scale, .72); assert.equal(frame.opacity, 0);
  at(.15); assert.ok(Math.abs(frame.scale - 1.18) < 1e-9); assert.ok(frame.opacity >= 127 && frame.opacity <= 128);
  for (const elapsed of [.3, .4, .7, 1, 1.1]) {
    at(elapsed); assert.ok(Math.abs(frame.scale - 1) < 1e-9); assert.equal(frame.rise, 0); assert.equal(frame.opacity, 255);
  }
  at(1.25); assert.ok(Math.abs(frame.scale - .5) < 1e-9); assert.ok(frame.rise > 0); assert.ok(frame.opacity >= 127 && frame.opacity <= 128);
  at(1.4); assert.equal(frame.scale, 0); assert.equal(frame.opacity, 0);
});

test('prompt animation keeps reusing one frame and invalid timing cannot poison transforms', () => {
  const frame = { scale: 1, rise: 0, opacity: 255 };
  for (let index = 0; index <= 140; index++) {
    assert.equal(comboPromptFrame(index / 100, frame), frame);
    assert.ok(Number.isFinite(frame.scale) && Number.isFinite(frame.rise));
    assert.ok(Number.isInteger(frame.opacity) && frame.opacity >= 0 && frame.opacity <= 255);
  }
  for (const life of [undefined, null, '1', NaN, Infinity, -Infinity, -1, 0]) {
    comboPromptFrame(life, frame); assert.deepEqual(frame, { scale: 0, rise: 0, opacity: 0 });
  }
});

test('ordinary numeric combo events neither show English nor restart an existing prompt', () => {
  const { controller, sounds } = visualFixture();
  controller.animateEvents([{ type: 'combo', count: 9, x: 20, y: 30 }]);
  assert.equal(controller.comboLabel.spriteFrame, null); assert.equal(controller.comboLife, 0);
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'cool' }]);
  controller.update(.1);
  const life = controller.comboLife;
  controller.animateEvents([{ type: 'combo', count: 99, x: 20, y: 30 }]);
  assert.equal(controller.comboLabel.spriteFrame, 'COOL'); assert.equal(controller.comboLife, life);
  assert.deepEqual(sounds, ['praise_cool']); // The praise cue matches the displayed word.
});

test('actual prompt event routing follows effectType even at the same count and reuses the label', () => {
  const { controller } = visualFixture(), label = controller.comboLabel;
  for (const [effect, word] of [['cool', 'COOL'], ['sweet', 'SWEET'], ['delicious', 'DELICIOUS'], ['fantastic', 'FANTASTIC']]) {
    controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: effect }]);
    assert.equal(controller.comboLabel, label); assert.equal(label.spriteFrame, word);
    assert.equal(controller.comboLife, COMBO_PROMPT_SECONDS);
  }
});

test('invalid prompt effects cannot display a word or extend a live confirmed prompt', () => {
  const { controller } = visualFixture();
  for (const effect of [undefined, null, 'Cool', 'unknown', 4, {}]) {
    controller.animateEvents([{ type: 'combo_prompt', count: 20, effectType: effect }]);
    assert.equal(controller.comboLabel.spriteFrame, null); assert.equal(controller.comboLife, 0);
  }
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'sweet' }]); controller.update(.1);
  const life = controller.comboLife;
  controller.animateEvents([{ type: 'combo_prompt', count: 200, effectType: 'bad' }]);
  assert.equal(controller.comboLabel.spriteFrame, 'SWEET'); assert.equal(controller.comboLife, life);
});

test('the real update timer expires the English prompt after 1.4s', () => {
  const { controller } = visualFixture();
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'delicious' }]);
  for (let index = 0; index < 13; index++) controller.update(.1);
  assert.ok(controller.comboLife > 0); controller.update(.1); assert.equal(controller.comboLife, 0);
});

test('a stalled render frame cannot stretch or poison the English prompt lifetime', () => {
  const { controller } = visualFixture();
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'cool' }]);
  for (const delta of [NaN, Infinity, -1]) controller.update(delta);
  assert.equal(controller.comboLife, COMBO_PROMPT_SECONDS);
  controller.update(.8); assert.ok(Math.abs(controller.comboLife - .6) < 1e-9);
  controller.update(.61); assert.equal(controller.comboLife, 0);
});

test('restore and shared round clear remove the prompt without replaying it on later updates', () => {
  for (const clear of ['restore', 'round']) {
    const { controller } = visualFixture(), label = controller.comboLabel, slots = controller.scoreFloats.slots;
    controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'fantastic' }]);
    controller.comboOpacity.opacity = 255; controller.scoreFloats.spawn(1, 2, 3, 4);
    if (clear === 'restore') controller.presentationDiagnostic({ kind: 'reset' });
    else controller.clearVisualEffects(); // Same clear already called by the match-change branch.
    assert.equal(label.spriteFrame, null); assert.equal(controller.comboLife, 0); assert.equal(controller.comboOpacity.opacity, 0);
    assert.ok(slots.every(slot => slot.life === 0));
    controller.update(.1); controller.animateEvents([{ type: 'combo', count: 10, x: 0, y: 0 }]);
    assert.equal(controller.comboLabel, label); assert.equal(controller.scoreFloats.slots, slots);
    assert.equal(label.spriteFrame, null); assert.equal(controller.comboLife, 0);
  }
});

test('hide and show clear old English while preserving the existing reconnect sync', () => {
  const { controller, connections, syncs } = visualFixture();
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'cool' }]); controller.onHide();
  assert.equal(controller.comboLife, 0); assert.equal(controller.comboLabel.spriteFrame, null);
  controller.animateEvents([{ type: 'combo_prompt', count: 5, effectType: 'sweet' }]); controller.onShow();
  assert.equal(controller.comboLife, 0); assert.equal(controller.comboLabel.spriteFrame, null);
  assert.deepEqual(connections, [false]); assert.equal(syncs(), 1);
});

test('score floats stay within sixteen preallocated slots and reuse full pools round robin', () => {
  assert.equal(SCORE_FLOAT_SECONDS, .65); assert.equal(SCORE_FLOAT_CAPACITY, 16);
  const pool = new ScoreFloatPool(), slots = pool.slots, objects = [...slots];
  assert.equal(slots.length, 16);
  for (let index = 0; index < 16; index++) {
    assert.equal(pool.spawn(index, index + 1, index % 11, index * 3), index);
    assert.equal(slots[index].life, .65);
  }
  for (let index = 0; index < 36; index++) {
    const reused = pool.spawn(100 + index, 200, 2, 99);
    assert.equal(reused, index % 16);
    assert.equal(slots[reused].x, 100 + index);
    assert.equal(slots[reused].points, 99);
  }
  assert.equal(pool.slots, slots);
  assert.equal(pool.slots.length, 16);
  assert.ok(pool.slots.every((slot, index) => slot === objects[index]));
});

test('free slots take priority, invalid deltas do not expire them, and clear preserves reusable objects', () => {
  const pool = new ScoreFloatPool(2), objects = [...pool.slots];
  pool.spawn(1, 2, 3, 4);
  pool.advance(.4);
  pool.spawn(5, 6, 7, 8);
  pool.advance(.3);
  assert.equal(pool.slots[0].life, 0);
  assert.ok(pool.slots[1].life > 0);
  assert.equal(pool.spawn(9, 10, 1, 2), 0);
  const state = structuredClone(pool.slots);
  for (const dt of [NaN, Infinity, -Infinity, -1, '0.1', 0, -0]) pool.advance(dt);
  assert.deepEqual(pool.slots, state);
  pool.advance(10);
  assert.ok(pool.slots.every(slot => slot.life === 0));
  pool.spawn(3, 4, 2, 5);
  pool.clear();
  assert.ok(pool.slots.every((slot, index) => slot === objects[index]));
  assert.deepEqual(pool.slots, [{ x: 0, y: 0, level: 0, points: 0, life: 0 }, { x: 0, y: 0, level: 0, points: 0, life: 0 }]);
  assert.equal(pool.spawn(7, 8, 1, 9), 0);
});

test('a free slot is used even when the round-robin cursor points at a live slot', () => {
  const pool = new ScoreFloatPool(2);
  pool.spawn(0, 0, 0, 1);
  pool.advance(.2);
  pool.spawn(1, 0, 0, 1);
  assert.equal(pool.spawn(2, 0, 0, 1), 0); // Full-pool cursor now points at 1.
  pool.advance(.4);
  assert.equal(pool.spawn(3, 0, 0, 1), 1); // Full-pool cursor now points at 0.
  pool.advance(.3);
  assert.equal(pool.slots[0].life, 0);
  assert.equal(pool.spawn(4, 0, 0, 1), 0); // Free reuse does not evict slot 1.
  pool.advance(.4);
  assert.ok(pool.slots[0].life > 0);
  assert.equal(pool.slots[1].life, 0);
  assert.equal(pool.spawn(5, 0, 0, 1), 1);
  assert.equal(pool.slots[0].x, 4);
});

test('invalid pool capacities and payloads cannot allocate or poison animation state', () => {
  for (const capacity of [0, -1, 1.5, 17, NaN, Infinity]) assert.throws(() => new ScoreFloatPool(capacity), RangeError);
  const pool = new ScoreFloatPool(), original = structuredClone(pool.slots);
  for (const payload of [[NaN, 0, 0, 1], [0, Infinity, 0, 1], [0, 0, -1, 1],
    [0, 0, 1.5, 1], [0, 0, 1, NaN], [0, 0, 1, 1.5]]) assert.equal(pool.spawn(...payload), -1);
  assert.deepEqual(pool.slots, original);
});

function hammerFixture() {
  const { controller } = gestureFixture(), calls = [];
  const graphics = { clear() {}, circle() {}, stroke() {} };
  Object.assign(controller, { pendingHammer: null, targetId: 7, targetOutline: graphics, hammerSmoke: graphics,
    hammerVisual: { angle:0,lift:0,smoke:0,visible:false }, hammerOpacity:{opacity:0},
    hammerArt: {setPosition:(x,y)=>calls.push({x,y})}, color: hex=>hex, circle() {} });
  controller.fruitNodes.set(7,{x:10,y:20,scale:1});controller.simulation.fruits=[{id:7,level:2}];
  controller.simulation.visualFruitId=()=>7;return {controller,calls};
}
test('local target highlight immediately places the hammer above the chosen bright fruit',()=>{
 const {controller,calls}=hammerFixture();controller.removeSelection.begin(true);controller.renderRemoval();
 assert.equal(controller.hammerOpacity.opacity,255);assert.equal(calls.length,1);assert.ok(calls[0].y>20);assert.equal(controller.hammerArt.angle,-22);
 assert.equal(controller.pendingHammer,null);assert.equal(controller.simulation.removeRemaining,3);
});
test('restored authority pending hammer resumes at displayed ticks and a target-change cancellation removes it',()=>{
 const {controller,calls}=hammerFixture();controller.simulation.pendingRemoval={id:42,operationId:'hammer-1',startedTick:100,impactTick:148};
 controller.simulation.displayedTick=130;controller.renderRemoval();assert.equal(controller.hammerOpacity.opacity,255);
 assert.equal(controller.pendingHammer.id,7);assert.equal(controller.pendingHammer.startedTick,100);assert.ok(controller.hammerArt.angle<0);
 controller.animateEvents([{type:'remove_cancel',id:7,operationId:'hammer-1',reason:'target_changed'}]);controller.simulation.pendingRemoval=null;
 controller.renderRemoval();assert.equal(controller.pendingHammer,null);assert.equal(controller.hammerOpacity.opacity,0);assert.equal(controller.toolHint,'目标已变化，请重新选择');
});
test('impact events preserve the authority collision normal instead of forcing vertical squash',()=>{
 const {controller}=hammerFixture(),fruit=controller.fruitNodes.get(7);controller.simulation.time=2;
 controller.animateEvents([{type:'impact',id:7,nx:1,ny:0,strength:.7}]);assert.equal(fruit.normalX,1);assert.equal(fruit.normalY,0);assert.equal(fruit.impactAt,2);assert.equal(fruit.impactStrength,.7);
});

test('retiring a fruit wrapper releases its real art registration exactly once and preserves other visuals',()=>{
 const {controller}=gestureFixture(),art={},survivor={},preview={};let destroyed=0;
 controller.fruitArt=new Map([[art,{level:1}],[survivor,{level:2}],[preview,{level:3}]]);
 controller.fruitNodes.set(7,{art,node:{destroy(){destroyed++}}});controller.fruitNodes.set(8,{art:survivor,node:{destroy(){destroyed++}}});
 controller.releaseFruitVisual(7);controller.releaseFruitVisual(7);assert.equal(destroyed,1);assert.equal(controller.fruitNodes.has(7),false);
 assert.equal(controller.fruitArt.has(art),false);assert.equal(controller.fruitArt.has(survivor),true);assert.equal(controller.fruitArt.has(preview),true);
 controller.releaseFruitVisual(8);assert.equal(destroyed,2);assert.equal(controller.fruitNodes.size,0);assert.equal(controller.fruitArt.size,1);
});

test('each new praise tier immediately owns its smaller size and a fresh entrance scale',()=>{
 const {controller}=visualFixture();controller.comboLabel.node.setScale(1.18,1.18);controller.comboOpacity.opacity=255;
 for(const [effect,width]of [['fantastic',310],['cool',300],['sweet',304],['delicious',308]]){
  controller.animateEvents([{type:'combo_prompt',effectType:effect,count:8}]);
  assert.equal(controller.comboTransform.width,width);assert.equal(controller.comboTransform.height,width/3);
  assert.equal(controller.comboLabel.node.xScale,.72);assert.equal(controller.comboFrame.scale,.72);assert.equal(controller.comboOpacity.opacity,0);
  assert.equal(controller.comboLife,COMBO_PROMPT_SECONDS);
 }
});

test('platform-room single waits for explicit host start and mode controls require the host',()=>{
 const {controller:c}=entryFixture('waiting');let rendered;
 c.network.config.platform={};c.network.config.nickname='me';c.network.room.mode='single';
 c.network.error='';c.network.status='已联网';c.resourceProgress=1;
 c.entryScreen.update=value=>rendered=value;
 GestureController.prototype.updateEntryScreen.call(c);
 assert.equal(rendered.mode,'single');assert.equal(rendered.primaryLabel,'开始');assert.equal(rendered.primaryEnabled,true);assert.equal(rendered.canSelectMode,true);
 c.network.room.mode='';GestureController.prototype.updateEntryScreen.call(c);assert.equal(rendered.primaryEnabled,false);assert.equal(rendered.primaryLabel,'准备');
 c.network.room.mode='single';c.network.config.userId='spectator';GestureController.prototype.updateEntryScreen.call(c);
 assert.equal(rendered.primaryEnabled,false);assert.equal(rendered.canSelectMode,false);
 c.network.room.mode='multiplayer';GestureController.prototype.updateEntryScreen.call(c);assert.equal(rendered.primaryEnabled,true);assert.equal(rendered.primaryLabel,'加入游戏');
});

test('a platform-room spectator explicitly claims an abandoned finished room instead of leaving to a local lobby',()=>{
 const {controller:c,sent,calls}=entryFixture('over');
 c.network.config.platform={};c.network.membershipLost=true;c.network.room.host='';
 GestureController.prototype.newRound.call(c);assert.deepEqual(sent,[{kind:'join',args:undefined}]);
 sent.length=0;c.network.room.host='another-player';GestureController.prototype.newRound.call(c);
 assert.deepEqual(sent,[]);assert.deepEqual(calls.at(-1),['modal','none']);
});
test('closing before the host resets the match presents every seat unready and never changes authority',()=>{
 const {controller:c}=entryFixture('waiting');let rendered;
 Object.assign(c.network.room,{phase:'finished',mode:'multiplayer',host:'host',players:[{id:'host',name:'host',ready:true,left:false},{id:'me',name:'me',ready:true,left:false}]});
 c.network.config.platform={};c.network.config.nickname='me';c.entryScreen.update=value=>rendered=value;
 GestureController.prototype.updateEntryScreen.call(c);
 assert.equal(rendered.primaryLabel,'准备');assert.equal(rendered.primaryEnabled,false);assert.ok(rendered.players.every(p=>!p.ready));
 assert.ok(c.network.room.players.every(p=>p.ready),'last-match server state is not locally edited');
 c.network.room.phase='waiting';c.network.room.matchId='next';c.network.room.players.forEach(p=>p.ready=false);
 GestureController.prototype.updateEntryScreen.call(c);assert.equal(rendered.primaryEnabled,true);assert.equal(rendered.primaryLabel,'准备');
 c.network.room.players[1].ready=true;GestureController.prototype.updateEntryScreen.call(c);assert.equal(rendered.primaryLabel,'取消准备');
});

for (const action of footerApi.MENU_ACTIONS) test(`more menu ${action.id} uses its rendered target`, () => {
 const {controller:c,calls}=entryFixture('pause');let sound=true,music=true;
 c.host={readSoundEnabled:()=>sound,writeSoundEnabled:value=>{sound=value;},readMusicEnabled:()=>music,writeMusicEnabled:value=>{music=value;}};
 const point={x:action.x,y:action.y};c.begin(point,33);c.end(point,33);
 if(action.id==='sound')assert.equal(sound,false);
 else if(action.id==='music')assert.equal(music,false);
 else assert.deepEqual(calls.at(-1),['modal',action.id==='rules'?'rules':'pause']);
});


test('finished public standings open once for spectators without a private board, but never on a personal finish', () => {
 const {controller:c,calls}=entryFixture('none');c.network.config.platform={};c.network.self=null;
 c.network.membershipLost=true;c.network.room.phase='playing';c.shownResultMatch='';
 GestureController.prototype.showFinishedResult.call(c);assert.equal(calls.some(x=>Array.isArray(x)&&x[1]==='over'),false);
 c.network.room.phase='finished';GestureController.prototype.showFinishedResult.call(c);
 assert.deepEqual(calls.at(-1),['modal','over']);const count=calls.length;
 GestureController.prototype.showFinishedResult.call(c);assert.equal(calls.length,count,'state refresh does not reopen a dismissed result');
});

test('round result buttons belong only to the current game host', () => {
 for(const user of ['me','viewer','another-player']) {
  const {controller:c,calls}=entryFixture('over');c.network.room.host='me';c.network.config.userId=user;
  const point={x:145,y:presentation.resultPanelLayout(c.network.room.players.length,user==='me').buttonY};c.begin(point,90);c.end(point,90);
  assert.equal(calls.includes('round'),user==='me');
 }
});
test('the last participant receives final standings even when their local prediction is behind or already watching',()=>{
 const {controller:c,calls}=entryFixture('none');c.appearanceReady=true;c.shownResultMatch='';c.network.config.platform={};
 c.network.room.phase='finished';c.network.self={status:'playing'};c.simulation.phase='playing';c.simulation.isCaughtUp=false;
 c.network.watch={targetUserId:'other',subscriptionId:'watch',board:null};
 GestureController.prototype.showFinishedResult.call(c);assert.deepEqual(calls.at(-1),['modal','over']);
 c.modal='waiting';GestureController.prototype.showFinishedResult.call(c);assert.equal(c.modal,'waiting','a dismissed final result remains dismissed');
});
for(const role of ['participant','spectator'])test(`an early personal finish notifies the ${role} once and final standings take priority`,()=>{
 const {controller:c,calls}=entryFixture('none');Object.assign(c.network.room,{phase:'playing',mode:'multiplayer',players:[{id:'me',status:'finished',score:99,left:false},{id:'other',status:'playing',score:10,left:false}]});
 if(role==='spectator'){c.network.config.userId='viewer';c.network.watch={targetUserId:'me'}}
 GestureController.prototype.showPlayerResult.call(c);assert.deepEqual(calls.at(-1),['modal','player-over']);assert.equal(c.endedPlayerId,'me');
 const count=calls.length;GestureController.prototype.showPlayerResult.call(c);assert.equal(calls.length,count);
 c.network.room.phase='finished';c.shownResultMatch='';GestureController.prototype.showFinishedResult.call(c);
 assert.deepEqual(calls.at(-1),['modal','over']);GestureController.prototype.showPlayerResult.call(c);assert.equal(c.modal,'over');
});
test('early-finish continuation selects an active player and outside taps do not dismiss it',()=>{
 const {controller:c,calls}=entryFixture('player-over');c.network.room.players=[{id:'me',status:'finished'},{id:'other',status:'playing',left:false}];
 const selected=[];c.selectWatchPlayer=id=>selected.push(id);
 c.begin({x:320,y:0},60);c.end({x:320,y:0},60);assert.equal(c.modal,'player-over');
 c.begin({x:0,y:-128},61);c.end({x:0,y:-128},61);assert.equal(c.modal,'none');assert.deepEqual(selected,['other']);
});
test('entry and menu leave gestures cannot submit for a spectator even if an old UI target was enabled',()=>{
 const {controller:c,sent,tabs}=entryFixture('waiting');c.network.membershipLost=true;c.network.room.players=[];
 tabs.targets.push({action:'secondary',x:-145,y:-350,width:260,height:66,enabled:true});
 c.begin({x:-145,y:-350},80);c.end({x:-145,y:-350},80);assert.deepEqual(sent,[]);
 c.modal='pause';c.begin({x:0,y:-213},81);c.end({x:0,y:-213},81);assert.deepEqual(sent,[]);assert.equal(c.modal,'pause');
});
test('bottom scores use public committed values while the local prediction score is behind',()=>{
 const {controller:c}=gestureFixture();const scores={};
 c.network.config.userId='me';c.network.room.players=[{id:'me',name:'me',score:1357,avatarUrl:''},{id:'other',name:'other',score:2800,avatarUrl:''}];
 c.simulation.score=0;c.scoreboardKey='';c.scoreboardWidth=350;c.updateScoreboardInput=()=>{};c.updatePortrait=()=>{};
 c.scoreboard={getComponent(){return {content:{getComponent(){return {setContentSize(){}}}}}}};
 c.scoreEntries=new Map(c.network.room.players.map((p,index)=>[p.id,{text:p.name,mine:p.id==='me',x:46+index*92,index,selected:p.id==='me',label:{},number:{set string(value){scores[p.id]=value},get string(){return scores[p.id]}},root:{setPosition(){}}}]));
 GestureController.prototype.updateScoreboard.call(c);assert.deepEqual(scores,{me:'1357',other:'2800'});
});


test('covered player portraits cannot swallow entry buttons or dismiss any modal',()=>{
 for(const modal of ['loading','lobby','waiting','pause','rules','over','none']){
  const {controller:c,calls}=entryFixture(modal);let watches=0;
  c.network.watchPlayer=()=>{watches++;return true;};
  GestureController.prototype.selectWatchPlayer.call(c,'owner');
  assert.equal(watches,modal==='none'?1:0,modal);
  assert.equal(calls.some(x=>Array.isArray(x)&&x[0]==='modal'),modal==='none',modal);
 }
});

test('an expired confirmed cooldown permits a manual drop even before the false snapshot flag refreshes',()=>{
 const {controller:c,sent}=gestureFixture(),point={x:0,y:0};
 c.network.self.canDrop=false;c.simulation.canDrop=true;
 c.begin(point,81);c.end(point,81);assert.equal(sent.length,1);assert.equal(sent[0].kind,'drop');
});
