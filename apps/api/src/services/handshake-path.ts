import type { PrismaClient } from '@so/db';
import { VISIBLE_RINGS } from './network.service.js';

export type PathNode = { id: string; name: string; hidden?: true };

/**
 * A stored path runs from the author of the Need to the person who was told. People in it further than their visible
 * rings (counted from their end) leave the server only as a place in the chain: no id and no name.
 * The author stays: the Need itself names them.
 */
export function visiblePath(raw: unknown): string[] {
  const path = Array.isArray(raw) ? (raw as string[]) : [];
  return path.map((id, index) => (index > 0 && path.length - 1 - index > VISIBLE_RINGS ? '' : id));
}

/**
 * Names for paths that went through visiblePath, one query for all of them. Entries are kept for good, so a person in
 * a chain may be gone from the database: they stay as a place in it, like the people beyond the visible rings.
 */
export async function pathNamer(db: PrismaClient, paths: string[][]): Promise<(path: string[]) => PathNode[]> {
  const ids = [...new Set(paths.flat())].filter(Boolean);
  const people = ids.length > 0 ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(people.map((person) => [person.id, person.name]));
  return (path) => path.map((id) => {
    const name = names.get(id);
    return name === undefined ? { id: '', name: '', hidden: true as const } : { id, name };
  });
}
