const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
function load(name) {
    const module = { exports: {} };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts', name + '.ts'), 'utf8'),
        { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, { module, exports: module.exports });
    return module.exports;
}
const { ResultFlow } = load('ResultFlow'), { readyFlow } = load('ReadyFlow');
const result = { matchId: 'm1', winner: 'a', loser: 'b', reason: 'legal-eight' };
const room = (phase = 'finished', matchId = 'm1', extras = {}) => ({ id: 'room', matchId, phase, seats: ['a', 'b'], ready: [false, false],
    profiles: [{ nickname: '甲', avatarUrl: 'https://a/a.png' }, { nickname: '乙', avatarUrl: 'https://a/b.png' }],
    participants: phase === 'waiting' ? ['', ''] : ['a', 'b'], result: phase === 'finished' ? { ...result, matchId } : undefined, ...extras });
const finished = (user = 'a', seat = 0) => { const flow = new ResultFlow(); flow.observe(room(), user, seat, 1); return flow; };
const next = flow => flow.nextAction(true, false);

test('only authoritative final results; win/loss/spectator, seat order, cached original identities', () => {
    for (const [user, seat, outcome] of [['a', 0, 'win'], ['b', 1, 'loss'], ['viewer', -1, 'spectator']]) {
        const f = new ResultFlow();
        f.observe(room('playing', 'm1', { result, snapshot: { rules: { winner: 0 } } }), user, seat, 1);
        assert.equal(f.card, undefined, 'future final snapshot during playback is not a result');
        f.observe(room('finished', 'm1', { seats: ['', 'b'], profiles: [null, null] }), user, seat, 2);
        assert.equal(f.card.outcome, outcome); assert.equal(f.card.winner, 0);
        assert.deepEqual(Array.from(f.card.names), ['甲', '乙']);
        f.observe(room('waiting', 'm2', { seats: ['c', 'b'], profiles: [{ nickname: '新人', avatarUrl: '' }, null] }), user, seat, 3);
        assert.deepEqual(Array.from(f.card.names), ['甲', '乙'], 'next round cannot replace result identities');
    }
    const f = new ResultFlow(); f.observe(room('finished', 'm1', { profiles: [null, null] }), 'a', 0, 1);
    assert.deepEqual(Array.from(f.card.names), ['玩家 1', '玩家 2']);
});
test('countdown begins on first display; duplicate state/resume never resets or redisplays', () => {
    const f = finished(); assert.equal(f.seconds(90000), 10);
    f.present(90000); f.present(94000); assert.equal(f.seconds(94000), 6);
    f.observe(room(), 'a', 0, 94500); assert.equal(f.seconds(94500), 6);
    f.present(100000); assert.equal(f.card, undefined); assert.equal(f.transition.pendingReady, false);
    assert.equal(next(f).kind, 'rematch');
    f.observe(room(), 'a', 0, 101000); assert.equal(f.card, undefined);
});
test('captain close or ready rematches exactly once; ACK alone never advances ready state', () => {
    for (const prepare of [false, true]) {
        const f = finished(); f.dismiss(prepare);
        const command = next(f); assert.equal(command.kind, 'rematch'); assert.equal(next(f), undefined);
        f.observe(room(), 'a', 0, 2); assert.equal(next(f), undefined, 'ACK without new room must keep waiting');
        f.observe(room('waiting', 'm2'), 'a', 0, 3);
        const ready = next(f);
        if (prepare) {
            assert.equal(ready.kind, 'ready'); assert.equal(ready.ready, true); assert.equal(ready.matchId, 'm2');
            assert.equal(next(f), undefined);
            f.observe(room('waiting', 'm2', { ready: [true, false] }), 'a', 0, 4);
        } else assert.equal(ready, undefined);
        assert.equal(f.transition, undefined);
        assert.equal(f.rejected(command), false, 'state-before-ACK and stale rejection are harmless');
    }
});
test('noncaptain pre-ready intent is cancellable, single use and never a green ready check', () => {
    const f = finished('b', 1); f.dismiss(true); assert.equal(next(f), undefined);
    let ready = readyFlow({ online: true, roomPhase: 'finished', seat: 1, seats: ['a', 'b'], ready: [true, true], connected: true,
        busy: false, coreReady: true, loading: false, resultTransition: f.transition });
    assert.equal(ready.primary, 'cancelQueuedReady'); assert.match(ready.status, /随后自动准备/);
    f.chooseReady(false); assert.equal(f.transition.pendingReady, false);
    f.chooseReady(true); f.observe(room('waiting', 'm2'), 'b', 1, 3);
    assert.equal(f.nextAction(false, false), undefined, 'disconnect waits for recovery');
    assert.equal(f.nextAction(true, true), undefined, 'existing command owns the network queue');
    assert.equal(next(f).kind, 'ready');
    f.observe(room('waiting', 'm2', { ready: [false, true] }), 'b', 1, 4);
    assert.equal(next(f), undefined); assert.equal(f.transition, undefined);
    f.observe(room('waiting', 'm3'), 'b', 1, 5); assert.equal(next(f), undefined);
});
test('cancel after ready was submitted waits for confirmation then sends false once', () => {
    const f = finished('b', 1); f.dismiss(true); f.observe(room('waiting', 'm2'), 'b', 1, 2);
    next(f); f.chooseReady(false); assert.equal(next(f), undefined);
    f.observe(room('waiting', 'm2', { ready: [false, true] }), 'b', 1, 3);
    const cancel = next(f); assert.equal(cancel.ready, false); assert.equal(next(f), undefined);
    f.observe(room('waiting', 'm2'), 'b', 1, 4); assert.equal(f.transition, undefined);
});
test('independent dialogs survive remote rematch; latest room actions and spectator isolation', () => {
    for (const prepare of [false, true]) {
        const f = finished('b', 1), card = f.card; f.present(10);
        f.observe(room('waiting', 'm2'), 'b', 1, 20); assert.equal(f.card, card);
        f.dismiss(prepare); const command = next(f);
        if (prepare) { assert.equal(command.kind, 'ready'); assert.equal(command.matchId, 'm2'); }
        else assert.equal(command, undefined);
    }
    const f = finished('viewer', -1); f.dismiss(true);
    assert.equal(next(f), undefined); assert.ok(f.transition);
    f.observe(room('waiting', 'm2'), 'viewer', -1, 2); assert.equal(next(f), undefined);
});
test('empty finished room offers explicit join after manual or timed close, never auto seating', () => {
    for (const timed of [false, true]) {
        const f = finished('viewer', -1); f.present(10);
        if (timed) f.present(10010); else f.dismiss(false);
        const input = { online: true, roomPhase: 'finished', seat: -1, ready: [false, false],
            connected: true, busy: false, coreReady: true, loading: false };
        for (const seats of [['a', 'b'], ['a', ''], ['', 'b']]) {
            f.observe(room('finished', 'm1', { seats }), 'viewer', -1, 10011);
            assert.equal(readyFlow({ ...input, seats, resultTransition: f.transition }).primary, null,
                'a remaining captain must still own rematch');
        }
        f.observe(room('finished', 'm1', { seats: ['', ''], profiles: [null, null] }), 'viewer', -1, 10012);
        const empty = { ...input, seats: ['', ''], resultTransition: f.transition };
        const state = readyFlow(empty);
        assert.equal(state.showReady, true); assert.equal(state.primary, 'join');
        assert.equal(state.primaryLabel, '加入新一局'); assert.equal(state.primaryEnabled, true);
        assert.equal(state.secondary, null); assert.doesNotMatch(state.status, /等待队长/);
        assert.equal(next(f), undefined, 'close/countdown and empty seats cannot submit join, ready or rematch');
        for (const unavailable of [{ connected: false }, { busy: true }, { coreReady: false }]) {
            assert.equal(readyFlow({ ...empty, ...unavailable }).primaryEnabled, false);
        }
        f.observe(room('waiting', 'm2', { seats: ['viewer', ''] }), 'viewer', 0, 10013);
        assert.equal(f.transition, undefined); assert.equal(next(f), undefined, 'joining does not auto-ready');
        assert.equal(readyFlow({ ...input, roomPhase: 'waiting', seat: 0, seats: ['viewer', ''],
            resultTransition: f.transition }).primary, 'ready');
    }
});
test('rejections need explicit retry, newer started matches, seat loss and lifecycle clear intent', () => {
    const f = finished(); f.dismiss(true); const command = next(f);
    assert.equal(f.rejected(command), true); assert.equal(next(f), undefined); assert.equal(f.transition.failed, true);
    f.retry(); assert.equal(next(f).kind, 'rematch');
    f.observe(room('waiting', 'm2'), 'a', -1, 4); assert.equal(next(f), undefined);
    for (const phase of ['aim', 'playing', 'placement']) {
        const g = finished(); g.observe(room('waiting', 'm2'), 'a', 0, 2); g.observe(room(phase, 'm2'), 'a', 0, 3);
        assert.equal(g.card, undefined); assert.equal(g.transition, undefined);
    }
    for (const clear of [f => f.clear(), f => f.observe(room('waiting', 'm2', { id: 'other' }), 'a', 0, 2),
        f => f.observe(room('waiting', 'm2'), 'new-user', -1, 2)]) {
        const g = finished(); g.dismiss(true); clear(g); assert.equal(g.card, undefined); assert.equal(next(g), undefined);
    }
});
test('only tracked previous game is queried; authoritative cancellation notice lasts 5 seconds', () => {
    for (const [reason, text] of [['manual_end', '队长已结束本局'], ['new_instance', '玩法已重新开启'], ['engine_mode_mismatch', '玩法已重新开启'], ['play_ended', '玩法已结束']]) {
        const f = new ResultFlow(); f.observe(room('aim'), 'a', 0, 1); f.observe(room('waiting', 'm2'), 'a', 0, 2);
        assert.equal(f.takeQuery(false, 3), undefined); assert.equal(f.takeQuery(true, 3), 'm1'); assert.equal(f.takeQuery(true, 4), undefined);
        f.receiveResult({ ...result, matchId: 'unrelated' }, 5); assert.equal(f.card, undefined);
        f.receiveResult({ matchId: 'm1', winner: '', loser: '', status: 'cancelled', reason }, 10);
        assert.equal(f.card, undefined); assert.equal(next(f), undefined);
        assert.equal(f.noticeText(5009), text); assert.equal(f.noticeText(5010), '');
    }
});
test('missing finish recovers winning card; late/failed history cannot cover a newer game', () => {
    const f = new ResultFlow(); f.observe(room('playing'), 'a', 0, 1); f.observe(room('waiting', 'm2'), 'a', 0, 2);
    f.takeQuery(true, 3); f.receiveResult(result, 4); assert.equal(f.card.matchId, 'm1');
    const g = new ResultFlow(); g.observe(room('aim'), 'a', 0, 1); g.observe(room('waiting', 'm2'), 'a', 0, 2);
    g.takeQuery(true, 3); assert.equal(g.noticeText(12003), '本局已结束，暂未获取到结束原因');
    g.receiveResult(result, 12004); assert.equal(g.card, undefined);
    const h = new ResultFlow(); h.observe(room('aim'), 'a', 0, 1); h.observe(room('waiting', 'm2'), 'a', 0, 2);
    h.takeQuery(true, 3); h.observe(room('aim', 'm2'), 'a', 0, 4); h.receiveResult(result, 5);
    assert.equal(h.card, undefined); assert.equal(h.noticeText(6), '');
    h.observe(room('waiting', 'm3'), 'a', 0, 7); h.takeQuery(true, 8);
    h.queryFailed(9, 'm1'); assert.equal(h.noticeText(9), '', 'late old failure cannot clear a newer query');
    h.queryFailed(10, 'm2'); assert.equal(h.noticeText(10), '本局已结束，暂未获取到结束原因');
});
