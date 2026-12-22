/** The first-handshake scale on the network screen runs 1–150 (about the number of people one knows personally). */
export const SCALE_MIN = 1;
export const SCALE_MAX = 150;
/** The checkpoint on the scale and the reference factor for the 2nd handshake ("first × 50"). */
export const CHECKPOINT = 50;
/** The bar's goal: "Your network: N of 10 000". */
export const NETWORK_GOAL = 10_000;
/** Below this many people in the first handshake the quiet line names a count instead of a percent. */
export const PERCENT_FROM = 10;

/** The modelled network to the 3rd handshake when everyone knows `k` people: k, k², k³. */
export function modelRings(k: number): [number, number, number] {
  const n = Math.max(0, Math.round(k));
  return [n, n * n, n * n * n];
}

/** Clamps a value into the scale (the slider never leaves 1–150, the dot may sit at 0 for an empty network). */
export function clampScale(value: number, min = SCALE_MIN): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(SCALE_MAX, Math.max(min, Math.round(value)));
}

/**
 * A point of the scale as a share of the track (0–1). 0 sits at the start of the track: the dot of an
 * empty network is drawn there although the slider starts at 1.
 */
export function scaleShare(value: number): number {
  const v = Math.min(SCALE_MAX, Math.max(0, value));
  return v <= SCALE_MIN ? 0 : (v - SCALE_MIN) / (SCALE_MAX - SCALE_MIN);
}

/** The share of the network bar (0–1). */
export function networkShare(people: number, goal = NETWORK_GOAL): number {
  if (!Number.isFinite(people) || people <= 0 || goal <= 0) return 0;
  return Math.min(1, people / goal);
}

/**
 * The line under the bar: hidden when nobody is quiet; a count while the first handshake is small (under 10),
 * a percent from 10 people on. `why` adds «That is why your network is not growing» only when at least half of
 * the first handshake is quiet, judged on the counts, not the rounded percent (19 of 39 is not half, 20 is).
 */
export function quietLine(
  quiet: number,
  total: number,
): { kind: 'none' } | { kind: 'count'; count: number; total: number; why: boolean } | { kind: 'percent'; percent: number; why: boolean } {
  if (!(quiet > 0) || !(total > 0)) return { kind: 'none' };
  const why = quiet * 2 >= total;
  if (total < PERCENT_FROM) return { kind: 'count', count: quiet, total, why };
  // Never «0%» for someone quiet, nor «100%» while someone is not
  const raw = Math.round((quiet / total) * 100);
  return { kind: 'percent', percent: quiet < total ? Math.min(99, Math.max(1, raw)) : 100, why };
}

/** Where the slider starts: at the real number, or at the checkpoint for an empty network (its dot stays at 0). */
export function sliderStart(real: number): number {
  return real > 0 ? clampScale(real) : CHECKPOINT;
}

/**
 * Digits inside a translated label ("1st", Arabic "١") written with the same number format as the figures
 * beside it, so one card never mixes digit systems (Arabic "١ 39").
 */
export function localDigits(label: string, nf: Intl.NumberFormat): string {
  // Digit by digit, so an already formatted figure ("1,050") keeps its zeros and separators
  const digits = Array.from({ length: 10 }, (_, d) => nf.format(d));
  return label.replace(/[0-9\u0660-\u0669\u06F0-\u06F9]/g, (d) => digits[d.charCodeAt(0) & 0xf] ?? d);
}
