import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GOALS, handshakes, runNeed } from '../src/components/home/simulation.ts';

const last = (list) => list[list.length - 1];

test('the calculator gives the numbers of the approved mockup', () => {
  assert.deepEqual(handshakes(50), { rows: [50, 2500, 125000, 6250000], total: 6377550 });
  assert.equal(handshakes(5).total, 780);
  assert.equal(handshakes(150).total, 509_647_650);
});

// Expected values were read from the mockup's own `build()` (local/landing-v6/mockup-v6.html)
test('an emergency need of 10,000 stops exactly at the amount', () => {
  const { moments, waves } = runNeed(GOALS.emergency, handshakes(50).total);
  assert.equal(last(moments).sum, 10_000);
  assert.equal(waves[0].told, 10_000);
  assert.equal(last(moments).sent, waves.reduce((n, wave) => n + wave.told, 0));
  assert.equal(last(moments).mix.reduce((n, count) => n + count, 0), last(moments).people);
  assert.deepEqual(waves.map((wave) => wave.hours), waves.map((_, i) => i * 12));
});

test('a network smaller than the amount leaves a part uncovered', () => {
  const { moments } = runNeed(GOALS.emergency, 780);
  assert.equal(last(moments).sent, 780);
  assert.equal(last(moments).people, 78);
  assert.ok(last(moments).sum < GOALS.emergency);
});

test('the visitor’s own intention counts first, and skipping adds nobody', () => {
  const chosen = runNeed(GOALS.regular, handshakes(50).total, 5).moments[0];
  assert.deepEqual([chosen.sum, chosen.people, chosen.sent, chosen.mix], [5, 1, 1000, [0, 0, 1, 0, 0]]);
  const skipped = runNeed(GOALS.regular, handshakes(50).total, 0);
  assert.deepEqual([skipped.moments[0].sum, skipped.moments[0].people], [0, 0]);
  assert.equal(last(skipped.moments).sum, 1000);
});
