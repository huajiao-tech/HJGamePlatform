const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({storage = new Map(), backgroundResponse, effectsFail = false} = {}) {
    const sources = [], contexts = [], requests = [], globals = {};
    class AudioContext {
        state = 'suspended'; destination = {}; resumes = 0;
        constructor() { contexts.push(this); }
        async resume() { this.resumes++; this.state = 'running'; }
        async suspend() { this.state = 'suspended'; }
        async close() { this.state = 'closed'; }
        async decodeAudioData(data) { return {duration: data.name.endsWith('.mp3') ? 61.152653 : .5, name: data.name}; }
        createBufferSource() {
            const source = {starts: 0, playing: false, connect() {}, disconnect() {this.disconnected = true;},
                start() {this.starts++; this.playing = true;}, stop() {this.playing = false;}};
            sources.push(source); return source;
        }
        createGain() { return {gain: {value: 0}, connect() {}, disconnect() {this.disconnected = true;}}; }
    }
    const cc = {sys: {isNative: false, localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)}}};
    const source = fs.readFileSync(path.join(__dirname, '../assets/scripts/GameAudio.ts'), 'utf8');
    const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText;
    const mod = {exports: {}};
    vm.runInNewContext('(function(require,module,exports,globalThis){' + code + '\n})', {
        AudioContext, AbortController, URL, document: {baseURI: 'http://localhost/'}, window: {setTimeout, clearTimeout},
        fetch: async (url, options) => {
            requests.push({url, signal: options.signal});
            if (url.endsWith('.mp3') && backgroundResponse) return backgroundResponse(options.signal);
            if (!url.endsWith('.mp3') && effectsFail) throw Error('missing effects');
            return {ok: true, arrayBuffer: async () => ({name: url})};
        }
    })(id => id === 'cc' ? cc : {}, mod, mod.exports, globals);
    return {audio: new mod.exports.GameAudio(), sources, contexts, requests, globals, storage,
        background: () => sources.filter(source => source.loop), playing: () => sources.filter(source => source.playing)};
}

test('Web starts once after gesture, keeps background across short-effect cleanup and independent toggles', async () => {
    const f = fixture(); f.audio.start(); assert.equal(f.requests.length, 0);
    f.audio.gesture(); await tick();
    assert.equal(f.requests.length, 18); assert.equal(f.background().length, 1);
    const bg = f.background()[0], voice = f.audio.backgroundVoice;
    assert.equal(bg.loop, true); assert.equal(voice.gain.gain.value, .6);
    f.audio.gesture(); f.audio.start(); f.audio.stop(); await tick();
    assert.equal(f.background().length, 1); assert.equal(bg.playing, true);
    f.audio.toggle(); assert.equal(f.audio.playEffect('ball'), false); assert.equal(bg.playing, true);
    f.audio.toggle(); f.audio.toggleBackground();
    assert.equal(bg.playing, false); assert.equal(bg.disconnected, true); assert.equal(f.audio.playEffect('ball'), true);
    f.audio.toggleBackground(); await tick(); assert.equal(f.background().length, 2);
    f.audio.destroy(); assert.equal(f.contexts[0].state, 'closed'); assert.equal(f.playing().length, 0);
});

test('Web host mute and visibility stop immediately and restore one background, never old effects', async () => {
    const f = fixture(); f.audio.gesture(); await tick(); f.audio.playEffect('ball');
    f.globals.billiardsSetSoundEnabled(false); assert.equal(f.playing().length, 0);
    f.globals.billiardsSetSoundEnabled(true); await tick();
    assert.equal(f.playing().length, 1); assert.equal(f.playing()[0].loop, true);
    f.audio.setVisible(false); assert.equal(f.contexts[0].state, 'suspended'); assert.equal(f.playing().length, 0);
    f.audio.setVisible(true); await tick(); assert.equal(f.playing().length, 1);
    f.audio.endSession(); f.audio.setVisible(true); f.audio.gesture(); await tick(); assert.equal(f.playing().length, 0);
    f.audio.resetForSession(); await tick(); assert.equal(f.playing().length, 1);
    f.audio.destroy();
});

test('Web persists background choice without altering effects, and background failure is isolated', async () => {
    const storage = new Map(), f = fixture({storage}); f.audio.toggleBackground(); f.audio.destroy();
    const next = fixture({storage}); next.audio.gesture(); await tick();
    assert.equal(next.audio.backgroundStatus(), '背景音乐：关'); assert.equal(next.requests.length, 17);
    assert.equal(next.audio.playEffect('ball'), true); next.audio.destroy();
    const bad = fixture({backgroundResponse: async () => {throw Error('404');}});
    bad.audio.gesture(); await tick(); assert.equal(bad.audio.backgroundStatus(), '背景音乐不可用');
    assert.equal(bad.audio.playEffect('ball'), true); bad.audio.destroy();
    const effects = fixture({effectsFail: true}); effects.audio.gesture(); await tick();
    assert.equal(effects.audio.status(), '音效不可用'); assert.equal(effects.playing().length, 1); effects.audio.destroy();
});

test('Web loading completion cannot play after off, session stop or destroy; aborted loads may retry next session', async () => {
    for (const operation of ['toggleBackground', 'endSession', 'destroy']) {
        let complete;
        const f = fixture({backgroundResponse: () => new Promise(resolve => {complete = resolve;})});
        f.audio.gesture(); await tick(); f.audio[operation]();
        complete({ok: true, arrayBuffer: async () => ({name: 'background.mp3'})}); await tick();
        assert.equal(f.background().length, 0, operation);
        if (operation === 'endSession') {
            f.audio.resetForSession(); await tick();
            complete({ok: true, arrayBuffer: async () => ({name: 'background.mp3'})}); await tick();
            assert.equal(f.playing().length, 1);
        }
        f.audio.destroy();
    }
});
