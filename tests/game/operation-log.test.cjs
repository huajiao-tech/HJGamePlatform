const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const SIMULATION_ID = JSON.parse(fs.readFileSync(path.join(root, 'core/simulation-id.json'), 'utf8')).simulationId;
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));

function loader(host = () => {}) {
    const cache = {};
    const cc = { sys: { isNative: true, os: 'iOS' }, native: { reflection: { callStaticMethod() {} } } };
    const sandbox = vm.createContext({ console, setTimeout, clearTimeout, TextEncoder, billiardsHost: host });
    function load(name) {
        if (cache[name]) return cache[name];
        const output = ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
        }).outputText;
        const module = { exports: {} };
        vm.runInContext(`(function(require,module,exports){${output}\n})`, sandbox)(
            id => id === 'cc' ? cc : load(id.replace('./', '')), module, module.exports);
        return cache[name] = module.exports;
    }
    return load;
}

const nativeCalls = [];
const load = loader((...args) => nativeCalls.push(args));
const { serializeOperationLog, writeNativeOperationLog } = load('OperationLog');
const line = serializeOperationLog({
    event: 'command_submit', roomId: 'room-1', matchId: 'm-11111111111111111111111111111111', revision: 7, turnId: 2,
    seat: 0, operationId: 'op-1', command: 'shot', result: 'submitted',
    params: { directionX: .12345678, directionY: Infinity, power: .87654321, spinTop: 0,
        spinSide: -.25, token: 'secret', uid: 'private', trajectory: 'private' },
    token: 'must-not-cross', uid: 'must-not-cross', nickname: 'must-not-cross',
}, () => 1700000000000);
const parsed = JSON.parse(line);
assert.deepEqual(Object.keys(parsed), ['schema', 'clientTimeMs', 'event', 'roomId', 'matchId', 'operationId', 'revision', 'turnId', 'seat', 'command', 'result', 'params']);
assert.equal(parsed.params.directionX, .1235);
assert.equal(parsed.params.power, .8765);
assert.equal(parsed.params.directionY, undefined);
for (const privateKey of ['token', 'uid', 'nickname', 'avatar', 'payload', 'snapshot', 'trajectory']) {
    assert(!line.includes(privateKey), `forbidden field ${privateKey} must not cross the sink`);
}
const bounded = serializeOperationLog({ event: 'sdk_error', reason: 'x'.repeat(10000), params: Object.fromEntries(Array.from({length: 1000}, (_, i) => [`private${i}`, 'x'.repeat(100)])) });
assert(Buffer.byteLength(bounded, 'utf8') <= 4096);
writeNativeOperationLog({ event: 'scene_ready', result: 'ready' });
assert.equal(nativeCalls.at(-1)[0], 'operationLog');
assert.doesNotThrow(() => loader(() => { throw new Error('host failed'); })('OperationLog').writeNativeOperationLog({ event: 'sdk_error', reason: 'host_failure' }));

const { NetworkSession } = load('NetworkSession');
class Socket {
    readyState = 1; sent = [];
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close(code) { this.closeCode = code; this.readyState = 3; }
    latest() { return this.sent.at(-1); }
    respond(type, fields = {}, request = this.latest()) {
        this.onmessage({ data: JSON.stringify({ type, protocol: 2, hostContract:2, serverTimeMs: 100000,
            requestId: request?.requestId, ...fields }) });
    }
}
const versions = {protocol:2,physics:5,rules:1,table:4,simulationId:SIMULATION_ID};
function settledBall(id, x, y, active = true) {
    return { id, x, y, z: 0, active, rot: { x: 0, y: 0, z: 0, w: 1 },
        state: active ? 0 : 4, pocket: active ? -1 : 0, pocketPathIdx: 0 };
}
const waiting = { instanceId:'game-1', schema: 1, versions, id: 'room-1', matchId: 'm-11111111111111111111111111111111', revision: 1, turnId: 0,
    seats: ['alice', 'bob'], ready: [false, false], phase: 'waiting', snapshot: null, trajectory: null,
    playbackStartMs: 0, playbackEndMs: 0, deadlineMs: 0 };

function loggedSession(room = waiting, failSink = false) {
    const socket = new Socket(), events = [], logs = [];
    const session = new NetworkSession({ hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint: 'wss://localhost:8788/v2/ws', roomId: 'room-1', token: 'private' },
        event => events.push(event), () => socket, () => 100000, event => {
            if (failSink) throw new Error('sink failed');
            logs.push(JSON.parse(serializeOperationLog(event, () => 100000)));
        });
    socket.onopen();
    socket.respond('authenticated', { userId: 'alice', roomId: 'room-1', expiresAt: 400000, mode: versions, matchId: waiting.matchId, revision: 1 });
    socket.respond('state', { state: room });
    assert.equal(session.connection, 'connected');
    return { session, socket, events, logs };
}

// Result logs must use the result's match, not whichever players now occupy the room.
for (const [seats, participants, winnerSeat] of [
    [['alice', 'bob'], ['alice', 'bob'], 1],
    [['', 'bob'], ['alice', 'bob'], 0],
    [['alice', 'bob'], undefined, 0],
]) {
    const players = participants ?? seats;
    const result = { matchId: 'm-11111111111111111111111111111111', winner: players[winnerSeat], loser: players[1 - winnerSeat], reason: 'legal-eight' };
    const room = { ...waiting, revision: 12, turnId: 4, seats, participants, phase: 'finished', result,
        snapshot: { versions, stateVersion: '2', phase: 'FINISHED',
            rules: { turn: 0, group0: 1, group1: 2, breaking: false, winner: winnerSeat, foul: 0, outcome: 0 },
            balls: Array.from({ length: 16 }, (_, id) => settledBall(id, .5, 1, id === 0)) } };
    const { session, logs } = loggedSession(room);
    try {
        const log = logs.find(event => event.event === 'match_result');
        assert.equal(log.params.winnerSeat, winnerSeat, 'departures must not erase the winner from the match participants');
        assert.equal(log.revision, 12);
        assert.equal(log.turnId, 4);
        assert.equal(log.seat, seats.indexOf('alice'));
    } finally { session.destroy(false); }
}

for (const [seats, result, winnerSeat] of [
    [['bob', 'alice'], { matchId: 'match-old', winner: 'alice', loser: 'bob', reason: 'resign' }, undefined],
    [['', 'bob'], { matchId: 'match-old', winner: '', loser: '', reason: 'manual_end', status: 'cancelled' }, -1],
    [['', ''], { matchId: 'match-old', winner: '', loser: '', reason: 'play_ended', status: 'cancelled' }, -1],
]) {
    const { session, socket, logs, events } = loggedSession({ ...waiting, matchId: 'match-new', revision: 42, seats });
    try {
        for (let i = 0; i < 2; i++) {
            session.queryResult(result.matchId);
            socket.respond('result', { roomId: waiting.id, result });
        }
        const results = logs.filter(event => event.event === 'match_result');
        assert.equal(results.length, 1, 'repeated queries still log one result per match');
        assert.equal(events.filter(event => event.type === 'result').length, 2, 'host result callbacks are unchanged');
        assert.equal(results[0].matchId, result.matchId);
        assert.equal(results[0].params.winnerSeat, winnerSeat);
        for (const field of ['revision', 'turnId', 'seat']) {
            assert.equal(Object.hasOwn(results[0], field), false, `historical results must omit current ${field}`);
        }
        assert(!JSON.stringify(results).includes('alice') && !JSON.stringify(results).includes('bob'));
    } finally { session.destroy(false); }
}

for (const [reason, send] of [
    ['unsupported_game_version', socket => socket.respond('error', { code: 'unsupported_game_version' })],
    ['unsupported_server_protocol', socket => socket.respond('state', { protocol: 1, state: waiting })],
    ['invalid_server_room', socket => socket.respond('state', { state: { ...waiting, seats: ['alice', 'alice'] } })],
]) {
    const { session, socket, logs, events } = loggedSession();
    try {
        const lateMessage = socket.onmessage;
        send(socket);
        const errors = logs.filter(event => event.event === 'sdk_error');
        assert.equal(errors.length, 1);
        assert.equal(errors[0].reason, reason);
        assert.equal(errors[0].roomId, waiting.id);
        assert(events.some(event => event.type === 'error' && event.code === reason));
        assert.equal(session.connection, 'error');
        assert.equal(socket.closeCode, 3000, 'existing detach behavior is preserved');
        session.destroy(false);
        const count = logs.length;
        lateMessage({ data: JSON.stringify({ protocol: 2 }) });
        assert.equal(logs.length, count, 'destroyed sessions cannot log late errors');
    } finally { session.destroy(false); }
}

{
    const { session, socket, logs } = loggedSession();
    try {
        socket.onmessage({ data: '{"token":"private-secret", malformed' });
        assert.equal(logs.filter(event => event.event === 'sdk_error').length, 1);
        assert(!JSON.stringify(logs).includes('private-secret'), 'parse error details must not leak server payloads');
    } finally { session.destroy(false); }
}
{
    const { session, socket, events } = loggedSession(waiting, true);
    try {
        assert.doesNotThrow(() => socket.respond('error', { code: 'unsupported_game_version' }));
        assert.equal(session.connection, 'error', 'a failing sink must not suppress error handling');
        assert(events.some(event => event.type === 'error' && event.code === 'unsupported_game_version'));
    } finally { session.destroy(false); }
}

(async () => {
    const sockets = [], events = [], logs = [];
    const session = new NetworkSession({ hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint: 'wss://localhost:8788/v2/ws', roomId: 'room-1', token: 'private' },
        event => events.push(event), () => { const socket = new Socket(); sockets.push(socket); return socket; }, () => 100000,
        event => logs.push(event));
    let socket = sockets[0]; socket.onopen();
    socket.respond('authenticated', { userId: 'alice', roomId: 'room-1', expiresAt: 400000, mode: versions, matchId: waiting.matchId, revision: 1 });
    socket.respond('state', { state: {...waiting,phase:'aim',turnId:1,ready:[true,true],deadlineMs:130000,
        snapshot:{versions,stateVersion:'1',phase:'AIM',rules:{turn:0,group0:0,group1:0,breaking:true,winner:-1,foul:0,outcome:0},
        balls:Array.from({length:16},(_,id)=>settledBall(id, .1 + .1 * (id % 4), .1 + .1 * Math.floor(id / 4)))}} });
    const accepted = session.command('shot', { shot: { dx: .123456, dy: Math.sqrt(1-.123456*.123456), power: .7, top: .2, side: -.1 } });
    const first = socket.latest().command;
    socket.respond('error', { code: 'compute_busy' });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(socket.latest().command.operationId, first.operationId);
    socket.respond('ack', { ack: { operationId: first.operationId, acceptedRevision: 2 } });
    await accepted;
    const rejected = session.command('ready', { ready: true });
    socket.respond('error', { code: 'forbidden' });
    await assert.rejects(rejected, /forbidden/);
    session.updateToken('renewed-private-token');
    socket = sockets.at(-1); socket.onopen();
    socket.respond('authenticated', { userId: 'alice', roomId: 'room-1', expiresAt: 500000, mode: versions, matchId: waiting.matchId, revision: 2 });
    socket.respond('state', { state: { ...waiting, revision: 2 } });
    assert.deepEqual(logs.filter(event => event.operationId === first.operationId).map(event => event.event),
        ['command_submit', 'command_retry', 'command_ack']);
    assert.equal(logs.find(event => event.operationId === first.operationId).params.directionX, .123456,
        'network collection stays numeric until the serializer applies precision');
    assert(logs.some(event => event.event === 'command_reject' && event.reason === 'forbidden'));
    assert(logs.some(event => event.event === 'room_phase' && event.params.phase === 'waiting'));
    assert.deepEqual(logs.filter(event => event.event === 'credential_renewal').map(event => event.result),
        ['submitted', 'accepted']);
    const beforeDestroy = logs.length, late = socket.onmessage;
    session.destroy();
    late({ data: JSON.stringify({ type: 'state', protocol: 2, hostContract:2, serverTimeMs: 100000, state: waiting }) });
    assert.equal(logs.length, beforeDestroy, 'destroyed sessions cannot call the operation sink');

    assert.doesNotThrow(() => {
        const noSinkSockets = [];
        const noSink = new NetworkSession({ hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint: 'wss://localhost:8788/v2/ws', roomId: 'room-1', token: 'private' },
            () => {}, () => { const value = new Socket(); noSinkSockets.push(value); return value; }, () => 100000);
        noSink.destroy(false);
    });
    assert.doesNotThrow(() => {
        const throwing = new NetworkSession({ hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-a',generation:1,expectedUserId:'alice',endpoint: 'wss://localhost:8788/v2/ws', roomId: 'room-1', token: 'private' },
            () => {}, () => new Socket(), () => 100000, () => { throw new Error('sink failed'); });
        throwing.destroy(false);
    });

    const android = fs.readFileSync(path.join(root, 'android/sdk/src/main/java/dev/billiards/sdk/BilliardsSdk.java'), 'utf8');
    assert.match(android, /interface OperationLogSink/);
    assert.match(android, /Config\(URI serverUrl, boolean soundEnabled, OperationLogSink operationLogSink\)/);
    const androidSession = fs.readFileSync(path.join(root, 'android/sdk/src/main/java/dev/billiards/sdk/GameSession.java'), 'utf8');
    assert.match(androidSession, /writeMissingSessionStop\(\)/);
    console.log('PASS operation log allowlist, precision, size, native isolation, result context, cancellation, network errors, ordering, retry, ACK/reject and teardown fencing');
})().catch(error => { console.error(error); process.exitCode = 1; });

const prediction = JSON.parse(serializeOperationLog({ event: 'trajectory_switch', operationId: 'shot-prediction',
    params: { physicsHz: 60, computeMs: .4, authorityLatencyMs: 120, errorPx: .9, ball0ErrorPx: .9,
        finalCompared: false, viewportWidth: 1080, viewportHeight: 1920, token: 'must-not-leak' } }, () => 1000));
assert.equal(prediction.params.computeMs, .4);assert.equal(prediction.params.authorityLatencyMs, 120);
assert.equal(prediction.params.ball0ErrorPx, .9);assert.equal(prediction.params.finalCompared, false);
assert.equal(prediction.params.token, undefined);assert.ok(Buffer.byteLength(JSON.stringify(prediction)) < 4096);
