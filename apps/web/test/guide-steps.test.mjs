import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ROUTES, afterMove, hereFrom, indexOfStep, pickRoute, planFor, readProgress, settle, skipMissing, startIndex,
} from '../src/components/guide/steps.ts';
import { EDGE, placeBubble } from '../src/components/guide/placement.ts';

const at = (path, search = '', phone = true) => hereFrom(path, search, phone);
const keys = (plan) => plan.map((step) => step.key);
const unseen = { start: false, joined: false };

test('the route follows the network, and each starts by itself once', () => {
  assert.equal(pickRoute({ direct: 0, seen: unseen, replay: false }), 'start');
  assert.equal(pickRoute({ direct: 1, seen: unseen, replay: false }), 'joined');
  assert.equal(pickRoute({ direct: 1, seen: { start: true, joined: false }, replay: false }), 'joined');
  assert.equal(pickRoute({ direct: 0, seen: { start: true, joined: false }, replay: false }), null);
  assert.equal(pickRoute({ direct: 3, seen: { start: false, joined: true }, replay: false }), null);
  // The network emptied: not a newcomer any more
  assert.equal(pickRoute({ direct: 0, seen: { start: false, joined: true }, replay: false }), null);
});

test('a replay picks the route that fits now, seen or not', () => {
  const seen = { start: true, joined: true };
  assert.equal(pickRoute({ direct: 0, seen, replay: true }), 'start');
  assert.equal(pickRoute({ direct: 2, seen, replay: true }), 'joined');
});

test('the plan leaves out what the layout or the data does not have', () => {
  assert.deepEqual(keys(planFor('joined', { phone: true, people: true })), ['first', 'open', 'rings', 'person', 'events', 'intention', 'add']);
  assert.deepEqual(keys(planFor('joined', { phone: false, people: true })), ['first', 'rings', 'person', 'events', 'intention', 'add']);
  assert.deepEqual(keys(planFor('joined', { phone: true, people: false })), ['first', 'open', 'person', 'events', 'intention', 'add']);
  assert.deepEqual(keys(planFor('start', { phone: false, people: false })), ['me', 'potential', 'need', 'invite', 'link', 'qr']);
});

test('a step that left the plan (the window was widened) gives the next one', () => {
  const wide = planFor('joined', { phone: false, people: true });
  assert.equal(wide[indexOfStep('joined', wide, 'open')].key, 'rings');
});

test('the address says where the person is', () => {
  assert.deepEqual(at('/', '?graph=1'), { path: '/', layer: 'graph', phone: true });
  assert.deepEqual(at('/', '?graph=1', false), { path: '/', layer: 'feed', phone: false });
  assert.equal(at('/', '?person=abc').layer, 'person');
  assert.equal(at('/add/').path, '/add');
});

test('a required tap moves the guide with the app', () => {
  const start = planFor('start', { phone: true, people: false });
  const invite = indexOfStep('start', start, 'invite');
  assert.equal(start[afterMove(start, invite, at('/add'), true)].key, 'link');
  const joined = planFor('joined', { phone: true, people: true });
  assert.equal(joined[afterMove(joined, indexOfStep('joined', joined, 'open'), at('/', '?graph=1'), true)].key, 'rings');
  // The person's card opens over the graph: still the same step
  assert.equal(joined[afterMove(joined, indexOfStep('joined', joined, 'person'), at('/', '?person=x'), true)].key, 'person');
  assert.equal(joined[afterMove(joined, indexOfStep('joined', joined, 'person'), at('/'), true)].key, 'events');
});

test('the tap on the last lit element ends the route', () => {
  const start = planFor('start', { phone: true, people: false });
  assert.equal(afterMove(start, start.length - 1, at('/add/qr'), true), 'finished');
  const joined = planFor('joined', { phone: true, people: true });
  assert.equal(afterMove(joined, joined.length - 1, at('/add'), true), 'finished');
});

test('an unknown screen makes the guide wait, not end', () => {
  const start = planFor('start', { phone: true, people: false });
  assert.equal(afterMove(start, 1, at('/me/account'), false), 1);
  assert.equal(settle(start, 1, at('/me/account')), null);
});

test('a missing element is skipped; a long wait moves on', () => {
  const start = planFor('start', { phone: true, people: false });
  const here = at('/');
  assert.equal(skipMissing(start, 0, here, (step) => step.key === 'need', false), 2);
  assert.equal(skipMissing(start, 0, here, () => false, false), null);
  assert.equal(skipMissing(start, 0, here, () => false, true), 1);
  assert.equal(skipMissing(start, start.length - 1, at('/add'), () => false, true), 'finished');
});

test('a reload goes on from the saved step, or starts again', () => {
  const start = planFor('start', { phone: true, people: false });
  assert.equal(readProgress('start:need', 'start'), 'need');
  assert.equal(readProgress('start:need', 'joined'), null);
  assert.equal(readProgress('start:gone', 'start'), null);
  assert.equal(readProgress(null, 'start'), null);
  assert.equal(start[startIndex('start', start, 'link', at('/add'))].key, 'link');
  // The app opened on home again: the nearest step that fits there
  assert.equal(start[startIndex('start', start, 'link', at('/'))].key, 'invite');
  assert.equal(startIndex('start', start, null, at('/')), 0);
  assert.equal(startIndex('start', start, null, at('/add')), null);
});

test('every step has an element to light and a screen it fits', () => {
  const places = [at('/'), at('/', '?graph=1'), at('/', '?person=x'), at('/add'), at('/me')];
  for (const steps of Object.values(ROUTES)) {
    for (const step of steps) {
      assert.ok(step.anchors.length > 0, step.key);
      assert.ok(places.some((here) => step.fits(here)), step.key);
    }
  }
});

test('the bubble stays on the screen and off the lit area', () => {
  const view = { x: 0, y: 0, w: 320, h: 568 };
  const bubble = { w: 296, h: 170 };
  const lits = [
    { x: 100, y: 60, w: 110, h: 90 }, // near the top
    { x: 10, y: 300, w: 300, h: 180 }, // low
    { x: 80, y: 500, w: 80, h: 68 }, // a tab
    { x: 0, y: 60, w: 320, h: 460 }, // the whole graph: it gives way
  ];
  for (const lit of lits) {
    const placed = placeBubble(lit, bubble, view);
    assert.ok(placed.x >= EDGE && placed.x + bubble.w <= view.w - EDGE);
    assert.ok(placed.y >= EDGE && placed.y + bubble.h <= view.h - EDGE);
    assert.ok(placed.y >= placed.lit.y + placed.lit.h || placed.y + bubble.h <= placed.lit.y);
    assert.ok(placed.lit.h > 60);
  }
});
