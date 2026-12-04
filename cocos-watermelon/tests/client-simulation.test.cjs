const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ClientBoard } = require('../temp/core-tests/network/ClientBoard.js');
const { SimulationClock } = require('../temp/core-tests/network/SimulationClock.js');
const { SpectatorBoard } = require('../temp/core-tests/network/SpectatorBoard.js');
const { FrameProfile, setFrameProfile } = require('../temp/core-tests/diagnostics/FrameProfile.js');
const { WatermelonSimulation } = require('../temp/core-tests/core/WatermelonSimulation.js');

const seed = 17;
const startedAt = 10000;
const at = tick => startedAt + Math.ceil(tick * 1000 / 60);
const packet = (clock, options) => ({
  matchId: 'match',
  serverTimeMs: clock,
  reset: true,
  board: {
    status: 'playing', startedAt, seed, revision: 1, actionSeq: 0, stateSeq: 1,
    includedActionSeq: 0, committedTick: 0, state: new WatermelonSimulation(seed).save(), actions: [], ...options,
  },
});

function watchHarness() {
  let now = 0;
  const watch = new ClientBoard(true, () => now);
  return {
    watch,
    advanceTo(time) {
      for (; now < time; ) {
        now = Math.min(time, now + 10);
        watch.advance();
      }
    },
    receive(options, reset = false, matchId = 'match') {
      const body = reset ? options : { state: undefined, ...options };
      watch.accept({ ...packet(startedAt + now, body), matchId, reset });
    },
  };
}

test('fresh input executes once and a confirmation packet keeps the same core', () => {
  const board = new ClientBoard(false, () => 0);
  board.accept(packet(startedAt));
  board.advance();
  const core = board.core;
  const first = board.describe('drop', { x: 200 });
  assert.deepEqual(first, { actionSeq: 1, tick: 0 });
  board.submit({ ...first, kind: 'drop', matchId: 'match', operationId: 'private-drop', x: 200 });
  assert.equal(core.fruits.length, 1);
  const update = packet(startedAt, { actionSeq: 1, actions: [{ ...first, kind: 'drop', x: 200 }] });
  board.accept({ ...update, reset: false });
  board.advance();
  assert.equal(board.core, core);
  assert.equal(core.drops, 1);
  assert.equal(board.describe('drop', { x: 300 }), null);
});

test('recovery replays only uncovered actions in tick and sequence order and stays silent', () => {
  const original = new WatermelonSimulation(seed);
  assert.equal(original.drop(210), true);
  for (let tick = 0; tick < 23; tick++) original.step();
  const checkpoint = original.save();
  assert.equal(original.drop(320), true);
  assert.equal(original.removeFruit(1, 'a-3'), true);
  for (let tick = 23; tick < 41; tick++) original.step();
  const board = new ClientBoard(false, () => 0);
  const events = [];
  board.onEvents = deliveries => events.push(...deliveries);
  board.accept(packet(at(41), { state: checkpoint, stateSeq: 2, actionSeq: 3, includedActionSeq: 1, actions: [
    { actionSeq: 2, kind: 'drop', tick: 23, x: 320 },
    { actionSeq: 3, kind: 'remove_fruit', tick: 23, fruitId: 1 },
  ] }));
  board.advance();
  assert.deepEqual(board.core.save(), original.save());
  assert.deepEqual(events, []);
  assert.equal(board.ready, true);
});

test('recovery holds the original tick until the retried action is received', () => {
  const command = { matchId: 'match', operationId: 'original', actionSeq: 1, tick: 30, kind: 'drop', x: 210 };
  const board = new ClientBoard(false, () => 0);
  let gaps = 0;
  const events = [];
  board.onGap = () => gaps++;
  board.onEvents = deliveries => events.push(...deliveries);
  board.accept(packet(at(60)), command);
  board.advance();
  assert.equal(board.core.ticks, 30);
  assert.equal(board.ready, false);
  // The receipt can clear the pending request before its confirmed board delta arrives.
  board.accept({ ...packet(at(80)), reset: false });
  board.advance();
  assert.equal(board.core.ticks, 30);
  const update = { ...packet(at(90), { actionSeq: 1, actions: [command] }), reset: false };
  board.accept(update);
  board.advance();
  board.accept({ ...update });
  assert.equal(board.core.ticks, 90);
  assert.equal(board.core.drops, 1);
  assert.equal(board.ready, true);
  assert.equal(gaps, 0);
  assert.deepEqual(events, []);

  const other = new ClientBoard(false, () => 0);
  other.accept(packet(at(60)), command);
  other.advance();
  other.requireBaseline();
  other.accept(packet(at(90))); // The request was rejected.
  other.advance();
  assert.equal(other.core.ticks, 90);
  assert.equal(other.core.drops, 0);
  assert.equal(other.ready, true);
});

test('a slow player resumes input after replay and keeps stepping beyond twelve seconds', () => {
  let now = 0;
  const board = new ClientBoard(false, () => now);
  const events = [];
  board.onEvents = deliveries => events.push(...deliveries);
  board.accept(packet(at(120), { actionSeq: 1, actions: [{ actionSeq: 1, kind: 'drop', tick: 23, x: 210 }] }));
  const step = board.core.step.bind(board.core);
  board.core.step = () => {
    now += 13.12;
    step();
  };
  const advance = frame => {
    now = frame * 1000 / 55.4;
    board.advance();
  };

  for (let frame = 1; frame < 23; frame++) advance(frame);
  assert.equal(board.describe('drop', { x: 280 }), null, 'confirmed actions still need replay');
  advance(23);
  assert.equal(board.appliedSeq, 1);
  assert.equal(board.ready, true);
  assert.deepEqual(events, [], 'replayed events stay silent');
  for (let frame = 24; frame <= 800; frame++) advance(frame);
  assert.ok(now > 12000);
  assert.equal(board.core.ticks, 800, 'all scheduled steps still run after twelve seconds');
  assert.equal(board.clock.recovering, true);
  const next = board.describe('drop', { x: 280 });
  assert.deepEqual(next, { actionSeq: 2, tick: 800 });
  board.submit({ ...next, kind: 'drop', x: 280, matchId: 'match', operationId: 'new-live-drop' });
  assert.equal(board.core.drops, 2);
  assert.equal(board.describe('drop', { x: 280 }), null, 'the drop still has its tick cooldown');
  assert.ok(events.some(event => event.type === 'drop' && event.operationId === 'new-live-drop'));
});

test('watch catch-up runs sequential steps within the clock bound and yields after a slow first step', () => {
  let now = 0, tick = 100, cost = 11;
  const ticks = [];
  const clock = new SimulationClock(true, () => now);
  clock.resetWatch(tick);
  clock.acceptWatchTick(106);
  const renderFrame = () => clock.run(() => tick, () => {
    ticks.push(++tick);
    now += cost;
    return true;
  }, 0);

  renderFrame();
  assert.equal(tick, 102, 'one frame runs at most two steps');
  cost = 19;
  renderFrame();
  assert.equal(tick, 103, 'a slow first step leaves the remaining debt to later frames');
  cost = 11;
  renderFrame();
  assert.equal(tick, 105);
  renderFrame();
  assert.equal(tick, 106, 'playback stops at the committed limit');
  assert.deepEqual(ticks, [101, 102, 103, 104, 105, 106]);
});

for (const rate of [52.5, 60]) {
  for (const actions of [false, true]) {
    test(`watch pacing stays smooth for ${rate} tick/s with ${actions ? 'rapid actions' : 'checkpoints alone'}`, () => {
      const checkpoints = [800, 1260, 970, 1050, 920];
      const stream = [];
      for (let i = 0, at = 0; at <= 140000; at += checkpoints[i++ % checkpoints.length])
        stream.push({ at, tick: Math.floor(at * rate / 1000) });
      if (actions) for (let tick = 23; tick < 140 * rate; tick += 23)
        stream.push({ at: tick * 1000 / rate, tick });
      stream.sort((a, b) => a.at - b.at);
      let now = 0, tick = 0, index = 0, lastAdvance = 0, committed = 0;
      const gaps = [], delays = [];
      const clock = new SimulationClock(true, () => now);
      clock.resetWatch(0);
      const frameMs = 1000 / 59.3;
      for (let frame = 0; frame * frameMs < 140000; frame++) {
        const frameStart = now = frame * frameMs;
        while (stream[index]?.at + 40 <= now) {
          const sample = stream[index++];
          clock.acceptWatchTick(sample.tick);
          committed = Math.max(committed, sample.tick);
        }
        const previous = tick;
        clock.run(() => tick, () => { tick++; now += 3; return true; }, 0);
        assert.ok(tick <= committed && tick - previous <= 2);
        if (frameStart >= 20000) {
          delays.push(frameStart - tick * 1000 / rate);
          if (tick > previous) {
            if (lastAdvance) gaps.push(frameStart - lastAdvance);
            lastAdvance = frameStart;
          }
        }
      }
      const pct = (samples, p) => samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1];
      assert.ok(pct(gaps, .99) <= 50, `board advance gap P99: ${pct(gaps, .99)} ms`);
      assert.ok(pct(gaps, 1) < 200);
      assert.ok(pct(delays, .95) <= 2000, `delay P95: ${pct(delays, .95)} ms`);
      assert.ok(Math.abs(delays.at(-1) - delays[0]) < 200, 'delay does not grow over two minutes');
    });
  }
}

test('a stalled clock records its watermark wait and resumes without a jump', () => {
  let now = 0, tick = 0;
  const clock = new SimulationClock(true, () => now);
  const profile = new FrameProfile({}, { clock: { now: () => now }, warmupMs: 0 });
  let report;
  profile.onReport = data => { report = data; };
  profile.beginFrame(0, 0);
  setFrameProfile(profile);
  try {
    clock.resetWatch(0);
    clock.acceptWatchTick(0);
    const advanceTo = time => {
      while (now < time) {
        now = Math.min(time, now + 10);
        const before = tick;
        clock.run(() => tick, () => { tick++; return true; }, 0);
        assert.ok(tick - before <= 1);
      }
    };
    advanceTo(1000);
    clock.acceptWatchTick(50);
    clock.acceptWatchTick(52);
    advanceTo(1800);
    clock.acceptWatchTick(52);
    clock.acceptWatchTick(51);
    advanceTo(3200);
    assert.equal(tick, 52);
    clock.acceptWatchTick(100);
    advanceTo(3220);
    assert.ok(tick > 52 && tick < 100);
    advanceTo(5000);
    assert.equal(tick, 100);
    profile.stop();
    assert.equal(report.observations.watch_watermark_interval_ms.count, 2, 'only increasing watermarks are sampled');
    assert.ok(report.observations.watch_watermark_wait_ms.max >= 500);
  } finally {
    setFrameProfile(null);
  }
});

test('spectators stop at committed progress and can receive a late drop at that tick', () => {
  const { watch, receive, advanceTo } = watchHarness();
  let gaps = 0;
  watch.onGap = () => gaps++;
  receive({}, true);
  advanceTo(1000);
  receive({ stateSeq: 2, committedTick: 100 });
  advanceTo(3500);
  assert.equal(watch.core.ticks, 100);

  const drop = { kind: 'drop', actionSeq: 1, tick: 100, x: 210 };
  receive({ stateSeq: 2, actionSeq: 1, committedTick: 100, actions: [drop] });
  advanceTo(3510);
  assert.equal(watch.core.drops, 1);
  assert.equal(watch.core.ticks, 100);

  receive({ stateSeq: 3, actionSeq: 1, includedActionSeq: 1, committedTick: 154 });
  advanceTo(5300);
  assert.equal(watch.core.ticks, 154);
  assert.equal(gaps, 0);
});

test('spectator detects a sequence gap and resets to a checkpoint', () => {
  const player = new WatermelonSimulation(seed);
  player.drop(111);
  player.step();
  const watch = new ClientBoard(true, () => 0);
  let gaps = 0;
  watch.onGap = () => gaps++;
  watch.accept(packet(startedAt));
  watch.advance();
  watch.accept({ ...packet(at(2), { actionSeq: 2, actions: [{ kind: 'drop', actionSeq: 2, tick: 2, x: 100 }] }), reset: false });
  assert.equal(gaps, 1);
  assert.equal(watch.awaitingBaseline, true);
  watch.accept(packet(at(2), { state: player.save(), actionSeq: 1, stateSeq: 2, includedActionSeq: 1 }));
  assert.deepEqual(watch.core.save(), player.save());
});

test('a routine correction preserves covered and subsequent actions at its own tick', () => {
  const { watch, receive, advanceTo } = watchHarness();
  const events = [];
  watch.onEvents = deliveries => events.push(...deliveries);
  let resets = 0;
  watch.onReset = () => resets++;
  receive({}, true);
  advanceTo(1000);
  receive({ committedTick: 60 });

  const player = new WatermelonSimulation(seed);
  while (player.ticks < 90) player.step();
  assert.equal(player.drop(210), true);
  const drop = { actionSeq: 1, tick: 90, kind: 'drop', x: 210 };
  advanceTo(1500);
  receive({ actionSeq: 1, committedTick: 90, actions: [drop] });
  advanceTo(1610);
  receive({ state: player.save(), stateSeq: 2, includedActionSeq: 1, actionSeq: 1, committedTick: 90 }, true);
  assert.ok(watch.core.ticks < 90, 'receiving a checkpoint must not jump ahead of playback');
  assert.equal(resets, 1);

  const shake = { actionSeq: 2, tick: 90, kind: 'shake' };
  receive({ stateSeq: 2, actionSeq: 2, committedTick: 90, actions: [shake] });
  advanceTo(3400);
  assert.equal(watch.core.ticks, 90);
  assert.equal(resets, 1, 'routine correction is separate from a baseline reset');
  assert.equal(watch.core.drops, 1);
  assert.deepEqual(events.filter(event => ['drop', 'shake'].includes(event.type)).map(event => [event.type, event.tick]),
    [['drop', 90], ['shake', 90]]);
  assert.equal(watch.appliedSeq, 2);
  assert.equal(player.shake(), true);
  assert.deepEqual(watch.core.save(), player.save());
});

test('a same-match terminal checkpoint drains the buffered drop and preserves playback order', () => {
  const { watch, receive, advanceTo } = watchHarness();
  const events = [];
  const terminal = [];
  let resets = 0;
  watch.onEvents = deliveries => events.push(...deliveries);
  watch.onReset = () => resets++;
  watch.onWatchTerminal = (...event) => terminal.push(event);
  receive({}, true);
  advanceTo(1000);
  receive({ committedTick: 60 });
  advanceTo(1800);
  const before = watch.core.ticks;
  const player = new WatermelonSimulation(seed);
  while (player.ticks < 90) player.step();
  player.drop(210);
  while (player.ticks < 100) player.step();
  player.finish('spill');
  const heldDrop = { actionSeq: 1, tick: 90, kind: 'drop', x: 210 };
  receive({ status: 'finished', committedTick: 100, actionSeq: 1, stateSeq: 2, actions: [heldDrop] });
  receive({ status: 'finished', committedTick: 100, actionSeq: 1, stateSeq: 2, includedActionSeq: 1, state: player.save() }, true);
  assert.equal(watch.core.ticks, before);
  assert.equal(watch.status, 'finished');
  assert.equal(watch.watchDraining, true);
  advanceTo(2000);
  assert.ok(watch.core.ticks > before && watch.core.ticks < 90);
  advanceTo(5000);
  assert.deepEqual(watch.core.save(), player.save());
  assert.deepEqual(events.filter(event => event.type === 'drop').map(event => event.tick), [90]);
  assert.equal(watch.watchDraining, false);
  assert.deepEqual(terminal, [['terminal_start', before, 100], ['terminal_complete', 100, 100]]);
  assert.equal(resets, 1, 'only the initial baseline resets playback');
});

test('spectator skips an already played checkpoint and rebuilds immediately after lost actions', () => {
  const { watch, receive, advanceTo } = watchHarness();
  receive({}, true);
  advanceTo(1000);
  receive({ committedTick: 100 });
  advanceTo(3800);
  const core = watch.core;
  const playedTick = core.ticks;
  assert.ok(playedTick > 50);
  const player = new WatermelonSimulation(seed);
  while (player.ticks < 50) player.step();
  receive({ state: player.save(), stateSeq: 2, committedTick: 50 }, true);
  assert.equal(watch.core, core);
  assert.equal(watch.core.ticks, playedTick);

  assert.equal(player.drop(210), true);
  while (player.ticks < 100) player.step();
  receive({ state: player.save(), stateSeq: 3, includedActionSeq: 1, actionSeq: 1, committedTick: 100 }, true);
  assert.deepEqual(watch.core.save(), player.save());
  assert.equal(watch.appliedSeq, 1);
});

test('late entry and reconnect silently prime the first confirmed watermark', () => {
  const { watch, receive, advanceTo } = watchHarness();
  const emitted = [];
  watch.onEvents = events => emitted.push(...events);
  const drop = { actionSeq: 1, tick: 23, kind: 'drop', x: 210 };
  receive({ committedTick: 23, actionSeq: 1, actions: [drop] }, true);
  advanceTo(1000);
  assert.equal(watch.core.ticks, 23);
  assert.equal(watch.watchPlaybackReady, false);
  assert.deepEqual(emitted, []);
  receive({ committedTick: 75, actionSeq: 1 });
  advanceTo(1600);
  assert.equal(watch.watchPlaybackReady, true);
  assert.equal(watch.core.drops, 1);
  watch.requireBaseline();
  advanceTo(3000);
  assert.equal(watch.watchPlaybackReady, false);
  assert.equal(watch.core.ticks, 23);
  receive({ state: watch.core.save(), committedTick: 23, includedActionSeq: 1, actionSeq: 1 }, true);
  assert.equal(watch.watchPlaybackReady, false);
  assert.deepEqual(emitted, []);
});

test('switching spectators isolates buffered boards and settled scores show without a buffer wait', () => {
  const watch = new SpectatorBoard();
  const muted = new WatermelonSimulation(seed);
  muted.drop(210);
  watch.acceptClient('subscription-1', packet(startedAt, { state: muted.save() }));
  assert.equal(watch.fruits.length, 1);
  watch.acceptClient('subscription-2', packet(startedAt));
  assert.equal(watch.fruits.length, 0);
  muted.finish('capacity');
  const result = muted.save();
  result.score = 42;
  watch.acceptClient('subscription-2', packet(startedAt, { status: 'finished', state: result }));
  watch.advance(0);
  assert.equal(watch.score, 42);
});
