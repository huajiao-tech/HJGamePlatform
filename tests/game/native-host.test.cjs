// Platform-boundary regression: real TS modules, fake host, no renderer claims.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const simulationId = JSON.parse(fs.readFileSync(path.join(root, 'core/simulation-id.json'), 'utf8')).simulationId;

function setup(os, bridge = true) {
    const calls = [], modules = {};
    let allowed = true;
    const sandbox = vm.createContext({ console, Float64Array });
    if (bridge) sandbox.billiardsHost = (method, ...args) => {
        calls.push(['ios', method, ...args]);
        return method === 'soundAllowed' ? allowed : method === 'soundStatus' ? 1 : undefined;
    };
    const cc = { sys: { isNative: os !== 'web', os }, native: { reflection: {
        callStaticMethod: (...args) => {
            calls.push(['android', ...args]);
            return args[1] === 'soundAllowed' ? allowed : args[1] === 'soundStatus' ? 1 : undefined;
        },
    } } };
    const renderBoundary = new Error('render boundary');
    Object.assign(cc, {
        Component: class {}, _decorator: { ccclass: () => type => type },
        Vec3: class { constructor(x, y, z) { Object.assign(this, {x, y, z}); } },
        ResolutionPolicy: { SHOW_ALL: 1 },
        director: { tick() {}, pause() {}, resume() {}, getScene: () => ({addChild() {}}) },
        AudioClip: class { refs = 0; addRef() { this.refs++; } decRef() { this.refs--; } getDuration() { return .5; } },
        AudioSource: class { play() { calls.push(['cocos', 'playSound', this.clip.name]); } stop() {} },
        Node: class { addComponent(Type) { const value = new Type(); value.node = this; return value; } destroy() {} },
        resources: { load(name, Type, callback) { callback(null, Object.assign(new Type(), {name})); } },
        view: { setDesignResolutionSize() { throw renderBoundary; } },
    });
    function load(name) {
        if (modules[name]) return modules[name];
        const code = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true },
        }).outputText;
        const module = { exports: {} };
        const fn = vm.runInContext(`(function(require, module, exports) { ${code}\n})`, sandbox);
        fn(id => id === 'cc' ? cc : name === 'EmbeddingProbe' && !['./CuePlacement', './PlatformBridge', './PlatformIdentity', './NativeHost', './GameAudio', './GameSoundEvents', './BallOrientation', './PocketDisplay', './NetworkSession', './OperationLog', './ResultFlow', './ReadyFlow', './ShotPresentation', './LocalPotStreak', './OnlinePresentation', './AuthorityState', './AuthorityPlayback'].includes(id) ? {} : load(id.replace('./', '')), module, module.exports);
        return modules[name] = module.exports;
    }
    return { load, calls, sandbox, renderBoundary, setAllowed(value) { allowed = value; sandbox.billiardsSetSoundEnabled?.(value); } };
}
for (const os of ['iOS', 'Android', 'OHOS']) {
    const env = setup(os), { callNativeHost } = env.load('NativeHost');
    callNativeHost('sceneReady', '()V');
    callNativeHost('matchChanged', '(Ljava/lang/String;)V', '{"turn":1}');
    callNativeHost('replayExported', '(Ljava/lang/String;)V', '{"schema":2}');
    if (os !== 'Android') {
        assert.deepEqual(env.calls[1], ['ios', 'matchChanged', '{"turn":1}']);
        assert.ok(env.calls.every(c => c[0] === 'ios'), 'non-Android hosts never invoke Java reflection');
    } else {
        assert.deepEqual(env.calls[1], ['android', 'dev/billiards/runtime/NativeRuntime', 'matchChanged', '(Ljava/lang/String;)V', '{"turn":1}']);
    }
    // Harmony uses Cocos audio; this fixture verifies its global host bridge.
    if (os === 'OHOS') continue;
    const audio = new (env.load('GameAudio').GameAudio)(); audio.gesture();
    assert.equal(audio.status(), '音效：开');
    const frame = [{ kind: 'CUE' }];
    const plays = () => env.calls.filter(c => c.includes('playSound') && c.at(-1) !== 'audio/background').length;
    assert.equal(audio.backgroundSource.loop, true, 'background uses its own looping source');
    audio.authority(frame); assert.equal(plays(), 1);
    audio.toggle(); audio.authority(frame); assert.equal(plays(), 1, 'mute suppresses effects');
    audio.toggle(); audio.setVisible(false); audio.authority(frame); assert.equal(plays(), 1);
    audio.setVisible(true); env.setAllowed(false); audio.authority(frame); assert.equal(plays(), 1);
    assert.equal(audio.status(), '宿主静音');
    env.setAllowed(true); audio.authority(frame); assert.equal(plays(), 2);
    audio.destroy(); audio.destroy(); audio.authority(frame); assert.equal(plays(), 2);
}
for (const os of ['Android', 'iOS']) {
    const env = setup(os);
    let ready = 0;
    env.sandbox.cocosGameRuntime = {
        context: () => ({platform: {}}),
        attach: () => () => {}, ready: () => ready++, released() {}, event() {},
    };
    const release = env.load('DynamicGameHost').bindDynamicGame(() => {});
    env.load('NativeHost').callNativeHost('sceneReady', '()V');
    assert.equal(ready, 1, `${os} dynamic Runtime takes precedence over the legacy host bridge`);
    release();
}
{
    const env = setup('iOS');
    const component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
    component.potStreak = new (env.load('LocalPotStreak').LocalPotStreak)();
    component.progressPrompt = new (env.load('OnlinePresentation').OnlineProgressPrompt)();
    component.audio = new (env.load('GameAudio').GameAudio)();
    component.sdkEpoch = 0;
    component.cancelInput = () => {};
    component.reset = () => {};
    component.installSDKBridge();
    component.audio.toggle();
    assert.equal(component.audio.status(), '音效：关');
    env.sandbox.billiardsSDKStop();
    assert.equal(component.audio.status(), '音效：关', 'stopping does not change the in-game choice');
    env.sandbox.billiardsSDKStart(null);
    assert.equal(component.audio.status(), '音效：开', 'a cached iOS scene starts audible on re-entry');
    component.audio.toggle();
    env.sandbox.billiardsSDKStart(null);
    assert.equal(component.audio.status(), '音效：开', 'every SDK start resets only the in-game choice');
    component.audio.destroy();
}
assert.throws(() => setup('iOS', false).load('NativeHost').callNativeHost('sceneReady', '()V'), /unavailable/);
const web = setup('web'); web.load('NativeHost').callNativeHost('sceneReady', '()V');
assert.equal(web.calls.length, 0);
{
    const env = setup('iOS'); env.sandbox.billiardsEmbeddedSDK = true;
    const component = new (env.load('EmbeddingProbe').EmbeddingProbe)();
    const prepared = [];
    Object.assign(component, { embeddedSDK: true, meta: new Float64Array(20), sdkEpoch: 0,
        resultFlow: new (env.load('ResultFlow').ResultFlow)(),
        core: { practice_fault: () => 0, match_ready(actor, ready) { prepared.push([actor, ready]); return 0; } },
        clearPresentation() {}, clearResults() {}, stopOperationSession() {}, startOperationSession() {},
        audio: { resetForSession() {}, stop() {}, endSession() {}, setVisible() {} }, cancelInput() {}, readMatch() {}, reset() {} });
    component.installSDKBridge();
    assert.equal(component.readyState().primaryEnabled, false, 'an embedded scene without host configuration cannot start locally');
    component.startLocal(); assert.equal(prepared.length, 0);
    env.sandbox.billiardsSDKStart(null);
    assert.equal(component.readyState().primary, 'localStart', 'the independent Host explicitly requests an offline match');
    assert.equal(component.readyState().primaryEnabled, true);
    component.startLocal(); assert.deepEqual(prepared, [[0, 1], [1, 1]], 'use the existing shared-device match, not a fabricated online room');
    component.meta[0] = 1;
    assert.equal(component.readyState().showReady, false, 'starting the local match reveals the playable table');
    component.meta[0] = 0;
    env.sandbox.billiardsSDKStop();
    assert.equal(component.readyState().primaryEnabled, false, 'stop revokes the explicit local start');
    env.sandbox.billiardsSDKStart(undefined);
    assert.equal(component.readyState().primaryEnabled, false, 'missing or malformed host configuration does not opt into local play');
    env.sandbox.billiardsSDKStart(null);
    component.connectHost({});
    assert.equal(component.readyState().primaryEnabled, false, 'invalid online credentials cannot fall back to local play');
    env.sandbox.billiardsSDKStart(null);
    let connected;
    component.connectNetwork = () => { connected = component.networkConfig; };
    const legacy = { endpoint: 'wss://test.example/ws', roomId: 'room', token: 'credential', entry: 'join' };
    env.sandbox.billiardsSDKStart(legacy);
    assert.equal(connected, undefined, 'legacy online configuration cannot bypass the V2 contract');
    const config = { hostContract: 2, environment: 'test', appId: '10000001', mgId: '20000001', module: 'billiards',
        endpoint: 'wss://test.example/v2/ws', roomId: 'room', token: 'credential', sessionId: 'session',
        clientId: 'client', generation: 1, expectedUserId: 'alice' };
    const context = { generation: 1, environment: config.environment, appId: config.appId, mgId: config.mgId,
        roomId: config.roomId, userId: config.expectedUserId, sessionId: config.sessionId };
    assert.equal(component.platformBridge.dispatch({schema: 2, type: 'load', context, payload: config}), true);
    assert.equal(connected.roomId, 'room', 'a real host request continues through the normal network validation');
    component.networkConfig = undefined; component.network = undefined;
    assert.equal(component.readyState().primaryEnabled, false, 'losing online state must not revive a previous offline request');
}
for (const os of ['iOS', 'Android', 'web']) {
    const env = setup(os);
    // Exercise scene host setup up to the renderer, without constructing Cocos UI.
    const component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
    component.potStreak = new (env.load('LocalPotStreak').LocalPotStreak)();
    component.progressPrompt = new (env.load('OnlinePresentation').OnlineProgressPrompt)();
    component.platformBridge = { dispatch() { return true; }, event(value) { return {schema:2,...value}; }, context: os === 'Android' ? {generation:1} : undefined };
    component.isValid = true;
    component.networkCommand = () => {};
    assert.throws(() => component.onLoad(), error => error === env.renderBoundary);
    assert.equal(typeof env.sandbox.billiardsNetworkCommand, 'undefined');
    assert.equal(env.calls.filter(c => c.includes('networkConfiguration')).length, os === 'Android' ? 1 : 0);
    component.networkConfig = {module:'billiards'};
    component.meta = new Float64Array(20);
    component.applyAuthority = () => {};
    const room = { id: 'room', matchId: 'match', revision: 7, phase: 'aim',
        trajectory: { operationId: 'shot', frames: ['large private payload'] } };
    component.emitNetworkHost({ type: 'state', room });
    const network = env.calls.filter(c => c.includes('networkChanged'));
    assert.equal(network.length, os === 'Android' ? 1 : 0);
    if (network.length) {
        const data = JSON.parse(network[0].at(-1));
        assert.equal(data.schema, 2);
        assert.equal(data.room.operationId, 'shot');
        assert.equal(data.room.trajectory, undefined);
    }
    const matches = env.calls.filter(c => c.includes('matchChanged'));
    assert.equal(matches.length, os === 'web' ? 0 : 1);
    if (matches.length) {
        const data = JSON.parse(matches[0].at(-1));
        assert.equal(data.roomId, 'room');
        assert.equal(data.matchId, 'match');
    }
    if (os === 'iOS') assert.ok(env.calls.every(c => c[0] === 'ios'));
}
console.log('PASS iOS/Android host dispatch, callback payloads, missing bridge, audio restart/mute/visibility/destruction, web isolation');

for (const os of ['Android', 'iOS', 'web']) {
    for (const [userId, seat] of [['alice', 0], ['bob', 1], ['viewer', -1]]) {
        const env = setup(os), component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
        const {LocalPotStreak} = env.load('LocalPotStreak');
        const {OnlineProgressPrompt} = env.load('OnlinePresentation');
        Object.assign(component, {platformBridge:{event:v=>({schema:2,...v})}, isValid: true, potStreak: new LocalPotStreak(), progressPrompt: new OnlineProgressPrompt(),
            meta: new Float64Array(20),
            resultFlow: new (env.load('ResultFlow').ResultFlow)(), resultVisible: true, panel: '', unsupported: '',
            network: {userId, seat, connection: 'connected', serverNow: () => Date.now(), synchronize() {}},
            audio: new (env.load('GameAudio').GameAudio)(), cancelInput() {}, discardPointer() {},
            applyAuthority(room) { this.lastAppliedTurn = room.snapshot?.rules.turn; this.networkGeometryReady = room.phase === 'aim'; }, drainSDKCommands() {},
            playback: {skipSoundHistory() {}}});
        let pendingRoom;
        component.ensurePresentation = () => ({ receive(next) { pendingRoom = next; } });
        let room = {id: 'room', matchId: 'm-streak', revision: 1, turnId: 1, phase: 'aim', seats: ['alice', 'bob'],
            ready: [true, true], versions: {protocol: 1, physics: 4, rules: 1, table: 3},
            snapshot: {stateVersion: '1', phase: 'AIM', rules: {turn: 0, foul: 0, group0: 1, group1: 2},
                balls: Array.from({length: 16}, (_, id) => ({id, active: true}))}};
        function send(next) {
            room = next; component.network.room = room;
            const previousCount = component.potStreak.count;
            component.networkEvent({type: 'state', room});
            assert.equal(component.potStreak.count, previousCount, 'receipt alone does not advance the visible streak');
            component.presentAuthority(pendingRoom);
            return component.progressPrompt.observe(room, seat, 'connected', Date.now());
        }
        function shoot(ball, foul = 0, turn = 0) {
            const after = JSON.parse(JSON.stringify(room.snapshot));
            after.stateVersion = String(Number(after.stateVersion) + 1); after.balls[ball].active = false;
            after.rules.foul = foul; after.rules.turn = turn; after.phase = foul ? 'BALL_IN_HAND' : 'AIM';
            send({...room, phase: 'playing', revision: room.revision + 1, snapshot: after,
                trajectory: {operationId: `shot-${room.turnId}`, turnId: String(room.turnId),
                    expectedVersion: room.snapshot.stateVersion, after, frames: [{kind: 'POCKET', ball}]}});
            return send({...room, phase: foul ? 'placement' : 'aim', turnId: room.turnId + 1,
                revision: room.revision + 1, snapshot: after, trajectory: null});
        }
        send(room); assert.ok(!shoot(1).includes('连杆'));
        const own = seat === 0 && os !== 'web';
        assert.equal(shoot(2).includes('2连杆'), own, 'only the own native online client sees the notice');
        assert.equal(component.potStreak.count, own ? 2 : 0);
        const callbacksBefore = env.calls.length;
        assert.ok(env.calls.every(call => !call.some(value => typeof value === 'string' && value.includes('连杆'))), 'notice is never sent to a host/broadcast bridge');
        component.installSDKBridge();
        env.sandbox.billiardsSDKVisibility(false); assert.ok(!shoot(3).includes('连杆'), 'hidden settlement never queues a notice');
        env.sandbox.billiardsSDKVisibility(true); assert.ok(!send({...room, revision: room.revision + 1}).includes('连杆'), 'foreground sync does not replay hidden settlement');
        assert.equal(shoot(4).includes('4连杆'), own, 'unbroken in-memory streak survives a visible/hidden interval');
        component.networkEvent({type: 'connection', state: 'reconnecting'});
        assert.equal(component.potStreak.count, 0);
        send({...room, revision: room.revision + 1});
        assert.ok(!shoot(5).includes('连杆'), 'reconnect restarts with one successful stroke');
        assert.ok(!shoot(6, 3, 1).includes('连杆'), 'own foul with a pot cannot notify the future-turn player');
        assert.equal(component.potStreak.count, 0);
        component.clearResults(); assert.equal(component.potStreak.count, 0);
        assert.ok(env.calls.length >= callbacksBefore);
    }
}
console.log('PASS native streak state integration: recipient identity, settled order, visibility, reconnect and unchanged host payloads');

// Keep the real applyAuthority path: a valid authoritative pot can still fail
// to restore locally. That failure must own the central prompt, not the streak.
for (const os of ['Android', 'iOS']) {
    for (const restoreSecond of [true, false]) {
        const env = setup(os), component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
        let now = 10000, restored = true;
        env.sandbox.Date = class extends Date {static now() {return now;}};
        Object.assign(component, {platformBridge:{event:v=>({schema:2,...v})}, isValid: true, meta: new Float64Array(20), state: new Float64Array(80),
            pocketMatchId: 'm-streak', resultVisible: true, panel: '', unsupported: '',
            potStreak: new (env.load('LocalPotStreak').LocalPotStreak)(),
            progressPrompt: new (env.load('OnlinePresentation').OnlineProgressPrompt)(),
            resultFlow: new (env.load('ResultFlow').ResultFlow)(),
            audio: new (env.load('GameAudio').GameAudio)(),
            core: {practice_physics_version: () => 4, practice_table_version: () => 3,
                practice_fault: () => 0, restoreSettled: () => restored},
            network: {userId: 'alice', seat: 0, connection: 'connected', serverNow: () => now},
            cancelInput() {}, drainSDKCommands() {}, logAuthorityGeometry() {}, playback: {set() {}}});
        // This fixture inspects restoration after display; playback sequencing
        // itself is covered by shot-presentation.test.cjs.
        component.ensurePresentation = () => ({ receive(next) { component.presentAuthority(next); } });
        const notices = [], notify = component.progressPrompt.notifyStreak.bind(component.progressPrompt);
        component.progressPrompt.notifyStreak = (count, time) => {notices.push(count); notify(count, time);};
        let room = {id: 'room', matchId: 'm-streak', revision: 1, turnId: 1, phase: 'aim', seats: ['alice', 'bob'],
            ready: [true, true], versions: {protocol: 1, physics: 4, rules: 1, table: 3},
            snapshot: {stateVersion: '1', phase: 'AIM',
                rules: {turn: 0, foul: 0, group0: 0, group1: 0, breaking: true, winner: -1, outcome: 0},
                balls: Array.from({length: 16}, (_, id) => ({id, x: .5, y: 1, active: true}))}};
        function send(next) {
            now += 100; room = next; component.network.room = room;
            component.networkEvent({type: 'state', room});
            return component.progressPrompt.observe(room, 0, 'connected', now);
        }
        function shoot(ball) {
            const before = room.snapshot, turnId = room.turnId;
            const after = JSON.parse(JSON.stringify(before));
            after.stateVersion = String(Number(before.stateVersion) + 1);
            after.balls[ball].active = false; after.rules.breaking = false;
            if (ball === 2) {after.rules.group0 = 1; after.rules.group1 = 2;}
            send({...room, phase: 'playing', revision: room.revision + 1, snapshot: after,
                trajectory: {operationId: `shot-${turnId}`, turnId: String(turnId),
                    expectedVersion: before.stateVersion, after, frames: [{kind: 'POCKET', ball}]}});
            if (ball === 2) restored = restoreSecond;
            return send({...room, phase: 'aim', revision: room.revision + 1, turnId: turnId + 1,
                snapshot: after, trajectory: null});
        }
        send(room); assert.ok(!shoot(1).includes('连杆'));
        assert.equal(shoot(2), restoreSecond ? '2连杆' : '服务器球位无法恢复');
        assert.equal(component.potStreak.count, 2, 'local restoration never changes the authoritative pot count');
        assert.deepEqual(notices, restoreSecond ? [2] : [], 'failed restoration must not send a streak notice');
        if (!restoreSecond) {
            assert.equal(component.networkGeometryReady, false);
            assert.equal(component.ready(), false, 'a restoration failure blocks shooting');
            now += 2000;
            assert.ok(!component.progressPrompt.observe(room, 0, 'connected', now).includes('连杆'));
            restored = true;
            assert.ok(!send({...room, revision: room.revision + 1}).includes('连杆'),
                'recovered state synchronization never replays the suppressed notice');
            assert.equal(shoot(3), '3连杆', 'the next confirmed successful stroke can notify normally');
        }
    }
}
console.log('PASS real authority restoration: normal second-pot notice, error priority, blocked input, no replay and continued counting');

for (const os of ['Android', 'iOS']) {
    for (const boundary of ['first-state', 'new-match', 'seat-change', 'reconnect', 'renewal', 'reset-failure']) {
        for (const phase of ['aim', 'placement']) {
            const env = setup(os), component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
            let now = 10000, restored = true, resetAllowed = true;
            env.sandbox.Date = class extends Date {static now() {return now;}};
            Object.assign(component, {platformBridge:{event:v=>({schema:2,...v})}, isValid: true, meta: new Float64Array(20), state: new Float64Array(80),
                pocketMatchId: '', rotations: [], pockets: {reset() {}}, resultVisible: true, panel: '', unsupported: '',
                potStreak: new (env.load('LocalPotStreak').LocalPotStreak)(),
                progressPrompt: new (env.load('OnlinePresentation').OnlineProgressPrompt)(),
                resultFlow: new (env.load('ResultFlow').ResultFlow)(), audio: new (env.load('GameAudio').GameAudio)(),
                core: {practice_physics_version: () => 4, practice_table_version: () => 3,
                    match_reset_config: () => resetAllowed ? 1 : 0, practice_fault: () => 0, restoreSettled: () => restored},
                network: {userId: 'alice', seat: 0, connection: 'synchronizing', serverNow: () => now},
                cancelInput() {}, drainSDKCommands() {}, logAuthorityGeometry() {}, refreshGeometry() {}, readState() {}});
            component.ensurePresentation = () => ({ receive(next) { component.presentAuthority(next); } });
            let room = {id: 'room', matchId: 'm-first', revision: 1, turnId: 1, phase: 'aim', seats: ['alice', 'bob'],
                ready: [true, true], deadlineMs: 30000, versions: {protocol: 1, physics: 4, rules: 1, table: 3},
                snapshot: {stateVersion: '1', phase: 'AIM', rules: {turn: 0, foul: 0, group0: 1, group1: 2, winner: -1},
                    balls: Array.from({length: 16}, (_, id) => ({id, x: .5, y: 1, active: true}))}};
            const connection = state => {
                component.network.connection = state; component.networkEvent({type: 'connection', state});
            };
            const state = () => {component.network.room = room; component.networkEvent({type: 'state', room});};
            if (boundary !== 'first-state') {
                state(); connection('connected');
                component.progressPrompt.observe(room, 0, 'connected', now);
                component.inform('上一状态的错误'); now += 100;
            }
            if (boundary === 'new-match' || boundary === 'reset-failure') room.matchId = 'm-next';
            if (boundary === 'seat-change') {
                component.network.seat = 1; room.seats = ['bob', 'alice']; room.snapshot.rules.turn = 1;
            }
            if (boundary === 'reconnect') connection('reconnecting');
            if (boundary === 'renewal') component.networkEvent({type: 'credential-required'});
            connection('synchronizing');
            room = {...room, revision: room.revision + 1, phase,
                snapshot: {...room.snapshot, phase: phase === 'placement' ? 'BALL_IN_HAND' : 'AIM'}};
            restored = false; resetAllowed = boundary !== 'reset-failure';
            state();
            const message = boundary === 'reset-failure' ? '不支持当前球桌版本' : '服务器球位无法恢复';
            assert.ok(component.message.startsWith(message));
            connection('connected'); // The real transport emits this AFTER applying the room.
            assert.equal(component.progressPrompt.observe(room, component.network.seat, 'connected', now), message,
                `${os}/${boundary}/${phase}: no render was required between the context switch and restoration error`);
            assert.equal(component.networkGeometryReady, false);
            assert.equal(component.ready(), false); assert.equal(component.placing(), false);
            assert.equal(component.progressPrompt.observe(room, component.network.seat, 'connected', now + 1999), message);
            now += 2000;
            assert.ok(!component.progressPrompt.observe(room, component.network.seat, 'connected', now).includes(message));
            restored = resetAllowed = true; room.revision++; state();
            assert.equal(component.networkGeometryReady, true, 'a later restored authority is usable');
            assert.ok(!component.progressPrompt.observe(room, component.network.seat, 'connected', now).includes('连杆'));
        }
    }
}
console.log('PASS Android/iOS authority error matrix: first state, match/seat switches, reconnect, renewal, reset rejection, aim/placement, exact expiry and recovery');

// Reauthenticate on the existing socket: an unchanged room revision is filtered
// by the real NetworkSession, so a cleared pre-shot baseline cannot be rebuilt.
for (const renewalAt of ['before-first-shot', 'between-pots', 'during-playback', 'settled-during-renewal', 'after-reconnect', 'reconnect-during-playback']) {
    const env = setup('Android'), component = Object.create(env.load('EmbeddingProbe').EmbeddingProbe.prototype);
    let now = 100000, credentialTimer;
    Object.assign(env.sandbox, {
        Date: class extends Date {static now() {return now;}},
        setTimeout(fn, ms) {if (ms > 60000) credentialTimer = fn; return 1;}, clearTimeout() {},
    });
    Object.assign(component, {platformBridge:{event:v=>({schema:2,...v})}, isValid: true, meta: new Float64Array(20),
        potStreak: new (env.load('LocalPotStreak').LocalPotStreak)(),
        progressPrompt: new (env.load('OnlinePresentation').OnlineProgressPrompt)(),
        resultFlow: new (env.load('ResultFlow').ResultFlow)(), resultVisible: true, panel: '', unsupported: '',
        audio: new (env.load('GameAudio').GameAudio)(), cancelInput() {}, drainSDKCommands() {},
        applyAuthority(room) {this.networkGeometryReady = room.phase === 'aim';}});
    // Exercise the real socket renewal with each accepted room displayed;
    // ShotPresentation's delayed queue has its own playback regression suite.
    component.ensurePresentation = () => ({ receive(next) { component.presentAuthority(next); } });
    const createSocket = () => ({readyState: 1, sent: [], send(raw) {this.sent.push(JSON.parse(raw));}, close() {this.readyState = 3;}});
    let socket = createSocket();
    const events = [], versions = {protocol: 1, physics: 4, rules: 1, table: 3, simulationId};
    let room = {schema: 1, versions, id: 'room', matchId: 'm-11111111111111111111111111111111',
        revision: 1, turnId: 1, phase: 'aim', seats: ['alice', 'bob'], ready: [true, true],
        playbackStartMs: 0, playbackEndMs: 0, deadlineMs: 130000, trajectory: null,
        snapshot: {versions, stateVersion: '1', phase: 'AIM',
            rules: {turn: 0, foul: 0, group0: 0, group1: 0, breaking: true, winner: -1, outcome: 0},
            balls: Array.from({length: 16}, (_, id) => ({id, x: .5, y: 1, active: true}))}};
    const session = new (env.load('NetworkSession').NetworkSession)(
        {hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint: 'wss://localhost:8788/v2/ws', roomId: 'room', token: 'test'},
        event => {
            assert.notEqual(event.type, 'error', event.code);
            events.push(event); component.networkEvent(event);
        }, () => {socket=createSocket();return socket;}, () => now);
    component.network = session;
    const reply = (type, fields, request = socket.sent.at(-1)) => socket.onmessage({data: JSON.stringify({
        type, protocol: 2, hostContract:2, serverTimeMs: now, requestId: request?.requestId, ...fields})});
    const authenticate = () => reply('authenticated', {userId: 'alice', roomId: 'room', expiresAt: 1000000,
        mode: versions, matchId: room.matchId, revision: room.revision});
    const state = () => reply('state', {state: room});
    const renew = () => {
        const states = events.filter(event => event.type === 'state').length;
        credentialTimer();
        session.updateToken('replacement'); socket.onopen(); authenticate(); state();
        assert.equal(session.connection, 'connected');
        assert.equal(events.filter(event => event.type === 'state').length, states,
            'same-revision renewal does not emit a replacement room state');
        now += 2500; // Allow the existing login-status notice to expire.
    };
    const reconnect = () => {
        const states = events.filter(event => event.type === 'state').length;
        socket.onclose({code: 1006});
        assert.equal(component.potStreak.count, 0, 'a real disconnect clears the previous streak');
        socket = createSocket(); session.synchronize(); socket.onopen(); authenticate(); state();
        assert.equal(session.connection, 'connected');
        assert.equal(events.filter(event => event.type === 'state').length, states,
            'same-revision reconnect also filters the duplicate room event');
        now += 2500;
    };
    const shoot = ball => {
        const before = room.snapshot, turnId = room.turnId;
        const after = JSON.parse(JSON.stringify(before));
        after.stateVersion = String(Number(before.stateVersion) + 1);
        after.balls[ball].active = false; after.rules.breaking = false;
        room = {...room, phase: 'playing', revision: room.revision + 1, snapshot: after,
            playbackStartMs: 100000, playbackEndMs: 101000, deadlineMs: 0,
            trajectory: {matchId: room.matchId, operationId: `shot-${turnId}`, turnId: String(turnId),
                expectedVersion: before.stateVersion, after, duration: 1, respotEight: false,
                frames: [
                    {sequence: 1, time: 0, kind: 'CUE', ball: 0, other: -1, balls: before.balls},
                    {sequence: 2, time: 1, kind: 'POCKET', ball, other: -1, balls: after.balls},
                    {sequence: 3, time: 1, kind: 'SETTLED', ball: -1, other: -1, balls: after.balls},
                ]}};
        state();
        assert.equal(component.progressPrompt.observe(room, 0, session.connection, now), '');
        if (ball === 1 && renewalAt === 'during-playback') renew();
        if (ball === 1 && renewalAt === 'reconnect-during-playback') reconnect();
        if (ball === 2 && renewalAt === 'settled-during-renewal') {
            credentialTimer(); session.updateToken('replacement'); socket.onopen(); authenticate();
            // The renewed sync returns the NEW settled revision, not the cached playing revision.
        }
        room = {...room, phase: 'aim', revision: room.revision + 1, turnId: turnId + 1, deadlineMs: 131000};
        state();
        return component.progressPrompt.observe(room, 0, session.connection, now);
    };
    try {
        socket.onopen(); authenticate(); state();
        component.progressPrompt.observe(room, 0, session.connection, now);
        if (renewalAt === 'before-first-shot') renew();
        assert.ok(!shoot(1).includes('连杆'));
        assert.equal(component.potStreak.count, renewalAt === 'reconnect-during-playback' ? 0 : 1,
            'the first break counts during renewal, but reentering playback never infers the shooter');
        if (renewalAt === 'between-pots') renew();
        if (renewalAt === 'after-reconnect') reconnect();
        const reset = renewalAt.includes('reconnect');
        const second = shoot(2);
        if (reset) {
            assert.ok(!second.includes('连杆'));
            assert.equal(component.potStreak.count, 1, 'the first post-reconnect pot must be counted');
        } else assert.equal(second, '2连杆', 'the second successful stroke must announce two');
        assert.equal(shoot(3), reset ? '2连杆' : '3连杆');
        session.synchronize(); state();
        assert.equal(component.potStreak.count, reset ? 2 : 3, 'ordinary same-revision synchronization does not recount');
    } finally { session.destroy(false); }
}
console.log('PASS real credential renewal/reconnect: first break, settled streak, in-flight shots and duplicate room synchronization');
