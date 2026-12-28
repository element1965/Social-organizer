/**
 * The numbers behind the home page's example (the author's mockup V6, function `build`): how a network of a given size
 * hears about a need, wave by wave, and how the intentions add up. Plain data; components/home/Demo.tsx plays it.
 */
export const INTENTIONS = [1, 3, 5, 10, 50] as const;
/** The order in which intentions of different sizes come in, as indexes of INTENTIONS. */
const ORDER = [0, 2, 1, 0, 3, 2, 1, 4, 0, 2] as const;
/** One person in ten who hears about the need takes part. */
const TAKES_PART = 0.1;
/** Hours between two waves. */
export const WAVE_HOURS = 12;
export const GOALS = { emergency: 10_000, regular: 1_000 } as const;
export type NeedKind = keyof typeof GOALS;

/** People at the first four handshakes if everyone knows `known` people nobody else has added, and all of them together. */
export function handshakes(known: number): { rows: number[]; total: number } {
  const rows = [known, known ** 2, known ** 3, known ** 4];
  return { rows, total: rows.reduce((sum, count) => sum + count, 0) };
}

export interface Moment {
  /** Declared so far. */
  sum: number;
  /** People told so far. */
  sent: number;
  /** People willing to participate. */
  people: number;
  /** How many intentions of each size, in the order of INTENTIONS. */
  mix: number[];
  /** Waves sent; 0 before the first. */
  wave: number;
  /** People told in the latest wave. */
  told: number;
}

export interface Wave {
  hours: number;
  /** Declared when the wave went out. */
  sum: number;
  told: number;
}

/** `mine`: the visitor's own intention when they play the person who got the notification; undefined when the need is theirs. */
export function runNeed(goal: number, network: number, mine?: number): { moments: Moment[]; waves: Wave[] } {
  const asked = mine !== undefined;
  const mix = INTENTIONS.map((value) => (mine && value === mine ? 1 : 0) as number);
  let sum = mine ?? 0;
  let people = mine ? 1 : 0;
  let sent = 0;
  let wave = 0;
  let told = 0;
  const waves: Wave[] = [];
  const moments: Moment[] = [{ sum, sent: asked ? Math.min(network, goal) : 0, people, mix: [...mix], wave, told }];
  const note = () => moments.push({ sum, sent, people, mix: [...mix], wave, told });
  while (sum < goal && sent < network) {
    told = Math.min(wave ? goal - sum : goal, network - sent);
    waves.push({ hours: wave * WAVE_HOURS, sum, told });
    sent += told;
    wave++;
    const limit = Math.floor((sent - (asked ? 1 : 0)) * TAKES_PART + 1e-9) + (mine ? 1 : 0);
    note();
    while (people < limit && sum < goal) {
      let size: number = ORDER[people % ORDER.length]!;
      while (INTENTIONS[size]! > goal - sum) size--;
      sum += INTENTIONS[size]!;
      mix[size]!++;
      people++;
      if (people === limit || sum === goal || people % Math.max(1, Math.ceil(limit / 14)) === 0) note();
    }
  }
  return { moments, waves };
}
