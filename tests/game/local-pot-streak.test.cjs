const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
const moduleOut = {exports: {}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'game/assets/scripts/LocalPotStreak.ts'), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020}}).outputText,
    {module: moduleOut, exports: moduleOut.exports});
const {LocalPotStreak} = moduleOut.exports;
const snapshot = () => ({stateVersion: '1', phase: 'AIM', rules: {turn: 0, foul: 0, winner: -1},
    balls: Array.from({length: 16}, (_, id) => ({id, x: id / 20, y: 1, active: true}))});
function fixture(user = 'alice', seat = 0) {
    const tracker = new LocalPotStreak();
    let room = {id: 'room', matchId: 'match', revision: 1, turnId: 1, phase: 'aim', seats: ['alice', 'bob'], snapshot: snapshot()};
    const observe = value => tracker.observeRoom(value, user, seat);
    observe(room);
    const prepare = (pots, {foul = 0, turn = room.snapshot.rules.turn, respot = []} = {}) => {
        const after = JSON.parse(JSON.stringify(room.snapshot));
        after.stateVersion = String(Number(after.stateVersion) + 1);
        after.rules = {...after.rules, foul, turn}; after.phase = foul ? 'BALL_IN_HAND' : 'AIM';
        for (const id of pots) after.balls[id].active = respot.includes(id);
        const frames = pots.map((ball, i) => ({kind: 'POCKET', ball, sequence: i + 1}));
        const playing = {...room, phase: 'playing', revision: room.revision + 1, snapshot: after,
            trajectory: {operationId: `shot-${room.turnId}`, turnId: String(room.turnId), expectedVersion: room.snapshot.stateVersion, after, frames}};
        const settled = {...room, revision: room.revision + 2, turnId: room.turnId + 1,
            phase: foul ? 'placement' : 'aim', snapshot: after, trajectory: null};
        return {playing, settled};
    };
    const shoot = (pots, options) => {
        const {playing, settled} = prepare(pots, options);
        assert.equal(observe(playing), 0, 'never notify the future result while balls move');
        const notice = observe(settled); room = settled;
        return {playing, settled, notice};
    };
    return {tracker, observe, prepare, shoot, room: () => room, setRoom(value) {room = value; return observe(value);}};
}
{
    const f = fixture();
    assert.equal(f.shoot([1, 2]).notice, 0); assert.equal(f.tracker.count, 1, 'multi-pot is one successful stroke');
    const shot = f.prepare([3]);
    f.observe(shot.playing); f.observe({...shot.playing, revision: shot.playing.revision + 1});
    const settled = {...shot.settled, revision: shot.settled.revision + 1};
    assert.equal(f.setRoom(settled), 2);
    assert.equal(f.setRoom({...settled, revision: settled.revision + 1}), 0, 'later identical sync does not replay a notice');
    assert.equal(f.observe(shot.playing), 0, 'old revisions cannot replay a shot');
    assert.equal(f.tracker.count, 2);
    assert.equal(f.shoot([4]).notice, 3, 'turnId increments while the same shooter continues');
}
{
    const f = fixture(); f.shoot([1]); f.shoot([2]);
    assert.equal(f.shoot([], {turn: 1}).notice, 0); assert.equal(f.tracker.count, 0, 'own miss resets');
    f.shoot([9], {foul: 3, turn: 0});
    assert.equal(f.tracker.count, 0, 'opponent foul pot cannot preserve the previous streak');
    const placed = {...f.room(), revision: f.room().revision + 1, phase: 'aim',
        snapshot: {...f.room().snapshot, rules: {turn: 0, foul: 0, winner: -1}}};
    f.setRoom(placed);
    assert.equal(f.shoot([3]).notice, 0); assert.equal(f.tracker.count, 1);
}
for (const [pots, options, reason] of [
    [[0, 3], {foul: 3, turn: 1}, 'own scratch with an object pot'],
    [[0], {foul: 3, turn: 1}, 'cue ball only'],
    [[9], {turn: 1}, 'only an opponent-group pot'],
    [[8], {respot: [8]}, 'respotted eight is not a pot'],
    [[], {}, 'empty stroke even if an inconsistent result retains the turn'],
]) {
    const f = fixture(); f.shoot([1]); f.shoot([2]);
    assert.equal(f.shoot(pots, options).notice, 0, reason); assert.equal(f.tracker.count, 0, reason);
}
{
    const f = fixture(), first = f.prepare([1]);
    f.tracker.reset(); f.observe(first.playing); f.setRoom(first.settled);
    assert.equal(f.tracker.count, 0, 'enter/reconnect during playback does not infer the shooter');
    f.shoot([2]); assert.equal(f.tracker.count, 1);
    f.tracker.reset(); f.observe(f.room());
    assert.equal(f.shoot([3]).notice, 0); assert.equal(f.tracker.count, 1, 'reset clears both count and operation history');
}
{
    const f = fixture(); f.shoot([1]); f.shoot([2]);
    const jump = {...f.room(), revision: f.room().revision + 2, turnId: f.room().turnId + 2};
    f.setRoom(jump); assert.equal(f.tracker.count, 0, 'unobserved actions reset even if the current shooter is unchanged');
    f.shoot([3]);
    f.setRoom({...f.room(), matchId: 'new-match', revision: f.room().revision + 1});
    assert.equal(f.tracker.count, 0, 'new match starts at zero');
    f.shoot([4]);
    f.observe({...f.room(), revision: f.room().revision + 1, departed: [true, false]});
    assert.equal(f.tracker.count, 0, 'departed viewer cannot retain a streak');
}
for (const [user, seat] of [['bob', 1], ['viewer', -1], ['another-user', 0]]) {
    const f = fixture(user, seat);
    assert.equal(f.shoot([1]).notice, 0); assert.equal(f.shoot([2]).notice, 0);
    assert.equal(f.tracker.count, 0, 'opponents, observers and mismatched seat identities receive no own notice');
}
{
    const f = fixture('bob', 1);
    f.setRoom({...f.room(), revision: 2, snapshot: {...f.room().snapshot, rules: {turn: 1, foul: 0, winner: -1}}});
    assert.equal(f.shoot([9]).notice, 0);
    assert.equal(f.shoot([10]).notice, 2, 'seat one has the same own-player behavior as seat zero');
}
{
    const f = fixture(); f.shoot([1]); f.shoot([2]);
    f.setRoom({...f.room(), revision: f.room().revision + 1, phase: 'finished'});
    assert.equal(f.tracker.count, 0, 'result presentation owns the finished match');
}
console.log('PASS local pot streak: per stroke, settled-only, identity, faults, misses, respots, duplicates, gaps and session boundaries');
