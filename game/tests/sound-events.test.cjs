const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const modules = {};
function load(name) {
    if (modules[name]) return modules[name];
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../assets/scripts', name + '.ts'), 'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    const mod = {exports:{}};
    vm.runInNewContext('(function(require,module,exports){' + code + '\n})')(id => load(id.replace('./','')),mod,mod.exports);
    return modules[name] = mod.exports;
}
const {GameSoundEvents} = load('GameSoundEvents');
const balls = () => Array.from({length:16},(_,id)=>({id,x:id/10,y:0,active:true}));
function room(phase='aim', turn=1, actor=0, breaking=false) {
    return {id:'r',instanceId:'i',matchId:'m',revision:turn*10,turnId:turn,phase,seats:['a','b'],ready:[true,true],
        snapshot:{stateVersion:'v'+turn,phase:'AIM',rules:{turn:actor,breaking,foul:0},balls:balls()}};
}
function stroke(before, ids, retain=true) {
    const after = JSON.parse(JSON.stringify(before)); after.turnId++; after.revision += 2; after.phase='aim';
    after.snapshot.stateVersion='v'+after.turnId;after.snapshot.rules.breaking=false;
    if(!retain) after.snapshot.rules.turn=1-before.snapshot.rules.turn;
    for(const id of ids)after.snapshot.balls[id].active=false;
    const playing = {...after,phase:'playing',turnId:before.turnId,revision:before.revision+1,
        trajectory:{operationId:'op'+before.turnId,turnId:String(before.turnId),expectedVersion:before.snapshot.stateVersion,
            after:after.snapshot,respotEight:false,frames:ids.map((ball,i)=>({kind:'POCKET',ball,sequence:i+1,time:i/10}))}};
    return {playing,after};
}
function fixture(){const sounds=[];return {sounds,events:new GameSoundEvents(name=>sounds.push(name))};}
test('new rack once, no first-turn reminder; actor change waits for playback settlement',()=>{
    const f=fixture(), waiting=room('waiting');waiting.snapshot=null;
    f.events.observeRoom(waiting,'a',0,true);
    const first=room('aim',1,0,true);f.events.observeRoom(first,'a',0,true);f.events.observeRoom(first,'a',0,true);
    assert.deepEqual(f.sounds,['rack']);
    const other=room('aim',2,1);f.events.observeRoom(other,'a',0,true);
    const {playing,after}=stroke(other,[],false);f.events.observeRoom(playing,'a',0,true);
    assert.deepEqual(f.sounds,['rack']);f.events.observeRoom(after,'a',0,true);f.events.observeRoom(after,'a',0,true);
    assert.deepEqual(f.sounds,['rack','you_are_turn']);
});
test('spectators and first/reconnect snapshots never receive personal turn/rack reminders',()=>{
    for(const seat of [-1,0]) {const f=fixture();f.events.observeRoom(room('aim',4,0,true),'a',seat,true);
        f.events.suspend();f.events.observeRoom(room('aim',5,0),'a',seat,true);assert.deepEqual(f.sounds,[]);}
});
test('countdown crosses 7.5 once; placement to aim, duplicates and hidden crossings do not replay',()=>{
    const f=fixture();f.events.observeRoom(room('placement'),'a',0,true);f.events.tick(20,true);f.events.tick(7.5,true);f.events.tick(7,true);
    f.events.observeRoom(room('aim'),'a',0,true);f.events.tick(6,true);assert.deepEqual(f.sounds,['clock']);
    f.events.observeRoom(room('aim',2),'a',0,true);f.events.tick(25,true);f.events.tick(7,false);f.events.tick(6,true);
    assert.deepEqual(f.sounds,['clock']);f.events.suspend();f.events.observeRoom(room('aim',3),'a',0,true);f.events.tick(5,true);
    assert.deepEqual(f.sounds,['clock']);
});
test('legal multi-pot announces amazing; next retained legal stroke announces combo only after settling',()=>{
    const f=fixture(), first=room();f.events.observeRoom(first,'a',0,true);
    let s=stroke(first,[1,2]);f.events.observeRoom(s.playing,'a',0,true);assert.deepEqual(f.sounds,[]);
    f.events.observeRoom(s.after,'a',0,true);assert.deepEqual(f.sounds,['amazing']);
    s=stroke(s.after,[3,4]);f.events.observeRoom(s.playing,'a',0,true);f.events.observeRoom(s.after,'a',0,true);
    f.events.observeRoom(s.after,'a',0,true);assert.deepEqual(f.sounds,['amazing','combo']);
});
test('fouls, white ball, respotted eight, spectators and hidden strokes never announce a stale celebration',()=>{
    for(const scenario of ['foul','white','eight','spectator','hidden']) {
        const f=fixture(), first=room(); const seat=scenario==='spectator'?-1:0;
        f.events.observeRoom(first,'a',seat,true);
        const s=stroke(first,scenario==='white'?[0]:scenario==='eight'?[8]:[1,2]);
        if(scenario==='foul') s.after.snapshot.rules.foul=1;
        if(scenario==='eight'){s.playing.trajectory.respotEight=true;s.after.snapshot.balls[8].active=true;}
        f.events.observeRoom(s.playing,'a',seat,true);f.events.observeRoom(s.after,'a',seat,scenario!=='hidden');
        f.events.observeRoom(s.after,'a',seat,true);assert.deepEqual(f.sounds,[],scenario);
    }
});
test('results are once per match, role-correct, and hidden results never replay',()=>{
    const f=fixture();f.events.presentResult('one','win',true);f.events.presentResult('one','win',true);
    f.events.presentResult('two','loss',true);f.events.presentResult('three','spectator',true);
    f.events.presentResult('four','win',false);f.events.presentResult('four','win',true);
    assert.deepEqual(f.sounds,['win','lose']);f.events.reset();f.events.presentResult('one','win',true);
    assert.deepEqual(f.sounds,['win','lose','win']);
});
test('shared-device local rack, countdown, multi-pot and result are presentation-only',()=>{
    const f=fixture(), meta=new Float64Array(20), state=new Float64Array(80);
    for(let id=0;id<16;id++)state[id*5+4]=1;
    meta[4]=-1;meta[14]=30;f.events.observeLocal(meta,state,true);
    meta[0]=1;meta[7]=1;meta[8]=1;f.events.observeLocal(meta,state,true);
    meta[14]=7;f.events.tick(7,true);assert.deepEqual(f.sounds,['rack','clock']);
    meta[0]=2;meta[9]=1;f.events.observeLocal(meta,state,true);
    meta[0]=1;meta[7]=0;meta[8]=2;state[9]=state[14]=0;f.events.observeLocal(meta,state,true);
    assert.deepEqual(f.sounds,['rack','clock','amazing']);
    meta[0]=4;meta[4]=0;meta[8]=3;f.events.observeLocal(meta,state,true);f.events.observeLocal(meta,state,true);
    assert.equal(f.sounds.filter(x=>x==='win').length,1);
});
