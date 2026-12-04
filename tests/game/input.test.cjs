// Exercises the real Cocos component handlers against the actual TS core.
// Cocos rendering and DOM are test doubles: this does not claim browser E2E.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const SIMULATION_ID = JSON.parse(fs.readFileSync(path.join(root, 'core/simulation-id.json'), 'utf8')).simulationId;
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Events {
    handlers = new Map();
    on(name, fn, target) { const list = this.handlers.get(name) || []; list.push([fn, target]); this.handlers.set(name, list); }
    off(name, fn) { this.handlers.set(name, (this.handlers.get(name) || []).filter(([f]) => f !== fn)); }
    emit(name, event) { for (const [fn, target] of this.handlers.get(name) || []) fn.call(target, event); }
    addEventListener(name, fn) { this.on(name, fn); }
    removeEventListener(name, fn) { this.off(name, fn); }
}
class Color { fromHEX() { return this; } }
class UITransform { contentSize = { width: 390, height: 844 }; setAnchorPoint() {} setContentSize(width,height) { this.contentSize={width,height}; } convertToNodeSpaceAR(p) { return p; } convertToWorldSpaceAR(p) { return p; } }
class Label { static Overflow={SHRINK:2}; }
class Sprite { static SizeMode={CUSTOM:2}; spriteFrame=null; }
class Mask { static Type={GRAPHICS_RECT:0}; }
class SpriteFrame { refs=0; addRef(){this.refs++;} decRef(){this.refs--;} }
class Graphics {
    strokes = 0;
    clear() { this.strokes = 0; } moveTo() {} lineTo() {} circle() {} arc() {} ellipse() {} rect() {} roundRect() {} fill() {}
    stroke() { this.strokes++; }
}
class Node extends Events {
    static EventType = { SIZE_CHANGED: 'resize' };
    components = new Map(); children=[]; active=true;
    constructor(name='') { super(); this.name=name; }
    addChild(child) { child.parent=this; this.children.push(child); }
    setPosition() {} setScale() {} setSiblingIndex() {} destroy(){this.active=false;}
    addComponent(T) { const c = new T(); c.node = this; if(T===Label)this.components.set(UITransform,new UITransform()); this.components.set(T, c); return c; }
    getComponent(T) { return this.components.get(T); }
}
class Canvas { cameraComponent = { camera: { width: 390, height: 844 }, worldToScreen: p => p, screenToWorld: p => p }; }
class Component {
    node = new Node(); isValid = true;
    constructor() { this.node.addComponent(UITransform); this.node.addComponent(Canvas); }
    unschedule() {} scheduleOnce(fn) { fn.call(this); }
}
const input = new Events(), game = new Events(), view = new Events();
view.setDesignResolutionSize = () => {};
view.getDesignResolutionSize = () => ({width:390,height:844});
const names = ['MOUSE_MOVE','TOUCH_START','TOUCH_MOVE','TOUCH_END','TOUCH_CANCEL','KEY_DOWN','KEY_UP'];
const keys = ['ARROW_LEFT','ARROW_RIGHT','ARROW_UP','ARROW_DOWN','SPACE','KEY_R','ENTER','KEY_W','KEY_S','KEY_A','KEY_D','KEY_C','ESCAPE'];
const frames=[];
const cc = { _decorator: { ccclass: () => cls => cls }, Component, Color, Graphics, Label, Mask, Node, Sprite, SpriteFrame,
    UITransform, Canvas, view, input, Input: { EventType: Object.fromEntries(names.map(x=>[x,x])) },
    KeyCode: Object.fromEntries(keys.map(x=>[x,x])), Vec3: class { constructor(x,y,z) { Object.assign(this,{x,y,z}); } },
    game, Game: { EVENT_HIDE:'hide' }, ResolutionPolicy: { SHOW_ALL:1 }, sys: {isNative:false},
    director:{}, Director:{}, profiler:{hideStats(){}},
    resources:{load(path,type,callback){
        assert.equal(type,SpriteFrame); assert.match(path,/^(ready|table3|hud-balls|placement)\/.+\/spriteFrame$/);
        const frame=new SpriteFrame();frames.push(frame);
        if(path.startsWith('table3/') || path.startsWith('hud-balls/')) setTimeout(()=>callback(null,frame),0);
        else callback(null,frame);
    }} };
const document = { body: {}, baseURI:'http://localhost/game/', activeElement:null };
document.activeElement = document.body;
const canvas = new Events(); canvas.focus = () => { document.activeElement = canvas; }; canvas.setAttribute = () => {};
canvas.style={touchAction:''};canvas.getBoundingClientRect=()=>({left:0,top:0,width:390,height:844});
const captured=new Set();canvas.setPointerCapture=id=>captured.add(id);canvas.hasPointerCapture=id=>captured.has(id);canvas.releasePointerCapture=id=>{captured.delete(id);canvas.emit('lostpointercapture',{pointerId:id});};
document.getElementById = () => canvas;
const window = new Events(); Object.assign(window, {setTimeout, clearTimeout});
let failClock = false, presentationNow = 0;
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
    const compiled = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
    const module = {exports:{}};
    const sandbox = {module,exports:module.exports,console,URL,WebAssembly,AbortController,document,window,setTimeout,clearTimeout,
        get performance(){return failClock ? undefined : {now:()=>presentationNow};}, location:{protocol:'http:'}, fetch:async()=>{throw Error('unexpected Wasm fetch');},
        require:(id)=>id==='cc'?cc:id==='./TableArt'?{drawBall(){},drawTable(){},drawTableBackground(){}}:load(path.posix.normalize(path.posix.join(path.posix.dirname(name), id)))};
    vm.runInNewContext(compiled, sandbox, {filename:name+'.js'});
    return modules[name] = module.exports;
}
const settleLoad = () => new Promise(resolve => setTimeout(resolve, 30));
const pointer = (x,y,id=0) => ({getUILocation:()=>({x,y}),getLocation:()=>({x,y}),getID:()=>id});
const dom=(type,x,y,id=0,source='touch',button=0)=>canvas.emit(type,{pointerId:id,pointerType:source,button,isPrimary:true,clientX:195+x,clientY:422-y,preventDefault(){}});
const emit = (type,e) => {
    const map={TOUCH_START:'pointerdown',TOUCH_MOVE:'pointermove',TOUCH_END:'pointerup',TOUCH_CANCEL:'pointercancel',MOUSE_MOVE:'pointermove'};
    if(map[type]){const p=e.getUILocation();dom(map[type],p.x,p.y,e.getID(),type==='MOUSE_MOVE'?'mouse':'touch');}
    else input.emit(type,e);
};
const key = (type,keyCode) => emit(type,{keyCode});
const component = new (load('EmbeddingProbe').EmbeddingProbe)();
const realUpdate = component.update.bind(component); component.update = dt => { presentationNow += dt * 1000; realUpdate(dt); };
(async()=>{
    component.onLoad(); await settleLoad(); assert.ok(component.core, 'actual TS loaded');
    assert.equal(document.activeElement,canvas,'standalone page receives keyboard focus');
    assert.equal(component.meta[0],0,'wait for both players');
    assert.equal(component.power,0,'new game starts at zero');
    assert.equal(component.readyScene.root.active,true,'waiting is presented by ready scene');
    assert.equal(component.gameplayRoot.active,false,'table and cue are hidden before starting');
    assert.equal(component.gameplayRoot.active,false,'table artwork remains hidden until gameplay');
    assert.equal(component.ink.strokes,0,'cue is not drawn before starting');
    assert.equal(component.readyScene.primary.string,'开始对局');
    assert.ok(frames.length>=2,'ready scene loads its background and crest artwork');
    assert.ok(frames.every(frame=>frame.refs===1),'loaded art is retained while scene is alive');
    const tap=(x,y)=>{emit('TOUCH_START',pointer(x,y));emit('TOUCH_END',pointer(x,y));component.redraw();};
    const tapReady=()=>tap(83,-205);
    const press=k=>{key('KEY_DOWN',k);key('KEY_UP',k);component.redraw();};
    const ready=()=>{press('ENTER');component.redraw();assert.equal(component.meta[0],1);assert.equal(component.backdrop.node.active,true,'reference table draws the active core geometry');};
    const reset=()=>{press('ESCAPE');press('KEY_R');assert.equal(component.panel,'restart');tap(0,-66);assert.equal(component.meta[0],0);ready();};
    ready();
    assert.equal(component.placementHand.node.active,true,'local opening shows glove');
    const cueY=(component.state[1]-1.27)*component.scale+component.tableY;
    emit('TOUCH_START',pointer(0,cueY));
    assert.equal(component.placementHand.node.active,false,'touching cue hides glove immediately');
    assert.equal(component.placementFeedback.active,true,'actual TS opening grab starts presentation feedback');
    emit('TOUCH_CANCEL',pointer(0,cueY));component.redraw();
    assert.equal(component.placementHand.node.active,false,'cancel does not restore glove');
    assert.equal(component.placementFeedback.active,false,'pointer cancellation clears presentation feedback');
    reset();
    assert.equal(component.placementHand.node.active,true,'local new match restores glove');
    emit('TOUCH_START',pointer(0,cueY));game.emit('hide');
    assert.equal(component.placementFeedback.active,false,'background handler clears pulse and pointer ownership');
    component.show();component.redraw();
    assert.equal(component.placementFeedback.active,false,'foreground does not replay pulse');
    reset();
    for(let i=0;i<302;i++)component.update(.1);
    assert.equal(component.meta[0],3,'timeout creates a free-ball opportunity');
    assert.equal(component.placementHand.node.active,true,'timeout free ball shows glove');
    press('ARROW_UP');
    assert.equal(component.placementHand.node.active,false,'keyboard placement dismisses glove');
    for(let i=0;i<302;i++)component.update(.1);
    assert.equal(component.meta[0],3);
    assert.equal(component.placementHand.node.active,true,'next local free-ball opportunity shows glove again');
    reset();
    press('KEY_R');tap(0,-66);
    for(const k of ['ENTER','SPACE']) {press(k);assert.equal(component.meta[0],1);assert.equal(component.shots,0);press('KEY_R');tap(0,-66);}
    key('KEY_DOWN','SPACE');key('KEY_DOWN','SPACE');component.update(.1);key('KEY_UP','SPACE');assert.equal(component.meta[0],1);assert.equal(component.shots,0,'holding start must not also charge or shoot');
    const initialAngle=component.angle;
    emit('MOUSE_MOVE',pointer(60,60));assert.notEqual(component.angle,initialAngle,'mouse hover aims');
    emit('TOUCH_START',pointer(60,60));component.update(.1);emit('TOUCH_MOVE',pointer(80,80));emit('TOUCH_END',pointer(80,80));
    assert.notEqual(component.angle,initialAngle);assert.equal(component.shots,0,'table drag cannot shoot');assert.equal(component.power,0,'table drag cannot charge');
    // A held charge keeps accepting aim changes; the release owns the final direction.
    const beforeButtonTurn=component.angle;emit('TOUCH_START',pointer(-38,-362));press('ARROW_LEFT');component.update(.1);
    emit('MOUSE_MOVE',pointer(-80,80));assert.notEqual(component.angle,beforeButtonTurn);
    const heldPower=component.power;emit('TOUCH_MOVE',pointer(-38,-290));component.update(.1);assert.equal(component.power,heldPower,'cancel area pauses charging');
    emit('TOUCH_END',pointer(-38,-290));assert.equal(component.shots,0);assert.equal(component.power,heldPower,'cancel retains adjusted power');
    reset();press('SPACE');assert.equal(component.shots,0,'zero power cannot shoot');
    key('KEY_DOWN','SPACE');component.update(.055);key('KEY_UP','SPACE');component.redraw();
    assert.equal(component.powerValue.string,'1%');assert.equal(component.shots,0);assert.match(component.status.string,/力度不足/);assert.equal(component.status.node.active,true,'actionable error remains in the status area');
    reset();tap(147,-350);assert.equal(component.panel,'spin');tap(0,85);assert.equal(component.topSpin,1);press('SPACE');assert.equal(component.shots,0,'panel prevents shots');tap(0,-172);
    press('KEY_C');press('KEY_S');press('KEY_D');assert.equal(component.topSpin,-.1);assert.equal(component.sideSpin,.1);
    press('ARROW_UP');const submitted=component.power;press('SPACE');assert.equal(component.shots,1);assert.equal(component.power,0);
    const row=new Float64Array(component.core.memory.buffer,component.core.match_records(),30);assert.equal(row[26],submitted);assert.equal(row[28],-.1);assert.equal(row[29],.1);
    press('SPACE');assert.equal(component.shots,1,'moving rejects shot');
    reset();emit('TOUCH_START',pointer(-38,-362));component.update(.1);emit('TOUCH_END',pointer(-38,-362));assert.equal(component.shots,1,'button release shoots');
    reset();key('KEY_DOWN','SPACE');component.update(.1);const cancelledPower=component.power;canvas.emit('blur');key('KEY_UP','SPACE');assert.equal(component.shots,0);assert.equal(component.power,cancelledPower);
    reset();emit('TOUCH_START',pointer(-38,-362,1));emit('TOUCH_END',pointer(-38,-362,2));assert.equal(component.shots,0);emit('TOUCH_CANCEL',pointer(-38,-362,1));emit('TOUCH_END',pointer(-38,-362,1));assert.equal(component.shots,0);
    key('KEY_DOWN','SPACE');component.update(.1);press('ESCAPE');key('KEY_UP','SPACE');assert.equal(component.shots,0,'Esc cancels');
    reset();key('KEY_DOWN','SPACE');for(let i=0;i<302;i++)component.update(.1);assert.equal(component.meta[0],3,'timeout gives free ball');key('KEY_UP','SPACE');assert.equal(component.meta[0],3,'expired held key cannot place');
    const rackY=(.70*2.54-1.27)*component.scale+component.tableY;tap(0,rackY);assert.equal(component.meta[0],3,'placement release previews only');tap(-38,-362);assert.equal(component.meta[0],3);assert.match(component.status.string,/此处不能/);
    tap(0,-component.halfH/2+component.tableY);assert.equal(component.meta[0],1);assert.equal(component.shots,0,'placing release never shoots');assert.equal(component.power,1,'placement preserves power');
    // Menu and confirmation cannot immediately lose a match.
    tap(162,396);tap(0,-108);assert.equal(component.panel,'resign');tap(0,-122);assert.equal(component.meta[0],1);
    tap(162,396);tap(0,-108);component.panelVersion--;tap(0,-66);assert.equal(component.meta[0],1,'stale confirmation rejected');
    tap(162,396);tap(0,-108);tap(0,-66);assert.equal(component.meta[0],4,'explicit resignation settles');
    reset();assert.equal(component.power,0);component.power=.02;press('SPACE');assert.equal(component.shots,1,'exact 2% accepted');assert.equal(component.power,0);
    reset();key('KEY_DOWN','SPACE');component.update(.1);component.chargeVersion--;const rejectedLocalPower=component.power;key('KEY_UP','SPACE');assert.equal(component.shots,0);assert.equal(component.power,rejectedLocalPower);
    reset();for(let turn=1;turn<=2;turn++) {key('KEY_DOWN','SPACE');component.update(.1);key('KEY_UP','SPACE');assert.equal(component.shots,turn);assert.equal(component.power,0);for(let i=0;i<200&&component.meta[0]===2;i++)component.update(.1);assert.notEqual(component.meta[0],2);assert.equal(component.power,0);if(component.meta[0]===3)press('SPACE');assert.equal(component.meta[0],1);}
    // Exact long-press boundary, movement re-arming and lifetime fences.
    const tick=seconds=>{while(seconds>.000001){const dt=Math.min(.1,seconds);component.update(dt);seconds-=dt;}};
    reset();dom('pointerdown',30,40,7,'mouse');tick(.349);assert.equal(component.charging,false);assert.equal(component.power,0);
    tick(.001);assert.equal(component.charging,true);assert.ok(component.power<1e-9,'pre-threshold time is never charged');
    tick(.06);const tableAngle=component.angle;dom('pointermove',100,100,7,'mouse');assert.notEqual(component.angle,tableAngle,'long press continues aiming');
    dom('pointerup',100,100,7,'mouse');assert.equal(component.shots,1);assert.equal(component.power,0);
    input.emit('TOUCH_END',pointer(100,100,7));assert.equal(component.shots,1,'Cocos synthesized touch is not subscribed on H5');
    reset();component.power=.4;dom('pointerdown',0,30);tick(.2);dom('pointerup',0,30);assert.equal(component.shots,0,'short tap cannot shoot retained power');assert.equal(component.power,.4);
    reset();dom('pointerdown',0,30);tick(.3);dom('pointermove',9,30);tick(.1);assert.equal(component.charging,false,'over 8px restarts timer');dom('pointermove',16,30);tick(.249);assert.equal(component.charging,false);tick(.001);assert.equal(component.charging,true,'sub-8px jitter does not reset timer');
    dom('pointermove',180,30);const retained=component.power;dom('pointermove',0,30);tick(.5);dom('pointerup',0,30);assert.equal(component.shots,0,'leaving table cancels until a fresh down');assert.equal(component.power,retained);
    reset();dom('pointerdown',0,30,1);tick(.2);dom('pointercancel',0,30,2);tick(.2);assert.equal(component.charging,true,'second pointer cancel cannot steal the owner');
    dom('pointercancel',0,30,1);tick(.5);dom('pointerup',0,30,1);assert.equal(component.shots,0);
    reset();dom('pointerdown',0,30,0,'mouse',2);tick(.5);dom('pointerup',0,30,0,'mouse',2);assert.equal(component.charging,false);assert.equal(component.shots,0,'right button ignored');
    reset();dom('pointerdown',0,30);tick(.3);component.meta[8]++;tick(.1);dom('pointerup',0,30);assert.equal(component.shots,0,'version change invalidates waiting hold');
    reset();component.pointerDown(pointer(0,40,22));tick(.45);component.pointerUp(pointer(0,40,22));assert.equal(component.shots,1,'native adapter shares the same hold state machine');
    reset();tick(30.1);assert.equal(component.meta[0],3);dom('pointermove',30,-100,5,'mouse');assert.ok(Math.abs(component.placement.x-(30/component.scale+.635))<1e-9);dom('pointerdown',30,-100,5,'mouse');tick(.6);dom('pointerup',30,-100,5,'mouse');assert.equal(component.meta[0],1);assert.equal(component.shots,0,'placement long hold only confirms, cannot shoot');
    // Actual NetworkSession with a controlled transport and real TS geometry.
    reset();
    class Socket {
        readyState=1; sent=[];
        send(raw) { this.sent.push(JSON.parse(raw)); }
        close() { this.readyState=3; }
        latest() { return this.sent.at(-1); }
        response(type,fields={},request=this.latest()) { this.onmessage({data:JSON.stringify({type,protocol:2,hostContract:2,serverTimeMs:100000,requestId:request?.requestId,...fields})}); }
    }
    const sockets=[], versions={protocol:1,physics:4,rules:1,table:3,simulationId:SIMULATION_ID};
    const balls=Array.from({length:16},(_,id)=>({id,x:component.state[id*5],y:component.state[id*5+1],active:!!component.state[id*5+4]}));
    let room={instanceId:'game-1', schema:1,versions,id:'power-room',matchId:'m-11111111111111111111111111111111',revision:1,turnId:1,seats:['alice','bob'],ready:[true,true],phase:'aim',
        snapshot:{versions,stateVersion:'1',phase:'AIM',rules:{turn:0,group0:0,group1:0,breaking:true,winner:-1,foul:0,outcome:0},balls},
        trajectory:null,playbackStartMs:0,playbackEndMs:0,deadlineMs:130000};
    const session=new (load('NetworkSession').NetworkSession)({hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint:'wss://localhost:8788/v2/ws',roomId:room.id,token:'test'},e=>component.networkEvent(e),()=>{const sock=new Socket();sockets.push(sock);return sock;},()=>100000);
    component.network=session;
    const handshake=sock=>{sock.onopen();sock.response('authenticated',{userId:'alice',roomId:room.id,expiresAt:400000,mode:versions,matchId:room.matchId,revision:room.revision});sock.response('state',{state:room});};
    let sock=sockets[0]; handshake(sock);
    const charge=()=>{key('KEY_DOWN','SPACE');component.update(.1);key('KEY_UP','SPACE');};
    const flush=async()=>{await Promise.resolve();await Promise.resolve();};
    try {
        const beforeZero=sock.sent.length; key('KEY_DOWN','SPACE');key('KEY_UP','SPACE');
        assert.equal(sock.sent.length,beforeZero,'zero power sends no network command');
        charge(); const rejected=sock.latest(), retained=component.power;
        assert.ok(retained>=.02); assert.equal(rejected.command.shot.power,retained);
        assert.equal(session.busy,true); charge(); assert.equal(sock.latest(),rejected,'pending shot blocks repeat input');
        sock.response('error',{code:'stale_state'},rejected); await flush();
        assert.equal(component.power,retained,'rejected shot retains power');
        room={...room,revision:2};sock.response('state',{state:room});assert.equal(component.power,retained,'sync preserves power');
        charge(); const submitted=sock.latest(), pendingPower=component.power;
        sock.onclose({code:1006});session.synchronize();sock=sockets[1];handshake(sock);
        const retry=sock.latest();assert.deepEqual(retry.command,submitted.command,'retry retains exact power and operation ID');
        assert.equal(component.power,pendingPower,'no premature reset before ACK');
        sock.response('ack',{ack:{operationId:retry.command.operationId,acceptedRevision:2}},retry);await flush();
        assert.equal(component.power,0,'success ACK resets power');component.update(.1);assert.equal(component.power,0);
        assert.equal(component.meta[0],2,'ACK leaves presentation locked until authority');
        const settled={...room.snapshot,stateVersion:'2'};
        const authoritative={matchId:room.matchId,operationId:retry.command.operationId,turnId:'1',expectedVersion:'1',after:settled,
            frames:[{sequence:1,time:0,kind:'CUE',ball:0,other:-1,balls},{sequence:2,time:.1,kind:'SETTLED',ball:-1,other:-1,balls}],duration:.1,respotEight:false};
        room={...room,revision:3,turnId:2,snapshot:settled,trajectory:authoritative};sock.response('state',{state:room},null);
        for(let i=0;i<10;i++)component.update(.016);assert.equal(component.meta[0],1);
        key('KEY_DOWN','ARROW_UP');key('KEY_UP','ARROW_UP');const nextPower=component.power;
        sock.response('state',{state:room},null);assert.equal(component.power,nextPower,'ordinary sync leaves next adjustment alone');
        sock.response('ack',{ack:{operationId:retry.command.operationId,acceptedRevision:2}},retry);await flush();
        assert.equal(component.power,nextPower,'duplicate ACK cannot clear next charge');
        session.synchronize();sock=sockets[2];handshake(sock);
        charge();const late=sock.latest();sock.response('ack',{ack:{operationId:late.command.operationId,acceptedRevision:3}},late);
        component.disconnectHost();component.power=.3;await flush();
        assert.equal(component.power,.3,'accepted ACK microtask cannot affect a replacement local session');
    } finally { session.destroy();component.network=undefined; }
    // Native host presentation changes positions only; exercise the same real core handlers.
    component.layout = load('GameLayout').LIVE_ROOM_LAYOUT;
    component.disconnectHost(); component.redraw(); tapReady();
    const layout = component.layout;
    assert.equal(component.scale * 1.27, 250);
    assert.equal(component.halfH * 2, 500);
    assert.equal(component.tableY, 0);
    assert.equal(component.visualBallRadius, .0381 * component.scale, 'visible balls match table-3 collision radius');
    const hudState = component.state.slice();
    component.meta[2] = 1; component.meta[3] = 2; component.state[3 * 5 + 4] = 0; component.redraw();
    assert.equal(component.groupNumbers[0].string, '1', 'solid group begins with ball 1');
    assert.equal(component.groupNumbers[2].string, '', 'pocketed ball leaves an empty group slot');
    assert.equal(component.groupNumbers[7].string, '9', 'striped group begins with ball 9');
    component.meta[2] = component.meta[3] = 0; component.state.set(hudState); component.redraw();
    assert.ok(component.groupNumbers.every(l => l.string === ''), 'open table never invents player groups');
    component.disconnectHost(); component.redraw();
    tap(-38, -362); assert.equal(component.meta[0], 0, 'old covered bottom button is no longer interactive');
    tapReady(); assert.equal(component.meta[0], 1, 'ready screen start enters gameplay');
    const sliderY = layout.cueY + 45;
    emit('TOUCH_START', pointer(layout.cueX, sliderY)); tick(.5);
    assert.equal(component.power, 0, 'holding slider does not auto-charge');
    emit('TOUCH_MOVE', pointer(layout.cueX, sliderY - 70));
    assert.equal(component.power, 70 / layout.cueTravel, 'drag distance sets power');
    emit('TOUCH_END', pointer(layout.cueX, sliderY - 70)); assert.equal(component.shots, 1, 'slider release shoots');
    component.disconnectHost(); component.redraw(); tapReady();
    emit('TOUCH_START', pointer(layout.cueX, sliderY));
    emit('TOUCH_END', pointer(layout.cueX + 70, sliderY - 70));
    assert.equal(component.shots, 0, 'outside slider release cancels even without MOVE');
    emit('TOUCH_START', pointer(layout.cueX, sliderY));
    emit('TOUCH_MOVE', pointer(layout.cueX, sliderY - 70));
    emit('TOUCH_MOVE', pointer(layout.cueX, sliderY));
    emit('TOUCH_END', pointer(layout.cueX, sliderY));
    assert.equal(component.shots, 0, 'return to start gives zero power and no shot');
    // Repeated up/down adjustments retain one gesture and submit the release
    // distance, even when the grab started in the lower half of the artwork.
    const lowerGrab = layout.cueY - 25;
    emit('TOUCH_START', pointer(layout.cueX, lowerGrab));
    emit('TOUCH_MOVE', pointer(layout.cueX, lowerGrab - layout.cueTravel * 3)); tick(.2);
    assert.equal(component.power, 1, 'full power reachable from a low grab');
    assert.equal(component.cancelCharge, false, 'crossing the artwork bottom does not cancel');
    assert.ok(component.cueDrawPower > .99, 'visual pull follows full force');
    emit('TOUCH_MOVE', pointer(layout.cueX, lowerGrab - layout.cueTravel * .25)); tick(.2);
    assert.equal(component.power, .25, 'upward movement decreases force');
    assert.ok(component.cueDrawPower < .26, 'visual cue contracts when force is reduced');
    const steady = component.power; tick(.5); assert.equal(component.power, steady, 'holding never increases force');
    emit('TOUCH_MOVE', pointer(layout.cueX, lowerGrab - layout.cueTravel * .8));
    emit('TOUCH_END', pointer(layout.cueX, lowerGrab - layout.cueTravel * .4));
    assert.equal(component.shots, 1, 'one release produces exactly one shot');
    const dragRecord = new Float64Array(component.core.memory.buffer, component.core.match_records(), 30);
    assert.ok(Math.abs(dragRecord[26] - .4) < 1e-9, 'core receives final release force, not eased visual force');
    const overPullY=sliderY-layout.cueTravel*5;
    component.disconnectHost();component.redraw();tapReady();
    emit('TOUCH_START',pointer(layout.cueX,sliderY,9));
    emit('TOUCH_MOVE',pointer(layout.cueX,overPullY,9));tick(.5);
    assert.equal(component.power,1,'holding an over-pull remains at full power');
    assert.equal(component.cancelCharge,false,'non-embedded over-pull remains valid');
    emit('TOUCH_END',pointer(layout.cueX,overPullY,9));
    emit('TOUCH_END',pointer(layout.cueX,overPullY,9));
    assert.equal(component.shots,1,'over-pull release submits once through actual core');
    assert.equal(new Float64Array(component.core.memory.buffer,component.core.match_records(),30)[26],1,'core receives full over-pull force');
    component.disconnectHost();component.redraw();tapReady();
    emit('TOUCH_START',pointer(layout.cueX,sliderY,9));
    emit('TOUCH_END',pointer(layout.cueX,overPullY,9));
    assert.equal(component.shots,1,'actual core accepts full over-pull END without MOVE');
    for(const loss of ['background','version']){
        component.disconnectHost();component.redraw();tapReady();
        emit('TOUCH_START',pointer(layout.cueX,sliderY,9));
        emit('TOUCH_MOVE',pointer(layout.cueX,overPullY,9));
        if(loss==='background')game.emit('hide');
        else assert.equal(component.core.match_place(component.meta[1],component.meta[8],.4,.4),1,'authority revision advances during drag');
        emit('TOUCH_END',pointer(layout.cueX,overPullY,9));
        assert.equal(component.shots,0,loss+' invalidates an over-pull before release');
        if(loss==='background')component.show();
    }
    component.disconnectHost(); component.redraw(); tapReady();
    emit('TOUCH_START', pointer(layout.cueX, sliderY, 7));
    emit('TOUCH_MOVE', pointer(layout.cueX, sliderY - 70, 7));
    emit('TOUCH_END', pointer(layout.cueX, sliderY - 70, 8)); assert.equal(component.shots, 0, 'other pointer cannot release slider');
    emit('TOUCH_CANCEL', pointer(layout.cueX, sliderY - 70, 7));
    emit('TOUCH_END', pointer(layout.cueX, sliderY - 70, 7)); assert.equal(component.shots, 0, 'cancel never fires a shot');
    component.disconnectHost(); component.redraw(); tapReady();
    dom('pointerdown', 30, 70); tick(.6); dom('pointerup', 30, 70);
    assert.equal(component.shots, 0, 'native table aiming never auto-charges');
    assert.equal(component.power, 0);
    emit('TOUCH_START', pointer(layout.cueX, sliderY));
    emit('TOUCH_MOVE', pointer(layout.cueX, overPullY)); tick(31);
    emit('TOUCH_END', pointer(layout.cueX, overPullY)); assert.equal(component.shots, 0, 'expired over-pull cannot shoot');
    component.disconnectHost(); component.redraw(); tapReady();
    tap(layout.spinX, layout.spinY); assert.equal(component.panel, 'spin');
    tap(0, 85 * layout.panelScale + layout.panelY); assert.ok(Math.abs(component.topSpin - 1) < 1e-9, 'scaled spin panel maps touch to original coordinates');
    tap(0, -172 * layout.panelScale + layout.panelY); assert.equal(component.panel, '');
    tap(layout.menuX, layout.menuY); assert.equal(component.panel, 'menu');
    tap(0, -60 * layout.panelScale + layout.panelY); assert.equal(component.panel, 'restart', 'restart still requires confirmation');
    tap(0, -122 * layout.panelScale + layout.panelY); assert.equal(component.panel, '');
    component.layout = load('GameLayout').STANDARD_LAYOUT;
    component.onDestroy(); assert.equal([...input.handlers.values()].flat().length,0,'handlers detached');assert.equal([...canvas.handlers.values()].flat().length,0,'DOM pointer/focus handlers detached');assert.equal(captured.size,0,'capture released');
    failClock=true;
    const failed = new (load('EmbeddingProbe').EmbeddingProbe)(); failed.onLoad(); await settleLoad(); failed.redraw();
    assert.match(failed.message,/加载失败/); assert.match(failed.readyScene.status.string,/加载失败/);
    failClock=false; key('KEY_DOWN','KEY_R'); key('KEY_UP','KEY_R'); await settleLoad();
    assert.ok(failed.core,'retry loads core'); failed.onDestroy();
    assert.ok(frames.every(frame=>frame.refs===0),'both ready scenes release their loaded art');
    console.log('PASS actual TS + component: cue commands, focus, aim/power, keyboard/pointer/button shots, movement rejection, cancellation, multi-input ownership, cleanup, load retry, zero-power guard, consecutive independent charges, ACK reset/rejection/retry/duplicate/stale-session fences');
})().catch(error=>{ console.error(error);process.exitCode=1; });
