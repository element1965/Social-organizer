import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNetworks } from '@so/graph-3d/networks';
import { circleMeetsBox, layoutNetworks, nameBox, packForView, packNetworks } from '../../../packages/graph-3d/dist/networks/layout.js';

// What `cluster.map` answers for: a1 - a2 - (deleted) - a3 - a4, the triangle b1 b2 b3, and s1 and s2 without links.
// `links` holds, per person, their position, how many links follow, and the steps to the other ends.
const answer = {
  ids: ['a1', 'a2', 'bridge', 'a3', 'a4', 'b1', 'b2', 'b3', 's1', 's2'],
  names: ['Ann', 'Ben', null, 'Cleo', 'Dan', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida'],
  networks: [{ size: 5, people: 4, root: 0 }, { size: 3, people: 3, root: 5 }],
  links: [0, 1, 1, 1, 1, 1, 2, 1, 1, 3, 1, 1, 5, 2, 1, 1, 6, 1, 1],
  people: 9,
  alone: 2,
};

const run = (sizes, links, slots = packNetworks(sizes, 0, false).slots) =>
  [...layoutNetworks({ sizes, links: Int32Array.from(links), slots }, 0, () => 0)].filter(Boolean);

test('unpacks the answer of the server', () => {
  const data = readNetworks(answer);
  assert.equal(readNetworks(answer), data);
  assert.deepEqual([...data.links], [0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 5, 7, 6, 7]);
  assert.deepEqual([...data.degree], [1, 2, 2, 2, 1, 2, 2, 2, 0, 0]);
  assert.deepEqual([...data.networkOf], [0, 0, 0, 0, 0, 1, 1, 1, 2, 2]);
  assert.deepEqual(data.neighbours(1).map((n) => data.ids[n]), ['bridge', 'a1']);
  assert.deepEqual(data.neighbours(8), []);
  assert.deepEqual(data.networks.map(({ start, root, hub }) => ({ start, root, hub })), [{ start: 0, root: 0, hub: 1 }, { start: 5, root: 5, hub: 5 }]);
});

test('names a network only after somebody who is still there', () => {
  const names = [null, ...answer.names.slice(1)];
  const [first] = readNetworks({ ...answer, names }).networks;
  assert.equal(names[first.root], 'Ben');
  assert.equal(names[first.hub], 'Ben');
});

test('no networks: the placing is over at once', () => {
  const data = readNetworks({ ids: ['s1'], names: ['Hal'], networks: [], links: [], people: 1, alone: 1 });
  assert.deepEqual([...data.networkOf], [0]);
  assert.deepEqual(run([], []).map(({ progress, settled }) => ({ progress, settled })), [{ progress: 1, settled: true }]);
  const { slots, patch, box } = packNetworks([], 1, false);
  assert.equal(slots.length, 0);
  assert.ok(patch.r > 0 && box.x1 > box.x0);
});

test('one pair: two people apart, inside their slot, and a finished layout', () => {
  const { slots } = packNetworks([2], 0, false);
  const last = run([2], [0, 1], slots).at(-1);
  assert.equal(last.progress, 1);
  assert.equal(last.settled, true);
  const [ax, ay, az, bx, by, bz] = last.xyz;
  assert.ok(Math.hypot(ax - bx, ay - by, az - bz) > 5);
  for (const [x, y] of [[ax, ay], [bx, by]]) assert.ok(Math.hypot(x - slots[0].x, y - slots[0].y) <= slots[0].r);
});

test('keeps networks apart and their names off all other networks', () => {
  const sizes = [5200, 1450, 820, 460, 300, 210, 150, 60, 44, 35, 29, 25, ...Array(50).fill(4)];
  const name = { w: 120, h: 20 };
  for (const [width, height] of [[700, 740], [374, 540]]) {
    const scale = (b) => Math.max((b.x1 - b.x0) / width, (b.y1 - b.y0) / height);
    const packed = packForView(sizes, 850, false, { networks: sizes.slice(0, 12).map(() => name), alone: name }, scale);
    assert.ok(packed.named >= 6, `${packed.named} names at ${width} px`);
    const all = [...packed.slots, packed.patch];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        assert.ok(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y) >= all[i].r + all[j].r, `${i} and ${j} overlap`);
      }
    }
    const units = scale(packed.box);
    for (const i of [...Array(packed.named).keys(), all.length - 1]) {
      const room = nameBox(all[i], { w: name.w * units, h: name.h * units });
      all.forEach((slot, j) => assert.ok(j === i || !circleMeetsBox(slot, room), `the name of ${i} lies on ${j}`));
    }
  }
});
