// Real input/authority handlers and real Wasm aim geometry; Cocos rendering is mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Vec3 { constructor(x=0,y=0,z=0) { Object.assign(this,{x,y,z}); } }
const cc = { _decorator: {ccclass:()=>c=>c}, Component: class {}, Vec3,
    KeyCode:{ARROW_LEFT:1,ARROW_RIGHT:2,ARROW_UP:3,ARROW_DOWN:4}, sys: {isNative:true,os:'Android'} };
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const m={exports:{}};
    const code=ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,experimentalDecorators:true}}).outputText;
    vm.runInNewContext(code,{module:m,exports:m.exports,console,require:id=>id==='cc'?cc:
        ['CuePlacement','TargetGuide','GameLayout','AuthorityState','AuthorityPlayback'].includes(id.slice(2))?load(id.slice(2)):{} });
    return modules[name]=m.exports;
}
const proto=load('EmbeddingProbe').EmbeddingProbe.prototype;
const {nearestVisibleTarget}=load('TargetGuide');
const {LIVE_ROOM_LAYOUT,embeddedViewport}=load('GameLayout');
const {AuthorityPlayback}=load('AuthorityPlayback');
const close=(a,b,why)=>assert(Math.abs(a-b)<1e-9,`${why}: ${a} != ${b}`);
const pointer=(id,x,y)=>({id,source:'touch',p:new Vec3(x,y)});
(async()=>{
    const {instance}=await WebAssembly.instantiate(fs.readFileSync(path.join(root,'build/wasm/billiards-core.wasm')),{});
    const raw=instance.exports;
    const core={...raw,restoreSettled(physics,table,balls){
        const p=raw.practice_restore_buffer();new Float64Array(raw.memory.buffer,p,80).set(balls);
        return raw.practice_restore_settled(physics,table,p,80)===1;
    }};
    function fixture(os='Android',height=360) {
        cc.sys.isNative=true;cc.sys.os=os;raw.practice_reset_config(4,3);
        const state=new Float64Array(raw.memory.buffer,raw.practice_state(),80);state.fill(0);
        state[0]=.635;state[1]=1.27;state[4]=1;
        const layout=os==='iOS'?embeddedViewport(376,height).layout:LIVE_ROOM_LAYOUT;
        const c=Object.create(proto);
        Object.assign(c,{core,state,layout,embeddedSDK:os==='iOS',sdkViewportWidth:376,sdkViewportHeight:height,
            scale:layout.tableWidth/1.27,halfH:layout.tableWidth,meta:new Float64Array(20),
            readyScene:{root:{active:false}},resultFlow:{card:null},sdkConfig:{},unsupported:'',panel:'',angle:.4,power:0,
            pressedPointer:null,fineAimPointer:null,tableAimDrag:null,autoAimKey:'local:1:0',
            touchId:null,chargeSource:'',charging:false,holdAnchor:new Vec3(),holdElapsed:0,
            held:new Set(),releasedBeforeReuse:new Set(),audio:{gesture(){},stop(){},consume(){}},
            pockets:{reconcile(){}},queueRedraw(){},redraw(){},logAuthorityGeometry(){},accumulator:0});
        c.meta[0]=1;c.meta[8]=1;
        Object.defineProperty(c,'tableY',{value:0});
        return c;
    }
    function ball(c,id,x,y,active=true){c.state.set([x,y,0,0,active?1:0],id*5);}
    {
        const android=fixture();android.meta[0]=3;
        assert.equal(android.primaryVisible(),true,'native local placement retains its button');
        android.network={seat:0,room:{ready:[true,true]}};
        assert.equal(android.primaryVisible(),false,'Android online placement uses drag-release without button');
        const ios=fixture('iOS');ios.meta[0]=3;ios.network={seat:0,room:{ready:[true,true]}};
        assert.equal(ios.primaryVisible(),false,'iOS online placement remains button-free');
        cc.sys.isNative=false;
        const web=fixture();cc.sys.isNative=false;web.meta[0]=3;
        assert.equal(web.primaryVisible(),true,'H5 placement retains its button');
    }
    function select(c,groups=[0,0],actor=0){return nearestVisibleTarget(c.state,actor,groups,
        (dx,dy)=>new Float64Array(raw.memory.buffer,raw.practice_aim(dx,dy),4)[3]);}
    for(const [os,height] of [['Android',844],['iOS',360],['iOS',500]]) {
        const c=fixture(os,height),initial=c.angle;
        c.receiveDown(pointer(1,60,0));close(c.angle,initial,'down keeps direction');
        c.moveAt(pointer(1,60,8));close(c.angle,initial,'8px jitter ignored');
        c.receiveUp(pointer(1,60,8));close(c.angle,Math.atan2(8,60),'tap aims on release');const tapped=c.angle;
        c.receiveDown(pointer(2,60,0));c.moveAt(pointer(2,60,12));
        close(c.angle,tapped+Math.atan2(12,60),'drag rotates relative to original aim');
        c.receiveUp(pointer(2,60,12));const released=c.angle;
        c.moveAt(pointer(2,80,50));close(c.angle,released,'release ends aim');
        assert.equal(c.charging,false,'aim does not charge');
        c.receiveDown(pointer(3,-60,2));c.moveAt(pointer(3,-60,-10));
        assert(c.angle-released>0&&c.angle-released<.3,'angle branch cut remains continuous');
        c.pointerCancel({getID:()=>3});assert.equal(c.tableAimDrag,null);
        const saved=c.angle;c.receiveDown(pointer(4,60,0));c.moveAt(pointer(4,-60,0));
        close(c.angle,saved,'crossing cue does not flip direction');
        c.moveAt(pointer(4,-60,12));assert(c.angle<saved,'rotation resumes after rebase');
        c.receiveUp(pointer(4,-60,12));
        const near=c.angle;c.receiveDown(pointer(5,0,0));c.moveAt(pointer(5,20,0));
        close(c.angle,near,'starting at cue rebases');c.moveAt(pointer(5,30,12));assert(c.angle>near);
        c.cancelInput();assert.equal(c.tableAimDrag,null);
        c.discardPointer();c.receiveDown(pointer(6,60,0));c.meta[8]++;
        const stale=c.angle;c.moveAt(pointer(6,60,30));close(c.angle,stale,'stale gesture rejected');
        assert.equal(c.tableAimDrag,null);
    }
    {
        const c=fixture();ball(c,1,.635,1.67);ball(c,2,1.235,1.27);ball(c,9,.675,1.47);
        assert.equal(select(c,[1,2]),2,'grazing blocker excludes nearest own ball using real ball radius');
        ball(c,9,.735,1.47);assert.equal(select(c,[1,2]),1,'clear corridor allows nearest own ball');
        ball(c,9,.675,1.47);ball(c,10,.935,1.27);
        assert.equal(select(c,[1,2]),undefined,'all own targets blocked');
        c.meta[2]=1;c.meta[3]=2;c.autoAimKey='';c.angle=.3;c.autoAim();
        close(c.angle,.3,'all blocked keeps current direction');
        assert.equal(select(c,[1,2],1),9,'stripe player targets stripes');
        assert.equal(select(c),9,'open table picks nearest ordinary ball');
        ball(c,8,.5,1.27);assert.equal(select(c),9,'open table excludes closer eight');
        ball(c,1,.635,1.67,false);ball(c,2,1.235,1.27,false);
        assert.equal(select(c,[1,2]),8,'cleared group selects eight');
        ball(c,8,.5,1.27,false);assert.equal(select(c,[1,2]),undefined,'pocketed eight excluded');
        assert.equal(select(c,[1,2],-1),undefined,'spectator has no target');
    }
    {
        const c=fixture();ball(c,1,.885,1.27);ball(c,2,.385,1.27);
        assert.equal(select(c),1,'equal distances prefer smaller ball ID');
        ball(c,1,.635,2.6);ball(c,2,.385,1.27,false);
        assert.equal(select(c),undefined,'cushion before target excludes target');
    }
    {
        const c=fixture();ball(c,1,.635,1.67);c.autoAimKey='';c.autoAim();close(c.angle,Math.PI/2,'local first aim');
        c.angle=.7;c.autoAim();close(c.angle,.7,'same local stage keeps manual direction');
        c.meta[8]++;c.autoAim();close(c.angle,Math.PI/2,'local next shot selects again');
        cc.sys.isNative=false;c.angle=.7;c.meta[8]++;c.autoAim();close(c.angle,.7,'web auto aim untouched');
    }
    {
        const c=fixture('iOS');ball(c,1,.635,1.67);ball(c,9,.935,1.27);
        // Keep presentation state separate from core memory, as in the real component.
        c.state=c.state.slice();c.pocketMatchId='match';c.playback=new AuthorityPlayback();
        const poses=()=>Array.from({length:16},(_,id)=>({id,x:c.state[id*5],y:c.state[id*5+1],active:!!c.state[id*5+4]}));
        const versions={protocol:1,physics:4,table:3,rules:1};
        const room={id:'room',matchId:'match',revision:10,turnId:1,phase:'aim',versions,ready:[true,true],deadlineMs:10000,
            snapshot:{versions,stateVersion:'1',phase:'AIM',balls:poses(),rules:{turn:0,group0:1,group1:2,winner:-1,breaking:false,foul:0,outcome:0}},trajectory:null};
        c.network={room,seat:0,connection:'connected',busy:false,serverNow:()=>0};c.autoAimKey='';
        const apply=()=>{c.applyAuthority(room);c.update(0);};
        apply();close(c.angle,Math.PI/2,'authority restore then update selects own ball');
        c.angle=.25;room.revision++;apply();close(c.angle,.25,'presence revision retains manual aim');
        c.network.connection='reconnecting';c.update(0);c.network.connection='connected';apply();
        close(c.angle,.25,'reconnect same stage retains manual aim');
        room.turnId++;room.snapshot.stateVersion='2';apply();close(c.angle,Math.PI/2,'consecutive shot selects again');
        c.angle=.25;room.snapshot.rules.turn=1;room.turnId++;room.snapshot.stateVersion='3';apply();
        close(c.angle,.25,'opponent turn does not auto aim');
        room.snapshot.rules.turn=0;room.turnId++;room.snapshot.stateVersion='4';apply();close(c.angle,Math.PI/2,'turn returns to player');
        c.angle=.25;room.phase='placement';room.snapshot.phase='BALL_IN_HAND';room.snapshot.stateVersion='5';apply();
        close(c.angle,.25,'placement waits for confirmation');
        room.phase='aim';room.snapshot.phase='AIM';room.snapshot.stateVersion='6';apply();close(c.angle,Math.PI/2,'confirmed placement auto aims');
        c.angle=.25;c.network.busy=true;room.snapshot.stateVersion='7';apply();close(c.angle,.25,'busy waits');
        c.network.busy=false;c.update(0);close(c.angle,Math.PI/2,'pending selection occurs after ACK completes');
        c.angle=.25;c.network.seat=-1;room.snapshot.stateVersion='8';apply();close(c.angle,.25,'spectator retains direction');
    }
    console.log('PASS native relative drag and auto aim: Android/iOS viewports, dead zone, real CCD occlusion, groups, authority stages and resync');
})().catch(e=>{console.error(e);process.exitCode=1;});
