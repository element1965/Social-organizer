import type { PrismaClient } from '@so/db';
import { findComponents } from './cluster.service.js';
import { getGraph } from './graph-cache.service.js';

/**
 * Every network at once, for the admin map: all people, all connections, each separate network and the
 * people without a single connection. The graph in memory gives the networks and the connections; the
 * database is asked once, for the names of living accounts.
 *
 * People are positions in `ids`: the networks come one after another, largest first, then the people
 * without connections. So a network is only a size, and a connection is two positions instead of two ids.
 */
export interface AllNetworks {
  /** User id by position */
  ids: string[];
  /** Name by position; null is a deleted account that still ties living people together */
  names: Array<string | null>;
  /** The networks in the order of `ids`, largest first */
  networks: Array<{
    /** Positions this network takes, deleted accounts included */
    size: number;
    /** Living people */
    people: number;
    /** Position of the member the network is named after (the same one as in the clusters list) */
    root: number;
  }>;
  /**
   * Connections, each once: [position, how many follow, the other ends…] for every position that has any.
   * The other ends are always later in the list and are written as steps from the one before.
   */
  links: number[];
  /** Living people in all */
  people: number;
  /** Living people without connections: the last positions of `ids` */
  alone: number;
}

export async function readAllNetworks(db: PrismaClient): Promise<AllNetworks> {
  const graph = await getGraph(db);
  // The walk over the graph has no await in it, so its arrays cannot change on the way
  const ids: string[] = [];
  const deleted: boolean[] = [];
  let people = 0;
  const networks: AllNetworks['networks'] = [];
  const position = new Int32Array(graph.size).fill(-1);
  const order: number[] = [];

  for (const component of findComponents(graph)) {
    // One living person, linked only to deleted accounts: nobody to show them with, so no network either
    if (component.members.length < 2) continue;
    people += component.members.length;
    for (const n of component.people) {
      const id = graph.ids[n]!;
      position[n] = ids.length;
      order.push(n);
      ids.push(id);
      deleted.push(graph.isDeleted(n));
    }
    networks.push({
      size: component.people.length,
      people: component.members.length,
      root: position[graph.find(component.rootUserId)!]!,
    });
  }

  const links: number[] = [];
  for (let from = 0; from < order.length; from++) {
    const later: number[] = [];
    graph.eachNeighbour(order[from]!, (n) => {
      const to = position[n]!;
      if (to > from) later.push(to);
    });
    if (later.length === 0) continue;
    later.sort((a, b) => a - b);
    links.push(from, later.length);
    let before = from;
    for (const to of later) {
      links.push(to - before);
      before = to;
    }
  }

  // Names after the graph: whoever is in it has registered by now. An account the graph knows as deleted
  // stays without a name whatever the table says a moment later.
  const living = await db.user.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true },
    orderBy: { id: 'asc' },
  });
  const nameOf = new Map(living.map((u) => [u.id, u.name]));
  const names = ids.map((id, i) => (deleted[i] ? null : nameOf.get(id) ?? null));
  const placed = new Set(ids);
  const connected = ids.length;
  for (const u of living) {
    if (placed.has(u.id)) continue;
    ids.push(u.id);
    names.push(u.name);
  }
  const alone = ids.length - connected;
  return { ids, names, networks, links, people: people + alone, alone };
}
