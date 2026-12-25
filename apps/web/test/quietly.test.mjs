import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quietly, unlessQuiet } from '../src/lib/quietly.ts';

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 5));

/** What Vite does with a missing file: the event first, then the import gives undefined. */
function missing(onReload) {
  return Promise.reject(new Error('404')).catch(() => {
    unlessQuiet(onReload);
    return undefined;
  });
}
const use = (load) => () => load().then((module) => module.default);

test('a missing file a screen waits for reloads the page at once', async () => {
  let reloads = 0;
  unlessQuiet(() => reloads++);
  assert.equal(reloads, 1);
});

test('a missing background file does not reload, and the caller learns of it', async () => {
  let reloads = 0;
  await assert.rejects(quietly(use(() => missing(() => reloads++))));
  await nextTask();
  assert.equal(reloads, 0);
});

test('a screen that fails beside a background load still reloads', async () => {
  let reloads = 0;
  let release;
  const slow = quietly(() => new Promise((resolve) => { release = resolve; }));
  await missing(() => reloads++);
  await nextTask();
  assert.equal(reloads, 1);
  release();
  await slow;

  const both = [quietly(use(() => missing(() => reloads++))).catch(() => undefined), missing(() => reloads++)];
  await Promise.all(both);
  await nextTask();
  assert.equal(reloads, 2);
});

test('a background failure without an event does not excuse a later one', async () => {
  let reloads = 0;
  await assert.rejects(quietly(() => Promise.reject(new Error('offline'))));
  await new Promise((resolve) => setTimeout(resolve, 130));
  const slow = quietly(() => nextTask());
  unlessQuiet(() => reloads++);
  await slow;
  await nextTask();
  assert.equal(reloads, 1);
});
