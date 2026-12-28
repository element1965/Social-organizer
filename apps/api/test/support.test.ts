import * as database from '@so/db';
import type { PrismaClient } from '@so/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of ['ADMIN_IDS', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY']) delete process.env[key];
  process.env.JWT_SECRET = 'local-support-test-key';
  process.env.ADMIN_IDS = 'sup-admin';
  process.env.SUPPORT_CHAT_ID = '-100';
  // A fake token: every Telegram call goes to the stubbed fetch below, never to the network
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
});
const { appRouter } = await import('../src/routers/index.js');

type TelegramBody = { chat_id: string | number; text?: string };
const telegram = vi.fn<typeof fetch>(async (input) => {
  if (new URL(String(input)).hostname !== 'api.telegram.org') throw new Error('Unexpected network request');
  return Response.json({ ok: true, result: { message_id: 1 } });
});
const sent = () => telegram.mock.calls.map(([, init]) => JSON.parse(String(init!.body)) as TelegramBody);

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  vi.stubGlobal('fetch', telegram);
  ({ db, dispose } = await createTestDatabase());
  vi.spyOn(database, 'getDb').mockReturnValue(db);
  await db.user.createMany({ data: ['sup-admin', 'sup-author', 'sup-writer', 'sup-many'].map((id) => ({ id, name: id })) });
  await db.collection.create({ data: { id: 'supneed01', creatorId: 'sup-author', type: 'EMERGENCY', amount: 50, chatLink: 'https://t.me/need' } });
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await dispose?.();
}, 30_000);
afterEach(() => { telegram.mockClear(); });

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });

describe('writing to support', () => {
  it('reaches the inbox of the admins and the support chat with what it is about, also without Telegram', async () => {
    await caller('sup-writer').support.write({ about: { kind: 'need', id: 'supneed01' }, message: 'The amount <looks> wrong' });
    await caller('sup-writer').support.write({ about: { kind: 'person', id: 'sup-author' }, message: 'Not who they say' });

    const inbox = await caller('sup-admin').support.getMessages({ userId: 'sup-writer' });
    expect(inbox.map(({ fromAdmin, userName }) => ({ fromAdmin, userName }))).toEqual([
      { fromAdmin: false, userName: 'sup-writer' }, { fromAdmin: false, userName: 'sup-writer' },
    ]);
    expect(inbox[0]!.message).toContain('/collection/supneed01');
    expect(inbox[0]!.message).toContain('The amount <looks> wrong');
    expect(inbox[1]!.message).toContain('/person/sup-author');

    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().every((body) => String(body.chat_id) === '-100')).toBe(true);
    const need = sent().find((body) => body.text!.includes('/collection/supneed01'))!;
    expect(need.text).toContain('&lt;looks&gt;');
    expect(need.text).toContain('sup-writer');
  });

  it('changes nothing for the Need or the person', async () => {
    const before = await Promise.all([db.collection.findUnique({ where: { id: 'supneed01' } }), db.notification.count(), db.collectionComplaint.count()]);
    await caller('sup-writer').support.write({ about: { kind: 'need', id: 'supneed01' }, message: 'Hello' });
    expect(await Promise.all([db.collection.findUnique({ where: { id: 'supneed01' } }), db.notification.count(), db.collectionComplaint.count()])).toEqual(before);
  });

  it('refuses an empty text and something that does not exist, and stops a flood', async () => {
    const api = caller('sup-many').support;
    await expect(api.write({ about: { kind: 'need', id: 'supneed01' }, message: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(api.write({ about: { kind: 'need', id: 'missing' }, message: 'Hi' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(api.write({ about: { kind: 'person', id: 'missing' }, message: 'Hi' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => api.write({ about: { kind: 'need', id: 'supneed01' }, message: 'Hi' })));
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused.length).toBeGreaterThan(0);
    expect(refused[0]).toMatchObject({ reason: { code: 'TOO_MANY_REQUESTS' } });
  });
});

describe('complaints, votes and admin holds', () => {
  it('are gone from the API', () => {
    const names = Object.keys(appRouter._def.procedures);
    expect(names.filter((name) => name.startsWith('moderation.'))).toEqual([]);
    expect(names).not.toContain('collection.block');
    expect(names).not.toContain('collection.unblock');
  });

  it('leave one meaning of BLOCKED: intentions cover the amount', async () => {
    const need = await db.collection.create({ data: { creatorId: 'sup-author', type: 'REGULAR', amount: 10, chatLink: 'https://t.me/goal' } });
    await caller('sup-writer').obligation.create({ collectionId: need.id, amount: 10, isSubscription: true });
    expect(await db.collection.findUniqueOrThrow({ where: { id: need.id } })).toMatchObject({ status: 'BLOCKED', blockReason: null });
    expect((await caller('sup-writer').collection.getById({ id: need.id })).chatLink).toBe('https://t.me/goal');
    const page = await caller('sup-writer').collection.getPublic({ id: need.id });
    expect(page).toMatchObject({ status: 'BLOCKED', currentAmount: 10 });
    expect(page).not.toHaveProperty('suspended');
    await caller('sup-author').collection.updateAmount({ id: need.id, amount: 20 });
    expect((await db.collection.findUniqueOrThrow({ where: { id: need.id } })).status).toBe('ACTIVE');
  });
});
