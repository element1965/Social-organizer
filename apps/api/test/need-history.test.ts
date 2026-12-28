import * as database from '@so/db';
import type { PrismaClient } from '@so/db';
import { readFileSync } from 'node:fs';
import type { Job } from 'bullmq';
import { REGULAR_CYCLE_DAYS } from '@so/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of [
    'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-need-history-test-key';
  process.env.ADMIN_IDS = 'hist-admin';
});
const { appRouter } = await import('../src/routers/index.js');
const { invalidateGraph } = await import('../src/services/graph-cache.service.js');
const { sendCollectionNotifications } = await import('../src/services/notification.service.js');
const { processExpireNotifications } = await import('../src/workers/expire-notifications.worker.js');
const { processCycleClose } = await import('../src/workers/cycle-close.worker.js');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
  vi.spyOn(database, 'getDb').mockReturnValue(db);
  await db.user.create({ data: { id: 'hist-admin', name: 'hist-admin' } });
}, 60_000);
afterAll(async () => {
  vi.restoreAllMocks();
  await dispose?.();
}, 30_000);

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });
let run = 0;
/** People under a fresh prefix, named by their role. */
async function people<T extends string>(...names: T[]): Promise<Record<T, string>> {
  const prefix = `hist${++run}`;
  const ids = Object.fromEntries(names.map((name) => [name, `${prefix}-${name}`])) as Record<T, string>;
  await db.user.createMany({ data: names.map((name) => ({ id: ids[name], name })) });
  return ids;
}
async function connect(...pairs: Array<[string, string]>) {
  await db.connection.createMany({ data: pairs.map((pair) => {
    const [userAId, userBId] = [...pair].sort() as [string, string];
    return { userAId, userBId };
  }) });
  invalidateGraph(pairs.flat());
}
const need = (creatorId: string, data: Record<string, unknown> = {}) =>
  db.collection.create({ data: { creatorId, type: 'EMERGENCY', amount: 100, chatLink: 'https://t.me/need', ...data } });
type NoticeType = 'NEW_COLLECTION' | 'RE_NOTIFY' | 'SPECIAL_AUTHOR' | 'COLLECTION_CLOSED' | 'COLLECTION_BLOCKED' | 'CYCLE_RENEWED';
const notice = (userId: string, collectionId: string, data: Record<string, unknown> & { type?: NoticeType } = {}) =>
  db.notification.create({ data: { userId, collectionId, type: 'NEW_COLLECTION', expiresAt: new Date(Date.now() + DAY), ...data } });
const opened = async (id: string) => (await db.notification.findUniqueOrThrow({ where: { id } })).openedAt;

describe('when a person opened a notification', () => {
  it('is written by opening the Need, also after the entry expired, and only once', async () => {
    const { author, told, other } = await people('author', 'told', 'other');
    const row = await need(author);
    const first = await notice(told, row.id, { status: 'EXPIRED' });
    const second = await notice(told, row.id, { type: 'RE_NOTIFY' });
    const foreign = await notice(other, row.id);
    await caller(author).collection.getById({ id: row.id });
    expect(await opened(first.id)).toBeNull();

    await caller(told).collection.getById({ id: row.id });
    const at = await opened(first.id);
    expect(at).toBeInstanceOf(Date);
    expect(await opened(second.id)).toEqual(at);
    expect(await opened(foreign.id)).toBeNull();
    expect((await db.notification.findUniqueOrThrow({ where: { id: first.id } })).status).toBe('EXPIRED');

    await caller(told).collection.getById({ id: row.id });
    expect(await opened(first.id)).toEqual(at);
  });

  it.each(['markRead', 'dismiss', 'dismissNeed', 'participate'] as const)('is written by a reaction: %s', async (reaction) => {
    const { author, told } = await people('author', 'told');
    const row = await need(author);
    const entry = await notice(told, row.id);
    const api = caller(told);
    if (reaction === 'markRead') await api.notification.markRead({ id: entry.id });
    if (reaction === 'dismiss') await api.notification.dismiss({ id: entry.id });
    if (reaction === 'dismissNeed') await api.notification.dismissNeed({ collectionId: row.id });
    if (reaction === 'participate') await api.obligation.create({ collectionId: row.id, amount: 5 });
    expect(await opened(entry.id)).toBeInstanceOf(Date);
  });

  it('is not written by the system: closing, reaching the amount, or expiring', async () => {
    const { author, told, payer } = await people('author', 'told', 'payer');
    const closed = await need(author);
    const byClose = await notice(told, closed.id);
    await caller(author).collection.close({ id: closed.id });
    const covered = await need(author, { type: 'REGULAR', amount: 10, currentCycleStart: new Date() });
    const byGoal = await notice(told, covered.id);
    await caller(payer).obligation.create({ collectionId: covered.id, amount: 10, isSubscription: true });
    const old = await need(author, { status: 'CLOSED' });
    const byTime = await notice(told, old.id, { expiresAt: new Date(Date.now() - HOUR) });
    await processExpireNotifications({} as Job);

    const rows = await db.notification.findMany({ where: { id: { in: [byClose.id, byGoal.id, byTime.id] } }, orderBy: { createdAt: 'asc' } });
    expect(rows.map(({ status, openedAt }) => [status, openedAt])).toEqual([['READ', null], ['EXPIRED', null], ['EXPIRED', null]]);
  });

  it('is filled in for old entries by the migration only where the person reacted', async () => {
    const { author, told, member } = await people('author', 'told', 'member');
    const open = await need(author);
    const closedAt = new Date(Date.now() - DAY);
    const closed = await need(author, { status: 'CLOSED', closedAt });
    await db.obligation.create({ data: { userId: member, collectionId: closed.id, amount: 5 } });
    const cases = {
      unread: await notice(told, open.id),
      read: await notice(told, open.id, { wave: 2, status: 'READ' }),
      dismissed: await notice(told, open.id, { wave: 3, status: 'DISMISSED' }),
      expired: await notice(told, open.id, { wave: 4, status: 'EXPIRED' }),
      readByClosing: await notice(told, closed.id, { status: 'READ', updatedAt: closedAt }),
      // Before 22 November 2026 closing wrote its own time, a moment after the Need's
      readByOldClosing: await notice(told, closed.id, { wave: 3, status: 'READ', updatedAt: new Date(closedAt.getTime() + 40) }),
      readBeforeClosing: await notice(told, closed.id, { wave: 2, status: 'READ', updatedAt: new Date(closedAt.getTime() - HOUR) }),
      tookPart: await notice(member, closed.id, { status: 'EXPIRED' }),
      noticeOfMember: await notice(member, closed.id, { type: 'COLLECTION_CLOSED', wave: 0, status: 'EXPIRED' }),
    };
    const sql = readFileSync(new URL('../../../packages/db/prisma/migrations/20261228120000_need_history/migration.sql', import.meta.url), 'utf8');
    const backfill = sql.slice(sql.indexOf('UPDATE "notifications"'), sql.indexOf(';', sql.indexOf('UPDATE "notifications"')));
    await db.$executeRawUnsafe(backfill);
    const result = Object.fromEntries(await Promise.all(Object.entries(cases).map(async ([name, { id }]) => [name, (await opened(id)) !== null])));
    expect(result).toEqual({
      unread: false, read: true, dismissed: true, expired: false, readByClosing: false, readByOldClosing: false, readBeforeClosing: true, tookPart: true, noticeOfMember: false,
    });
    const before = await db.notification.findMany({ orderBy: { id: 'asc' }, select: { openedAt: true } });
    await db.$executeRawUnsafe(backfill);
    expect(await db.notification.findMany({ orderBy: { id: 'asc' }, select: { openedAt: true } })).toEqual(before);
  });
});

describe('the hourly clean-up', () => {
  it('keeps request entries of a closed Need for good and still removes the other kinds', async () => {
    const { author, told } = await people('author', 'told');
    const row = await need(author, { status: 'CLOSED' });
    const old = { status: 'EXPIRED', expiresAt: new Date(Date.now() - 30 * DAY) };
    const kept = [
      await notice(told, row.id, old), await notice(told, row.id, { ...old, type: 'RE_NOTIFY', status: 'DISMISSED' }),
      await notice(told, row.id, { ...old, type: 'SPECIAL_AUTHOR' }),
    ];
    for (const type of ['COLLECTION_CLOSED', 'COLLECTION_BLOCKED', 'CYCLE_RENEWED'] as const) await notice(told, row.id, { ...old, type });
    await processExpireNotifications({} as Job);
    const left = await db.notification.findMany({ where: { collectionId: row.id }, select: { id: true } });
    expect(left.map(({ id }) => id).sort()).toEqual(kept.map(({ id }) => id).sort());
  });
});

describe('the history of a person', () => {
  it('shows two counts to every signed-in person', async () => {
    const { author, me, stranger } = await people('author', 'me', 'stranger');
    const [closed, open, left, cancelled] = [
      await need(author, { status: 'CLOSED', closedAt: new Date() }), await need(author), await need(author, { status: 'CLOSED', closedAt: new Date() }),
      await need(author, { status: 'CANCELLED' }),
    ];
    for (const { id } of [closed, open, cancelled]) await db.obligation.create({ data: { userId: me, collectionId: id, amount: 5 } });
    await db.obligation.create({ data: { userId: me, collectionId: closed.id, amount: 3 } }); // a second one in the same Need
    await db.obligation.create({ data: { userId: me, collectionId: left.id, amount: 5, unsubscribedAt: new Date() } });
    await notice(me, closed.id);
    await notice(me, closed.id, { type: 'RE_NOTIFY' }); // the same Need again
    await notice(me, open.id, { type: 'SPECIAL_AUTHOR' });
    await notice(me, left.id, { type: 'COLLECTION_CLOSED' }); // not a request

    for (const viewer of [me, stranger, author, 'hist-admin']) {
      expect(await caller(viewer).history.counts({ userId: me })).toEqual({ notified: 2, participations: 1 });
    }
    await expect(caller(stranger).history.counts({ userId: 'nobody' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // A deleted account keeps its place in the history of others and shows none of its own
    await db.user.update({ where: { id: me }, data: { deletedAt: new Date() } });
    expect(await caller(stranger).history.counts({ userId: me })).toEqual({ notified: 0, participations: 0 });
    expect(await caller(stranger).history.participations({ userId: me })).toMatchObject({ items: [] });
  });

  it('lists participations for everyone, sums only for the author and the participants of that Need', async () => {
    const { author, me, other, gone, stranger } = await people('author', 'me', 'other', 'gone', 'stranger');
    const [older, newer] = [
      await need(author, { status: 'CLOSED', closedAt: new Date(Date.now() - DAY) }),
      await need(author, { type: 'REGULAR', status: 'CLOSED', closedAt: new Date() }),
    ];
    await db.obligation.createMany({ data: [
      { userId: me, collectionId: older.id, amount: 5 }, { userId: other, collectionId: older.id, amount: 7 },
      { userId: gone, collectionId: older.id, amount: 9, unsubscribedAt: new Date() },
      { userId: me, collectionId: newer.id, amount: 11 },
    ] });
    const seen = async (viewer: string) => (await caller(viewer).history.participations({ userId: me })).items;
    const items = await seen(stranger);
    expect(items.map((item) => [item.collectionId, item.type, item.creator.id, item.others.map((o) => o.id), item.amount])).toEqual([
      [newer.id, 'REGULAR', author, [], null], [older.id, 'EMERGENCY', author, [other], null],
    ]);
    expect(items[1]!.closedAt).toEqual(older.closedAt);
    expect(JSON.stringify(items)).not.toMatch(/"amount":[0-9]/);
    expect((await seen('hist-admin')).map((item) => item.amount)).toEqual([null, null]);
    expect((await seen(other)).map((item) => item.amount)).toEqual([null, 5]);
    expect((await seen(gone)).map((item) => item.amount)).toEqual([null, null]);
    for (const viewer of [author, me]) expect((await seen(viewer)).map((item) => item.amount)).toEqual([11, 5]);
  });

  it('pages through a long list without repeats', async () => {
    const { author, me } = await people('author', 'me');
    // Two Needs share a closing time: the order between them must still be fixed
    const times = [1, 2, 2, 3, 4].map((days) => new Date(Date.now() - days * DAY));
    const ids: string[] = [];
    for (const closedAt of times) {
      const row = await need(author, { status: 'CLOSED', closedAt });
      ids.push(row.id);
      await db.obligation.create({ data: { userId: me, collectionId: row.id, amount: 1 } });
      await notice(me, row.id, { createdAt: closedAt });
    }
    for (const list of ['participations', 'notifications'] as const) {
      const got: string[] = [];
      let cursor: string | undefined;
      do {
        const page: { items: Array<{ collectionId: string }>; nextCursor?: string } = list === 'participations'
          ? await caller(me).history.participations({ userId: me, limit: 2, cursor })
          : await caller(me).history.notifications({ limit: 2, cursor });
        got.push(...page.items.map((item) => item.collectionId));
        cursor = page.nextCursor;
      } while (cursor);
      expect(got).toHaveLength(5);
      expect([...got].sort()).toEqual([...ids].sort());
    }
  });

  it('shows the notifications to the person alone: from whom, through whom, when, opened or not', async () => {
    const { author, p1, p2, p3, me } = await people('author', 'p1', 'p2', 'p3', 'me');
    const [first, second] = [await need(author), await need(p3, { status: 'CLOSED', closedAt: new Date() })];
    const path = [author, p1, p2, p3, me];
    const told = new Date(Date.now() - 2 * HOUR);
    await notice(me, first.id, { handshakePath: path, createdAt: told });
    await notice(me, first.id, { type: 'RE_NOTIFY', handshakePath: path, createdAt: new Date(Date.now() - HOUR) });
    await notice(me, second.id, { handshakePath: [p3, me], openedAt: new Date(), createdAt: new Date(Date.now() - DAY) });
    await notice(me, second.id, { type: 'COLLECTION_CLOSED', wave: 0 });

    const { items } = await caller(me).history.notifications({});
    expect(items.map((item) => [item.collectionId, item.creator.id, item.opened, item.status])).toEqual([
      [first.id, author, false, 'ACTIVE'], [second.id, p3, true, 'CLOSED'],
    ]);
    expect(items[0]!.notifiedAt).toEqual(told);
    // Beyond my visible rings a person is only a place in the chain
    expect(items[0]!.path.map((node) => node.name)).toEqual(['author', 'p1', 'p2', 'p3', 'me']);
    expect(items[1]!.path.map((node) => node.name)).toEqual(['p3', 'me']);

    // Nobody else can ask for it, an admin included: a person's id in the input changes nothing
    const asAdmin = await caller('hist-admin').history.notifications({ userId: me } as never);
    expect(asAdmin.items).toEqual([]);
  });

  it('hides the people of the chain who are beyond my visible rings', async () => {
    const names = ['author', 'far', 'x3', 'x2', 'x1', 'me'] as const;
    const ids = await people(...names);
    const row = await need(ids.author);
    await notice(ids.me, row.id, { handshakePath: names.map((name) => ids[name]) });
    const [item] = (await caller(ids.me).history.notifications({})).items;
    expect(item!.path.map((node) => (node.hidden ? null : node.name))).toEqual(['author', null, 'x3', 'x2', 'x1', 'me']);
    expect(JSON.stringify(item)).not.toContain(ids.far);
  });

  it('keeps the place of a person in the chain who is gone from the database', async () => {
    const { author, me } = await people('author', 'me');
    const row = await need(author);
    await notice(me, row.id, { handshakePath: [author, 'gone-for-good', me] });
    const [item] = (await caller(me).history.notifications({})).items;
    expect(item!.path.map((node) => (node.hidden ? null : node.name))).toEqual(['author', null, 'me']);
    expect(JSON.stringify(item)).not.toContain('gone-for-good');
  });

  it('left the API with no procedure that shows sums of help between people', () => {
    const names = Object.keys(appRouter._def.procedures);
    for (const name of ['stats.help', 'stats.participationFacts', 'stats.helpHistory']) expect(names).not.toContain(name);
  });
});

describe('the course of one Need', () => {
  it('counts its waves by the people told, with the start, the intentions and the end', async () => {
    const { author, a, b, c, payer } = await people('author', 'a', 'b', 'c', 'payer');
    const startedAt = new Date(Date.now() - 3 * DAY);
    const row = await need(author, { createdAt: startedAt });
    const at = (hours: number, ms = 0) => new Date(startedAt.getTime() + hours * HOUR + ms);
    // One wave may be stored in several inserts a moment apart
    await notice(a, row.id, { createdAt: at(0) });
    await notice(b, row.id, { createdAt: at(0, 40) });
    await notice(c, row.id, { type: 'RE_NOTIFY', wave: 1, createdAt: at(12) });
    // A raised amount tells more people under the same wave number, much later
    await notice(payer, row.id, { type: 'RE_NOTIFY', wave: 1, createdAt: at(30) });
    await notice(a, row.id, { type: 'COLLECTION_BLOCKED', wave: 0, createdAt: at(31) });
    await db.obligation.create({ data: { userId: payer, collectionId: row.id, amount: 60 } });

    await expect(caller(a).collection.course({ id: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await caller(a).collection.course({ id: row.id })).toBeNull(); // still open
    await caller(author).collection.close({ id: row.id });
    for (const viewer of [author, payer, a]) {
      const course = await caller(viewer).collection.course({ id: row.id });
      expect(course).toMatchObject({ startedAt, amount: 100, collected: 60, participants: 1, cycles: [] });
      expect(course!.closedAt).toBeInstanceOf(Date);
      expect(course!.waves).toEqual([{ at: at(0), people: 2 }, { at: at(12), people: 1 }, { at: at(30), people: 1 }]);
      expect(JSON.stringify(course)).not.toContain(payer);
    }
  });

  it('says nothing about waves when a part of the entries is gone', async () => {
    const { author, a } = await people('author', 'a');
    const row = await need(author, { status: 'CLOSED', closedAt: new Date(), wavesIncomplete: true });
    await notice(a, row.id, { status: 'READ' });
    expect((await caller(a).collection.course({ id: row.id }))!.waves).toBeNull();
  });

  it('keeps one row per cycle of a regular Need: at each rollover, and the last one when it is closed', async () => {
    const { author, stays, leaves } = await people('author', 'stays', 'leaves');
    const startedAt = new Date(Date.now() - (REGULAR_CYCLE_DAYS + 1) * DAY);
    const row = await need(author, { type: 'REGULAR', createdAt: startedAt, currentCycleStart: startedAt });
    await db.obligation.create({ data: { userId: stays, collectionId: row.id, amount: 20, isSubscription: true } });
    await db.obligation.create({ data: { userId: leaves, collectionId: row.id, amount: 5, unsubscribedAt: new Date() } });
    await processCycleClose({} as Job);
    await processCycleClose({} as Job);
    const cycles = () => db.collectionCycle.findMany({
      where: { collectionId: row.id }, orderBy: { cycleNumber: 'asc' }, select: { cycleNumber: true, startedAt: true, endedAt: true, amount: true, participantCount: true },
    });
    const second = (await db.collection.findUniqueOrThrow({ where: { id: row.id } })).currentCycleStart!;
    expect(await cycles()).toEqual([{ cycleNumber: 1, startedAt, endedAt: second, amount: 20, participantCount: 1 }]);

    await caller(stays).obligation.create({ collectionId: row.id, amount: 30, isSubscription: true });
    await caller(author).collection.close({ id: row.id });
    const { closedAt } = await db.collection.findUniqueOrThrow({ where: { id: row.id } });
    expect((await cycles())[1]).toEqual({ cycleNumber: 2, startedAt: second, endedAt: closedAt, amount: 50, participantCount: 2 });
    const course = await caller(leaves).collection.course({ id: row.id });
    expect(course!.cycles.map((cycle) => [cycle.cycleNumber, cycle.amount, cycle.participantCount])).toEqual([[1, 20, 1], [2, 50, 2]]);
  });

  it('records no cycle for a one-time Need', async () => {
    const { author } = await people('author');
    const row = await need(author);
    await caller(author).collection.close({ id: row.id });
    expect(await db.collectionCycle.count({ where: { collectionId: row.id } })).toBe(0);
  });
});

describe('the chat link of a closed Need', () => {
  it('can be removed by the author alone, and nothing else changes', async () => {
    const { author, member, told } = await people('author', 'member', 'told');
    await connect([author, member], [author, told]);
    const row = await need(author, { amount: 20 });
    await sendCollectionNotifications(db, row.id, author, 'NEW_COLLECTION', 1, 20);
    await caller(member).obligation.create({ collectionId: row.id, amount: 20 });
    await caller(author).collection.close({ id: row.id });

    const page = async (viewer: string) => {
      const [{ chatLink: _chat, ...view }, course, counts, list] = await Promise.all([
        caller(viewer).collection.getById({ id: row.id }), caller(viewer).collection.course({ id: row.id }),
        caller(viewer).history.counts({ userId: member }), caller(viewer).history.participations({ userId: member }),
      ]);
      return { ...view, creatorViewedAt: null, course, counts, list };
    };
    const notices = () => db.notification.findMany({ where: { collectionId: row.id }, orderBy: { id: 'asc' } });
    const [asAuthor, asMember] = [await page(author), await page(member)];
    const noticesBefore = await notices();

    for (const viewer of [member, told]) {
      await expect(caller(viewer).collection.updateChatLink({ id: row.id, chatLink: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await caller(author).collection.updateChatLink({ id: row.id, chatLink: null });
    expect((await caller(author).collection.getById({ id: row.id })).chatLink).toBeNull();
    // `updatedAt` included: moving it would turn entries the closing marked as read into reactions of the people
    expect(await page(author)).toEqual(asAuthor);
    expect(await page(member)).toEqual(asMember);
    expect(await notices()).toEqual(noticesBefore);
  });

  it('is needed while the Need is open, where it can be replaced', async () => {
    const { author } = await people('author');
    for (const status of ['ACTIVE', 'BLOCKED'] as const) {
      const row = await need(author, { status });
      await expect(caller(author).collection.updateChatLink({ id: row.id, chatLink: null })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(caller(author).collection.updateChatLink({ id: row.id, chatLink: 'http://plain.test' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await caller(author).collection.updateChatLink({ id: row.id, chatLink: 'https://t.me/new' });
      expect((await db.collection.findUniqueOrThrow({ where: { id: row.id } })).chatLink).toBe('https://t.me/new');
    }
  });
});
