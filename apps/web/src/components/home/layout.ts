/**
 * Where everyone stands in the home page's network: you in the centre, 50 people you know around you, 50 more for
 * each of them, and 50 more for each of those. The same model as the app's graph (@so/graph-3d): a ball whose
 * shells are the handshakes, everyone beside the person who brought them in, and a dust of far people around it.
 * Seeded, so the picture is the same for every visitor. All of it is plain numbers; network.ts puts them on the GPU.
 */
const PER_PERSON = 50;
export const FIRST = PER_PERSON;
export const SECOND = PER_PERSON ** 2;
const THIRD = PER_PERSON ** 3;
/** People told in the picture of the example; the numbers beside it are its own. */
const NEED_SUM = 300;
/** People who take part in the example. */
const TAKING_PART = 24;

/** Shell radius by handshake: the app's proportions (BALL_SHELLS in graph-3d: 0.38, 0.7, 1). */
const SHELL = [0, 1, 1.84, 2.63] as const;
/** Per node: the place, then the place of the person who brought them in. */
export const NODE_PLACE = 6;
/** Per node: level, own random, place in the notification order (-1: not notified), role (1 takes part, .5 connects you with someone
 * who takes part, 0 everyone else). */
export const NODE_META = 4;

export interface Links { count: number; place: Float32Array; meta: Float32Array }

export interface Inner {
  count: number;
  place: Float32Array;
  meta: Float32Array;
  /** Node index of the person who brought this node in. */
  parent: Int32Array;
  /** The links between you and those who take part: level, phase of the message on it, order, 1. */
  paths: Links;
  /** The chain of the opening, link by link: 0..3 from you outwards in the level field. */
  chain: Links;
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Spot = readonly [number, number, number];

/**
 * The people of the opening's chain: you, someone you know, and three more handshakes. Set by hand for the angle the
 * opening is held at (network.ts), so their faces stand apart and the line reads from you outwards.
 */
export const CHAIN: readonly Spot[] = [[0, 0, 0], [0.5, 0.62, 0.4], [1.14, 0.1, 0.6], [1.4, 0.94, 0.3], [1.7, 1.62, 0]];

/** Bell-shaped, roughly -1..1. */
const bell = (rnd: () => number) => (rnd() + rnd() + rnd() - 1.5) / 1.5;

const length = (x: number, y: number, z: number) => Math.hypot(x, y, z) || 1;

/** A point near the direction of `from`, `wide` away from it at most, at the given distance from the centre. */
function beside(rnd: () => number, from: Spot, wide: number, radius: number): Spot {
  const own = length(...from);
  const x = from[0] / own + bell(rnd) * wide;
  const y = from[1] / own + bell(rnd) * wide;
  const z = from[2] / own + bell(rnd) * wide;
  const to = radius / length(x, y, z);
  return [x * to, y * to, z * to];
}

/** A random direction, evenly over the sphere, at the given distance. */
function anywhere(rnd: () => number, radius: number): Spot {
  const y = rnd() * 2 - 1;
  const turn = rnd() * Math.PI * 2;
  const flat = Math.sqrt(1 - y * y);
  return [Math.cos(turn) * flat * radius, y * radius, Math.sin(turn) * flat * radius];
}

export function buildInner(): Inner {
  const rnd = seeded(11);
  const count = 1 + FIRST + SECOND;
  const place = new Float32Array(count * NODE_PLACE);
  const meta = new Float32Array(count * NODE_META);
  const parent = new Int32Array(count);

  const own = (node: number): Spot => [place[node * NODE_PLACE]!, place[node * NODE_PLACE + 1]!, place[node * NODE_PLACE + 2]!];
  const put = (i: number, at: Spot, from: number, level: number) => {
    place.set([...at, ...own(from)], i * NODE_PLACE);
    meta.set([level, rnd(), -1, 0], i * NODE_META);
    parent[i] = from;
  };
  put(0, [0, 0, 0], 0, 0);

  // Evenly over the first shell (Fibonacci lattice), a little out of line so it does not look like a grid.
  for (let i = 0; i < FIRST; i++) {
    const y = 1 - (2 * (i + 0.5)) / FIRST;
    const turn = Math.PI * (3 - Math.sqrt(5)) * i;
    const flat = Math.sqrt(1 - y * y);
    put(1 + i, beside(rnd, [Math.cos(turn) * flat, y, Math.sin(turn) * flat], 0.16, SHELL[1] * (1 + bell(rnd) * 0.16)), 0, 1);
  }
  for (let i = 0; i < SECOND; i++) {
    const from = 1 + Math.floor(i / PER_PERSON);
    put(1 + FIRST + i, beside(rnd, own(from), 0.42, SHELL[2] * (1 + bell(rnd) * 0.2)), from, 2);
  }

  // Nearest first: everyone you know, then people they know, until the notifications run out.
  const shuffle = (from: number, length: number) => {
    const list = Array.from({ length }, (_, i) => from + i);
    for (let i = length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    return list;
  };
  const near = shuffle(1, FIRST);
  const far = shuffle(1 + FIRST, SECOND).slice(0, NEED_SUM - FIRST);
  [...near, ...far].forEach((node, i) => { meta[node * NODE_META + 2] = i / NEED_SUM; });

  const taking: number[] = near.slice(0, 7);
  const direct = new Set(taking);
  for (const node of far) {
    if (taking.length === TAKING_PART) break;
    if (!direct.has(parent[node]!)) taking.push(node);
  }
  for (const node of taking) {
    meta[node * NODE_META + 3] = 1;
    if (parent[node]! > 0) meta[parent[node]! * NODE_META + 3] = 0.5;
  }
  // The way a message takes between you and those who take part, link by link; links of one chain share a phase.
  const links = new Map<number, number>();
  taking.forEach((node, i) => {
    const phase = (i * 0.618) % 1;
    const near = parent[node]!;
    if (near && !links.has(near)) links.set(near, phase);
    links.set(node, near ? links.get(near)! : phase);
  });
  const paths = { count: links.size, place: new Float32Array(links.size * NODE_PLACE), meta: new Float32Array(links.size * NODE_META) };
  [...links].forEach(([node, phase], i) => {
    paths.place.set(place.subarray(node * NODE_PLACE, (node + 1) * NODE_PLACE), i * NODE_PLACE);
    paths.meta.set([meta[node * NODE_META]!, phase, meta[node * NODE_META + 2]!, 1], i * NODE_META);
  });

  const steps = CHAIN.length - 1;
  const chain: Links = { count: steps, place: new Float32Array(steps * NODE_PLACE), meta: new Float32Array(steps * NODE_META) };
  for (let i = 0; i < steps; i++) {
    chain.place.set([...CHAIN[i + 1]!, ...CHAIN[i]!], i * NODE_PLACE);
    chain.meta.set([i, 0, -1, 1], i * NODE_META);
  }
  return { count, place, meta, parent, paths, chain };
}

/** The app's dust of far people (4th to 6th handshake): how many, not who, so no links and no order. */
export function buildDust(count: number): Float32Array {
  const rnd = seeded(31);
  return new Float32Array(Array.from({ length: count }, () => anywhere(rnd, SHELL[3] * (0.95 + rnd() * 0.75))).flat());
}

/** Per person of the third handshake: the place, the place of who brought them in, own random. */
export const OUTER_STRIDE = 7;

/**
 * The third handshake, in random order so any first part of it is an even sample.
 * Built in slices: `pause` is awaited between them, so a slow phone keeps scrolling meanwhile.
 */
export async function buildOuter(inner: Inner, pause: () => Promise<void>): Promise<{ count: number; data: Float32Array }> {
  const rnd = seeded(23);
  const data = new Float32Array(THIRD * OUTER_STRIDE);
  const order = new Uint32Array(THIRD).map((_, i) => i);
  for (let i = THIRD - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const kept = order[i]!;
    order[i] = order[j]!;
    order[j] = kept;
  }
  for (let i = 0, k = 0; i < SECOND; i++) {
    if (i % 125 === 0) await pause();
    const at = (1 + FIRST + i) * NODE_PLACE;
    const from: Spot = [inner.place[at]!, inner.place[at + 1]!, inner.place[at + 2]!];
    for (let j = 0; j < PER_PERSON; j++, k++) {
      data.set([...beside(rnd, from, 0.2, SHELL[3] * (1.04 + bell(rnd) * 0.22)), ...from, rnd()], order[k]! * OUTER_STRIDE);
    }
  }
  return { count: THIRD, data };
}
