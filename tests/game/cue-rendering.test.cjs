// Actual cue rendering commands with the native Graphics model-UBO lifecycle
// reproduced in a small double. This is not a Metal/device rendering test.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = process.argv[2] || path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Color { constructor(r,g,b,a) {Object.assign(this,{r,g,b,a});} fromHEX(hex) { this.hex = hex; return this; } }
const cc = {_decorator:{ccclass:()=>c=>c}, Component:class{}, Color, view:{}, sys:{isNative:true,os:'iOS'}};
let fallbackBallDraw;
const cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    const code = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
    const module = {exports:{}};
    vm.runInNewContext(code,{module,exports:module.exports,require:id=>id==='cc'?cc:
        (id==='./CuePlacement'||id==='./CuePlacementFeedback'||id==='./GameLayout'||id==='./TargetGuide'||id==='./ReadyFlow'||id==='./ResultFlow')?load(id.slice(2)):
        id==='./TableArt'?{drawTable(){},drawTableBackground(){},drawBall(...args){return fallbackBallDraw?.(...args);}}:{drawTable(){}},console});
    return cache[name] = module.exports;
}
const {expandedEmbeddedViewport} = load('GameLayout');
const proto = load('EmbeddingProbe').EmbeddingProbe.prototype;
const done = Symbol('captured mother-ball draw');
const close = (a,b,why) => assert(Math.abs(a-b)<1e-6,`${why}: ${a} != ${b}`);

function fixture(initialHeight = 360) {
    const c = Object.create(proto), positions = [], segments = [], cueSegments = [], circles = [], cueCircles = [];
    c.resultFlow = new (load('ResultFlow').ResultFlow)();
    const buffer = new ArrayBuffer(32), result = new Float64Array(buffer);
    const world = {x:188,y:initialHeight/2};
    const tableRoot = {x:0,y:0,active:true,setPosition(x,y){this.x=x;this.y=y;}};
    const node = {active:true}, cueNode = {active:true};
    // Cocos Model caches the world matrix in its UBO. Sprite children can read
    // the new world transform while an empty Graphics model is not submitted.
    const makeModel = () => ({
        gpu:{x:world.x,y:world.y},dirty:false,refreshes:0,
        updateWorldBound(){this.dirty=true;this.refreshes++;},
        submit(){if(this.dirty){this.gpu={x:world.x+tableRoot.x,y:world.y+tableRoot.y};this.dirty=false;}}
    });
    const model = makeModel(), cueModel = makeModel();
    const makeInk = (owner, drawnSegments, drawnCircles, graphicsModel) => {
        let pen;
        return {node:owner,model:graphicsModel,rectangles:[],clear(){drawnSegments.length=0;drawnCircles.length=0;this.rectangles.length=0;},
            rect(x,y,w,h){this.rectangles.push({x,y,w,h,color:this.fillColor});},fill(){},
            moveTo(x,y){pen={x,y};},lineTo(x,y){drawnSegments.push({a:pen,b:{x,y},color:this.strokeColor.hex,rgba:this.strokeColor,width:this.lineWidth});pen={x,y};},
            stroke(){},circle(x,y,r){drawnCircles.push({x,y,r,width:this.lineWidth,color:this.strokeColor.hex});}};
    };
    const ink = makeInk(node,segments,circles,model), cueInk = makeInk(cueNode,cueSegments,cueCircles,cueModel);
    Object.assign(c,{embeddedSDK:true,tableRoot,ink,cueInk,backdrop:{node:{active:true,setPosition(){}}},backdropKey:'',
        sdkConfig:{},state:new Float64Array(80),meta:new Float64Array(20),numbers:Array.from({length:16},()=>({node:{}})),
        panel:'',power:0,cueDrawPower:0,charging:false,network:{marker:'same-session',room:{phase:'aim',matchId:'match',revision:2,turnId:3},connection:'connected',busy:false,seat:0},rotations:[{}],
        showingReady:false,readyScene:{root:{active:false}},gameplayRoot:{active:true},unsupported:'',
        ready:()=>true,core:{memory:{buffer},practice_fault:()=>0,practice_aim(dx,dy){result.set([c.state[0]+dx*.3,c.state[1]+dy*.3,.3,-1]);return 0;}},
        ballSurface:{ready:true,draw(id,x,y,r,q,visible){
            if(id===0 && visible){positions.push({x:world.x+tableRoot.x+x,y:world.y+tableRoot.y+y});throw done;}
        }}});
    c.state[4]=1;c.meta[0]=1;
    function draw(width,height,x,y,angle,power=0,renderHeight=height,playableY=0) {
        c.sdkViewport=expandedEmbeddedViewport(width,renderHeight,
            {x:0,y:playableY,width,height},c.tableGeometry?.[0]??2);c.layout=c.sdkViewport.layout;
        world.x=c.sdkViewport.renderWidth/2+c.sdkViewport.offsetX;
        world.y=c.sdkViewport.renderHeight/2+c.sdkViewport.offsetY;
        c.state[0]=x;c.state[1]=y;c.angle=angle;c.cueDrawPower=power;
        try {c.redraw();assert.fail('mother-ball draw not reached');} catch(e){if(e!==done)throw e;}
        model.submit();cueModel.submit();
        const ball=positions.at(-1), shaft=cueSegments.find(s=>s.color==='#A97948');
        assert(shaft,'visible table cue shaft');
        assert.equal(segments.some(s=>s.color==='#A97948'),false,'cue shaft is absent from lower table ink');
        const start={x:shaft.a.x+cueModel.gpu.x,y:shaft.a.y+cueModel.gpu.y};
        const end={x:shaft.b.x+cueModel.gpu.x,y:shaft.b.y+cueModel.gpu.y};
        const distance=c.visualBallRadius+5+power*100;
        close(start.x+Math.cos(angle)*distance,ball.x,'cue pivot x equals visible mother-ball center');
        close(start.y+Math.sin(angle)*distance,ball.y,'cue pivot y equals visible mother-ball center');
        close((end.x-start.x)*Math.sin(angle)-(end.y-start.y)*Math.cos(angle),0,'shaft follows aim direction');
        const aim=segments.find(s=>s.rgba.r===255 || s.rgba.r===213);
        close(aim.a.x+model.gpu.x-Math.cos(angle)*c.visualBallRadius,ball.x,'aim line x uses same ball center');
        close(aim.a.y+model.gpu.y-Math.sin(angle)*c.visualBallRadius,ball.y,'aim line y uses same ball center');
        close(aim.width,2*c.visualBallRadius*.12,'white line is 12% of visible ball diameter');
        const impact=circles[0];
        close(impact.r,c.visualBallRadius,'ghost ring uses physical ball radius');
        close(impact.width,aim.width,'ghost ring uses same white line width');
        close(impact.x+model.gpu.x,ball.x+Math.cos(angle)*.3*c.scale,'impact x matches cue direction');
        close(impact.y+model.gpu.y,ball.y+Math.sin(angle)*.3*c.scale,'impact y matches cue direction');
        return {shaft,ball};
    }
    return {c,model,cueModel,world,tableRoot,draw,circles,segments,cueSegments};
}
const f=fixture();
// Default 360pt scene -> a tall viewport while waiting -> first aim. Then
// translate the canvas during a non-rendering interval, just as Sprite children
// update world matrices before the Graphics model is submitted again.
for (const [w,h] of [[376,600],[376,360],[390,610]]) {
    for (const [x,y] of [[.635,1.27],[.54,.98],[.43,1.7]]) {
        for (const angle of [0,Math.PI/4,Math.PI/2,Math.PI,Math.PI*1.5,Math.PI*1.8]) {
            for (const power of [0,.25,.6]) f.draw(w,h,x,y,angle,power);
        }
    }
}
// Same drawing path with table-3 geometry; presentation cannot keep the old
// radius when the room switches version.
f.c.tableGeometry=Float64Array.from([3,1.27,2.54,.0381,0,0,4,8]);
for(const a of [0,Math.PI/4,Math.PI/2,Math.PI])f.draw(376,610,.635,1.27,a);
// The full host drawing surface may extend above and below the old playable
// region. The cue must continue past the table rail without escaping the host.
for (const [ballY,aim,playableY] of [[2.34,-Math.PI/2,220],[.2,Math.PI/2,220]]) {
    const {shaft}=f.draw(376,360,.635,ballY,aim,0,812,playableY);
    const endpoint=shaft.b.y;
    const rail=c=>c.sdkViewport.outerHeight/2;
    if (aim<0) assert(endpoint>rail(f.c),'upper cue passes top rail');
    else assert(endpoint<-rail(f.c),'lower cue passes bottom rail');
    const worldY=endpoint+f.c.tableY+f.c.sdkViewport.offsetY;
    assert(worldY>-f.c.sdkViewport.renderHeight/2+2 && worldY<f.c.sdkViewport.renderHeight/2-2,
        'cue endpoint remains within expanded host surface');
}
const lines=[];
f.c.ink.lineTo=function(x,y){lines.push({x,y,color:this.strokeColor.hex});};
f.c.state[5]=.635;f.c.state[6]=1.27+.3+2*.0381;f.c.state[9]=1;
f.c.core.practice_aim=()=>{new Float64Array(f.c.core.memory.buffer).set([.635,1.57,.3,1]);return 0;};
f.c.angle=Math.PI/2;f.c.cueDrawPower=0;
function capture(){lines.length=0;try{f.c.redraw();}catch(e){if(e!==done)throw e;}return lines.filter(s=>s.color===undefined);}
let white=capture();assert.equal(white.length,2,'aim and object-ball ray drawn');
const normalRing={...f.circles[0]};
close(white[1].y,(f.c.state[6]+7*.0381-2.54/2)*f.c.scale,'object ray ends three diameters beyond front surface');
f.c.meta[1]=0;f.c.meta[2]=1;f.c.meta[3]=2;f.c.state[9*5+4]=1;
f.c.core.practice_aim=()=>{new Float64Array(f.c.core.memory.buffer).set([.635,1.57,.3,9]);return 0;};
capture();assert.equal(f.circles.filter(c=>c.color==='#EA4354').length,1,'opponent target replaces white impact ring with red prohibition');
assert.equal(lines.filter(s=>s.color==='#EA4354').length,1,'red slash is drawn at forbidden impact');
const forbiddenRing=f.circles.find(c=>c.color==='#EA4354');
close(forbiddenRing.r,normalRing.r,'prohibition uses normal white impact-ring radius');
close(forbiddenRing.width,normalRing.width,'prohibition uses normal white impact-ring stroke width');
assert.equal(f.circles.some(c=>c.color===undefined),false,'forbidden target has no white ghost ring');
f.c.core.practice_aim=()=>{new Float64Array(f.c.core.memory.buffer).set([.635,1.57,.3,1]);return 0;};
capture();assert.equal(f.circles.filter(c=>c.color==='#EA4354').length,0,'own group has no warning');
f.c.meta[2]=f.c.meta[3]=0;f.c.core.practice_aim=()=>{new Float64Array(f.c.core.memory.buffer).set([.635,1.57,.3,9]);return 0;};
capture();assert.equal(f.circles.filter(c=>c.color==='#EA4354').length,0,'open table has no warning');
f.c.meta[2]=1;f.c.meta[3]=2;
f.c.sdkConfig={ui:{auxiliary:{hide:true}}};assert.equal(capture().length,0,'auxiliary hide removes both lines');
assert.equal(f.circles.filter(c=>c.color==='#EA4354').length,0,'auxiliary hide removes forbidden marker');
const nativeBallSurface=f.c.ballSurface;
fallbackBallDraw=(graphics,x,y,r,id)=>{if(id===0)throw done;};f.c.ballSurface=undefined;f.c.sdkConfig={};
capture();
assert(f.cueSegments.some(s=>s.color==='#A97948'),'fallback ball path keeps cue in the overlay');
assert.equal(f.segments.some(s=>s.color==='#A97948'),false,'fallback balls and guides never receive cue commands');
f.c.ballSurface=nativeBallSurface;fallbackBallDraw=undefined;
const nativeDraw=f.c.ballSurface.draw;
f.c.ballSurface.draw=id=>{if(id===0)throw done;};
f.c.panel='menu';assert.equal(capture().length,0,'panel hides aiming guides');
assert.equal(f.cueSegments.length,0,'panel clears the cue overlay without leaving a stale cue');
f.c.panel='';f.c.ballSurface.draw=nativeDraw;
f.c.sdkConfig={};f.c.ready=()=>false;assert.equal(capture().length,0,'no aiming/guide outside own aiming turn');
assert.equal(f.circles.filter(c=>c.color==='#EA4354').length,0,'other turn hides forbidden marker');
assert.equal(f.c.cueInk.node.active,true,'cue layer remains structurally available');
assert.equal(f.cueSegments.length,0,'cue overlay is cleared outside own aiming turn');
// A remote cue uses the same mother-ball pivot and normalized pullback but
// never enables guides or local controls. Repeat for both native platforms.
for(const os of ['iOS','Android']) {
    cc.sys.os=os;f.c.network.cuePose={dx:0,dy:1,pullback:.2};
    f.c.angle=0;f.c.cueDrawPower=.8;f.c.networkGeometryReady=true;
    assert.equal(capture().length,0,'remote cue never reveals local aim lines');
    const shaft=f.cueSegments.find(s=>s.color==='#A97948');assert(shaft,'remote player cue is visible');
    const s=f.c.scale,w=f.c.layout.tableWidth,r=f.c.visualBallRadius;
    close(shaft.a.x,(f.c.state[0]-1.27/2)*s,'remote cue centered on authority white ball x');
    close(shaft.a.y+r+5+.2*w,(f.c.state[1]-2.54/2)*s,'remote pullback uses viewer table width');
    assert.equal(f.c.angle,0,'remote cue does not replace local direction');
    f.c.displayedRoom={...f.c.network.room,turnId:2};capture();
    assert.equal(f.cueSegments.length,0,'next-turn cue stays hidden while the previous turn is displayed');
    f.c.displayedRoom={...f.c.network.room};f.c.presentation={busy:true};capture();
    assert.equal(f.cueSegments.length,0,'active shot presentation hides future cues');
    f.c.presentation=undefined;f.c.displayedRoom={...f.c.network.room,phase:'playing'};capture();
    assert.equal(f.cueSegments.length,0,'playing scene hides the cue');
    f.c.displayedRoom=undefined;
    f.c.network.cuePose=undefined;capture();assert.equal(f.cueSegments.length,0,'expired cue clears overlay');
}
cc.sys.os='iOS';
f.c.ready=()=>true;f.c.state[9]=0;
assert.equal(f.c.network.marker,'same-session');
const refreshes=f.model.refreshes, cueRefreshes=f.cueModel.refreshes;
f.c.embeddedSDK=false;
try {f.c.redraw();} catch(e){if(e!==done)throw e;}
assert.equal(f.model.refreshes,refreshes,'non-embedded render path unchanged');
assert.equal(f.cueModel.refreshes,cueRefreshes,'non-embedded cue overlay model refresh unchanged');
const source=fs.readFileSync(path.join(root,'game/assets/scripts/EmbeddingProbe.ts'),'utf8');
const layerNames=['TableInk','BallSurfaceLayer','BallNumberLayer','CueOverlay'];
const layerOffsets=layerNames.map(name=>source.indexOf(`new Node('${name}')`));
assert(layerOffsets.every(offset=>offset>=0),'all four stable table render layers exist');
assert.deepEqual([...layerOffsets].sort((a,b)=>a-b),layerOffsets,'table render layers are created back-to-front');
assert.match(source,/new BallSurface\(ballSurfaceLayer,/, 'asynchronous native spheres stay inside their fixed layer');
assert.match(source,/this\.label\(`Ball\$\{i\}`,[^\n]+ballNumberLayer\)/, 'ball-number labels stay below the cue overlay');
console.log('PASS cue/aim/impact share visible mother-ball center across first aim, viewport changes, 360-degree angles and pullback; no network or non-embedded changes');
// The opening boundary uses the same table-local geometry as the cue ball in
// short/tall embedded viewports and both currently supported table radii.
for(const table of [2,3])for(const height of [360,610]) {
    const opening=fixture(height);
    opening.c.tableGeometry=Float64Array.from([table,1.27,2.54,table===3?.0381:.028575,0,0,4,8]);
    opening.c.meta[7]=1;
    opening.c.resultVisible=true;opening.c.networkGeometryReady=true;
    opening.c.sdkViewportWidth=376;opening.c.sdkViewportHeight=height;
    opening.c.network.room.snapshot={rules:{turn:0}};opening.c.network.room.deadlineMs=1000;
    opening.c.network.serverNow=()=>0;opening.c.core.monotonicNow=()=>200;
    const hand={active:false,setScale(){},setPosition(){}};
    opening.c.placementHand={node:hand};opening.c.placementHandFrame={};
    const {ball}=opening.draw(376,height,.635,.635,0);
    assert.equal(hand.active,true,'opening initially shows the glove hint');
    opening.c.placementHintDismissedFor=opening.c.placementHintKey();
    opening.draw(376,height,.635,.635,0);
    assert.equal(hand.active,false,'redraw after touching cue keeps glove hidden');
    opening.c.network.room={...opening.c.network.room,revision:3};
    opening.draw(376,height,.4,.5,0);
    assert.equal(hand.active,false,'same-match authority replacement keeps glove hidden');
    opening.c.network.room={...opening.c.network.room,matchId:'new-match'};
    opening.draw(376,height,.635,.635,0);
    assert.equal(hand.active,true,'new match shows the initial hint again');
    const redrawFree=()=>{try{opening.c.redraw();assert.fail('expected cue preview');}catch(e){if(e!==done)throw e;}};
    opening.c.meta[0]=3;opening.c.meta[5]=6;
    opening.c.placement={x:.35,y:.6};opening.c.validPlacement=()=>true;
    opening.c.placing=()=>opening.c.meta[0]===3 && opening.c.network.seat===0;
    redrawFree();assert.equal(hand.active,true,'free-ball opportunity shows glove beside preview');
    opening.c.dismissPlacementHint();redrawFree();
    assert.equal(hand.active,false,'free-ball glove remains hidden after handling');
    opening.c.network.room={...opening.c.network.room,revision:4};redrawFree();
    assert.equal(hand.active,false,'same opportunity sync cannot restore glove');
    opening.c.network.room={...opening.c.network.room,turnId:4};redrawFree();
    assert.equal(hand.active,true,'another free-ball turn restores glove');
    opening.c.network.seat=-1;redrawFree();
    assert.equal(hand.active,false,'spectator does not receive a placement hint');
    opening.c.network.seat=0;opening.c.meta[0]=1;opening.c.placing=()=>false;
    opening.c.meta[5]=0;opening.draw(376,height,.635,.635,0);
    const line=opening.c.ink.rectangles.find(s=>s.color.r===232 && s.color.g===255);
    assert(line,'opening head string is rendered');
    assert(line.w>line.h,'boundary is horizontal');
    close(line.y+line.h/2+opening.model.gpu.y,ball.y,'boundary crosses initial cue center');
    close(line.w,(1.27-2*opening.c.ballRadius)*opening.c.scale,'boundary stays within cloth');
    close(line.h,.75*opening.c.layout.tableWidth/290,'faint line scales with table');
    close(line.color.a,25.5,'opening line is ten percent opaque');
    opening.c.meta[7]=0;opening.draw(376,height,.635,.635,0);
    assert(!opening.c.ink.rectangles.some(s=>s.color.r===232),'boundary disappears after opening shot');
    const captured=Symbol('captured opening region');let region;
    opening.c.meta[7]=1;opening.c.chargeSource='placement';
    opening.c.placementFeedback=new (load('CuePlacementFeedback').CuePlacementFeedback)();
    opening.c.placementFeedback.grab(0);opening.c.placementFeedbackKey=opening.c.openingPlacementFeedbackKey();
    opening.c.ink.roundRect=(x,y,w,h,r)=>region={x,y,w,h,r};
    opening.c.ink.fill=()=>{throw captured;};
    try{opening.c.redraw();assert.fail('expected region draw');}catch(e){if(e!==captured)throw e;}
    close(region.y+region.h,(.635-1.27)*opening.c.scale,'highlight ends exactly at head string');
    assert(region.h>0 && region.h<2.54*opening.c.scale/4,'highlight is confined to near quarter');
    close(region.r,3*opening.c.layout.tableWidth/290,'subtle rounded corners scale with table');
}
console.log('PASS opening head string and placement region in short/tall table-2/table-3 viewports');
