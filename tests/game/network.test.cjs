const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const modules = {};
const timerDelays = [];
function load(name) {
    if (modules[name]) return modules[name];
    const source = fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, console, setTimeout: (fn, ms) => { timerDelays.push(ms); return setTimeout(fn, ms); }, clearTimeout, require: id => load(id.replace('./', '')) });
    return modules[name] = module.exports;
}
const { validateRoom } = load('AuthorityState');
const { AuthorityPlayback } = load('AuthorityPlayback');
const { NetworkSession } = load('NetworkSession');
const v2 = (user='alice') => ({hostContract:2,environment:'test',appId:'app-a',mgId:'1001',module:'billiards',sessionId:'session-a',clientId:'client-fixed',generation:1,expectedUserId:user});
const {SIMULATION_ID}=load('SimulationIdentity');
const versions = { protocol: 1, physics: 4, rules: 1, table: 3, simulationId:SIMULATION_ID };
function poses(x, active = true) { return Array.from({ length: 16 }, (_, id) => ({ id, x: id ? .6 : x, y: id ? 1 : .5, active: id === 0 || id === 1 && active })); }
const snapshot = { versions, stateVersion: '2', phase: 'AIM', rules: { turn: 1, group0: 0, group1: 0, breaking: false, winner: -1, foul: 0, outcome: 0 }, balls: poses(.4, false) };
const frames = [
    [0, 'CUE', .3, true], [1, 'BALL_CONTACT', .5, true], [1, 'CUSHION_CONTACT', .5, true],
    [2, 'SAMPLE', .45, true], [3, 'POCKET', .4, false], [3, 'SETTLED', .4, false],
].map(([time, kind, x, active], i) => ({ sequence: i + 1, time, kind, ball: 0, other: 1, balls: poses(x, active) }));
const room = { schema: 1, versions, id: 'test-room', matchId: 'm-11111111111111111111111111111111', revision: 6, turnId: 1, seats: ['alice', 'bob'], ready: [true, true], phase: 'playing', snapshot,
    trajectory: { matchId: 'm-11111111111111111111111111111111', operationId: 'shot-1', turnId: '1', expectedVersion: '1', after: snapshot, frames, duration: 3, respotEight: false }, playbackStartMs: 1000, playbackEndMs: 4000, deadlineMs: 0 };
assert.equal(validateRoom(room, 'test-room'), room);
for(const key of ['protocol','physics','rules','table','simulationId']) {
    const mismatch=structuredClone(room);mismatch.versions[key]=99;
    assert.throws(()=>validateRoom(mismatch,'test-room'),/unsupported_game_version/);
}
const modern = structuredClone(room);
for (const versions of [modern.versions, modern.snapshot.versions, modern.trajectory.after.versions]) { versions.physics = 4; versions.table = 3; }
assert.equal(validateRoom(modern, 'test-room'), modern);
const mixed = structuredClone(modern); mixed.snapshot.versions = { protocol: 1, physics: 3, rules: 1, table: 2 };
assert.throws(() => validateRoom(mixed, 'test-room'), /invalid_server_snapshot/);
const invalidPair = structuredClone(modern); invalidPair.versions.physics = 3;
assert.throws(() => validateRoom(invalidPair, 'test-room'), /unsupported_game_version/);
const profiled = structuredClone(room);
profiled.profiles = [{nickname:'玩家甲',avatarUrl:'https://example.com/a.png'},null];
assert.equal(validateRoom(profiled, 'test-room'), profiled);
for (const profile of [{nickname:123,avatarUrl:''}, {nickname:'x'.repeat(65),avatarUrl:''},
    {nickname:'ok',avatarUrl:'http://example.com/a'}, {nickname:'bad\nname',avatarUrl:''}]) {
    const bad = structuredClone(room); bad.profiles = [profile, null];
    assert.throws(() => validateRoom(bad, 'test-room'));
}
const vacated = structuredClone(profiled); vacated.seats[0] = '';
assert.throws(() => validateRoom(vacated, 'test-room'), 'empty seat cannot retain old profile');
for (const mutation of [r => r.revision = Infinity, r => r.versions.physics = 99, r => r.trajectory.frames[2].time = .5, r => r.trajectory.frames[3].balls[0].x = NaN, r => r.playbackEndMs++]) {
    const bad = structuredClone(room); mutation(bad); assert.throws(() => validateRoom(bad, 'test-room'));
}
const player = new AuthorityPlayback(), out = new Float64Array(80);
player.attach(frames, 3, true);
assert.equal(player.sample(0, out)[0].kind, 'CUE');
player.sample(.5, out); assert.equal(out[0], .4);
assert.equal(player.sample(1, out).length, 2, 'all same-time collision events retained'); assert.equal(out[0], .5);
player.sample(1.5, out); assert.equal(out[0], .475, 'collision reverses interpolation segment');
player.sample(1.3, out); assert.equal(out[0], .475, 'clock correction cannot rewind');
player.sample(2.999, out); assert.equal(out[9], 1, 'active until pocket timestamp');
player.sample(3, out); assert.equal(out[9], 0); assert.equal(room.phase, 'playing', 'player cannot authorize next turn');
assert.equal(player.sample(4, out).length, 0, 'events play only once');
const resumed = new AuthorityPlayback(); resumed.attach(frames, 3, true); resumed.seek(1.5);
assert.equal(resumed.sample(1.5, out).length, 0, 'reconnect skips historical audio');

class Socket {
    readyState = 1; sent = []; onopen = null; onclose = null; onmessage = null; onerror = null;
    send(raw) { this.sent.push(JSON.parse(raw)); }
    close(code) { this.closeCode = code; this.readyState = 3; }
    latest() { return this.sent.at(-1); }
    response(type, fields = {}, request = this.latest()) { this.onmessage({ data: JSON.stringify({ type, protocol: 2, hostContract: 2, serverTimeMs: 100000, requestId: request?.requestId, ...(type === 'authenticated' ? { mode: { protocol: 1, physics: 4, rules: 1, table: 3, simulationId:SIMULATION_ID }, matchId: 'm-11111111111111111111111111111111', revision: 1 } : {}), ...fields }) }); }
}
(async () => {
    const sockets = [], events = [];
    let now = 100000;
    const session = new NetworkSession({ ...v2(), endpoint: 'wss://localhost:8788/v2/ws', roomId: room.id, token: 'private' }, e => events.push(e), () => { const s = new Socket(); sockets.push(s); return s; }, () => now);
    try {
        let s = sockets[0]; s.onopen(); assert.equal(s.latest().hostContract, 2); assert.equal(s.latest().sessionId, 'session-a'); assert.equal(s.latest().clientId,'client-fixed');
        s.response('authenticated', { userId: 'alice', roomId: room.id, expiresAt: 400000 });
        const waiting = { ...room, revision: 1, turnId: 0, phase: 'waiting', snapshot: null, trajectory: null, playbackStartMs: 0, playbackEndMs: 0 };
        s.response('state', { state: waiting }); assert.equal(session.connection, 'connected');
        const pending = session.command('ready', { ready: true }); const original = s.latest().command;
        await assert.rejects(session.command('shot'), /not_ready/);
        now += 5000; session.synchronize(); assert.equal(timerDelays.at(-1), 7000, 'new sync must not postpone an older unacknowledged operation timeout');
        s.response('state', { state: waiting });
        s.onclose({ code: 1006 }); session.synchronize(); s = sockets[1];
        s.onopen(); s.response('authenticated', { userId: 'alice', roomId: room.id, expiresAt: 400000 });
        s.response('state', { state: { ...waiting, revision: 5 } });
        assert.deepEqual(s.latest().command, original, 'uncertain command is retried unchanged');
        s.response('ack', { ack: { operationId: original.operationId, acceptedRevision: 2 } }); await pending;
        assert.equal(session.room.revision, 5, 'old acknowledgment cannot replace current state');
        s.response('state', { state: { ...waiting, revision: 2 } }, null); assert.equal(session.room.revision, 5);
        s.response('error', { code: 'sync_unavailable' }, null);
        assert.equal(session.connection, 'reconnecting', 'post-ACK sync failure must recover instead of waiting forever');
        session.synchronize(); s = sockets[2]; s.onopen(); s.response('authenticated', { userId: 'alice', roomId: room.id, expiresAt: 400000 }); s.response('state', { state: { ...waiting, revision: 5 } });
        s.onclose({ code: 4001 }); assert.equal(session.connection, 'credential-required');
        session.updateToken('replacement'); s = sockets[3]; s.onopen(); assert.equal(s.latest().token, 'replacement');
        s.response('authenticated', { userId: 'alice', roomId: room.id, expiresAt: 400000 }); s.response('state', { state: { ...waiting, revision: 5 } });
        assert.equal(session.connection, 'connected');
        s.response('state', { state: { ...waiting, revision: 6, matchId: 'm-22222222222222222222222222222222' } }, null);
        assert.equal(session.room.matchId, 'm-22222222222222222222222222222222', 'higher room revision may introduce a new match');
        s.response('state', { state: { ...waiting, revision: 5 } }, null);
        assert.equal(session.room.matchId, 'm-22222222222222222222222222222222', 'old match push cannot revert a rematch');
        const readyNext = session.command('ready', {ready:true}), nextCommand = s.latest().command;
        assert.equal(nextCommand.matchId, 'm-22222222222222222222222222222222', 'commands fence their match identity');
        s.response('ack',{ack:{operationId:nextCommand.operationId,acceptedRevision:7}}); await readyNext;
        const busyCommand = session.command('ready', {ready:false}), firstAttempt = s.latest().command;
        s.response('error', {code:'compute_busy'});
        assert.equal(session.connection, 'connected', 'pool saturation keeps the WebSocket open');
        await new Promise(resolve => setTimeout(resolve, 120));
        assert.deepEqual(s.latest().command, firstAttempt, 'busy retry preserves the operation ID and body');
        assert.equal(sockets.length, 4, 'busy retry does not reconnect');
        s.response('ack', {ack:{operationId:firstAttempt.operationId,acceptedRevision:8}}); await busyCommand;
        session.queryResult('m-11111111111111111111111111111111');
        s.response('result',{roomId:room.id,result:{matchId:'m-11111111111111111111111111111111',winner:'alice',loser:'bob',reason:'resign'}});
        assert.equal(events.at(-1).type,'result', 'historical result is independent of current room state');
        let queryFailures = 0;
        const beforeQueryError = events.length;
        session.queryResult('missing-history', () => queryFailures++);
        s.response('error', {code:'not_found'});
        assert.equal(queryFailures, 1);
        assert.equal(events.length, beforeQueryError, 'optional result UI failure must not become a room-not-found notice');
        assert.equal(session.connection, 'connected');
        session.queryResult('missing-host-history'); s.response('error', {code:'not_found'});
        assert.equal(events.at(-1).code, 'not_found', 'existing host query error contract is unchanged');
        const identity = s.sent.find(message=>message.type==='auth').clientId;
        s.response('state',{state:{...waiting,revision:7,matchId:'m-22222222222222222222222222222222',seatSessions:[identity,'client-b']}},null);
        assert.equal(session.seat,0);
        s.response('state',{state:{...waiting,revision:8,matchId:'m-22222222222222222222222222222222',seatSessions:['replacement','client-b']}},null);
        assert.equal(session.seat,-1,'replacement client takes control of the same user seat');
        await assert.rejects(session.command('resign'),/not_ready/);
        if (s.latest().command?.kind === 'join') s.response('error', { code: 'forbidden' });
        const end = session.command('end_match'); assert.equal(s.latest().command.kind, 'end_match', 'captain identity can end an old match after reconnect');
        s.response('ack', { ack: { operationId: s.latest().command.operationId, acceptedRevision: 9 } }); await end;
        session.queryResult('destroyed-history', () => queryFailures++);
        const queryRequest = s.latest().requestId;
        const count = events.length; const callback = s.onmessage; session.destroy(); session.destroy();
        callback({data:JSON.stringify({protocol:2,type:'error',requestId:queryRequest,serverTimeMs:100000,code:'not_found'})});
        assert.equal(queryFailures, 1, 'query callback is fenced after session destruction');
        assert.equal(s.closeCode,3001,'explicit host destruction requests a fenced seat exit');
        callback({ data: JSON.stringify({ protocol: 2, type: 'state', serverTimeMs: 100000, state: waiting }) }); assert.equal(events.length, count, 'destroyed session suppresses stale callbacks');
    } finally { session.destroy(); }
    const viewers = [], observed = [];
    const observer = new NetworkSession({ ...v2('viewer'), endpoint: 'wss://localhost:8788/v2/ws', roomId: room.id, token: 'private' }, e => observed.push(e), () => { const s = new Socket(); viewers.push(s); return s; }, () => now);
    try {
        let s = viewers[0]; s.onopen(); s.response('authenticated', { userId: 'viewer', roomId: room.id, expiresAt: 400000 });
        assert.equal(s.latest().type, 'watch', 'load observes until an explicit join');
        s.response('state', { state: room });
        assert.equal(observer.connection, 'connected'); assert.equal(observer.seat, -1);
        await assert.rejects(observer.command('shot', { shot: { dx: 0, dy: 1, power: .5, top: 0, side: 0 } }), /not_ready/);
        await assert.rejects(observer.command('ready', { ready: true }), /not_ready/);
        observer.synchronize(); assert.equal(s.latest().type, 'watch'); s.response('state', { state: room });
        s.onclose({ code: 1006 }); observer.synchronize(); s = viewers[1]; s.onopen();
        s.response('authenticated', { userId: 'viewer', roomId: room.id, expiresAt: 400000 });
        s.response('state', { state: room }); assert.equal(observer.seat, -1);
        const waiting = { ...room, revision: 10, turnId: 0, phase: 'waiting', snapshot: null, trajectory: null, playbackStartMs: 0, playbackEndMs: 0, seats: ['', ''], ready: [false, false] };
        s.response('state', { state: waiting }, null);
        const join = observer.command('join'); const command = s.latest().command;
        s.response('ack', { ack: { operationId: command.operationId, acceptedRevision: 11 } }); await join;
        s.response('state', { state: { ...waiting, revision: 11, seats: ['viewer', ''] } }, null);
        assert.equal(observer.seat, 0, 'only committed join grants a player seat');
        s.response('state', { state: { ...waiting, revision: 12 } }, null);
        assert.equal(observer.seat, -1); assert.equal(observer.connection, 'connected', 'leaving seat retains observation');
        const observerSocketCount = viewers.length;
        s.onclose({code:4002});
        assert.equal(observer.connection, 'left', 'closed PHP game terminates old WebSocket identity');
        observer.synchronize();
        assert.equal(viewers.length, observerSocketCount, 'closed game does not reconnect');
    } finally { observer.destroy(); }
    const rejectedSockets = [], rejectedEvents = [];
    const rejected = new NetworkSession({ ...v2(), endpoint: 'wss://localhost:8788/v2/ws', roomId: room.id, token: 'private', mode: { protocol: 1, physics: 3, rules: 1, table: 2, simulationId:SIMULATION_ID } }, e => rejectedEvents.push(e), () => { const s = new Socket(); rejectedSockets.push(s); return s; }, () => now);
    try {
        const s = rejectedSockets[0]; s.onopen(); assert.equal(s.latest().hostContract, 2);
        s.response('error', { code: 'unsupported_game_version' });
        assert.equal(rejected.connection, 'error'); assert(rejectedEvents.some(e => e.code === 'unsupported_game_version'));
        rejected.synchronize(); rejected.updateToken('new-token'); assert.equal(rejectedSockets.length, 1, 'unsupported client must not reconnect automatically');
    } finally { rejected.destroy(); }
    const leavingSockets = [];
    const leaving = new NetworkSession({ ...v2('viewer'), endpoint: 'wss://localhost:8788/v2/ws', roomId: room.id, token: 'private' }, () => {}, () => { const s = new Socket(); leavingSockets.push(s); return s; }, () => now);
    try {
        const s = leavingSockets[0]; s.onopen();
        s.response('authenticated', { userId: 'viewer', roomId: room.id, expiresAt: 400000 });
        const vacant = { ...room, revision: 1, phase: 'waiting', snapshot: null, trajectory: null, playbackStartMs: 0, playbackEndMs: 0, seats: ['', ''], ready: [false, false] };
        s.response('state', { state: vacant });
        const join = leaving.command('join'), joinOp = s.latest().command;
        const departure = leaving.leave();
        assert.equal(departure, leaving.leave(), 'concurrent leave requests coalesce');
        s.response('ack', { ack: { operationId: joinOp.operationId, acceptedRevision: 2 } });
        await join; await Promise.resolve();
        assert.notEqual(s.latest().command?.kind, 'leave', 'queued leave waits for committed join state after its ACK');
        s.response('state', { state: { ...vacant, revision: 2, seats: ['viewer', ''] } }, null);
        await Promise.resolve(); await Promise.resolve();
        const leaveOp = s.latest().command; assert.equal(leaveOp.kind, 'leave');
        s.response('ack', { ack: { operationId: leaveOp.operationId, acceptedRevision: 3 } });
        assert.equal(await departure, 'left', 'only the actual leave receipt reports successful departure');
        const unconfirmed = leaving.leave();
        const rejected = assert.rejects(unconfirmed, /session_destroyed|not_ready/);
        leaving.destroy(); await rejected;
    } finally { leaving.destroy(); }
    const {validateNetworkConfig}=load('NetworkSession');
    for(const legacy of [{entry:'create'},{endpoint:'ws://localhost:8788/ws'},{hostContract:1},{expectedUserId:undefined}])
        assert.throws(()=>validateNetworkConfig({...v2(),endpoint:'wss://localhost:8788/v2/ws',roomId:room.id,token:'private',...legacy}),/invalid_network_config/);
    if (process.argv.includes('--transport-only')) { console.log('PASS authority versions, playback, retries and session fencing; Wasm restore NOT RUN (portable native restore tested separately)'); return; }
    const { instance } = await WebAssembly.instantiate(fs.readFileSync(path.join(root, 'build/wasm/billiards-core.wasm')), {});
    const core = instance.exports; core.practice_reset();
    const before = new Float64Array(core.memory.buffer, core.practice_state(), 80).slice(), staging = new Float64Array(core.memory.buffer, core.practice_restore_buffer(), 80);
    staging.set(before); staging[0] = NaN;
    assert.equal(core.practice_restore_settled(2, 2, core.practice_restore_buffer(), 80), 0);
    assert.deepEqual(new Float64Array(core.memory.buffer, core.practice_state(), 80), before, 'rejected network geometry must not mutate live core');
    staging.set(before); assert.equal(core.practice_restore_settled(2, 2, core.practice_restore_buffer(), 80), 1);
    console.log('PASS authority validation, collision/pocket interpolation, no rewind/replayed audio, uncertain retry, old ACK fence, stale callback suppression, atomic Wasm geometry restore');
})().catch(error => { console.error(error); process.exitCode = 1; });
