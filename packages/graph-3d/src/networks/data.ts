/**
 * The answer of `cluster.map`, unpacked for the picture and for the lists beside it.
 * No three.js here: the page can show its totals and lists before the 3D code has arrived.
 */
export { networkColor } from '../palette.js';

export interface NetworksAnswer {
  ids: string[];
  names: Array<string | null>;
  networks: Array<{ size: number; people: number; root: number }>;
  links: number[];
  people: number;
  alone: number;
}

export interface NetworkInfo {
  index: number;
  /** Positions `start` to `start + size - 1` */
  start: number;
  size: number;
  /** Living people */
  people: number;
  /** The member it is named after */
  root: number;
  /** The living member with the most direct connections: who ties the network together */
  hub: number;
}

export interface NetworksData {
  ids: string[];
  names: Array<string | null>;
  networks: NetworkInfo[];
  /** Position → network; the people without links have `networks.length` */
  networkOf: Int32Array;
  /** Pairs of positions */
  links: Int32Array;
  degree: Int32Array;
  /** Living people */
  people: number;
  alone: number;
  /** Everybody a person is linked to, best connected first */
  neighbours: (person: number) => number[];
}

/** One result per answer: the scene keeps its layout and camera with it, so a second visit starts where the first ended */
const read = new WeakMap<NetworksAnswer, NetworksData>();

export function readNetworks(answer: NetworksAnswer): NetworksData {
  let data = read.get(answer);
  if (!data) {
    data = unpack(answer);
    read.set(answer, data);
  }
  return data;
}

function unpack(answer: NetworksAnswer): NetworksData {
  const { ids, names, people, alone } = answer;
  const count = ids.length;
  const degree = new Int32Array(count);
  const pairs: number[] = [];
  for (let at = 0; at < answer.links.length;) {
    const from = answer.links[at++]!;
    let to = from;
    for (let left = answer.links[at++]!; left > 0; left--) {
      to += answer.links[at++]!;
      pairs.push(from, to);
      degree[from]!++;
      degree[to]!++;
    }
  }

  const first = new Int32Array(count + 1);
  for (let i = 0; i < count; i++) first[i + 1] = first[i]! + degree[i]!;
  const next = first.slice(0, count);
  const ends = new Int32Array(pairs.length);
  for (let l = 0; l < pairs.length; l += 2) {
    ends[next[pairs[l]!]!++] = pairs[l + 1]!;
    ends[next[pairs[l + 1]!]!++] = pairs[l]!;
  }

  const networkOf = new Int32Array(count).fill(answer.networks.length);
  let start = 0;
  const networks = answer.networks.map((network, index): NetworkInfo => {
    networkOf.fill(index, start, start + network.size);
    let hub = network.root;
    for (let i = start; i < start + network.size; i++) {
      if (names[i] !== null && (names[hub] === null || degree[i]! > degree[hub]!)) hub = i;
    }
    // The member it is named after may have left while the answer was being made
    const root = names[network.root] === null ? hub : network.root;
    const info = { ...network, root, index, start, hub };
    start += network.size;
    return info;
  });

  return {
    ids, names, networks, networkOf, links: Int32Array.from(pairs), degree, people, alone,
    neighbours: (person) => Array.from(ends.subarray(first[person]!, first[person + 1]!)).sort((a, b) => degree[b]! - degree[a]! || a - b),
  };
}
