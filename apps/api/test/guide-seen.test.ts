import { readFileSync } from 'node:fs';
import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { appRouter } from '../src/routers/index.js';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of ['ADMIN_IDS', 'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT']) delete process.env[key];
  process.env.JWT_SECRET = 'local-guide-seen-test-key';
});

const migration = readFileSync(
  new URL('../../../packages/db/prisma/migrations/20261222120000_guide_seen/migration.sql', import.meta.url),
  'utf8',
);

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => {
  await dispose?.();
}, 30_000);

const callerFor = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' } as never);
const flags = (id: string) => db.user.findUniqueOrThrow({
  where: { id },
  select: { guideStartSeenAt: true, guideJoinedSeenAt: true },
});

it('keeps each route of the guide apart, and keeps the first time', async () => {
  const user = await db.user.create({ data: { name: 'New Person' } });
  expect(await flags(user.id)).toEqual({ guideStartSeenAt: null, guideJoinedSeenAt: null });

  await callerFor(user.id).user.markGuideSeen({ route: 'start' });
  const once = await flags(user.id);
  expect(once.guideStartSeenAt).toBeInstanceOf(Date);
  expect(once.guideJoinedSeenAt).toBeNull();

  await callerFor(user.id).user.markGuideSeen({ route: 'start' });
  expect((await flags(user.id)).guideStartSeenAt).toEqual(once.guideStartSeenAt);

  // The web reads both from the account it loads anyway
  const me = await callerFor(user.id).user.me();
  expect(me.guideStartSeenAt).toEqual(once.guideStartSeenAt);
  expect(me.guideJoinedSeenAt).toBeNull();
});

it('refuses a route it does not know', async () => {
  const user = await db.user.create({ data: { name: 'New Person' } });
  await expect(callerFor(user.id).user.markGuideSeen({ route: 'other' as never })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

it('counts everyone who had an account at the migration as having seen both', async () => {
  // The test database is made from the schema: take the columns away and run the real migration over old accounts
  await db.$executeRawUnsafe('ALTER TABLE "users" DROP COLUMN "guideStartSeenAt", DROP COLUMN "guideJoinedSeenAt"');
  await db.$executeRawUnsafe(`INSERT INTO "users" ("id", "name", "updatedAt") VALUES ('old-account', 'Old Account', now())`);
  for (const statement of migration.replace(/^--.*$/gm, '').split(';')) {
    if (statement.trim()) await db.$executeRawUnsafe(statement);
  }
  const old = await flags('old-account');
  expect(old.guideStartSeenAt).toBeInstanceOf(Date);
  expect(old.guideJoinedSeenAt).toBeInstanceOf(Date);

  const later = await db.user.create({ data: { name: 'Later Person' } });
  expect(await flags(later.id)).toEqual({ guideStartSeenAt: null, guideJoinedSeenAt: null });
});
