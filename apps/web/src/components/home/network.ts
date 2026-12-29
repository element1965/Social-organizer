/**
 * The network on the home page: one WebGL2 canvas behind the words, driven by how far the reader has scrolled.
 * It is the app's graph (@so/graph-3d) told as a story: the same ball of handshake shells, the same scene colours,
 * the logo tile in the centre, the care rim on the people you know and the pulses that run along a chain. The app's
 * component keeps its own camera and layout and stops at a few hundred people, so this is a small renderer of its own:
 * everyone (points) and who brought whom (lines), and all 127,551 people cost a handful of draw calls.
 * The page tells it which scene to show (`go`, see SHOTS) and how far the example has come (`setNeed`); it eases there.
 * The five faces of the opening are plain HTML that follows the canvas (`onChain`). The people you know are photos too,
 * drawn here from one sheet (icons/crowd.webp, generated, nobody real), so the dots behind them read as people.
 */
import { CHAIN, FIRST, NODE_META, NODE_PLACE, OUTER_STRIDE, SECOND, buildDust, buildInner, buildOuter, type Inner, type Links } from './layout';
import { loadPicture } from '../../lib/loadPicture';
import crowdSheet from './icons/crowd.webp';

interface Shot {
  /** How many handshakes have joined, 0..3. */
  grow: number;
  /** Visibility of the third handshake. */
  outer: number;
  /** Distance and tilt of the camera (radians; 0 is edge-on). */
  far: number;
  tilt: number;
  /** The dust of far people around the ball. */
  dust: number;
  /** Everyone who is not part of the current step steps back. */
  dim: number;
  /** The chain of four handshakes, held at the angle it is laid out for. */
  chain: number;
  /** You have a need: the example's notifications and intentions show. */
  need: number;
}

const base: Shot = { grow: 3, outer: 0, far: 3.7, tilt: 0.2, dust: 1, dim: 0, chain: 0, need: 0 };
/** 0 the opening, 1 the example, 2 the way in. */
export const SHOTS: readonly Shot[] = [
  { ...base, far: 4.5, dim: 0.5, chain: 1 },
  { ...base, far: 4, tilt: 0.3, dim: 0.7, need: 1 },
  { ...base, outer: 1, far: 6.2, tilt: 0.34, dust: 0 },
];
const KEYS = Object.keys(base) as (keyof Shot)[];

/** The app camera's 50 degrees: close enough for a strong perspective. */
const FOCAL = 2.14;
const LINES = FIRST + SECOND;
const DUST = 900;
/** Half the logo tile: in the app it is 10 units in a ball of about 47 to the first shell. */
const TILE = 0.135;
/** The sheet of photos: one for each person you know, row by row. */
const SHEET = { columns: 10, rows: 5, cell: 96 } as const;
/** Size of a photo, on the scale of the dots (.05 for a person without one). */
const PHOTO = 0.108;
/**
 * Who shows a photo and who stays a dot, as in the app (graph-3d PHOTO_*): the nearest first, big enough to recognise,
 * and here also clear of the photos, the big faces and the names. A photo that is shown keeps its place a little
 * longer and grows out of its dot, so nothing flickers while the ball turns. Sizes in CSS pixels, times in seconds.
 */
const PHOTO_SHOW = 18;
const PHOTO_HIDE = 15;
const PHOTO_ENTER_PAD = 5;
const PHOTO_EXIT_PAD = -2;
const PHOTO_DWELL = 1.2;
const PHOTO_GROW = 0.32;
/** Links that carry the everyday messages: everyone you know and every seventh person they know. */
const CHATS = Array.from({ length: LINES }, (_, i) => i + 1).filter((node) => node <= FIRST || node % 7 === 0);
/** Parts of a curved link, and points in the comet that runs along it. */
const BENDS = 14;
const COMET = 14;

const COMMON = /* glsl */ `#version 300 es
precision highp float;
uniform float uGrow, uFar, uDim, uWave, uPart, uTime;
uniform vec2 uYaw, uTilt, uFocal, uShift, uView, uMaskDir, uMask, uLid;

float easeOut(float t) { return 1. - pow(1. - t, 3.); }
float joined(float level, float rnd) {
  return level < .5 ? 1. : easeOut(clamp((uGrow - (level - 1.) - rnd * .5) / .5, 0., 1.));
}
vec3 sway(vec3 p) { p.y += sin(uTime * .7 + p.x * 2.6 + p.z * 1.9) * .018 * min(1., length(p)); return p; }
/* x, y in clip units before the shift; z is the distance from the camera */
vec3 look(vec3 p) {
  p.xz = vec2(p.x * uYaw.x - p.z * uYaw.y, p.x * uYaw.y + p.z * uYaw.x);
  float up = p.y * uTilt.x - p.z * uTilt.y;
  float near = p.y * uTilt.y + p.z * uTilt.x;
  float d = uFar - near;
  return vec3(vec2(p.x, up) * uFocal / max(d, .05), d);
}
/* the slight bend of a highlighted link, as in the app (PATH_CURVE) */
vec3 bend(vec3 a, vec3 b, float t) {
  vec3 d = b - a, c = (a + b) * .5 + .15 * vec3(d.y, -d.x, 0.);
  return mix(mix(a, c, t), mix(c, b, t), t);
}
float close(float d) { return smoothstep(.25, 1.1, d); }
float veil(vec2 ndc, float d) {
  return smoothstep(uMask.x, uMask.y, dot(ndc, uMaskDir)) * smoothstep(uLid.x, uLid.y, -ndc.y) * close(d);
}
/* the far side of the ball steps back into the scene */
float depth(float d) { return 1. - .78 * smoothstep(-.12, .5, (d - uFar) / uFar); }
/* intentions come in one after another */
float joins(float rnd) { return smoothstep(0., 1., clamp(uPart * 4. - rnd * 3., 0., 1.)); }
/* how far a message has come along a link: below 0 not sent, above 1 delivered */
float sent(float order) { return order < 0. || uWave < .001 ? -1. : (uWave * 1.3 - order) / .12; }
`;

const POINT_VS = /* glsl */ `${COMMON}
layout(location=0) in vec3 aPlace;
layout(location=1) in vec3 aFrom;
layout(location=2) in vec4 aMeta;
layout(location=4) in float aOwn;
uniform vec3 uNode1, uNode2, uNode3, uBright, uGround, uRings;
uniform float uScale, uOuter, uPhotos[${FIRST}];
flat out vec2 vCell; out float vPhoto; out float vLit;
out vec3 vColor; out float vAlpha; out float vRound; out float vRim; out float vHalo; out float vPx; out float vBlur;
void main() {
  float level = aMeta.x, rnd = aMeta.y < 0. ? aOwn : aMeta.y, order = aMeta.z, role = aMeta.w;
  float t = level > 3.5 ? 1. : joined(level, rnd);
  vec3 p = mix(aFrom, aPlace, t);
  float marked = step(.75, role) * joins(rnd);
  vec3 v = look(sway(p));
  vec2 ndc = v.xy + uShift;

  float at = sent(order);
  float told = smoothstep(.8, 1., at);
  float flash = exp(-pow((at - 1.15) * 3., 2.));
  // Only the people you know have a photo; the sheet follows their order.
  int own = clamp(gl_VertexID - 1, 0, ${FIRST - 1});
  vPhoto = level > .5 && level < 1.5 ? uPhotos[own] : 0.;
  vCell = vec2(own % ${SHEET.columns}, own / ${SHEET.columns});
  float size = level < 1.5 ? mix(.05, ${PHOTO}, vPhoto) : level < 2.5 ? .0215 : level < 3.5 ? .0078 : .0085;
  size *= (1. + .25 * told + flash * .5) * mix(1., level < 1.5 ? 1.1 : 1.9, marked);
  float px = size * uFocal.y * uView.y / v.z * uScale * (level < 2.5 ? mix(.3, 1., t) : 1.);

  vColor = level < 1.5 ? uNode1 : level < 2.5 ? uNode2 : uNode3;
  vColor = mix(vColor, uBright, marked);
  vRim = max(level < 1.5 && level > .5 ? 1. : 0., max(told, marked));
  float keep = max(told, step(.25, role) * uPart);
  float alpha = level < 1.5 ? uRings.x : level < 2.5 ? uRings.y : uRings.z;
  alpha = mix(alpha, 1., max(told, marked));
  // Photos step back less: they are who the picture is about.
  alpha *= mix(1., mix(.22, .85, vPhoto), uDim * (1. - keep));
  alpha *= level > 2.5 ? uOuter : 1.;
  alpha *= smoothstep(0., .12, t);
  alpha *= depth(v.z);
  // Out of focus: the nearest and the farthest people go soft, so the ball reads as deep.
  float near = max(0., .52 - v.z / uFar) * 3., back = max(0., v.z / uFar - 1.12) * .9;
  vBlur = clamp((near + back) * (1. - marked), 0., .85) * step(level, 2.5) * (1. - vPhoto);
  px *= 1. + vBlur * .5;
  alpha *= 1. - vBlur * .5;
  vRound = smoothstep(4., 11., px);
  float thin = clamp(px / 1.6, 0., 1.);
  // A ball does not let the links behind it show through: it fades towards the scene colour instead.
  // Farther people who step back stay glassy, or they would cut into those who are part of the step.
  float solid = vRound * (1. - vBlur) * (level < 1.5 ? 1. : 1. - uDim * (1. - keep));
  vLit = clamp(alpha, 0., 1.);
  vColor = mix(vColor, mix(uGround, vColor, vLit), solid);
  vAlpha = mix(alpha, smoothstep(0., .22, alpha), solid) * veil(ndc, v.z) * (px < 1.6 ? thin * thin : 1.);
  px = max(px, 1.6);
  vHalo = marked;
  float grown = vHalo > .01 ? 3. : 1.;
  gl_PointSize = min(px * grown + 1., 1000.);
  vPx = gl_PointSize;
  gl_Position = vAlpha < .004 ? vec4(2., 2., 2., 1.) : vec4(ndc, 0., 1.);
}`;

const POINT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec3 uCare, uGround;
uniform float uBeat;
uniform sampler2D uSheet;
flat in vec2 vCell; in float vPhoto; in float vLit;
in vec3 vColor; in float vAlpha; in float vRound; in float vRim; in float vHalo; in float vPx; in float vBlur;
out vec4 color;
void main() {
  vec2 q = gl_PointCoord * 2. - 1.;
  float soft = 3. / vPx, glow = 0.;
  if (vHalo > .01) {
    float r = length(q);
    float at = .54 + .08 * uBeat;
    glow = (1. - smoothstep(soft * .4, soft * 1.4, abs(r - at))) * .5 + pow(max(0., 1. - r), 2.) * .5;
    glow *= vHalo;
    q *= 3.; soft *= 3.;
  }
  float r = length(q);
  float cover = 1. - smoothstep(1. - max(soft, vBlur), 1., r);
  // A flat dot, as in the app (graph-3d DOT_FRAGMENT): no lit side and no highlight.
  vec3 c = vColor;
  // Care rim on the outer third of the people you know, the same band as in the app; soft on a dot of a few pixels.
  float band = smoothstep(.6 - soft, .72, r);
  c = mix(c, uCare, max(band * vRim, step(1., r)));
  if (vPhoto > .001) {
    // The photo in a thin ring with a gap, as the big faces have it; who steps back loses light and some colour.
    float across = vPx / (vHalo > .01 ? 3. : 1.) * .84;
    vec2 uv = clamp(q / .84 * .5 + .5, .01, .99);
    vec3 photo = textureLod(uSheet, (vCell + uv) / vec2(${SHEET.columns}., ${SHEET.rows}.), max(0., log2(${SHEET.cell}. / across))).rgb;
    photo = mix(vec3(dot(photo, vec3(.3, .59, .11))), photo, .65 + .35 * vLit);
    vec3 framed = mix(photo, uGround, smoothstep(.84 - soft, .84, r));
    framed = mix(mix(uGround, framed, vLit), mix(uGround, uCare, .3 + .7 * vLit), smoothstep(.91 - soft, .91, r));
    c = mix(c, framed, vPhoto);
  }
  float a = max(cover, glow) * vAlpha;
  color = vec4(mix(c, uCare, smoothstep(cover, cover + .02, glow)) * a, a);
}`;

const LINE_VS = /* glsl */ `${COMMON}
layout(location=0) in vec3 aTo;
layout(location=1) in vec3 aFrom;
layout(location=2) in vec4 aMeta;
uniform float uMode, uScale, uLink, uBends, uChain;
out float vAlong; out float vAcross; out float vHalf; out float vAlpha; out float vTold; out float vCare;
/* uMode: 0 who brought whom, 1 chains to those who take part, 2 the chain of the opening */
void main() {
  float along = float(gl_VertexID >> 1) / uBends, side = float(gl_VertexID & 1) * 2. - 1.;
  float level = aMeta.x, rnd = aMeta.y, order = aMeta.z, role = aMeta.w;
  bool chain = uMode > .5;
  float t = chain ? 1. : joined(level, rnd);
  vec3 from = aFrom, to = mix(aFrom, aTo, t);
  from = sway(from); to = sway(to);
  float step1 = .5 / uBends;
  vec3 here = chain ? bend(from, to, along) : mix(from, to, along);
  vec3 before = chain ? bend(from, to, along - step1) : from, after = chain ? bend(from, to, along + step1) : to;
  vec3 v = look(here), a = look(before), b = look(after);
  vec2 dir = (b.xy - a.xy) * uView; dir /= max(length(dir), .001);
  float alpha; vHalf = .5; vCare = 0.;
  if (!chain) {
    alpha = (level < 1.5 ? .62 : uLink) * mix(1., .3, uDim);
    vCare = level < 1.5 ? 1. : 0.;
    vHalf = level < 1.5 ? .7 : .5;
  } else if (uMode < 1.5) { alpha = .8 * joins(rnd); vCare = 1.; vHalf = 1.; }
  else { alpha = clamp(uChain * 4. - level, 0., 1.); vCare = 1.; vHalf = 1.8; }
  // Lines close to the reader are drawn a little heavier, those behind the ball lighter.
  vHalf *= uScale * clamp(uFar / v.z, .8, 1.7);
  vAcross = side * (vHalf + 1.);
  vec2 at = (v.xy + uShift) * uView * .5 + vec2(-dir.y, dir.x) * vAcross;
  vAlong = along;
  vTold = uMode < .5 ? clamp(sent(order), -1., 1.) : -1.;
  vAlpha = alpha * smoothstep(0., .1, t) * depth(v.z) * close(v.z);
  gl_Position = min(look(from).z, look(to).z) < .1 ? vec4(2., 2., 2., 1.) : vec4(at / uView * 2., 0., 1.);
}`;

const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec3 uLine, uCare;
uniform vec2 uView, uMaskDir, uMask, uLid;
in float vAlong; in float vAcross; in float vHalf; in float vAlpha; in float vTold; in float vCare;
out vec4 color;
void main() {
  float cover = 1. - smoothstep(vHalf - .5, vHalf + .5, abs(vAcross));
  float told = vTold > 0. ? step(vAlong, vTold) : 0.;
  float a = cover * mix(vAlpha, max(vAlpha, .5) * step(.001, vAlpha), told);
  // A link is long: it fades under the words where it passes them, not between its two ends.
  vec2 ndc = gl_FragCoord.xy / uView * 2. - 1.;
  a *= smoothstep(uMask.x, uMask.y, dot(ndc, uMaskDir)) * smoothstep(uLid.x, uLid.y, -ndc.y);
  color = vec4(mix(uLine, uCare, max(vCare, told)) * a, a);
}`;

/* A comet along a link, as the app draws an incoming Need: outwards while people are told, back to you as they take part. */
const COMET_VS = /* glsl */ `${COMMON}
layout(location=0) in vec3 aTo;
layout(location=1) in vec3 aFrom;
layout(location=2) in vec4 aMeta;
/* uTrip: 0 people are told, 1 those who take part answer, 2 people simply keep in touch, 3 along the chain of the opening */
uniform float uScale, uTrip, uChain;
out float vA;
void main() {
  float tail = float(gl_VertexID) / ${COMET - 1}.;
  float level = aMeta.x, at, on;
  if (uTrip > 2.5) {
    // One trip from you through all four handshakes, then a rest.
    at = fract(uTime * .16) * 6. - level - tail * .3;
    on = step(0., at) * step(at, 1.) * step(.999, uChain);
  } else if (uTrip > 1.5) {
    float turn = uTime * .11 + aMeta.y * 13.;
    at = fract(turn) * 4. - tail * .22;
    // Each trip picks other links; every second one runs the other way.
    float lot = fract(sin(floor(turn) * 12.9 + aMeta.y * 917.) * 43758.5);
    on = step(0., at) * step(at, 1.) * step(lot, level < 1.5 ? .3 : .25) * (1. - uDim) * joined(level, aMeta.y);
    if (fract(lot * 57.) > .5) at = 1. - at;
  } else if (uTrip > .5) {
    // One trip: from the person to whoever connects you, then on to you, then a rest.
    float cycle = fract(uTime * .2 + aMeta.y) * 1.5;
    float own = level > 1.5 ? cycle / .5 : (cycle - .5) / .5;
    at = 1. - (own - tail * .3);
    on = step(0., at) * step(at, 1.) * joins(aMeta.y);
  } else {
    at = sent(aMeta.z) - tail * .3;
    on = step(0., at) * step(at, 1.);
  }
  at = clamp(at, 0., 1.);
  vec3 a = sway(aFrom), b = sway(aTo);
  vec3 v = look((uTrip > .5 && uTrip < 1.5) || uTrip > 2.5 ? bend(a, b, at) : mix(a, b, at));
  vec2 ndc = v.xy + uShift;
  vA = on * pow(1. - tail, 1.4) * min(1., min(at, 1. - at) * 9.) * (level < 1.5 && uTrip < 2.5 ? smoothstep(.13, .3, at) : 1.) * veil(ndc, v.z) * depth(v.z);
  float px = mix(.085, .028, tail) * uFocal.y * uView.y / v.z;
  gl_PointSize = clamp(px, 5. * uScale, mix(22., 8., tail) * uScale);
  gl_Position = vA < .004 ? vec4(2., 2., 2., 1.) : vec4(ndc, 0., 1.);
}`;

const COMET_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec3 uCare, uCore;
in float vA;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  if (d > 1.) discard;
  float core = smoothstep(.5, 0., d) * smoothstep(.25, .9, vA);
  float a = clamp(vA * (.75 * pow(1. - d, 2.) + .6 * core), 0., 1.);
  color = vec4(mix(uCare, uCore, core) * a, a);
}`;

/* You: the logo on its tile, with the soft halo of the app and, during a Need, the asker's breathing rings. */
const TILE_VS = /* glsl */ `${COMMON}
uniform vec3 uPlace;
uniform float uSize;
out vec2 vAt; out float vShown; out float vPx;
void main() {
  vAt = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vec3 v = look(sway(uPlace));
  vec2 middle = v.xy + uShift;
  vShown = veil(middle, v.z);
  vPx = uSize * uFocal.y * uView.y * .5 / v.z;
  vAt *= 3.4;
  gl_Position = vec4(middle + vAt * vec2(1., -1.) * uSize * uFocal / v.z, 0., 1.);
}`;

const TILE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uLogo;
uniform vec3 uCare, uBright, uOn;
uniform float uAsk, uTime, uHalo;
in vec2 vAt; in float vShown; in float vPx;
out vec4 color;
float box(vec2 p, float half_, float r) { vec2 d = abs(p) - half_ + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
void main() {
  float edge = 1. / vPx;
  float out_ = box(vAt, 1., .58);
  float tile = 1. - smoothstep(-edge, edge, out_);
  vec2 uv = vAt / vec2(1.36, .9656) + .5;
  float mark = all(lessThan(abs(uv - .5), vec2(.5))) ? texture(uLogo, uv).a : 0.;
  // The tile has a body too: lit from above, a bright upper edge.
  vec3 c = uBright * (1.08 - .16 * (vAt.y * .5 + .5));
  c += .22 * smoothstep(-.16, 0., out_) * smoothstep(.2, -1., vAt.y);
  c = mix(c, uOn, mark);
  float halo = (1. - smoothstep(.36, .44, out_)) * .12 + uHalo * pow(max(0., 1. - max(out_, 0.) / 1.9), 3.);
  float r = length(vAt), rings = 0.;
  for (int i = 0; i < 2; i++) {
    float at = fract(uTime * .42 + float(i) * .5);
    rings += (1. - smoothstep(edge * 1.2, edge * 2.6, abs(r - mix(1.3, 3.2, at)))) * pow(1. - at, 1.4);
  }
  halo = max(halo, clamp(rings, 0., 1.) * .85 * uAsk);
  float a = max(tile, halo) * vShown;
  color = vec4(mix(uCare, c, tile) * a, a);
}`;

/** Where the centre of the network sits and where the words are, so it fades before it gets under them. */
export interface Frame {
  /** Centre of the network, in canvas pixels from the left and top. */
  x: number;
  y: number;
  /** The network fits this many pixels to each side of its centre. */
  room: number;
  /** Direction from the words to the network. */
  towards: 'left' | 'right' | 'up';
  /** Fade: fully hidden at the first pixel, fully shown at the second, along `towards`. */
  fade: [number, number];
  /** The same from the top down, under a heading that stands above the network. */
  lid?: [number, number];
  /** No room for the faces of the opening: their chain is not drawn either. */
  bare?: boolean;
}

/** A person of the opening's chain on the screen, in canvas pixels. */
export interface Face { x: number; y: number; scale: number }

export interface NetworkOptions {
  canvas: HTMLCanvasElement;
  /** Element the colour tokens are read from. */
  root: HTMLElement;
  frame: (shot: number) => Frame;
  /** Where the five faces of the opening stand and how far the chain is shown, every drawn frame that shows it. */
  onChain?: (faces: readonly Face[], shown: number) => void;
  /** `false`: the driver refused the scene and the canvas stays empty. */
  onReady?: (ready: boolean) => void;
}

export interface Network {
  /** Eases to a shot; between two whole numbers it is on its way from one to the other. */
  go: (shot: number, jump?: boolean) => void;
  /** The example: share of the needed notifications sent, share of the sum declared, both 0..1. */
  setNeed: (wave: number, part: number) => void;
  /** Turns the ball by hand, in pixels; `null` lets go. */
  turn: (by: { x: number; y: number } | null) => void;
  setPlaying: (playing: boolean) => void;
  setShown: (shown: boolean) => void;
  resize: () => void;
  destroy: () => void;
}

/** Hands the shaders to the driver without waiting for them; `program` reads the result. */
function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return p;
}

function program(gl: WebGL2RenderingContext, p: WebGLProgram) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getAttachedShaders(p)?.map((s) => gl.getShaderInfoLog(s)).join('\n');
    throw new Error(`Home network shader: ${gl.getProgramInfoLog(p) ?? ''}\n${log ?? ''}`);
  }
  const at = new Map<string, WebGLUniformLocation | null>();
  const loc = (name: string) => {
    if (!at.has(name)) at.set(name, gl.getUniformLocation(p, name));
    return at.get(name)!;
  };
  return { p, loc };
}

/** Lets the page breathe between two pieces of work. */
const pause = () => new Promise<void>((done) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => done(), { timeout: 120 });
  else window.setTimeout(done, 12);
});

/**
 * Returns null when the browser has no WebGL2; the page then keeps its still picture.
 * The scene is prepared in pieces, so the page never freezes.
 */
export function createNetwork({ canvas, root, frame, onChain, onReady }: NetworkOptions): Network | null {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!context) return null;
  const gl = context;
  let inner: Inner;
  let points: ReturnType<typeof program>;
  let lines: ReturnType<typeof program>;
  let comets: ReturnType<typeof program>;
  let tile: ReturnType<typeof program>;
  let logo: WebGLTexture | null = null;
  let sheet: WebGLTexture | null = null;
  let order: WebGLBuffer | null = null;
  let dustVao: WebGLVertexArrayObject;
  let pathVao: WebGLVertexArrayObject;
  let emptyVao: WebGLVertexArrayObject;
  let chatVao: WebGLVertexArrayObject;
  let innerVao: WebGLVertexArrayObject;
  let lineVao: WebGLVertexArrayObject;
  let chainVao: WebGLVertexArrayObject;
  let outerVao: WebGLVertexArrayObject | null = null;
  let outerCount = 0;
  let outerShare = 1;
  let gone = false;
  let ready = false;
  /** Counts the preparations: a context that was lost and restored starts a new one. */
  let runs = 0;
  /** What to delete from the GPU when the page is left. */
  const held: (() => void)[] = [];
  const newVao = () => {
    const vao = gl.createVertexArray()!;
    held.push(() => gl.deleteVertexArray(vao));
    return vao;
  };
  const newBuffer = () => {
    const made = gl.createBuffer();
    held.push(() => gl.deleteBuffer(made));
    return made;
  };
  const stale = (run: number) => gone || run !== runs || gl.isContextLost();

  const attribute = (index: number, size: number, stride: number, offset: number, divisor: number) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(index, divisor);
  };
  const buffer = (data: Float32Array) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, newBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  };
  const nodes = (divisor: number, list?: number[], from: Pick<Links, 'place' | 'meta'> = inner) => {
    const pick = (data: Float32Array, size: number) => {
      if (!list) return data;
      const out = new Float32Array(list.length * size);
      list.forEach((node, i) => out.set(data.subarray(node * size, (node + 1) * size), i * size));
      return out;
    };
    const vao = newVao();
    gl.bindVertexArray(vao);
    buffer(pick(from.place, NODE_PLACE));
    attribute(0, 3, NODE_PLACE, 0, divisor);
    attribute(1, 3, NODE_PLACE, 3, divisor);
    buffer(pick(from.meta, NODE_META));
    attribute(2, 4, NODE_META, 0, divisor);
    return vao;
  };
  const uploadOuter = async () => {
    const run = runs;
    const outer = await buildOuter(inner, pause);
    if (stale(run)) return;
    const vao = newVao();
    gl.bindVertexArray(vao);
    buffer(outer.data);
    attribute(0, 3, OUTER_STRIDE, 0, 0);
    attribute(1, 3, OUTER_STRIDE, 3, 0);
    // Level, order and role are the same for all of them (set once per draw); only the random differs.
    attribute(4, 1, OUTER_STRIDE, 6, 0);
    // One unseen draw now: the driver prepares the buffer here instead of in the middle of the scroll.
    gl.useProgram(points.p);
    gl.vertexAttrib4f(2, 3, -1, -1, 0);
    gl.colorMask(false, false, false, false);
    gl.drawArrays(gl.POINTS, 0, outer.count);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(null);
    outerVao = vao;
    outerCount = outer.count;
  };
  /** The view the people were last sorted for. */
  const seen = { yaw: NaN, tilt: 0 };
  /** Everyone but you, farthest first, so a nearer person covers a farther one; the photos come after all the dots. */
  const sorted = Uint16Array.from({ length: LINES }, (_, i) => i + 1);
  const away = new Float32Array(LINES + 1);
  const mark = new Image();
  const crowdPhotos = new Image();
  const loaded = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
  const paint = (texture: WebGLTexture | null, image: HTMLImageElement) => {
    if (gone || !texture || !loaded(image) || gl.isContextLost()) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  };
  /** A texture that is one clear pixel until its picture has come. */
  const newTexture = (image: HTMLImageElement) => {
    const texture = gl.createTexture();
    held.push(() => gl.deleteTexture(texture));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    paint(texture, image);
    return texture;
  };
  const setup = async () => {
    const run = ++runs;
    ready = false;
    logo = null;
    sheet = null;
    held.length = 0; // a lost context took everything with it
    await pause();
    if (stale(run)) return;
    // All four shaders at once: the driver can work on them side by side while the page goes on.
    const compiled = ([[POINT_VS, POINT_FS], [LINE_VS, LINE_FS], [COMET_VS, COMET_FS], [TILE_VS, TILE_FS]] as const)
      .map(([vs, fs]) => compile(gl, vs, fs));
    held.push(() => compiled.forEach((p) => gl.deleteProgram(p)));
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    if (!inner) {
      await pause();
      if (gone) return;
      inner = buildInner();
    }
    const linked: ReturnType<typeof program>[] = [];
    for (const p of compiled) {
      do {
        await pause();
        if (stale(run)) return;
      } while (parallel && !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR));
      linked.push(program(gl, p));
    }
    [points, lines, comets, tile] = linked as [typeof points, typeof lines, typeof comets, typeof tile];
    await pause();
    if (stale(run)) return;
    innerVao = nodes(0);
    order = newBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sorted, gl.DYNAMIC_DRAW);
    dustVao = newVao();
    gl.bindVertexArray(dustVao);
    buffer(buildDust(DUST));
    attribute(0, 3, 3, 0, 0);
    pathVao = nodes(1, undefined, inner.paths);
    emptyVao = newVao();
    chatVao = nodes(1, CHATS);
    seen.yaw = NaN;
    logo = newTexture(mark);
    sheet = newTexture(crowdPhotos);
    lineVao = nodes(1, Array.from({ length: LINES }, (_, i) => LINES - i));
    chainVao = nodes(1, undefined, inner.chain);
    outerVao = null;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    ready = true;
    onReady?.(true);
    wake();
    later();
  };

  // ---------- colours ----------
  type Rgb = [number, number, number];
  let colors: Record<'uNode1' | 'uNode2' | 'uNode3' | 'uCare' | 'uBright' | 'uLine' | 'uGround' | 'uOn' | 'uCore', Rgb>;
  /** Opacity of a dot by handshake, of a link, and the strength of your halo (graph-3d depthAlpha and palette). */
  const scene = { rings: [1, 0.62, 0.42] as Rgb, link: 0.12, halo: 0.3 };
  const recolor = () => {
    const style = getComputedStyle(root);
    const token = (name: string): Rgb => {
      const [r = 0, g = 0, b = 0] = style.getPropertyValue(`--so-${name}`).trim().split(/\s+/).map(Number);
      return [r / 255, g / 255, b / 255];
    };
    // The app's own colours by handshake (graph-3d palette), not tinted.
    colors = {
      uNode1: token('node-1'),
      uNode2: token('node-2'),
      uNode3: token('node-3'),
      uCare: token('care-scene'),
      uBright: token('care-bright'),
      uLine: token('node-1'),
      uGround: token('scene'),
      uOn: token('white-rgb'),
      uCore: token('white-rgb'),
    };
    wake();
  };

  // ---------- state ----------
  let width = 0;
  let height = 0;
  let density = 1;
  let densityCap = 2;
  let target = 0;
  let shot = 0;
  let playing = true;
  let shown = true;
  let drift = -0.6;
  let clock = 0;
  let spin = 0.085;
  let arrived = 0;
  let crowdShown = 1;
  let opening = 0;
  let last = 0;
  let handle = 0;
  let slow = 0;
  let measured = 0;
  const now: Shot = { ...SHOTS[0]! };
  /** The example as it is told to the network, and as it is drawn. */
  const need = { wave: 0, part: 0 };
  let wave = 0;
  let part = 0;
  /** The ball under the reader's finger: held or on its way back. */
  const hand = { held: false, yaw: 0, tilt: 0 };

  const wake = () => {
    if (!handle && shown && !gone) handle = requestAnimationFrame(tick);
  };

  const resize = () => {
    const box = canvas.getBoundingClientRect();
    width = box.width;
    height = box.height;
    density = Math.min(window.devicePixelRatio || 1, densityCap);
    const w = Math.max(1, Math.round(width * density));
    const h = Math.max(1, Math.round(height * density));
    // Setting the size empties the canvas, even when it is the same one.
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    wake();
  };

  interface View { yaw: number; tilt: number; focalX: number; focalY: number; shiftX: number; shiftY: number }

  const sort = (view: View) => {
    const kx = Math.sin(view.yaw) * Math.cos(view.tilt);
    const ky = Math.sin(view.tilt);
    const kz = Math.cos(view.yaw) * Math.cos(view.tilt);
    const p = inner.place;
    for (let node = 1; node <= LINES; node++) {
      const at = node * NODE_PLACE;
      away[node] = p[at]! * kx + p[at + 1]! * ky + p[at + 2]! * kz + (node <= FIRST ? 100 : 0);
    }
    // The order changes little from frame to frame, and the browser's sort is quick on nearly sorted lists.
    sorted.sort((a, b) => away[a]! - away[b]!);
  };

  /** The faces stand on the screen. */
  let faced = false;
  const hideFaces = () => {
    if (faced) onChain?.(faces, 0);
    faced = false;
  };
  const faces: Face[] = CHAIN.map(() => ({ x: 0, y: 0, scale: 1 }));
  /** The same maths as the shader: where a place in the ball stands on the screen, and how far from the reader. */
  const project = (view: View, x: number, own: number, z: number) => {
    const y = own + Math.sin(clock * 0.7 + x * 2.6 + z * 1.9) * 0.018 * Math.min(1, Math.hypot(x, own, z));
    const rx = x * Math.cos(view.yaw) - z * Math.sin(view.yaw);
    const rz = x * Math.sin(view.yaw) + z * Math.cos(view.yaw);
    const up = y * Math.cos(view.tilt) - rz * Math.sin(view.tilt);
    const d = now.far - (y * Math.sin(view.tilt) + rz * Math.cos(view.tilt));
    return {
      x: ((rx * view.focalX) / d + view.shiftX + 1) * 0.5 * width,
      y: (1 - ((up * view.focalY) / d + view.shiftY)) * 0.5 * height,
      d,
    };
  };
  const placeFaces = (view: View) => CHAIN.forEach((spot, i) => {
    const { x, y, d } = project(view, ...spot);
    Object.assign(faces[i]!, { x, y, scale: now.far / d });
  });

  /** How much of a photo each person you know shows, 0 (a dot) to 1, and since when it is wanted. */
  const photos = new Float32Array(FIRST);
  const wanted = new Float32Array(FIRST).fill(-1);
  /** Seconds since the last drawn frame. */
  let passed = 0;
  const choosePhotos = (view: View, scale: number, chain: number) => {
    if (!loaded(crowdPhotos)) return;
    // Kept free: the logo in the centre, or the big faces with the names under them.
    const taken: { x: number; y: number; w: number; h: number; r: number }[] = [];
    const size = scale * view.focalY * height;
    if (chain > 0.01) {
      placeFaces(view);
      faces.forEach(({ x, y, scale: near }, i) => {
        taken.push({ x, y, w: 0, h: 0, r: 36 * (0.55 + near * 0.45) }, { x, y: y + 50, w: 52, h: 6, r: 8 });
        // The link to the next one with its number, which stands about the middle.
        const next = faces[i + 1];
        if (next) for (const t of [0.25, 0.4, 0.5, 0.62, 0.75]) taken.push({ x: x + (next.x - x) * t, y: y + (next.y - y) * t, w: 0, h: 0, r: 14 });
      });
    } else {
      const { x, y, d } = project(view, 0, 0, 0);
      taken.push({ x, y, w: 0, h: 0, r: (TILE * size * 0.5 * 1.15) / d });
    }
    const people = Array.from({ length: FIRST }, (_, i) => {
      const at = (i + 1) * NODE_PLACE;
      const spot = project(view, inner.place[at]!, inner.place[at + 1]!, inner.place[at + 2]!);
      return { i, ...spot, r: (PHOTO * size) / spot.d / 2, held: wanted[i]! >= 0 };
    });
    // Those who are shown go first unless somebody else is clearly nearer.
    people.sort((a, b) => a.d - (a.held ? 0.25 : 0) - b.d + (b.held ? 0.25 : 0));
    for (const { i, x, y, r, held } of people) {
      const pad = held ? PHOTO_EXIT_PAD : PHOTO_ENTER_PAD;
      const clear = r * 2 >= (held ? PHOTO_HIDE : PHOTO_SHOW)
        && taken.every((t) => Math.hypot(Math.max(0, Math.abs(x - t.x) - t.w), Math.max(0, Math.abs(y - t.y) - t.h)) >= r + t.r + pad);
      const stays = clear || (held && playing && clock - wanted[i]! < PHOTO_DWELL);
      if (stays) {
        taken.push({ x, y, w: 0, h: 0, r });
        if (!held) wanted[i] = clock;
      } else wanted[i] = -1;
      const step = playing ? passed / PHOTO_GROW : 1;
      photos[i] = Math.min(1, Math.max(0, photos[i]! + (stays ? step : -step)));
    }
  };

  function draw() {
    const f = frame(shot);
    // The shots are framed for a square of `room` pixels around the centre.
    const view: View = {
      yaw: drift + hand.yaw,
      tilt: now.tilt + hand.tilt,
      focalX: (FOCAL * f.room * 2) / width,
      focalY: (FOCAL * f.room * 2) / height,
      shiftX: (f.x / width) * 2 - 1,
      shiftY: 1 - (f.y / height) * 2,
    };
    const dir: [number, number] = f.towards === 'up' ? [0, 1] : f.towards === 'right' ? [1, 0] : [-1, 0];
    const fade = f.fade.map((px) => (f.towards === 'up' ? 1 - (px / height) * 2 : ((px / width) * 2 - 1) * dir[0]));

    const lid: [number, number] = f.lid ? f.lid.map((px) => (px / height) * 2 - 1) as [number, number] : [-3, -2];

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const grow = now.grow * (1 - Math.pow(1 - opening, 2));
    // On a small frame the dots shrink slower than the distances, so people stay visible.
    const scale = Math.pow(Math.max(1, 430 / f.room), 0.3);
    // It draws itself once everyone is in place, and is gone as soon as the reader leaves the opening.
    const chain = Math.min(1, Math.max(0, (opening - 0.55) / 0.45)) * (f.bare ? 0 : Math.max(0, now.chain * 3 - 2));

    const common = ({ p, loc }: ReturnType<typeof program>) => {
      gl.useProgram(p);
      gl.uniform1f(loc('uGrow'), grow);
      gl.uniform1f(loc('uFar'), now.far);
      gl.uniform1f(loc('uDim'), now.dim);
      gl.uniform1f(loc('uWave'), wave * now.need);
      gl.uniform1f(loc('uPart'), part * now.need);
      gl.uniform1f(loc('uTime'), clock);
      gl.uniform2f(loc('uYaw'), Math.cos(view.yaw), Math.sin(view.yaw));
      gl.uniform2f(loc('uTilt'), Math.cos(view.tilt), Math.sin(view.tilt));
      gl.uniform2f(loc('uFocal'), view.focalX, view.focalY);
      gl.uniform2f(loc('uShift'), view.shiftX, view.shiftY);
      gl.uniform2f(loc('uView'), canvas.width, canvas.height);
      gl.uniform2f(loc('uMaskDir'), dir[0], dir[1]);
      gl.uniform2f(loc('uMask'), fade[0]!, fade[1]!);
      gl.uniform2f(loc('uLid'), lid[0], lid[1]);
      for (const [name, value] of Object.entries(colors)) {
        const at = loc(name);
        if (at) gl.uniform3f(at, ...value);
      }
    };

    const beat = 0.5 + 0.5 * Math.sin(clock * 2.4);
    common(points);
    gl.uniform1f(points.loc('uScale'), scale);
    gl.uniform3f(points.loc('uRings'), ...scene.rings);
    gl.uniform1f(points.loc('uBeat'), beat);
    choosePhotos(view, scale, f.bare ? 0 : chain);
    gl.uniform1fv(points.loc('uPhotos'), photos);
    gl.uniform1i(points.loc('uSheet'), 1);
    const crowd = (vao: WebGLVertexArrayObject, level: number, shown: number, count: number) => {
      gl.bindVertexArray(vao);
      gl.vertexAttrib4f(2, level, -1, -1, 0);
      gl.uniform1f(points.loc('uOuter'), shown);
      gl.drawArrays(gl.POINTS, 0, count);
    };
    if (now.dust > 0.004) crowd(dustVao, 4, now.dust * opening, DUST);
    if (outerVao && now.outer > 0.004 && grow > 2) crowd(outerVao, 3, now.outer * arrived, Math.floor(outerCount * crowdShown));

    common(lines);
    gl.uniform1f(lines.loc('uScale'), density);
    gl.uniform1f(lines.loc('uLink'), scene.link);
    gl.uniform1f(lines.loc('uChain'), chain);
    const links = (mode: number, vao: WebGLVertexArrayObject, count: number) => {
      const bends = mode ? BENDS : 1;
      gl.uniform1f(lines.loc('uMode'), mode);
      gl.uniform1f(lines.loc('uBends'), bends);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (bends + 1) * 2, count);
    };
    links(0, lineVao, LINES);
    if (part * now.need > 0.004) links(1, pathVao, inner.paths.count);

    const you = () => {
      common(tile);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, logo);
      gl.uniform1i(tile.loc('uLogo'), 0);
      gl.uniform3f(tile.loc('uPlace'), 0, 0, 0);
      gl.uniform1f(tile.loc('uSize'), TILE * scale);
      gl.uniform1f(tile.loc('uAsk'), now.need);
      gl.uniform1f(tile.loc('uHalo'), scene.halo);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // Under the people, as in the app: a message dips behind whoever it passes.
    const trips = (trip: number, vao: WebGLVertexArrayObject, count: number) => {
      common(comets);
      gl.uniform1f(comets.loc('uScale'), density);
      gl.uniform1f(comets.loc('uTrip'), trip);
      gl.uniform1f(comets.loc('uChain'), chain);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.POINTS, 0, COMET, count);
    };
    if (playing) {
      if (now.dim < 0.996 && grow > 0) trips(2, chatVao, CHATS.length);
      if (now.need > 0.5 && wave > 0.001 && wave < 0.999) trips(0, lineVao, LINES);
      if (now.need > 0.5 && part > 0.004) trips(1, pathVao, inner.paths.count);
    }

    const turned = Math.abs(view.yaw - seen.yaw) + Math.abs(view.tilt - seen.tilt);
    const resort = !(turned <= 0.012);
    if (resort) {
      seen.yaw = view.yaw;
      seen.tilt = view.tilt;
      sort(view);
    }
    gl.useProgram(points.p);
    gl.bindVertexArray(innerVao);
    if (resort) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, sorted);
    gl.uniform1f(points.loc('uOuter'), 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sheet);
    gl.activeTexture(gl.TEXTURE0);
    gl.drawElements(gl.POINTS, LINES, gl.UNSIGNED_SHORT, 0);
    // The chain lies over everyone else: it is what the opening is about.
    if (chain > 0.004) {
      common(lines);
      links(2, chainVao, inner.chain.count);
      if (playing) trips(3, chainVao, inner.chain.count);
    }
    you();
    if (now.chain > 0.004 && !f.bare) {
      placeFaces(view);
      onChain?.(faces, chain);
      faced = true;
    } else hideFaces();
  }

  /** Slower than 45 frames a second for a while: fewer pixels first, then fewer of the 125,000 dots. */
  const adapt = (dt: number) => {
    if (dt > 0.2) return;
    measured++;
    if (dt > 0.0222) slow++;
    if (measured < 50) return;
    if (slow > 30) {
      if (densityCap > 1) {
        densityCap = Math.max(1, Math.min(densityCap, density) * 0.75);
        resize();
      } else if (outerShare > 0.2) {
        outerShare *= 0.6;
      }
    }
    measured = 0;
    slow = 0;
  };

  function tick(time: number) {
    handle = 0;
    if (!shown || !width) return;
    const raw = last ? (time - last) / 1000 : 0.016;
    const dt = Math.min(raw, 0.05);
    last = time;
    if (playing && ready) adapt(raw);

    const before = shot;
    shot += (target - shot) * (1 - Math.exp(-dt * 9));
    if (Math.abs(target - shot) < 0.0008) shot = target;
    const i = Math.min(SHOTS.length - 2, Math.floor(shot));
    const share = shot - i;
    const a = SHOTS[i]!;
    const b = SHOTS[i + 1]!;
    for (const key of KEYS) now[key] = key === 'far' ? a.far * Math.pow(b.far / a.far, share) : a[key] + (b[key] - a[key]) * share;

    if (!ready) {
      if (shot !== before || shot !== target) handle = requestAnimationFrame(tick);
      else last = 0;
      return;
    }

    if (playing) {
      clock += dt;
      opening = Math.min(1, opening + dt / 1.9);
    }
    passed = dt;
    // What the network draws with is never switched, only faded: the far crowd arrives and thins out gradually.
    arrived = outerVao ? Math.min(1, playing ? arrived + dt / 0.8 : 1) : 0;
    crowdShown += (outerShare - crowdShown) * (1 - Math.exp(-dt * 1.5));

    // The example eases after the numbers beside it; a new run starts from a calm network.
    const follow = playing ? 1 - Math.exp(-dt * (need.wave < wave ? 7 : 3)) : 1;
    wave += (need.wave - wave) * follow;
    part += (need.part - part) * follow;

    if (!hand.held) {
      // Let go, it comes back to the chain's angle; a paused network stays as it was left.
      const back = playing ? Math.exp(-dt * 2) : 1;
      if (now.chain > 0.5) hand.yaw *= back;
      hand.tilt *= back;
    }
    // The opening is held at the angle the chain is laid out for and only sways; elsewhere the ball turns.
    const goal = Math.sin(clock * 0.32) * 0.13;
    if (playing) {
      const off = Math.atan2(Math.sin(goal - drift), Math.cos(goal - drift));
      const pace = 0.085 * (1 - now.chain) + Math.max(-0.9, Math.min(0.9, off * 1.8)) * now.chain;
      spin += (pace - spin) * (1 - Math.exp(-dt * 5));
      if (!hand.held) drift += spin * dt;
    } else if (now.chain > 0.5) {
      drift = goal;
    }
    draw();
    const settling = Math.abs(need.wave - wave) + Math.abs(need.part - part) > 0.001;
    if (playing || hand.held || settling || shot !== before || shot !== target) handle = requestAnimationFrame(tick);
    else last = 0;
  }

  const pictures = [
    loadPicture(crowdPhotos, crowdSheet, () => { paint(sheet, crowdPhotos); wake(); }),
    loadPicture(mark, '/logo.webp', () => { paint(logo, mark); wake(); }),
  ];
  recolor();
  resize();

  let idle = 0;
  const crowdIn = () => void uploadOuter().then(wake);
  function later() {
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(crowdIn, { timeout: 2500 });
    else idle = window.setTimeout(crowdIn, 600);
  }
  const prepare = () => void setup().catch((error) => {
    if (gone || gl.isContextLost()) return;
    console.warn(error);
    onReady?.(false);
  });
  prepare();

  const lost = (event: Event) => { event.preventDefault(); ready = false; cancelAnimationFrame(handle); handle = 0; };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', prepare);

  return {
    go(next, jump) {
      target = Math.max(0, Math.min(SHOTS.length - 1, next));
      if (jump) shot = target;
      wake();
    },
    setNeed(nextWave, nextPart) {
      need.wave = nextWave;
      need.part = nextPart;
      wake();
    },
    turn(by) {
      hand.held = !!by;
      if (by) {
        hand.yaw += by.x * 0.006;
        hand.tilt = Math.max(-0.7, Math.min(0.9, hand.tilt + by.y * 0.004));
      }
      wake();
    },
    setPlaying(next) {
      playing = next;
      if (!next) opening = 1;
      last = 0;
      wake();
    },
    setShown(next) {
      if (shown === next) return;
      shown = next;
      last = 0;
      if (next) wake();
      else {
        cancelAnimationFrame(handle);
        handle = 0;
        gl.clear(gl.COLOR_BUFFER_BIT);
        hideFaces();
      }
    },
    resize,
    destroy() {
      gone = true;
      for (const stop of pictures) stop();
      cancelAnimationFrame(handle);
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
      else clearTimeout(idle);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', prepare);
      // The same canvas may get a new network (React StrictMode), so its context stays and only what it holds goes.
      for (const free of held.splice(0)) free();
    },
  };
}
