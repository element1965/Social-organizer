import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKPOINT, clampScale, localDigits, modelRings, quietFigure, scaleShare, sliderStart } from '../src/components/circle/growth.ts';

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

test('names a count under 10 people, a percent from 10, nothing when nobody is quiet', () => {
  assert.deepEqual(quietFigure(0, 5), { kind: 'none' });
  assert.deepEqual(quietFigure(2, 0), { kind: 'none' });
  assert.deepEqual(quietFigure(3, 9), { kind: 'count', count: 3, total: 9 });
  assert.deepEqual(quietFigure(7, 10), { kind: 'percent', percent: 70 });
  assert.deepEqual(quietFigure(1, 3), { kind: 'count', count: 1, total: 3 });
  assert.deepEqual(quietFigure(1, 300), { kind: 'percent', percent: 1 });
  assert.deepEqual(quietFigure(299, 300), { kind: 'percent', percent: 99 });
  assert.deepEqual(quietFigure(12, 12), { kind: 'percent', percent: 100 });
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
