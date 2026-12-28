import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatLongDate, formatLongDateRange } from '../src/components/profile/dates.ts';

const june = new Date(2026, 5, 28);
const july = new Date(2026, 6, 26);

test('the mark after the year does not wrap to a line of its own', () => {
  assert.equal(formatLongDate(june, 'ru'), '28 июня 2026\u00a0г.');
  assert.match(formatLongDate(june, 'uk'), /2026\u00a0р\.$/);
  assert.equal(formatLongDate(june, 'de'), '28. Juni 2026');
});

test('a range says the shared year once', () => {
  assert.equal(formatLongDateRange(june, july, 'ru').match(/2026/g).length, 1);
  assert.match(formatLongDateRange(june, july, 'ru'), /2026\u00a0г\.$/);
  assert.equal(formatLongDateRange(new Date(2025, 11, 20), new Date(2026, 0, 17), 'de').match(/202\d/g).length, 2);
});

test('a range with wrong or missing days does not throw', () => {
  assert.equal(formatLongDateRange(july, june, 'en'), 'July 26, 2026');
  assert.equal(formatLongDateRange('', june, 'en'), '');
});
