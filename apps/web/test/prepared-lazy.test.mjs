import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { preparedLazy } from '../src/lib/preparedLazy.ts';

const draw = (Page) => renderToString(createElement(Suspense, { fallback: 'waiting' }, createElement(Page)));

test('a screen whose code is not loaded yet shows the placeholder', () => {
  assert.match(draw(preparedLazy(async () => () => 'screen')), /waiting/);
});

test('a prepared screen opens at once, without the placeholder', async () => {
  const Page = preparedLazy(async () => () => 'screen');
  await Page.prepare();
  const html = draw(Page);
  assert.match(html, /screen/);
  assert.doesNotMatch(html, /waiting/);
});

test('a failed preparation is reported and the screen loads its code again', async () => {
  let calls = 0;
  const Page = preparedLazy(async () => {
    calls += 1;
    if (calls === 1) throw new Error('no connection');
    return () => 'screen';
  });
  await assert.rejects(Page.prepare());
  draw(Page);
  assert.equal(calls, 2);
});
