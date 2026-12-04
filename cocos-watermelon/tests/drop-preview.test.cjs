const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DropPreviewState } = require('../temp/core-tests/game/DropPreviewState');
const { BoardView } = require('../temp/core-tests/network/BoardView');

test('an accepted request releases its artwork before delayed presentation, allowing the next request', () => {
  const preview = new DropPreviewState();
  preview.submit('operation-1', 2, 150);
  preview.resolve('operation-1', 'accepted');
  assert.equal(preview.held,null);
  preview.submit('operation-2', 4, 300);
  assert.deepEqual(preview.held, { operationId: 'operation-2', level: 4, x: 300, accepted: false });
  preview.displayed('operation-1');
  assert.ok(preview.held,'older presentation must not release a newer pending request');
  preview.resolve('operation-2','accepted');
  assert.equal(preview.held, null);
});

test('presentation preceding ACK never recreates a completed pending preview', () => {
  const preview = new DropPreviewState();
  preview.submit('operation-1', 2, 150);
  preview.displayed('operation-1');
  preview.resolve('operation-1', 'accepted');
  assert.equal(preview.held, null);
});

test('unknown outcome preserves artwork; only matching definite rejection clears it', () => {
  const preview = new DropPreviewState();
  preview.submit('operation-1', 0, 75);
  // Lost responses and temporary failures intentionally have no resolve call.
  preview.resolve('older-operation', 'rejected');
  preview.displayed(undefined);
  assert.deepEqual(preview.held, { operationId: 'operation-1', level: 0, x: 75, accepted: false });
  preview.resolve('operation-1', 'rejected');
  assert.equal(preview.held, null);
});

test('reset releases a committed preview only after its tick is displayed, even after a merge', () => {
  const preview = new DropPreviewState();
  preview.submit('operation-1', 3, 200);
  preview.restoreDisplayed('operation-1', 120, 119);
  assert.ok(preview.held);
  preview.restoreDisplayed('older-operation', 120, 125);
  assert.ok(preview.held);
  preview.restoreDisplayed('operation-1', undefined, 125);
  assert.ok(preview.held);
  preview.restoreDisplayed('operation-1', NaN, 125);
  assert.ok(preview.held);
  preview.restoreDisplayed('operation-1', 120, 125);
  assert.equal(preview.held, null);
});

test('new match clears pending artwork; restored pending operations do not invent old fruit', () => {
  const preview = new DropPreviewState();
  preview.submit('old-match-operation', 2, 100);
  preview.clear();
  preview.resolve('old-match-operation', 'accepted');
  preview.restoreDisplayed('old-match-operation', 60, 70);
  assert.equal(preview.held, null);
  preview.submit('new-match-operation', 4, 300);
  assert.equal(preview.held.level, 4);
});

test('real presentation clock hands the stationary preview directly to the displayed drop body', () => {
  const preview = new DropPreviewState(), view = new BoardView();
  const frame = (sequence, ticks, patch = {}) => ({ sequence, ticks, score: 0, drops: 0,
    currentLevel: 2, nextLevel: 3, canDrop: true, shakeRemaining:3, removeRemaining:3, shakeUntilTick:0,shakeProtected:false,pendingRemoval:null,endReason:null, comboCount:0, lastMergeTick:-181, fruits: [], events: [], ...patch });
  const update = (frames, presentationReset = false) => ({ matchId: 'match', status: 'playing',
    frameSequence: frames.at(-1).sequence, frames, presentationReset });
  view.accept(update([frame(1, 0)], true));
  view.onEvents = events => events.forEach(event => {
    if (event.type === 'drop') {
      assert.equal(view.hasDisplayedFruit(event.id), true);
      preview.displayed(event.operationId);
    }
  });
  preview.submit('operation-1', view.currentLevel, 200);
  preview.resolve('operation-1', 'accepted');
  const dropped = { id: 7, level: 2, x: 200, y: 706, angle: 0, bornAt: .05 };
  view.accept(update([
    frame(2, 3, { fruits: [dropped], drops: 1, currentLevel: 3, nextLevel: 4, canDrop: false,
      events: [{ type: 'drop', id: 7, eventId: 'drop-1', tick: 3, operationId: 'operation-1' }] }),
    frame(3, 6, { fruits: [{ ...dropped, y: 680 }], drops: 1, currentLevel: 3, nextLevel: 4, canDrop: false }),
  ]));
  view.animate(.049);
  assert.equal(preview.held, null);
  assert.equal(view.hasDisplayedFruit(7), false);
  view.animate(.001);
  assert.equal(preview.held, null);
  assert.equal(view.hasDisplayedFruit(7), true);
  assert.equal(view.fruits[0].y, 706);
});

test('reset followed by ordinary state before rendering releases the held drop even if it already merged', () => {
  for (const merged of [false, true]) {
    const preview = new DropPreviewState(), view = new BoardView();
    const frame = (sequence, ticks, patch = {}) => ({ sequence, ticks, score: 0, drops: 0,
      currentLevel: 2, nextLevel: 3, canDrop: true, shakeRemaining:3, removeRemaining:3, shakeUntilTick:0,shakeProtected:false,pendingRemoval:null,endReason:null, comboCount:0, lastMergeTick:-181, fruits: [], events: [], ...patch });
    const state = (frames, presentationReset, patch = {}) => ({ matchId: 'match', status: 'playing',
      frameSequence: frames.at(-1).sequence, frames, presentationReset, ...patch });
    const received = [];
    view.onEvents = events => { received.push(...events); events.forEach(event => preview.displayed(event.operationId)); };
    // This is the production receive ordering: accept into BoardView, then
    // consume this exact reset before another callback can replace network.self.
    const receive = update => { view.accept(update); preview.reconcileReset(update, view); };
    receive(state([frame(1, 0)], true));
    preview.submit('unknown-operation', 2, 200);
    const fruit = { id: merged ? 8 : 7, level: merged ? 3 : 2, x: 200, y: 660, angle: 0, bornAt: .05 };
    receive(state([frame(2, 6, { fruits: [fruit], drops: 1, currentLevel: 3 })], true,
      { lastDropOperationId: 'unknown-operation', lastDropTick: 3 }));
    assert.equal(view.isCaughtUp, true);
    receive(state([frame(3, 9, { fruits: [{ ...fruit, y: 640 }], drops: 1, currentLevel: 3 }),
      frame(4, 12, { fruits: [{ ...fruit, y: 620 }], drops: 1, currentLevel: 3 })], false,
      { lastDropOperationId: 'unknown-operation', lastDropTick: 3 }));
    // No render/animate happened between those two messages, and the reset
    // contained no historical event that could otherwise release the preview.
    view.animate(.1);
    preview.resolve('unknown-operation', 'accepted');
    assert.equal(view.isCaughtUp, true);
    assert.equal(preview.held, null);
    assert.deepEqual(received, []);
    assert.equal(view.hasDisplayedFruit(fruit.id), true);
    if (merged) assert.equal(view.hasDisplayedFruit(7), false);
  }
});

test('reset reconciliation requires a caught-up matching committed marker at or before the displayed tick', () => {
  const preview = new DropPreviewState();
  preview.submit('operation', 2, 100);
  const marker = { presentationReset: true, lastDropOperationId: 'operation', lastDropTick: 30 };
  preview.reconcileReset(marker, { isCaughtUp: false, displayedTick: 30 });
  preview.reconcileReset({ ...marker, presentationReset: false }, { isCaughtUp: true, displayedTick: 30 });
  preview.reconcileReset({ ...marker, lastDropOperationId: 'older-operation' }, { isCaughtUp: true, displayedTick: 30 });
  preview.reconcileReset(marker, { isCaughtUp: true, displayedTick: 29 });
  assert.equal(preview.held.operationId, 'operation');
  preview.reconcileReset(marker, { isCaughtUp: true, displayedTick: 30 });
  assert.equal(preview.held, null);
});
