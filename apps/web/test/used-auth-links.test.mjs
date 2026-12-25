import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authLinkUsed, markAuthLinkUsed } from '../src/lib/usedAuthLinks.ts';

const memory = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), data };
};
const link = (n) => `socialorganizer://auth-success?at=secret${n}&rt=refresh${n}&uid=7`;

test('a used sign-in link stays used, a new one is not', () => {
  const store = memory();
  assert.equal(authLinkUsed(link(1), store), false);
  markAuthLinkUsed(link(1), store);
  assert.equal(authLinkUsed(link(1), store), true);
  assert.equal(authLinkUsed(link(2), store), false);
  markAuthLinkUsed(link(2), store);
  assert.equal(authLinkUsed(link(1), store), true);
});

test('no tokens are stored and the list stays short', () => {
  const store = memory();
  for (let i = 0; i < 50; i++) markAuthLinkUsed(link(i), store);
  const raw = store.data.get('usedAuthLinks');
  assert.doesNotMatch(raw, /secret|refresh/);
  assert.equal(JSON.parse(raw).length, 20);
});

test('broken storage does not stop a sign-in', () => {
  assert.equal(authLinkUsed(link(1), { getItem: () => '{oops', setItem() {} }), false);
  const closed = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.equal(authLinkUsed(link(1), closed), false);
  markAuthLinkUsed(link(1), closed);
});
