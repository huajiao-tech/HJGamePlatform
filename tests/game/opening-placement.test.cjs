// Opening cue drag uses the real component handlers. Physics authority is covered by Core/Worker tests.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Vec3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, {x, y, z}); } }
class Color { constructor(r, g, b, a) { Object.assign(this, {r, g, b, a}); } }
const cc = {_decorator: {ccclass: () => cls => cls}, Component: class {}, Vec3, Color,
    sys: {isNative: true, os: 'iOS'}};
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const module = {exports: {}};
    const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
    const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020, experimentalDecorators: true}}).outputText;
    vm.runInNewContext(code, {module, exports: module.exports, console,
        require: id => id === 'cc' ? cc : id.startsWith('./') && ['CuePlacement', 'CuePlacementFeedback', 'GameLayout', 'ResultFlow', 'AuthorityState'].includes(id.slice(2)) ? load(id.slice(2)) : {}});
    return modules[name] = module.exports;
}
const proto = load('EmbeddingProbe').EmbeddingProbe.prototype;
const {embeddedViewport, LIVE_ROOM_LAYOUT, STANDARD_LAYOUT} = load('GameLayout');
const close = (a, b, label) => assert(Math.abs(a - b) < 1e-9, `${label}: ${a} != ${b}`);
const pointer = (id, x, y) => ({id, source: 'touch', p: new Vec3(x, y)});
function fixture(os = 'iOS', height = 360) {
    let now = 0;
    cc.sys.isNative = true; cc.sys.os = os;
    const c = Object.create(proto), commands = [];
    const room = {id: 'test', matchId: 'match', turnId: 1, phase: 'aim', deadlineMs: 10000, ready: [true, true], seats: ['alice', 'bob'],
        snapshot: {stateVersion: '3', rules: {turn: 0}}};
    const layout = os === 'iOS' ? embeddedViewport(376, height).layout : LIVE_ROOM_LAYOUT;
    Object.assign(c, {layout, embeddedSDK: os === 'iOS', sdkViewportWidth: 376, sdkViewportHeight: height,
        sdkViewport: os === 'iOS' ? {offsetX: 17, offsetY: -29} : undefined,
        node: {getComponent: () => ({convertToNodeSpaceAR: p => new Vec3(p.x - 200, p.y - 400)})},
        scale: layout.tableWidth / 1.27, halfH: layout.tableWidth,
        core: {practice_fault: () => 0, monotonicNow: () => now}, resultVisible: true,
        state: new Float64Array(80), meta: new Float64Array(20),
        readyScene: {root: {active: false}}, resultFlow: new (load('ResultFlow').ResultFlow)(),
        sdkConfig: {}, unsupported: '', panel: '', angle: .7, power: .8, charging: false,
        pressedPointer: null, fineAimPointer: null, touchId: null, chargeSource: '',
        autoAimKey: JSON.stringify([room.id, room.matchId, room.turnId, room.snapshot.stateVersion, 0]),
        holdAnchor: new Vec3(), held: new Set(), releasedBeforeReuse: new Set(),
        audio: {gesture() {}}, queueRedraw() { this.redraws = (this.redraws || 0) + 1; },
        networkGeometryReady: true, network: {room, seat: 0, connection: 'connected', busy: false,
            serverNow: () => 1000, command(kind, payload) {commands.push({kind, payload}); return Promise.resolve();}}});
    c.state[0] = .7; c.state[1] = 1.36; c.state[4] = 1; c.meta[0] = 1; c.meta[8] = 3;
    const atWorld = (id, x, y) => pointer(id, (x - .635) * c.scale, (y - 1.27) * c.scale + c.tableY);
    const event = p => ({getID: () => p.id, getUILocation: () => ({
        x: p.p.x + 200 + (c.sdkViewport?.offsetX ?? 0),
        y: p.p.y + 400 + (c.sdkViewport?.offsetY ?? 0)})});
    return {c, commands, atWorld, event, time: value => { now = value; }};
}
// Capture actual component Graphics commands, including alpha and geometry.
function draw(c, geometry = true) {
    const shapes = [];
    const g = {roundRect(...area) { shapes.push({kind: 'mask', area, color: this.fillColor}); },
        rect(...area) { shapes.push({kind: 'line', area, color: this.fillColor}); }, fill() {}};
    c.drawOpeningPlacement(g, c.layout.tableWidth, c.layout.tableWidth * 2, c.ballRadius * c.scale, geometry);
    return shapes;
}
function opacity(c) { return (draw(c).find(s => s.kind === 'mask')?.color.a ?? 0) / 255; }
function opening(os = 'iOS', height = 360) {
    const f = fixture(os, height), {c, commands} = f;
    c.meta[7] = 1; c.meta[5] = 0;
    c.state[0] = .635; c.state[1] = .635;
    c.placementHintDismissedFor = '';
    c.placementHand = {node: {active: true}};
    c.visualBallRadius = c.ballRadius * c.scale;
    c.core.canPlace = (x,y) => Number.isFinite(x+y) && x >= c.ballRadius && x <= 1.27-c.ballRadius && y >= c.ballRadius && y <= 2.54-c.ballRadius;
    c.act = (kind, payload) => commands.push({kind, payload});
    return f;
}
for (const [os,height] of [['Android',844],['iOS',360],['iOS',570],['OpenHarmony',844]]) {
    const {c,commands,atWorld,event} = opening(os,height);
    const angle = c.angle;
    c.pointerDown(event(atWorld(1,.635,.635)));
    assert.equal(c.chargeSource,'placement', 'grabbing cue starts placement');
    assert.equal(c.placementHand.node.active,false,'first touch hides hint immediately, before dragging or rendering');
    assert.equal(c.placementHintDismissedFor,'test:match:opening');
    c.pointerMove(event(atWorld(1,.35,.45)));
    c.pointerUp(event(atWorld(1,.4,.5)));
    assert.equal(commands.length,1);
    assert.equal(commands[0].kind,'place');
    close(commands[0].payload.placement.x,.4,'release x');
    close(commands[0].payload.placement.y,.5,'release y');
    close(c.angle,angle,'placing never steers or shoots');
    // Acknowledged position can be moved again, within the same turn.
    c.state[0]=.4;c.state[1]=.5;c.meta[8]++;
    c.receiveDown(atWorld(2,.4,.5));
    c.moveAt(atWorld(2,.8,1.8));c.receiveUp(atWorld(2,.8,1.8));
    close(commands[1].payload.placement.y,.635,'crossing head string clamps the center');
    close(commands[1].payload.placement.x,.8,'crossing line preserves horizontal drag');
    assert.equal(c.charging,false);
    assert.equal(c.placementHintDismissedFor,'test:match:opening','repeated placements keep the hint dismissed');
}
for(const invalid of ['opponent','spectator','expired','busy','disconnected','after-break','foul-aim','moving']) {
    const {c,commands,atWorld} = opening();
    if(invalid==='opponent')c.network.seat=1;
    if(invalid==='spectator')c.network.seat=-1;
    if(invalid==='expired')c.network.serverNow=()=>10000;
    if(invalid==='busy')c.network.busy=true;
    if(invalid==='disconnected')c.network.connection='reconnecting';
    if(invalid==='after-break')c.meta[7]=0;
    if(invalid==='foul-aim')c.meta[5]=6;
    if(invalid==='moving')c.meta[0]=2;
    assert.equal(c.breakPlacementAvailable(),false,invalid);
    c.receiveDown(atWorld(1,.635,.635));c.receiveUp(atWorld(1,.4,.4));
    assert.equal(commands.length,0,invalid+' cannot place');
    assert.equal(c.placementHintDismissedFor,'',invalid+' does not consume opening hint');
}
for(const invalid of ['cancel','version','turn','expired','busy','disconnected','opponent']) {
    const {c,commands,atWorld} = opening();
    c.receiveDown(atWorld(1,.635,.635));
    c.receiveDown(atWorld(2,.4,.4));c.receiveUp(atWorld(2,.4,.4));
    assert.equal(commands.length,0,'second finger cannot finish placement');
    if(invalid==='cancel')c.pointerCancel({getID:()=>1});
    if(invalid==='version')c.meta[8]++;
    if(invalid==='turn')c.meta[1]=1;
    if(invalid==='expired')c.network.serverNow=()=>10000;
    if(invalid==='busy')c.network.busy=true;
    if(invalid==='disconnected')c.network.connection='reconnecting';
    if(invalid==='opponent')c.network.seat=1;
    c.receiveUp(atWorld(1,.4,.4));
    assert.equal(commands.length,0,invalid+' during drag cannot commit');
    assert.equal(c.placementHintDismissedFor,'test:match:opening',invalid+' after first touch does not restore hint');
}
{
    const {c,atWorld}=opening();
    c.receiveDown(atWorld(1,.3,.4));
    c.receiveDown(atWorld(2,.635,.635));
    assert.equal(c.placementHintDismissedFor,'','cloth aiming and an unrelated second finger preserve hint');
    assert.equal(c.placementHand.node.active,true);
}
{
    const {c,commands,atWorld}=opening();
    c.meta[0]=3;c.meta[5]=6;
    const key=c.placementHintKey();
    c.receiveDown(atWorld(1,.4,1));c.receiveUp(atWorld(1,.4,1));
    assert.equal(c.placementHand.node.active,false,'free ball interaction hides glove immediately');
    assert.equal(c.placementHintDismissedFor,key);
    close(commands[0].payload.placement.y,1,'timeout free ball keeps full-table placement');
    c.meta[8]++;c.network.room={...c.network.room,revision:4};
    assert.equal(c.placementHintKey(),key,'same turn/revision refresh retains free-ball dismissal');
    c.network.room={...c.network.room,turnId:2};
    assert.notEqual(c.placementHintKey(),key,'next free-ball opportunity has its own hint');
}
{
    const {c,commands,atWorld}=opening();
    c.core.canPlace=()=>false;
    c.inform=message=>c.message=message;
    c.receiveDown(atWorld(1,.635,.635));c.receiveUp(atWorld(1,.04,.04));
    assert.equal(commands.length,0,'invalid rail/pocket preview cannot commit');
    assert(c.message);close(c.state[0],.635,'invalid preview preserves authority position');
}
{
    const {c,atWorld,time}=opening();
    const idle=draw(c);
    assert.equal(idle.length,1,'idle eligible player sees only the faint line');
    assert.equal(idle[0].color.a,25.5);
    c.receiveDown(atWorld(1,.635,.635));
    for(const [ms,alpha] of [[0,0],[100,.3],[200,.6],[300,.4],[400,.2],[1000,.2]]) {
        time(ms);close(opacity(c),alpha,`pulse at ${ms}ms`);
    }
    const mask=draw(c)[0];
    assert.deepEqual([mask.color.r,mask.color.g,mask.color.b],[232,255,246]);
    c.receiveUp(atWorld(1,.4,.4));
    time(1100);close(opacity(c),.1,'release fades from resting opacity');
    time(1200);close(opacity(c),0,'release finishes at 200ms');
    assert.equal(c.placementFeedback.active,false);
    c.receiveDown(atWorld(2,.635,.635));
    time(1400);close(opacity(c),.6,'each new grab restarts the pulse');
}
{
    const {c,atWorld,time}=opening();
    c.receiveDown(atWorld(1,.635,.635));
    time(100);close(opacity(c),.3,'early release starts during rise');
    c.receiveUp(atWorld(1,.4,.4));
    // Pending placement and its same-turn acknowledgement must not truncate or restart the fade.
    c.network.busy=true;
    time(200);close(opacity(c),.15,'pending place keeps release fade');
    c.core.practice_physics_version=()=>4;c.core.practice_table_version=()=>3;
    c.core.restoreSettled=()=>true;c.pocketMatchId='match';
    c.network.room={...c.network.room,revision:4,versions:{protocol:1,physics:4,rules:1,table:3},
        snapshot:{rules:{turn:0,breaking:true},balls:Array.from({length:16},(_,id)=>({id,x:c.state[id*5],y:c.state[id*5+1],active:!!c.state[id*5+4]}))}};
    c.applyAuthority(c.network.room);
    time(250);close(opacity(c),.075,'same-turn snapshot preserves original release time');
    time(300);close(opacity(c),0,'early release does not wait for pulse completion');
    c.network.busy=false;
    assert.equal(draw(c).length,1,'snapshot never starts another pulse');
}
{
    const {c,atWorld,time}=opening();
    c.receiveDown(atWorld(1,.635,.635));
    time(100);c.receiveDown(atWorld(2,.635,.635));c.receiveUp(atWorld(2,.4,.4));
    time(200);close(opacity(c),.6,'secondary pointer neither releases nor restarts pulse');
    c.cancelInput(true); // Active drag is cancelled by a state refresh, unlike an already submitted fade.
    close(opacity(c),0,'sync clears active drag without replaying flash');
    c.receiveUp(atWorld(1,.4,.4));
    assert.equal(draw(c).length,1);
}
{
    const {c,atWorld,time}=opening();
    c.receiveDown(atWorld(1,.635,.635));time(200);c.receiveUp(atWorld(1,.4,.4));
    time(250);close(opacity(c),.45,'release during peak starts fading immediately');
    c.receiveDown(atWorld(2,.635,.635));
    close(opacity(c),0,'regrab during fade starts a fresh pulse');
    time(450);close(opacity(c),.6,'regrab reaches peak after its own 200ms');
    c.receiveUp(atWorld(2,.4,.4));
    c.beginCharge('keyboard');
    assert.equal(c.placementFeedback.active,false,'charging clears any outstanding placement fade');
    assert.equal(draw(c).length,0,'charging has neither opening line nor mask');
}
for(const loss of ['shot','turn','match','expired','disconnected','opponent','spectator','background','destroy','geometry','cancel']) {
    const {c,atWorld,time}=opening();
    c.receiveDown(atWorld(1,.635,.635));time(200);
    close(opacity(c),.6,loss+' starts with visible pulse');
    if(loss==='shot')c.meta[0]=2;
    if(loss==='turn'){c.meta[1]=1;c.network.room.snapshot.rules.turn=1;}
    if(loss==='match')c.network.room.matchId='next';
    if(loss==='expired')c.network.serverNow=()=>10000;
    if(loss==='disconnected')c.network.connection='reconnecting';
    if(loss==='opponent')c.network.seat=1;
    if(loss==='spectator')c.network.seat=-1;
    if(loss==='background')c.resultVisible=false;
    if(loss==='destroy')c.cleaned=true;
    if(loss==='cancel')c.pointerCancel({getID:()=>1});
    const shapes=draw(c,loss!=='geometry');
    assert.equal(shapes.filter(s=>s.kind==='mask').length,0,loss+' clears overlay immediately');
    assert.equal(c.placementFeedback.active,false,loss+' clears animation state');
    if(!['cancel','match'].includes(loss))assert.equal(shapes.length,0,loss+' also hides line');
    if(loss==='background') {c.resultVisible=true;assert.equal(draw(c).length,1,'foreground does not replay');}
}
for(const width of [145,216,250,290]) {
    const {c,atWorld,time}=opening();
    c.layout={...c.layout,tableWidth:width};c.scale=width/1.27;
    c.receiveDown(atWorld(1,.635,.635));time(200);
    const [mask,line]=draw(c), [x,y,w,h,r]=mask.area, ball=c.ballRadius*c.scale;
    close(x,-width/2+ball,'mask left bound');close(y,-width+ball,'mask bottom bound');
    close(x+w,width/2-ball,'mask right bound');close(y+h,-width/2,'mask reaches unchanged quarter line');
    close(r,3*width/290,'scaled corner radius');close(line.area[3],.75*width/290,'scaled line thickness');
    assert(x>-width/2&&y>-width,'mask stays inside cloth and clear of table frame');
}
console.log('PASS opening placement: viewport/ownership/rules, 400ms pulse, release/sync, multiple pointers, lifecycle and scaled rounded overlay');
