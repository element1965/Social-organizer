/**
 * Layout for a picture of many separate networks. No three.js and no DOM here: it runs in a worker, or in
 * slices on the page when a worker is not available.
 *
 * Two independent parts:
 * - `packNetworks` gives every network a round slot whose size depends only on how many people it has. The
 *   slots are known before anybody is placed, so a network never moves while another one is still forming.
 * - `NetworkLayout` places the people of one network inside its slot: springs along the links, everybody
 *   pushes everybody else (Barnes-Hut octree), a light pull to the middle.
 *
 * Everything is deterministic: the same network always gets the same shape.
 */

/** Radius of a network's slot: grows with the cube root of its people, so all networks are equally dense. */
export function slotRadius(people: number): number {
  return 9 * Math.cbrt(Math.max(1, people)) + 2;
}

/** Radius of the flat patch where the people without links stand. */
export function patchRadius(people: number): number {
  return people > 0 ? PATCH_STEP * Math.sqrt(people) + 4 : 0;
}
const PATCH_STEP = 4.2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export interface Slot {
  x: number;
  y: number;
  r: number;
}

/** Free space between two slots. The names under them have room of their own. */
const GAP = 14;
/** The largest networks are placed one by one, close to each other; the many small ones go around them in rings */
const CORE = 12;
const ANGLES = 48;

export interface Box { x0: number; y0: number; x1: number; y1: number }
/** Width and height of a name */
export interface NameSize { w: number; h: number }

export interface Packed {
  slots: Slot[];
  patch: Slot | null;
  /** Everything, the names included */
  box: Box;
  /** So many networks, from the largest on, have free room under them for their name */
  named: number;
}

/** The free rectangle under a slot where its name goes. */
export function nameBox(slot: Slot, name: NameSize): Box {
  return { x0: slot.x - name.w / 2, x1: slot.x + name.w / 2, y0: slot.y - slot.r - name.h, y1: slot.y - slot.r };
}

export function circleMeetsBox(slot: Slot, box: Box, free = 0): boolean {
  const dx = Math.max(box.x0 - slot.x, 0, slot.x - box.x1), dy = Math.max(box.y0 - slot.y, 0, slot.y - box.y1);
  return Math.hypot(dx, dy) < slot.r + free;
}

/**
 * Slots for networks sorted largest first: the largest in the middle, the next ones as close to it as they and
 * their names fit, the rest around them in rings, where every network owns its wedge. Two slots never overlap,
 * nor does a slot a name. All slots lie in one plane that faces the camera: the first view is a map without
 * anything hidden behind. The people without links get a slot of their own: below the networks on a tall
 * screen, beside them on a wide one.
 * `names`: sizes of the names that need room, in units of the map, for the first networks and for the patch.
 * `stretch`: above 1 the networks spread more to the sides, below 1 more up and down.
 */
export function packNetworks(
  sizes: ArrayLike<number>, alone: number, wide: boolean,
  names: { networks: NameSize[]; alone?: NameSize } = { networks: [] }, stretch = 1,
): Packed {
  const slots: Slot[] = [];
  const rooms: Box[] = [];
  const core = Math.min(CORE, sizes.length);
  const put = (slot: Slot, name: NameSize | undefined) => {
    slots.push(slot);
    if (name) rooms.push(nameBox(slot, name));
  };
  const free = (slot: Slot, name: NameSize | undefined): boolean => {
    for (const s of slots) if (Math.hypot(s.x - slot.x, s.y - slot.y) < s.r + slot.r + GAP) return false;
    for (const room of rooms) if (circleMeetsBox(slot, room, GAP / 3)) return false;
    if (!name) return true;
    const own = nameBox(slot, name);
    for (const s of slots) if (circleMeetsBox(s, own, GAP / 3)) return false;
    return !rooms.some((room) => own.x0 < room.x1 && own.x1 > room.x0 && own.y0 < room.y1 && own.y1 > room.y0);
  };
  for (let i = 0; i < core; i++) {
    const r = slotRadius(sizes[i]!), name = names.networks[i];
    if (i === 0) {
      put({ x: 0, y: 0, r }, name);
      continue;
    }
    let best: Slot | null = null, cost = Infinity;
    const from = slots[0]!.r + r + GAP, step = Math.max(r / 3, slots[0]!.r / 16, (name?.w ?? 0) / 24);
    for (let d = from; d / Math.max(stretch, 1 / stretch) < cost; d += step) {
      for (let a = 0; a < ANGLES; a++) {
        const angle = ((a + 0.5) / ANGLES) * 2 * Math.PI, x = Math.cos(angle) * d, y = Math.sin(angle) * d;
        const c = Math.hypot(x / stretch, y * stretch);
        if (c < cost - 1e-6 && free({ x, y, r }, name)) {
          best = { x, y, r };
          cost = c;
        }
      }
    }
    put(best!, name);
  }

  let inner = 0; // where the current ring starts
  for (const s of slots) inner = Math.max(inner, Math.hypot(s.x, s.y) + s.r);
  for (const room of rooms) inner = Math.max(inner, Math.hypot(Math.max(-room.x0, room.x1), Math.max(-room.y0, room.y1)));
  inner += GAP;
  let outer = inner; // where it ends
  let angle = 0; // how much of it is taken
  let ring: number[] = [];
  const wedge = (r: number) => 2 * Math.asin(Math.min(1, (r + GAP / 2) / (inner + r)));
  const spread = () => {
    // What is left of the ring's circle is shared out evenly between its networks
    const extra = ring.length > 1 ? (2 * Math.PI - angle) / ring.length : 0;
    let at = Math.PI / 6;
    for (const i of ring) {
      const s = slots[i]!, own = wedge(s.r) + extra;
      s.x = Math.cos(at + own / 2) * (inner + s.r);
      s.y = Math.sin(at + own / 2) * (inner + s.r);
      at += own;
    }
    ring = [];
  };
  for (let i = core; i < sizes.length; i++) {
    const r = slotRadius(sizes[i]!);
    if (ring.length > 0 && angle + wedge(r) > 2 * Math.PI) {
      spread();
      inner = outer;
      angle = 0;
    }
    slots.push({ x: 0, y: 0, r });
    ring.push(i);
    angle += wedge(r);
    outer = Math.max(outer, inner + 2 * r + GAP);
  }
  spread();

  const named = Math.min(core, names.networks.length);
  const around = () => {
    const box = boundsOf(patch ? [...slots, patch] : slots);
    for (const room of rooms) {
      box.x0 = Math.min(box.x0, room.x0);
      box.x1 = Math.max(box.x1, room.x1);
      box.y0 = Math.min(box.y0, room.y0);
    }
    return box;
  };
  let patch: Slot | null = null;
  if (alone > 0) {
    const r = patchRadius(alone), name = names.alone, half = Math.max(r, (name?.w ?? 0) / 2);
    if (slots.length === 0) patch = { x: 0, y: 0, r };
    else {
      const box = around();
      patch = wide
        ? { x: box.x1 + GAP + half, y: (box.y0 + box.y1) / 2, r }
        : { x: (box.x0 + box.x1) / 2, y: box.y0 - GAP - r, r };
    }
    if (name) rooms.push(nameBox(patch, name));
  }
  return { slots, patch, box: around(), named };
}

/**
 * The same with names given in pixels. How much of the map a name takes depends on the scale the whole map is
 * shown at, and that on how much room the names take, so the two are brought together step by step. Where a
 * small screen has no room for all names, the smaller networks go without.
 * `scale`: units of the map per pixel when this box is on screen.
 */
export function packForView(
  sizes: ArrayLike<number>, alone: number, wide: boolean,
  names: { networks: NameSize[]; alone?: NameSize }, scale: (box: Box) => number, stretch = 1,
): Packed {
  const plain = packNetworks(sizes, alone, wide, undefined, stretch);
  const base = scale(plain.box);
  const at = (count: number, units: number) => {
    const size = ({ w, h }: NameSize): NameSize => ({ w: w * units, h: h * units });
    return packNetworks(sizes, alone, wide, {
      networks: names.networks.slice(0, count).map(size),
      ...(names.alone ? { alone: size(names.alone) } : {}),
    }, stretch);
  };
  for (let count = Math.min(CORE, sizes.length, names.networks.length); count >= 0; count -= count > 6 ? 2 : 1) {
    let units = base;
    for (let round = 0; round < 8 && units < base * NAMES_COST; round++) {
      const packed = at(count, units);
      const needed = scale(packed.box);
      if (needed <= units) return packed;
      units = needed * 1.01;
    }
  }
  return at(0, base * 1.2);
}
/** The names may make the whole map so much smaller, not more */
const NAMES_COST = 1.6;

export function boundsOf(slots: Iterable<Slot>): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of slots) {
    x0 = Math.min(x0, s.x - s.r);
    x1 = Math.max(x1, s.x + s.r);
    y0 = Math.min(y0, s.y - s.r);
    y1 = Math.max(y1, s.y + s.r);
  }
  return x0 <= x1 ? { x0, y0, x1, y1 } : { x0: -1, y0: -1, x1: 1, y1: 1 };
}

/** The people without links, as a sunflower: an even, tidy patch in the plane of the map. */
export function fillPatch(patch: Slot, out: Float32Array, from: number, count: number): void {
  for (let i = 0; i < count; i++) {
    const r = PATCH_STEP * Math.sqrt(i + 0.5);
    out[(from + i) * 3] = patch.x + Math.cos(i * GOLDEN) * r;
    out[(from + i) * 3 + 1] = patch.y + Math.sin(i * GOLDEN) * r;
    out[(from + i) * 3 + 2] = 0;
  }
}

const LINK_LENGTH = 12;
const CHARGE = 30;
const GRAVITY = 0.035;
const FRICTION = 0.6;
const THETA2 = 1.3 * 1.3;
/** Past this distance people no longer push each other: branches fold into a ball instead of reaching out */
const REACH = 90;
const REACH2 = REACH * REACH;
const MAX_STEP = 9;

/** One network. Call `step()` until it returns false; `write()` gives the positions at any moment. */
export class NetworkLayout {
  private readonly pos: Float64Array;
  private readonly vel: Float64Array;
  private readonly bias: Float64Array;
  private readonly pull: Float64Array;
  private tick = 0;
  readonly ticks: number;

  // Octree, rebuilt on every step: 8 children per cell (0 = none, > 0 = cell, < 0 = person −1 − i)
  private child = new Int32Array(0);
  private mass = new Float64Array(0);
  private cx = new Float64Array(0);
  private cy = new Float64Array(0);
  private cz = new Float64Array(0);
  /** People at exactly the same place hang on the first one of them */
  private readonly twin: Int32Array;
  private readonly stack = new Int32Array(1024);
  private readonly stackSize = new Float64Array(1024);

  /** `links`: pairs of positions inside this network. */
  constructor(private readonly n: number, private readonly links: Int32Array) {
    this.pos = new Float64Array(n * 3);
    this.vel = new Float64Array(n * 3);
    this.twin = new Int32Array(n);
    this.ticks = n < 3 ? 1 : n < 60 ? 160 : n < 1000 ? 240 : 130;
    const degree = new Int32Array(n);
    for (const p of links) degree[p]!++;
    const count = links.length / 2;
    this.bias = new Float64Array(count);
    this.pull = new Float64Array(count);
    for (let l = 0; l < count; l++) {
      const a = degree[links[l * 2]!]!, b = degree[links[l * 2 + 1]!]!;
      this.bias[l] = a / (a + b);
      this.pull[l] = 1 / Math.min(a, b);
    }
    this.start(degree);
  }

  /**
   * The start already looks like the network: the best connected person in the middle, everybody else one hop
   * away from the person who leads to them, their branch heading outwards.
   */
  private start(degree: Int32Array): void {
    const { n, links, pos } = this;
    const first = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) first[i + 1] = first[i]! + degree[i]!;
    const next = first.slice(0, n);
    const list = new Int32Array(links.length);
    for (let l = 0; l < links.length; l += 2) {
      list[next[links[l]!]!++] = links[l + 1]!;
      list[next[links[l + 1]!]!++] = links[l]!;
    }
    let hub = 0;
    for (let i = 1; i < n; i++) if (degree[i]! > degree[hub]!) hub = i;
    const seen = new Uint8Array(n);
    const queue = new Int32Array(n);
    seen[hub] = 1;
    queue[0] = hub;
    let tail = 1;
    for (let head = 0; head < tail; head++) {
      const p = queue[head]!;
      const px = pos[p * 3]!, py = pos[p * 3 + 1]!, pz = pos[p * 3 + 2]!;
      const out = Math.hypot(px, py, pz) || 1;
      const kids = first[p + 1]! - first[p]!;
      let k = 0;
      for (let e = first[p]!; e < first[p + 1]!; e++) {
        const c = list[e]!;
        if (seen[c]) continue;
        seen[c] = 1;
        queue[tail++] = c;
        // Children stand on a small sphere pushed away from the middle
        const u = 1 - (2 * (k + 0.5)) / kids, q = Math.sqrt(Math.max(0, 1 - u * u)), a = k * GOLDEN + p;
        const hop = LINK_LENGTH * (0.6 + 0.12 * Math.sqrt(kids)), push = p === hub ? 0 : hop * 0.9;
        pos[c * 3] = px + q * Math.cos(a) * hop + (px / out) * push;
        pos[c * 3 + 1] = py + u * hop + (py / out) * push;
        pos[c * 3 + 2] = pz + q * Math.sin(a) * hop + (pz / out) * push;
        k++;
      }
    }
    if (n === 2) {
      pos.fill(0);
      pos[0] = -LINK_LENGTH / 2;
      pos[3] = LINK_LENGTH / 2;
      this.tick = this.ticks;
    }
  }

  get progress(): number {
    return this.tick / this.ticks;
  }

  /** One round of forces. False when the network has settled. */
  step(): boolean {
    if (this.tick >= this.ticks) return false;
    const { n, pos, vel, links, bias, pull } = this;
    // From 1 to about 0.003 over the run
    const alpha = Math.pow(0.003, this.tick / this.ticks);
    this.tick++;

    for (let l = 0; l < bias.length; l++) {
      const a = links[l * 2]! * 3, b = links[l * 2 + 1]! * 3;
      const dx = pos[b]! + vel[b]! - pos[a]! - vel[a]!;
      const dy = pos[b + 1]! + vel[b + 1]! - pos[a + 1]! - vel[a + 1]!;
      const dz = pos[b + 2]! + vel[b + 2]! - pos[a + 2]! - vel[a + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3;
      const k = ((d - LINK_LENGTH) / d) * alpha * pull[l]!;
      const toB = k * bias[l]!, toA = k - toB;
      vel[b]! -= dx * toB; vel[b + 1]! -= dy * toB; vel[b + 2]! -= dz * toB;
      vel[a]! += dx * toA; vel[a + 1]! += dy * toA; vel[a + 2]! += dz * toA;
    }

    this.repel(alpha * CHARGE);

    for (let i = 0; i < n; i++) {
      const o = i * 3;
      let vx = (vel[o]! - pos[o]! * GRAVITY * alpha) * FRICTION;
      let vy = (vel[o + 1]! - pos[o + 1]! * GRAVITY * alpha) * FRICTION;
      let vz = (vel[o + 2]! - pos[o + 2]! * GRAVITY * alpha) * FRICTION;
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed > MAX_STEP) {
        vx *= MAX_STEP / speed; vy *= MAX_STEP / speed; vz *= MAX_STEP / speed;
      }
      vel[o] = vx; vel[o + 1] = vy; vel[o + 2] = vz;
      pos[o]! += vx; pos[o + 1]! += vy; pos[o + 2]! += vz;
    }
    return this.tick < this.ticks;
  }

  private grow(cells: number): void {
    const capacity = Math.max(64, cells * 2);
    const child = new Int32Array(capacity * 8);
    child.set(this.child);
    this.child = child;
    for (const key of ['mass', 'cx', 'cy', 'cz'] as const) {
      const next = new Float64Array(capacity);
      next.set(this[key]);
      this[key] = next;
    }
  }

  private repel(strength: number): void {
    const { n, pos, vel, twin, stack, stackSize } = this;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n * 3; i++) {
      const v = pos[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const size = hi - lo + 1e-3;

    // Build. Cell 0 is the whole cube.
    if (this.mass.length < n) this.grow(n);
    let cells = 1;
    this.child.fill(0, 0, 8);
    for (let i = 0; i < n; i++) {
      twin[i] = -1;
      const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
      let cell = 0, half = size / 2, mx = lo + half, my = lo + half, mz = lo + half;
      for (;;) {
        const oct = (x >= mx ? 1 : 0) | (y >= my ? 2 : 0) | (z >= mz ? 4 : 0);
        const at = cell * 8 + oct;
        const c = this.child[at]!;
        if (c === 0) {
          this.child[at] = -1 - i;
          break;
        }
        half /= 2;
        mx += oct & 1 ? half : -half;
        my += oct & 2 ? half : -half;
        mz += oct & 4 ? half : -half;
        if (c > 0) {
          cell = c;
          continue;
        }
        const other = -1 - c;
        if (half < 1e-6) {
          twin[i] = twin[other]!;
          twin[other] = i;
          break;
        }
        // Somebody already stands here: split the cell and put them one level down
        if (cells >= this.mass.length) this.grow(cells);
        const fresh = cells++;
        this.child.fill(0, fresh * 8, fresh * 8 + 8);
        const down = (pos[other * 3]! >= mx ? 1 : 0) | (pos[other * 3 + 1]! >= my ? 2 : 0) | (pos[other * 3 + 2]! >= mz ? 4 : 0);
        this.child[fresh * 8 + down] = c;
        this.child[at] = fresh;
        cell = fresh;
      }
    }

    // Weights and centres, deepest cells first (a child always has a larger number than its parent)
    const { child, mass, cx, cy, cz } = this;
    for (let cell = cells - 1; cell >= 0; cell--) {
      let m = 0, sx = 0, sy = 0, sz = 0;
      for (let at = cell * 8; at < cell * 8 + 8; at++) {
        const c = child[at]!;
        if (c > 0) {
          m += mass[c]!; sx += cx[c]! * mass[c]!; sy += cy[c]! * mass[c]!; sz += cz[c]! * mass[c]!;
        } else if (c < 0) {
          for (let p = -1 - c; p >= 0; p = twin[p]!) {
            m++; sx += pos[p * 3]!; sy += pos[p * 3 + 1]!; sz += pos[p * 3 + 2]!;
          }
        }
      }
      mass[cell] = m; cx[cell] = sx / m; cy[cell] = sy / m; cz[cell] = sz / m;
    }

    for (let i = 0; i < n; i++) {
      const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
      let vx = 0, vy = 0, vz = 0;
      let top = 1;
      stack[0] = 0;
      stackSize[0] = size;
      while (top > 0) {
        const cell = stack[--top]!, side = stackSize[top]!;
        for (let at = cell * 8; at < cell * 8 + 8; at++) {
          const c = child[at]!;
          if (c === 0) continue;
          if (c > 0) {
            const dx = x - cx[c]!, dy = y - cy[c]!, dz = z - cz[c]!;
            const d2 = dx * dx + dy * dy + dz * dz, s = side / 2;
            const reach = REACH + s * 1.74; // nobody in the cell stands further from its centre of mass
            if (d2 > reach * reach) continue;
            if (s * s < THETA2 * d2) {
              if (d2 < REACH2) {
                const k = (strength * mass[c]!) / d2;
                vx += dx * k; vy += dy * k; vz += dz * k;
              }
            } else {
              stack[top] = c;
              stackSize[top++] = s;
            }
            continue;
          }
          for (let p = -1 - c; p >= 0; p = twin[p]!) {
            if (p === i) continue;
            let dx = x - pos[p * 3]!;
            const dy = y - pos[p * 3 + 1]!, dz = z - pos[p * 3 + 2]!;
            let d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < 1e-6) { dx = i < p ? 0.01 : -0.01; d2 = 1; }
            if (d2 >= REACH2) continue;
            const k = strength / Math.max(d2, 4);
            vx += dx * k; vy += dy * k; vz += dz * k;
          }
        }
      }
      vel[i * 3]! += vx; vel[i * 3 + 1]! += vy; vel[i * 3 + 2]! += vz;
    }
  }

  /** Positions inside the slot: centred, scaled to the slot's radius, the few far ends drawn in. */
  write(slot: Slot, out: Float32Array, from: number): void {
    const { n, pos } = this;
    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < n; i++) { mx += pos[i * 3]!; my += pos[i * 3 + 1]!; mz += pos[i * 3 + 2]!; }
    mx /= n; my /= n; mz /= n;
    const far = new Float64Array(n);
    for (let i = 0; i < n; i++) far[i] = Math.hypot(pos[i * 3]! - mx, pos[i * 3 + 1]! - my, pos[i * 3 + 2]! - mz);
    const body = far.slice().sort()[Math.floor((n - 1) * 0.9)]! || 1;
    const k = (slot.r * 0.8) / body;
    for (let i = 0; i < n; i++) {
      const r = (far[i]! * k) / slot.r;
      // Linear up to 0.8 of the slot; whoever stands further is folded into the last fifth
      const fit = k * (r > 0.8 ? (0.8 + 0.2 * (1 - Math.exp(-(r - 0.8) / 0.2))) / r : 1);
      out[(from + i) * 3] = slot.x + (pos[i * 3]! - mx) * fit;
      out[(from + i) * 3 + 1] = slot.y + (pos[i * 3 + 1]! - my) * fit;
      out[(from + i) * 3 + 2] = (pos[i * 3 + 2]! - mz) * fit;
    }
  }
}

export interface LayoutJob {
  slots: Slot[];
  /** People in each network; the networks take consecutive positions */
  sizes: number[];
  /** Pairs of positions, all networks together */
  links: Int32Array;
}

export interface LayoutPart {
  /** First position covered by `xyz` */
  from: number;
  xyz: Float32Array;
  /** 0..1 over the whole job */
  progress: number;
  /** These positions are final */
  settled: boolean;
}

/** Where everybody starts. Cheap enough for the page itself (one walk over the links), so the first picture waits for no worker. */
export function startPositions(job: LayoutJob): Float32Array {
  const first = layoutNetworks(job, 0, () => 0).next().value;
  return first ? first.xyz : new Float32Array(0);
}

/**
 * Lays out all networks. Yields the start of everybody first, then the current state of the networks being
 * placed about every `every` ms, so the picture is there at once and forms in front of the reader.
 * The caller decides how long to run between two `next()` calls; a yield without a value is only a pause.
 */
export function* layoutNetworks(job: LayoutJob, every: number, now: () => number): Generator<LayoutPart | undefined, void, void> {
  const { slots, sizes, links } = job;
  const starts: number[] = [];
  let people = 0;
  for (const size of sizes) {
    starts.push(people);
    people += size;
  }
  const networkOf = new Int32Array(people);
  for (let i = 0; i < sizes.length; i++) networkOf.fill(i, starts[i]!, starts[i]! + sizes[i]!);
  const counts = new Int32Array(sizes.length);
  for (let l = 0; l < links.length; l += 2) counts[networkOf[links[l]!]!]!++;
  const own = Array.from(counts, (count) => new Int32Array(count * 2));
  counts.fill(0);
  for (let l = 0; l < links.length; l += 2) {
    const net = networkOf[links[l]!]!, at = counts[net]!++ * 2;
    own[net]![at] = links[l]! - starts[net]!;
    own[net]![at + 1] = links[l + 1]! - starts[net]!;
  }

  const layouts = sizes.map((size, i) => new NetworkLayout(size, own[i]!));
  const all = new Float32Array(people * 3);
  layouts.forEach((layout, i) => layout.write(slots[i]!, all, starts[i]!));
  yield { from: 0, xyz: all, progress: people === 0 ? 1 : 0, settled: people === 0 };
  if (people === 0) return;

  const cost = (i: number) => layouts[i]!.ticks * sizes[i]! * Math.log2(sizes[i]! + 1);
  const total = sizes.reduce((sum, _, i) => sum + cost(i), 0) || 1;
  let done = 0;
  let last = now();
  // Neighbours in the list that settle within one interval travel together
  let batch = 0;
  const part = (from: number, to: number, progress: number, settled: boolean): LayoutPart => {
    const xyz = new Float32Array((starts[to]! + sizes[to]! - starts[from]!) * 3);
    for (let i = from; i <= to; i++) layouts[i]!.write(slots[i]!, xyz, starts[i]! - starts[from]!);
    return { from: starts[from]!, xyz, progress, settled };
  };
  for (let i = 0; i < layouts.length; i++) {
    const layout = layouts[i]!;
    while (layout.step()) {
      if (now() - last < every) {
        yield undefined;
        continue;
      }
      if (batch < i) yield part(batch, i - 1, done / total, true);
      batch = i;
      yield part(i, i, (done + cost(i) * layout.progress) / total, false);
      last = now();
    }
    done += cost(i);
    if (now() - last >= every || i === layouts.length - 1) {
      yield part(batch, i, done / total, true);
      batch = i + 1;
      last = now();
    }
  }
}
