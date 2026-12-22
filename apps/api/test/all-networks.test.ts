import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appRouter } from '../src/routers/index.js';
import { readAllNetworks } from '../src/services/all-networks.service.js';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  // Local behaviour only, even if the shell exports integration settings
  for (const key of [
    'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT',
    'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-all-networks-test-key';
  process.env.ADMIN_IDS = 'a1'; // read once, when admin.ts loads
});

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;

const caller = (userId: string | null) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });

beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
  // Network A: a1 - a2 - (deleted bridge) - a3 - a4. Network B: b1 - b2 - b3, a triangle.
  // No links: s1, s2 and a deleted account. left1 is linked only to a deleted account. A pair of deleted accounts still joined to each other.
  const living = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'left1', 's1', 's2'];
  const deleted = ['bridge', 'left2', 'gone', 'pair1', 'pair2'];
  await db.user.createMany({
    data: [
      ...living.map((id) => ({ id, name: `Living ${id}` })),
      ...deleted.map((id) => ({ id, name: `Secret ${id}`, deletedAt: new Date() })),
    ],
  });
  await db.connection.createMany({
    data: [
      ['a2', 'a1'], ['a2', 'bridge'], ['bridge', 'a3'], ['a3', 'a4'],
      ['b1', 'b2'], ['b3', 'b2'], ['b1', 'b3'], ['pair1', 'pair2'], ['left1', 'left2'],
    ].map(([userAId, userBId]) => ({ userAId: userAId!, userBId: userBId! })),
  });
}, 60_000);
afterAll(async () => dispose?.(), 30_000);

type Answer = Awaited<ReturnType<ReturnType<typeof caller>['cluster']['map']>>;

/** The links back as sorted pairs of ids. */
function pairs({ ids, links }: Answer): string[] {
  const out: string[] = [];
  for (let at = 0; at < links.length;) {
    const from = links[at++]!;
    let to = from;
    for (let left = links[at++]!; left > 0; left--) {
      to += links[at++]!;
      out.push([ids[from]!, ids[to]!].sort().join('-'));
    }
  }
  return out.sort();
}

describe('all networks for the admin map', () => {
  it('refuses a guest and a person who is not an admin', async () => {
    await expect(caller(null).cluster.map()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller('b1').cluster.map()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('returns every separate network, largest first, and the people without links at the end', async () => {
    const answer = await caller('a1').cluster.map();
    expect(answer.networks.map(({ size, people }) => ({ size, people }))).toEqual([
      { size: 5, people: 4 },
      { size: 3, people: 3 },
    ]);
    expect(answer.ids.slice(0, 5).sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'bridge']);
    expect(answer.ids.slice(5, 8).sort()).toEqual(['b1', 'b2', 'b3']);
    expect(answer.ids.slice(8)).toEqual(['left1', 's1', 's2']);
    expect(answer).toMatchObject({ people: 10, alone: 3 });
    expect(answer.networks.reduce((sum, n) => sum + n.people, answer.alone)).toBe(answer.people);
  });

  it('names a network after the same member as the clusters list', async () => {
    const [{ ids, networks }, list] = await Promise.all([caller('a1').cluster.map(), caller('a1').cluster.list()]);
    expect(networks.map((n) => [ids[n.root], n.people]))
      .toEqual(list.filter((c) => c.memberCount > 1).map((c) => [c.rootUserId, c.memberCount]));
  });

  it('sends each link once, the ones through a deleted account too', async () => {
    expect(pairs(await caller('a1').cluster.map())).toEqual([
      'a1-a2', 'a2-bridge', 'a3-a4', 'a3-bridge', 'b1-b2', 'b1-b3', 'b2-b3',
    ]);
  });

  it('shows a person linked only to a deleted account without connections, and leaves the clusters list alone', async () => {
    const [answer, list] = await Promise.all([caller('a1').cluster.map(), caller('a1').cluster.list()]);
    expect(answer.ids.indexOf('left1')).toBeGreaterThanOrEqual(answer.ids.length - answer.alone);
    expect(answer.ids).not.toContain('left2');
    expect(list.find((c) => c.rootUserId === 'left1')?.memberCount).toBe(1);
  });

  it('never sends the name of a deleted account', async () => {
    const answer = await caller('a1').cluster.map();
    expect(JSON.stringify(answer)).not.toContain('Secret');
    expect(answer.names[answer.ids.indexOf('bridge')]).toBeNull();
    for (const id of ['gone', 'pair1', 'pair2']) expect(answer.ids).not.toContain(id);
    expect(answer.names.filter((name) => name === null)).toHaveLength(1);
  });

  /** The database with something happening right before or after the names are read. */
  function withNames(when: 'before' | 'after', happens: () => Promise<unknown>): PrismaClient {
    const findMany = async (args: Parameters<typeof db.user.findMany>[0]) => {
      const names = args?.where?.deletedAt === null;
      if (names && when === 'before') await happens();
      const rows = await db.user.findMany(args);
      if (names && when === 'after') await happens();
      return rows;
    };
    const user = new Proxy(db.user, { get: (target, key) => (key === 'findMany' ? findMany : Reflect.get(target, key)) });
    return new Proxy(db, { get: (target, key) => (key === 'user' ? user : Reflect.get(target, key)) });
  }

  it('does not show somebody who registers in the same moment as deleted', async () => {
    const answer = await readAllNetworks(withNames('after', async () => {
      await db.user.create({ data: { id: 'new1', name: 'Living new1' } });
      await db.connection.create({ data: { userAId: 'a4', userBId: 'new1' } });
    }));
    expect(answer.ids.filter((_, i) => answer.names[i] === null)).toEqual(['bridge']);
  });

  it('keeps an account without a name when only the table says it is back', async () => {
    const answer = await readAllNetworks(withNames('before', () => db.user.update({ where: { id: 'bridge' }, data: { deletedAt: null } })));
    expect(answer.names[answer.ids.indexOf('bridge')]).toBeNull();
    expect(JSON.stringify(answer)).not.toContain('Secret');
  });
});
