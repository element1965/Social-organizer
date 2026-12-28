import * as database from '@so/db';
import type { PrismaClient } from '@so/db';
import { RE_NOTIFY_INTERVAL_HOURS } from '@so/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

/**
 * The owner's report, 2026-12-28: "Mute this person" must be one-way. A mutes B: A hears nothing about B, B notices
 * nothing, and the acquaintance stays. Told once per channel, because a person gets a message on one of the two.
 */
const { webPush } = vi.hoisted(() => {
  for (const key of ['ADMIN_IDS', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT', 'APNS_KEY', 'RESEND_API_KEY']) delete process.env[key];
  process.env.JWT_SECRET = 'local-one-way-mute-test-key';
  // Fake keys: Telegram goes to the stubbed fetch and Web Push to the mocked library, never to the network
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.VAPID_PUBLIC_KEY = 'test-public';
  process.env.VAPID_PRIVATE_KEY = 'test-private';
  return { webPush: vi.fn(async (_subscription: { endpoint: string }) => ({})) };
});
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: webPush } }));

const { appRouter } = await import('../src/routers/index.js');
const { invalidateGraph } = await import('../src/services/graph-cache.service.js');
const { clearReachCache } = await import('../src/services/network.service.js');
const { sendCollectionNotifications } = await import('../src/services/notification.service.js');
const { runReNotify } = await import('../src/workers/re-notify.worker.js');

const telegram = vi.fn<typeof fetch>(async (input) => {
  if (new URL(String(input)).hostname !== 'api.telegram.org') throw new Error('Unexpected network request');
  return Response.json({ ok: true, result: { message_id: 1 } });
});

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  vi.stubGlobal('fetch', telegram);
  ({ db, dispose } = await createTestDatabase());
  vi.spyOn(database, 'getDb').mockReturnValue(db);
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await dispose?.();
}, 30_000);
beforeEach(() => {
  telegram.mockClear();
  webPush.mockClear();
});

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });
type Channel = 'telegram' | 'push';

describe.each<Channel>(['telegram', 'push'])('a one-way mute, messages by %s', (channel) => {
  const id = (name: string) => `${channel}-${name}`;
  // a and friend know b; far knows friend only, so b and far are at the 2nd handshake
  const [a, b, friend, far] = [id('a'), id('b'), id('friend'), id('far')];

  async function person(userId: string) {
    await db.user.create({ data: { id: userId, name: userId } });
    if (channel === 'telegram') await db.platformAccount.create({ data: { userId, platform: 'TELEGRAM', platformId: `chat-${userId}` } });
    else await db.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${userId}`, p256dh: 'k', auth: 'k' } });
  }
  async function connect(x: string, y: string) {
    const [userAId, userBId] = [x, y].sort() as [string, string];
    await db.connection.create({ data: { userAId, userBId } });
    invalidateGraph([x, y]);
    clearReachCache();
  }
  /** Messages this person got outside the app since the test began. */
  const messages = (userId: string) => channel === 'telegram'
    ? telegram.mock.calls.filter(([, init]) => String(JSON.parse(String(init?.body)).chat_id) === `chat-${userId}`).length
    : webPush.mock.calls.filter(([subscription]) => subscription.endpoint.endsWith(`/${userId}`)).length;
  const rows = (userId: string, collectionId?: string) => db.notification.count({ where: { userId, collectionId } });
  async function reportNeed(creatorId: string) {
    const need = await db.collection.create({ data: { creatorId, type: 'EMERGENCY', amount: 50, chatLink: 'https://t.me/need' } });
    await sendCollectionNotifications(db, need.id, creatorId, 'NEW_COLLECTION', 1, 50);
    return need;
  }
  const close = (creatorId: string, collectionId: string) => caller(creatorId).collection.close({ id: collectionId });

  beforeAll(async () => {
    for (const userId of [a, b, friend, far]) await person(userId);
    await connect(a, b);
    await connect(b, friend);
    await connect(friend, far);
    await caller(a).settings.addIgnore({ userId: b });
  });

  it('keeps the acquaintance and leaves the other side alone', async () => {
    expect(await db.connection.count({ where: { userAId: { in: [a, b] }, userBId: { in: [a, b] } } })).toBe(1);
    expect((await caller(b).connection.list()).map((row) => row.userId)).toContain(a);
    expect(await db.ignoreEntry.findMany({ select: { fromUserId: true, toUserId: true }, where: { OR: [{ fromUserId: { in: [a, b] } }, { toUserId: { in: [a, b] } }] } }))
      .toEqual([{ fromUserId: a, toUserId: b }]);
    expect(await caller(b).settings.isIgnored({ userId: a })).toEqual({ muted: false });
  });

  it('silences a new Need and its repeat wave for the one who muted, and nobody else', async () => {
    const need = await reportNeed(b);
    await vi.waitFor(() => expect(messages(friend)).toBe(1));
    expect(await rows(friend, need.id)).toBe(1);

    const late = id('late');
    await person(late);
    await connect(b, late);
    await runReNotify(db, new Date(Date.now() + (RE_NOTIFY_INTERVAL_HOURS + 1) * 60 * 60 * 1000));
    await vi.waitFor(() => expect(messages(late)).toBe(1));
    expect(await db.notification.count({ where: { userId: late, collectionId: need.id, type: 'RE_NOTIFY' } })).toBe(1);

    await close(b, need.id);
    await vi.waitFor(() => expect(messages(friend)).toBe(2));
    expect(await rows(a)).toBe(0);
    expect(messages(a)).toBe(0);
  });

  it('silences a reminder', async () => {
    // Both know b only, so both are the quiet people a reminder of b goes to
    const quiet = id('quiet');
    await person(quiet);
    await connect(b, quiet);
    expect((await caller(b).growth.remind()).status).toBe('sent');
    await vi.waitFor(() => expect(messages(quiet)).toBe(1));
    expect(messages(a)).toBe(0);
    expect(await rows(a)).toBe(0);
  });

  it('sends no message about a request to connect; the request itself waits in the app', async () => {
    await caller(far).settings.addIgnore({ userId: b });
    const before = await rows(far);
    await caller(b).pending.sendDirectRequest({ targetUserId: far });
    const open = id('open');
    await person(open);
    await connect(friend, open);
    await caller(b).pending.sendDirectRequest({ targetUserId: open });
    await vi.waitFor(() => expect(messages(open)).toBe(1));
    expect(messages(far)).toBe(0);
    expect(await rows(far)).toBe(before);
    expect((await caller(far).pending.incoming()).map((row) => row.fromUser.id)).toEqual([b]);
  });

  it('does not keep the muted person from the Needs of the one who muted', async () => {
    const need = await reportNeed(a);
    await vi.waitFor(() => expect(messages(b)).toBeGreaterThan(0));
    expect(await db.notification.count({ where: { userId: b, collectionId: need.id, type: 'NEW_COLLECTION' } })).toBe(1);
    const heard = messages(b);
    await close(a, need.id);
    await vi.waitFor(() => expect(messages(b)).toBe(heard + 1));
  });

  it('ends with the switch: the next Need arrives', async () => {
    await caller(a).settings.removeIgnore({ userId: b });
    const need = await reportNeed(b);
    await vi.waitFor(() => expect(messages(a)).toBe(1));
    expect(await rows(a, need.id)).toBe(1);
  });
});
