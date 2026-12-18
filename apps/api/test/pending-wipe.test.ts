import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PENDING_REQUEST_TTL_MS } from '../src/services/connection-request.service.js';
import { countPendingByAge, wipePendingRequests } from '../src/services/pending-wipe.service.js';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of ['TELEGRAM_BOT_TOKEN', 'REDIS_URL']) delete process.env[key];
  process.env.JWT_SECRET = 'local-pending-wipe-test-key';
});

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => dispose?.(), 30_000);

describe('wipe-pending-requests (H3)', () => {
  it('counts expired and fresh apart; --apply deletes only expired, --all fresh ones too', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `wipe-${n}`);
    await db.user.createMany({ data: ids.map((id) => ({ id, name: id })) });
    const [a, b, c, d, e, f] = ids as [string, string, string, string, string, string];
    const old = new Date(Date.now() - PENDING_REQUEST_TTL_MS - 60_000);
    await db.pendingConnection.createMany({
      data: [
        { fromUserId: a, toUserId: b, createdAt: old },
        { fromUserId: c, toUserId: b, createdAt: new Date(Date.now() - 2 * PENDING_REQUEST_TTL_MS) },
        { fromUserId: d, toUserId: b },
        // Answered rows are never touched, however old
        { fromUserId: e, toUserId: b, status: 'REJECTED', resolvedAt: old, createdAt: old },
        { fromUserId: f, toUserId: b, status: 'CANCELLED', resolvedAt: new Date() },
      ],
    });

    expect(await countPendingByAge(db)).toEqual({ expired: 2, fresh: 1 });
    expect(await wipePendingRequests(db, 'expired')).toBe(2);
    expect(await countPendingByAge(db)).toEqual({ expired: 0, fresh: 1 });
    expect(await db.pendingConnection.count({ where: { fromUserId: d } })).toBe(1);

    expect(await wipePendingRequests(db, 'all')).toBe(1);
    expect(await countPendingByAge(db)).toEqual({ expired: 0, fresh: 0 });
    expect(await db.pendingConnection.count({ where: { status: { in: ['REJECTED', 'CANCELLED'] } } })).toBe(2);
  });
});
