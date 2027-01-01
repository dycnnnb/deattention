import assert from 'node:assert/strict';
import { test } from 'node:test';
import { move, newSession, nextDecision, recordPlayback, samples } from './session.mjs';
import { swipeDirection, wheelDirection } from './gestures.mjs';

test('unlabelled research originals use only their own catalog and never count as consecutive same-category videos', () => {
  const originals = [11, 32, 101].map(id => ({ id, category: null }));
  const session = newSession(originals);
  assert.equal(session.path[0].id, 11);
  move(session, 1);
  assert.deepEqual(nextDecision(session), { clip: originals[2], rule: 'order', quickSkips: 0, remaining: 1 });
});

test('a short diagonal upward gesture still advances exactly once', () => {
  assert.equal(swipeDirection(21, -29, 570), 1);
  assert.equal(swipeDirection(-21, 29, 570), -1);
  assert.equal(swipeDirection(30, 21, 570), 0);
  assert.equal(swipeDirection(0, 14, 570), 0);
});

test('the entire wheel burst, including widely spaced inertial events, advances one clip', () => {
  const step = wheelDirection();
  assert.deepEqual([[8, 0], [14, 10], [120, 60], [80, 300], [40, 680]].map(([delta, time]) => step(delta, time)), [0, 1, 0, 0, 0]);
  assert.equal(step(-25, 1110), -1);
});

test('the second short forward swipe prioritizes the lowest numbered different category', () => {
  const session = newSession();
  recordPlayback(session, 250);
  assert.equal(nextDecision(session).clip.id, 2);
  move(session, 1);
  recordPlayback(session, 1000);
  assert.deepEqual(nextDecision(session), { clip: samples[4], rule: 'quick', quickSkips: 2, remaining: 8 });
  move(session, 1);
  assert.equal(session.path.at(-1).id, 5);
  assert.equal(session.quickSkips, 2);
  assert.equal(session.elapsed, 1250);
});

test('same-category streak, history traversal and exhaustion never duplicate path entries', () => {
  const session = newSession();
  move(session, 1);
  move(session, 1);
  assert.equal(nextDecision(session).rule, 'category');
  assert.equal(nextDecision(session).clip.id, 5);
  move(session, 1);
  move(session, -1);
  assert.equal(nextDecision(session).rule, 'history');
  assert.equal(nextDecision(session).clip.id, 5);
  move(session, 1);
  while (move(session, 1)) {}
  assert.equal(nextDecision(session).rule, 'end');
  assert.deepEqual(session.path.map(({ id }) => id).sort((a, b) => a - b), samples.map(({ id }) => id));
  assert.equal(session.switches, samples.length + 1);
});

test('no other category falls back to the lowest remaining sample number', () => {
  const session = newSession();
  session.path = samples.filter(({ id }) => ![2, 3, 4].includes(id)).concat(samples[1]);
  session.cursor = session.path.length - 1;
  session.quickSkips = 1;
  recordPlayback(session, 1);
  assert.deepEqual(nextDecision(session), { clip: samples[2], rule: 'fallback', quickSkips: 2, remaining: 2 });
});

test('exactly three seconds, an unplayed sample, and a failed sample do not increment the quick-swipe streak', () => {
  for (const state of ['threshold', 'unplayed', 'failed']) {
    const session = newSession();
    if (state !== 'unplayed') recordPlayback(session, state === 'threshold' ? 3000 : 700);
    if (state === 'failed') session.failed.add(1);
    session.quickSkips = 1;
    assert.equal(nextDecision(session).rule, 'order', state);
    move(session, 1);
    assert.equal(session.quickSkips, 0, state);
  }
});
