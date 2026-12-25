/**
 * The network on the home page: one WebGL2 canvas behind the words, driven by how far the reader has scrolled.
 * It is the app's graph (@so/graph-3d) told as a story: the same ball of handshake shells, the same scene colours,
 * the logo tile in the centre, the care rim on the people you know and the pulses that run along a chain. The app's
 * component keeps its own camera and layout and stops at a few hundred people, so this is a small renderer of its own:
 * everyone (points) and who brought whom (lines), and all 127,551 people cost a handful of draw calls.
 * The page tells it where the story is (`story`, 0..11, see SHOTS) and it eases there; labels are plain HTML that
 * follow a person on the canvas.
 */
import { FIRST, NEED_SUM, NODE_META, NODE_PLACE, OUTER_STRIDE, SECOND, buildDust, buildInner, buildOuter, type Inner } from './layout';

interface Shot {
  /** How many handshakes have joined, 0..3. */
  grow: number;
  /** Visibility of the third handshake. */
  outer: number;
  /** Distance and tilt of the camera (radians; 0 is edge-on). */
  far: number;
  tilt: number;
  /** You are one of many: ties between everyone, no centre. */
  mesh: number;
  /** Groups that do something together. */
  kinds: number;
  /** The dust of far people around the ball. */
  dust: number;
  /** Everyone who is not part of the current step steps back. */
  dim: number;
  /** You have reported a Need. */
  need: number;
  /** Share of the notifications already sent. */
  wave: number;
  /** Those who take part are marked, with the chain to you. */
  part: number;
  /** They come together around you. */
  seat: number;
  /** Turn to the angle this step is laid out for instead of drifting. */
  hold: number;
}

const base: Shot = { grow: 2, outer: 0, far: 4.3, tilt: 0.3, mesh: 0, kinds: 0, dust: 1, dim: 0, need: 0, wave: 0, part: 0, seat: 0, hold: 0 };
/** 0 opening, 1-4 how it grows, 5-6 one community, 7-10 a Need, 11 the way in. */
export const SHOTS: readonly Shot[] = [
  { ...base, far: 3.55, tilt: 0.24 },
  { ...base, grow: 0, far: 2.1, dust: 0 },
  { ...base, grow: 1, far: 2.85, dust: 0 },
  { ...base, grow: 2, far: 5, dust: 0 },
  { ...base, grow: 3, outer: 1, far: 7.9, tilt: 0.42, dust: 0 },
  { ...base, grow: 3, far: 5.1, tilt: 0.2, mesh: 1, hold: 0.6 },
  { ...base, grow: 3, far: 5.2, tilt: 0.06, mesh: 1, kinds: 1, dim: 0.8, hold: 1 },
  { ...base, grow: 3, far: 2.9, dim: 0.75, need: 1 },
  { ...base, grow: 3, far: 4.8, tilt: 0.34, dim: 0.8, need: 1, wave: 1, hold: 0.5 },
  { ...base, grow: 3, far: 4.7, tilt: 0.26, dim: 0.9, need: 1, wave: 1, part: 1, hold: 1 },
  { ...base, grow: 3, far: 2.35, tilt: 1.02, dim: 1, need: 1, wave: 1, part: 1, seat: 1, hold: 1, dust: 0.4 },
  { ...base, far: 4.4 },
];
const KEYS = Object.keys(base) as (keyof Shot)[];

/** The app camera's 50 degrees: close enough for a strong perspective. */
const FOCAL = 2.14;
const LINES = FIRST + SECOND;
const DUST = 900;
/** Half the logo tile: in the app it is 10 units in a ball of about 47 to the first shell. */
const TILE = 0.135;
/** Links that carry the everyday messages: everyone you know and every seventh person they know. */
const CHATS = Array.from({ length: LINES }, (_, i) => i + 1).filter((node) => node <= FIRST || node % 7 === 0);
/** Parts of a curved link, and points in the comet that runs along it. */
const BENDS = 14;
const COMET = 14;

const COMMON = /* glsl */ `#version 300 es
precision highp float;
uniform float uGrow, uFar, uDim, uWave, uPart, uSeat, uMesh, uKinds, uTime;
uniform vec2 uYaw, uTilt, uFocal, uShift, uView, uMaskDir, uMask, uLid;

float easeOut(float t) { return 1. - pow(1. - t, 3.); }
float joined(float level, float rnd) {
  return level < .5 ? 1. : easeOut(clamp((uGrow - (level - 1.) - rnd * .5) / .5, 0., 1.));
}
vec3 stand(vec3 p, vec3 among) { return mix(p, among, uMesh * uMesh * (3. - 2. * uMesh)); }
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
/* how far a message has come along a link: below 0 not sent, above 1 delivered */
float sent(float order) { return order < 0. || uWave < .001 ? -1. : (uWave * 1.3 - order) / .12; }
`;

const POINT_VS = /* glsl */ `${COMMON}
layout(location=0) in vec3 aPlace;
layout(location=1) in vec3 aFrom;
layout(location=2) in vec4 aMeta;
layout(location=3) in vec3 aSeat;
layout(location=4) in float aOwn;
layout(location=5) in vec3 aAmong;
layout(location=6) in vec3 aAmongFrom;
uniform vec3 uNode1, uNode2, uNode3, uBright, uGround, uRings;
uniform float uScale, uOuter;
out vec3 vColor; out float vAlpha; out float vRound; out float vRim; out float vHalo; out float vPx; out float vBlur; out float vRing;
void main() {
  float level = aMeta.x, rnd = aMeta.y < 0. ? aOwn : aMeta.y, order = aMeta.z, role = aMeta.w;
  float t = level > 3.5 ? 1. : joined(level, rnd);
  vec3 p = mix(stand(aFrom, aAmongFrom), stand(aPlace, aAmong), t);
  float taking = step(.75, role) * uPart;
  float grouped = aSeat.y * uKinds;
  float marked = max(taking, grouped);
  p = mix(p, vec3(aSeat.x, 0., aSeat.z), step(.75, role) * easeOut(clamp(uSeat * 1.5 - rnd * .5, 0., 1.)));
  vec3 v = look(sway(p));
  vec2 ndc = v.xy + uShift;

  float at = sent(order);
  float told = smoothstep(.8, 1., at);
  float flash = exp(-pow((at - 1.15) * 3., 2.));
  float size = level < 1.5 ? mix(.05, .034, uMesh) : level < 2.5 ? .0215 : level < 3.5 ? .0078 : .0085;
  size *= (1. + .25 * told + flash * .5) * mix(1., level < 1.5 ? 1.1 : 1.9, taking) * mix(1., level < 1.5 ? 1.2 : 1.85, grouped);
  size = mix(size, .055, step(.75, role) * uSeat);
  float px = size * uFocal.y * uView.y / v.z * uScale * (level < 2.5 ? mix(.3, 1., t) : 1.);

  vColor = level < 1.5 ? uNode1 : level < 2.5 ? uNode2 : uNode3;
  vColor = mix(vColor, uBright, marked);
  vRim = max(level < 1.5 && level > .5 ? 1. - uMesh * .6 : 0., max(told * (1. - uPart * (1. - step(.25, role))), marked));
  float keep = max(max(told, grouped), step(.25, role) * uPart);
  float alpha = level < 1.5 ? uRings.x : level < 2.5 ? uRings.y : uRings.z;
  alpha = mix(alpha, 1., max(told, marked));
  alpha *= mix(1., .22, uDim * (1. - keep));
  alpha *= mix(1., .2, uPart * told * (1. - step(.25, role)));
  alpha *= 1. - uSeat * (1. - step(.75, role)) * step(level, 3.5);
  alpha *= level > 2.5 ? uOuter : 1.;
  alpha *= smoothstep(0., .12, t);
  alpha *= depth(v.z);
  // Out of focus: the nearest and the farthest people go soft, so the ball reads as deep.
  float near = max(0., .52 - v.z / uFar) * 3., back = max(0., v.z / uFar - 1.12) * .9;
  vBlur = clamp((near + back) * (1. - marked), 0., .85) * step(level, 2.5);
  px *= 1. + vBlur * .5;
  alpha *= 1. - vBlur * .5;
  vRound = smoothstep(4., 11., px);
  float thin = clamp(px / 1.6, 0., 1.);
  // A ball does not let the links behind it show through: it fades towards the scene colour instead.
  float solid = vRound * (1. - vBlur) * (1. - uDim * (1. - keep)) * (1. - uPart * (1. - step(.25, role)));
  vColor = mix(vColor, mix(uGround, vColor, clamp(alpha, 0., 1.)), solid);
  vAlpha = mix(alpha, smoothstep(0., .22, alpha), solid) * veil(ndc, v.z) * (px < 1.6 ? thin * thin : 1.);
  px = max(px, 1.6);
  vHalo = marked * (1. - uSeat * .7);
  vRing = taking * (1. - uSeat);
  float grown = vHalo > .01 ? 3. : 1.;
  gl_PointSize = min(px * grown + 1., 1000.);
  vPx = gl_PointSize;
  gl_Position = vAlpha < .004 ? vec4(2., 2., 2., 1.) : vec4(ndc, 0., 1.);
}`;

const POINT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec3 uCare;
uniform float uShine, uBeat;
in vec3 vColor; in float vAlpha; in float vRound; in float vRim; in float vHalo; in float vPx; in float vBlur; in float vRing;
out vec4 color;
void main() {
  vec2 q = gl_PointCoord * 2. - 1.;
  float soft = 3. / vPx, glow = 0.;
  if (vHalo > .01) {
    float r = length(q);
    float at = .54 + .08 * uBeat;
    glow = (1. - smoothstep(soft * .4, soft * 1.4, abs(r - at))) * .5 * vRing + pow(max(0., 1. - r), 2.) * .5;
    glow *= vHalo;
    q *= 3.; soft *= 3.;
  }
  float r = length(q);
  float cover = 1. - smoothstep(1. - max(soft, vBlur), 1., r);
  vec3 n = vec3(q, sqrt(max(0., 1. - r * r)));
  // Outside the ball there is only its halo: no surface to light.
  float light = min(dot(n, normalize(vec3(-.5, -.68, .54))), 1.) * step(r, 1.);
  // The same flat colour as in the app, given a body: a lit side, a soft shadow side and a small highlight.
  vec3 c = vColor * mix(1., .66 + .46 * max(light, 0.) + .1 * n.z, vRound);
  float shown = vRound * (1. - vBlur);
  c += pow(max(light, 0.), 22.) * uShine * shown;
  // Care rim of the people you know (graph-3d DOT_FRAGMENT), here as light around the edge of the ball.
  float band = mix(smoothstep(.52, .7, r), smoothstep(.45, .92, r), vRound);
  c = mix(c, uCare, max(band * vRim, step(1., r)));
  float a = max(cover, glow) * vAlpha;
  color = vec4(mix(c, uCare, smoothstep(cover, cover + .02, glow)) * a, a);
}`;

const LINE_VS = /* glsl */ `${COMMON}
layout(location=0) in vec3 aTo;
layout(location=1) in vec3 aFrom;
layout(location=2) in vec4 aMeta;
layout(location=3) in vec3 aSeat;
layout(location=5) in vec3 aAmongTo;
layout(location=6) in vec3 aAmongFrom;
uniform float uMode, uScale, uLink, uBends;
out float vAlong; out float vAcross; out float vHalf; out float vAlpha; out float vTold; out float vCare;
/* uMode: 0 who brought whom, 1 chains to those who take part, 2 acquaintances between branches, 3 seats around you */
void main() {
  float along = float(gl_VertexID >> 1) / uBends, side = float(gl_VertexID & 1) * 2. - 1.;
  float level = aMeta.x, rnd = aMeta.y, order = aMeta.z, role = aMeta.w;
  float t = uMode > 1.5 || uMode == 1. ? 1. : joined(level, rnd);
  vec3 from = stand(aFrom, aAmongFrom), to = mix(from, stand(aTo, aAmongTo), t);
  if (uMode > 2.5) { from = vec3(0.); to = mix(to, vec3(aSeat.x, 0., aSeat.z), easeOut(clamp(uSeat * 1.5 - rnd * .5, 0., 1.))); }
  else if (uMode > 1.5) to = mix(from, to, easeOut(clamp(mix(uMesh, uKinds, role) * 1.6 - rnd * .6, 0., 1.)));
  from = sway(from); to = sway(to);
  float step1 = .5 / uBends;
  vec3 here = uMode == 1. ? bend(from, to, along) : mix(from, to, along);
  vec3 before = uMode == 1. ? bend(from, to, along - step1) : from, after = uMode == 1. ? bend(from, to, along + step1) : to;
  vec3 v = look(here), a = look(before), b = look(after);
  vec2 dir = (b.xy - a.xy) * uView; dir /= max(length(dir), .001);
  float chain = step(.25, role) * uPart;
  float alpha; vHalf = .5; vCare = 0.;
  if (uMode < .5) {
    alpha = level < 1.5 ? .62 : uLink;
    vCare = level < 1.5 ? 1. - uMesh : 0.;
    alpha *= mix(1., level < 1.5 ? .22 : .5, uMesh);
    alpha *= mix(1., .3, uDim) * (1. - .7 * uPart * (1. - step(.25, role))) * (1. - chain);
    vHalf = level < 1.5 ? .7 : .5;
  } else if (uMode < 1.5) { alpha = .95 * uPart; vCare = 1.; vHalf = 1.1; }
  else if (uMode < 2.5) { alpha = mix(uLink * 1.7 * uMesh * (1. - .75 * uKinds), .9 * uKinds, role); vCare = role; vHalf = mix(.5, 1.1, role); }
  else { alpha = uSeat * .85; vCare = 1.; vHalf = .9; }
  if (uMode < 2.5) alpha *= 1. - uSeat;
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
uniform float uPart;
uniform vec2 uView, uMaskDir, uMask, uLid;
in float vAlong; in float vAcross; in float vHalf; in float vAlpha; in float vTold; in float vCare;
out vec4 color;
void main() {
  float cover = 1. - smoothstep(vHalf - .5, vHalf + .5, abs(vAcross));
  float told = vTold > 0. ? step(vAlong, vTold) : 0.;
  float a = cover * mix(vAlpha, max(vAlpha, .5 * (1. - .8 * uPart)) * step(.001, vAlpha), told);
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
layout(location=5) in vec3 aAmongTo;
layout(location=6) in vec3 aAmongFrom;
/* uTrip: 0 people are told, 1 those who take part answer, 2 people simply keep in touch */
uniform float uScale, uTrip;
out float vA;
void main() {
  float tail = float(gl_VertexID) / ${COMET - 1}.;
  float level = aMeta.x, at, on;
  if (uTrip > 1.5) {
    float turn = uTime * .11 + aMeta.y * 13.;
    at = fract(turn) * 4. - tail * .22;
    // Each trip picks other links; every second one runs the other way.
    float lot = fract(sin(floor(turn) * 12.9 + aMeta.y * 917.) * 43758.5);
    on = step(0., at) * step(at, 1.) * step(lot, level < 1.5 ? .3 : .25) * (1. - uDim) * (1. - uMesh) * joined(level, aMeta.y);
    if (fract(lot * 57.) > .5) at = 1. - at;
  } else if (uTrip > .5) {
    // One trip: from the person to whoever connects you, then on to you, then a rest.
    float cycle = fract(uTime * .2 + aMeta.y) * 1.5;
    float own = level > 1.5 ? cycle / .5 : (cycle - .5) / .5;
    at = 1. - (own - tail * .3);
    on = step(0., at) * step(at, 1.) * uPart * (1. - uSeat);
  } else {
    at = sent(aMeta.z) - tail * .3;
    on = step(0., at) * step(at, 1.);
  }
  at = clamp(at, 0., 1.);
  vec3 a = sway(stand(aFrom, aAmongFrom)), b = sway(stand(aTo, aAmongTo));
  vec3 v = look(uTrip > .5 && uTrip < 1.5 ? bend(a, b, at) : mix(a, b, at));
  vec2 ndc = v.xy + uShift;
  vA = on * pow(1. - tail, 1.4) * min(1., min(at, 1. - at) * 9.) * (level < 1.5 ? smoothstep(.13, .3, at) : 1.) * veil(ndc, v.z) * depth(v.z);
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
  /** Where labels may stand. */
  area: { left: number; right: number; top: number; bottom: number };
  /** The floating buttons over it. */
  dock: { left: number; right: number; top: number; bottom: number };
}

export interface Label {
  el: HTMLElement;
  /** Node index. */
  node: number;
  /** -1 above the person, 1 below, 0 on the side away from you. */
  side: 1 | -1 | 0;
  /** Stands further out along the line from you to the person. */
  outward?: boolean;
  /** Story positions at which the label shows. */
  from: number;
  to: number;
}

export interface NetworkOptions {
  canvas: HTMLCanvasElement;
  /** Element the colour tokens are read from. */
  root: HTMLElement;
  frame: (story: number) => Frame;
  /** Eased story position, every drawn frame. */
  onStory?: (story: number, wave: number) => void;
  /** Everyone has a place, so labels can be set; `false`: the driver refused the scene and the canvas stays empty. */
  onReady?: (ready: boolean) => void;
}

export interface Network {
  go: (story: number, jump?: boolean) => void;
  setLabels: (labels: Label[]) => void;
  setPlaying: (playing: boolean) => void;
  setShown: (shown: boolean) => void;
  resize: () => void;
  recolor: () => void;
  destroy: () => void;
  readonly taking: readonly number[];
  readonly groups: readonly number[];
  readonly chain: { near: number; far: number };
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
 * The scene is prepared in pieces, so the page never freezes; until it is ready only the words follow the story.
 */
export function createNetwork({ canvas, root, frame, onStory, onReady }: NetworkOptions): Network | null {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!context) return null;
  const gl = context;
  let inner: Inner;
  let points: ReturnType<typeof program>;
  let lines: ReturnType<typeof program>;
  let comets: ReturnType<typeof program>;
  let tile: ReturnType<typeof program>;
  let logo: WebGLTexture | null = null;
  let order: WebGLBuffer | null = null;
  let dustVao: WebGLVertexArrayObject;
  let pathVao: WebGLVertexArrayObject;
  let emptyVao: WebGLVertexArrayObject;
  let chatVao: WebGLVertexArrayObject;
  let innerVao: WebGLVertexArrayObject;
  let tiesVao: WebGLVertexArrayObject;
  let lineVao: WebGLVertexArrayObject;
  let directVao: WebGLVertexArrayObject;
  let outerVao: WebGLVertexArrayObject | null = null;
  let outerCount = 0;
  let outerShare = 1;
  let gone = false;
  let ready = false;
  /** Counts the preparations: a context that was lost and restored starts a new one. */
  let runs = 0;
  const stale = (run: number) => gone || run !== runs || gl.isContextLost();

  const attribute = (index: number, size: number, stride: number, offset: number, divisor: number) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(index, divisor);
  };
  const buffer = (data: Float32Array) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  };
  const nodes = (divisor: number, list?: number[], from: { place: Float32Array; meta: Float32Array; seat?: Float32Array } = inner) => {
    const pick = (data: Float32Array, size: number) => {
      if (!list) return data;
      const out = new Float32Array(list.length * size);
      list.forEach((node, i) => out.set(data.subarray(node * size, (node + 1) * size), i * size));
      return out;
    };
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    buffer(pick(from.place, NODE_PLACE));
    attribute(0, 3, NODE_PLACE, 0, divisor);
    attribute(1, 3, NODE_PLACE, 3, divisor);
    attribute(5, 3, NODE_PLACE, 6, divisor);
    attribute(6, 3, NODE_PLACE, 9, divisor);
    buffer(pick(from.meta, NODE_META));
    attribute(2, 4, NODE_META, 0, divisor);
    if (from.seat) {
      buffer(pick(from.seat, 3));
      attribute(3, 3, 3, 0, divisor);
    }
    return vao;
  };
  const uploadOuter = async () => {
    const run = runs;
    const outer = await buildOuter(inner, pause);
    if (stale(run)) return;
    const vao = gl.createVertexArray()!;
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
  const seen = { yaw: NaN, tilt: 0, mesh: 0 };
  /** Everyone but you, farthest first, so a nearer person covers a farther one. */
  const sorted = Uint16Array.from({ length: LINES }, (_, i) => i + 1);
  const away = new Float32Array(LINES + 1);
  const mark = new Image();
  const paintLogo = () => {
    if (gone || !logo || gl.isContextLost()) return;
    gl.bindTexture(gl.TEXTURE_2D, logo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mark);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  };
  const setup = async () => {
    const run = ++runs;
    ready = false;
    logo = null;
    await pause();
    if (stale(run)) return;
    // All four shaders at once: the driver can work on them side by side while the page goes on.
    const compiled = ([[POINT_VS, POINT_FS], [LINE_VS, LINE_FS], [COMET_VS, COMET_FS], [TILE_VS, TILE_FS]] as const)
      .map(([vs, fs]) => compile(gl, vs, fs));
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    if (!inner) {
      await pause();
      if (gone) return;
      inner = buildInner();
      chainAngle = Math.atan2(inner.place[inner.chain.far * NODE_PLACE + 2]!, inner.place[inner.chain.far * NODE_PLACE]!);
      onReady?.(true);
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
    order = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, order);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sorted, gl.DYNAMIC_DRAW);
    dustVao = gl.createVertexArray()!;
    gl.bindVertexArray(dustVao);
    buffer(buildDust(DUST));
    attribute(0, 3, 3, 0, 0);
    pathVao = nodes(1, undefined, inner.paths);
    emptyVao = gl.createVertexArray()!;
    chatVao = nodes(1, CHATS);
    seen.yaw = NaN;
    logo = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, logo);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    if (mark.complete && mark.naturalWidth) paintLogo();
    lineVao = nodes(1, Array.from({ length: LINES }, (_, i) => LINES - i));
    directVao = nodes(1, inner.taking);
    tiesVao = nodes(1, undefined, inner.ties);
    outerVao = null;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    ready = true;
    wake();
    later();
  };

  // ---------- colours ----------
  type Rgb = [number, number, number];
  let colors: Record<'uNode1' | 'uNode2' | 'uNode3' | 'uCare' | 'uBright' | 'uLine' | 'uGround' | 'uOn' | 'uCore', Rgb>;
  /** Opacity of a dot by handshake, of a link, and the strength of the highlight (graph-3d depthAlpha and palette). */
  let scene = { rings: [1, 0.62, 0.5] as Rgb, link: 0.12, shine: 0.5, halo: 0.3 };
  const recolor = () => {
    const style = getComputedStyle(root);
    const token = (name: string): Rgb => {
      const [r = 0, g = 0, b = 0] = style.getPropertyValue(`--so-${name}`).trim().split(/\s+/).map(Number);
      return [r / 255, g / 255, b / 255];
    };
    const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const dark = document.documentElement.classList.contains('dark');
    const care = token('care-scene');
    colors = {
      uNode1: mix(token('node-1'), care, dark ? 0.16 : 0.42),
      uNode2: mix(token('node-2'), care, dark ? 0.28 : 0.38),
      uNode3: mix(token('node-3'), care, dark ? 0.55 : 0.58),
      uCare: care,
      uBright: token('care-bright'),
      uLine: mix(token('node-1'), care, 0.45),
      uGround: token('scene'),
      uOn: token('white-rgb'),
      uCore: dark ? token('white-rgb') : token('care-scene'),
    };
    scene = dark ? { rings: [1, 0.72, 0.6], link: 0.14, shine: 0.35, halo: 0.3 } : { rings: [1, 0.72, 0.8], link: 0.16, shine: 0.5, halo: 0.12 };
    wake();
  };

  // ---------- state ----------
  let width = 0;
  let height = 0;
  let density = 1;
  let densityCap = 2;
  let target = 0;
  let story = 0;
  let playing = true;
  let shown = true;
  let drift = 0.5;
  let clock = 0;
  let spin = 0.085;
  let arrived = 0;
  let crowdShown = 1;
  let opening = 0;
  let last = 0;
  let handle = 0;
  let labels: Label[] = [];
  let dirty = true;
  /** Label widths, so a frame never asks the page for its layout. */
  let widths = new WeakMap<HTMLElement, { text: string; width: number; height: number }>();
  /** When each label was last on. */
  const left = new WeakMap<HTMLElement, number>();
  let slow = 0;
  let measured = 0;
  const now: Shot = { ...SHOTS[0]! };
  let chainAngle = 0;

  const wake = () => {
    dirty = true;
    if (!handle && shown && !gone) handle = requestAnimationFrame(tick);
  };

  const resize = () => {
    const box = canvas.getBoundingClientRect();
    width = box.width;
    height = box.height;
    widths = new WeakMap();
    density = Math.min(window.devicePixelRatio || 1, densityCap);
    canvas.width = Math.max(1, Math.round(width * density));
    canvas.height = Math.max(1, Math.round(height * density));
    wake();
  };

  const tileSize = () => TILE * (1 - 0.3 * now.mesh);

  const sort = (view: { yaw: number }) => {
    const mesh = now.mesh * now.mesh * (3 - 2 * now.mesh);
    const kx = Math.sin(view.yaw) * Math.cos(now.tilt);
    const ky = Math.sin(now.tilt);
    const kz = Math.cos(view.yaw) * Math.cos(now.tilt);
    const p = inner.place;
    for (let node = 1; node <= LINES; node++) {
      const at = node * NODE_PLACE;
      const x = p[at]! + (p[at + 6]! - p[at]!) * mesh;
      const y = p[at + 1]! + (p[at + 7]! - p[at + 1]!) * mesh;
      const z = p[at + 2]! + (p[at + 8]! - p[at + 2]!) * mesh;
      away[node] = x * kx + y * ky + z * kz;
    }
    // The order changes little from frame to frame, and the browser's sort is quick on nearly sorted lists.
    sorted.sort((a, b) => away[a]! - away[b]!);
  };

  /** The same maths as the shader, for one person: where their label goes. */
  const locate = (node: number, view: { yaw: number; focalX: number; focalY: number; shiftX: number; shiftY: number }) => {
    const at = node * NODE_PLACE;
    const seat = inner.meta[node * NODE_META + 3] === 1 ? 1 - Math.pow(1 - Math.min(1, Math.max(0, now.seat * 1.5 - inner.meta[node * NODE_META + 1]! * 0.5)), 3) : 0;
    const mesh = now.mesh * now.mesh * (3 - 2 * now.mesh);
    const along = (axis: number, to: number) => {
      const own = inner.place[at + axis]!;
      const stand = own + (inner.place[at + 6 + axis]! - own) * mesh;
      return stand + (to - stand) * seat;
    };
    const x = along(0, inner.seat[node * 3]!);
    const y = along(1, 0);
    const z = along(2, inner.seat[node * 3 + 2]!);
    const rx = x * Math.cos(view.yaw) - z * Math.sin(view.yaw);
    const rz = x * Math.sin(view.yaw) + z * Math.cos(view.yaw);
    const up = y * Math.cos(now.tilt) - rz * Math.sin(now.tilt);
    const d = now.far - (y * Math.sin(now.tilt) + rz * Math.cos(now.tilt));
    return {
      x: ((rx * view.focalX) / d + view.shiftX + 1) * 0.5 * width,
      y: (1 - ((up * view.focalY) / d + view.shiftY)) * 0.5 * height,
      radius: ((node ? 0.06 : tileSize() * 1.25) * view.focalY * height * 0.5) / d,
    };
  };

  function draw() {
    const f = frame(story);
    // The shots are framed for a square of `room` pixels around the centre.
    const view = {
      yaw: drift,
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

    const common = ({ p, loc }: ReturnType<typeof program>) => {
      gl.useProgram(p);
      gl.uniform1f(loc('uGrow'), grow);
      gl.uniform1f(loc('uFar'), now.far);
      gl.uniform1f(loc('uDim'), now.dim);
      gl.uniform1f(loc('uWave'), now.wave);
      gl.uniform1f(loc('uPart'), now.part);
      gl.uniform1f(loc('uSeat'), now.seat);
      gl.uniform1f(loc('uMesh'), now.mesh);
      gl.uniform1f(loc('uKinds'), now.kinds);
      gl.uniform1f(loc('uTime'), clock);
      gl.uniform2f(loc('uYaw'), Math.cos(view.yaw), Math.sin(view.yaw));
      gl.uniform2f(loc('uTilt'), Math.cos(now.tilt), Math.sin(now.tilt));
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
    gl.uniform1f(points.loc('uShine'), scene.shine);
    gl.uniform1f(points.loc('uBeat'), beat);
    const crowd = (vao: WebGLVertexArrayObject, level: number, shown: number, count: number) => {
      gl.bindVertexArray(vao);
      gl.vertexAttrib4f(2, level, -1, -1, 0);
      gl.vertexAttrib3f(3, 0, 0, 0);
      gl.uniform1f(points.loc('uOuter'), shown);
      gl.uniform1f(points.loc('uMesh'), 0);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.uniform1f(points.loc('uMesh'), now.mesh);
    };
    if (now.dust > 0.004) crowd(dustVao, 4, now.dust * opening, DUST);
    if (outerVao && now.outer > 0.004 && grow > 2) crowd(outerVao, 3, now.outer * arrived, Math.floor(outerCount * crowdShown));

    common(lines);
    gl.uniform1f(lines.loc('uScale'), density);
    gl.uniform1f(lines.loc('uLink'), scene.link);
    const links = (mode: number, vao: WebGLVertexArrayObject, count: number) => {
      const bends = mode === 1 ? BENDS : 1;
      gl.uniform1f(lines.loc('uMode'), mode);
      gl.uniform1f(lines.loc('uBends'), bends);
      gl.bindVertexArray(vao);
      gl.vertexAttrib3f(3, 0, 0, 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (bends + 1) * 2, count);
    };
    links(0, lineVao, LINES);
    if (now.mesh > 0.004) links(2, tiesVao, inner.ties.count);
    if (now.part > 0.004 && now.seat < 0.996) links(1, pathVao, inner.paths.count);
    if (now.seat > 0.004) links(3, directVao, inner.taking.length);

    const you = () => {
      common(tile);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, logo);
      gl.uniform1i(tile.loc('uLogo'), 0);
      const mesh = now.mesh * now.mesh * (3 - 2 * now.mesh);
      gl.uniform3f(tile.loc('uPlace'), inner.place[6]! * mesh, inner.place[7]! * mesh, inner.place[8]! * mesh);
      gl.uniform1f(tile.loc('uSize'), tileSize() * scale);
      gl.uniform1f(tile.loc('uAsk'), now.need * (1 - now.seat));
      gl.uniform1f(tile.loc('uHalo'), scene.halo);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // Under the people, as in the app: a message dips behind whoever it passes.
    const trip = now.part > 0.004 ? 1 : now.wave > 0.001 ? 0 : 2;
    if (playing && (trip === 2 ? now.dim < 0.996 && now.mesh < 0.996 && grow > 0 : trip ? now.seat < 0.996 : now.wave < 0.999)) {
      common(comets);
      gl.uniform1f(comets.loc('uScale'), density);
      const back = trip === 1;
      gl.uniform1f(comets.loc('uTrip'), trip);
      gl.bindVertexArray(back ? pathVao : trip ? chatVao : lineVao);
      gl.drawArraysInstanced(gl.POINTS, 0, COMET, back ? inner.paths.count : trip ? CHATS.length : LINES);
    }

    const turned = Math.abs(view.yaw - seen.yaw) + Math.abs(now.tilt - seen.tilt) + Math.abs(now.mesh - seen.mesh);
    const resort = !(turned <= 0.012);
    if (resort) {
      seen.yaw = view.yaw;
      seen.tilt = now.tilt;
      seen.mesh = now.mesh;
      sort(view);
    }
    gl.useProgram(points.p);
    gl.bindVertexArray(innerVao);
    if (resort) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, sorted);
    gl.uniform1f(points.loc('uOuter'), 1);
    gl.drawElements(gl.POINTS, LINES, gl.UNSIGNED_SHORT, 0);
    you();

    const time = performance.now();
    for (const label of labels) {
      const on = story > label.from && story < label.to;
      label.el.classList.toggle('on', on);
      // A label that fades out still goes with its person
      if (on) left.set(label.el, time);
      else if (!dirty && time - (left.get(label.el) ?? -1e9) > 350) continue;
      const at = locate(label.node, view);
      const side = label.side || (at.y < f.y ? -1 : 1);
      const text = label.el.textContent ?? '';
      let box = widths.get(label.el);
      if (box?.text.length !== text.length) {
        box = { text, width: label.el.offsetWidth, height: label.el.offsetHeight };
        widths.set(label.el, box);
      }
      const half = box.width / 2;
      let x = at.x;
      // `top` is the edge that touches the person: `side` -1 labels are lifted by their own height in CSS
      let top = at.y + side * (at.radius * scale + (label.side ? 9 : 16)) - (label.side || side > 0 ? 0 : box.height);
      if (label.outward) {
        const away = Math.hypot(at.x - f.x, at.y - f.y) || 1;
        const ux = (at.x - f.x) / away;
        const uy = (at.y - f.y) / away;
        const reach = at.radius * scale + 8 + Math.abs(ux) * half + Math.abs(uy) * box.height * 0.5;
        x = at.x + ux * reach;
        top = at.y + uy * reach - box.height / 2;
      }
      if (label.side === 0) top = Math.max(f.area.top, Math.min(f.area.bottom - box.height, top));
      let { left: from, right: to } = f.area;
      if (top < f.dock.bottom + 6 && top + box.height > f.dock.top - 6) {
        if (f.dock.left > width / 2) to = Math.min(to, f.dock.left - 8);
        else from = Math.max(from, f.dock.right + 8);
      }
      if (label.node) x = Math.min(to - half, Math.max(from + half, x));
      label.el.style.transform = `translate3d(${x.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
    }
    onStory?.(story, now.wave);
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

    const before = story;
    story += (target - story) * (1 - Math.exp(-dt * 9));
    if (Math.abs(target - story) < 0.0008) story = target;
    const i = Math.min(SHOTS.length - 2, Math.floor(story));
    const part = story - i;
    const a = SHOTS[i]!;
    const b = SHOTS[i + 1]!;
    for (const key of KEYS) now[key] = key === 'far' ? a.far * Math.pow(b.far / a.far, part) : a[key] + (b[key] - a[key]) * part;

    // The message leaves once the camera has stepped back: up close every person who lights up would be a big ball
    if (i === 7) now.wave = Math.min(1, Math.max(0, (part - 0.4) / 0.6));

    if (!ready) {
      onStory?.(story, now.wave);
      if (story !== before || story !== target) handle = requestAnimationFrame(tick);
      else last = 0;
      return;
    }

    let turning = false;
    let pace = playing ? 0.085 * (1 - now.hold) : 0;
    if (playing) {
      clock += dt;
      opening = Math.min(1, opening + dt / 1.9);
    }
    // What the network draws with is never switched, only faded: the far crowd arrives and thins out gradually.
    arrived = outerVao ? Math.min(1, playing ? arrived + dt / 0.8 : 1) : 0;
    crowdShown += (outerShare - crowdShown) * (1 - Math.exp(-dt * 1.5));
    if (now.hold > 0) {
      // The nearest turn that brings the groups, or later the example chain, to where their labels have room.
      const goal = story < 7 ? 0 : Math.PI * 0.2 - chainAngle;
      const off = Math.atan2(Math.sin(goal - drift), Math.cos(goal - drift));
      turning = Math.abs(off) > 0.002;
      if (playing) pace += Math.max(-0.9, Math.min(0.9, off * 1.8)) * now.hold;
      else drift += off * now.hold;
    }
    spin += (pace - spin) * (1 - Math.exp(-dt * 5));
    if (playing) drift += spin * dt;
    draw();
    dirty = false;
    if (playing || turning || story !== before || story !== target) handle = requestAnimationFrame(tick);
    else last = 0;
  }

  mark.onload = () => { paintLogo(); wake(); };
  mark.src = '/logo.webp';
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
  const theme = new MutationObserver(recolor);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  return {
    get taking() { return inner.taking; },
    get groups() { return inner.groups; },
    get chain() { return inner.chain; },
    go(next, jump) {
      target = Math.max(0, Math.min(SHOTS.length - 1, next));
      if (jump) story = target;
      wake();
    },
    setLabels(next) {
      labels = next;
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
      else { cancelAnimationFrame(handle); handle = 0; }
    },
    resize,
    recolor,
    destroy() {
      gone = true;
      cancelAnimationFrame(handle);
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
      else clearTimeout(idle);
      theme.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', prepare);
    },
  };
}

export { NEED_SUM };
