import * as database from '@so/db';
import type { PrismaClient } from '@so/db';
import type { Job } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

const { sendMail } = vi.hoisted(() => {
  for (const key of [
    'ADMIN_IDS', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY',
    'RESEND_API_KEY', 'LEGACY_SLUG_INVITES', 'XAI_API_KEY', 'OPENAI_API_KEY',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-account-safety-test-key';
  // A fake token: every Telegram call goes to the stubbed fetch below, never to the network
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  return { sendMail: vi.fn(async () => {}) };
});
vi.mock('../src/services/mail.service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/mail.service.js')>(), sendMail,
}));
vi.mock('../src/services/translate.service.js', () => ({ translateWithCache: async (text: string) => text }));

const { appRouter } = await import('../src/routers/index.js');
const { signInTelegramUser } = await import('../src/routers/auth.router.js');
const { deleteUserAccount } = await import('../src/services/account-deletion.service.js');
const { requestEmailCode } = await import('../src/services/email-code.service.js');
const { resolveExternalIdentity } = await import('../src/services/identity.service.js');
const { invalidateGraph } = await import('../src/services/graph-cache.service.js');
const { sendTelegramMessage, removeBlockedUser, sendSupportReply } = await import('../src/services/telegram-bot.service.js');
const { processScheduledPost } = await import('../src/workers/scheduled-post.worker.js');
const { processTgBroadcast } = await import('../src/workers/tg-broadcast.worker.js');
const { processOnboardingReminder } = await import('../src/workers/onboarding-reminder.worker.js');

/** What Telegram answers for a chat; every other chat gets `ok`. */
const answers = new Map<string, () => Response>();
const blockedBot = () => Response.json({ ok: false, description: 'Forbidden: bot was blocked by the user' }, { status: 403 });
type TelegramBody = { chat_id: string | number; text?: string; caption?: string };
const telegram = vi.fn<typeof fetch>(async (input, init) => {
  if (new URL(String(input)).hostname !== 'api.telegram.org') throw new Error('Unexpected network request');
  const body = JSON.parse(String(init!.body)) as TelegramBody;
  return answers.get(String(body.chat_id))?.() ?? Response.json({ ok: true, result: { message_id: 1 } });
});
const sentTo = (chat: string) => telegram.mock.calls
  .map(([, init]) => JSON.parse(String(init!.body)) as TelegramBody).filter((body) => String(body.chat_id) === chat);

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
afterEach(() => {
  answers.clear();
  telegram.mockClear();
});

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });
async function person(id: string, data: Record<string, unknown> = {}) {
  await db.user.create({ data: { id, name: id, monthlyBudget: 10, remainingBudget: 10, ...data } });
  return id;
}
async function connect(a: string, b: string) {
  const [userAId, userBId] = [a, b].sort() as [string, string];
  await db.connection.create({ data: { userAId, userBId } });
  invalidateGraph([a, b]);
}
const telegramOf = (userId: string, platformId: string) => db.platformAccount.create({ data: { userId, platform: 'TELEGRAM', platformId } });

describe('an account its owner deleted', () => {
  it('keeps nothing that leads back to the person, who can start again', async () => {
    const me = await person('del-me', { email: 'del-me@test.local', emailVerifiedAt: new Date(), city: 'Kyiv', latitude: 50, longitude: 30 });
    await connect(me, await person('del-friend'));
    await telegramOf(me, '9001');
    await db.platformAccount.create({ data: { userId: me, platform: 'GOOGLE', platformId: 'del-google', accessToken: 'secret' } });
    await db.pushSubscription.create({ data: { userId: me, endpoint: 'https://fcm.googleapis.com/fcm/send/del-me', p256dh: 'k', auth: 'k' } });
    await db.chatMessage.create({ data: { userId: me, userMessage: 'private', assistantMessage: 'answer' } });

    expect(await deleteUserAccount(db, me)).toEqual({ mode: 'soft' });
    expect(await db.user.findUniqueOrThrow({ where: { id: me } })).toMatchObject({
      name: 'Deleted user', email: null, city: null, latitude: null, longitude: null,
    });
    const left = await Promise.all([
      db.platformAccount.count({ where: { userId: me } }), db.pushSubscription.count({ where: { userId: me } }), db.chatMessage.count({ where: { userId: me } }),
    ]);
    expect(left).toEqual([0, 0, 0]);

    const again = await signInTelegramUser(db, { id: 9001, first_name: 'Me' } as never, 'token');
    expect(again).toMatchObject({ isNew: true });
    expect(again.userId).not.toBe(me);
  });

  it('gives a new account also when it was deleted before its sign-in data was cleared', async () => {
    const byTelegram = await person('old-tg', { deletedAt: new Date(), name: 'Deleted user', monthlyBudget: 0, remainingBudget: 0 });
    await telegramOf(byTelegram, '9002');
    expect((await signInTelegramUser(db, { id: 9002, first_name: 'Me' } as never, 'token')).userId).not.toBe(byTelegram);

    const byEmail = await person('old-mail', { deletedAt: new Date(), monthlyBudget: 0, email: 'old@test.local', emailVerifiedAt: new Date() });
    const google = await resolveExternalIdentity(db, { platform: 'GOOGLE', platformId: 'old-g', verifiedEmail: 'old@test.local', name: 'Me' });
    expect(google).toMatchObject({ isNew: true });
    expect(await db.user.findUniqueOrThrow({ where: { id: byEmail } })).toMatchObject({ email: null });
  });
});

describe('a person who blocked the bot', () => {
  it('keeps the account when Telegram is not the only way in', async () => {
    const google = await person('blk-google');
    await telegramOf(google, '9101');
    await db.platformAccount.create({ data: { userId: google, platform: 'GOOGLE', platformId: 'blk-google' } });
    const mail = await person('blk-mail', { email: 'blk@test.local', emailVerifiedAt: new Date() });
    await telegramOf(mail, '9102');
    answers.set('9101', blockedBot);
    answers.set('9102', blockedBot);

    expect(await sendTelegramMessage('9101', 'news')).toBe(false);
    expect(await sendTelegramMessage('9102', 'news')).toBe(false);
    expect(await db.user.count({ where: { id: { in: [google, mail] }, deletedAt: null } })).toBe(2);
  });

  it('is brought back by signing in, also with invitees and no connections', async () => {
    const inviter = await person('blk-inviter');
    const guest = await person('blk-guest');
    await db.inviteLink.create({ data: { token: 'blk-invite', inviterId: inviter, usedById: guest, usedAt: new Date() } });
    await telegramOf(inviter, '9103');
    await removeBlockedUser('9103');
    expect((await db.user.findUniqueOrThrow({ where: { id: inviter } })).deletedAt).not.toBeNull();

    expect(await signInTelegramUser(db, { id: 9103, first_name: 'Inviter' } as never, 'token')).toEqual({ userId: inviter, isNew: false });
    expect(await db.user.findUniqueOrThrow({ where: { id: inviter } })).toMatchObject({ deletedAt: null, name: 'Inviter' });
  });

  it('is removed without telling the inviter that they deleted their account', async () => {
    const inviter = await person('blk-host');
    const guest = await person('blk-quiet');
    await db.inviteLink.create({ data: { token: 'blk-quiet', inviterId: inviter, usedById: guest, usedAt: new Date() } });
    await telegramOf(inviter, '9104');
    await telegramOf(guest, '9105');
    await removeBlockedUser('9105');
    expect(await db.user.count({ where: { id: guest } })).toBe(0);
    // The person's own deletion still tells the inviter
    const leaving = await person('blk-leaving');
    await db.inviteLink.create({ data: { token: 'blk-leaving', inviterId: inviter, usedById: leaving, usedAt: new Date() } });
    await deleteUserAccount(db, leaving);
    await vi.waitFor(() => expect(sentTo('9104')).toHaveLength(1));
    expect(sentTo('9104')[0]!.text).toContain('blk-leaving');
  });

  it('is not woken or renamed by a stranger who owns the unproven e-mail', async () => {
    const muted = await person('blk-unproven', { email: 'unproven@test.local', passwordHash: 'x', deletedAt: new Date(), name: 'Deleted user' });
    await expect(resolveExternalIdentity(db, { platform: 'GOOGLE', platformId: 'unproven-g', verifiedEmail: 'unproven@test.local', name: 'Stranger' }))
      .rejects.toThrow();
    const row = await db.user.findUniqueOrThrow({ where: { id: muted } });
    expect(row.name).toBe('Deleted user');
    expect(row.deletedAt).not.toBeNull();
  });
});

describe('profile photo', () => {
  it('stays the uploaded one after signing in again', async () => {
    const me = await person('photo-me', { photoUrl: '/api/avatar/photo-me/abc' });
    await telegramOf(me, '9201');
    await signInTelegramUser(db, { id: 9201, first_name: 'Me', photo_url: 'https://t.me/i/userpic/320/new.jpg' } as never, 'token');
    expect((await db.user.findUniqueOrThrow({ where: { id: me } })).photoUrl).toBe('/api/avatar/photo-me/abc');

    await db.user.update({ where: { id: me }, data: { photoUrl: 'https://t.me/i/userpic/320/old.jpg' } });
    await signInTelegramUser(db, { id: 9201, first_name: 'Me', photo_url: 'https://t.me/i/userpic/320/new.jpg' } as never, 'token');
    expect((await db.user.findUniqueOrThrow({ where: { id: me } })).photoUrl).toBe('https://t.me/i/userpic/320/new.jpg');
  });

  it('cannot point to a stranger\'s host', async () => {
    const me = await person('photo-host');
    for (const photoUrl of ['https://example.com/x.png', '/api/avatar/someone-else/abc', 'javascript:alert(1)']) {
      await expect(caller(me).user.update({ photoUrl })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await caller(me).user.update({ photoUrl: '' });
    await caller(me).user.update({ photoUrl: 'https://t.me/i/userpic/320/me.jpg' });
  });
});

describe('codes', () => {
  it('leaves only the latest link code of a person working', async () => {
    const me = await person('code-me');
    const first = await caller(me).auth.generateLinkCode();
    const second = await caller(me).auth.generateLinkCode();
    const rows = await db.linkingCode.findMany({ where: { userId: me } });
    expect(rows.map((r) => r.code)).toEqual([second.code]);
    if (first.code !== second.code) {
      await expect(caller(me).auth.loginWithLinkCode({ code: first.code })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('does not count a letter that was never sent', async () => {
    sendMail.mockRejectedValueOnce(new Error('mail is down'));
    await expect(requestEmailCode(db, 'nomail@test.local')).rejects.toThrow('mail is down');
    await expect(requestEmailCode(db, 'nomail@test.local')).resolves.toMatchObject({ resendInSec: 60 });
  });
});

describe('connections', () => {
  it('limits direct requests per person', async () => {
    const me = await person('req-many');
    await db.user.createMany({ data: Array.from({ length: 31 }, (_, i) => ({ id: `req-to-${i}`, name: `req-to-${i}` })) });
    for (let i = 0; i < 30; i++) await caller(me).pending.sendDirectRequest({ targetUserId: `req-to-${i}` });
    await expect(caller(me).pending.sendDirectRequest({ targetUserId: 'req-to-30' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  }, 60_000);

  it('answers a crossed request together with the accepted one', async () => {
    const [a, b] = [await person('cross-a'), await person('cross-b')];
    const mine = await db.pendingConnection.create({ data: { fromUserId: a, toUserId: b } });
    await db.pendingConnection.create({ data: { fromUserId: b, toUserId: a } });
    await caller(b).pending.accept({ pendingId: mine.id });
    expect(await db.pendingConnection.count({ where: { status: 'PENDING', fromUserId: { in: [a, b] } } })).toBe(0);
  });

  it('gives the backup the contacts of direct connections only, the same as the person pages', async () => {
    const [me, friend, second, stranger, gone] = [
      await person('bk-me'), await person('bk-friend', { phone: '+100' }), await person('bk-second', { phone: '+200' }),
      await person('bk-stranger', { phone: '+300' }), await person('bk-gone', { phone: '+400', deletedAt: new Date() }),
    ];
    for (const id of [friend, second, gone]) await connect(me, id);
    for (const userId of [friend, second, stranger, gone]) await db.userContact.create({ data: { userId, type: 'telegram', value: `@${userId}` } });

    const api = caller(me);
    const rows = await api.connection.contactsForBackup({ userIds: [friend, second, stranger, gone, me] });
    expect(rows.map((r) => r.userId).sort()).toEqual([friend, second]);
    for (const row of rows) {
      expect(row.phone).toBe((await api.user.getById({ userId: row.userId })).phone);
      const page = await api.user.getContacts({ userId: row.userId });
      expect(row.contacts).toEqual(page.map(({ type, value }) => ({ type, value })));
    }
  });
});

describe('phone and contacts of a person', () => {
  const DAY = 24 * 60 * 60 * 1000;
  let run = 0;
  /** A viewer at the 2nd handshake of a target who has a phone and one contact. */
  async function pair() {
    const n = ++run;
    const [viewer, middle, target] = [
      await person(`ct-viewer-${n}`), await person(`ct-middle-${n}`), await person(`ct-target-${n}`, { phone: '+100' }),
    ];
    await connect(viewer, middle);
    await connect(middle, target);
    await db.userContact.create({ data: { userId: target, type: 'telegram', value: '@target' } });
    return { viewer, middle, target };
  }
  const need = (creatorId: string, status: 'ACTIVE' | 'BLOCKED' | 'CLOSED' | 'CANCELLED') => db.collection.create({
    data: { creatorId, type: 'EMERGENCY', amount: 100, chatLink: 'https://t.me/need', status, ...(status === 'CLOSED' ? { closedAt: new Date() } : {}) },
  });
  const notify = (userId: string, collectionId: string, type: 'NEW_COLLECTION' | 'COLLECTION_CLOSED' = 'NEW_COLLECTION') =>
    db.notification.create({ data: { userId, collectionId, type, expiresAt: new Date(Date.now() + DAY) } });
  const join = (userId: string, collectionId: string, unsubscribedAt: Date | null = null) =>
    db.obligation.create({ data: { userId, collectionId, amount: 10, unsubscribedAt } });
  /** The phone and the contacts always follow one rule: both or neither. */
  async function sees(viewer: string, target: string) {
    const phone = (await caller(viewer).user.getById({ userId: target })).phone;
    const contacts = await caller(viewer).user.getContacts({ userId: target });
    expect(contacts.length > 0).toBe(phone !== null);
    return phone !== null;
  }

  it('stay closed at the 2nd handshake without a shared Need, and open for the person and an acquaintance', async () => {
    const { viewer, middle, target } = await pair();
    expect(await sees(viewer, target)).toBe(false);
    expect(await sees(middle, target)).toBe(true);
    expect((await caller(target).user.getById({ userId: target })).phone).toBe('+100');
  });

  it('do not depend on the retired switch', async () => {
    const { viewer, middle, target } = await pair();
    await db.user.update({ where: { id: target }, data: { hideContacts: true } });
    expect(await sees(viewer, target)).toBe(false);
    expect(await sees(middle, target)).toBe(true);
    const settings = await caller(target).settings.get();
    expect(settings).not.toHaveProperty('hideContacts');
  });

  it('open to the people notified about an open Need, and close with it', async () => {
    const { viewer, target } = await pair();
    const row = await need(target, 'ACTIVE');
    expect(await sees(viewer, target)).toBe(false);
    await notify(viewer, row.id);
    expect(await sees(viewer, target)).toBe(true);
    // Intentions cover the amount: the Need is still open
    await db.collection.update({ where: { id: row.id }, data: { status: 'BLOCKED' } });
    expect(await sees(viewer, target)).toBe(true);
    for (const status of ['CLOSED', 'CANCELLED'] as const) {
      await db.collection.update({ where: { id: row.id }, data: { status } });
      expect(await sees(viewer, target)).toBe(false);
    }
  });

  it('do not open the other way: being notified shows nothing of the notified person', async () => {
    const { viewer, target } = await pair();
    await notify(target, (await need(viewer, 'ACTIVE')).id);
    expect(await sees(viewer, target)).toBe(false);
  });

  it('open both ways after a Participation, whatever became of the Need', async () => {
    for (const status of ['ACTIVE', 'BLOCKED', 'CLOSED', 'CANCELLED'] as const) {
      const mine = await pair();
      await join(mine.viewer, (await need(mine.target, status)).id);
      expect(await sees(mine.viewer, mine.target)).toBe(true);
      const theirs = await pair();
      await join(theirs.target, (await need(theirs.viewer, status)).id);
      expect(await sees(theirs.viewer, theirs.target)).toBe(true);
    }
  });

  it('do not open after a withdrawn Participation or to two participants of somebody else\'s Need', async () => {
    const { viewer, middle, target } = await pair();
    await join(viewer, (await need(target, 'CLOSED')).id, new Date());
    const third = await need(middle, 'ACTIVE');
    await join(viewer, third.id);
    await join(target, third.id);
    expect(await sees(viewer, target)).toBe(false);
  });

  it('leave the list of acquaintances open to every signed-in person', async () => {
    const { middle, target } = await pair();
    const stranger = await person(`ct-stranger-${run}`);
    expect(await sees(stranger, target)).toBe(false);
    expect((await caller(stranger).connection.listForUser({ userId: target })).map((p) => p.userId)).toEqual([middle]);
  });
});

describe('mailings', () => {
  it('goes on with a photo post after a restart, without a second copy', async () => {
    const [done, waiting, deleted] = [await person('post-done'), await person('post-waiting'), await person('post-deleted', { deletedAt: new Date() })];
    await telegramOf(done, '9301');
    await telegramOf(waiting, '9302');
    await telegramOf(deleted, '9303');
    const interrupted = { text: 'Hello', mediaType: 'photo', mediaFileId: 'file', scheduledAt: new Date(), status: 'SENT' as const, sentAt: new Date(), createdById: done };
    const post = await db.scheduledPost.create({ data: { ...interrupted, errorMessage: 'sending' } });
    await db.scheduledPostDelivery.create({ data: { postId: post.id, userId: done } });
    // Cut off by a version that wrote nobody down until the end: it cannot be continued without second copies
    const old = await db.scheduledPost.create({ data: interrupted });
    const quietFor = (minutes: number) => db.$executeRaw`
      UPDATE scheduled_posts SET "updatedAt" = "updatedAt" - make_interval(mins => ${minutes}::int) WHERE "id" IN (${post.id}, ${old.id})`;

    // Somebody touched it two minutes ago: another process may still be sending
    await quietFor(2);
    await processScheduledPost({} as Job);
    expect(telegram).not.toHaveBeenCalled();

    await quietFor(20);
    await processScheduledPost({} as Job);
    expect(sentTo('9301')).toHaveLength(0);
    expect(sentTo('9302')).toHaveLength(1);
    expect(sentTo('9303')).toHaveLength(0);
    const finished = await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(finished.sentCount).toBeGreaterThanOrEqual(2);
    expect(finished.errorMessage).toBeNull();

    telegram.mockClear();
    await quietFor(20);
    await processScheduledPost({} as Job);
    expect(sentTo('9302')).toHaveLength(0);
  }, 20_000);

  it('goes on with a text mailing behind the last finished batch', async () => {
    const messages = Array.from({ length: 30 }, (_, i) => ({ telegramId: `94${String(i).padStart(2, '0')}`, text: 'Hello' }));
    await processTgBroadcast({ data: { messages }, progress: 25, updateProgress: vi.fn() } as never);
    expect(sentTo('9400')).toHaveLength(0);
    expect(sentTo('9425')).toHaveLength(1);
    expect(telegram).toHaveBeenCalledTimes(5);
  });

  it('sends an answer of the team as plain text when it is not valid HTML', async () => {
    let first = true;
    answers.set('9501', () => {
      const refuse = first;
      first = false;
      return refuse ? Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 }) : Response.json({ ok: true });
    });
    expect(await sendSupportReply('9501', 'I <3 this')).toBe(true);
    expect(sentTo('9501').map((m) => m.text)).toEqual(['📩 I <3 this', '📩 I &lt;3 this']);
  });

  it('moves a refused reminder on instead of trying it every hour', async () => {
    await db.botStart.create({ data: { chatId: '9601', name: 'New', language: 'ru', createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
    answers.set('9601', () => Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 }));
    await processOnboardingReminder({} as Job);
    expect(await db.botStart.findUniqueOrThrow({ where: { chatId: '9601' } })).toMatchObject({ reminderSent: 1 });
  });
});
