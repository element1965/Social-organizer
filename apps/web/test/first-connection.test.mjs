import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstConnectionCount } from '../src/components/circle/first-connection.ts';

test('shows the network figure once it covers the direct connections', () => {
  assert.equal(firstConnectionCount(14, 1), 14);
  assert.equal(firstConnectionCount(3, 3), 3);
});

test('drops the number while the figure is missing, failed or behind the direct count', () => {
  assert.equal(firstConnectionCount(null, 1), null);
  assert.equal(firstConnectionCount(undefined, 1), null);
  assert.equal(firstConnectionCount(1, 2), null);
  assert.equal(firstConnectionCount(0, 0), null);
  assert.equal(firstConnectionCount(Number.NaN, 1), null);
});
