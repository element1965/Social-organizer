import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import ForceGraph3D from 'react-force-graph-3d';
import SpriteText from 'three-spritetext';
import * as THREE from 'three';
import { createAvatarClient } from './avatarCache';
import { introSeenOf, isLayoutSettled, layoutOf, setLayoutSettled, writeLayout } from './layoutCache';
import {
  type GraphColors,
  GRAPH_COLORS_LIGHT,
  colorsKey,
  depthAlpha,
  depthColor,
  lineColor,
  overlayColors,
  parseColor,
  resolveColors,
} from './palette';

/* ---------- Types ---------- */

export interface GraphNode {
  id: string;
  name: string;
  photoUrl: string | null;
  isCenter?: boolean;
  isDeleted?: boolean;
  depth?: number;
  connectionCount?: number;
  lastSeen?: string | Date | null;
}

export interface GraphEdge {
  source: string;
  target: string;
}

/** Camera pose so a screen can leave the graph and come back to the same place. */
export interface GraphView {
  position: { x: number; y: number; z: number };
  target: { x: number; y: number; z: number };
  zoom?: number;
}

/** An active incoming Need: a signal that travels along the handshake path towards me. */
export interface GraphImpulse {
  id: string;
  /**
   * Node ids from the asker to me. The pulses travel in array order and arrive at the last id, which is
   * normally the centre. Unknown ids are ignored: the graph uses the run of the path that ends at the last
   * id, is in the graph and is on a shown ring (an asker beyond the drawn rings starts from the nearest drawn person).
   */
  path: string[];
}

export interface NetworkGraphProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Confirmed connections drawn between existing nodes, independent of the force layout. */
  extraLinks?: GraphEdge[];
  /** Node ids from me to the target. Unknown ids are ignored. Fewer than two matches: no dimming. */
  highlightPath?: string[];
  /**
   * Active incoming Needs, nearest first. The graph draws the first five that have a run on the drawn rings (so
   * the screen may pass a few more: one that is entirely on a hidden ring does not take a slot). Each one gets its path drawn as a
   * curved care-coloured link and small pulses that travel from the asker to me; the asker keeps a breathing
   * ring. With no `highlightPath` the impulse paths are the highlight (the rest of the scene dims). With a
   * `highlightPath` (a selected person) that path is the highlight and the impulses keep running, dimmed.
   * With `prefers-reduced-motion` nothing moves: a steady bead gradient points from the asker to me.
   */
  impulses?: GraphImpulse[];
  /** Freeze automatic motion and keep direct camera controls available. */
  motionPaused?: boolean;
  /** Other UI hides the whole canvas: drawing stops until it is uncovered. */
  covered?: boolean;
  /** Ring depths to hide. The centre (depth 0) always stays. */
  hiddenRings?: number[];
  /** Scene palette. Defaults are the dark v2 tokens; the scene stays dark in both themes. */
  colors?: Partial<GraphColors>;
  /** White-on-transparent brand mark. Drawn on the care tile, tinted with `colors.careOn`. */
  logoUrl?: string;
  /** Applied once on mount instead of the intro fit. No intro fly. */
  initialView?: GraphView;
  /** Allow auto-rotation from the restored camera position. */
  resumeRotationOnRestore?: boolean;
  width?: number;
  height?: number;
  onNodeClick?: (nodeId: string) => void;
  /** Fires with the node on tap/click. Does not replace `onNodeClick` and does not pause rendering. */
  onNodeTap?: (node: GraphNode) => void;
  /** Overlay and tooltip only. The WebGL scene does not follow this. */
  theme?: 'light' | 'dark';
  /** Scene palette when `colors` is not given: the dark scene (default) or the light one for a light app theme. */
  sceneTheme?: 'light' | 'dark';
  /** @deprecated Prefer `theme`. Honoured when `theme` is omitted. */
  darkMode?: boolean;
  /** In-canvas focus / fit buttons. Default true so existing screens keep them. */
  showControls?: boolean;
  /**
   * Controlled focus (e.g. the open person card). When set, the camera flies close to that node, follows it
   * and slowly orbits it; when cleared, it glides back to the pose it had before. Passing the prop at all
   * (even null) turns off the built-in fly on tap, so the screen owns the focus.
   */
  focusId?: string | null;
  /** While focused, show the node this fraction of the height above the middle (room for a bottom card). */
  focusLift?: number;
  /**
   * People beyond the drawn rings, one shell per entry, nearest first (the app passes one: the 4th to 6th), drawn only as a dust of dots around
   * the ball. Pass rounded counts: the dots never map to particular people.
   */
  farRings?: number[];
  /** Height in CSS px of the UI laid over the top of the canvas. */
  insetTop?: number;
  /** Height in CSS px of the UI laid over the bottom of the canvas. */
  labelInsetBottom?: number;
  /**
   * Height in CSS px of the UI over the top and the bottom of the canvas that the picture should be centred
   * between (the camera's view window shifts; the orbit still turns around what it looks at). Used while no node
   * is focused; a focused node uses `focusLift`. 0 by default: the picture stays centred on the canvas.
   */
  viewInsetTop?: number;
  viewInsetBottom?: number;
  /** Areas in canvas-relative CSS pixels occupied by UI over the graph. */
  labelExclusions?: readonly GraphLabelExclusion[];
  /** Enforce label bounds and collisions between layout passes, for scenes with changing overlays. */
  constrainLabelsDuringMotion?: boolean;
}

export interface NetworkGraphHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  focusOnMe: () => void;
  getView: () => GraphView | null;
  setView: (view: GraphView, options?: { animate?: boolean }) => void;
}

/** Where the nodes of a chain are, as vectors (nodes without a position yet are left out). */
function chainPoints(ids: string[], map: Map<string, SimNode>): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (const id of ids) {
    const n = map.get(id);
    if (n && typeof n.x === 'number') out.push(new THREE.Vector3(n.x, n.y ?? 0, n.z ?? 0));
  }
  return out;
}

/** Middle of the box around the points: the look-at point that keeps the whole chain centred. */
function chainCenter(points: THREE.Vector3[], out = new THREE.Vector3()): THREE.Vector3 {
  if (points.length === 0) return out.set(0, 0, 0);
  const min = points[0]!.clone();
  const max = points[0]!.clone();
  for (const p of points) {
    min.min(p);
    max.max(p);
  }
  return out.copy(min).add(max).multiplyScalar(0.5);
}

/**
 * The direction to look at a chain from so that it lies flat across the screen: the axis along which the
 * points spread least (the normal of the plane that fits them best). Of the two ways along that axis the
 * one on the side of `prefer` (the current camera) is taken, so the camera does not cross the scene.
 * A straight chain has no single such axis: then the perpendicular nearest to `prefer` is taken.
 */
function chainViewDirection(points: THREE.Vector3[], prefer: THREE.Vector3): THREE.Vector3 {
  const c = chainCenter(points);
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of points) {
    const x = p.x - c.x, y = p.y - c.y, z = p.z - c.z;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  const trace = xx + yy + zz;
  const start = prefer.lengthSq() > 1e-9 ? prefer.clone().normalize() : new THREE.Vector3(0, 0, 1);
  if (trace < 1e-6) return start;
  // Power iteration on (trace·I − C): its largest eigenvector is the smallest one of the covariance C.
  // Starting from the current view keeps the answer nearest to it when two axes tie (a straight chain).
  const v = start.clone();
  const w = new THREE.Vector3();
  for (let i = 0; i < 40; i++) {
    w.set(
      (trace - xx) * v.x - xy * v.y - xz * v.z,
      -xy * v.x + (trace - yy) * v.y - yz * v.z,
      -xz * v.x - yz * v.y + (trace - zz) * v.z,
    );
    if (w.lengthSq() < 1e-12) break;
    v.copy(w).normalize();
  }
  if (v.dot(start) < 0) v.negate();
  return v.normalize();
}

/** Never straight along the up axis: the orbit controls turn badly at the poles. */
function awayFromPoles(v: THREE.Vector3): THREE.Vector3 {
  if (Math.abs(v.y) <= 0.92) return v;
  const y = Math.sign(v.y) * 0.92;
  const flat = Math.sqrt(1 - y * y);
  const h = Math.hypot(v.x, v.z);
  return h > 1e-6 ? v.set((v.x / h) * flat, y, (v.z / h) * flat) : v.set(0, y, flat);
}

/** Directions spread evenly over the sphere (Fibonacci lattice), made once. */
const SPHERE_DIRS: THREE.Vector3[] = (() => {
  const out: THREE.Vector3[] = [];
  const n = 160;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    out.push(new THREE.Vector3(Math.cos(golden * i) * r, y, Math.sin(golden * i) * r));
  }
  return out;
})();

/**
 * The direction to look at a focused chain from. Each person in it must stay apart from every other on
 * the screen (the centre tile is large, so it needs more room), otherwise a name or a node hides behind
 * another. Among the directions that keep them apart the one nearest the current view wins, so the
 * camera does not swing around the scene. `clear` is the room each point needs, in world units.
 */
function chainView(points: THREE.Vector3[], clear: number[], prefer: THREE.Vector3): THREE.Vector3 {
  const from = prefer.lengthSq() > 1e-9 ? prefer.clone().normalize() : new THREE.Vector3(0, 0, 1);
  if (points.length < 2) return awayFromPoles(from);
  const candidates = [chainViewDirection(points, from), from.clone(), ...SPHERE_DIRS];
  const diff = new THREE.Vector3();
  let best = from.clone();
  let bestScore = -Infinity;
  for (const raw of candidates) {
    const d = awayFromPoles(raw.clone().normalize());
    // The tightest pair on screen: projected distance minus the room both points need
    let tightest = Infinity;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        diff.copy(points[i]!).sub(points[j]!);
        const along = diff.dot(d);
        const across = Math.sqrt(Math.max(0, diff.lengthSq() - along * along));
        tightest = Math.min(tightest, across - (clear[i] ?? 0) - (clear[j] ?? 0));
      }
    }
    // Room between the people first; staying near the current view breaks ties (a few world units)
    const score = Math.min(tightest, 6) + 0.15 * tightest + 4 * d.dot(from);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/* ---------- Tuning ---------- */

// LOD distances (camera -> node), compared squared in the frame loop
const LOD_CLOSE = 150;   // avatar + label
const LOD_MEDIUM = 300;  // dot + label
const LOD_FAR = 500;     // small dot; beyond: tiny dot
const LOD_CLOSE2 = LOD_CLOSE * LOD_CLOSE;
const LOD_MEDIUM2 = LOD_MEDIUM * LOD_MEDIUM;
const LOD_FAR2 = LOD_FAR * LOD_FAR;

const INTRO_MS = 750;            // node pop-in duration
const AUTO_ROTATE_SPEED = 1.1;   // OrbitControls units (1 = one turn per minute)
const AUTO_ROTATE_RESUME_MS = 2500;
const LABELS_PER_FRAME = 6;      // lazily created labels per frame
const BOB_AMPLITUDE = 0.7;       // gentle floating of close nodes
const CHARGE_BASE = 14;          // node repulsion; lower = a more compact graph
const CHARGE_RANGE = 160;        // repulsion reach; short, so far parts of a big graph do not push it apart
const LINK_BASE = 12;            // link length for a leaf
// Pull of the spherical shells (0 = free-form layout). Firm enough to hold a compact ball;
// the speed limit (MAX_NODE_SPEED) keeps it from bouncing while the graph forms.
const BALL_STRENGTH = 0.22;
/** Outer shell radius for a graph of n nodes: grows with the cube root, so the ball keeps its density. */
/** Most dots in the far-ring dust; above this, dots stand for several people each. */
const FAR_DOTS_MAX = 700;
const ballOuter = (n: number) => 9 * Math.cbrt(Math.max(1, n)) + 22;
const FOCUS_FLY_MS = 900;
// Framing a focused person with their chain: room around the outermost node for its name and photo
// (world units), and the band the camera distance stays in
const FOCUS_PAD = 7;
// Not closer than this: nearer, the centre tile fills a wide screen (a short chain fits at 40–60)
const FOCUS_MIN_DIST = 72;
const FOCUS_MAX_DIST = 240;
const FOCUS_MIN_RADIUS = 9;
const BALL_SHELLS = [0, 0.38, 0.7, 1]; // shell radius by depth, as a fraction of the outer radius
const MAX_NODE_SPEED = 4;        // world units per tick; caps the "explosion" of the first ticks
const MIN_DOT_PX = 0.0042;       // far dots stay a few pixels; nearer rings stay larger
// Dot sizes in world units by LOD level (near, mid, far); the near and mid ones grow with connections
const DOT_NEAR = 3.8;
const DOT_MID = 1.6;
const DOT_FAR = 1.1;
// On-screen cap of a dot (CSS px, times sqrt of the connection factor): a dot the camera passes close to
// stays a dot instead of filling the view
const DOT_MAX_PX = 11;
// Same for a photo: big enough to recognise, never a disc across the view
const AVATAR_MAX_PX = 34;
// Photos: decided by their size on screen, not by a distance border the orbiting camera keeps crossing
const PHOTO_SHOW_PX = 18;        // a photo appears when it would be at least this big on screen
const PHOTO_HIDE_PX = 15;        // and goes back to a dot below this (a 20% margin)
const PHOTO_DWELL_MS = 1500;     // a photo that appeared stays at least this long
const PHOTO_MAX = 40;            // photos on screen at once, the biggest first
const PHOTO_PRELOAD_PX = 9;      // fetch the photo already from this size, so it is ready when it is wanted
const PHOTO_PRELOAD_MAX = 60;    // photos kept fetched ahead (well under the 150 the texture cache holds)
const PHOTO_GROW_MS = 180;       // dot grows into the photo (and back) instead of a swap
const PHOTOS_PER_FRAME = 4;      // freshly loaded photos applied per frame: no burst of many at once
const LOD_HYSTERESIS = 1.08;     // a node must move 8% past a LOD border to switch back (no flicker)
// Nodes the camera flies through fade out instead of filling the screen and blocking the view
const NEAR_HIDE = 6;
const NEAR_FADE = 20;
const NEAR_FADE2 = NEAR_FADE * NEAR_FADE;
const MARK_SIZE = 10;            // centre tile, world units
const NEAREST_LABELS = 8;        // labels on the nearest ring-1/2 nodes, plus the path (a wide view)
const NEAREST_LABELS_MAX = 16;   // close up, more names fit: one more for every two people within LOD_CLOSE
const RING2_LABEL_PENALTY = 2.25; // a 2nd-handshake name competes as if it were 1.5× farther than a 1st-handshake one
const RING1_PHOTO_BONUS = 1.35;  // 1st-handshake photos rank and appear as if they were 35% bigger
const RIM_SCALE = 1.14;          // the accent ring around a 1st-handshake photo, relative to the photo
const DOUBLE_TAP_MS = 320;       // two taps on empty space within this time zoom in
const DOUBLE_TAP_ZOOM = 0.6;
const NEAREST_HOLD_MS = 1500;    // a name stays this long after its node leaves the nearest few
const NEAREST_HOLD_EXTRA = 4;    // at most this many held names on top of NEAREST_LABELS
const LABEL_FADE_MS = 180;       // name fade in / out
const PATH_CURVE = 0.15;         // slight bend; 0 is a straight line
const DIM_OPACITY = 0.35;
const LABEL_IDLE_MS = 2000;
// Drawing stops while nothing can move or be seen. After the last change it goes on for this long and for this many
// frames: longer than every delayed step of the frame loop (photo dwell, name hold, placement passes, hover ease).
const AWAKE_MS = 2500;
const AWAKE_FRAMES = 40;
// Asleep, a few frames are still drawn this often: a change that nothing announced shows late instead of never
const LOOK_AGAIN_MS = 5000;
const LOOK_AGAIN_FRAMES = 8;
// Names are sized on screen, not in the world: close up they stop growing, far away they stop
// shrinking. Height of one text line in CSS pixels (the centre name is a bit larger).
const LABEL_MIN_PX = 9;
const LABEL_MAX_PX = 13;
const LABEL_CENTER_MIN_PX = 11;
const LABEL_CENTER_MAX_PX = 16;
const LABEL_CAP = 30;
// Collision clearances in CSS px. Entering names need space, placed names tolerate a small overlap.
const LABEL_ENTER_PAD = 2;
const LABEL_EXIT_PAD = -1;
const LABEL_MARK_PAD = 3;
const PROTECTED_EDGE_PAD = 6;
const PROTECTED_ANCHORS = ['below', 'above', 'left', 'right'] as const;
type LabelAnchor = (typeof PROTECTED_ANCHORS)[number];
const PROTECTED_ANCHORS_WITH_PREVIOUS = [null, ...PROTECTED_ANCHORS] as const;
const NO_LABEL_EXCLUSIONS: readonly GraphLabelExclusion[] = [];
export type GraphLabelExclusion = { x0: number; y0: number; x1: number; y1: number };
type ScreenBox = GraphLabelExclusion;

function screenBox(): ScreenBox {
  return { x0: 0, y0: 0, x1: 0, y1: 0 };
}

function setBox(box: ScreenBox, x: number, y: number, w: number, h: number): void {
  box.x0 = x - w / 2;
  box.x1 = x + w / 2;
  box.y0 = y - h / 2;
  box.y1 = y + h / 2;
}

function overlaps(a: ScreenBox, b: ScreenBox, pad: number): boolean {
  const limit = -pad + 1e-6;
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > limit
    && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > limit;
}

function hitsBoxes(box: ScreenBox, boxes: readonly ScreenBox[], pad: number): boolean {
  for (const other of boxes) {
    if (overlaps(box, other, pad)) return true;
  }
  return false;
}

function fitsViewport(box: ScreenBox, width: number, top: number, bottom: number): boolean {
  const epsilon = 1e-6;
  return box.x0 >= -epsilon && box.x1 <= width + epsilon
    && box.y0 >= top - epsilon && box.y1 <= bottom + epsilon;
}

function clampCenter(value: number, start: number, end: number, size: number): number {
  if (size >= end - start) return (start + end) / 2;
  return THREE.MathUtils.clamp(value, start + size / 2, end - size / 2);
}

function compareLabels(a: { priority: number; d2: number }, b: { priority: number; d2: number }): number {
  return a.priority - b.priority || a.d2 - b.d2;
}

/** Map connectionCount → avatar scale factor (1.0 – 1.6) */
function sizeFromConnections(count: number): number {
  if (count <= 1) return 1.0;
  if (count >= 30) return 1.6;
  return 1.0 + (count - 1) * 0.6 / 29;
}

/** Check if user is online (lastSeen within 5 minutes) */
function isOnline(lastSeen: string | Date | null | undefined): boolean {
  if (!lastSeen) return false;
  const ts = typeof lastSeen === 'string' ? new Date(lastSeen).getTime() : lastSeen.getTime();
  return Date.now() - ts < 5 * 60 * 1000;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Overshooting ease: nodes "pop" into place */
function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

/** Stable pseudo-random 0..1 from a string (per-node phase / intro jitter) */
function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/* ---------- Internal types ---------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FGRef = any;

interface SimNode extends GraphNode {
  x?: number; y?: number; z?: number;
  fx?: number; fy?: number; fz?: number;
}

/** Everything we keep per node; the three.js objects are cheap and mostly share textures/materials. */
interface NodeVis {
  node: SimNode;
  outer: THREE.Group;      // positioned by the force graph
  inner: THREE.Group;      // scaled (intro/hover) and bobbing
  avatar: THREE.Sprite;
  /** Never rendered (DotLayer draws the dots); keeps the size and lets tap / hover find the node. */
  dot: THREE.Sprite;
  /** Dot colour (linear rgb) and alpha for DotLayer */
  dotRgba: [number, number, number, number];
  /** Squared distance to the camera this frame (dot and label sorting). */
  d2: number;
  /** Label size factor that keeps its lines between LABEL_MIN_PX and LABEL_MAX_PX on screen */
  labelFit: number;
  /** Largest photo size in world units that stays within AVATAR_MAX_PX at the current distance (frame loop) */
  avatarCap: number;
  glow: THREE.Sprite | null;
  label: SpriteText | null;
  pulse: THREE.Sprite | null;
  /** Accent ring around a 1st-handshake photo; created the first time that photo shows */
  rim: THREE.Sprite | null;
  level: number;           // -1 = not applied yet
  sf: number;              // size factor from connection count
  online: boolean;
  bornAt: number;
  hover: number;           // 0..1 eased
  phase: number;
  realAvatar: boolean;
  lastScale: number;
  /** 0 while the label is wanted. Set when it stops being wanted, so it can be dropped after idle. */
  unwantedAt: number;
  /** Last time the label was wanted. LRU evicts the oldest non-centre, non-path labels. */
  wantedAt: number;
  /** 0..1 eased label opacity: names fade in and out instead of blinking while the camera turns */
  labelShow: number;
  /** The previous placement result, independent of the current fade opacity. */
  labelPlaced: boolean;
  /** A hard visibility check hid this name. It must clear the entry margin again. */
  labelSuppressed: boolean;
  labelWrapWidth: number;
  labelAnchor: LabelAnchor | null;
  /** 0..1 eased: 0 = the dot, 1 = the full photo; in between the photo grows from the dot size */
  photoShow: number;
  /** The photo is wanted now (screen size, the 40 biggest, the dwell) */
  photoWant: boolean;
  /** When the photo last started to be wanted (dwell) */
  photoSince: number;
}

interface PathState {
  /** Resolved ids, in order. Empty when fewer than two ids exist in the graph. */
  set: Set<string>;
  /** Both directions of each consecutive pair. */
  links: Set<string>;
  /** Impulse links that are not part of the highlighted path: drawn curved, but softer. */
  soft: Set<string>;
  dim: boolean;
}

const EMPTY_SET: Set<string> = new Set();
const EMPTY_PATH: PathState = { set: new Set(), links: new Set(), soft: EMPTY_SET, dim: false };

/** The impulse paths in the graph: the run of each one that is drawn, ending at me. */
interface ImpulseState {
  items: { id: string; ids: string[]; /** the run starts at the asker itself */ source: boolean }[];
  links: Set<string>;
  set: Set<string>;
}
const EMPTY_IMPULSES: ImpulseState = { items: [], links: EMPTY_SET, set: EMPTY_SET };

const noRaycast = () => { /* decorative objects must not take part in hover raycasting */ };

// Batch updates to SpriteText's canvas settings. Each public setter would rebuild the texture.
type LabelSprite = SpriteText & {
  _text: string;
  _textHeight: number;
  _color: string;
  _strokeColor: string;
  _fontFace: string;
  _fontWeight: string;
  _strokeWidth: number;
  _padding: [number, number];
  _canvas: HTMLCanvasElement;
  _genCanvas: () => void;
};

function drawLabel(label: LabelSprite, color: string, stroke: string, weight: string, halo: number): void {
  label._color = color;
  label._strokeColor = stroke;
  label._fontWeight = weight;
  label._strokeWidth = halo;

  const ctx = label._canvas.getContext('2d')!;
  ctx.font = `${weight} ${label.fontSize}px ${label.fontFace}`;
  ctx.textBaseline = 'bottom';
  let overhangX = 0;
  let overhangY = 0;
  for (const line of label.text.split('\n')) {
    const ink = ctx.measureText(line);
    overhangX = Math.max(overhangX, ink.actualBoundingBoxLeft || 0, (ink.actualBoundingBoxRight || 0) - ink.width);
    overhangY = Math.max(overhangY, (ink.actualBoundingBoxAscent || 0) - label.fontSize, ink.actualBoundingBoxDescent || 0);
  }
  const halfStroke = halo * label.fontSize / 20;
  const worldPerCanvasPx = label.textHeight / label.fontSize;
  label._padding = [
    (Math.ceil(halfStroke + overhangX) + 1) * worldPerCanvasPx,
    (Math.ceil(halfStroke + overhangY) + 1) * worldPerCanvasPx,
  ];
  label._genCanvas();
  label.material.depthWrite = false;
}

function makeLabel(text: string, textHeight: number, color: string, stroke: string, weight: string, halo: number): SpriteText {
  const l = new SpriteText('') as LabelSprite;
  l._text = text;
  l._textHeight = textHeight;
  l._fontFace = 'Manrope, sans-serif';
  drawLabel(l, color, stroke, weight, halo);
  return l;
}

/**
 * My name is the boldest. Dark names on the pale scene read thinner than light names on the dark one (light
 * text bleeds into a dark ground), so in the light scene the other names get the same weight as mine.
 */
function labelWeight(center: boolean, sceneTheme: 'light' | 'dark'): string {
  return center || sceneTheme === 'light' ? '800' : '700';
}

/**
 * Halo around a name, in the scene colour (a tenth of the font size per unit). The light scene's dots are solid
 * mid-greys, so a name drawn over a cluster needs a wider knock-out than on the dark scene.
 */
function labelHalo(sceneTheme: 'light' | 'dark'): number {
  return sceneTheme === 'light' ? 2.2 : 1.25;
}

function labelLines(name: string, center: boolean): string {
  const text = String(name ?? '').trim() || '·';
  if (center) return text;
  const parts = text.split(/\s+/);
  const first = parts[0];
  if (!first || parts.length < 2) return text;
  return `${first}\n${parts.slice(1).join(' ')}`;
}

/* ---------- Batched layers: one draw call for all links, one for all dots ---------- */

const PATH_SEGMENTS = 20;        // a highlighted (curved) link is drawn with this many segments
const SOFT_LINK_OPACITY = 0.4;   // impulse links outside the highlighted path, relative to the path links
const EXTRA_LINK_OPACITY = 0.45; // relative to an ordinary link in the current highlight state
const tmpColor = new THREE.Color();

/** sRGB hex → linear rgb into `out` at `i` (vertex colours are in the working colour space). */
function writeLinear(out: Float32Array, i: number, hex: number, alpha: number) {
  tmpColor.setHex(hex);
  out[i] = tmpColor.r;
  out[i + 1] = tmpColor.g;
  out[i + 2] = tmpColor.b;
  out[i + 3] = alpha;
}

interface LinkEnds {
  a: SimNode;
  b: SimNode;
  extra: boolean;
  /** `${a.id}\0${b.id}` as given in the data, for the path lookup */
  key: string;
}

/**
 * Control point of the slight bend of a curved link from a to b. The bend flips with the order of the ends,
 * so everything that follows a drawn curve (the impulse pulses) must use the order the link is stored in.
 * The result is in `bend`: one shared scratch, no allocation.
 */
const bend = { x: 0, y: 0, z: 0 };
function bendControl(ax: number, ay: number, az: number, bx: number, by: number, bz: number) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  let cx = (ax + bx) / 2, cy = (ay + by) / 2, cz = (az + bz) / 2;
  if (dx === 0 && dy === 0) { cx += PATH_CURVE * -dz; cz += PATH_CURVE * dx; }
  else { cx += PATH_CURVE * dy; cy -= PATH_CURVE * dx; }
  bend.x = cx; bend.y = cy; bend.z = cz;
}

/** Writes the curves of `list` as line segments (PATH_SEGMENTS per link) into `q`. */
function writeCurves(list: LinkEnds[], q: Float32Array) {
  let w = 0;
  for (const { a, b } of list) {
    const ax = a.x ?? 0, ay = a.y ?? 0, az = a.z ?? 0;
    const bx = b.x ?? 0, by = b.y ?? 0, bz = b.z ?? 0;
    bendControl(ax, ay, az, bx, by, bz);
    const cx = bend.x, cy = bend.y, cz = bend.z;
    let px = ax, py = ay, pz = az;
    for (let s = 1; s <= PATH_SEGMENTS; s++) {
      const t = s / PATH_SEGMENTS, u = 1 - t;
      const nx = u * u * ax + 2 * u * t * cx + t * t * bx;
      const ny = u * u * ay + 2 * u * t * cy + t * t * by;
      const nz = u * u * az + 2 * u * t * cz + t * t * bz;
      q[w++] = px; q[w++] = py; q[w++] = pz;
      q[w++] = nx; q[w++] = ny; q[w++] = nz;
      px = nx; py = ny; pz = nz;
    }
  }
}

/**
 * Every link of the graph in a few draw calls instead of one per link: all straight links in one
 * LineSegments with per-vertex colour and alpha, and the few links of a highlighted path, curved,
 * in a second one on top (plus a third, softer one for impulse links outside the highlighted path).
 * Positions are rewritten only while the layout moves.
 */
class LinkLayer {
  readonly group = new THREE.Group();
  private readonly plainGeom = new THREE.BufferGeometry();
  private readonly pathGeom = new THREE.BufferGeometry();
  private readonly softGeom = new THREE.BufferGeometry();
  private readonly plainMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
  private readonly pathMat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
  private readonly softMat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
  private links: LinkEnds[] = [];
  private onPath: LinkEnds[] = [];
  private onSoft: LinkEnds[] = [];
  private pos = new Float32Array(0);
  private col = new Float32Array(0);
  private pathPos = new Float32Array(0);
  private softPos = new Float32Array(0);

  constructor() {
    const plain = new THREE.LineSegments(this.plainGeom, this.plainMat);
    const soft = new THREE.LineSegments(this.softGeom, this.softMat);
    const path = new THREE.LineSegments(this.pathGeom, this.pathMat);
    for (const obj of [plain, soft, path]) {
      obj.raycast = noRaycast;
      obj.frustumCulled = false;
      this.group.add(obj);
    }
    // Under the nodes; the path over the other links
    plain.renderOrder = -2;
    soft.renderOrder = -1.5;
    path.renderOrder = -1;
    this.group.name = 'so-links';
  }

  setLinks(links: LinkEnds[]) {
    this.links = links;
    if (this.pos.length < links.length * 6 || this.pos.length === 0) {
      this.plainGeom.dispose(); // free the old GL buffers before replacing their attributes
      const capacity = Math.max(1, links.length);
      this.pos = new Float32Array(capacity * 6);
      this.col = new Float32Array(capacity * 8);
      this.plainGeom.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
      this.plainGeom.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    }
    this.plainGeom.setDrawRange(0, links.length * 2);
  }

  /**
   * A curved layer for `list`: reuses `cur` while it is big enough (only the draw range changes) and grows it
   * otherwise. A replaced attribute is not freed by three, so the geometry is disposed first (it drops the GL
   * buffers of its current attributes and uploads the new one on the next render).
   */
  private curves(geom: THREE.BufferGeometry, list: LinkEnds[], cur: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
    const need = list.length * PATH_SEGMENTS * 6;
    let buf = cur;
    if (cur.length < need || cur.length === 0) {
      geom.dispose();
      buf = new Float32Array(Math.max(need, cur.length * 2, PATH_SEGMENTS * 6 * 4));
      geom.setAttribute('position', new THREE.BufferAttribute(buf, 3).setUsage(THREE.DynamicDrawUsage));
    }
    geom.setDrawRange(0, list.length * PATH_SEGMENTS * 2);
    return buf;
  }

  /** Colours and the path set. Cheap; call when the path, hidden rings or palette change. */
  paint(opts: {
    isPath: (key: string) => boolean;
    isSoft: (key: string) => boolean;
    /** A link between me and a 1st-handshake person (drawn in the accent colour) */
    isSpoke: (l: LinkEnds) => boolean;
    shown: (n: SimNode) => boolean;
    plain: number; plainOp: number;
    care: number; careOp: number;
    spoke: number; spokeOp: number;
  }) {
    const onPath: LinkEnds[] = [];
    const onSoft: LinkEnds[] = [];
    for (let i = 0; i < this.links.length; i++) {
      const l = this.links[i]!;
      const shown = opts.shown(l.a) && opts.shown(l.b);
      const path = shown && opts.isPath(l.key);
      const soft = shown && !path && opts.isSoft(l.key);
      if (path) onPath.push(l);
      else if (soft) onSoft.push(l);
      const spoke = shown && !path && !soft && opts.isSpoke(l);
      const hex = spoke ? opts.spoke : opts.plain;
      const opacity = (spoke ? opts.spokeOp : opts.plainOp) * (l.extra ? EXTRA_LINK_OPACITY : 1);
      const alpha = !shown || path || soft ? 0 : opacity;
      writeLinear(this.col, i * 8, hex, alpha);
      writeLinear(this.col, i * 8 + 4, hex, alpha);
    }
    const colAttr = this.plainGeom.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (colAttr) colAttr.needsUpdate = true;

    this.onPath = onPath;
    this.onSoft = onSoft;
    this.pathPos = this.curves(this.pathGeom, onPath, this.pathPos);
    this.softPos = this.curves(this.softGeom, onSoft, this.softPos);
    this.pathMat.color.setHex(opts.care);
    this.pathMat.opacity = opts.careOp;
    this.softMat.color.setHex(opts.care);
    this.softMat.opacity = opts.careOp * SOFT_LINK_OPACITY;
  }

  /** Writes link positions from the current node positions. */
  update() {
    const p = this.pos;
    for (let i = 0; i < this.links.length; i++) {
      const { a, b } = this.links[i]!;
      const o = i * 6;
      p[o] = a.x ?? 0; p[o + 1] = a.y ?? 0; p[o + 2] = a.z ?? 0;
      p[o + 3] = b.x ?? 0; p[o + 4] = b.y ?? 0; p[o + 5] = b.z ?? 0;
    }
    const posAttr = this.plainGeom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (posAttr) posAttr.needsUpdate = true;

    // Path links: a slight quadratic bend, as before
    writeCurves(this.onPath, this.pathPos);
    const pathAttr = this.pathGeom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (pathAttr) pathAttr.needsUpdate = true;
    writeCurves(this.onSoft, this.softPos);
    const softAttr = this.softGeom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (softAttr) softAttr.needsUpdate = true;
  }

  dispose() {
    this.plainGeom.dispose();
    this.pathGeom.dispose();
    this.softGeom.dispose();
    this.plainMat.dispose();
    this.pathMat.dispose();
    this.softMat.dispose();
  }
}

const DOT_VERTEX = /* glsl */ `
attribute float size;
attribute vec4 rgba;
attribute float rim;
uniform float uScale;
varying vec4 vRgba;
varying float vRim;
void main() {
  vRgba = rgba;
  vRim = rim;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // Same on-screen size as a sprite of \`size\` world units
  gl_PointSize = size * uScale / max(0.001, -mv.z);
  gl_Position = projectionMatrix * mv;
}
`;

const DOT_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uRim;
varying vec4 vRgba;
varying float vRim;
void main() {
  float tex = texture2D(uMap, gl_PointCoord).a;
  float a = vRgba.a * tex;
  if (a < 0.01) discard;
  vec3 col = vRgba.rgb;
  // 1st handshake: an accent rim on the outer third of the dot, so the nearest circle reads at a glance
  if (vRim > 0.5) {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float band = smoothstep(0.6, 0.72, r);
    col = mix(col, uRim, band);
    a = max(a, band * tex * (vRgba.a > 0.0 ? 1.0 : 0.0));
  }
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}
`;

/**
 * The dots of all nodes in one draw call (they used to be one sprite each). The frame loop hands in the
 * visible dots sorted far to near, so overlapping dots blend like the sprites did. The per-node sprite
 * stays in the scene, with a material that never renders, only so tap and hover keep finding the node.
 */
class DotLayer {
  readonly points: THREE.Points;
  private readonly geom = new THREE.BufferGeometry();
  readonly material: THREE.ShaderMaterial;
  private cap = 0;
  private pos = new Float32Array(0);
  private rgba = new Float32Array(0);
  private size = new Float32Array(0);
  private rim = new Float32Array(0);
  private inputOrder: NodeVis[] = [];
  private depthOrder: NodeVis[] = [];
  private rimColor: number | undefined;

  constructor(map: THREE.Texture) {
    this.material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map }, uScale: { value: 1 }, uRim: { value: new THREE.Color() } },
      vertexShader: DOT_VERTEX,
      fragmentShader: DOT_FRAGMENT,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geom, this.material);
    this.points.name = 'so-dots';
    this.points.raycast = noRaycast;
    this.points.frustumCulled = false;
    this.ensure(64);
  }

  private ensure(n: number) {
    if (n <= this.cap) return;
    this.cap = Math.max(n, this.cap * 2);
    this.pos = new Float32Array(this.cap * 3);
    this.rgba = new Float32Array(this.cap * 4);
    this.size = new Float32Array(this.cap);
    this.rim = new Float32Array(this.cap);
    this.geom.setAttribute('rim', new THREE.BufferAttribute(this.rim, 1).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('rgba', new THREE.BufferAttribute(this.rgba, 4).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
  }

  /** Pixels per world unit at distance 1: matches how sprites are sized. */
  setScale(scale: number) {
    this.material.uniforms.uScale!.value = scale;
  }

  /** The accent colour of the 1st-handshake rim */
  setRim(hex: number) {
    if (hex === this.rimColor) return;
    this.rimColor = hex;
    (this.material.uniforms.uRim!.value as THREE.Color).setHex(hex);
  }

  /** Keep the previous far-to-near order while it still matches the scene. */
  write(visible: NodeVis[]) {
    const membershipChanged = visible.length !== this.inputOrder.length
      || visible.some((node, i) => node !== this.inputOrder[i]);
    if (membershipChanged) {
      this.inputOrder = visible.slice();
      this.depthOrder = visible.slice();
    }
    const list = this.depthOrder;
    if (membershipChanged || list.some((node, i) => i > 0 && list[i - 1]!.d2 < node.d2)) {
      list.sort((a, b) => b.d2 - a.d2);
    }
    this.ensure(list.length);
    const p = this.pos, c = this.rgba, s = this.size, r = this.rim;
    let positionsChanged = false;
    let colorsChanged = false;
    let sizesChanged = false;
    let rimsChanged = false;
    for (let i = 0; i < list.length; i++) {
      const v = list[i]!;
      const o = v.outer.position;
      const x = Math.fround(o.x), y = Math.fround(o.y + v.inner.position.y), z = Math.fround(o.z);
      if (p[i * 3] !== x || p[i * 3 + 1] !== y || p[i * 3 + 2] !== z) {
        p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
        positionsChanged = true;
      }
      for (let channel = 0; channel < 4; channel++) {
        const value = Math.fround(v.dotRgba[channel]!);
        const offset = i * 4 + channel;
        if (c[offset] === value) continue;
        c[offset] = value;
        colorsChanged = true;
      }
      const size = Math.fround(v.dot.scale.x * v.inner.scale.x);
      if (s[i] !== size) {
        s[i] = size;
        sizesChanged = true;
      }
      const rim = (v.node.depth ?? 1) === 1 && !v.node.isDeleted && !v.node.isCenter ? 1 : 0;
      if (r[i] !== rim) {
        r[i] = rim;
        rimsChanged = true;
      }
    }
    if (positionsChanged) this.geom.getAttribute('position').needsUpdate = true;
    if (colorsChanged) this.geom.getAttribute('rgba').needsUpdate = true;
    if (sizesChanged) this.geom.getAttribute('size').needsUpdate = true;
    if (rimsChanged) this.geom.getAttribute('rim').needsUpdate = true;
    if (this.geom.drawRange.count !== list.length) this.geom.setDrawRange(0, list.length);
  }

  dispose() {
    this.geom.dispose();
    this.material.dispose();
  }
}

/* ---------- Impulses: pulses travelling along the paths of active incoming Needs ---------- */

const IMPULSE_MAX = 5;                  // impulses drawn at once; the screen passes the nearest first
const IMPULSE_SLOTS = IMPULSE_MAX + 3;  // plus a few that are fading out
const IMPULSE_NODES = 8;                // longest run of a path (people)
const IMPULSE_POINTS = 16;              // points per impulse: the head and its tail (dense, so it reads as one comet)
const IMPULSE_PERIOD = 6000;            // one cycle: the trip and a rest, ms
const IMPULSE_MS_PER_LINK = 1500;
const IMPULSE_MAX_TRAVEL = 4200;
const IMPULSE_TAIL = 26;                // tail length, world units
const IMPULSE_HEAD_SIZE = 6;            // world units (a ring-1 dot is 2.6)
const IMPULSE_TAIL_SIZE = 1.8;
const IMPULSE_LAUNCH_MS = 700;          // the asker's ring swells for this long at each launch
const IMPULSE_FADE_IN = 500;
const IMPULSE_FADE_OUT = 600;
const IMPULSE_DIM = 0.4;                // gain of an impulse outside the highlighted path

const IMPULSE_VERTEX = /* glsl */ `
attribute float size;
attribute float alpha;
uniform float uScale;
uniform float uPx;
varying float vA;
void main() {
  vA = alpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float px = size * uScale / max(0.001, -mv.z);
  // On screen the head stays 11 to 28 CSS px: it does not vanish when zoomed out, nor become a blob close up
  gl_PointSize = alpha > 0.004 ? clamp(px, (3.0 + 1.4 * size) * uPx, (10.0 + 3.0 * size) * uPx) : 0.0;
  gl_Position = projectionMatrix * mv;
}
`;

const IMPULSE_FRAGMENT = /* glsl */ `
uniform vec3 uCore;
uniform vec3 uGlow;
varying float vA;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  // A soft halo around a brighter core; the tail points are dimmer, so only the head has a white-hot core
  float halo = pow(1.0 - d, 2.0);
  float core = smoothstep(0.55, 0.0, d) * smoothstep(0.25, 0.9, vA);
  float a = clamp(vA * (0.75 * halo + 0.5 * core), 0.0, 1.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(uGlow, uCore, core), a);
  #include <colorspace_fragment>
}
`;

interface ImpulseSlot {
  used: boolean;
  id: string;
  /** Asker first, me last */
  nodes: SimNode[];
  /** Segment j (nodes[j] to nodes[j + 1]) is stored as nodes[j + 1] to nodes[j] in the link data */
  rev: boolean[];
  travelMs: number;
  phase: number;
  /** 0..1, eased in and out when the impulse appears or goes */
  fade: number;
  target: number;
  dimmed: boolean;
  /** The first node is the asker itself (not just the nearest drawn person) */
  source: boolean;
  /** 1 at the moment of launch, then falls to 0: swells the asker's ring */
  launch: number;
  /** Reduced motion and rest: the points are rewritten only when something changed */
  dirty: boolean;
  sig: number;
  lastFade: number;
  /** Alphas are all zero in the buffer */
  zeroed: boolean;
  shown: boolean;
}

interface ImpulseInput {
  id: string;
  nodes: SimNode[];
  dimmed: boolean;
  source: boolean;
}

/**
 * A few glowing pulses (one `THREE.Points`, one draw call, fixed buffers) that run along the curved
 * path links from the asker to me: a bright head with a short fading tail. Positions are evaluated every frame from
 * the node positions with the same bend as LinkLayer, so they stay on the drawn line while the layout moves
 * or the camera turns. Nothing is allocated per frame. Reduced motion: no travel, a steady bead gradient
 * that grows towards me.
 */
class ImpulseLayer {
  readonly points: THREE.Points;
  readonly slots: ImpulseSlot[] = [];
  /** Any slot in use (visible or fading): the frame loop calls update() only then */
  live = false;
  private readonly geom = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly pos = new Float32Array(IMPULSE_SLOTS * IMPULSE_POINTS * 3);
  private readonly alpha = new Float32Array(IMPULSE_SLOTS * IMPULSE_POINTS);
  private readonly size = new Float32Array(IMPULSE_SLOTS * IMPULSE_POINTS);
  private fwd = new Map<SimNode, Set<SimNode>>();
  private wasReduced = false;
  private sig = 0;
  // Per-frame scratch
  private readonly cum = new Float32Array(IMPULSE_NODES);
  private readonly segA = new Float32Array(IMPULSE_NODES * 3);
  private readonly segB = new Float32Array(IMPULSE_NODES * 3);
  private readonly segC = new Float32Array(IMPULSE_NODES * 3);
  private readonly at = { x: 0, y: 0, z: 0 };

  constructor(material: THREE.ShaderMaterial) {
    this.material = material;
    for (let i = 0; i < IMPULSE_SLOTS; i++) {
      this.slots.push({
        used: false, id: '', nodes: [], rev: [], travelMs: 1500, phase: 0,
        fade: 0, target: 0, dimmed: false, source: false, launch: 0,
        dirty: true, sig: 0, lastFade: -1, zeroed: false, shown: false,
      });
    }
    this.geom.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(this.geom, material);
    this.points.name = 'so-impulses';
    this.points.raycast = noRaycast;
    this.points.frustumCulled = false;
    // After the links (-2..-1), before every node sprite, dot layer (0) and label: a pulse that passes through
    // a person dips under their avatar. Nothing writes depth before it, so no quad can hide it.
    this.points.renderOrder = -0.5;
    this.points.visible = false;
  }

  /** Device pixels per world unit at distance 1 (as for the dots), and the renderer's pixel ratio. */
  setView(scale: number, pixelRatio: number) {
    this.material.uniforms.uScale!.value = scale;
    this.material.uniforms.uPx!.value = pixelRatio;
  }

  /** The links as stored, to know which way each curve bends. */
  setLinks(links: LinkEnds[]) {
    const fwd = new Map<SimNode, Set<SimNode>>();
    for (const { a, b } of links) {
      let set = fwd.get(a);
      if (!set) { set = new Set(); fwd.set(a, set); }
      set.add(b);
    }
    this.fwd = fwd;
    for (const sl of this.slots) if (sl.used) this.bindDirections(sl);
  }

  private bindDirections(sl: ImpulseSlot) {
    sl.rev.length = 0;
    sl.dirty = true;
    for (let j = 0; j + 1 < sl.nodes.length; j++) {
      const p = sl.nodes[j]!, q = sl.nodes[j + 1]!;
      sl.rev.push(!this.fwd.get(p)?.has(q) && !!this.fwd.get(q)?.has(p));
    }
  }

  /** Phase of a new impulse: as far as possible in the cycle from the running ones, so heads do not pile up. */
  private pickPhase(id: string): number {
    const jitter = hash01(id) * (IMPULSE_PERIOD / 12);
    let best = jitter;
    let bestGap = -1;
    for (let i = 0; i < 12; i++) {
      const c = (i * IMPULSE_PERIOD / 12 + jitter) % IMPULSE_PERIOD;
      let gap = IMPULSE_PERIOD;
      for (const s of this.slots) {
        if (!s.used || s.target <= 0) continue;
        const d = Math.abs(c - s.phase);
        gap = Math.min(gap, d, IMPULSE_PERIOD - d);
      }
      if (gap > bestGap) { bestGap = gap; best = c; }
    }
    return best;
  }

  /** The impulses that are on now. Ones that are gone fade out and free their slot. */
  set(items: ImpulseInput[]) {
    const keep = new Set<string>();
    for (const it of items) {
      if (it.nodes.length < 2) continue;
      keep.add(it.id);
      let sl = this.slots.find((s) => s.used && s.id === it.id);
      if (!sl) {
        sl = this.slots.find((s) => !s.used);
        if (!sl) {
          // Full: take the faintest one that is on its way out
          for (const s of this.slots) if (s.target <= 0 && (!sl || s.fade < sl.fade)) sl = s;
        }
        if (!sl) continue;
        sl.used = true;
        sl.id = it.id;
        sl.fade = 0;
        sl.phase = this.pickPhase(it.id);
      }
      sl.target = 1;
      sl.nodes.length = 0;
      for (let i = 0; i < it.nodes.length && i < IMPULSE_NODES; i++) sl.nodes.push(it.nodes[i]!);
      sl.travelMs = Math.min(IMPULSE_MAX_TRAVEL, IMPULSE_MS_PER_LINK * (sl.nodes.length - 1));
      sl.dimmed = it.dimmed;
      sl.source = it.source;
      this.bindDirections(sl);
    }
    this.live = false;
    for (const s of this.slots) {
      if (s.used && !keep.has(s.id)) s.target = 0;
      if (s.used) this.live = true;
    }
    if (!this.live) this.points.visible = false;
  }

  /** Chord lengths and bend control points of the run; the total length, or -1 while a node has no position yet. */
  private measure(sl: ImpulseSlot): number {
    let total = 0;
    let sig = 0;
    this.cum[0] = 0;
    for (let j = 0; j + 1 < sl.nodes.length; j++) {
      const p = sl.nodes[j]!, q = sl.nodes[j + 1]!;
      if (typeof p.x !== 'number' || typeof q.x !== 'number') return -1;
      const a = sl.rev[j] ? q : p;
      const b = sl.rev[j] ? p : q;
      const ax = a.x ?? 0, ay = a.y ?? 0, az = a.z ?? 0;
      const bx = b.x ?? 0, by = b.y ?? 0, bz = b.z ?? 0;
      bendControl(ax, ay, az, bx, by, bz);
      const o = j * 3;
      this.segA[o] = ax; this.segA[o + 1] = ay; this.segA[o + 2] = az;
      this.segB[o] = bx; this.segB[o + 1] = by; this.segB[o + 2] = bz;
      this.segC[o] = bend.x; this.segC[o + 1] = bend.y; this.segC[o + 2] = bend.z;
      const dx = q.x - p.x, dy = (q.y ?? 0) - (p.y ?? 0), dz = (q.z ?? 0) - (p.z ?? 0);
      total += Math.sqrt(dx * dx + dy * dy + dz * dz);
      this.cum[j + 1] = total;
      sig += p.x + (p.y ?? 0) * 3 + (p.z ?? 0) * 7;
    }
    this.sig = sig;
    return Number.isFinite(total) ? total : -1;
  }

  /** Point at `dist` along the run (0..total) on the curves; into `this.at`. */
  private locate(sl: ImpulseSlot, dist: number) {
    const last = sl.nodes.length - 2;
    let j = 0;
    while (j < last && dist > this.cum[j + 1]!) j++;
    const len = Math.max(1e-6, this.cum[j + 1]! - this.cum[j]!);
    let t = Math.min(1, Math.max(0, (dist - this.cum[j]!) / len));
    if (sl.rev[j]) t = 1 - t;
    const u = 1 - t;
    const o = j * 3;
    const at = this.at;
    at.x = u * u * this.segA[o]! + 2 * u * t * this.segC[o]! + t * t * this.segB[o]!;
    at.y = u * u * this.segA[o + 1]! + 2 * u * t * this.segC[o + 1]! + t * t * this.segB[o + 1]!;
    at.z = u * u * this.segA[o + 2]! + 2 * u * t * this.segC[o + 2]! + t * t * this.segB[o + 2]!;
  }

  update(now: number, dt: number, reduced: boolean) {
    let any = false;
    let used = false;
    let changed = false;
    if (reduced !== this.wasReduced) {
      this.wasReduced = reduced;
      for (const s of this.slots) s.dirty = true;
    }
    for (let si = 0; si < this.slots.length; si++) {
      const sl = this.slots[si]!;
      const base = si * IMPULSE_POINTS;
      if (!sl.used) continue;
      // Fade in and out (reduced motion: at once)
      if (reduced) sl.fade = sl.target;
      else if (sl.fade < sl.target) sl.fade = Math.min(sl.target, sl.fade + dt / IMPULSE_FADE_IN);
      else if (sl.fade > sl.target) sl.fade = Math.max(sl.target, sl.fade - dt / IMPULSE_FADE_OUT);
      if (sl.fade <= 0 && sl.target <= 0) {
        sl.used = false;
        sl.launch = 0;
        sl.shown = false;
        for (let k = 0; k < IMPULSE_POINTS; k++) this.alpha[base + k] = 0;
        changed = true;
        continue;
      }
      used = true;

      // Where in the cycle we are. The rest part of the cycle writes nothing but a one-off clear.
      sl.launch = 0;
      let prog = 0;
      if (!reduced) {
        const cyc = (now + sl.phase) % IMPULSE_PERIOD;
        prog = cyc / sl.travelMs;
        if (cyc < IMPULSE_LAUNCH_MS) sl.launch = (1 - cyc / IMPULSE_LAUNCH_MS) ** 2;
      }
      const resting = !reduced && prog >= 1;
      const total = resting ? 0 : this.measure(sl);
      if (total <= 0) {
        sl.shown = false;
        if (!sl.zeroed) {
          for (let k = 0; k < IMPULSE_POINTS; k++) this.alpha[base + k] = 0;
          sl.zeroed = true;
          changed = true;
        }
        continue;
      }
      // Reduced motion: the picture is static, so rewrite it only when the layout, the impulse or the fade moved
      if (reduced && !sl.dirty && this.sig === sl.sig && sl.fade === sl.lastFade) {
        if (sl.shown) any = true;
        continue;
      }
      sl.dirty = false;
      sl.sig = this.sig;
      sl.lastFade = sl.fade;

      const gain = sl.fade * (sl.dimmed ? IMPULSE_DIM : 1);
      const tail = Math.min(IMPULSE_TAIL, total * 0.5);
      const headDist = reduced ? total * 0.97 : prog * prog * (3 - 2 * prog) * (total + tail);
      let wrote = false;
      for (let k = 0; k < IMPULSE_POINTS; k++) {
        const f = k / (IMPULSE_POINTS - 1);
        const d = reduced ? headDist - f * total * 0.95 : headDist - f * tail;
        const i = base + k;
        if (d < 0 || d > total) {
          this.alpha[i] = 0;
          continue;
        }
        this.locate(sl, d);
        this.pos[i * 3] = this.at.x;
        this.pos[i * 3 + 1] = this.at.y;
        this.pos[i * 3 + 2] = this.at.z;
        // Soft ends: the pulse comes out of the asker and sinks into the next person
        const edge = reduced ? 1 : Math.min(1, d / 4, (total - d) / 6);
        this.size[i] = IMPULSE_TAIL_SIZE + (IMPULSE_HEAD_SIZE - IMPULSE_TAIL_SIZE) * Math.pow(1 - f, 1.2);
        this.alpha[i] = Math.pow(1 - f, reduced ? 1.0 : 1.4) * edge * gain * (reduced ? 0.9 : 1);
        wrote = true;
      }
      sl.shown = wrote;
      sl.zeroed = !wrote;
      changed = true;
      if (wrote) any = true;
    }
    this.live = used;
    this.points.visible = any;
    if (changed && any) {
      for (const name of ['position', 'alpha', 'size']) {
        (this.geom.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
      }
    }
  }

  dispose() {
    this.geom.dispose();
  }
}

function wrapLabel(text: string, ctx: CanvasRenderingContext2D, width: number): string {
  const words = text.trim().split(/\s+/);
  const fits = (line: string) => ctx.measureText(line).width <= width;
  const ellipsize = (line: string) => {
    if (fits(line)) return line;
    const graphemes = typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter().segment(line), ({ segment }) => segment)
      : Array.from(line);
    let lo = 0;
    let hi = graphemes.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(graphemes.slice(0, mid).join('').trimEnd() + '…')) lo = mid;
      else hi = mid - 1;
    }
    return graphemes.slice(0, lo).join('').trimEnd() + '…';
  };

  let first = ellipsize(words[0]!);
  let i = 1;
  if (first === words[0]) {
    for (; i < words.length; i++) {
      const next = first + ' ' + words[i];
      if (!fits(next)) break;
      first = next;
    }
  }
  return i === words.length ? first : first + '\n' + ellipsize(words.slice(i).join(' '));
}

function disposeLabel(l: SpriteText | null) {
  if (!l) return;
  l.material.map?.dispose();
  l.material.dispose();
}

function dropLabel(v: NodeVis) {
  if (!v.label) return;
  v.inner.remove(v.label);
  disposeLabel(v.label);
  v.label = null;
  v.unwantedAt = 0;
  v.labelShow = 0;
  v.labelPlaced = false;
  v.labelSuppressed = false;
  v.labelWrapWidth = 0;
  v.labelAnchor = null;
}

const NO_HINT = () => '';

/* ---------- Component ---------- */

export const NetworkGraph = memo(forwardRef<NetworkGraphHandle, NetworkGraphProps>(function NetworkGraph({
  nodes,
  edges,
  extraLinks,
  highlightPath,
  impulses,
  motionPaused = false,
  covered = false,
  hiddenRings,
  colors: colorsProp,
  width,
  height,
  onNodeClick,
  onNodeTap,
  theme: themeProp,
  darkMode = true,
  showControls = true,
  logoUrl = '/logo.png',
  initialView,
  resumeRotationOnRestore = false,
  focusId,
  focusLift = 0,
  farRings,
  insetTop = 0,
  labelInsetBottom = 0,
  viewInsetTop = 0,
  viewInsetBottom = 0,
  labelExclusions = NO_LABEL_EXCLUSIONS,
  constrainLabelsDuringMotion = false,
  sceneTheme = 'dark',
}, ref) {
  const fgRef = useRef<FGRef>(null);
  const theme: 'light' | 'dark' = themeProp ?? (darkMode ? 'dark' : 'light');
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const baseColors = colorsProp ?? (sceneTheme === 'light' ? GRAPH_COLORS_LIGHT : null);
  const colorKey = `${sceneTheme}|${colorsKey(colorsProp)}`;
  const colors = useMemo(() => resolveColors(baseColors), [colorKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const sceneThemeRef = useRef(sceneTheme);
  sceneThemeRef.current = sceneTheme;

  // Latest props for stable callbacks (the force graph must not see new function identities)
  const onNodeClickRef = useRef(onNodeClick);
  onNodeClickRef.current = onNodeClick;
  const onNodeTapRef = useRef(onNodeTap);
  onNodeTapRef.current = onNodeTap;

  // Controlled focus: the camera frames the person together with the chain that leads to them, the frame
  // loop keeps that chain in the middle while the layout drifts, and lifts it above a bottom card
  const focusControlled = focusId !== undefined;
  const focusControlledRef = useRef(focusControlled);
  focusControlledRef.current = focusControlled;
  const focusRef = useRef<{
    id: string | null;
    kick: number;
    lift: number;
    before: GraphView | null;
    /** The nodes kept in the frame: the chain from me to the focused person, both included */
    frame: string[];
    /** While a person is focused the scene does not turn by itself: a turn would swing the chain end-on */
    hold: boolean;
  }>({
    id: null,
    kick: 0, // auto-rotate speed to switch to on the next frame (0: none)
    lift: 0,
    before: null,
    frame: [],
    hold: false,
  });
  focusRef.current.lift = focusLift;
  const highlightOrderRef = useRef<string[]>(highlightPath ?? []);
  highlightOrderRef.current = highlightPath ?? [];
  const selectedIdRef = useRef(focusId);
  selectedIdRef.current = focusId;
  const insetTopRef = useRef(insetTop);
  insetTopRef.current = insetTop;
  const labelInsetRef = useRef(labelInsetBottom);
  labelInsetRef.current = labelInsetBottom;
  const viewInsetRef = useRef({ top: viewInsetTop, bottom: viewInsetBottom });
  viewInsetRef.current = { top: viewInsetTop, bottom: viewInsetBottom };
  const labelExclusionsRef = useRef(labelExclusions);
  labelExclusionsRef.current = labelExclusions;
  const constrainLabelsRef = useRef(constrainLabelsDuringMotion);
  constrainLabelsRef.current = constrainLabelsDuringMotion;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  /** Starts the drawing again, or keeps it going (see "Sleep" in the mount effect). Call it on any change of the picture. */
  const wakeRef = useRef<() => void>(() => undefined);

  /* ----- Stable graph data: node objects survive re-renders, layout is kept ----- */

  const nodeMapRef = useRef<Map<string, SimNode>>(new Map());
  const ownerRef = useRef('');
  /** Every current node had a saved position: do not reheat (cooldownTicks 0). */
  const layoutHoldRef = useRef(false);
  const visRef = useRef<Map<string, NodeVis>>(new Map());
  const introSeenRef = useRef<Set<string>>(new Set());
  const needsRefreshRef = useRef(false);
  const depthRef = useRef<Map<string, number>>(new Map());
  const subtreeRef = useRef<Map<string, number>>(new Map());
  const sizeRef = useRef(0);

  // Structural signature — only a change in who is in the graph / how they look rebuilds it.
  // connectionCount / lastSeen change every refetch but are applied in place (see effect below).
  const signature = useMemo(
    () =>
      nodes.map((n) => `${n.id}:${n.depth ?? ''}:${n.isCenter ? 1 : 0}:${n.isDeleted ? 1 : 0}:${n.name}:${n.photoUrl ?? ''}`).join('|') +
      '#' +
      edges.map((e) => `${e.source}>${e.target}`).join(','),
    [nodes, edges],
  );

  const graphData = useMemo(() => {
    const map = nodeMapRef.current;
    const seen = new Set<string>();
    const next: SimNode[] = [];

    // Adjacency, so new nodes can appear next to someone they know
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      if (!adj.has(e.source)) adj.set(e.source, []);
      if (!adj.has(e.target)) adj.set(e.target, []);
      adj.get(e.source)!.push(e.target);
      adj.get(e.target)!.push(e.source);
    }

    const created: SimNode[] = [];
    let centerId = '';
    for (const n of nodes) {
      if (n.isCenter && n.id) centerId = n.id;
      seen.add(n.id);
      let s = map.get(n.id);
      if (!s) {
        s = { ...n };
        map.set(n.id, s);
        created.push(s);
      } else if (
        s.name !== n.name || s.photoUrl !== n.photoUrl || !!s.isDeleted !== !!n.isDeleted ||
        s.depth !== n.depth || !!s.isCenter !== !!n.isCenter
      ) {
        s.name = n.name;
        s.photoUrl = n.photoUrl;
        s.isDeleted = n.isDeleted;
        s.depth = n.depth;
        s.isCenter = n.isCenter;
        needsRefreshRef.current = true;
      }
      // The center node is pinned in the middle of the graph
      s.fx = n.isCenter ? 0 : undefined;
      s.fy = n.isCenter ? 0 : undefined;
      s.fz = n.isCenter ? 0 : undefined;
      next.push(s);
    }

    const layout = centerId ? layoutOf(centerId) : undefined;
    // Cached nodes start where the user left them, before anyone new is placed,
    // so a newcomer can bloom from a neighbour that already has a spot.
    if (layout) {
      for (const s of created) {
        const hit = layout.get(s.id);
        if (!hit) continue;
        s.x = hit.x;
        s.y = hit.y;
        s.z = hit.z;
      }
    }

    // "Bloom": parents first, each new node starts a short random hop from an already placed
    // neighbor (compressed link length), then the simulation lets the graph unfold and glide.
    // Nodes restored from the layout cache are already placed and skip this.
    created.sort((a, b) => (a.depth ?? (a.isCenter ? 0 : 1)) - (b.depth ?? (b.isCenter ? 0 : 1)));
    for (const s of created) {
      if (typeof s.x === 'number' && Number.isFinite(s.x)) continue;
      let anchor: SimNode | undefined;
      for (const nbId of adj.get(s.id) ?? []) {
        const nb = map.get(nbId);
        if (nb && typeof nb.x === 'number' && (!anchor || (nb.depth ?? 9) < (anchor.depth ?? 9))) anchor = nb;
      }
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const q = Math.sqrt(1 - u * u);
      const hop = anchor ? 14 : 4;
      s.x = (anchor?.x ?? 0) + hop * q * Math.cos(a);
      s.y = (anchor?.y ?? 0) + hop * q * Math.sin(a);
      s.z = (anchor?.z ?? 0) + hop * u;
    }

    // All current nodes cached → freeze (no reheat). Otherwise pin the cached ones
    // so only newcomers move, and release those pins when the engine stops.
    // A layout saved before the simulation stopped (the person left early) is only a start: nothing is
    // frozen or pinned, the graph settles from there instead of from scratch.
    const settled = !centerId || isLayoutSettled(centerId);
    let hold = !!layout && next.length > 0 && settled;
    if (layout && settled) {
      for (const s of next) {
        const hit = layout.get(s.id);
        if (!hit) {
          hold = false;
          continue;
        }
        if (s.isCenter) continue;
        const x = typeof s.x === 'number' && Number.isFinite(s.x) ? s.x : hit.x;
        const y = typeof s.y === 'number' && Number.isFinite(s.y) ? s.y : hit.y;
        const z = typeof s.z === 'number' && Number.isFinite(s.z) ? s.z : hit.z;
        s.x = x;
        s.y = y;
        s.z = z;
        s.fx = x;
        s.fy = y;
        s.fz = z;
      }
    }
    ownerRef.current = centerId;
    layoutHoldRef.current = hold;
    // Shown-once memory per owner outlives the component: coming back does not replay the pop-in
    if (centerId) introSeenRef.current = introSeenOf(centerId);
    for (const id of [...map.keys()]) {
      if (!seen.has(id)) {
        map.delete(id);
        visRef.current.delete(id);
      }
    }

    // Depth + subtree depth (how deep descendants go) drive link length and repulsion
    const depthMap = new Map(next.map((n) => [n.id, n.depth ?? (n.isCenter ? 0 : 1)]));
    const cache = new Map<string, number>();
    const computing = new Set<string>(); // cycle guard
    const subtree = (id: string): number => {
      const hit = cache.get(id);
      if (hit !== undefined) return hit;
      if (computing.has(id)) return 0;
      computing.add(id);
      const myDepth = depthMap.get(id) ?? 0;
      let maxD = 0;
      for (const nId of adj.get(id) ?? []) {
        if ((depthMap.get(nId) ?? 0) === myDepth + 1) maxD = Math.max(maxD, 1 + subtree(nId));
      }
      computing.delete(id);
      cache.set(id, maxD);
      return maxD;
    };
    for (const n of next) subtree(n.id);
    depthRef.current = depthMap;
    subtreeRef.current = cache;

    return { nodes: next, links: edges.map((e) => ({ source: e.source, target: e.target })) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  const holdLayout = layoutHoldRef.current;

  /* ----- Shared GPU resources (one set per mounted graph) ----- */

  const resRef = useRef<ReturnType<typeof createResources> | null>(null);
  if (!resRef.current) resRef.current = createResources();
  const res = resRef.current;
  sizeRef.current = graphData.nodes.length;
  const hiddenKey = (hiddenRings ?? []).join(',');
  const hiddenRef = useRef<Set<number>>(new Set());
  hiddenRef.current = useMemo(() => {
    const next = new Set<number>();
    for (const ring of hiddenRings ?? []) if (ring > 0) next.add(ring);
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenKey]);

  // Impulses: for each one the run of its path that ends at me, is in the graph, on a shown ring and linked
  // person to person. An asker beyond the drawn rings (or on a hidden ring) simply starts from the nearest
  // drawn person; ids that are not in the graph are ignored.
  const impulsesKey = (impulses ?? []).map((i) => i.id + '\u0002' + i.path.join('\u0003')).join('\u0001');
  const impulseState = useMemo<ImpulseState>(() => {
    if (!impulses?.length) return EMPTY_IMPULSES;
    const map = nodeMapRef.current;
    const edgeKeys = new Set<string>();
    for (const e of edges) edgeKeys.add(`${e.source}\0${e.target}`).add(`${e.target}\0${e.source}`);
    for (const e of extraLinks ?? []) edgeKeys.add(`${e.source}\0${e.target}`).add(`${e.target}\0${e.source}`);
    const shown = (n: SimNode) => {
      const depth = n.depth ?? depthRef.current.get(n.id) ?? (n.isCenter ? 0 : 1);
      return n.isCenter || depth <= 0 || !hiddenRef.current.has(depth);
    };
    const items: ImpulseState['items'] = [];
    const links = new Set<string>();
    const set = new Set<string>();
    const seenIds = new Set<string>();
    for (const imp of impulses) {
      if (items.length >= IMPULSE_MAX) break;
      if (!imp?.id || seenIds.has(imp.id) || !Array.isArray(imp.path)) continue;
      seenIds.add(imp.id);
      const run: string[] = [];
      for (let i = imp.path.length - 1; i >= 0 && run.length < IMPULSE_NODES; i--) {
        const id = imp.path[i]!;
        const node = id ? map.get(id) : undefined;
        if (!node || run.includes(id) || !shown(node)) break;
        if (run.length && !edgeKeys.has(`${id}\0${run[run.length - 1]}`)) break;
        run.push(id);
      }
      if (run.length < 2) continue;
      run.reverse();
      for (let i = 0; i < run.length; i++) {
        set.add(run[i]!);
        if (i > 0) links.add(`${run[i - 1]}\0${run[i]}`).add(`${run[i]}\0${run[i - 1]}`);
      }
      items.push({ id: imp.id, ids: run, source: run[0] === imp.path[0] });
    }
    return items.length ? { items, links, set } : EMPTY_IMPULSES;
    // impulsesKey covers the array; signature covers the nodes and edges; hiddenKey the rings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [impulsesKey, hiddenKey, signature, extraLinks]);

  const highlightKey = (highlightPath ?? []).join('\u0001');
  const pathState = useMemo<PathState>(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const id of highlightPath ?? []) {
      if (!id || seen.has(id) || !nodeMapRef.current.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    if (ids.length >= 2) {
      const links = new Set<string>();
      for (let i = 1; i < ids.length; i++) links.add(`${ids[i - 1]}\0${ids[i]}`).add(`${ids[i]}\0${ids[i - 1]}`);
      // A selected person's path is the highlight; impulse links outside it stay drawn, but softer
      const soft = new Set<string>();
      for (const key of impulseState.links) if (!links.has(key)) soft.add(key);
      return { set: new Set(ids), links, soft, dim: true };
    }
    // No selection: the impulse paths are the highlight
    if (impulseState.items.length) return { set: impulseState.set, links: impulseState.links, soft: EMPTY_SET, dim: true };
    return EMPTY_PATH;
    // highlightKey covers the array; signature covers membership in the graph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightKey, impulseState, signature]);
  const pathRef = useRef<PathState>(pathState);
  pathRef.current = pathState;
  /** Askers of the live impulses: they keep their ring even when they are not on the highlighted path */
  const sourceIdsRef = useRef<Set<string>>(new Set());

  const nearestRef = useRef<Set<string>>(new Set());
  const reducedRef = useRef(false);
  const setMotionPausedRef = useRef<((paused: boolean) => void) | null>(null);
  const sceneFxRef = useRef<{ stars: THREE.Points | null; glow: THREE.Mesh | null }>({ stars: null, glow: null });

  const lifeRef = useRef<{ disposeTimer: ReturnType<typeof setTimeout> | null; userTouched: boolean; hoverId: string | null }>({
    disposeTimer: null,
    userTouched: false,
    hoverId: null,
  });

  // Camera fly-to: our own tween (the library's can't be cancelled and fights the user)
  const flyRef = useRef({
    active: false,
    t0: 0,
    dur: 1,
    d0: new THREE.Vector3(0, 0, 1),
    d1: new THREE.Vector3(0, 0, 1),
    r0: 1,
    r1: 1,
  });
  // Restored pose. Lerps camera position and look-at target. Separate from the orbit fly,
  // which always looks at the origin.
  const viewFlyRef = useRef({
    active: false,
    t0: 0,
    dur: 700,
    p0: new THREE.Vector3(),
    p1: new THREE.Vector3(),
    l0: new THREE.Vector3(),
    l1: new THREE.Vector3(),
    z0: 1,
    z1: 1,
  });
  const initialViewRef = useRef({ view: initialView, resumeRotationOnRestore });
  const simRef = useRef(true);

  /** Fly the camera to `pos` while the look-at point moves to `look` (keeps the current zoom). */
  const flyPose = useCallback((pos: THREE.Vector3, look: THREE.Vector3, ms: number) => {
    const fg = fgRef.current;
    if (!fg) return;
    wakeRef.current();
    flyRef.current.active = false;
    const cam = fg.camera() as THREE.PerspectiveCamera;
    if (reducedRef.current || ms <= 0) {
      viewFlyRef.current.active = false;
      fg.cameraPosition({ x: pos.x, y: pos.y, z: pos.z }, { x: look.x, y: look.y, z: look.z });
      return;
    }
    const controls = fg.controls() as { target?: THREE.Vector3 } | undefined;
    const f = viewFlyRef.current;
    f.p0.copy(cam.position);
    if (controls?.target) f.l0.copy(controls.target);
    else f.l0.set(0, 0, 0);
    f.p1.copy(pos);
    f.l1.copy(look);
    f.z0 = cam.zoom || 1;
    f.z1 = cam.zoom || 1;
    f.t0 = performance.now();
    f.dur = Math.max(1, ms);
    f.active = true;
  }, []);

  /** Current look-at point of the orbit controls (the origin until a node was focused). */
  const lookAt = useCallback((): THREE.Vector3 => {
    const controls = fgRef.current?.controls() as { target?: THREE.Vector3 } | undefined;
    return controls?.target ? controls.target.clone() : new THREE.Vector3();
  }, []);
  // Batched layers: every link in one draw call, every dot in one (see LinkLayer / DotLayer)
  const graphDataRef = useRef(graphData);
  graphDataRef.current = graphData;
  const linksRef = useRef<LinkLayer | null>(null);
  const dotsRef = useRef<DotLayer | null>(null);
  const impulseRef = useRef<ImpulseLayer | null>(null);
  /** Link colours need repainting: the path, hidden rings or palette changed, or new data */
  const linkPaintRef = useRef(true);
  /** Link positions need one rewrite although the layout is not moving */
  const linkMoveRef = useRef(true);
  const inkRef = useRef({
    src: null as GraphColors | null,
    care: 0,
    careOp: 1,
    plain: 0,
    plainOp: 1,
    dim: 0,
    dimOp: 1,
    spoke: 0,
    spokeOp: 1,
  });

  const readInk = useCallback(() => {
    const palette = colorsRef.current;
    const ink = inkRef.current;
    if (ink.src !== palette) {
      const care = parseColor(palette.care);
      const spoke = parseColor(palette.spoke);
      const plain = parseColor(lineColor(palette.line, false));
      const dim = parseColor(lineColor(palette.line, true));
      ink.src = palette;
      ink.care = care.color;
      ink.careOp = 0.95 * (care.opacity || 1);
      ink.spoke = spoke.color;
      ink.spokeOp = spoke.opacity;
      ink.plain = plain.color;
      ink.plainOp = plain.opacity;
      ink.dim = dim.color;
      ink.dimOp = dim.opacity;
    }
    return ink;
  }, []);

  /** Shown on the scene: the centre always, others unless their ring is hidden. */
  const shownNode = useCallback((n: SimNode) => {
    if (n.isCenter) return true;
    const depth = n.depth ?? depthRef.current.get(n.id) ?? 1;
    return depth <= 0 || !hiddenRef.current.has(depth);
  }, []);

  const paintLinks = useCallback(() => {
    const layer = linksRef.current;
    if (!layer) return;
    const path = pathRef.current;
    const ink = readInk();
    layer.paint({
      isPath: (key) => path.dim && path.links.has(key),
      isSoft: (key) => path.soft.has(key),
      // While a path is highlighted the spokes step back with the other links
      isSpoke: (l) =>
        !path.dim && ((!!l.a.isCenter && (l.b.depth ?? 1) === 1) || (!!l.b.isCenter && (l.a.depth ?? 1) === 1)),
      shown: shownNode,
      plain: path.dim ? ink.dim : ink.plain,
      plainOp: path.dim ? ink.dimOp : ink.plainOp,
      care: ink.care,
      careOp: ink.careOp,
      spoke: ink.spoke,
      spokeOp: ink.spokeOp,
    });
    linkPaintRef.current = false;
    linkMoveRef.current = true;
  }, [readInk, shownNode]);

  const flyTo = useCallback((dir: THREE.Vector3, dist: number, ms: number) => {
    const fg = fgRef.current;
    if (!fg) return;
    wakeRef.current();
    viewFlyRef.current.active = false;
    const cam = fg.camera() as THREE.Camera;
    const aim = dir.clone().normalize();
    if (aim.lengthSq() < 1e-6) aim.set(0, 0, 1);
    // Looking at a focused node: the orbit fly assumes the origin, so glide the look-at back with the camera.
    if (lookAt().lengthSq() > 1) {
      flyPose(aim.multiplyScalar(dist), new THREE.Vector3(), ms);
      return;
    }
    if (reducedRef.current || ms <= 0) {
      flyRef.current.active = false;
      const p = aim.multiplyScalar(dist);
      fg.cameraPosition({ x: p.x, y: p.y, z: p.z }, { x: 0, y: 0, z: 0 });
      return;
    }
    const f = flyRef.current;
    f.r0 = Math.max(1, cam.position.length());
    f.d0.copy(cam.position).normalize();
    if (f.d0.lengthSq() < 1e-6) f.d0.set(0, 0, 1);
    f.d1.copy(aim);
    f.r1 = dist;
    f.t0 = performance.now();
    f.dur = Math.max(1, ms);
    f.active = true;
  }, [flyPose, lookAt]);

  /* ----- Node objects ----- */

  const wantsLabel = useCallback((v: NodeVis) => {
    const n = v.node;
    const depth = n.depth ?? (n.isCenter ? 0 : 1);
    if (n.isCenter || depth <= 0) return !!n.isCenter;
    if (hiddenRef.current.has(depth)) return false;
    if (n.id === selectedIdRef.current) return true;
    // Path membership before the ring-3 cutoff, so a highlighted far node still gets its name.
    if (pathRef.current.set.has(n.id) && !n.isDeleted) return true;
    if (depth >= 3) return false;
    return nearestRef.current.has(n.id);
  }, []);

  const paintNode = useCallback((v: NodeVis) => {
    const palette = colorsRef.current;
    const path = pathRef.current;
    const n = v.node;
    const onPath = path.set.has(n.id) && !n.isDeleted;
    const dim = path.dim && !onPath;
    const depth = n.depth ?? (n.isCenter ? 0 : 1);
    if (n.isCenter) {
      v.avatar.material = res.markMaterial(dim);
      if (v.glow) {
        v.glow.material = res.glowMaterial();
        (v.glow.material as THREE.SpriteMaterial).opacity = dim ? 0.05 : 0.14;
      }
      return;
    }
    const hex = onPath ? palette.careBright : depthColor(palette, Math.max(1, depth));
    // The 1st handshake stays bright; the 2nd and 3rd step back so the nearest circle reads first
    // (by opacity in the dark scene, by colour in the light one: see depthAlpha)
    const base = n.isDeleted ? 0.3 : depthAlpha(sceneThemeRef.current, Math.max(1, depth));
    const parsed = parseColor(hex);
    // Drawn by DotLayer: keep the colour and alpha on the node
    tmpColor.setHex(parsed.color);
    v.dotRgba[0] = tmpColor.r;
    v.dotRgba[1] = tmpColor.g;
    v.dotRgba[2] = tmpColor.b;
    v.dotRgba[3] = dim ? base * DIM_OPACITY : base;
    const want = dim ? DIM_OPACITY : n.isDeleted ? 0.45 : 1;
    const baseMat = (v.avatar.userData.matBase as THREE.SpriteMaterial | undefined) ?? (v.avatar.material as THREE.SpriteMaterial);
    v.avatar.userData.matBase = baseMat;
    if (want < 0.99) {
      let dimMat = v.avatar.userData.matDim as THREE.SpriteMaterial | undefined;
      if (!dimMat || dimMat.userData.src !== baseMat) {
        dimMat?.dispose();
        dimMat = baseMat.clone();
        dimMat.userData.src = baseMat;
        dimMat.transparent = true;
        dimMat.depthWrite = false;
        v.avatar.userData.matDim = dimMat;
      }
      dimMat.opacity = want;
      v.avatar.material = dimMat;
    } else if (v.avatar.material !== baseMat) {
      v.avatar.material = baseMat;
    }
  }, [res]);

  const applyLevel = useCallback((v: NodeVis, level: number) => {
    const n = v.node;
    const isC = !!n.isCenter;
    const sf = v.sf;
    const onPath = pathRef.current.set.has(n.id) && !n.isDeleted;
    const avatarSize = isC ? MARK_SIZE : Math.min(5 * sf, v.avatarCap);
    const boost = !isC && onPath ? 1.4 : 1;
    v.level = level;

    if (isC) {
      v.avatar.visible = true;
      v.avatar.scale.set(MARK_SIZE, MARK_SIZE, 1);
      v.dot.visible = false;
      if (v.glow) {
        v.glow.visible = true;
        v.glow.scale.set(MARK_SIZE * 1.45, MARK_SIZE * 1.45, 1);
      }
    } else {
      const showPhoto = v.realAvatar && v.photoShow > 0.001;
      const dotSize = (level <= 1 ? DOT_NEAR * sf : level === 2 ? DOT_MID * sf : DOT_FAR) * boost;
      // The photo starts at the dot's size and grows to its own, so nothing jumps
      const t = 1 - Math.pow(1 - Math.min(1, v.photoShow), 3);
      const photoSize = dotSize + (avatarSize - dotSize) * t;
      v.avatar.visible = showPhoto;
      v.avatar.scale.set(photoSize, photoSize, 1);
      v.dot.visible = !showPhoto;
      v.dot.scale.set(dotSize, dotSize, 1);
      // 1st handshake: the photo carries the same accent ring as the dot, so the circle stays visible up close
      const ring1 = (n.depth ?? 1) === 1 && !n.isDeleted;
      if (ring1 && showPhoto && !v.rim) {
        const rim = new THREE.Sprite(res.rimMaterial);
        rim.raycast = noRaycast;
        rim.renderOrder = 2.6;
        v.inner.add(rim);
        v.rim = rim;
      }
      if (v.rim) {
        v.rim.visible = ring1 && showPhoto;
        v.rim.scale.set(photoSize * RIM_SCALE, photoSize * RIM_SCALE, 1);
        v.rim.material = pathRef.current.dim && !onPath ? res.rimDimMaterial : res.rimMaterial;
      }
    }

    // The pulse ring exists only on nodes that have shown it (online or on the path): one object
    // less per node for the renderer to walk every frame
    const showPulse = !isC && !n.isDeleted && ((v.online && level <= 1) || onPath || sourceIdsRef.current.has(n.id));
    if (showPulse && !v.pulse) {
      const pulse = new THREE.Sprite(res.pulseMaterial);
      pulse.raycast = noRaycast;
      pulse.renderOrder = 3;
      v.inner.add(pulse);
      v.pulse = pulse;
    }
    if (v.pulse) {
      v.pulse.visible = showPulse;
      const body = isC ? MARK_SIZE : (v.avatar.visible ? v.avatar.scale.x : v.dot.scale.x);
      v.pulse.scale.set(body * (isC ? 1.38 : 1.9), body * (isC ? 1.38 : 1.9), 1);
      v.pulse.material = pathRef.current.dim && !onPath ? res.pulseDimMaterial : res.pulseMaterial;
    }

    if (v.label) {
      const base = v.label.userData.baseScale as THREE.Vector3;
      // labelFit keeps the text within a readable on-screen size, whatever the distance (frame loop)
      const k = (isC || v.avatar.visible ? 1 : 0.9) * v.labelFit;
      v.label.scale.set(base.x * k, base.y * k, 1);
      const body = isC ? MARK_SIZE : (v.avatar.visible ? v.avatar.scale.x : v.dot.scale.x);
      v.label.position.y = -(body / 2 + (base.y * k) / 2 + (isC ? 0.85 : 0.4));
    }
  }, [res]);

  const restyleLabel = useCallback((v: NodeVis) => {
    if (!v.label) return;
    const palette = colorsRef.current;
    const n = v.node;
    const onPath = pathRef.current.set.has(n.id) && !n.isDeleted;
    const color = n.isDeleted ? palette.node3 : onPath ? palette.careText : palette.label;
    const label = v.label as LabelSprite;
    const weight = labelWeight(!!n.isCenter, sceneThemeRef.current);
    const halo = labelHalo(sceneThemeRef.current);
    const text = labelLines(n.name, !!n.isCenter);
    if (v.labelWrapWidth) {
      const ctx = label._canvas.getContext('2d')!;
      ctx.font = `${weight} ${label.fontSize}px ${label.fontFace}`;
      // Leave room for SpriteText's halo and ink overhang.
      const padding = 2 * (Math.ceil(halo * label.fontSize / 20) + 4);
      label._text = wrapLabel(text, ctx, Math.max(1, v.labelWrapWidth - padding));
    } else {
      label._text = text;
    }
    drawLabel(label, color, palette.scene, weight, halo);
    (label.userData.baseScale as THREE.Vector3).copy(label.scale);
    if (v.level >= 0) applyLevel(v, v.level);
  }, [applyLevel]);

  const createLabel = useCallback((v: NodeVis) => {
    const n = v.node;
    const palette = colorsRef.current;
    const onPath = pathRef.current.set.has(n.id) && !n.isDeleted;
    const color = n.isDeleted ? palette.node3 : onPath ? palette.careText : palette.label;
    const label = makeLabel(
      labelLines(String(n.name ?? ''), !!n.isCenter),
      n.isCenter ? 4.4 : 3.5,
      color,
      palette.scene,
      labelWeight(!!n.isCenter, sceneThemeRef.current),
      labelHalo(sceneThemeRef.current),
    );
    label.raycast = noRaycast;
    label.renderOrder = 4;
    label.userData.baseScale = label.scale.clone();
    label.visible = false;
    v.label = label;
    v.inner.add(label);
    applyLevel(v, v.level);
  }, [applyLevel]);

  const nodeThreeObject = useCallback((node: SimNode) => {
    const isC = !!node.isCenter;
    const sf = isC ? 1 : sizeFromConnections(node.connectionCount ?? 0);
    const depth = node.depth ?? (isC ? 0 : 1);
    const photoUrl = !isC && node.photoUrl ? node.photoUrl : null;
    const cachedPhoto = photoUrl ? res.peekPhoto(photoUrl) : null;
    if (cachedPhoto && photoUrl) res.holdPhoto(photoUrl);
    let showCached = false;
    if (cachedPhoto) {
      try {
        const cam = fgRef.current?.camera?.() as THREE.Camera | undefined;
        if (cam) {
          const dx = (node.x ?? 0) - cam.position.x;
          const dy = (node.y ?? 0) - cam.position.y;
          const dz = (node.z ?? 0) - cam.position.z;
          showCached = dx * dx + dy * dy + dz * dz < LOD_CLOSE2;
        }
      } catch { /* camera is not ready until the graph mounts */ }
    }

    const outer = new THREE.Group();
    const inner = new THREE.Group();
    outer.add(inner);

    const avatar = new THREE.Sprite(
      isC
        ? res.markMaterial(false)
        : cachedPhoto && photoUrl
          ? res.photoMaterial(photoUrl, !!node.isDeleted, cachedPhoto)
          : res.dotMaterial(0xffffff, 0),
    );
    avatar.name = 'avatar';
    avatar.visible = isC || showCached;
    if (photoUrl && cachedPhoto) avatar.userData.photoUrl = photoUrl;
    if (isC) avatar.scale.set(MARK_SIZE, MARK_SIZE, 1);
    else if (showCached) avatar.scale.set(5 * sf, 5 * sf, 1);
    inner.add(avatar);

    // Never rendered: DotLayer draws all dots at once. The sprite keeps the size and the hit area.
    const dot = new THREE.Sprite(res.hitMaterial);
    dot.visible = !isC && !showCached;
    if (!isC) {
      const dotSize = (depth <= 1 ? DOT_NEAR : depth === 2 ? DOT_MID : DOT_FAR) * sf;
      dot.scale.set(dotSize, dotSize, 1);
    }
    inner.add(dot);

    let glow: THREE.Sprite | null = null;
    if (isC) {
      glow = new THREE.Sprite(res.glowMaterial());
      glow.scale.set(MARK_SIZE * 1.45, MARK_SIZE * 1.45, 1);
      glow.raycast = noRaycast;
      glow.renderOrder = 1;
      inner.add(glow);
      avatar.renderOrder = 2;
    }

    const seen = introSeenRef.current.has(node.id);
    const prev = visRef.current.get(node.id);
    if (prev?.label) disposeLabel(prev.label);
    const v: NodeVis = {
      node,
      outer,
      inner,
      avatar,
      dot,
      glow,
      label: null,
      pulse: null,
      rim: null,
      level: showCached ? 0 : -1,
      sf,
      online: isOnline(node.lastSeen),
      // Staggered pop-in: closer circles first; nodes seen before (theme refresh) appear instantly
      bornAt: seen || isC ? -Infinity : performance.now() + depth * 160 + hash01(node.id) * 260,
      hover: 0,
      phase: hash01(node.id + 'p') * Math.PI * 2,
      realAvatar: !!cachedPhoto,
      lastScale: -1,
      dotRgba: [1, 1, 1, 0],
      d2: 0,
      labelFit: 1,
      avatarCap: Infinity,
      unwantedAt: 0,
      wantedAt: 0,
      labelShow: 0,
      labelPlaced: false,
      labelSuppressed: false,
      labelWrapWidth: 0,
      labelAnchor: null,
      photoShow: showCached ? 1 : 0,
      photoWant: showCached,
      // A photo shown from the cache at mount holds through the first frames, before the first ranking pass
      photoSince: showCached ? performance.now() : 0,
    };
    introSeenRef.current.add(node.id);
    visRef.current.set(node.id, v);
    avatar.userData.matBase = avatar.material;
    paintNode(v);
    if (isC) createLabel(v);
    inner.scale.setScalar(0.0001);
    return outer;
  }, [res, paintNode, createLabel]);

  /* ----- Mount: controls, forces, frame loop, camera ----- */

  const fitCamera = useCallback((ms: number, introSpin = false) => {
    const fg = fgRef.current;
    if (!fg) return;
    const list = graphData.nodes;
    if (!list.length) return;
    // Radius containing ~92% of nodes (ignore a few far outliers)
    const dists = list.map((n) => Math.hypot(n.x ?? 0, n.y ?? 0, n.z ?? 0)).sort((a, b) => a - b);
    const r = (dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.92))] ?? 40) + 12;
    const cam = fg.camera() as THREE.PerspectiveCamera;
    const vfov = (cam.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (cam.aspect || 1));
    const dist = THREE.MathUtils.clamp((r / Math.sin(Math.min(vfov, hfov) / 2)) * 0.78, 90, 1600);
    const dir = cam.position.clone().sub(lookAt());
    if (dir.lengthSq() < 1) dir.set(0.35, 0.3, 1);
    dir.normalize();
    if (introSpin && ms > 0 && !reducedRef.current) dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.9).normalize();
    flyTo(dir, dist, ms);
    const controls = fg.controls();
    if (controls) controls.maxDistance = Math.max(600, dist * 2.2);
  }, [graphData, flyTo, lookAt]);
  const fitCameraRef = useRef(fitCamera);
  fitCameraRef.current = fitCamera;

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const life = lifeRef.current;
    // StrictMode runs effect -> cleanup -> effect immediately: cancel the deferred teardown
    if (life.disposeTimer) {
      clearTimeout(life.disposeTimer);
      life.disposeTimer = null;
    }

    // --- Camera controls: orbit with damping = inertia after a fling, smooth auto-rotate ---
    const controls = fg.controls();
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;
    let resumeAt = 0;
    const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let paused = motionPaused;
    reducedRef.current = paused || reduceMq.matches;
    let rotTarget = reducedRef.current ? 0 : AUTO_ROTATE_SPEED;
    let rotCur = 0;
    const resumeRotation = () => {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = null;
      if (reducedRef.current || resumeAt === Infinity) return;
      const delay = resumeAt - performance.now();
      if (delay <= 0) {
        rotTarget = AUTO_ROTATE_SPEED;
        return;
      }
      resumeTimer = setTimeout(() => { rotTarget = AUTO_ROTATE_SPEED; }, delay);
    };
    const onReduce = () => {
      wakeRef.current();
      reducedRef.current = paused || reduceMq.matches;
      if (!controls) return;
      if (reducedRef.current) {
        resumeRotation();
        rotTarget = 0;
        rotCur = 0;
        controls.autoRotate = false;
        controls.autoRotateSpeed = 0;
        flyRef.current.active = false;
        viewFlyRef.current.active = false;
      } else {
        controls.autoRotate = true;
        resumeRotation();
      }
    };
    setMotionPausedRef.current = (next) => {
      if (paused === next) return;
      paused = next;
      onReduce();
    };
    reduceMq.addEventListener('change', onReduce);
    const onStart = () => {
      life.userTouched = true;
      flyRef.current.active = false;
      viewFlyRef.current.active = false;
      rotTarget = 0;
      resumeAt = Infinity;
      resumeRotation();
    };
    const onEnd = () => {
      resumeAt = performance.now() + AUTO_ROTATE_RESUME_MS;
      resumeRotation();
    };
    if (controls) {
      controls.enableDamping = true;
      controls.dampingFactor = 0.07;
      controls.rotateSpeed = 0.7;
      controls.zoomSpeed = 0.8;
      controls.enablePan = false;
      controls.minDistance = 30;
      controls.autoRotate = !reducedRef.current;
      controls.autoRotateSpeed = 0;
      controls.addEventListener('start', onStart);
      controls.addEventListener('end', onEnd);
    }

    // --- Forces: nodes with deeper subtrees repel more and sit further from their parent ---
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const charge = fg.d3Force('charge') as any;
    if (charge && typeof charge.strength === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      charge.strength((node: any) => {
        const d = subtreeRef.current.get(String(node.id ?? '')) ?? 0;
        // Leaf: -CHARGE, each level of subtree below adds half (linear: a dense ball, not a starburst)
        return -CHARGE_BASE * (1 + d * 0.5);
      });
      if (typeof charge.distanceMax === 'function') charge.distanceMax(CHARGE_RANGE); // also bounds the cost
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const linkForce = fg.d3Force('link') as any;
    if (linkForce && typeof linkForce.distance === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      linkForce.distance((link: any) => {
        const srcId = typeof link.source === 'object' ? link.source?.id : link.source;
        const tgtId = typeof link.target === 'object' ? link.target?.id : link.target;
        const srcDepth = depthRef.current.get(String(srcId)) ?? 1;
        const tgtDepth = depthRef.current.get(String(tgtId)) ?? 1;
        // The "child" node is the one with greater depth
        const childId = tgtDepth > srcDepth ? String(tgtId) : String(srcId);
        const d = subtreeRef.current.get(childId) ?? 0;
        // Gentle growth: d=0→1x, d=1→1.3x, d=2→1.6x, d=3→1.9x
        return LINK_BASE * (1 + d * 0.3);
      });
    }

    // --- Ball: gently hold each depth on its own spherical shell (you in the middle, then 1°, 2°, 3°),
    // so the network forms a round cloud instead of sprawling like a tree. ---
    let ballNodes: SimNode[] = [];
    const ball = (alpha: number) => {
      const outer = ballOuter(sizeRef.current);
      for (const n of ballNodes) {
        if (n.fx != null) continue; // pinned center
        const x = n.x ?? 0, y = n.y ?? 0, z = n.z ?? 0;
        const r = Math.hypot(x, y, z);
        if (r < 1e-3) continue;
        const d = Math.min(3, depthRef.current.get(n.id) ?? 1);
        const k = ((outer * (BALL_SHELLS[d] ?? 1) - r) / r) * BALL_STRENGTH * alpha;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m = n as any;
        m.vx = (m.vx ?? 0) + x * k;
        m.vy = (m.vy ?? 0) + y * k;
        m.vz = (m.vz ?? 0) + z * k;
      }
    };
    ball.initialize = (ns: SimNode[]) => { ballNodes = ns; };
    fg.d3Force('ball', ball);

    // The default centering force translates every free node each tick while the pinned center
    // snaps back to the origin — the whole cloud jitters around "me". The shells already keep
    // the graph centered, so drop it.
    fg.d3Force('center', null);

    // Speed limit, registered last so it sees the sum of all forces: no node can jump across
    // the screen in the first ticks, the graph unfolds instead of exploding.
    let calmNodes: SimNode[] = [];
    const calm = () => {
      for (const n of calmNodes) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m = n as any;
        const vx = m.vx ?? 0, vy = m.vy ?? 0, vz = m.vz ?? 0;
        const sp2 = vx * vx + vy * vy + vz * vz;
        if (sp2 > MAX_NODE_SPEED * MAX_NODE_SPEED) {
          const k = MAX_NODE_SPEED / Math.sqrt(sp2);
          m.vx = vx * k;
          m.vy = vy * k;
          m.vz = vz * k;
        }
      }
    };
    calm.initialize = (ns: SimNode[]) => { calmNodes = ns; };
    fg.d3Force('calm', calm);

    // --- Renderer: cap DPR at 2, and again if the screen scale changes ---
    const renderer = fg.renderer() as THREE.WebGLRenderer;
    // Resolution: the screen's (at most 2), lowered by the frame loop while frames come late
    // (see "Adaptive resolution" there) and raised back once they are fast again
    const quality = { scale: 1, slowSince: 0, fastSince: 0, changedAt: 0, dtAvg: 16.7 };
    const applyDpr = () => {
      const max = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(Math.max(1, max * quality.scale));
      const size = renderer.getSize(new THREE.Vector2());
      renderer.setSize(size.x, size.y, false);
      renderer.render(fg.scene(), fg.camera());
    };
    applyDpr();
    let dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onDpr = () => {
      applyDpr();
      wakeRef.current();
      dprMq.removeEventListener('change', onDpr);
      dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprMq.addEventListener('change', onDpr);
    };
    dprMq.addEventListener('change', onDpr);
    const resizeObserver = new ResizeObserver(() => {
      renderer.render(fg.scene(), fg.camera());
      wakeRef.current();
    });
    resizeObserver.observe(renderer.domElement);

    const scene = fg.scene() as THREE.Scene;

    // Batched links and dots (replace the per-link lines and per-node dot sprites)
    const linkLayer = new LinkLayer();
    const dotLayer = new DotLayer(res.discTexture);
    // Dots go after every avatar and the mark (0..2) and before pulses (3) and labels (4). They are one
    // draw call, so the renderer cannot sort them among the sprites; drawn after them and depth-tested,
    // a dot in front of a face shows and a dot behind it hides, whatever the camera angle.
    dotLayer.points.renderOrder = 2.5;
    scene.add(linkLayer.group, dotLayer.points);
    linksRef.current = linkLayer;
    dotsRef.current = dotLayer;
    const impulseLayer = new ImpulseLayer(res.impulseMaterial);
    scene.add(impulseLayer.points);
    impulseRef.current = impulseLayer;
    // The impulse work runs only while the canvas is on screen (and the tab visible: rAF stops by itself)
    let onScreen = true;
    const screenObserver = typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver((entries) => {
        const last = entries[entries.length - 1];
        if (last) onScreen = last.isIntersecting;
        wakeRef.current();
      });
    screenObserver?.observe(renderer.domElement);
    const dotList: NodeVis[] = [];

    // Soft centre wash + a few stars, behind the nodes. Added once per scene.
    const existingStars = scene.getObjectByName('so-stars') as THREE.Points | undefined;
    if (existingStars) {
      sceneFxRef.current.stars = existingStars;
      sceneFxRef.current.glow = (scene.getObjectByName('so-glow') as THREE.Mesh | undefined) ?? null;
    } else {
      const starCount = 80;
      const positions = new Float32Array(starCount * 3);
      for (let i = 0; i < starCount; i++) {
        const z = Math.random() * 2 - 1;
        const a = Math.random() * Math.PI * 2;
        const r = 420 + Math.random() * 220;
        const ring = Math.sqrt(1 - z * z);
        positions[i * 3] = Math.cos(a) * ring * r;
        positions[i * 3 + 1] = z * r * 0.72;
        positions[i * 3 + 2] = Math.sin(a) * ring * r;
      }
      const starGeom = new THREE.BufferGeometry();
      starGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const starParsed = parseColor(colorsRef.current.star);
      const starMat = new THREE.PointsMaterial({
        color: starParsed.color,
        opacity: starParsed.opacity,
        transparent: true,
        size: 1.7,
        sizeAttenuation: true,
        depthWrite: false,
        map: res.discTexture,
        alphaTest: 0.4,
      });
      const stars = new THREE.Points(starGeom, starMat);
      stars.name = 'so-stars';
      stars.raycast = noRaycast;
      stars.frustumCulled = false;
      scene.add(stars);
      sceneFxRef.current.stars = stars;

      const glow = new THREE.Mesh(res.washGeometry, res.sceneGlowMaterial(colorsRef.current.scene));
      glow.name = 'so-glow';
      glow.frustumCulled = false; // billboarded in the shader: the plane's own bounds do not apply
      glow.position.set(0, 0, -40);
      glow.scale.set(340, 340, 1);
      glow.raycast = noRaycast;
      glow.renderOrder = -1;
      scene.add(glow);
      sceneFxRef.current.glow = glow;
    }

    // --- Single frame loop: LOD, lazy labels, intro / hover / float animation ---
    let raf = 0;
    let last = performance.now();
    let labelFrame = 0;
    const camPos = new THREE.Vector3();
    const labels: NodeVis[] = [];
    const candidates: { v: NodeVis; box: ScreenBox; priority: number; d2: number; depth: number }[] = [];
    const candidatePool: typeof candidates = [];
    const faces: { id: string; box: ScreenBox; depth: number }[] = [];
    const mark = screenBox();
    const bodyBox = screenBox();
    const anchorBox = screenBox();
    const kept: ScreenBox[] = [];
    const renderedBoxes: ScreenBox[] = [];
    // Nodes whose photo may show now (ranking pass)
    const photoAllowed = new Set<string>();
    // Last time each node was among the nearest few (label hold)
    const nearSince = new Map<string, number>();
    const nearestCandidates: { id: string; score: number }[] = [];
    const worldV = new THREE.Vector3();
    const projV = new THREE.Vector3();
    const cameraV = new THREE.Vector3();
    const flyV = new THREE.Vector3();
    const flyQ = new THREE.Quaternion();
    const flyQ2 = new THREE.Quaternion();
    let liftCur = 0;
    /** Reused every frame: the middle of the focused chain */
    const focusAim = new THREE.Vector3();

    // Performance checks: a page that sets `window.__SO_GRAPH_DEBUG__ = {}` gets the force graph and
    // the time our frame work takes. Nothing happens without it.
    const debug = (globalThis as { __SO_GRAPH_DEBUG__?: { fg?: unknown; frameMs?: number } }).__SO_GRAPH_DEBUG__;
    if (debug) debug.fg = fg;

    function projectBox(sprite: THREE.Sprite, scale: number, cam: THREE.Camera, w: number, h: number, box: ScreenBox, anchored = false): number {
      sprite.getWorldPosition(worldV);
      cameraV.copy(worldV).applyMatrix4(cam.matrixWorldInverse);
      const depth = -cameraV.z;
      if (depth <= 0) return 0;
      projV.copy(cameraV).applyMatrix4(cam.projectionMatrix);
      if (projV.z < -1 || projV.z > 1) return 0;
      const pxPerUnit = cam.projectionMatrix.elements[5]! * h / (2 * depth);
      const boxWidth = sprite.scale.x * scale * pxPerUnit;
      const boxHeight = sprite.scale.y * scale * pxPerUnit;
      const x = (projV.x + 1) * w / 2 + (anchored ? (0.5 - sprite.center.x) * boxWidth : 0);
      const y = (1 - projV.y) * h / 2 + (anchored ? (sprite.center.y - 0.5) * boxHeight : 0);
      setBox(box, x, y, boxWidth, boxHeight);
      return depth;
    }

    function labelPriority(v: NodeVis) {
      return v.node.isCenter ? 0 : v.node.id === selectedIdRef.current ? 1
        : pathRef.current.set.has(v.node.id) && !v.node.isDeleted ? 2
        : (v.node.depth ?? 1) === 1 ? 3 : 4;
    }

    function fitsLabelArea(box: ScreenBox, width: number, top: number, bottom: number, pad: number) {
      const exclusions = labelExclusionsRef.current;
      return fitsViewport(box, width, top, bottom) && !hitsBoxes(box, exclusions, pad);
    }

    function wrapProtectedLabel(v: NodeVis, width: number) {
      const label = v.label!;
      const maxLine = v.node.isCenter ? LABEL_CENTER_MAX_PX : LABEL_MAX_PX;
      // The wrapping budget stays steady during rotation and leaves space for hover growth.
      const limit = Math.max(1, Math.floor((width - 2 * PROTECTED_EDGE_PAD) * label.fontSize / (maxLine * 1.3)));
      if (limit === v.labelWrapWidth) return;
      v.labelWrapWidth = limit;
      restyleLabel(v);
    }

    function placeLabels(cam: THREE.Camera, width: number, height: number, top: number, bottom: number, constrained: boolean) {
      cam.updateMatrixWorld();
      candidates.length = 0;
      kept.length = 0;
      let faceCount = 0;
      let hasMark = false;
      for (const v of visRef.current.values()) {
        if (!v.outer.parent || !v.outer.visible || v.lastScale < 0.01 || !v.avatar.visible) continue;
        if (v.node.isCenter) {
          hasMark = projectBox(v.avatar, v.lastScale, cam, width, height, mark) > 0;
        } else {
          const face = faces[faceCount] ??= { id: '', box: screenBox(), depth: 0 };
          face.depth = projectBox(v.avatar, v.lastScale, cam, width, height, face.box);
          if (face.depth > 0) {
            face.id = v.node.id;
            faceCount++;
          }
        }
      }

      for (const v of labels) {
        const label = v.label!;
        if (!wantsLabel(v) || !v.outer.visible || v.lastScale < 0.01) {
          v.labelPlaced = false;
          continue;
        }
        const it = candidatePool[candidates.length] ??= { v, box: screenBox(), priority: 0, d2: 0, depth: 0 };
        it.priority = labelPriority(v);
        if (it.priority < 2) {
          wrapProtectedLabel(v, width);
        } else if (v.labelWrapWidth) {
          v.labelWrapWidth = 0;
          restyleLabel(v);
        }
        it.depth = projectBox(label, v.lastScale, cam, width, height, it.box);
        if (it.depth === 0) {
          v.labelPlaced = false;
          continue;
        }
        it.v = v;
        it.d2 = v.d2;
        candidates.push(it);
      }
      candidates.sort(compareLabels);

      for (const it of candidates) {
        const { v, box, priority } = it;
        const label = v.label!;
        const entering = !v.labelPlaced || v.labelSuppressed;
        const pad = entering ? LABEL_ENTER_PAD : constrained ? 0 : LABEL_EXIT_PAD;
        if (priority < 2) {
          const body = v.avatar.visible ? v.avatar : v.dot;
          if (projectBox(body, v.lastScale, cam, width, height, bodyBox) > 0 && bottom > top) {
            const w = box.x1 - box.x0;
            const h = box.y1 - box.y0;
            const previous = v.labelAnchor;
            const xMid = (bodyBox.x0 + bodyBox.x1) / 2;
            const yMid = (bodyBox.y0 + bodyBox.y1) / 2;
            v.labelPlaced = false;
            v.labelAnchor = null;
            // Try the previous anchor first, then the four sides in reading order.
            for (const anchor of PROTECTED_ANCHORS_WITH_PREVIOUS) {
              const side = anchor ?? previous;
              if (!side || (anchor && side === previous)) continue;
              const targetX = side === 'left' ? bodyBox.x0 - LABEL_MARK_PAD - w / 2
                : side === 'right' ? bodyBox.x1 + LABEL_MARK_PAD + w / 2 : xMid;
              const targetY = side === 'above' ? bodyBox.y0 - LABEL_MARK_PAD - h / 2
                : side === 'below' ? bodyBox.y1 + LABEL_MARK_PAD + h / 2 : yMid;
              let cx = clampCenter(targetX, PROTECTED_EDGE_PAD, width - PROTECTED_EDGE_PAD, w);
              let cy = clampCenter(targetY, top + PROTECTED_EDGE_PAD, bottom - PROTECTED_EDGE_PAD, h);
              setBox(anchorBox, cx, cy, w, h);
              for (const overlay of labelExclusionsRef.current) {
                if (!overlaps(anchorBox, overlay, pad)) continue;
                // Try the free side of an overlay when the node itself is underneath it.
                const gap = pad + PROTECTED_EDGE_PAD;
                if (side === 'above') cy = overlay.y0 - gap - h / 2;
                else if (side === 'below') cy = overlay.y1 + gap + h / 2;
                else if (side === 'left') cx = overlay.x0 - gap - w / 2;
                else cx = overlay.x1 + gap + w / 2;
                setBox(anchorBox, cx, cy, w, h);
              }
              if (!fitsLabelArea(anchorBox, width, top, bottom, pad)
                || overlaps(anchorBox, bodyBox, LABEL_MARK_PAD)
                || (hasMark && overlaps(anchorBox, mark, LABEL_MARK_PAD))
                || hitsBoxes(anchorBox, kept, LABEL_MARK_PAD)) continue;
              label.center.set(0.5 - (cx - (box.x0 + box.x1) / 2) / w, 0.5 + (cy - (box.y0 + box.y1) / 2) / h);
              setBox(box, cx, cy, w, h);
              v.labelAnchor = side;
              v.labelPlaced = true;
              break;
            }
          } else {
            v.labelPlaced = false;
          }
        } else {
          v.labelAnchor = null;
          label.center.set(0.5, 0.5);
          const markPad = entering ? LABEL_MARK_PAD + LABEL_ENTER_PAD : LABEL_MARK_PAD;
          const inBand = constrained ? fitsLabelArea(box, width, top, bottom, pad)
            : box.y0 >= top && box.y1 <= bottom && box.x1 > 0 && box.x0 < width;
          v.labelPlaced = inBand && !(hasMark && overlaps(box, mark, markPad)) && !hitsBoxes(box, kept, pad);
          if (v.labelPlaced && priority >= 3) {
            for (let i = 0; i < faceCount; i++) {
              const face = faces[i]!;
              if (face.id !== v.node.id && face.depth < it.depth && overlaps(box, face.box, pad)) {
                v.labelPlaced = false;
                break;
              }
            }
          }
        }
        if (v.labelPlaced) kept.push(box);
      }
    }

    // --- Sleep: both loops (the library's and ours) stop while the picture cannot change or cannot be seen ---
    let asleep = false;
    let awakeUntil = performance.now() + AWAKE_MS;
    let awakeFrames = AWAKE_FRAMES;
    let lookAgain: ReturnType<typeof setTimeout> | undefined;
    const wake = (ms = AWAKE_MS, frames = AWAKE_FRAMES) => {
      awakeUntil = Math.max(awakeUntil, performance.now() + ms);
      awakeFrames = Math.max(awakeFrames, frames);
      if (!asleep || raf) return;
      clearTimeout(lookAgain);
      raf = requestAnimationFrame(rise);
    };
    const rise = (now: number) => {
      asleep = false;
      // The time asleep is not a slow frame, and the scene must not turn by it at once (the library measures it too)
      last = now - 16;
      quality.slowSince = 0;
      quality.fastSince = 0;
      const speed = controls?.autoRotateSpeed;
      if (controls) controls.autoRotateSpeed = 0;
      fg.resumeAnimation();
      if (controls) controls.autoRotateSpeed = speed;
      frame(now);
    };
    const sleep = () => {
      asleep = true;
      cancelAnimationFrame(raf);
      raf = 0;
      fg.pauseAnimation();
      renderer.render(fg.scene(), fg.camera()); // what the last frame of ours still changed
      if (!coveredRef.current) lookAgain = setTimeout(() => wake(0, LOOK_AGAIN_FRAMES), LOOK_AGAIN_MS);
    };
    /** Camera position, direction and projection (zoom, shape, view offset) of the last frame */
    const pose = new Float64Array(11);
    const cameraMoved = (cam: THREE.PerspectiveCamera) => {
      const { position: p, quaternion: q, projectionMatrix: { elements: m } } = cam;
      const next = [p.x, p.y, p.z, q.x, q.y, q.z, q.w, m[0]!, m[5]!, m[8]!, m[9]!];
      let moved = false;
      for (let i = 0; i < next.length; i++) {
        // Far below a pixel: the orbit damping and the lift only approach their ends
        if (Math.abs(next[i]! - pose[i]!) > (i < 3 ? 1e-3 : 1e-6)) moved = true;
        pose[i] = next[i]!;
      }
      return moved;
    };
    const mayRest = (now: number) => {
      if (simRef.current || awakeFrames > 0 || now < awakeUntil) return false;
      if (!onScreen || coveredRef.current) return true;
      // With motion on, people float and the scene turns all the time. A lowered resolution first climbs back.
      return reducedRef.current && !(quality.scale < 1 && quality.fastSince > 0);
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const t0 = debug ? performance.now() : 0;
      frameBody(now);
      if (debug) debug.frameMs = (debug.frameMs ?? 0) * 0.9 + (performance.now() - t0) * 0.1;
      if (awakeFrames > 0) awakeFrames--;
      if (cameraMoved(fg.camera() as THREE.PerspectiveCamera) && onScreen && !coveredRef.current) wake();
      if (mayRest(now)) sleep();
    };
    const frameBody = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;

      // Adaptive resolution: when frames keep coming late (under ~42 fps for 1.5 s) the canvas renders
      // fewer pixels, step by step down to 1 device pixel; after 10 s of fast frames it steps back up.
      // Long gaps (tab in the background, a one-off hitch) are ignored.
      if (dt < 60) {
        quality.dtAvg += (dt - quality.dtAvg) * 0.05;
        const max = Math.min(window.devicePixelRatio || 1, 2);
        const slow = quality.dtAvg > 24;
        const fast = quality.dtAvg < 14;
        quality.slowSince = slow ? quality.slowSince || now : 0;
        quality.fastSince = fast ? quality.fastSince || now : 0;
        // A screen capped at 30 Hz (battery saver) also looks "slow": there one step only (×0.75);
        // down to 1 device pixel only when frames are really late (under ~25 fps)
        const floor = quality.dtAvg > 40 ? 1 / max : Math.max(1 / max, 0.75);
        if (slow && now - quality.slowSince > 1500 && now - quality.changedAt > 2000 && quality.scale > floor + 0.01) {
          quality.scale = Math.max(floor, quality.scale - 0.25);
          quality.changedAt = now;
          quality.slowSince = 0;
          quality.dtAvg = 16.7;
          applyDpr();
        } else if (fast && now - quality.fastSince > 10000 && quality.scale < 1) {
          quality.scale = Math.min(1, quality.scale + 0.25);
          quality.changedAt = now;
          quality.fastSince = 0;
          applyDpr();
        }
        if (debug) (debug as { quality?: unknown }).quality = { scale: quality.scale, dtAvg: +quality.dtAvg.toFixed(1) };
      }
      const cam = fg.camera() as THREE.Camera | undefined;
      if (!cam) return;
      camPos.copy(cam.position);

      // Restored view lerps position and look-at. The orbit fly always looks at the origin.
      const viewFly = viewFlyRef.current;
      const fly = flyRef.current;
      if (viewFly.active) {
        const k = Math.min(1, (now - viewFly.t0) / viewFly.dur);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        fg.cameraPosition(
          {
            x: viewFly.p0.x + (viewFly.p1.x - viewFly.p0.x) * e,
            y: viewFly.p0.y + (viewFly.p1.y - viewFly.p0.y) * e,
            z: viewFly.p0.z + (viewFly.p1.z - viewFly.p0.z) * e,
          },
          {
            x: viewFly.l0.x + (viewFly.l1.x - viewFly.l0.x) * e,
            y: viewFly.l0.y + (viewFly.l1.y - viewFly.l0.y) * e,
            z: viewFly.l0.z + (viewFly.l1.z - viewFly.l0.z) * e,
          },
        );
        const persp = cam as THREE.PerspectiveCamera;
        const zoom = viewFly.z0 + (viewFly.z1 - viewFly.z0) * e;
        if (Math.abs(persp.zoom - zoom) > 1e-4) {
          persp.zoom = zoom;
          persp.updateProjectionMatrix();
        }
        if (k >= 1) {
          viewFly.active = false;
          persp.zoom = viewFly.z1;
          persp.updateProjectionMatrix();
        }
      } else if (fly.active) {
        const k = Math.min(1, (now - fly.t0) / fly.dur);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        flyQ.setFromUnitVectors(fly.d0, fly.d1);
        flyQ2.identity().slerp(flyQ, e);
        flyV.copy(fly.d0).applyQuaternion(flyQ2).multiplyScalar(fly.r0 + (fly.r1 - fly.r0) * e);
        fg.cameraPosition({ x: flyV.x, y: flyV.y, z: flyV.z }, { x: 0, y: 0, z: 0 });
        if (k >= 1) fly.active = false;
      }

      // Controlled focus: start the slow orbit, keep the look-at on the node while the layout drifts
      // (the camera moves by the same step, so the orbit distance holds), lift it above a bottom card.
      const foc = focusRef.current;
      if (foc.kick) {
        const speed = foc.kick;
        foc.kick = 0;
        if (!reducedRef.current && controls) {
          controls.autoRotate = true;
          rotTarget = speed;
        }
      }
      const orbit = controls as unknown as { target?: THREE.Vector3 } | undefined;
      if (foc.id && !viewFly.active && orbit?.target) {
        // Keep the middle of the framed chain in the middle while the layout drifts (camera moves along)
        const points = chainPoints(foc.frame.length ? foc.frame : [foc.id], nodeMapRef.current);
        if (points.length > 0) {
          chainCenter(points, focusAim);
          const t = orbit.target;
          const dx = (focusAim.x - t.x) * 0.12;
          const dy = (focusAim.y - t.y) * 0.12;
          const dz = (focusAim.z - t.z) * 0.12;
          if (dx * dx + dy * dy + dz * dz > 1e-8) {
            t.set(t.x + dx, t.y + dy, t.z + dz);
            cam.position.set(cam.position.x + dx, cam.position.y + dy, cam.position.z + dz);
          }
        }
      }
      const persp = cam as THREE.PerspectiveCamera;
      const el = (fg.renderer() as THREE.WebGLRenderer | undefined)?.domElement;
      // One view offset for both: a focused node is lifted above its card; otherwise the picture is centred
      // between the UI over the top and the bottom of the canvas (0 when the caller passes no insets)
      const inset = viewInsetRef.current;
      const baseLift = el && el.clientHeight > 0 ? (inset.bottom - inset.top) / (2 * el.clientHeight) : 0;
      const liftWant = foc.id ? foc.lift : baseLift;
      if (liftWant !== 0 || liftCur !== 0) {
        // Reduced motion: the overview centre moves at once (a focused node keeps its glide)
        liftCur = reducedRef.current && !foc.id ? liftWant : liftCur + (liftWant - liftCur) * Math.min(1, dt * 0.006);
        if (Math.abs(liftCur) < 0.002 && liftWant === 0) {
          liftCur = 0;
          persp.clearViewOffset();
        } else if (el && el.clientWidth > 0 && el.clientHeight > 0) {
          // Shifting the view window down moves the picture (and the focused node) up
          persp.setViewOffset(el.clientWidth, el.clientHeight, 0, liftCur * el.clientHeight, el.clientWidth, el.clientHeight);
        }
      }

      // Smooth auto-rotate ramp. prefers-reduced-motion holds the speed at zero and does not resume;
      // so does a focused person (the chain stays side-on until the person lets go or turns the scene).
      if (reducedRef.current || foc.hold) rotTarget = 0;
      if (controls && (rotTarget !== 0 || rotCur !== 0)) {
        const next = rotCur + (rotTarget - rotCur) * Math.min(1, dt * 0.004);
        if (Math.abs(next - rotCur) > 1e-4) {
          rotCur = next;
          controls.autoRotateSpeed = rotCur;
        } else if (rotTarget === 0) {
          rotCur = 0;
          controls.autoRotateSpeed = 0;
        }
      }

      const reduced = reducedRef.current;
      const pulse = reduced ? 0 : 0.5 + 0.5 * Math.sin(now * 0.003);
      const nextOp = reduced ? 0.5 : 0.28 + 0.28 * pulse;
      if (Math.abs(res.pulseMaterial.opacity - nextOp) > 0.001) {
        res.pulseMaterial.opacity = nextOp;
        res.pulseDimMaterial.opacity = nextOp * DIM_OPACITY;
      }
      let labelBudget = LABELS_PER_FRAME;
      const hoverId = life.hoverId;

      const placementFrame = labelFrame++ % 6 === 0;
      if (placementFrame) {
        let nearestCount = 0;
        let close = 0;
        for (const v of visRef.current.values()) {
          if (!v.outer.parent) continue;
          const depth = v.node.depth ?? 1;
          if (depth < 1 || depth > 2 || hiddenRef.current.has(depth)) continue;
          const p = v.outer.position;
          const dx = p.x - camPos.x, dy = p.y - camPos.y, dz = p.z - camPos.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < LOD_CLOSE2) close++;
          // Keep just the best scores. A 2nd-handshake name has to be clearly nearer to take a slot.
          const score = depth === 2 ? d2 * RING2_LABEL_PENALTY : d2;
          if (nearestCount === NEAREST_LABELS_MAX && score >= nearestCandidates[nearestCount - 1]!.score) continue;
          let i = Math.min(nearestCount, NEAREST_LABELS_MAX - 1);
          const slot = nearestCandidates[i] ?? { id: '', score: 0 };
          nearestCount = Math.min(nearestCount + 1, NEAREST_LABELS_MAX);
          // Keep traversal order for equal scores, like a stable sort.
          while (i > 0 && score < nearestCandidates[i - 1]!.score) {
            nearestCandidates[i] = nearestCandidates[i - 1]!;
            i--;
          }
          slot.id = v.node.id;
          slot.score = score;
          nearestCandidates[i] = slot;
        }
        const next = new Set<string>();
        // Up close there is room for more names (the overlap pass below still hides any that collide)
        const limit = Math.min(NEAREST_LABELS_MAX, NEAREST_LABELS + Math.floor(close / 2));
        for (let i = 0; i < nearestCount && next.size < limit; i++) {
          const id = nearestCandidates[i]?.id;
          if (id) { next.add(id); nearSince.set(id, now); }
        }
        // A name that just dropped out of the nearest few keeps its place a little longer, so a turning
        // camera does not hand the names from person to person every few frames
        for (const id of nearestRef.current) {
          if (next.has(id) || next.size >= limit + NEAREST_HOLD_EXTRA) continue;
          if (now - (nearSince.get(id) ?? 0) < NEAREST_HOLD_MS) next.add(id);
        }
        for (const [id, at] of nearSince) if (now - at > NEAREST_HOLD_MS * 4) nearSince.delete(id);
        nearestRef.current = next;
      }

      if (labelFrame % 6 === 2) {
        const el = (fg.renderer() as THREE.WebGLRenderer).domElement;
        const ppu = ((cam as THREE.PerspectiveCamera).projectionMatrix.elements[5] ?? 1) * (el.clientHeight || 1) * 0.5;
        const ranked: { v: NodeVis; px: number }[] = [];
        for (const v of visRef.current.values()) {
          if (!v.outer.parent || v.node.isCenter || !v.node.photoUrl) continue;
          const depth = v.node.depth ?? 1;
          if (hiddenRef.current.has(depth)) continue;
          const dist = Math.max(1, v.outer.position.distanceTo(camPos));
          const px = ((5 * v.sf * ppu) / dist) * (depth === 1 ? RING1_PHOTO_BONUS : 1);
          if (px >= PHOTO_PRELOAD_PX) ranked.push({ v, px });
        }
        ranked.sort((a, b) => b.px - a.px);
        photoAllowed.clear();
        for (let i = 0; i < ranked.length; i++) {
          const { v, px } = ranked[i]!;
          if (i < PHOTO_PRELOAD_MAX && !v.realAvatar) {
            // Faces in view load first, the largest before the others
            projV.copy(v.outer.position).project(cam);
            const inView = Math.abs(projV.x) < 1.1 && Math.abs(projV.y) < 1.1 && projV.z < 1;
            res.requestPhoto(v.node.photoUrl!, v.node.id, inView ? px : 0);
          }
          // A shown photo keeps its place down to the lower size (margin); a new one needs the higher
          if (photoAllowed.size < PHOTO_MAX && px >= (v.photoWant ? PHOTO_HIDE_PX : PHOTO_SHOW_PX)) photoAllowed.add(v.node.id);
        }
      }

      dotList.length = 0;
      labels.length = 0;
      const canvas = (fg.renderer() as THREE.WebGLRenderer).domElement;
      const labelHeight = canvas.clientHeight || 1;
      // CSS pixels per world unit at distance 1 (label sizing)
      const pxPerUnit = ((cam as THREE.PerspectiveCamera).projectionMatrix.elements[5] ?? 1) * labelHeight * 0.5;
      for (const v of visRef.current.values()) {
        if (!v.outer.parent) continue;
        const p = v.outer.position;
        const dx = p.x - camPos.x, dy = p.y - camPos.y, dz = p.z - camPos.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        v.d2 = d2;
        let level = d2 < LOD_CLOSE2 ? 0 : d2 < LOD_MEDIUM2 ? 1 : d2 < LOD_FAR2 ? 2 : 3;
        // Hysteresis: going back to a coarser level needs a margin, so a node sitting on a border
        // (camera rotating / node floating) does not flip between avatar and dot every frame
        if (v.level >= 0 && level > v.level) {
          const border = v.level === 0 ? LOD_CLOSE2 : v.level === 1 ? LOD_MEDIUM2 : LOD_FAR2;
          if (d2 < border * LOD_HYSTERESIS * LOD_HYSTERESIS) level = v.level;
        }
        if (level !== v.level) applyLevel(v, level);

        if (!v.node.isCenter) {
          let want = v.realAvatar && photoAllowed.has(v.node.id);
          if (!want && v.photoWant && now - v.photoSince < PHOTO_DWELL_MS) want = true; // dwell
          if (want && !v.photoWant) v.photoSince = now;
          v.photoWant = want;
          const goal = want ? 1 : 0;
          if (v.photoShow !== goal) {
            const step = reduced ? 1 : dt / PHOTO_GROW_MS;
            v.photoShow = goal > v.photoShow ? Math.min(1, v.photoShow + step) : Math.max(0, v.photoShow - step);
            applyLevel(v, v.level);
          }
        }

        const showLabel = wantsLabel(v);
        const selected = v.node.id === selectedIdRef.current;
        if (showLabel) {
          v.unwantedAt = 0;
          v.wantedAt = now;
          if (!v.label && (selected || v.node.isCenter || labelBudget > 0)) {
            createLabel(v);
            if (!v.node.isCenter) labelBudget--;
          }
        } else if (v.label) {
          v.labelPlaced = false;
          if (v.unwantedAt === 0) v.unwantedAt = now;
          else if (now - v.unwantedAt >= LABEL_IDLE_MS) dropLabel(v);
        }
        if (v.label && (placementFrame || v.labelPlaced || v.labelShow > 0)) {
          labels.push(v);
          // The padded sprite is used for collision, while fit limits apply to the text itself.
          if (showLabel) {
            const k = v.node.isCenter || v.avatar.visible ? 1 : 0.9;
            const linePx = v.label.textHeight * k * pxPerUnit / Math.max(1, Math.sqrt(d2));
            const lo = v.node.isCenter ? LABEL_CENTER_MIN_PX : LABEL_MIN_PX;
            const hi = v.node.isCenter ? LABEL_CENTER_MAX_PX : LABEL_MAX_PX;
            const fit = linePx > hi ? hi / linePx : linePx < lo ? lo / linePx : 1;
            if (Math.abs(fit - v.labelFit) > v.labelFit * 0.03) {
              v.labelFit = fit;
              applyLevel(v, v.level);
            }
          }
        }

        // Dots keep their on-screen size in bounds: far ones a minimum, like stars; near ones a cap, so a dot
        // the camera passes close to does not balloon
        if (!v.node.isCenter && v.dot.visible) {
          const onPath = pathRef.current.set.has(v.node.id) && !v.node.isDeleted;
          const boost = onPath ? 1.4 : 1;
          const dist = Math.max(1, Math.sqrt(d2));
          const base = (level <= 1 ? DOT_NEAR * v.sf : level === 2 ? DOT_MID * v.sf : DOT_FAR) * boost;
          const min = level >= 2 ? dist * MIN_DOT_PX * (onPath ? 1.35 : 1) : 0;
          const max = (DOT_MAX_PX * Math.sqrt(v.sf) * boost * dist) / pxPerUnit;
          const size = Math.min(Math.max(base, min), max);
          if (Math.abs(size - v.dot.scale.x) > size * 0.03) v.dot.scale.set(size, size, 1);
        }
        if (!v.node.isCenter && v.avatar.visible) {
          const cap = (AVATAR_MAX_PX * Math.max(1, Math.sqrt(d2))) / pxPerUnit;
          const want = Math.min(5 * v.sf, cap);
          if (Math.abs(want - v.avatar.scale.x) > want * 0.03) {
            v.avatarCap = cap;
            applyLevel(v, v.level); // resizes the photo, its pulse ring and the label offset together
          }
        }

        // Pop-in + hover emphasis. Reduced motion skips the pop and the float.
        let s = 1;
        if (!reduced) {
          if (now < v.bornAt) s = 0.0001;
          else if (now < v.bornAt + INTRO_MS) s = Math.max(0.0001, easeOutBack((now - v.bornAt) / INTRO_MS));
        }
        v.hover += ((hoverId === v.node.id ? 1 : 0) - v.hover) * 0.22;
        // Fade out nodes right in front of the lens: the camera passes through them instead of
        // getting "stuck" behind a huge avatar (a near-zero scale also keeps them out of picking)
        let near = 1;
        if (d2 < NEAR_FADE2 && !v.node.isCenter) {
          near = THREE.MathUtils.smoothstep(Math.sqrt(d2), NEAR_HIDE, NEAR_FADE);
        }
        const finalScale = Math.max(0.0001, s * near * (1 + 0.3 * v.hover));
        if (Math.abs(finalScale - v.lastScale) > 0.0005) {
          v.inner.scale.setScalar(finalScale);
          v.lastScale = finalScale;
        }

        if (reduced) {
          if (v.inner.position.y !== 0) v.inner.position.y = 0;
        } else if (level <= 1) {
          v.inner.position.y = Math.sin(now * 0.0011 + v.phase) * BOB_AMPLITUDE;
        }
        if (!reduced && v.pulse && v.pulse.visible && v.online) {
          const body = v.node.isCenter ? MARK_SIZE : (v.dot.visible ? v.dot.scale.x : v.avatar.scale.x);
          const ps = body * (v.node.isCenter ? 1.38 : 1.9) * (1 + 0.12 * pulse);
          v.pulse.scale.set(ps, ps, 1);
        }
        if (v.dot.visible && v.outer.visible && v.lastScale > 0.001) {
          dotList.push(v);
        }
      }

      const labelWidth = canvas.clientWidth || 1;
      const labelTop = Math.max(0, insetTopRef.current);
      const labelBottom = labelHeight - Math.max(0, labelInsetRef.current);
      const constrained = constrainLabelsRef.current || labelExclusionsRef.current.length > 0;
      if (placementFrame) {
        placeLabels(cam, labelWidth, labelHeight, labelTop, labelBottom, constrained);
      }
      // Overlay bounds and collisions still apply while the camera moves and old labels fade between placement passes.
      if (constrained && labels.length > 0) {
        if (!placementFrame) cam.updateMatrixWorld();
        kept.length = 0;
        labels.sort((a, b) => labelPriority(a) - labelPriority(b) || a.d2 - b.d2);
      }
      const path = pathRef.current;
      for (const v of labels) {
        const label = v.label!;
        const protectedLabel = v.node.isCenter || v.node.id === selectedIdRef.current;
        const wantShown = v.labelPlaced ? 1 : 0;
        let box: ScreenBox | undefined;
        let clear = true;
        if (constrained && (wantShown || v.labelShow > 0.01)) {
          box = renderedBoxes[kept.length] ??= screenBox();
          const pad = v.labelSuppressed || v.labelShow === 0 ? LABEL_ENTER_PAD : 0;
          clear = v.outer.visible && v.lastScale >= 0.01
            && projectBox(label, v.lastScale, cam, labelWidth, labelHeight, box, true) > 0
            && fitsLabelArea(box, labelWidth, labelTop, labelBottom, pad)
            && !hitsBoxes(box, kept, pad);
        }
        if (!clear) {
          v.labelSuppressed = true;
          v.labelShow = 0;
        } else if (v.labelSuppressed && wantShown) {
          // The frame that clears the entry margin starts the new fade at zero.
          v.labelSuppressed = false;
          v.labelShow = reduced ? 1 : 0;
        } else if (reduced) {
          v.labelShow = wantShown;
        } else if (v.labelShow !== wantShown) {
          const step = dt / LABEL_FADE_MS;
          v.labelShow = wantShown > v.labelShow ? Math.min(1, v.labelShow + step) : Math.max(0, v.labelShow - step);
        }
        label.visible = v.labelShow > 0.01;
        if (label.visible && box) kept.push(box);
        label.material.depthTest = !protectedLabel;
        // A protected label may be shifted into view from a node outside the frustum.
        label.frustumCulled = !protectedLabel;
        const dimLabel = path.dim && !protectedLabel && !path.set.has(v.node.id);
        const op = (dimLabel ? DIM_OPACITY : 1) * v.labelShow;
        if (label.material.opacity !== op) {
          label.material.opacity = op;
          label.material.transparent = true;
        }
      }

      // All dots in one draw call, far to near so overlapping ones blend like separate sprites did
      const dots = dotsRef.current;
      if (dots) {
        const canvasH = (fg.renderer() as THREE.WebGLRenderer).domElement.height;
        dots.setScale(((cam as THREE.PerspectiveCamera).projectionMatrix.elements[5] ?? 1) * canvasH * 0.5);
        dots.setRim(readInk().care);
        dots.write(dotList);
      }

      // Links: colours when the path / rings / palette change, positions while the layout moves
      const links = linksRef.current;
      if (links) {
        if (linkPaintRef.current) paintLinks();
        if (simRef.current || linkMoveRef.current) {
          links.update();
          linkMoveRef.current = false;
        }
      }

      // Impulses: pulses along the incoming-Need paths, after the links so both read the same positions.
      // Nothing runs while there are none, the canvas is off screen or the tab is hidden.
      const imp = impulseRef.current;
      if (imp && imp.live && onScreen && !document.hidden) {
        const gl = fg.renderer() as THREE.WebGLRenderer;
        imp.setView(
          ((cam as THREE.PerspectiveCamera).projectionMatrix.elements[5] ?? 1) * gl.domElement.height * 0.5,
          gl.getPixelRatio(),
        );
        imp.update(now, dt, reduced);
        // The asker's ring swells at each launch (steady and a bit larger with reduced motion)
        // (two impulses from one asker: the larger swell wins; the ring keeps its usual breathing)
        for (let a = 0; a < imp.slots.length; a++) {
          const sl = imp.slots[a]!;
          if (!sl.used || !sl.source || sl.fade <= 0) continue;
          let swell = 0;
          let first = true;
          for (let b = 0; b < imp.slots.length; b++) {
            const o = imp.slots[b]!;
            if (!o.used || !o.source || o.fade <= 0 || o.nodes[0] !== sl.nodes[0]) continue;
            if (b < a) { first = false; break; }
            swell = Math.max(swell, (reduced ? 0.3 : 0.45 * o.launch) * o.fade);
          }
          if (!first) continue;
          const v = visRef.current.get(sl.nodes[0]!.id);
          if (!v?.pulse || !v.pulse.visible) continue;
          const body = v.dot.visible ? v.dot.scale.x : v.avatar.scale.x;
          const ps = body * 1.9 * (1 + swell) * (1 + 0.12 * pulse);
          v.pulse.scale.set(ps, ps, 1);
        }
      }

      if (labelFrame % 20 === 0) {
        const labeled: NodeVis[] = [];
        for (const v of visRef.current.values()) {
          if (v.label) labeled.push(v);
        }
        if (labeled.length > LABEL_CAP) {
          const pathNow = pathRef.current;
          const evictable = labeled.filter((v) => !v.node.isCenter && v.node.id !== selectedIdRef.current
            && !(pathNow.set.has(v.node.id) && !v.node.isDeleted));
          evictable.sort((a, b) => {
            const au = a.unwantedAt > 0 ? a.unwantedAt : Number.POSITIVE_INFINITY;
            const bu = b.unwantedAt > 0 ? b.unwantedAt : Number.POSITIVE_INFINITY;
            if (au !== bu) return au - bu;
            return a.wantedAt - b.wantedAt;
          });
          let extra = labeled.length - LABEL_CAP;
          for (const v of evictable) {
            if (extra <= 0) break;
            dropLabel(v);
            extra--;
          }
        }
      }

      res.pumpPhotos((nodeId, tex, url) => {
        const v = visRef.current.get(nodeId);
        if (!v || v.node.isCenter || v.node.photoUrl !== url) return;
        v.avatar.material = res.photoMaterial(url, !!v.node.isDeleted, tex);
        v.avatar.userData.matBase = v.avatar.material;
        v.avatar.userData.matDim = null;
        v.avatar.userData.photoUrl = url;
        v.realAvatar = true;
        paintNode(v);
        if (v.level >= 0) applyLevel(v, v.level);
        wake();
      }, PHOTOS_PER_FRAME);
    };
    raf = requestAnimationFrame(frame);

    // What can change the picture from outside React. The hover search behind a tap runs inside the library's loop,
    // so a press starts it before the release reads what is under the finger.
    const onWake = () => wake();
    wakeRef.current = onWake;
    res.onChange(onWake);
    const canvasBox = renderer.domElement.parentElement ?? renderer.domElement;
    const inputs = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'touchstart', 'touchmove', 'touchend', 'keydown'];
    for (const name of inputs) canvasBox.addEventListener(name, onWake, { capture: true, passive: true });
    // Back from another tab or app: the browser may have dropped the drawn picture
    const returns = ['visibilitychange', 'resume'];
    for (const name of returns) document.addEventListener(name, onWake);
    window.addEventListener('pageshow', onWake);
    window.addEventListener('focus', onWake);
    renderer.domElement.addEventListener('webglcontextrestored', onWake);

    // --- Camera intro: fly in while the graph blooms. A restored view and reduced motion skip the fly. ---
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const { view: restored, resumeRotationOnRestore } = initialViewRef.current;
    if (restored) {
      life.userTouched = true;
      if (!resumeRotationOnRestore) rotTarget = 0;
      rotCur = 0;
      if (controls) controls.autoRotateSpeed = 0;
      fg.cameraPosition(restored.position, restored.target);
      const persp = fg.camera() as THREE.PerspectiveCamera;
      if (restored.zoom != null && Number.isFinite(restored.zoom) && restored.zoom > 0) {
        persp.zoom = restored.zoom;
        persp.updateProjectionMatrix();
      }
      flyRef.current.active = false;
      viewFlyRef.current.active = false;
    } else if (reducedRef.current) {
      if (controls) controls.autoRotate = false;
      // Again while the layout spreads out: the first fit can meet it still small and would stay too close until it stops
      for (const at of [350, 1000, 2600]) {
        timers.push(setTimeout(() => { if (!life.userTouched) fitCameraRef.current(0); }, at));
      }
    } else {
      timers.push(setTimeout(() => { if (!life.userTouched && !paused) fitCameraRef.current(1800, true); }, 350));
      timers.push(setTimeout(() => { if (!life.userTouched && !paused) fitCameraRef.current(1500); }, 2600));
    }

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(lookAgain);
      wakeRef.current = () => undefined;
      res.onChange(null);
      for (const name of inputs) canvasBox.removeEventListener(name, onWake, { capture: true });
      for (const name of returns) document.removeEventListener(name, onWake);
      window.removeEventListener('pageshow', onWake);
      window.removeEventListener('focus', onWake);
      renderer.domElement.removeEventListener('webglcontextrestored', onWake);
      timers.forEach(clearTimeout);
      if (resumeTimer) clearTimeout(resumeTimer);
      reduceMq.removeEventListener('change', onReduce);
      setMotionPausedRef.current = null;
      dprMq.removeEventListener('change', onDpr);
      resizeObserver.disconnect();
      sceneFxRef.current.stars = null;
      sceneFxRef.current.glow = null;
      screenObserver?.disconnect();
      scene.remove(linkLayer.group, dotLayer.points, impulseLayer.points);
      linkLayer.dispose();
      dotLayer.dispose();
      impulseLayer.dispose();
      if (linksRef.current === linkLayer) linksRef.current = null;
      if (dotsRef.current === dotLayer) dotsRef.current = null;
      if (impulseRef.current === impulseLayer) impulseRef.current = null;
      if (controls) {
        controls.removeEventListener('start', onStart);
        controls.removeEventListener('end', onEnd);
      }
      // Leaving while the layout still moves: keep where everyone is now, so the next visit starts here
      // and only finishes settling (the engine-stop save never comes for this graph)
      const owner = ownerRef.current;
      if (owner && simRef.current) {
        writeLayout(owner, nodeMapRef.current.values());
        setLayoutSettled(owner, false);
      }
      // Deferred teardown (see StrictMode note above). Use `fg` from the closure: by the time
      // this runs React has already cleared fgRef.current.
      life.disposeTimer = setTimeout(() => {
        life.disposeTimer = null;
        try { fg.pauseAnimation(); } catch { /* noop */ }
        try { fg.controls()?.dispose(); } catch { /* noop */ }
        // three-render-objects has no destructor: release the WebGL context ourselves.
        try {
          const r = fg.renderer();
          r.setAnimationLoop(null);
          r.dispose();
          r.forceContextLoss();
        } catch { /* noop */ }
        for (const v of visRef.current.values()) disposeLabel(v.label);
        res.dispose();
        visRef.current.clear();
      }, 0);
    };
    // Mount-only: everything else is read through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ----- In-place updates: no rebuild, no layout restart ----- */

  useEffect(() => {
    setMotionPausedRef.current?.(motionPaused);
  }, [motionPaused]);

  // connectionCount / lastSeen change on every refetch
  useEffect(() => {
    for (const n of nodes) {
      const sim = nodeMapRef.current.get(n.id);
      if (!sim) continue;
      sim.connectionCount = n.connectionCount;
      sim.lastSeen = n.lastSeen;
      const v = visRef.current.get(n.id);
      if (!v) continue;
      const sf = n.isCenter ? 1 : sizeFromConnections(n.connectionCount ?? 0);
      const online = isOnline(n.lastSeen);
      if (Math.abs(sf - v.sf) > 0.01 || online !== v.online) {
        v.sf = sf;
        v.online = online;
        if (v.level >= 0) applyLevel(v, v.level);
      }
    }
  }, [nodes, applyLevel]);

  // Both batches follow the simulation's node objects. Only tree edges enter graphData.
  useEffect(() => {
    const nodesById = nodeMapRef.current;
    const links: LinkEnds[] = [];
    const append = (edge: GraphEdge, extra: boolean) => {
      const a = nodesById.get(edge.source);
      const b = nodesById.get(edge.target);
      if (a && b) links.push({ a, b, extra, key: `${a.id}\0${b.id}` });
    };
    for (const edge of edges) append(edge, false);
    for (const edge of extraLinks ?? []) append(edge, true);
    linksRef.current?.setLinks(links);
    impulseRef.current?.setLinks(links);
    linkPaintRef.current = true;
  }, [graphData, edges, extraLinks]);

  // Structural changes that need new objects (name / photo / deleted). Theme does not rebuild the scene.
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const refresh = needsRefreshRef.current;
    needsRefreshRef.current = false;
    if (refresh) {
      for (const v of visRef.current.values()) disposeLabel(v.label);
      visRef.current.clear();
      res.resetMaterials();
      try { fg.refresh(); } catch { /* noop */ }
    }
  }, [graphData, res]);

  // Far rings (4th to 6th handshake) as an anonymous dust around the ball: no nodes, no links, no names.
  // Dots stand for a rounded count and are scattered at random, so they say "how many", never "who" or "via whom".
  const farKey = (farRings ?? []).join(',');
  useEffect(() => {
    const fg = fgRef.current;
    const scene = fg?.scene?.() as THREE.Scene | undefined;
    if (!scene) return;
    const old = scene.getObjectByName('so-far');
    if (old) {
      scene.remove(old);
      ((old as THREE.Points).geometry as THREE.BufferGeometry).dispose();
      ((old as THREE.Points).material as THREE.Material).dispose();
    }
    const counts = (farRings ?? []).map((n) => Math.max(0, Math.round(n)));
    const want = counts.reduce((sum, n) => sum + n, 0);
    if (want === 0) return;
    // One dot is one person only for a small network; a big one is drawn at a fixed density
    const scale = Math.min(1, FAR_DOTS_MAX / want);
    const outer = ballOuter(sizeRef.current);
    const positions: number[] = [];
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    counts.forEach((n, i) => {
      const dots = Math.max(n > 0 ? 3 : 0, Math.round(n * scale));
      const inner = outer * (1.25 + i * 0.45);
      const thick = outer * 0.4;
      for (let k = 0; k < dots; k++) {
        const z = rand() * 2 - 1;
        const a = rand() * Math.PI * 2;
        const r = inner + rand() * thick;
        const ring = Math.sqrt(1 - z * z);
        positions.push(Math.cos(a) * ring * r, z * r, Math.sin(a) * ring * r);
      }
    });
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    const parsed = parseColor(colorsRef.current.node3);
    const mat = new THREE.PointsMaterial({
      color: parsed.color,
      opacity: 0.55,
      transparent: true,
      size: 2.2,
      sizeAttenuation: true,
      depthWrite: false,
      map: res.discTexture,
      alphaTest: 0.3,
    });
    const dust = new THREE.Points(geom, mat);
    dust.name = 'so-far';
    dust.raycast = noRaycast;
    dust.frustumCulled = false;
    scene.add(dust);
    return () => {
      scene.remove(dust);
      geom.dispose();
      mat.dispose();
    };
    // sizeRef follows graphData; farKey covers the counts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [farKey, graphData, res]);

  // Palette, then path: repaint dots and labels. Link accessors read pathRef.
  useEffect(() => {
    res.setColors(colors);
    const stars = sceneFxRef.current.stars;
    if (stars) {
      const parsed = parseColor(colors.star);
      const mat = stars.material as THREE.PointsMaterial;
      mat.color.set(parsed.color);
      mat.opacity = parsed.opacity;
      mat.transparent = true;
    }
    const wash = sceneFxRef.current.glow;
    if (wash) wash.material = res.sceneGlowMaterial(colors.scene);
    // The far-ring dust is built with the palette of its time: a theme switch recolours it in place
    const dust = (fgRef.current?.scene?.() as THREE.Scene | undefined)?.getObjectByName('so-far') as THREE.Points | undefined;
    if (dust) (dust.material as THREE.PointsMaterial).color.set(parseColor(colors.node3).color);
    for (const v of visRef.current.values()) {
      paintNode(v);
      restyleLabel(v);
      if (v.level >= 0) applyLevel(v, v.level);
    }
    linkPaintRef.current = true;
    const fg = fgRef.current;
    if (!fg) return;
    try { fg.renderer().render(fg.scene(), fg.camera()); } catch { /* noop */ }
  }, [colors, pathState, paintNode, restyleLabel, applyLevel, res]);

  const hiddenBootRef = useRef(true);
  useEffect(() => {
    if (hiddenBootRef.current) {
      hiddenBootRef.current = false;
      return;
    }
    linkPaintRef.current = true;
  }, [hiddenKey]);

  // Hand the impulses to the layer. One that is not on the highlighted path (a person is selected) runs dimmed.
  useEffect(() => {
    const layer = impulseRef.current;
    if (!layer) return;
    const map = nodeMapRef.current;
    const items: ImpulseInput[] = [];
    for (const it of impulseState.items) {
      const nodes: SimNode[] = [];
      for (const id of it.ids) {
        const node = map.get(id);
        if (node) nodes.push(node);
      }
      if (nodes.length < 2) continue;
      let onHighlight = true;
      for (let i = 1; i < it.ids.length && onHighlight; i++) onHighlight = pathState.links.has(`${it.ids[i - 1]}\0${it.ids[i]}`);
      items.push({ id: it.id, nodes, dimmed: pathState.dim && !onHighlight, source: it.source });
    }
    layer.set(items);
    // Askers get their ring (applyLevel reads sourceIdsRef); refresh the ones that gained or lost it
    const prev = sourceIdsRef.current;
    const next = new Set<string>();
    for (const it of items) if (it.source) next.add(it.nodes[0]!.id);
    sourceIdsRef.current = next;
    for (const id of [...prev, ...next]) {
      if (prev.has(id) === next.has(id)) continue;
      const v = visRef.current.get(id);
      if (v && v.level >= 0) applyLevel(v, v.level);
    }
  }, [impulseState, pathState, graphData, applyLevel]);

  useEffect(() => {
    res.setLogo(logoUrl || '/logo.png');
  }, [logoUrl, res]);

  // Ring 1 is fetched as soon as the data arrives. Rings 2–3 stay on the distance path in the frame loop.
  useEffect(() => {
    if (hiddenRef.current.has(1)) return;
    for (const n of graphData.nodes) {
      const depth = n.depth ?? (n.isCenter ? 0 : 1);
      if (depth !== 1 || n.isCenter || !n.photoUrl) continue;
      res.requestPhoto(n.photoUrl, n.id);
    }
  }, [signature, hiddenKey, graphData, res]);

  /* ----- Interaction ----- */

  const handleNodeClick = useCallback((node: SimNode) => {
    if (!node?.id) return;
    // Bring the tapped node to the middle of the view: the camera keeps its viewing direction and
    // distance band, and the orbit now turns around that node. "To me" and Fit glide back to the center.
    const fg = fgRef.current;
    const { x, y, z } = node;
    // With a controlled focus the screen answers the tap through `focusId`, which flies the camera
    if (!focusControlledRef.current && fg && typeof x === 'number' && typeof y === 'number' && typeof z === 'number') {
      lifeRef.current.userTouched = true;
      const target = new THREE.Vector3(x, y, z);
      const cam = fg.camera() as THREE.Camera;
      const dir = cam.position.clone().sub(lookAt());
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      const dist = THREE.MathUtils.clamp(dir.length() * 0.7, 70, 180);
      flyPose(target.clone().add(dir.normalize().multiplyScalar(dist)), target, 800);
    }
    // onNodeTap must not pause. The pause stays only for the legacy navigation callback.
    onNodeTapRef.current?.(node);
    if (!onNodeClickRef.current) return;
    try { fgRef.current?.pauseAnimation(); } catch { /* noop */ }
    onNodeClickRef.current(String(node.id));
  }, [flyPose, lookAt]);

  // Controlled focus: fly close to the node (keeping the viewing direction), or back to the pose before it
  useEffect(() => {
    if (!focusControlled) return;
    const f = focusRef.current;
    const next = focusId ?? null;
    if (next === f.id) return;
    const prev = f.id;
    f.id = next;
    // No cleanup that cancels retries: under StrictMode the re-run sees the same id and returns early,
    // and a stale retry stops by itself once the focus has changed.
    if (next) {
      lifeRef.current.userTouched = true; // the intro fit must not take the camera away
      // The node may still be without a position right after mount: retry a few times
      const go = (tries: number) => {
        const fg = fgRef.current;
        const node = nodeMapRef.current.get(next);
        if (focusRef.current.id !== next) return;
        if (!fg || !node || typeof node.x !== 'number') {
          if (tries > 0) setTimeout(() => go(tries - 1), 250);
          return;
        }
        const cam = fg.camera() as THREE.PerspectiveCamera;
        if (!prev && !f.before) {
          const look = lookAt();
          f.before = {
            position: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
            target: { x: look.x, y: look.y, z: look.z },
          };
        }
        // Frame the chain from me to the person, not the person alone: the screen passes it as the
        // highlighted path. Without one (or a stale one) the chain is me and the person.
        const order = highlightOrderRef.current;
        let ids = order.length > 1 && order[order.length - 1] === next ? [...order] : [];
        if (ids.length === 0) {
          const me = graphDataRef.current.nodes.find((n) => n.isCenter);
          ids = me && me.id !== next ? [String(me.id), next] : [next];
        }
        f.frame = ids;
        const points = chainPoints(ids, nodeMapRef.current);
        const center = chainCenter(points);
        let radius = FOCUS_MIN_RADIUS;
        for (const p of points) radius = Math.max(radius, p.distanceTo(center));
        // Look across the chain so that nobody in it hides behind another (the centre tile needs the most
        // room), from near the side the camera is on now
        const clear = ids
          .filter((id) => { const n = nodeMapRef.current.get(id); return n && typeof n.x === 'number'; })
          .map((id) => (nodeMapRef.current.get(id)?.isCenter ? MARK_SIZE * 0.75 : 3.5));
        const dir = chainView(points, clear, cam.position.clone().sub(center));
        // Distance that fits the chain and its names into the part of the screen left free: the bottom card
        // takes about 2.6 times the lift of the height, and a phone is much narrower than it is tall
        const el = (fg.renderer() as THREE.WebGLRenderer | undefined)?.domElement;
        const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : cam.aspect || 1;
        const tanHalf = Math.tan(THREE.MathUtils.degToRad((cam.fov || 50) / 2));
        const usable = THREE.MathUtils.clamp(1 - 2.6 * focusRef.current.lift, 0.35, 1);
        const half = Math.min(Math.atan(tanHalf * usable), Math.atan(tanHalf * aspect * 0.92));
        const dist = THREE.MathUtils.clamp((radius + FOCUS_PAD) / Math.sin(half), FOCUS_MIN_DIST, FOCUS_MAX_DIST);
        flyPose(center.clone().add(dir.multiplyScalar(dist)), center, FOCUS_FLY_MS);
        // Hold still while focused: the auto-rotation would swing the chain end-on
        f.hold = true;
        f.kick = 0;
      };
      go(12);
    } else if (prev) {
      // Back to the overview around me, at the usual rotation speed
      const b = f.before;
      f.before = null;
      f.frame = [];
      f.hold = false;
      f.kick = AUTO_ROTATE_SPEED;
      if (b) {
        flyPose(
          new THREE.Vector3(b.position.x, b.position.y, b.position.z),
          new THREE.Vector3(b.target.x, b.target.y, b.target.z),
          FOCUS_FLY_MS,
        );
      } else {
        fitCameraRef.current(FOCUS_FLY_MS);
      }
    }
  }, [focusControlled, focusId, flyPose, lookAt]);

  // Two taps on empty space zoom in around what the camera looks at (pinch and the wheel still work)
  const lastBgTap = useRef(0);
  const zoomByRef = useRef<(factor: number) => void>(() => undefined);
  const handleBackgroundClick = useCallback(() => {
    const now = performance.now();
    if (now - lastBgTap.current < DOUBLE_TAP_MS) {
      lastBgTap.current = 0;
      zoomByRef.current(DOUBLE_TAP_ZOOM);
      return;
    }
    lastBgTap.current = now;
  }, []);

  const handleNodeHover = useCallback((node: { id?: string | number } | null) => {
    wakeRef.current();
    lifeRef.current.hoverId = node?.id != null ? String(node.id) : null;
  }, []);

  const nodeVisible = useCallback((node: SimNode) => {
    if (node.isCenter) return true;
    const depth = node.depth ?? depthRef.current.get(node.id) ?? 1;
    if (depth <= 0) return true;
    return !hiddenRef.current.has(depth);
  }, [hiddenKey]);

  const [canHover] = useState(() => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(hover: hover)').matches);
  const nodeLabel = useCallback(
    (node: { name?: string; connectionCount?: number; lastSeen?: string | Date | null }) => {
      const card = overlayColors(themeRef.current);
      const name = escapeHtml(String(node.name ?? '').trim() || '·');
      const count = Number(node.connectionCount ?? 0) || 0;
      const online = isOnline(node.lastSeen);
      return `<div style="padding:10px 12px;border-radius:16px;background:${card.surface};color:${card.ink};font-family:Manrope,sans-serif;font-size:13px;line-height:1.35;font-weight:700;box-shadow:0 10px 28px rgba(11,21,19,.28);border:1px solid ${card.line};pointer-events:none;min-width:112px">
        <div style="font-weight:800;letter-spacing:-.02em">${name}</div>
        <div style="margin-top:2px;font-weight:600;font-size:12px;color:${card.muted}">${count}${online ? ` · <span style="color:${card.care}">online</span>` : ''}</div>
      </div>`;
    },
    [],
  );

  // Focus the camera on the center node ("me") keeping the current viewing direction
  const focusOnMe = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    lifeRef.current.userTouched = true;
    // Keep the viewing direction (relative to whatever the camera looks at now).
    const dir = (fg.camera() as THREE.Camera).position.clone().sub(lookAt());
    if (dir.lengthSq() < 1) dir.set(0, 0, 1);
    flyTo(dir, 85, 900);
  }, [flyTo, lookAt]);

  const fitAll = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    let placed = false;
    for (const n of nodeMapRef.current.values()) {
      const x = n.x;
      const y = n.y;
      const z = n.z;
      if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') continue;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x !== 0 || y !== 0 || z !== 0) { placed = true; break; }
    }
    if (!placed) return;
    lifeRef.current.userTouched = true;
    flyRef.current.active = false;
    viewFlyRef.current.active = false;
    fitCameraRef.current(reducedRef.current ? 0 : 1000);
  }, []);

  const zoomBy = useCallback((factor: number) => {
    const fg = fgRef.current;
    if (!fg) return;
    lifeRef.current.userTouched = true;
    const cam = fg.camera() as THREE.Camera;
    const controls = fg.controls() as { minDistance?: number; maxDistance?: number } | undefined;
    const min = controls?.minDistance ?? 30;
    const max = controls?.maxDistance && controls.maxDistance > min ? controls.maxDistance : 1600;
    const look = lookAt();
    if (look.lengthSq() > 1) {
      // Zoom around the focused node, not back toward the center.
      const offset = cam.position.clone().sub(look);
      const dist = THREE.MathUtils.clamp(Math.max(1, offset.length()) * factor, min, max);
      flyPose(look.clone().add(offset.normalize().multiplyScalar(dist)), look, 280);
      return;
    }
    const dist = Math.max(1, cam.position.length());
    flyTo(cam.position, THREE.MathUtils.clamp(dist * factor, min, max), 280);
  }, [flyTo, flyPose, lookAt]);

  zoomByRef.current = zoomBy;

  useImperativeHandle(ref, () => ({
    zoomIn: () => zoomBy(0.8),
    zoomOut: () => zoomBy(1.2),
    fit: () => fitAll(),
    focusOnMe: () => focusOnMe(),
    getView: () => {
      const fg = fgRef.current;
      if (!fg) return null;
      // While a person is focused, hand out the pose from before the focus: a screen that saves the view
      // and remounts later (Person page, then Back) must come back to the overview, not orbit that person
      const before = focusRef.current.id ? focusRef.current.before : null;
      if (before) return { position: { ...before.position }, target: { ...before.target } };
      const cam = fg.camera() as THREE.PerspectiveCamera | undefined;
      if (!cam) return null;
      const controls = fg.controls() as { target?: THREE.Vector3 } | undefined;
      const t = controls?.target;
      return {
        position: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
        target: { x: t?.x ?? 0, y: t?.y ?? 0, z: t?.z ?? 0 },
        zoom: cam.zoom,
      };
    },
    setView: (view, options) => {
      const fg = fgRef.current;
      if (!fg || !view?.position || !view?.target) return;
      const nums = [view.position.x, view.position.y, view.position.z, view.target.x, view.target.y, view.target.z];
      if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return;
      lifeRef.current.userTouched = true;
      wakeRef.current();
      flyRef.current.active = false;
      const cam = fg.camera() as THREE.PerspectiveCamera;
      const controls = fg.controls() as { target?: THREE.Vector3 } | undefined;
      const zoom = view.zoom != null && Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : cam.zoom;
      if (!options?.animate || reducedRef.current) {
        viewFlyRef.current.active = false;
        fg.cameraPosition(view.position, view.target);
        if (Math.abs(cam.zoom - zoom) > 1e-4) {
          cam.zoom = zoom;
          cam.updateProjectionMatrix();
        }
        return;
      }
      const f = viewFlyRef.current;
      f.p0.copy(cam.position);
      if (controls?.target) f.l0.copy(controls.target);
      else f.l0.set(0, 0, 0);
      f.p1.set(view.position.x, view.position.y, view.position.z);
      f.l1.set(view.target.x, view.target.y, view.target.z);
      f.z0 = cam.zoom || 1;
      f.z1 = zoom || 1;
      f.t0 = performance.now();
      f.dur = 700;
      f.active = true;
    },
  }), [zoomBy, fitAll, focusOnMe]);

  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts?.load) return;
    let cancel = false;
    Promise.all([fonts.load('700 64px Manrope'), fonts.load('800 64px Manrope')]).then(() => {
      if (cancel) return;
      for (const v of visRef.current.values()) restyleLabel(v);
      wakeRef.current();
    }).catch(() => { /* font stays on the fallback */ });
    return () => { cancel = true; };
  }, [restyleLabel]);

  // Every commit may have changed what is drawn: the data, the palette, the selection, the size, the insets
  useEffect(() => {
    wakeRef.current();
  });

  const btnStyle = {
    position: 'absolute' as const,
    right: 16,
    zIndex: 10,
    width: 40,
    height: 40,
    borderRadius: 12,
    border: '1px solid rgba(231,238,235,0.14)',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(19,36,32,0.78)',
    color: colors.node1,
    boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
    padding: 0,
  };

  const rendererConfig = useMemo(
    () => ({
      antialias: (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1) < 2,
      powerPreference: 'high-performance' as const,
    }),
    [],
  );

  return (
    <div style={{ position: 'relative', width: width || '100%', height: height || '100%', background: colors.scene }}>
      {showControls && (
        <>
          <button
            onClick={focusOnMe}
            title="Focus on me"
            aria-label="Focus on me"
            style={{ ...btnStyle, bottom: 16 }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <line x1="12" y1="2" x2="12" y2="6" />
              <line x1="12" y1="18" x2="12" y2="22" />
              <line x1="2" y1="12" x2="6" y2="12" />
              <line x1="18" y1="12" x2="22" y2="12" />
            </svg>
          </button>
          <button
            onClick={fitAll}
            title="Show whole network"
            aria-label="Show whole network"
            style={{ ...btnStyle, bottom: 64 }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 9V4h5" />
              <path d="M20 9V4h-5" />
              <path d="M4 15v5h5" />
              <path d="M20 15v5h-5" />
            </svg>
          </button>
        </>
      )}
      <ForceGraph3D
        ref={fgRef}
        graphData={graphData}
        width={width}
        height={height}
        controlType="orbit"
        rendererConfig={rendererConfig}
        backgroundColor={colors.scene}
        nodeThreeObject={nodeThreeObject}
        nodeThreeObjectExtend={false}
        nodeVisibility={nodeVisible}
        // A touch screen has no hover: the hint would stay after a tap and cover the graph (a tap opens the person)
        nodeLabel={canHover ? nodeLabel : NO_HINT}
        // Links are drawn by LinkLayer (one draw call); the library only uses them for the layout
        linkVisibility={false}
        onNodeClick={handleNodeClick}
        onBackgroundClick={handleBackgroundClick}
        onNodeHover={handleNodeHover}
        onEngineTick={() => { simRef.current = true; }}
        onEngineStop={() => {
          simRef.current = false;
          linkMoveRef.current = true;
          const owner = ownerRef.current;
          if (owner) {
            writeLayout(owner, nodeMapRef.current.values());
            setLayoutSettled(owner, true);
          }
          for (const n of nodeMapRef.current.values()) {
            if (n.isCenter) continue;
            n.fx = undefined;
            n.fy = undefined;
            n.fz = undefined;
          }
          if (lifeRef.current.userTouched || initialViewRef.current.view) return;
          fitCameraRef.current(reducedRef.current ? 0 : 1400);
        }}
        enableNodeDrag={false}
        warmupTicks={0}
        cooldownTicks={holdLayout ? 0 : Infinity}
        cooldownTime={7000}
        d3AlphaDecay={0.014}
        d3VelocityDecay={0.4}
        showNavInfo={false}
      />
    </div>
  );
}));

/* ---------- Shared GPU resources ---------- */

/** Care tile. The brand mark is the real logo, tinted, not a redraw. */
function paintTile(
  ctx: CanvasRenderingContext2D,
  size: number,
  fill: string,
  ink: string,
  logo: HTMLImageElement | null,
) {
  const r = size * 0.29;
  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.arcTo(size, 0, size, size, r);
  ctx.arcTo(size, size, 0, size, r);
  ctx.arcTo(0, size, 0, 0, r);
  ctx.arcTo(0, 0, size, 0, r);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (!logo || !logo.naturalWidth) return;
  const stamp = document.createElement('canvas');
  stamp.width = size;
  stamp.height = size;
  const sctx = stamp.getContext('2d');
  if (!sctx) return;
  const boxW = size * 0.68;
  const boxH = boxW * 0.71;
  sctx.drawImage(logo, (size - boxW) / 2, (size - boxH) / 2, boxW, boxH);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = ink;
  sctx.fillRect(0, 0, size, size);
  ctx.drawImage(stamp, 0, 0);
}

/*
 * Centre wash: a camera-facing quad whose radial gradient is computed per pixel and dithered.
 * It used to be a 256px canvas texture: a very dark, low-alpha 8-bit gradient (premultiplied in the
 * canvas) stretched over most of the screen, which showed as visible rings ("staircase") and blocks.
 * Colours are sRGB and written as-is: the default framebuffer holds sRGB values (no colorspace chunk).
 */
const WASH_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  // Billboard like THREE.Sprite: keep the centre in view space, offset the corners by the world scale
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 scale = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
  mv.xy += position.xy * scale;
  gl_Position = projectionMatrix * mv;
}
`;

const WASH_FRAGMENT = /* glsl */ `
uniform vec3 uWash;
uniform vec3 uWashEdge;
varying vec2 vUv;

// Two-circle radial gradient as in canvas createRadialGradient (canvas units, y down)
const vec2 C0 = vec2(0.5, 0.42);
const float R0 = 0.04;
const vec2 C1 = vec2(0.5, 0.46);
const float R1 = 0.5;

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec2 p = vec2(vUv.x, 1.0 - vUv.y);
  vec2 d = C1 - C0;
  float dr = R1 - R0;
  vec2 q = p - C0;
  float a = dot(d, d) - dr * dr;
  float b = dot(q, d) + R0 * dr;
  float c = dot(q, q) - R0 * R0;
  float disc = max(b * b - a * c, 0.0);
  float t = clamp((b - sqrt(disc)) / a, 0.0, 1.0);

  // Stops (premultiplied): wash at 0.85, washEdge at 0.28 (t = 0.62), transparent at 1
  vec4 s0 = vec4(uWash * 0.85, 0.85);
  vec4 s1 = vec4(uWashEdge * 0.28, 0.28);
  vec4 col = t < 0.62 ? mix(s0, s1, t / 0.62) : mix(s1, vec4(0.0), (t - 0.62) / 0.38);
  if (col.a <= 0.0) discard;

  // Triangular dither of about +-1 LSB breaks the 8-bit steps of such a dark gradient
  vec2 fc = gl_FragCoord.xy;
  float n = ign(fc) + ign(fc + vec2(47.0, 17.0)) - 1.0;
  col.rgb += n / 255.0;
  gl_FragColor = col;
}
`;

function createResources() {
  const textures: THREE.Texture[] = [];
  const track = <T extends THREE.Texture>(t: T): T => { textures.push(t); return t; };

  const makeCanvasTexture = (size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    draw(canvas.getContext('2d')!, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    return track(tex);
  };

  // White disc / ring, tinted per material
  const discTexture = makeCanvasTexture(64, (ctx, s) => {
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s / 2 - 1, 0, Math.PI * 2);
    ctx.fill();
  });
  const ringTexture = makeCanvasTexture(128, (ctx, s) => {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = s * 0.07;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s * 0.45, 0, Math.PI * 2);
    ctx.stroke();
  });

  const materials = new Map<string, THREE.SpriteMaterial>();
  /** Told when a photo or the logo has arrived: they load outside the frame loop */
  let changed: (() => void) | null = null;
  const avatars = createAvatarClient(() => changed?.());
  let disposed = false;
  let colors: GraphColors = { ...resolveColors(null) };
  let markKey = '';
  let markTex: THREE.CanvasTexture | null = null;
  const markCanvas = document.createElement('canvas');
  markCanvas.width = 256;
  markCanvas.height = 256;
  let logoImg: HTMLImageElement | null = null;
  let logoUrl = '';
  let logoState: 'idle' | 'loading' | 'ok' | 'fail' = 'idle';

  const cached = (key: string, make: () => THREE.SpriteMaterial) => {
    let m = materials.get(key);
    if (!m) { m = make(); materials.set(key, m); }
    return m;
  };

  const pulseMaterial = new THREE.SpriteMaterial({
    map: ringTexture, color: parseColor(colors.care).color, transparent: true, opacity: 0.5, depthWrite: false,
  });
  const pulseDimMaterial = pulseMaterial.clone();
  const rimMaterial = new THREE.SpriteMaterial({
    map: ringTexture, color: parseColor(colors.care).color, transparent: true, opacity: 0.95, depthWrite: false,
  });
  const rimDimMaterial = rimMaterial.clone();
  rimDimMaterial.opacity = 0.95 * DIM_OPACITY;

  // Impulse pulses: one material, tinted from the palette (care for the glow, a lighter care for the core)
  const impulseMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uScale: { value: 1 },
      uPx: { value: 1 },
      uCore: { value: new THREE.Color() },
      uGlow: { value: new THREE.Color() },
    },
    vertexShader: IMPULSE_VERTEX,
    fragmentShader: IMPULSE_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const tintImpulse = (care: string) => {
    const hex = parseColor(care).color;
    (impulseMaterial.uniforms.uGlow!.value as THREE.Color).setHex(hex);
    (impulseMaterial.uniforms.uCore!.value as THREE.Color).setHex(hex).lerp(tmpColor.setHex(0xffffff), 0.7);
  };
  tintImpulse(colors.care);

  // Centre wash: one quad and one shader material (premultiplied output over the scene colour)
  const washGeometry = new THREE.PlaneGeometry(1, 1);
  const washMaterial = new THREE.ShaderMaterial({
    vertexShader: WASH_VERTEX,
    fragmentShader: WASH_FRAGMENT,
    uniforms: { uWash: { value: new THREE.Color() }, uWashEdge: { value: new THREE.Color() } },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });

  // Uniforms are sRGB numbers used as is (the shader writes them straight to the screen, like the old constants)
  const tintWash = () => {
    (washMaterial.uniforms.uWash!.value as THREE.Color).setHex(parseColor(colors.wash).color, THREE.LinearSRGBColorSpace);
    (washMaterial.uniforms.uWashEdge!.value as THREE.Color).setHex(parseColor(colors.washEdge).color, THREE.LinearSRGBColorSpace);
  };
  tintWash();

  const logoToken = () => (logoState === 'ok' && logoImg ? logoUrl : '');
  const markKeyNow = () => `${colors.careBright}|${colors.careOn}|${logoToken()}`;
  const redrawMark = () => {
    const ctx = markCanvas.getContext('2d');
    if (!ctx) return;
    paintTile(ctx, 256, colors.careBright, colors.careOn, logoState === 'ok' ? logoImg : null);
    if (!markTex) {
      markTex = new THREE.CanvasTexture(markCanvas);
      markTex.colorSpace = THREE.SRGBColorSpace;
      markTex.generateMipmaps = false;
      markTex.minFilter = THREE.LinearFilter;
      track(markTex);
    }
    markTex.needsUpdate = true;
    markKey = markKeyNow();
  };
  const markMap = () => {
    if (markTex && markKey === markKeyNow()) return markTex;
    redrawMark();
    return markTex!;
  };

  // Tap / hover target that never renders (the dot itself is drawn by DotLayer)
  const hitMaterial = new THREE.SpriteMaterial({ visible: false });

  const api = {
    discTexture,
    hitMaterial,
    pulseMaterial,
    pulseDimMaterial,
    rimMaterial,
    rimDimMaterial,
    impulseMaterial,

    onChange(listener: (() => void) | null) {
      changed = listener;
    },
    setColors(next: GraphColors) {
      colors = next;
      tintImpulse(next.care);
      tintWash();
      const care = parseColor(next.care).color;
      pulseMaterial.color.set(care);
      pulseDimMaterial.color.set(care);
      rimMaterial.color.set(care);
      rimDimMaterial.color.set(care);
    },
    setLogo(url: string) {
      const next = url || '/logo.png';
      if (logoUrl === next && logoState !== 'idle') return;
      logoUrl = next;
      logoState = 'loading';
      logoImg = null;
      const img = new Image();
      img.onload = () => {
        if (disposed || logoUrl !== next) return;
        logoImg = img;
        logoState = 'ok';
        redrawMark();
        changed?.();
      };
      img.onerror = () => {
        if (logoUrl !== next) return;
        logoImg = null;
        logoState = 'fail';
        redrawMark();
        changed?.();
      };
      img.src = next;
    },
    dotMaterial(color: number, opacity: number) {
      const op = opacity.toFixed(3);
      return cached(`dot:${color}:${op}`, () => new THREE.SpriteMaterial({
        map: discTexture, color, transparent: true, opacity, depthWrite: false,
      }));
    },
    markMaterial(dim: boolean) {
      const map = markMap();
      // Writes depth inside the tile only (alphaTest): names and dots behind "me" no longer show through it
      return cached(`mark:${dim ? 1 : 0}:${colors.careBright}:${colors.careOn}`, () => new THREE.SpriteMaterial({
        map, transparent: true, opacity: dim ? 0.35 : 1, alphaTest: 0.5,
      }));
    },
    glowMaterial() {
      const color = parseColor(colors.care).color;
      return cached(`glow:${color}`, () => new THREE.SpriteMaterial({
        map: discTexture, color, transparent: true, opacity: 0.22, depthWrite: false,
      }));
    },
    washGeometry,
    /** The wash is drawn over the scene clear colour, so it does not depend on it. */
    sceneGlowMaterial(_scene: string) {
      return washMaterial;
    },
    photoMaterial(url: string, deleted: boolean, tex: THREE.Texture) {
      // The photo is a disc on a square texture: alphaTest keeps the clear corners out of the depth buffer,
      // so they no longer cut dots, names and other avatars behind them
      return cached(`photo:${url}:${deleted}`, () => new THREE.SpriteMaterial({
        map: tex, transparent: true, opacity: deleted ? 0.5 : 1, alphaTest: 0.5,
      }));
    },

    peekPhoto(url: string) {
      return avatars.peek(url);
    },
    holdPhoto(url: string) {
      avatars.hold(url);
    },
    /** Shared module cache. Same-origin and data URLs load directly; other hosts go through the image proxy. */
    requestPhoto(url: string, nodeId: string, size?: number) {
      if (disposed) return;
      avatars.request(url, nodeId, size);
    },
    pumpPhotos(apply: (nodeId: string, tex: THREE.Texture, url: string) => void, max?: number) {
      if (disposed) return;
      avatars.pump(apply, max);
    },

    /** Theme switch: tinted materials are rebuilt, textures stay. */
    resetMaterials() {
      for (const m of materials.values()) m.dispose();
      materials.clear();
    },
    dispose() {
      disposed = true;
      for (const m of materials.values()) m.dispose();
      materials.clear();
      pulseMaterial.dispose();
      pulseDimMaterial.dispose();
      rimMaterial.dispose();
      rimDimMaterial.dispose();
      impulseMaterial.dispose();
      hitMaterial.dispose();
      washMaterial.dispose();
      washGeometry.dispose();
      for (const t of textures) t.dispose();
      textures.length = 0;
      // Avatar textures stay in the module cache. release() only drops this graph's pins.
      avatars.release();
    },
  };
  return api;
}
