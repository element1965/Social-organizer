import * as database from '@so/db';
import type { PrismaClient } from '@so/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { appRouter } from '../src/routers/index.js';
import {
  EXPIRED_REQUEST_COOLDOWN_MS, PENDING_REQUEST_TTL_MS,
} from '../src/services/connection-request.service.js';
import { keepOnBlockedFor } from '../src/services/delivery.service.js';
import { invalidateGraph } from '../src/services/graph-cache.service.js';
import { applyBotStartInvite } from '../src/services/invite-fallback.service.js';
import { clearReachCache } from '../src/services/network.service.js';
import { sendPendingNotification } from '../src/services/notification.service.js';
import {
  INVITE_ACCEPT_PER_HOUR, INVITE_ACCEPT_SOS_PER_HOUR, INVITE_GENERATE_PER_HOUR,
} from '../src/routers/invite.router.js';
import { processCleanupBlockedPending } from '../src/workers/cleanup-blocked-pending.worker.js';
import { createTestDatabase } from './test-database.js';

const { webPushTransport } = vi.hoisted(() => {
  for (const key of [
    'ADMIN_IDS', 'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT',
    'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY', 'LEGACY_SLUG_INVITES',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-release-1-fixes-test-key';
  // A fake token: every Telegram call goes to the stubbed fetch below, never to the network
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.VAPID_PUBLIC_KEY = 'test-public';
  process.env.VAPID_PRIVATE_KEY = 'test-private';
  return { webPushTransport: vi.fn(async (_subscription: { endpoint: string }, _payload?: string, _options?: unknown) => ({})) };
});

vi.mock('web-push', () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: webPushTransport },
}));

/** Chats that blocked the bot: sendMessage and getChat answer 403 for them. */
const blocked = new Set<string>();
const telegramFetch = vi.fn<typeof fetch>(async (input, init) => {
  if (new URL(String(input)).hostname !== 'api.telegram.org') throw new Error('Unexpected network request');
  const chat = init?.body ? String(JSON.parse(String(init.body)).chat_id) : '';
  if (blocked.has(chat)) {
    return Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, { status: 403 });
  }
  return Response.json({ ok: true, result: { message_id: 1 } });
});
function telegramTo(chat: string) {
  return telegramFetch.mock.calls
    .filter(([url, init]) => String(url).endsWith('/sendMessage') && init?.body && String(JSON.parse(String(init.body)).chat_id) === chat)
    .map(([, init]) => JSON.parse(String(init!.body)) as { text: string; reply_markup?: unknown });
}

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  vi.stubGlobal('fetch', telegramFetch);
  ({ db, dispose } = await createTestDatabase());
  // removeBlockedUser and the hourly worker use getDb(): point it at this test database, so a removal shows
  vi.spyOn(database, 'getDb').mockReturnValue(db);
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await dispose?.();
}, 30_000);
afterEach(() => {
  delete process.env.LEGACY_SLUG_INVITES;
  blocked.clear();
  telegramFetch.mockClear();
  webPushTransport.mockClear();
});

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });
async function people<const T extends readonly string[]>(prefix: string, names: T): Promise<{ [K in keyof T]: string }> {
  const ids = names.map((n) => `${prefix}-${n}`);
  await db.user.createMany({ data: ids.map((id) => ({ id, name: id, language: 'ru' })) });
  return ids as unknown as { [K in keyof T]: string };
}
async function connect(a: string, b: string) {
  const [userAId, userBId] = [a, b].sort() as [string, string];
  await db.connection.create({ data: { userAId, userBId } });
  invalidateGraph([a, b]);
  clearReachCache();
}
async function linkTelegram(userId: string, chat: string) {
  await db.platformAccount.create({ data: { userId, platform: 'TELEGRAM', platformId: chat } });
}
async function addPush(userId: string) {
  await db.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${userId}`, p256dh: 'k', auth: 'k' } });
}
/** The account is still there as it was: not deleted, not muted, Telegram still linked. */
async function expectUntouched(userId: string, chat: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { name: true, deletedAt: true } });
  expect(user).toMatchObject({ name: userId, deletedAt: null });
  expect(await db.platformAccount.count({ where: { userId, platformId: chat } })).toBe(1);
}
const hours = (n: number) => n * 60 * 60 * 1000;

describe('a blocked bot never removes someone who did not pick Telegram (B1)', () => {
  it('decides per send: only an own event to a person who picked Telegram may remove', () => {
    expect(keepOnBlockedFor({ choseTelegram: true }, { kind: 'request' })).toBe(false);
    expect(keepOnBlockedFor({ choseTelegram: true }, { kind: 'request', allChannels: true })).toBe(true);
    expect(keepOnBlockedFor({ choseTelegram: true }, { kind: 'network' })).toBe(true);
    expect(keepOnBlockedFor({ choseTelegram: false }, { kind: 'requestAnswer' })).toBe(true);
  });

  it('keeps the inviter whose "invited" notice reached a blocked bot (app chosen, push on)', async () => {
    const [inviter, guest] = await people('b1-invited', ['inviter', 'guest']);
    await db.user.update({ where: { id: inviter }, data: { notifyChannel: 'APP' } });
    await linkTelegram(inviter, 'tg-b1-invited');
    await addPush(inviter);
    blocked.add('tg-b1-invited');
    const { token } = await caller(inviter).invite.generate();
    await caller(guest).invite.accept({ token, viaLink: true });
    await expect.poll(() => telegramTo('tg-b1-invited').length).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    await expectUntouched(inviter, 'tg-b1-invited');
  });

  it('keeps a person reached by the app-without-push fallback', async () => {
    const [requester, answerer] = await people('b1-fallback', ['requester', 'answerer']);
    await db.user.update({ where: { id: requester }, data: { notifyChannel: 'APP' } });
    await linkTelegram(requester, 'tg-b1-fallback');
    blocked.add('tg-b1-fallback');
    await sendPendingNotification(db, requester, 'accepted', answerer);
    expect(telegramTo('tg-b1-fallback')).toHaveLength(1);
    await expectUntouched(requester, 'tg-b1-fallback');
  });

  it('keeps a person reached by "Remind them", even one who picked Telegram', async () => {
    const [sender, quiet] = await people('b1-remind', ['sender', 'quiet']);
    await connect(sender, quiet);
    await db.user.update({ where: { id: quiet }, data: { notifyChannel: 'TELEGRAM' } });
    await linkTelegram(quiet, 'tg-b1-remind');
    blocked.add('tg-b1-remind');
    expect(await caller(sender).growth.remind()).toMatchObject({ status: 'sent' });
    expect(telegramTo('tg-b1-remind')).toHaveLength(1);
    await expectUntouched(quiet, 'tg-b1-remind');
  });

  it('still removes on an own event to a person who picked Telegram (unchanged)', async () => {
    const [requester, answerer] = await people('b1-own', ['requester', 'answerer']);
    await db.user.update({ where: { id: requester }, data: { notifyChannel: 'TELEGRAM' } });
    await linkTelegram(requester, 'tg-b1-own');
    blocked.add('tg-b1-own');
    await sendPendingNotification(db, requester, 'accepted', answerer);
    const user = await db.user.findUnique({ where: { id: requester }, select: { deletedAt: true } });
    expect(user === null || user.deletedAt !== null).toBe(true);
  });

  it('the hourly check leaves app users in a waiting request alone', async () => {
    const [owner, appUser, tgUser] = await people('b1-cleanup', ['owner', 'app', 'tg']);
    await db.user.update({ where: { id: appUser }, data: { notifyChannel: 'APP' } });
    await addPush(appUser);
    await db.user.update({ where: { id: tgUser }, data: { notifyChannel: 'TELEGRAM' } });
    await linkTelegram(appUser, 'tg-b1-cleanup-app');
    await linkTelegram(tgUser, 'tg-b1-cleanup-tg');
    await db.pendingConnection.createMany({ data: [{ fromUserId: appUser, toUserId: owner }, { fromUserId: tgUser, toUserId: owner }] });
    blocked.add('tg-b1-cleanup-app');
    blocked.add('tg-b1-cleanup-tg');
    await processCleanupBlockedPending({} as never);
    await expectUntouched(appUser, 'tg-b1-cleanup-app');
    const removed = await db.user.findUnique({ where: { id: tgUser }, select: { deletedAt: true } });
    expect(removed === null || removed.deletedAt !== null).toBe(true);
  });
});

describe('old reusable links send the ordinary request notice (H1)', () => {
  it('slug and user id links: "new connection request", not "invitation accepted"', async () => {
    const [inviter, bySlug, byId] = await people('h1', ['inviter', 'slug', 'id']);
    await db.user.update({ where: { id: inviter }, data: { referralSlug: 'h1-anna', notifyChannel: 'TELEGRAM' } });
    await linkTelegram(inviter, 'tg-h1');
    expect(await caller(bySlug).invite.accept({ token: 'h1-anna', viaLink: true })).toMatchObject({ pending: true });
    expect(await caller(byId).invite.accept({ token: inviter, viaLink: true })).toMatchObject({ pending: true });
    await expect.poll(() => telegramTo('tg-h1').length).toBe(2);
    for (const message of telegramTo('tg-h1')) {
      expect(message.text).toContain('Новый запрос на подтверждение знакомства');
      expect(message.text).not.toContain('Приглашение принято');
    }
  });

  it('the bot fallback with an old link sends the ordinary notice too', async () => {
    const [inviter, newcomer] = await people('h1-bot', ['inviter', 'newcomer']);
    await db.user.update({ where: { id: inviter }, data: { referralSlug: 'h1-bot-anna', notifyChannel: 'TELEGRAM' } });
    await linkTelegram(inviter, 'tg-h1-bot');
    await db.botStart.create({ data: { chatId: 'chat-h1-bot', inviteToken: 'h1-bot-anna' } });
    await applyBotStartInvite(db, newcomer, 'chat-h1-bot');
    await expect.poll(() => telegramTo('tg-h1-bot').length).toBe(1);
    expect(telegramTo('tg-h1-bot')[0]!.text).toContain('Новый запрос на подтверждение знакомства');
  });

  it('a one-time link keeps "invitation accepted"', async () => {
    const [inviter, guest] = await people('h1-once', ['inviter', 'guest']);
    await db.user.update({ where: { id: inviter }, data: { notifyChannel: 'TELEGRAM' } });
    await linkTelegram(inviter, 'tg-h1-once');
    const { token } = await caller(inviter).invite.generate();
    await caller(guest).invite.accept({ token, viaLink: true });
    await expect.poll(() => telegramTo('tg-h1-once').length).toBe(1);
    expect(telegramTo('tg-h1-once')[0]!.text).toContain('Приглашение принято');
  });
});

describe('after a request expires, its sender waits 7 days on direct paths (H2)', () => {
  async function expiredRequest(prefix: string, ageMs = hours(25)) {
    const [a, b] = await people(prefix, ['a', 'b']);
    await db.pendingConnection.create({ data: { fromUserId: a, toUserId: b, source: 'direct', createdAt: new Date(Date.now() - ageMs) } });
    return [a, b] as const;
  }

  it('blocks the person page, suggestions, an old link and a Need link; shows when it opens again', async () => {
    const [a, b] = await expiredRequest('h2-block');
    await expect(caller(a).pending.sendDirectRequest({ targetUserId: b })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: 'REQUEST_EXPIRED_COOLDOWN' });
    await expect(caller(a).pending.sendDirectRequest({ targetUserId: b, source: 'suggest' })).rejects.toMatchObject({ message: 'REQUEST_EXPIRED_COOLDOWN' });
    const status = await caller(a).pending.directStatus({ targetUserId: b });
    expect(status).toMatchObject({ status: 'expired', mine: true });
    const row = await db.pendingConnection.findUniqueOrThrow({ where: { fromUserId_toUserId: { fromUserId: a, toUserId: b } } });
    expect(new Date(status.retryAt!).getTime()).toBe(row.createdAt.getTime() + PENDING_REQUEST_TTL_MS + EXPIRED_REQUEST_COOLDOWN_MS);

    await db.user.update({ where: { id: b }, data: { referralSlug: 'h2-block-b' } });
    await expect(caller(a).invite.accept({ token: 'h2-block-b', viaLink: true })).rejects.toMatchObject({ message: 'REQUEST_EXPIRED_COOLDOWN' });
    const need = await db.collection.create({ data: { creatorId: b, type: 'EMERGENCY', amount: 20, chatLink: 'https://example.test/chat' } });
    expect(await caller(a).invite.acceptSos({ collectionId: need.id })).toMatchObject({ state: 'unavailable' });
    expect(await caller(b).pending.incoming()).toEqual([]);
  });

  it('a fresh one-time link or meeting QR from the other person still works', async () => {
    const [a, b] = await expiredRequest('h2-link');
    const { token } = await caller(b).invite.generate();
    expect(await caller(a).invite.accept({ token, viaLink: true })).toMatchObject({ pending: true });
    expect((await caller(b).pending.incoming()).map((r) => r.fromUserId)).toEqual([a]);

    const [c, d] = await expiredRequest('h2-qr');
    const qr = await caller(d).invite.generate({ ttl: 60 });
    expect(await caller(c).invite.accept({ token: qr.token })).toMatchObject({ pending: true });
  });

  it('the other person can still ask, and the sender can ask again after 7 days', async () => {
    const [a, b] = await expiredRequest('h2-reverse');
    await expect(caller(b).pending.sendDirectRequest({ targetUserId: a })).resolves.toMatchObject({ success: true });

    const [c, d] = await expiredRequest('h2-later', PENDING_REQUEST_TTL_MS + EXPIRED_REQUEST_COOLDOWN_MS + 60_000);
    expect(await caller(c).pending.directStatus({ targetUserId: d })).toMatchObject({ status: 'none' });
    await expect(caller(c).pending.sendDirectRequest({ targetUserId: d })).resolves.toMatchObject({ success: true });
  });
});

describe('rate limits on the invite write paths', () => {
  it('invite.generate', async () => {
    const [me] = await people('rl-gen', ['me']);
    for (let i = 0; i < INVITE_GENERATE_PER_HOUR; i++) await caller(me).invite.generate();
    await expect(caller(me).invite.generate()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: 'INVITE_RATE_LIMITED' });
    expect(await db.inviteLink.count({ where: { inviterId: me } })).toBe(INVITE_GENERATE_PER_HOUR);
    // An open meeting QR rotates every minute: an hour of it is not stopped by the link limit
    for (let i = 0; i < 61; i++) await caller(me).invite.generate({ ttl: 60 });
  });

  it('invite.accept and invite.acceptSos', async () => {
    const [me] = await people('rl-accept', ['me']);
    for (let i = 0; i < INVITE_ACCEPT_PER_HOUR; i++) {
      await expect(caller(me).invite.accept({ token: `missing-${i}` })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(caller(me).invite.accept({ token: 'missing-x' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    for (let i = 0; i < INVITE_ACCEPT_SOS_PER_HOUR; i++) {
      await expect(caller(me).invite.acceptSos({ collectionId: `missing-${i}` })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    await expect(caller(me).invite.acceptSos({ collectionId: 'missing-x' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
});
