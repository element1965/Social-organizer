import type { PrismaClient } from '@so/db';
import { MAX_CONNECTIONS } from '@so/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { appRouter } from '../src/routers/index.js';
import {
  assertConnectionSlots, EXPIRED_REQUEST_COOLDOWN_MS, expirePendingRequests, PENDING_REQUEST_TTL_MS, respondToConnectionRequest,
} from '../src/services/connection-request.service.js';
import { pickChannel } from '../src/services/delivery.service.js';
import { invalidateGraph } from '../src/services/graph-cache.service.js';
import { applyBotStartInvite } from '../src/services/invite-fallback.service.js';
import { sendCollectionNotifications, sendPendingNotification } from '../src/services/notification.service.js';
import { createTestDatabase } from './test-database.js';

const { webPushTransport } = vi.hoisted(() => {
  for (const key of [
    'ADMIN_IDS', 'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT',
    'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY', 'LEGACY_SLUG_INVITES',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-one-time-invite-test-key';
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.VAPID_PUBLIC_KEY = 'test-public';
  process.env.VAPID_PRIVATE_KEY = 'test-private';
  return { webPushTransport: vi.fn(async (_subscription: { endpoint: string }, _payload?: string, _options?: unknown) => ({})) };
});

vi.mock('web-push', () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: webPushTransport },
}));

const telegramFetch = vi.fn<typeof fetch>(async (input) => {
  if (new URL(String(input)).hostname !== 'api.telegram.org') throw new Error('Unexpected network request');
  return Response.json({ ok: true, result: { message_id: 1 } });
});
function telegramTo(chat: string) {
  return telegramFetch.mock.calls
    .filter(([url, init]) => String(url).endsWith('/sendMessage') && init?.body && String(JSON.parse(String(init.body)).chat_id) === chat)
    .map(([, init]) => JSON.parse(String(init!.body)) as { text: string; reply_markup?: { inline_keyboard: Array<Array<{ callback_data?: string }>> } });
}

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  vi.stubGlobal('fetch', telegramFetch);
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await dispose?.();
}, 30_000);
afterEach(() => {
  delete process.env.LEGACY_SLUG_INVITES;
  telegramFetch.mockClear();
  webPushTransport.mockClear();
});

function caller(userId: string | null) {
  return appRouter.createCaller({ db, userId, ip: '127.0.0.1' });
}
async function people<const T extends readonly string[]>(prefix: string, names: T): Promise<{ [K in keyof T]: string }> {
  const ids = names.map((n) => `${prefix}-${n}`);
  await db.user.createMany({ data: ids.map((id) => ({ id, name: id, language: 'ru' })) });
  return ids as unknown as { [K in keyof T]: string };
}
async function connect(a: string, b: string) {
  const [userAId, userBId] = [a, b].sort() as [string, string];
  await db.connection.create({ data: { userAId, userBId } });
}
const hours = (n: number) => n * 60 * 60 * 1000;

describe('one-time personal invite links', () => {
  it('sends a request to the inviter and is spent for anyone else', async () => {
    const [inviter, first, second] = await people('once', ['inviter', 'first', 'second']);
    const { token, id } = await caller(inviter).invite.generate();

    expect(await caller(first).invite.accept({ token, viaLink: true })).toMatchObject({ pending: true, connectedWith: inviter });
    expect(await db.connection.count({ where: { OR: [{ userAId: inviter }, { userBId: inviter }] } })).toBe(0);
    expect(await db.inviteLink.findUniqueOrThrow({ where: { id } })).toMatchObject({ usedById: first });
    const request = await db.pendingConnection.findUniqueOrThrow({
      where: { fromUserId_toUserId: { fromUserId: first, toUserId: inviter } },
    });
    expect(request).toMatchObject({ status: 'PENDING', source: 'link' });

    // The same person again (another device) is fine; anyone else sees a used link
    expect(await caller(first).invite.accept({ token, viaLink: true })).toMatchObject({ pending: true });
    await expect(caller(second).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'Invite already used' });
    expect(await caller(second).invite.getByToken({ token })).toMatchObject({ usedById: 'someone-else' });
    expect(await db.pendingConnection.count({ where: { toUserId: inviter } })).toBe(1);

    // Confirming makes the first acquaintance
    await caller(inviter).pending.accept({ pendingId: request.id });
    expect(await db.connection.count({ where: { OR: [{ userAId: inviter }, { userBId: inviter }] } })).toBe(1);
  });

  it('gives a token to exactly one of two people pressing at once', async () => {
    const [inviter, a, b] = await people('race', ['inviter', 'a', 'b']);
    const { token } = await caller(inviter).invite.generate();
    const results = await Promise.allSettled([
      caller(a).invite.accept({ token, viaLink: true }),
      caller(b).invite.accept({ token, viaLink: true }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await db.pendingConnection.count({ where: { toUserId: inviter } })).toBe(1);
  });

  it('stays unused when the request cannot be sent', async () => {
    const [inviter, withdrew, other] = await people('unused', ['inviter', 'withdrew', 'other']);
    // A request withdrawn a moment ago still cools down, also on the owner's own new link
    await db.pendingConnection.create({
      data: { fromUserId: withdrew, toUserId: inviter, status: 'CANCELLED', resolvedAt: new Date() },
    });
    const { token, id } = await caller(inviter).invite.generate();
    await expect(caller(withdrew).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'REQUEST_COOLDOWN' });
    expect(await db.inviteLink.findUniqueOrThrow({ where: { id } })).toMatchObject({ usedById: null });
    expect(await caller(other).invite.accept({ token, viaLink: true })).toMatchObject({ pending: true });
  });

  it('tells the person who used a token that it expired once their request expired', async () => {
    const [inviter, guest, other] = await people('replay', ['inviter', 'guest', 'other']);
    const { token } = await caller(inviter).invite.generate();
    await caller(guest).invite.accept({ token, viaLink: true });
    expect(await caller(guest).invite.getByToken({ token })).toMatchObject({ requestExpired: false });
    await db.pendingConnection.updateMany({ where: { fromUserId: guest }, data: { createdAt: new Date(Date.now() - hours(25)) } });
    await expect(caller(guest).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'INVITE_REQUEST_EXPIRED' });
    expect(await caller(guest).invite.getByToken({ token })).toMatchObject({ requestExpired: true });
    // Still "used" for anyone else
    await expect(caller(other).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'Invite already used' });
    expect(await caller(other).invite.getByToken({ token })).toMatchObject({ usedById: 'someone-else', requestExpired: false });
    // Also once the worker has deleted the row
    await db.pendingConnection.deleteMany({ where: { fromUserId: guest } });
    await expect(caller(guest).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'INVITE_REQUEST_EXPIRED' });
  });

  it('tells the person who used a token where their request stands', async () => {
    const [inviter, guest, other] = await people('own-state', ['inviter', 'guest', 'other']);
    const { token } = await caller(inviter).invite.generate();
    expect(await caller(guest).invite.getByToken({ token })).toMatchObject({ ownState: null });
    await caller(guest).invite.accept({ token, viaLink: true });
    expect(await caller(guest).invite.getByToken({ token })).toMatchObject({ ownState: 'waiting', requestExpired: false });
    expect(await caller(other).invite.getByToken({ token })).toMatchObject({ ownState: null });
    const [request] = await caller(inviter).pending.incoming();
    await caller(inviter).pending.accept({ pendingId: request!.id });
    expect(await caller(guest).invite.getByToken({ token })).toMatchObject({ ownState: 'connected', requestExpired: false });
  });

  it('keeps old reusable links behind LEGACY_SLUG_INVITES', async () => {
    const [inviter, guest] = await people('legacy', ['inviter', 'guest']);
    await db.user.update({ where: { id: inviter }, data: { referralSlug: 'legacy-anna' } });
    expect(await caller(guest).invite.getByToken({ token: 'legacy-anna' })).toMatchObject({ inviterId: inviter });

    process.env.LEGACY_SLUG_INVITES = 'off';
    await expect(caller(guest).invite.getByToken({ token: 'legacy-anna' })).rejects.toMatchObject({ message: 'INVITE_RETIRED' });
    await expect(caller(guest).invite.accept({ token: inviter, viaLink: true })).rejects.toMatchObject({ message: 'INVITE_RETIRED' });
    expect(await db.pendingConnection.count({ where: { toUserId: inviter } })).toBe(0);

    delete process.env.LEGACY_SLUG_INVITES;
    expect(await caller(guest).invite.accept({ token: 'legacy-anna', viaLink: true })).toMatchObject({ pending: true });
  });
});

describe('meeting QR and Need links open requests', () => {
  it('a scanned QR asks the owner, who confirms it', async () => {
    const [owner, scanner] = await people('qr', ['owner', 'scanner']);
    const { token } = await caller(owner).invite.generate({ ttl: 60 });
    expect(await caller(scanner).invite.accept({ token })).toMatchObject({ pending: true });
    expect(await db.connection.count({ where: { OR: [{ userAId: owner }, { userBId: owner }] } })).toBe(0);
    const [request] = await caller(owner).pending.incoming();
    expect(request).toMatchObject({ fromUserId: scanner, source: 'qr' });
    await caller(owner).pending.accept({ pendingId: request!.id });
    const [userAId, userBId] = [owner, scanner].sort() as [string, string];
    expect(await db.connection.findUnique({ where: { userAId_userBId: { userAId, userBId } } })).toMatchObject({ source: 'qr' });
  });

  it('a Need link asks the author; the Need is written on the confirmed connection', async () => {
    const [author, visitor] = await people('need', ['author', 'visitor']);
    const need = await db.collection.create({
      data: { creatorId: author, type: 'EMERGENCY', amount: 20, chatLink: 'https://example.test/chat' },
    });
    expect(await caller(visitor).invite.acceptSos({ collectionId: need.id })).toMatchObject({ state: 'sent', pending: true });
    expect(await caller(visitor).invite.acceptSos({ collectionId: need.id })).toMatchObject({ state: 'pending' });
    expect(await db.connection.count({ where: { viaCollectionId: need.id } })).toBe(0);
    const request = await db.pendingConnection.findUniqueOrThrow({
      where: { fromUserId_toUserId: { fromUserId: visitor, toUserId: author } },
    });
    expect(request).toMatchObject({ source: 'need', viaCollectionId: need.id });

    // Viewing and declaring an intention do not wait for the author
    await expect(caller(visitor).collection.getById({ id: need.id })).resolves.toMatchObject({ id: need.id });

    await respondToConnectionRequest(db, request.id, author, 'accept');
    const [userAId, userBId] = [author, visitor].sort() as [string, string];
    expect(await db.connection.findUnique({ where: { userAId_userBId: { userAId, userBId } } }))
      .toMatchObject({ source: 'need', viaCollectionId: need.id });
  });

  it('a Need link that cannot send a request still lets the person view', async () => {
    const [author, declined] = await people('need-declined', ['author', 'declined']);
    const need = await db.collection.create({
      data: { creatorId: author, type: 'EMERGENCY', amount: 20, chatLink: 'https://example.test/chat' },
    });
    await db.pendingConnection.create({
      data: { fromUserId: declined, toUserId: author, status: 'REJECTED', resolvedAt: new Date() },
    });
    expect(await caller(declined).invite.acceptSos({ collectionId: need.id })).toMatchObject({ state: 'unavailable' });
  });
});

describe('a declined person can be invited again only by their own new invitation', () => {
  /** `sender` asks `decliner` directly and is declined; returns the declined row's id. */
  async function declined(sender: string, decliner: string): Promise<string> {
    await caller(sender).pending.sendDirectRequest({ targetUserId: decliner });
    const [request] = await caller(decliner).pending.incoming();
    await caller(decliner).pending.reject({ pendingId: request!.id });
    return request!.id;
  }
  const pair = (a: string, b: string) => {
    const [userAId, userBId] = [a, b].sort() as [string, string];
    return { userAId_userBId: { userAId, userBId } };
  };

  it('keeps the direct path, the Need link and an old reusable link closed', async () => {
    const [sender, decliner] = await people('decl-direct', ['sender', 'decliner']);
    const oldId = await declined(sender, decliner);

    await expect(caller(sender).pending.sendDirectRequest({ targetUserId: decliner }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Request declined' });
    const need = await db.collection.create({
      data: { creatorId: decliner, type: 'EMERGENCY', amount: 20, chatLink: 'https://example.test/chat' },
    });
    expect(await caller(sender).invite.acceptSos({ collectionId: need.id })).toMatchObject({ state: 'unavailable' });
    await db.user.update({ where: { id: decliner }, data: { referralSlug: 'decl-direct-anna' } });
    await expect(caller(sender).invite.accept({ token: 'decl-direct-anna', viaLink: true }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Request declined' });

    expect(await db.pendingConnection.findMany({ where: { fromUserId: sender }, select: { id: true, status: true } }))
      .toEqual([{ id: oldId, status: 'REJECTED' }]);
  });

  it("opens a new request through the decliner's fresh one-time link, which they still confirm", async () => {
    const [sender, decliner] = await people('decl-link', ['sender', 'decliner']);
    const oldId = await declined(sender, decliner);
    const { token, id } = await caller(decliner).invite.generate();

    expect(await caller(sender).invite.accept({ token, viaLink: true })).toMatchObject({ pending: true, connectedWith: decliner });
    const request = await db.pendingConnection.findUniqueOrThrow({
      where: { fromUserId_toUserId: { fromUserId: sender, toUserId: decliner } },
    });
    expect(request).toMatchObject({ status: 'PENDING', source: 'link' });
    expect(request.id).not.toBe(oldId);
    expect(await db.inviteLink.findUniqueOrThrow({ where: { id } })).toMatchObject({ usedById: sender });
    // Nothing connects until the decliner confirms
    expect(await db.connection.findUnique({ where: pair(sender, decliner) })).toBeNull();
    expect((await caller(decliner).pending.incoming()).map((r) => r.id)).toEqual([request.id]);

    await caller(decliner).pending.accept({ pendingId: request.id });
    expect(await db.connection.findUnique({ where: pair(sender, decliner) })).toMatchObject({ source: 'link' });
  });

  it('works with a meeting QR too; a second decline closes that token again', async () => {
    const [sender, decliner] = await people('decl-qr', ['sender', 'decliner']);
    await declined(sender, decliner);
    const { token } = await caller(decliner).invite.generate({ ttl: 60 });

    expect(await caller(sender).invite.accept({ token })).toMatchObject({ pending: true });
    const [request] = await caller(decliner).pending.incoming();
    expect(request).toMatchObject({ fromUserId: sender, source: 'qr' });
    await caller(decliner).pending.reject({ pendingId: request!.id });

    // The used token is spent: neither the page nor the bot's /start reopens it
    await expect(caller(sender).invite.accept({ token })).rejects.toMatchObject({ message: 'Invite already used' });
    await db.botStart.create({ data: { chatId: 'chat-decl-qr', inviteToken: token } });
    await applyBotStartInvite(db, sender, 'chat-decl-qr');
    await expect(caller(sender).pending.sendDirectRequest({ targetUserId: decliner })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.pendingConnection.findMany({ where: { fromUserId: sender }, select: { status: true } }))
      .toEqual([{ status: 'REJECTED' }]);
    expect(await db.connection.findUnique({ where: pair(sender, decliner) })).toBeNull();
  });

  it('does not count a link the decliner made before declining, on the page or in the bot', async () => {
    const [sender, decliner] = await people('decl-stale', ['sender', 'decliner']);
    const stale = await caller(decliner).invite.generate();
    const staleBot = await caller(decliner).invite.generate();
    await declined(sender, decliner);

    await expect(caller(sender).invite.accept({ token: stale.token, viaLink: true }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Request declined' });
    expect(await db.inviteLink.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({ usedById: null });
    await db.botStart.create({ data: { chatId: 'chat-decl-stale', inviteToken: staleBot.token } });
    await applyBotStartInvite(db, sender, 'chat-decl-stale');
    expect(await db.pendingConnection.findMany({ where: { fromUserId: sender }, select: { status: true } }))
      .toEqual([{ status: 'REJECTED' }]);
  });

  it('does not count an expired meeting QR, on the page or in the bot', async () => {
    const [sender, decliner] = await people('decl-oldqr', ['sender', 'decliner']);
    await declined(sender, decliner);
    const page = await caller(decliner).invite.generate({ ttl: 60 });
    const bot = await caller(decliner).invite.generate({ ttl: 60 });
    await db.inviteLink.updateMany({ where: { id: { in: [page.id, bot.id] } }, data: { expiresAt: new Date(Date.now() - 1000) } });

    await expect(caller(sender).invite.accept({ token: page.token, viaLink: true }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: 'Request declined' });
    await db.botStart.create({ data: { chatId: 'chat-decl-oldqr', inviteToken: bot.token } });
    await applyBotStartInvite(db, sender, 'chat-decl-oldqr');
    expect(await db.pendingConnection.findMany({ where: { fromUserId: sender }, select: { status: true } }))
      .toEqual([{ status: 'REJECTED' }]);
  });

  it('the bot fallback with the decliner\'s unused link opens the request as the page does', async () => {
    const [sender, decliner] = await people('decl-bot', ['sender', 'decliner']);
    await declined(sender, decliner);
    const { token } = await caller(decliner).invite.generate();
    await db.botStart.create({ data: { chatId: 'chat-decl-bot', inviteToken: token } });
    await applyBotStartInvite(db, sender, 'chat-decl-bot');
    expect(await db.pendingConnection.findUniqueOrThrow({
      where: { fromUserId_toUserId: { fromUserId: sender, toUserId: decliner } },
    })).toMatchObject({ status: 'PENDING', source: 'bot' });
  });

  it('still checks the 150 limit on a fresh link', async () => {
    const [sender, decliner] = await people('decl-limit', ['sender', 'decliner']);
    await declined(sender, decliner);
    const peers = Array.from({ length: MAX_CONNECTIONS }, (_, i) => `decl-limit-peer-${i}`);
    await db.user.createMany({ data: peers.map((peer) => ({ id: peer, name: peer })) });
    await db.connection.createMany({ data: peers.map((peer) => pair(decliner, peer).userAId_userBId) });
    const { token, id } = await caller(decliner).invite.generate();

    await expect(caller(sender).invite.accept({ token, viaLink: true })).rejects.toMatchObject({ message: 'CONNECTION_LIMIT_OTHER' });
    expect(await db.inviteLink.findUniqueOrThrow({ where: { id } })).toMatchObject({ usedById: null });
    expect(await db.pendingConnection.findMany({ where: { fromUserId: sender }, select: { status: true } }))
      .toEqual([{ status: 'REJECTED' }]);
  });
});

describe('unconfirmed requests expire after 24 hours', () => {
  it('are hidden at once, refused when answered, and deleted by the worker after the cooldown', async () => {
    const [to, from, fresh] = await people('expire', ['to', 'from', 'fresh']);
    const old = await db.pendingConnection.create({
      data: { fromUserId: from, toUserId: to, createdAt: new Date(Date.now() - PENDING_REQUEST_TTL_MS - 60_000) },
    });
    const live = await db.pendingConnection.create({ data: { fromUserId: fresh, toUserId: to } });

    expect((await caller(to).pending.incoming()).map((r) => r.id)).toEqual([live.id]);
    expect(await caller(to).pending.incomingCount()).toEqual({ count: 1 });
    expect(await caller(from).pending.myPending()).toEqual([]);
    // The sender sees the 7-day wait of an expired request (H2), not a waiting one
    expect(await caller(from).pending.directStatus({ targetUserId: to })).toMatchObject({ status: 'expired', mine: true });
    expect(await caller(to).pending.directStatus({ targetUserId: from })).toMatchObject({ status: 'none' });

    await expect(respondToConnectionRequest(db, old.id, to, 'accept')).rejects.toMatchObject({ message: 'REQUEST_EXPIRED' });
    // The expired row stays as the sender's cooldown trace
    expect(await db.pendingConnection.findUnique({ where: { id: old.id } })).not.toBeNull();

    // The worker keeps it through the cooldown, then deletes it; a live request is never touched
    await expirePendingRequests(db);
    expect(await db.pendingConnection.findUnique({ where: { id: old.id } })).not.toBeNull();
    await db.pendingConnection.update({
      where: { id: old.id }, data: { createdAt: new Date(Date.now() - PENDING_REQUEST_TTL_MS - EXPIRED_REQUEST_COOLDOWN_MS - 60_000) },
    });
    expect(await expirePendingRequests(db)).toBeGreaterThanOrEqual(1);
    expect(await db.pendingConnection.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await db.pendingConnection.findUnique({ where: { id: live.id } })).not.toBeNull();

    // Once the trace is gone, a direct request opens as usual
    await expect(caller(from).pending.sendDirectRequest({ targetUserId: to })).resolves.toMatchObject({ success: true });
    expect((await caller(to).pending.incoming()).map((r) => r.fromUserId).sort()).toEqual([fresh, from].sort());
  });
});

describe('the 150 limit', () => {
  it('counts only connections to live accounts', async () => {
    const [full, next] = await people('limit', ['full', 'next']);
    const others = Array.from({ length: MAX_CONNECTIONS }, (_, i) => `limit-peer-${i}`);
    await db.user.createMany({ data: others.map((id) => ({ id, name: id })) });
    await db.connection.createMany({
      data: others.map((id) => {
        const [userAId, userBId] = [full, id].sort() as [string, string];
        return { userAId, userBId };
      }),
    });
    await expect(assertConnectionSlots(db, full, next)).rejects.toMatchObject({ message: 'CONNECTION_LIMIT_SELF' });
    await db.user.update({ where: { id: others[0]! }, data: { deletedAt: new Date() } });
    await expect(assertConnectionSlots(db, full, next)).resolves.toBeUndefined();
  });
});

describe('mute instead of removal', () => {
  it('has no user-facing removal and a mute that is idempotent both ways', async () => {
    const [me, them] = await people('mute', ['me', 'them']);
    await connect(me, them);
    expect(Object.keys(appRouter._def.procedures)).not.toContain('connection.revoke');
    // Nor for a Need author about someone who came by the Need link: a confirmed connection stays
    expect(Object.keys(appRouter._def.procedures)).not.toContain('collection.removeJoiner');
    const settings = caller(me).settings;
    await settings.addIgnore({ userId: them });
    await settings.addIgnore({ userId: them });
    expect(await settings.isIgnored({ userId: them })).toEqual({ muted: true });
    expect(await db.ignoreEntry.count({ where: { fromUserId: me } })).toBe(1);
    await settings.removeIgnore({ userId: them });
    await settings.removeIgnore({ userId: them });
    expect(await settings.isIgnored({ userId: them })).toEqual({ muted: false });
  });

  it('keeps a request from a muted person in the app without a message outside it', async () => {
    const [me, between, far, loud] = await people('mutefar', ['me', 'between', 'far', 'loud']);
    await connect(me, between);
    await connect(between, far);
    await connect(between, loud);
    await db.platformAccount.create({ data: { userId: me, platform: 'TELEGRAM', platformId: 'tg-mutefar' } });
    await caller(me).settings.addIgnore({ userId: far });

    await caller(far).pending.sendDirectRequest({ targetUserId: me });
    await caller(loud).pending.sendDirectRequest({ targetUserId: me });
    // The second request proves the channel works; the muted person's one was sent before it
    await expect.poll(() => telegramTo('tg-mutefar').length).toBe(1);
    expect(telegramTo('tg-mutefar')[0]!.text).toContain(loud);
    expect((await db.notificationDelivery.findMany({ where: { userId: me } }))).toHaveLength(1);
    expect(await db.pendingConnection.count({ where: { toUserId: me, status: 'PENDING' } })).toBe(2);
  });

  it('silences the Needs of a distant person for the one who muted them, not for people behind', async () => {
    const [author, between, muter, behind] = await people('mutewave', ['author', 'between', 'muter', 'behind']);
    await connect(author, between);
    await connect(between, muter);
    await connect(muter, behind);
    invalidateGraph();
    await caller(muter).settings.addIgnore({ userId: author });
    const need = await db.collection.create({
      data: { creatorId: author, type: 'EMERGENCY', amount: 100, chatLink: 'https://example.test/chat' },
    });
    await sendCollectionNotifications(db, need.id, author, 'NEW_COLLECTION');
    const told = await db.notification.findMany({ where: { collectionId: need.id }, select: { userId: true } });
    expect(told.map((n) => n.userId).sort()).toEqual([behind, between].sort());

    // Muted after the first notice: the closing notice comes only to the one who takes part
    await caller(behind).settings.addIgnore({ userId: author });
    await caller(between).settings.addIgnore({ userId: author });
    await db.obligation.create({ data: { collectionId: need.id, userId: between, amount: 10 } });
    await caller(author).collection.close({ id: need.id });
    const closed = await db.notification.findMany({
      where: { collectionId: need.id, type: 'COLLECTION_CLOSED' }, select: { userId: true },
    });
    expect(closed.map((n) => n.userId)).toEqual([between]);
  });

  it('is quiet about a request from a muted person through an old reusable link too', async () => {
    const [me, muted, loud] = await people('muteslug', ['me', 'muted', 'loud']);
    await db.user.update({ where: { id: me }, data: { referralSlug: 'muteslug-me' } });
    await db.platformAccount.create({ data: { userId: me, platform: 'TELEGRAM', platformId: 'tg-muteslug' } });
    await caller(me).settings.addIgnore({ userId: muted });
    await caller(muted).invite.accept({ token: 'muteslug-me', viaLink: true });
    await caller(loud).invite.accept({ token: 'muteslug-me', viaLink: true });
    await expect.poll(() => telegramTo('tg-muteslug').length).toBe(1);
    expect(telegramTo('tg-muteslug')[0]!.text).toContain(loud);
    expect(await db.pendingConnection.count({ where: { toUserId: me, status: 'PENDING' } })).toBe(2);
  });
});

describe('notifications for an accepted invitation', () => {
  it('reach the inviter by push and Telegram, with buttons to confirm, whatever the channel', async () => {
    const [inviter, guest] = await people('notify', ['inviter', 'guest']);
    await db.user.update({ where: { id: inviter }, data: { notifyChannel: 'APP' } });
    await db.platformAccount.create({ data: { userId: inviter, platform: 'TELEGRAM', platformId: 'tg-notify-inviter' } });
    await db.pushSubscription.create({ data: { userId: inviter, endpoint: 'https://fcm.googleapis.com/fcm/send/notify-inviter', p256dh: 'k', auth: 'k' } });
    const { token } = await caller(inviter).invite.generate();
    await caller(guest).invite.accept({ token, viaLink: true });
    const request = await db.pendingConnection.findUniqueOrThrow({
      where: { fromUserId_toUserId: { fromUserId: guest, toUserId: inviter } },
    });

    await expect.poll(() => telegramTo('tg-notify-inviter').length).toBe(1);
    await expect.poll(() => webPushTransport.mock.calls.length).toBe(1);
    const [message] = telegramTo('tg-notify-inviter');
    expect(message!.text).toContain('Приглашение принято');
    expect(message!.text).toContain(guest);
    expect(JSON.stringify(message!.reply_markup)).toContain(`pc_a:${request.id}`);
    const pushBody = JSON.parse(String(webPushTransport.mock.calls[0]![1])) as { title: string };
    expect(pushBody.title).toBe('Приглашение принято');
    // Not the old "accepted" text on creation
    expect(message!.text).not.toContain('Знакомство подтверждено');
  });

  it('falls back to Telegram when the app channel has no push', async () => {
    expect(pickChannel({ notifyChannel: 'APP', hasPush: false, telegramId: 'chat' })).toBe('TELEGRAM');
    expect(pickChannel({ notifyChannel: 'APP', hasPush: true, telegramId: 'chat' })).toBe('APP');
    expect(pickChannel({ notifyChannel: 'APP', hasPush: false, telegramId: null })).toBe('APP');

    const [requester, answerer] = await people('fallback', ['requester', 'answerer']);
    await db.user.update({ where: { id: requester }, data: { notifyChannel: 'APP' } });
    await db.platformAccount.create({ data: { userId: requester, platform: 'TELEGRAM', platformId: 'tg-fallback' } });
    await sendPendingNotification(db, requester, 'accepted', answerer);
    expect(telegramTo('tg-fallback')).toHaveLength(1);
    expect(await caller(requester).settings.get()).toMatchObject({ notifyChannel: 'APP', effectiveChannel: 'TELEGRAM' });
  });
});
