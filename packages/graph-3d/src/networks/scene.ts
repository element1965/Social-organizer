import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GRAPH_COLORS, GRAPH_COLORS_LIGHT, networkColor, parseColor } from '../palette';
import type { NetworksData } from './data';
import { boundsOf, circleMeetsBox, fillPatch, packForView, slotRadius, startPositions, type Box, type LayoutPart, type Packed, type Slot } from './layout';
import { runLayout } from './runLayout';

/**
 * Every network on one picture. Two draw calls whatever the size: all people are one `Points`, all links one
 * `LineSegments`. Dots are opaque and write depth, so nothing has to be sorted when the camera turns, and a
 * frame costs the same at 700 and at 10,000 people. It renders only when something has changed.
 */

export interface NetworksInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SceneTexts {
  /** Shown instead of a name for a deleted account */
  deleted: string;
  /** Names the patch of people without links */
  alone: string;
  /** For the numbers beside the names */
  language: string;
}

export interface SceneCallbacks {
  onPerson: (person: number | null) => void;
  onProgress: (progress: number) => void;
}

const FOV = 45;
const FLY_MS = 850;
const DOT_MIN_PX = 2.6;
/** Up to here a dot grows as the camera comes closer, from here on much slower: close up the links need the room */
const DOT_KNEE_PX = 9;
const DOT_MAX_PX = 24;
const TAP_PX = 6;
const TAP_MS = 500;
/** A finger needs more room than a mouse */
const PICK_TOUCH_PX = 18;
const PICK_MOUSE_PX = 7;
const LABELS_MAX = 22;
/** How far a dimmed person keeps their own colour, 0 is the scene colour */
const DIM = { dark: 0.09, light: 0.22 };
/** Once everybody has their place the picture turns a little to both sides, so its depth shows, and then rests */
const SWAY_MS = 7000;
const SWAY_ANGLE = 0.2;
/** Names: the size of the letters, and the room left and right of them on their backing */
const NAME_FONT = 12;
const NAME_FONT_STRONG = 13;
const NAME_MAX = 180;
const NAME_PAD = 5;

const DOT_VERTEX = /* glsl */ `
attribute float size;
attribute vec3 tint;
attribute float level;
attribute float ring;
uniform float uScale;
uniform float uMin;
uniform float uKnee;
uniform float uMax;
uniform float uFar;
uniform float uSplit;
varying vec3 vTint;
varying float vLevel;
varying float vRing;
varying float vFar;
varying float vPx;
void main() {
  vTint = tint;
  vLevel = level;
  vRing = ring;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float depth = max(0.001, -mv.z);
  vFar = clamp((depth - uFar) / (uFar * 0.5 + 120.0), 0.0, 1.0);
  float px = size * uScale / depth;
  if (px > uKnee) px = sqrt(px * uKnee);
  vPx = clamp(px, uMin, uMax) * (ring > 0.5 ? 1.8 : 1.0) + 1.0;
  gl_PointSize = vPx;
  gl_Position = projectionMatrix * mv;
  // While something is picked out, dimmed people never cover it: it takes the front half of the depth range
  if (uSplit > 0.5) gl_Position.z = 0.5 * gl_Position.z + (level > 0.5 ? -0.5 : 0.5) * gl_Position.w;
  if (ring > 0.5) gl_Position.z = -0.9 * gl_Position.w;
}
`;

const DOT_FRAGMENT = /* glsl */ `
uniform vec3 uScene;
uniform vec3 uInk;
uniform float uDim;
varying vec3 vTint;
varying float vLevel;
varying float vRing;
varying float vFar;
varying float vPx;
void main() {
  float r = length(gl_PointCoord - 0.5) * vPx;
  float edge = 0.5 * vPx - 0.5;
  float a = clamp(edge - r + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  vec3 col = mix(uScene, vTint, mix(uDim, 1.0, vLevel) * (1.0 - 0.5 * vFar * (1.0 - vRing)));
  if (vRing > 0.5) {
    // The chosen person: the dot, a gap, a ring in the ink colour
    float body = edge / 1.8;
    col = mix(col, uScene, smoothstep(body - 0.5, body + 0.5, r));
    col = mix(col, uInk, smoothstep(edge - 3.0, edge - 2.0, r));
  } else {
    // A thin edge in the scene colour keeps dots that touch apart
    float rim = min(1.6, 0.18 * edge);
    col = mix(col, uScene, smoothstep(edge - rim - 0.5, edge - rim + 0.5, r) * step(3.0, edge));
  }
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}
`;

const LINK_VERTEX = /* glsl */ `
attribute vec4 tint;
uniform float uFar;
varying vec4 vTint;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float far = clamp((-mv.z - uFar) / (uFar * 0.5 + 120.0), 0.0, 1.0);
  vTint = vec4(tint.rgb, tint.a * (1.0 - 0.65 * far));
  gl_Position = projectionMatrix * mv;
}
`;

const LINK_FRAGMENT = /* glsl */ `
varying vec4 vTint;
void main() {
  gl_FragColor = vTint;
  #include <colorspace_fragment>
}
`;

/** Kept with the data between visits: coming back from a person's page shows the same picture at once. */
interface Kept {
  packed: Packed;
  xyz: Float32Array;
  settled: boolean;
  camera: { position: THREE.Vector3; target: THREE.Vector3 } | null;
}
const keptOf = new WeakMap<NetworksData, Kept>();

/** The angle of the turn at a moment: to one side, to the other and back, starting and ending at rest. */
function swayAt(ms: number): number {
  const k = Math.min(1, ms / SWAY_MS);
  return SWAY_ANGLE * Math.sin(2 * Math.PI * k) * Math.sin(Math.PI * k) ** 2;
}

interface Label {
  el: HTMLSpanElement;
  text: string;
  w: number;
  h: number;
  shown: boolean;
}

export class NetworksScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 1, 20_000);
  private readonly controls: OrbitControls;
  private readonly dots = new THREE.BufferGeometry();
  private readonly lines = new THREE.BufferGeometry();
  private readonly dotMaterial: THREE.ShaderMaterial;
  private readonly lineMaterial: THREE.ShaderMaterial;
  private readonly slots: Slot[];
  private readonly patch: Slot | null;
  private readonly kept: Kept;

  private readonly at: Float32Array; // where everybody is drawn
  private readonly size: Float32Array;
  private readonly level: Float32Array;
  private readonly ring: Float32Array;
  private readonly tint: Float32Array;
  private readonly linkAt: Float32Array;
  private readonly linkTint: Float32Array;

  private theme: 'light' | 'dark' = 'dark';
  private person: number | null = null;
  private network: number | null = null;
  private hover: number | null = null;
  private numbers: Intl.NumberFormat;
  private reduced = false;
  private insets: NetworksInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  private readonly shift = { x: 0, y: 0 };
  private width = 1;
  private height = 1;

  private moving = false;
  private dirty = true;
  private touched = false;
  private sway = 0;
  private raf = 0;
  private last = 0;
  private dpr = 1;
  private slow = 0;
  private readonly stopLayout: () => void;
  private readonly fly = {
    on: false, t0: 0,
    p0: new THREE.Vector3(), p1: new THREE.Vector3(), l0: new THREE.Vector3(), l1: new THREE.Vector3(),
  };
  private readonly labels = new Map<string, Label>();
  /** `person` below 0 names a whole network: the slot −1 − person, its name under it */
  private wanted: Array<{ key: string; person: number; text: string; strong: boolean }> = [];
  private down: { x: number; y: number; t: number; id: number } | null = null;
  private pointers = 0;
  private readonly v = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly off: Array<() => void> = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly labelBox: HTMLElement,
    private readonly data: NetworksData,
    private texts: SceneTexts,
    private readonly calls: SceneCallbacks,
    box: { width: number; height: number },
    insets: NetworksInsets,
  ) {
    const count = data.ids.length;
    const links = data.links.length / 2;
    this.numbers = new Intl.NumberFormat(texts.language);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });

    this.insets = insets;
    this.width = Math.max(1, box.width);
    this.height = Math.max(1, box.height);
    const sizes = data.networks.map((n) => n.size);
    this.kept = keptOf.get(data) ?? { packed: this.pack(sizes), xyz: new Float32Array(count * 3), settled: false, camera: null };
    keptOf.set(data, this.kept);
    this.slots = this.kept.packed.slots;
    this.patch = this.kept.packed.patch;
    if (this.patch) fillPatch(this.patch, this.kept.xyz, count - data.alone, data.alone);
    const job = { slots: this.slots, sizes, links: data.links };
    if (!this.kept.settled) this.kept.xyz.set(startPositions(job));

    this.at = this.kept.xyz.slice();
    this.size = new Float32Array(count);
    this.level = new Float32Array(count).fill(1);
    this.ring = new Float32Array(count);
    this.tint = new Float32Array(count * 3);
    this.linkAt = new Float32Array(links * 6);
    this.linkTint = new Float32Array(links * 8);
    // The more connections, the larger: who ties a network together shows without a click
    for (let i = 0; i < count; i++) this.size[i] = Math.min(14, 1.6 + 1.4 * Math.sqrt(data.degree[i]!));

    const attribute = (geometry: THREE.BufferGeometry, name: string, array: Float32Array, items: number) =>
      geometry.setAttribute(name, new THREE.BufferAttribute(array, items).setUsage(THREE.DynamicDrawUsage));
    attribute(this.dots, 'position', this.at, 3);
    attribute(this.dots, 'size', this.size, 1);
    attribute(this.dots, 'level', this.level, 1);
    attribute(this.dots, 'ring', this.ring, 1);
    attribute(this.dots, 'tint', this.tint, 3);
    attribute(this.lines, 'position', this.linkAt, 3);
    attribute(this.lines, 'tint', this.linkTint, 4);

    this.dotMaterial = new THREE.ShaderMaterial({
      vertexShader: DOT_VERTEX,
      fragmentShader: DOT_FRAGMENT,
      uniforms: {
        uScale: { value: 1 }, uMin: { value: 1 }, uKnee: { value: 1 }, uMax: { value: 1 }, uFar: { value: 1 }, uSplit: { value: 0 },
        uScene: { value: new THREE.Color() }, uInk: { value: new THREE.Color() }, uDim: { value: 0 },
      },
      alphaToCoverage: true, // smooth edges without blending, so without sorting
    });
    this.lineMaterial = new THREE.ShaderMaterial({
      vertexShader: LINK_VERTEX,
      fragmentShader: LINK_FRAGMENT,
      uniforms: { uFar: { value: 1 } },
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    const people = new THREE.Points(this.dots, this.dotMaterial);
    const web = new THREE.LineSegments(this.lines, this.lineMaterial);
    // Links lie under all dots. They blend, and three draws blended objects last, so the dots join that pass.
    this.dotMaterial.transparent = true;
    this.dotMaterial.blending = THREE.NoBlending;
    web.renderOrder = 0;
    people.renderOrder = 1;
    for (const object of [people, web]) {
      object.frustumCulled = false;
      this.scene.add(object);
    }

    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, {
      enableDamping: true, dampingFactor: 0.09, rotateSpeed: 0.6, zoomSpeed: 0.9, zoomToCursor: true, screenSpacePanning: true,
      minDistance: 25,
    });
    this.controls.addEventListener('start', () => {
      this.touched = true;
      this.fly.on = false;
    });
    this.listen();
    this.resize(box.width, box.height);

    if (this.kept.settled) {
      this.stopLayout = () => {};
      this.calls.onProgress(1);
    } else {
      this.stopLayout = runLayout(job, this.onPart);
    }
    this.moveLinks();
    this.raf = requestAnimationFrame(this.frame);
  }

  /* ---------- Input from the page ---------- */

  setTheme(theme: 'light' | 'dark'): void {
    this.theme = theme;
    this.paint();
  }

  setTexts(texts: SceneTexts): void {
    this.texts = texts;
    this.numbers = new Intl.NumberFormat(texts.language);
    this.chooseLabels();
  }

  /** No motion of its own: reduced motion in the system, or the graph animation switched off in the app. */
  setReduced(reduced: boolean): void {
    this.reduced = reduced;
  }

  setInsets(insets: NetworksInsets): void {
    const old = this.insets;
    if (old.top === insets.top && old.right === insets.right && old.bottom === insets.bottom && old.left === insets.left) return;
    this.insets = insets;
    this.dirty = true;
    if (!this.touched && this.person === null && this.network === null) this.fit(false);
  }

  /** What is picked out: a person (with their links), or a network (`networks.length` is the patch), or nothing. */
  select(person: number | null, network: number | null, animate: boolean): void {
    const had = this.person !== null || this.network !== null;
    this.person = person;
    this.network = network;
    this.paint();
    if (person !== null) this.framePerson(person, animate);
    else if (network !== null) {
      const slot = this.slots[network] ?? this.patch;
      if (slot) this.frameBox(boundsOf([slot]), slot === this.patch ? 0 : slot.r, animate, slot !== this.patch);
    } else if (had) this.fit(animate);
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = this.width / this.height;
    this.applySize();
    if (!this.touched && this.person === null && this.network === null) this.fit(false);
  }

  private applySize(): void {
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.applyShift();
    this.dirty = true;
  }

  fit(animate: boolean): void {
    this.frameBox(this.kept.packed.box, this.slots[0]?.r ?? 0, animate, false);
  }

  /** Every network its place, with room for the names at the scale the whole map will have on this screen. */
  private pack(sizes: number[]): Packed {
    const context = document.createElement('canvas').getContext('2d');
    if (context) context.font = `800 ${NAME_FONT_STRONG}px Manrope, sans-serif`;
    const size = (text: string) => ({
      w: Math.min(NAME_MAX, context?.measureText(text).width ?? NAME_MAX) + 2 * NAME_PAD + 2,
      h: NAME_FONT_STRONG * 1.3 + 3,
    });
    const free = this.free();
    const perPx = (2 * Math.tan((FOV * Math.PI) / 360)) / this.height;
    return packForView(
      sizes, this.data.alone, this.width > this.height * 1.1,
      { networks: this.data.networks.slice(0, 12).map((net) => size(this.networkText(net.index))), alone: size(this.networkText(sizes.length)) },
      (b) => this.overviewDistance(b, slotRadius(sizes[0] ?? 1)) * perPx,
      THREE.MathUtils.clamp(Math.sqrt(free.w / free.h), 0.8, 1.25),
    );
  }

  zoom(factor: number): void {
    this.touched = true;
    const target = this.controls.target;
    this.flyTo(this.v.copy(this.camera.position).sub(target).multiplyScalar(factor).add(target).clone(), target.clone(), !this.reduced);
  }

  turn(dx: number, dy: number): void {
    this.touched = true;
    const s = new THREE.Spherical().setFromVector3(this.v.copy(this.camera.position).sub(this.controls.target));
    s.theta -= dx;
    s.phi = THREE.MathUtils.clamp(s.phi - dy, 0.08, Math.PI - 0.08);
    this.camera.position.setFromSpherical(s).add(this.controls.target);
    this.dirty = true;
  }

  /** The camera may be reused by the next visit; called right before the page goes away. */
  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.kept.camera = { position: this.camera.position.clone(), target: this.controls.target.clone() };
    this.stopLayout();
    for (const off of this.off) off();
    this.controls.dispose();
    this.dots.dispose();
    this.lines.dispose();
    this.dotMaterial.dispose();
    this.lineMaterial.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.labelBox.replaceChildren();
  }

  /** Puts the camera where the last visit left it. False when there was none. */
  restoreView(): boolean {
    const { camera, settled } = this.kept;
    if (!camera || !settled) return false;
    this.touched = true;
    this.fly.on = false;
    this.camera.position.copy(camera.position);
    this.controls.target.copy(camera.target);
    this.dirty = true;
    return true;
  }

  /* ---------- Layout ---------- */

  private readonly onPart = (part: LayoutPart): void => {
    this.kept.xyz.set(part.xyz, part.from * 3);
    // New positions are approached smoothly, or, with reduced motion, taken once, when they are final
    if (this.reduced && part.settled) this.at.set(part.xyz, part.from * 3);
    this.moving = true;
    if (part.progress >= 1) this.kept.settled = true;
    if (this.person !== null && part.settled) this.framePerson(this.person, !this.reduced);
    this.calls.onProgress(part.progress);
  };

  private approach(dt: number): void {
    const { at } = this;
    const goal = this.kept.xyz;
    const k = 1 - Math.exp(-dt * 0.011);
    let left = 0;
    if (this.reduced) {
      if (this.kept.settled) at.set(goal);
    } else {
      for (let i = 0; i < at.length; i++) {
        const d = goal[i]! - at[i]!;
        at[i] = at[i]! + d * k;
        if (d > left) left = d;
        else if (-d > left) left = -d;
      }
    }
    if (left < 0.05 && this.kept.settled) {
      at.set(goal);
      this.moving = false;
    }
    this.moveLinks();
  }

  private moveLinks(): void {
    const { at, linkAt } = this;
    const { links } = this.data;
    for (let l = 0; l < links.length; l++) {
      const from = links[l]! * 3, to = l * 3;
      linkAt[to] = at[from]!;
      linkAt[to + 1] = at[from + 1]!;
      linkAt[to + 2] = at[from + 2]!;
    }
    this.dots.getAttribute('position')!.needsUpdate = true;
    this.lines.getAttribute('position')!.needsUpdate = true;
    this.dirty = true;
  }

  /* ---------- Colours ---------- */

  private paint(): void {
    const { data, theme, person, network, level, ring, tint, linkTint } = this;
    const palette = theme === 'light' ? GRAPH_COLORS_LIGHT : GRAPH_COLORS;
    const uniforms = this.dotMaterial.uniforms;
    (uniforms.uScene!.value as THREE.Color).set(palette.scene);
    (uniforms.uInk!.value as THREE.Color).set(palette.label);
    uniforms.uDim!.value = DIM[theme];
    uniforms.uSplit!.value = person !== null || network !== null ? 1 : 0;
    this.scene.background = new THREE.Color(palette.scene);

    const colors = data.networks.map((n) => new THREE.Color(networkColor(theme, n.index)));
    colors.push(new THREE.Color(parseColor(palette.node3).color));
    for (let i = 0; i < level.length; i++) {
      const net = data.networkOf[i]!;
      colors[net]!.toArray(tint, i * 3);
      level[i] = network === null && person === null ? 1 : person === null && net === network ? 1 : 0;
      ring[i] = i === person ? 1 : 0;
    }
    if (person !== null) {
      level[person] = 1;
      for (const n of data.neighbours(person)) level[n] = 1;
    }
    // Light lines on a dark ground read stronger than dark ones on a pale ground
    const plain = theme === 'light' ? 0.42 : 0.3;
    for (let l = 0; l < data.links.length; l += 2) {
      const a = data.links[l]!, b = data.links[l + 1]!;
      const net = data.networkOf[a]!;
      const mine = a === person || b === person;
      const alpha = mine ? 0.95 : person !== null ? 0.06 : network === null ? plain : net === network ? plain + 0.15 : 0.05;
      for (const o of [l * 4, l * 4 + 4]) {
        colors[net]!.toArray(linkTint, o);
        linkTint[o + 3] = alpha;
      }
    }
    for (const name of ['level', 'ring', 'tint']) this.dots.getAttribute(name)!.needsUpdate = true;
    this.lines.getAttribute('tint')!.needsUpdate = true;
    this.chooseLabels();
  }

  /* ---------- Camera ---------- */

  /** The part of the canvas no panel covers. */
  private free(): { w: number; h: number } {
    const { top, right, bottom, left } = this.insets;
    return { w: Math.max(80, this.width - left - right), h: Math.max(80, this.height - top - bottom) };
  }

  /** Distance at which a flat box of this size fills the free area. */
  private distanceFor(w: number, h: number): number {
    const free = this.free();
    const perPx = (2 * Math.tan((FOV * Math.PI) / 360)) / this.height;
    return Math.max(w / (free.w * perPx), h / (free.h * perPx));
  }

  /** A ball looks larger than its middle section from close by: `deepest` is the radius of the largest one. */
  private overviewDistance(b: Box, deepest: number): number {
    return Math.max(60, this.distanceFor(b.x1 - b.x0, b.y1 - b.y0) * 1.04 + deepest * 0.35);
  }

  private frameBox(b: Box, deepest: number, animate: boolean, keepSide: boolean): void {
    const target = new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 0);
    const distance = this.overviewDistance(b, deepest);
    this.controls.maxDistance = Math.max(this.controls.maxDistance === Infinity ? 0 : this.controls.maxDistance, distance * 2.5);
    this.camera.far = Math.max(this.camera.far, distance * 8);
    this.aim(target, distance, animate, keepSide);
  }

  private framePerson(person: number, animate: boolean): void {
    const xyz = this.kept.xyz;
    const target = new THREE.Vector3().fromArray(xyz, person * 3);
    let r = 10;
    for (const n of this.data.neighbours(person)) r = Math.max(r, this.v.fromArray(xyz, n * 3).distanceTo(target));
    // The nearest people of a well connected person are enough: the camera stays close
    r = Math.min(r + 6, 70);
    this.aim(target, this.distanceFor(2 * r, 2 * r) + r * 0.35, animate, true);
  }

  private aim(target: THREE.Vector3, distance: number, animate: boolean, keepSide: boolean): void {
    const side = this.v.copy(this.camera.position).sub(this.controls.target);
    if (!keepSide || side.lengthSq() < 1) side.set(0, 0, 1);
    this.flyTo(side.setLength(distance).add(target).clone(), target, animate && !this.reduced);
  }

  private flyTo(position: THREE.Vector3, look: THREE.Vector3, animate: boolean): void {
    this.dirty = true;
    if (!animate) {
      this.fly.on = false;
      this.camera.position.copy(position);
      this.controls.target.copy(look);
      this.camera.lookAt(look);
      return;
    }
    this.fly.p0.copy(this.camera.position);
    this.fly.l0.copy(this.controls.target);
    this.fly.p1.copy(position);
    this.fly.l1.copy(look);
    this.fly.t0 = performance.now();
    this.fly.on = true;
  }

  private applyShift(): void {
    this.camera.setViewOffset(this.width, this.height, this.shift.x, this.shift.y, this.width, this.height);
  }

  /* ---------- Frame ---------- */

  private readonly frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(100, now - (this.last || now));
    this.last = now;
    const debug = (globalThis as { __SO_NETWORKS_DEBUG__?: { work?: number[]; renders?: number } }).__SO_NETWORKS_DEBUG__;
    const began = debug ? performance.now() : 0;

    if (this.moving) this.approach(dt);
    if (this.fly.on) {
      const { fly } = this;
      const k = Math.min(1, (now - fly.t0) / FLY_MS);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(fly.p0, fly.p1, Math.max(0, e));
      this.controls.target.lerpVectors(fly.l0, fly.l1, Math.max(0, e));
      if (k >= 1) fly.on = false;
      this.dirty = true;
    }

    // The middle of the picture is the middle of the free area
    const { top, right, bottom, left } = this.insets;
    const sx = (right - left) / 2, sy = (bottom - top) / 2;
    if (this.shift.x !== sx || this.shift.y !== sy) {
      const k = this.reduced || this.renderedOnce === false ? 1 : 1 - Math.exp(-dt * 0.012);
      this.shift.x = Math.abs(sx - this.shift.x) < 0.5 ? sx : this.shift.x + (sx - this.shift.x) * k;
      this.shift.y = Math.abs(sy - this.shift.y) < 0.5 ? sy : this.shift.y + (sy - this.shift.y) * k;
      this.applyShift();
      this.dirty = true;
    }

    const swaying = this.sway < SWAY_MS && dt > 0 && !this.moving && !this.touched && !this.reduced && !this.fly.on
      && this.person === null && this.network === null;
    this.controls.autoRotate = swaying;
    if (swaying) {
      const before = swayAt(this.sway);
      this.sway += dt;
      // OrbitControls counts in turns per minute
      this.controls.autoRotateSpeed = ((swayAt(this.sway) - before) / (dt / 1000)) * (60 / (2 * Math.PI));
    }
    if (this.controls.update(dt / 1000)) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.renderedOnce = true;

    const pxPerUnit = this.height / (2 * Math.tan((FOV * Math.PI) / 360));
    const far = this.camera.position.distanceTo(this.controls.target);
    const uniforms = this.dotMaterial.uniforms;
    uniforms.uScale!.value = pxPerUnit * this.dpr;
    uniforms.uMin!.value = DOT_MIN_PX * this.dpr;
    uniforms.uKnee!.value = DOT_KNEE_PX * this.dpr;
    uniforms.uMax!.value = DOT_MAX_PX * this.dpr;
    uniforms.uFar!.value = far;
    this.lineMaterial.uniforms.uFar!.value = far;
    this.camera.updateMatrixWorld();
    this.placeLabels();
    this.renderer.render(this.scene, this.camera);
    if (debug) {
      (debug.work ??= []).push(performance.now() - began);
      debug.renders = (debug.renders ?? 0) + 1;
    }

    // Frames that keep coming late: fewer pixels, down to one per CSS pixel
    this.slow = dt > 24 && dt < 100 ? this.slow + 1 : Math.max(0, this.slow - 1);
    if (this.slow > 60 && this.dpr > 1) {
      this.slow = 0;
      this.dpr = Math.max(1, this.dpr - 0.5);
      this.applySize();
    }
  };
  private renderedOnce = false;

  /* ---------- Names ---------- */

  private nameOf(person: number): string {
    return this.data.names[person] ?? this.texts.deleted;
  }

  /** A network's name and how many people it has; `networks.length` is the patch. */
  private networkText(index: number): string {
    const net = this.data.networks[index];
    return `${net ? this.nameOf(net.root) : this.texts.alone} \u00b7 ${this.numbers.format(net ? net.people : this.data.alone)}`;
  }

  /** Whose names may show, the most important first. Which of them fit is decided on every frame. */
  private chooseLabels(): void {
    const { data, person, network } = this;
    const list: typeof this.wanted = [];
    const seen = new Set<number>();
    const add = (p: number | null, strong = false) => {
      if (p === null || seen.has(p) || list.length >= LABELS_MAX) return;
      seen.add(p);
      list.push({ key: `p${p}`, person: p, text: this.nameOf(p), strong });
    };
    add(person, true);
    add(this.hover, true);
    if (person !== null) for (const n of data.neighbours(person)) add(n);
    else if (network !== null) {
      const net = data.networks[network];
      const from = net ? net.start : data.ids.length - data.alone;
      const count = net ? net.size : data.alone;
      if (net) add(net.hub, true);
      Array.from({ length: count }, (_, i) => from + i)
        .filter((p) => data.names[p] !== null)
        .sort((a, b) => data.degree[b]! - data.degree[a]!)
        .slice(0, 14)
        .forEach((p) => add(p));
    } else {
      // Under every network its name and how many people it has; inside the larger ones, who ties it together
      const under = (slot: number) => list.push({ key: `n${slot}`, person: -1 - slot, text: this.networkText(slot), strong: true });
      if (this.patch) under(data.networks.length);
      for (const net of data.networks.slice(0, 12)) under(net.index);
      for (const net of data.networks.slice(0, 6)) if (net.people >= 12) add(net.hub);
    }
    this.wanted = list;
    const keys = new Set(list.map((l) => l.key));
    for (const [key, label] of this.labels) {
      if (keys.has(key)) continue;
      label.el.remove();
      this.labels.delete(key);
    }
    this.dirty = true;
  }

  private labelFor(want: (typeof this.wanted)[number]): Label {
    let label = this.labels.get(want.key);
    if (!label) {
      const el = document.createElement('span');
      el.dir = 'auto';
      el.style.cssText = `position:absolute;left:0;top:0;max-width:${NAME_MAX + 2 * NAME_PAD}px;box-sizing:border-box;border-radius:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.3;padding:0 ${NAME_PAD}px;will-change:transform;visibility:hidden`;
      this.labelBox.append(el);
      label = { el, text: '', w: 0, h: 0, shown: false };
      this.labels.set(want.key, label);
    }
    const look = `${want.strong ? 1 : 0}${this.theme}${want.text}`;
    if (label.text !== look) {
      const palette = this.theme === 'light' ? GRAPH_COLORS_LIGHT : GRAPH_COLORS;
      label.text = look;
      label.el.textContent = want.text;
      label.el.style.font = `${want.strong ? 800 : 700} ${want.strong ? NAME_FONT_STRONG : NAME_FONT}px Manrope, sans-serif`;
      label.el.style.color = palette.label;
      // A backing in the scene colour: names stay readable over a crowd of dots
      label.el.style.backgroundColor = `color-mix(in srgb, ${palette.scene} 82%, transparent)`;
      label.w = label.el.offsetWidth;
      label.h = label.el.offsetHeight;
    }
    return label;
  }

  private placeLabels(): void {
    const { top, right, bottom, left } = this.insets;
    const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    this.m.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    if (this.person !== null) {
      // No name lies on the chosen person's dot
      const depth = -this.v.fromArray(this.at, this.person * 3).applyMatrix4(this.camera.matrixWorldInverse).z;
      this.v.applyMatrix4(this.camera.projectionMatrix);
      const x = ((this.v.x + 1) / 2) * this.width, y = ((1 - this.v.y) / 2) * this.height, r = this.radiusPx(this.person, depth) * 1.8;
      if (depth > 1) placed.push({ x0: x - r, x1: x + r, y0: y - r, y1: y + r });
    }
    // On the whole map a name stays off every other network
    const discs: Slot[] = [];
    if (this.person === null && this.network === null) {
      const zoom = this.height / (2 * Math.tan((FOV * Math.PI) / 360));
      for (const s of this.patch ? [...this.slots, this.patch] : this.slots) {
        const depth = -this.v.set(s.x, s.y, 0).applyMatrix4(this.camera.matrixWorldInverse).z;
        this.v.applyMatrix4(this.camera.projectionMatrix);
        discs.push({ x: ((this.v.x + 1) / 2) * this.width, y: ((1 - this.v.y) / 2) * this.height, r: depth > 1 ? (s.r * zoom) / depth : -1 });
      }
    }
    const { named } = this.kept.packed;
    for (const want of this.wanted) {
      const label = this.labelFor(want);
      let show = false;
      const slot = want.person < 0 ? this.slots[-1 - want.person] ?? this.patch! : null;
      if (slot) this.v.set(slot.x, slot.y - slot.r, 0);
      else this.v.fromArray(this.at, want.person * 3);
      const depth = -this.v.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
      if (depth > 1) {
        this.v.applyMatrix4(this.m);
        const x = ((this.v.x + 1) / 2) * this.width;
        const y = ((1 - this.v.y) / 2) * this.height;
        const r = slot ? 0 : this.radiusPx(want.person, depth) * (this.ring[want.person] ? 1.8 : 1);
        const home = slot ? -1 - want.person : this.data.networkOf[want.person]!;
        const box = { x0: x - label.w / 2, x1: x + label.w / 2, y0: y + r + 1, y1: y + r + 1 + label.h };
        // From far away a name is wider than what it names and would only cover its neighbours: it waits for the zoom
        const own = this.person === null && this.network === null && !want.strong ? this.slots[this.data.networkOf[want.person]!] : slot;
        const roomy = slot && (slot === this.patch || -1 - want.person < named);
        const across = own && !roomy ? (own.r * this.height) / Math.tan((FOV * Math.PI) / 360) / depth : Infinity;
        show = across > label.w * (slot ? 0.6 : 1.7) && box.x0 >= left && box.x1 <= this.width - right && box.y0 >= top && box.y1 <= this.height - bottom
          && !placed.some((p) => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0)
          && !discs.some((disc, i) => i !== home && circleMeetsBox(disc, box));
        if (show) {
          placed.push(box);
          label.el.style.transform = `translate(${box.x0.toFixed(1)}px,${box.y0.toFixed(1)}px)`;
        }
      }
      if (label.shown !== show) {
        label.shown = show;
        label.el.style.visibility = show ? 'visible' : 'hidden';
      }
    }
  }

  /* ---------- Pointer ---------- */

  private radiusPx(person: number, depth: number): number {
    const px = (this.size[person]! * this.height) / (2 * Math.tan((FOV * Math.PI) / 360)) / depth;
    return Math.min(DOT_MAX_PX, Math.max(DOT_MIN_PX, px > DOT_KNEE_PX ? Math.sqrt(px * DOT_KNEE_PX) : px)) / 2;
  }

  /** The person under a point of the canvas: whoever's dot is hit in front, else the nearest within `slack`. */
  private pick(x: number, y: number, slack: number): number | null {
    const { at, level } = this;
    const split = this.dotMaterial.uniforms.uSplit!.value > 0.5;
    const e = this.m.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    let best: number | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < level.length; i++) {
      const px = at[i * 3]!, py = at[i * 3 + 1]!, pz = at[i * 3 + 2]!;
      const w = e[3]! * px + e[7]! * py + e[11]! * pz + e[15]!;
      if (w <= 1) continue;
      const dx = (((e[0]! * px + e[4]! * py + e[8]! * pz + e[12]!) / w + 1) / 2) * this.width - x;
      const dy = ((1 - (e[1]! * px + e[5]! * py + e[9]! * pz + e[13]!) / w) / 2) * this.height - y;
      if (Math.abs(dx) > 40 || Math.abs(dy) > 40) continue;
      const miss = Math.max(0, Math.hypot(dx, dy) - this.radiusPx(i, w));
      if (miss > slack) continue;
      const score = miss * 1e5 + w + (split && level[i]! < 0.5 ? 5e4 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  private listen(): void {
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void) => {
      this.canvas.addEventListener(type, handler);
      this.off.push(() => this.canvas.removeEventListener(type, handler));
    };
    const spot = (event: PointerEvent) => {
      const box = this.canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    on('pointerdown', (event) => {
      this.pointers++;
      // A second finger makes it a pinch, not a tap
      this.down = this.pointers === 1 && event.button === 0 ? { ...spot(event), t: event.timeStamp, id: event.pointerId } : null;
    });
    const lift = () => { this.pointers = Math.max(0, this.pointers - 1); };
    on('pointercancel', () => {
      lift();
      this.down = null;
    });
    on('pointerup', (event) => {
      lift();
      const { down } = this;
      this.down = null;
      if (!down || down.id !== event.pointerId || event.timeStamp - down.t > TAP_MS) return;
      const p = spot(event);
      if (Math.hypot(p.x - down.x, p.y - down.y) > TAP_PX) return;
      this.calls.onPerson(this.pick(p.x, p.y, event.pointerType === 'mouse' ? PICK_MOUSE_PX : PICK_TOUCH_PX));
    });
    const setHover = (person: number | null) => {
      if (person === this.hover) return;
      this.hover = person;
      this.canvas.style.cursor = person === null ? '' : 'pointer';
      this.chooseLabels();
    };
    on('pointermove', (event) => {
      if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
      const p = spot(event);
      setHover(this.pick(p.x, p.y, PICK_MOUSE_PX));
    });
    on('pointerleave', () => setHover(null));
    on('keydown', (event) => {
      const act: Record<string, () => void> = {
        ArrowLeft: () => this.turn(-0.12, 0),
        ArrowRight: () => this.turn(0.12, 0),
        ArrowUp: () => this.turn(0, 0.12),
        ArrowDown: () => this.turn(0, -0.12),
        '+': () => this.zoom(0.75),
        '=': () => this.zoom(0.75),
        '-': () => this.zoom(1 / 0.75),
      };
      const run = act[event.key];
      if (!run || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      run();
    });
  }
}
