import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTelegramAuthResult } from '../src/lib/telegramAuthResult.ts';

const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
const user = { id: 42, first_name: 'Анна 🌿', auth_date: 1700000000, hash: 'a'.repeat(64) };

test('the signed Telegram data is read from the return fragment, names in UTF-8 included', () => {
  assert.deepEqual(readTelegramAuthResult(`#tgAuthResult=${encode(user)}`), user);
  assert.deepEqual(readTelegramAuthResult(`#x=1&tgAuthResult=${encode(user)}`), user);
});

test('a cancelled or foreign return gives no data', () => {
  for (const hash of ['', '#', '#tgAuthResult=', `#tgAuthResult=${encode(false)}`, '#tgAuthResult=%%%', '#tgAuthResult=abc',
    `#tgAuthResult=${encode({ id: '42', hash: 'x' })}`]) {
    assert.equal(readTelegramAuthResult(hash), null, hash);
  }
});
