const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
function fixture(os, platform = {}, currentState, storage = new Map()) {
    const voices = [], pending = [], backgrounds = [], backgroundPending = [], handlers = new Set();
    let detached = 0;
    class AudioSource {
        playing = false; starts = 0;
        play() { this.playing = true; this.starts++; }
        stop() { this.playing = false; }
    }
    class Node {
        constructor(name) { this.name = name; }
        addComponent(Type) { const value = new Type(); value.node = this; (this.name === 'BilliardsBackground' ? backgrounds : voices).push(value); return value; }
        destroy() { this.destroyed = true; }
    }
    const load = (name, _type, callback) => (name === 'audio/background' ? backgroundPending : pending).push((error, clip) => callback(error,
        clip && {name: name.split('/').pop(), getDuration: () => .5, refs: 0, addRef() { this.refs++; }, decRef() { this.refs--; }, ...clip}));
    const globals = { cocosGameRuntime: {
        context: () => ({ bundleName: 'billiards', platform }),
        state: () => currentState,
        attach(handler) { handlers.add(handler); return () => { handlers.delete(handler); detached++; }; }
    }, hjGameBundle: { name: 'billiards' } };
    const cc = { AudioSource, AudioClip: class {}, Node, sys: { isNative: true, os, platform: os, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } },
        director: { getScene: () => ({ addChild() {} }) }, resources: { load } };
    const source = fs.readFileSync(path.join(__dirname, '../assets/scripts/GameAudio.ts'), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext('(function(require,module,exports,globalThis){' + code + '\n})')(
        id => { if (id === 'cc') return cc; assert.equal(id, './GameResources'); return { gameResources: { load } }; }, mod, mod.exports, globals);
    return { audio: new mod.exports.GameAudio(), voices, pending, backgrounds, backgroundPending, storage,
        emit: event => [...handlers].forEach(handler => handler(event)), detached: () => detached };
}

test('named effects reserve physical/UI/notice lanes and honor notification priority', () => {
    const f = fixture('Android'); f.audio.gesture(); f.pending.forEach(callback => callback(null, {}));
    for (let i=0;i<20;i++) f.audio.playEffect('ball');
    f.audio.playEffect('button'); f.audio.playEffect('amazing');
    assert.equal(f.voices.filter(v=>v.playing).length,8);
    assert.equal(f.voices[6].clip.name,'button'); assert.equal(f.voices[7].clip.name,'amazing');
    assert.equal(f.audio.playEffect('clock'),true); assert.equal(f.voices[7].clip.name,'clock');
    assert.equal(f.audio.playEffect('rack'),false);assert.equal(f.audio.playEffect('win'),true);
    assert.equal(f.audio.playEffect('combo'),false);assert.equal(f.voices[7].clip.name,'win');
    f.audio.stop();assert(f.voices.every(v=>!v.playing));f.audio.destroy();
});

test('cue power, explicit cue intensity and operation/sequence identity survive authority switching', () => {
    const f = fixture('iOS'); f.audio.gesture();f.pending.forEach(callback=>callback(null,{}));
    const cue={sequence:1,time:0,kind:'CUE',strength:1,balls:[{id:0,x:0,y:0}]};
    const frames=[cue,{sequence:2,time:.01,kind:'SAMPLE',balls:[{id:0,x:0,y:.1}]}];
    f.audio.prepareShot('one',true,frames);f.audio.authority([cue]);assert.equal(f.voices[0].clip.name,'cue_strong');
    f.audio.prepareShot('one',true,frames);f.audio.authority([cue]);assert.equal(f.voices.reduce((n,v)=>n+v.starts,0),1);
    const weak={...cue,strength:.2};f.audio.prepareShot('two',false,undefined,.2);f.audio.authority([weak]);assert.equal(f.voices[1].clip.name,'cue');
    f.audio.setVisible(false);f.audio.prepareShot('three',false,undefined,1);f.audio.authority([cue]);
    f.audio.setVisible(true);f.audio.authority([cue]);assert.equal(f.voices.reduce((n,v)=>n+v.starts,0),2);
    f.audio.prepareShot('four',false);f.audio.authority([weak]);assert.equal(f.voices[0].clip.name,'cue');
    f.audio.destroy();
});

test('aim wheel requires movement and 50ms spacing; mute drops instead of queues', () => {
    const f=fixture('Android');f.audio.gesture();f.pending.forEach(callback=>callback(null,{}));
    f.audio.aimWheel(2,0);f.audio.aimWheel(2,1);f.audio.aimWheel(2,2);f.audio.aimWheel(2,3);
    assert.equal(f.voices[6].starts,0);f.audio.aimWheel(2,4);assert.equal(f.voices[6].clip.name,'aim_wheel_short');
    f.audio.aimWheel(20,5);assert.equal(f.voices[6].starts,1);f.audio.aimWheel(4,54);
    assert.equal(f.voices[6].clip.name,'aim_wheel_long');f.emit({type:'setAudio',enabled:false});
    f.audio.aimWheel(20,104);f.emit({type:'setAudio',enabled:true});assert.equal(f.voices[6].starts,2);f.audio.destroy();
});
for (const os of ['Android', 'iOS', 'OPENHARMONY']) {
    test(`${os}: Cocos effects honor host mute, pause, volume and destruction without Native sound bridges`, () => {
        const f = fixture(os); f.audio.gesture();
        assert.equal(f.voices.length, 8);
        assert.equal(f.pending.length, 17, '17 short effects use their own loader');
        f.audio.authority([{ kind: 'CUE', strength: .1 }]);
        assert.equal(f.voices.some(voice => voice.playing), false, 'unloaded effects are dropped');
        f.emit({ type: 'pause' }); f.pending.forEach(callback => callback(null, {}));
        f.audio.authority([{ kind: 'CUE', strength: .1 }]); assert.equal(f.voices.some(voice => voice.playing), false);
        f.emit({ type: 'resume' }); assert.equal(f.voices.some(voice => voice.playing), false, 'resume never replays old effects');
        f.audio.authority([{ kind: 'CUE', strength: .1 }]); assert.equal(f.voices[0].playing, true);
        f.emit({ type: 'setAudio', enabled: false }); assert.equal(f.voices.some(voice => voice.playing), false);
        f.audio.authority([{ kind: 'CUE', strength: .1 }]); assert.equal(f.voices[0].starts, 1);
        f.emit({ type: 'platform', event: 'set-audio', payload: { enabled: true, volume: .5 } });
        f.audio.authority([{ kind: 'CUE', strength: .1 }]); assert.equal(f.voices[0].volume, .05);
        f.emit({ type: 'platform', event: 'set-audio', payload: { volume: 0 } });
        f.audio.authority([{ kind: 'CUE', strength: .1 }]); assert.equal(f.voices[0].starts, 2);
        f.audio.destroy(); f.audio.destroy();
        assert.equal(f.detached(), 1); assert(f.voices.every(voice => !voice.playing && voice.node.destroyed));
        f.pending.forEach(callback => callback(null, {})); f.audio.resetForSession();
        assert.equal(f.voices[0].starts, 2);
    });
    test(`${os}: initial host mute prevents lazy effects from starting`, () => {
        const f = fixture(os, { soundEnabled: false }); f.audio.gesture();
        assert.equal(f.voices.length, 0); assert.equal(f.audio.status(), '宿主静音');
        f.emit({ type: 'setAudio', enabled: true }); f.audio.gesture();
        assert.equal(f.voices.length, 8); f.audio.destroy();
    });
}

for (const os of ['Android', 'iOS', 'OPENHARMONY']) test(`${os}: late initialization honors an already-paused/muted host`, () => {
    const f = fixture(os, {}, { paused: true, soundEnabled: false, volume: .2 });
    f.audio.gesture(); f.audio.authority([{ kind: 'CUE', strength: .1 }]);
    assert.equal(f.voices.length, 0); assert.equal(f.audio.status(), '宿主静音'); f.audio.destroy();
});


test('presentation event IDs avoid prediction and authority sequence collisions and stay bounded', () => {
    const f=fixture('Android');f.audio.gesture();f.pending.forEach(callback=>callback(null,{}));f.audio.prepareShot('same',false);
    f.audio.authority([{sequence:8,presentationSequence:1,kind:'CUSHION_CONTACT',strength:.5}]);
    f.audio.authority([{sequence:8,presentationSequence:2,kind:'BALL_CONTACT',strength:.5}]);
    assert.equal(f.voices.reduce((n,v)=>n+v.starts,0),2);
    for(let i=3;i<1000;i++)f.audio.authority([{sequence:8,presentationSequence:i,kind:'BALL_CONTACT',strength:.5}]);
    assert.ok(f.audio.heard.size<=256);f.audio.destroy();
});

for (const os of ['Android', 'iOS', 'OPENHARMONY']) test(`${os}: background loops independently and obeys host/session lifetime`, () => {
    const f = fixture(os);
    f.audio.start(); assert.equal(f.backgroundPending.length, 1);
    f.backgroundPending[0](null, {});
    const bg = f.backgrounds[0], clip = bg.clip;
    assert.equal(bg.loop, true); assert.equal(bg.volume, .6); assert.equal(bg.starts, 1);
    f.audio.start(); f.audio.gesture(); f.audio.stop();
    assert.equal(bg.starts, 1); assert.equal(bg.playing, true, 'short effect cleanup preserves background');
    f.pending.forEach(callback => callback(null, {}));
    f.audio.toggle(); assert.equal(bg.playing, true); assert.equal(f.audio.playEffect('ball'), false);
    f.audio.toggle(); f.audio.toggleBackground();
    assert.equal(bg.playing, false); assert.equal(f.audio.playEffect('ball'), true);
    f.audio.toggleBackground(); assert.equal(bg.starts, 2);
    f.emit({ type: 'pause' }); assert.equal(bg.playing, false);
    f.emit({ type: 'resume' }); assert.equal(bg.starts, 3);
    f.emit({ type: 'setAudio', enabled: false }); assert.equal(bg.playing, false);
    f.emit({ type: 'setAudio', enabled: true }); assert.equal(bg.playing, true);
    f.emit({ type: 'platform', event: 'set-audio', payload: { volume: 0 } }); assert.equal(bg.playing, false);
    f.emit({ type: 'platform', event: 'set-audio', payload: { volume: .5 } }); assert.equal(bg.volume, .3);
    f.audio.endSession(); f.audio.setVisible(true); f.audio.start(); assert.equal(bg.playing, false);
    f.audio.resetForSession(); assert.equal(bg.playing, true);
    f.audio.destroy(); assert.equal(bg.playing, false); assert.equal(bg.node.destroyed, true); assert.equal(clip.refs, 0);
});

test('background preference survives sessions, with independent errors and fenced late loads', () => {
    const storage = new Map(), f = fixture('iOS', {}, undefined, storage);
    f.audio.start(); f.audio.toggleBackground(); f.backgroundPending[0](null, {});
    assert.equal(f.backgrounds.length, 0, 'turning off while loading cannot start playback');
    f.audio.resetForSession(); assert.equal(f.audio.backgroundStatus(), '背景音乐：关');
    const next = fixture('iOS', {}, undefined, storage); next.audio.start();
    assert.equal(next.backgroundPending.length, 0); next.audio.toggleBackground();
    next.backgroundPending[0](new Error('missing background'));
    assert.equal(next.audio.backgroundStatus(), '背景音乐不可用');
    next.pending.forEach(callback => callback(null, {})); assert.equal(next.audio.playEffect('ball'), true);
    next.audio.destroy(); f.audio.destroy();
    const late = fixture('Android'); late.audio.start(); late.audio.endSession();
    late.backgroundPending[0](null, {}); assert.equal(late.backgrounds.length, 0);
    late.audio.resetForSession(); const callback = late.backgroundPending[1]; late.audio.destroy();
    callback(null, {}); assert.equal(late.backgrounds.length, 0);
});

test('background starts only when host permits, and optional storage failures do not break toggling', () => {
    const storage = { get() { throw Error('denied'); }, set() { throw Error('denied'); } };
    const f = fixture('Android', {soundEnabled: false}, undefined, storage);
    f.audio.start(); assert.equal(f.backgroundPending.length, 0);
    f.emit({type: 'setAudio', enabled: true}); assert.equal(f.backgroundPending.length, 1);
    f.audio.toggleBackground(); assert.equal(f.audio.backgroundStatus(), '背景音乐：关'); f.audio.destroy();
});
