#!/usr/bin/env node
// Check the actual Creator output, including its transformed BitmapNumber.
// This is an artifact integrity gate; GPU interaction and devices remain separate checks.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const crypto = require('node:crypto');
const MAIN_SCENE = '9a286e38-2238-4f04-9f70-694a645d3358';
const NUMBER_CASES = ['0', '3', '20', '3082', '+2', '+128', '9007199254740991'];
const AUDIO_NAMES = ['bgm','button','drop','merge','win','finish','shake','hammer','praise_cool','praise_sweet','praise_delicious','praise_fantastic'];

function inspectBundle(bundle, filename) {
  const parsed = ts.createSourceFile(filename, bundle, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  assert.equal(parsed.parseDiagnostics.length, 0, 'Invalid Creator JavaScript');
  let numberCode, controlsCode, animateCode, motionCode, powerupCode, sharedMotionTiming = false, clipTop = -Infinity, fixedHUD = false, hudAboveBoard = false;
  const comboHelpers = {}, controlConstants = {};
  const iteratorHelpers = [];
  let looseString = false, looseMap = false, mapMaterialized = false;
  const identities = new Set();
  let playerCode, hasPrediction = false;
  const isValues = node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'values' && ts.isPropertyAccessExpression(node.expression.expression) &&
    node.expression.expression.name.text === 'impactCandidates';
  function visit(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(value =>
      ts.isIdentifier(value.name) && value.name.text === '__values')) iteratorHelpers.push(node.getText(parsed));
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'boardMotionFrame') motionCode = node.getText(parsed);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'boardMotionFrame' && node.arguments.length === 4 && ts.isIdentifier(node.arguments[3]) && node.arguments[3].text === 'POWERUPS') sharedMotionTiming = true;
    if (ts.isClassDeclaration(node) && node.name?.text === 'BitmapNumber') numberCode = node.getText(parsed);
    if (ts.isClassDeclaration(node) && node.name?.text === 'PowerupControls') controlsCode = node.getText(parsed);
    if (ts.isClassDeclaration(node) && node.name?.text === 'PlayerBoard') playerCode = node.getText(parsed);
    if (ts.isClassDeclaration(node) && node.name?.text === 'PlayerPrediction') hasPrediction = true;
    if (ts.isFunctionDeclaration(node) && ['comboPromptLayout', 'comboPromptDisplayScale', 'comboText'].includes(node.name?.text)) comboHelpers[node.name.text] = node.getText(parsed);
    if (ts.isMethodDeclaration(node) && node.name?.getText(parsed) === 'animateEvents') animateCode = `function animateEvents(${node.parameters.map(parameter => parameter.getText(parsed)).join(',')}) ${node.body.getText(parsed)}`;
    if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'animateEvents' && ts.isFunctionExpression(node.right)) animateCode = node.right.getText(parsed);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === 'POWERUPS' && node.initializer && ts.isVariableStatement(node.parent.parent)) powerupCode = node.parent.parent.getText(parsed);
      if (['SHAKE_X','REMOVE_X','ROW_Y','RADIUS'].includes(node.name.text) && node.initializer) controlConstants[node.name.text] = node.initializer.getText(parsed);
      if (node.name.text === 'BitmapNumber' && node.initializer && ts.isVariableStatement(node.parent.parent))
        numberCode = node.parent.parent.getText(parsed); // Babel ES5 function/IIFE export.
      if (node.name.text === 'PowerupControls' && node.initializer && ts.isVariableStatement(node.parent.parent)) controlsCode = node.parent.parent.getText(parsed);
      if (node.name.text === 'PlayerBoard' && node.initializer && ts.isVariableStatement(node.parent.parent)) playerCode = node.parent.parent.getText(parsed);
      if (node.name.text === 'PlayerPrediction') hasPrediction = true;
      if (node.name.text === 'clipTop' && node.initializer && ts.isNumericLiteral(node.initializer)) clipTop = Math.max(clipTop, Number(node.initializer.text));
      if (node.name.text === 'CORE_ID' && node.initializer) {
        const initializer = node.initializer;
        const values = ts.isCallExpression(initializer) ? initializer.arguments : [initializer];
        for (const value of values) if (ts.isStringLiteral(value) && /^[a-f0-9]{64}$/.test(value.text)) identities.add(value.text);
      }
    }
    if (ts.isStringLiteral(node) && node.text === 'CompactHUD') fixedHUD = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (callee.name.text === 'concat') for (const argument of node.arguments) {
        if (ts.isIdentifier(argument) && argument.text === 'text') looseString = true;
        if (isValues(argument)) looseMap = true;
      }
      if (callee.name.text === 'from' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Array' &&
        node.arguments.some(isValues)) mapMaterialized = true;
      if (callee.name.text === 'setSiblingIndex' && ts.isPropertyAccessExpression(callee.expression) &&
        callee.expression.name.text === 'headerRoot') hudAboveBoard = true;
    }
    if (ts.isSpreadElement(node) && isValues(node.expression)) looseMap = true;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(numberCode, 'Creator artifact has no BitmapNumber implementation');
  assert.equal(looseString, false, 'Creator artifact still contains concat(text)');
  assert.equal(looseMap, false, 'Creator artifact contains loose impact Map.values spread');
  const explicitIteration = /for\s*\([^)]*\bof\s+this\.impactCandidates\.values\(\)\s*\)/.test(bundle) ||
    /\b(?:_createForOfIteratorHelper\w*|__values)\(this\.impactCandidates\.values\(\)\)/.test(bundle);
  assert.ok(mapMaterialized || explicitIteration, 'Impact Map.values must be materialized or explicitly iterated');
  assert.ok(clipTop >= 640, 'Creator artifact clipTop truncates the open box');
  assert.ok(fixedHUD && hudAboveBoard, 'Creator artifact is missing the fixed HUD ordering');
  assert.ok(controlsCode && animateCode && Object.keys(comboHelpers).length === 3, 'Creator artifact has no current powerup presentation implementation');
  assert.ok(motionCode && powerupCode && sharedMotionTiming, 'Creator shake must use shared POWERUPS timing');
  assert.ok(playerCode && /submitDrop/.test(playerCode), 'Creator artifact is missing authority-only PlayerBoard');
  assert.equal(hasPrediction, false, 'Creator artifact still contains the retired player predictor');
  assert.equal(/\.\s*(?:step|restore)\s*\(|new\s+WatermelonSimulation/.test(playerCode), false, 'PlayerBoard must not run local physics or restore checkpoints');
  return { numberCode, controlsCode, animateCode, comboHelpers, controlConstants, motionCode, powerupCode, identities, clipTop, iteratorHelpers };
}

function checkPresentation(inspected, filename) {
  const { numberCode, controlsCode, animateCode, comboHelpers, controlConstants, motionCode, powerupCode, iteratorHelpers } = inspected;
  const constantCode = Object.keys(controlConstants).map(name => `const ${name} = ${controlConstants[name]};`).join("\n");
  class UITransform { setContentSize(width, height) { this.width = width; this.height = height; } }
  class Sprite { static SizeMode = { CUSTOM: 0 }; }
  class Graphics { clear() {} circle() {} fill() {} stroke() {} }
  class UIOpacity { constructor() { this.opacity = 255; } }
  class Color { static fromHEX(color, hex) { color.hex = hex; } }
  class Node {
    static EventType = { ACTIVE_IN_HIERARCHY_CHANGED: 'active' };
    constructor(name) { this.name = name; this.children = []; this.components = new Map(); this.active = true; this.x = 0; this.y = 0; }
    get activeInHierarchy() { return this.active && (!this.parent || this.parent.activeInHierarchy); }
    on() {}
    getComponent(Type) { return this.components.get(Type); }
    setParent(parent) { this.parent = parent; parent.children.push(this); }
    addComponent(Type) { const component = new Type(); component.node = this; this.components.set(Type, component); return component; }
    setPosition(x, y) { this.x = x; this.y = y; }
    setScale() {}
  }
  // Execute only the compiled number class, never a game's module startup.
  // A timeout bounds a broken generated constructor as well as the cases.
  const presentationReport = {};
  vm.runInNewContext(`${iteratorHelpers.join("\n")}\n${powerupCode}\n${motionCode}\n${constantCode}\n${numberCode}\n${controlsCode}\n${Object.values(comboHelpers).join("\n")}\nconst number = new BitmapNumber(new Node(), 49);
    number.setArt({frame: char => /^[0-9+]$/.test(char) ? char : null});
    for (const text of numberCases) {
      number.setText(text);
      const active = number.glyphs.filter(glyph => glyph.node.active);
      gateAssert.equal(active.length, text.length, 'numeric glyph count for ' + text);
      gateAssert.equal(active.map(glyph => glyph.spriteFrame).join(''), text, 'numeric glyph atlas lookup for ' + text);
    }
    const controls = new PowerupControls(new Node('Root'));
    controls.setArt({frame: name => name});
    for (let remaining = 0; remaining <= 3; remaining++) {
      controls.update({visible:true, enabled:true, selecting:false, busy:false, shaking:false, shakeRemaining:remaining, removeRemaining:remaining});
      for (const name of ['PowerupShake','PowerupRemove']) {
        const button = controls.root.children.find(node => node.name === name);
        const icon = button.children.find(node => node.name === 'ToolSticker');
        const badge = button.children.find(node => node.name === 'UseCountBadge');
        gateAssert.ok(badge && button.children.indexOf(badge) > button.children.indexOf(icon), 'badge must draw after icon');
        gateAssert.ok(badge.getComponent(Graphics), 'badge needs its own gold background');
        const digits = badge.children[0].children.filter(node => node.active);
        gateAssert.equal(digits.length,1);gateAssert.equal(digits[0].getComponent(Sprite).spriteFrame,String(remaining));
        const radius = badge.getComponent(UITransform).width / 2;
        const edge = {x:button.x + badge.x + radius / Math.SQRT2,y:button.y + badge.y - radius / Math.SQRT2};
        gateAssert.equal(controls.action(edge,edge), remaining ? name === 'PowerupShake' ? 'shake' : 'remove' : null, 'badge must remain inside tool hit area');
      }
    }
    const onEvents = (${animateCode});
    const game = {comboLayout:{}, comboFrame:{}, comboLife:0, comboOpacity:{opacity:255},play(cue){this.playedCue=cue},
      comboLabel:{spriteFrame:null,node:{setScale(x,y){this.sx=x;this.sy=y},setPosition(){}}},
      comboTransform:{setContentSize(width,height){this.width=width;this.height=height}},uiArt:{frame:name=>name}};
    for (const [effect,width] of [['cool',300],['sweet',304],['delicious',308],['fantastic',310]]) {
      onEvents.call(game,[{type:'combo_prompt',effectType:effect,count:8}]);
      gateAssert.equal(game.playedCue,'praise_'+effect,'compiled praise sound must match the displayed word');
      gateAssert.equal(game.comboTransform.width,width,'praise tier width');
      gateAssert.equal(game.comboLabel.node.sx,.72,'new praise must reset its entrance scale');
      gateAssert.equal(game.comboOpacity.opacity,0);gateAssert.equal(game.comboLife,1.4);
      const peak = comboPromptDisplayScale(1.18,game.comboLayout.maxScale);
      gateAssert.ok(width * peak <= 584 * .55 + 1e-9,'praise pop exceeds 55% of box');
    }
    const motion = {x:0,y:0,angle:0},period = 4 * POWERUPS.shakeDirectionTicks;
    const cycles = POWERUPS.shakeActiveTicks / period;
    for(let cycle=0;cycle<cycles;cycle++) {
      boardMotionFrame(POWERUPS.shakeTicks,POWERUPS.shakeLiftTicks+cycle*period+POWERUPS.shakeDirectionTicks,motion,POWERUPS);
      gateAssert.ok(Math.abs(motion.x-18)<1e-9 && Math.abs(motion.angle+3)<1e-9,'shake display period differs from core');
    }
    let mouth=0,floor=0;
    for(let tick=0;tick<=POWERUPS.shakeTicks;tick+=.25) {
      boardMotionFrame(POWERUPS.shakeTicks,tick,motion,POWERUPS);const angle=motion.angle*Math.PI/180;
      mouth=Math.max(mouth,Math.abs(motion.x-240*Math.sin(angle)));floor=Math.max(floor,Math.abs(motion.x+380*Math.sin(angle)));
    }
    gateAssert.ok(mouth>=30 && floor<2,'shake mouth motion is cancelled by tilt');
    presentationReport.shakeCycles=cycles;presentationReport.shakeDirectionTicks=POWERUPS.shakeDirectionTicks;
    presentationReport.shakeMouthMaxDx=mouth;presentationReport.shakeFloorMaxDx=floor;
    `, { exports: (_name, value) => value, Node, Layers: { Enum: { UI_2D: 1 } }, UITransform, Sprite, Graphics, Color, UIOpacity,
    _extends: Object.assign, __assign: Object.assign,
    _createForOfIteratorHelperLoose: iterable => { const iterator = iterable[Symbol.iterator](); return () => iterator.next(); }, WORLD:{width:584}, COMBO_PROMPT_SECONDS:1.4,
    presentationReport, scorePulseScale: () => 1, numberCases: NUMBER_CASES, gateAssert: assert }, { timeout: 1500, filename });
  return presentationReport;
}

function verifyPowerupBundle({ platform, buildRoot, identityPath = path.resolve(__dirname, '../assets/scripts/network/CoreIdentity.ts') }) {
  assert.ok(['web', 'android', 'bundle'].includes(platform), 'Expected platform web, android or bundle');
  assert.ok(buildRoot, 'Missing build root');
  const independent = platform === 'bundle';
  const root = path.resolve(buildRoot), configName = platform === 'web' ? 'config.json' : 'cc.config.json';
  const main = JSON.parse(fs.readFileSync(path.join(root, independent ? '' : 'assets/main', configName), 'utf8'));
  const compressed = uuid => uuid.slice(0, 2) + Buffer.from(uuid.replace(/-/g, '').slice(2), 'hex').toString('base64');
  const uuidValue = value => typeof value === 'number' ? main.uuids[value] : value;
  assert.ok(main.scenes && Object.values(main.scenes).some(value => [MAIN_SCENE, compressed(MAIN_SCENE)].includes(uuidValue(value))), 'Creator artifact has no configured main scene');
  if (independent) { assert.equal(main.name, 'watermelon'); assert.deepEqual(main.deps, [], 'Independent Bundle must not depend on main/resources'); }
  const resourcesRoot = independent ? root : path.join(root, 'assets/resources');
  const resources = JSON.parse(fs.readFileSync(path.join(resourcesRoot, configName), 'utf8'));
  const atlasKey = Object.keys(resources.paths || {}).find(uuid => {
    const entry = resources.paths[uuid], type = typeof entry[1] === 'number' ? resources.types[entry[1]] : entry[1];
    return entry[0] === (independent ? 'resources/ui/powerup-atlas' : 'ui/powerup-atlas') && type === 'cc.ImageAsset';
  });
  let atlasUuid = atlasKey;
  if (independent) {
    atlasUuid = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../assets/resources/ui/powerup-atlas.png.meta'))).uuid;
    const configured = resources.uuids?.[Number(atlasKey)] ?? atlasKey;
    assert.ok([atlasUuid, compressed(atlasUuid)].includes(configured), 'Bundle atlas binding differs from source UUID');
  }
  assert.ok(atlasUuid && /^[a-f0-9-]{36}$/.test(atlasUuid), 'Creator resources have no image atlas entry');
  const native = path.join(resourcesRoot, 'native', atlasUuid.slice(0, 2));
  assert.ok(fs.existsSync(native), 'Creator resources have no atlas PNG data');
  const atlas = fs.readdirSync(native).find(name => name.startsWith(atlasUuid + '.') && name.endsWith('.png'));
  assert.ok(atlas, 'Creator resources have no atlas PNG');
  const png = fs.readFileSync(path.join(native, atlas));
  assert.ok(png.length >= 24 && png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    png.readUInt32BE(16) === 1024 && png.readUInt32BE(20) === 1024, 'Creator atlas must be a 1024px PNG');
  for (const name of AUDIO_NAMES) {
    const source = path.resolve(__dirname, '../assets/resources/audio', name+'.wav');
    const id = JSON.parse(fs.readFileSync(source+'.meta')).uuid;
    const key = Object.keys(resources.paths || {}).find(key => {
      const entry=resources.paths[key], type=typeof entry[1]==='number'?resources.types[entry[1]]:entry[1];
      return entry[0]===(independent?'resources/audio/':'audio/')+name && type==='cc.AudioClip';
    });
    assert.ok(key!==undefined, 'Creator audio binding missing: '+name);
    assert.ok([id,compressed(id)].includes(resources.uuids?.[Number(key)]??key), 'Creator audio UUID differs: '+name);
    const folder=path.join(resourcesRoot,'native',id.slice(0,2));
    const filename=fs.existsSync(folder)&&fs.readdirSync(folder).find(file=>file.startsWith(id+'.')&&file.endsWith('.wav'));
    assert.ok(filename,'Creator audio WAV missing: '+name);
    const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(hash(path.join(folder,filename)),hash(source),'Creator audio bytes differ: '+name);
  }
  const expected = fs.readFileSync(identityPath, 'utf8').match(/CORE_ID\s*=\s*["']([a-f0-9]{64})["']/)?.[1];
  assert.ok(expected, 'Missing source CORE_ID');
  const bundlePath = path.join(root, independent ? 'index.js' : 'assets/main/index.js'), bundle = fs.readFileSync(bundlePath, 'utf8');
  const inspected = inspectBundle(bundle, bundlePath);
  assert.equal(inspected.identities.size, 1, 'Creator artifact must declare one CORE_ID');
  assert.ok(inspected.identities.has(expected), 'Creator artifact CORE_ID differs from current source');
  const presentationReport = checkPresentation(inspected, bundlePath);
  return { platform, bundle: bundlePath, coreId: expected, ...presentationReport, numberCases: NUMBER_CASES.length, audioAssets:AUDIO_NAMES.length,
    clipTop: inspected.clipTop, fixedHUD: true, playerPresentation:'authority-interpolation-v1', comboWidths:[300,304,308,310], badgeValues:[0,1,2,3], impactMapMaterialized: true, atlas: path.join(native, atlas) };
}
module.exports = { verifyPowerupBundle };
if (require.main === module) {
  try {
    const [platform, buildRoot, identityPath, ...extra] = process.argv.slice(2);
    assert.ok(platform && buildRoot && extra.length === 0, 'Usage: verify-powerup-bundle.cjs <web|android> <build-root> [CoreIdentity.ts]');
    console.log(JSON.stringify(verifyPowerupBundle({ platform, buildRoot, identityPath })));
  } catch (error) { console.error(`Watermelon artifact gate failed: ${error.message}`); process.exitCode = 1; }
}
