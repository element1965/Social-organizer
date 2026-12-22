import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKPOINT, clampScale, localDigits, modelRings, networkShare, quietLine, scaleShare, sliderStart } from '../src/components/circle/growth.ts';

test('models the network to the 3rd handshake as k, k², k³', () => {
  assert.deepEqual(modelRings(50), [50, 2_500, 125_000]);
  assert.deepEqual(modelRings(150), [150, 22_500, 3_375_000]);
  assert.deepEqual(modelRings(1), [1, 1, 1]);
});

test('keeps the slider on 1–150 and places the dot of an empty network at the start', () => {
  assert.equal(clampScale(0), 1);
  assert.equal(clampScale(400), 150);
  assert.equal(clampScale(Number.NaN), 1);
  assert.equal(scaleShare(0), 0);
  assert.equal(scaleShare(1), 0);
  assert.equal(scaleShare(150), 1);
  assert.equal(scaleShare(900), 1);
});

test('starts the slider at the real number, at the checkpoint for an empty network', () => {
  assert.equal(sliderStart(0), CHECKPOINT);
  assert.deepEqual(modelRings(sliderStart(0)), [50, 2_500, 125_000]);
  assert.equal(sliderStart(1), 1);
  assert.equal(sliderStart(39), 39);
  assert.equal(sliderStart(400), 150);
});

test('fills the bar to 10 000 at most', () => {
  assert.equal(networkShare(0), 0);
  assert.equal(networkShare(2_500), 0.25);
  assert.equal(networkShare(25_000), 1);
});

test('names a count under 10 people, a percent from 10, nothing when nobody is quiet', () => {
  assert.deepEqual(quietLine(0, 5), { kind: 'none' });
  assert.deepEqual(quietLine(2, 0), { kind: 'none' });
  assert.deepEqual(quietLine(3, 9), { kind: 'count', count: 3, total: 9, why: false });
  assert.deepEqual(quietLine(7, 10), { kind: 'percent', percent: 70, why: true });
  assert.deepEqual(quietLine(1, 3), { kind: 'count', count: 1, total: 3, why: false });
  assert.deepEqual(quietLine(1, 300), { kind: 'percent', percent: 1, why: false });
  assert.deepEqual(quietLine(299, 300), { kind: 'percent', percent: 99, why: true });
  assert.deepEqual(quietLine(12, 12), { kind: 'percent', percent: 100, why: true });
});

test('gives the reason only from half of the first handshake, on the counts, not the rounded percent', () => {
  assert.equal(quietLine(1, 39).why, false);
  assert.equal(quietLine(19, 39).why, false);
  assert.equal(quietLine(20, 39).why, true);
  assert.equal(quietLine(2, 9).why, false);
  assert.equal(quietLine(5, 9).why, true);
  assert.equal(quietLine(1, 2).why, true);
});

test('writes digits in labels with the card\'s number format, keeping formatted figures intact', () => {
  const en = new Intl.NumberFormat('en');
  const ru = new Intl.NumberFormat('ru');
  assert.equal(localDigits(`first × 50 = ${en.format(1_050)}`, en), 'first × 50 = 1,050');
  assert.equal(localDigits(`первое × 50 = ${ru.format(1_050)}`, ru), `первое × 50 = ${ru.format(1_050)}`);
  assert.equal(localDigits('2nd', en), '2nd');
  const latin = new Intl.NumberFormat('ar', { numberingSystem: 'latn' });
  assert.equal(localDigits('١', latin), '1');
  const arab = new Intl.NumberFormat('ar', { numberingSystem: 'arab' });
  assert.equal(localDigits('2', arab), '٢');
});
