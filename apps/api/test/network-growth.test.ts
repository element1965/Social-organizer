import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appRouter } from '../src/routers/index.js';
import { invalidateGraph } from '../src/services/graph-cache.service.js';
import { clearReachCache } from '../src/services/network.service.js';
import {
  REMIND_RECIPIENT_KEY, REMIND_SENDER_KEY, REMIND_WINDOW_MS, remindQuietPeople, reminderCopy,
} from '../src/services/network-growth.service.js';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  // Local behaviour only, even if the shell exports integration settings
  for (const key of [
    'ADMIN_IDS', 'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT',
    'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-network-growth-test-key';
});

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;

beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => dispose?.(), 30_000);

const caller = (userId: string) => appRouter.createCaller({ db, userId, ip: '127.0.0.1' });

/** People and connections under a prefix; the graph and the kept reaches are dropped afterwards. */
async function seed(prefix: string, people: string[], edges: Array<[string, string]>, deleted: string[] = []) {
  const id = (name: string) => `${prefix}-${name}`;
  await db.user.createMany({
    data: people.map((p) => ({ id: id(p), name: p, language: p.startsWith('ru') ? 'ru' : 'en', deletedAt: deleted.includes(p) ? new Date() : null })),
  });
  await db.connection.createMany({ data: edges.map(([a, b]) => ({ userAId: id(a), userBId: id(b) })) });
  invalidateGraph(people.map(id));
  clearReachCache();
  return id;
}

describe('new people for the viewer', () => {
  it('counts each contact\'s live connections minus me and my first handshake, overlaps kept', async () => {
    // me: a, b, c. a knows b (mine), x, y, z (deleted); b knows x; c knows only me.
    const id = await seed('fresh', ['me', 'a', 'b', 'c', 'x', 'y', 'z'], [
      ['me', 'a'], ['me', 'b'], ['me', 'c'], ['a', 'b'], ['a', 'x'], ['a', 'y'], ['a', 'z'], ['b', 'x'],
    ], ['z']);
    const summary = await caller(id('me')).growth.firstHandshake({ account: id('me') });
    const byId = new Map(summary.people.map((p) => [p.userId, p.newForYou]));
    expect(byId.get(id('a'))).toBe(2);
    expect(byId.get(id('b'))).toBe(1);
    expect(byId.get(id('c'))).toBe(0);
    expect(summary.total).toBe(3);
    expect(summary.quiet).toBe(1);
    expect(summary.remindable).toBe(1);
    expect(summary.availableAt).toBeNull();
  });

  it('leaves deleted contacts out of my first handshake', async () => {
    const id = await seed('gone', ['me', 'a', 'gone', 'x'], [['me', 'a'], ['me', 'gone'], ['gone', 'x']], ['gone']);
    const summary = await caller(id('me')).growth.firstHandshake();
    expect(summary.people.map((p) => p.userId)).toEqual([id('a')]);
    expect(summary.quiet).toBe(1);
  });

  it('refuses an answer for another account', async () => {
    const id = await seed('scope', ['me'], []);
    await expect(caller(id('me')).growth.firstHandshake({ account: 'someone-else' })).rejects.toThrow('ACCOUNT_CHANGED');
  });
});

describe('Remind them', () => {
  it('reaches the quiet people once and then waits 7 days', async () => {
    const id = await seed('remind', ['me', 'a', 'quiet1', 'quiet2', 'x'], [
      ['me', 'a'], ['me', 'quiet1'], ['me', 'quiet2'], ['a', 'x'],
    ]);
    const first = await caller(id('me')).growth.remind();
    expect(first.status).toBe('sent');
    if (first.status !== 'sent') return;
    expect(first.sent).toBe(2);
    const rows = await db.notificationDelivery.findMany({ where: { eventKey: REMIND_RECIPIENT_KEY, userId: { startsWith: 'remind-' } } });
    expect(rows.map((r) => r.userId).sort()).toEqual([id('quiet1'), id('quiet2')]);

    const again = await caller(id('me')).growth.remind();
    expect(again.status).toBe('wait');
    const summary = await caller(id('me')).growth.firstHandshake();
    expect(summary.availableAt).toBe(first.availableAt);
    expect(summary.remindable).toBe(0);
  });

  it('lets the sender press again after 7 days, and the recipient be reminded again', async () => {
    const id = await seed('week', ['me', 'quiet'], [['me', 'quiet']]);
    const now = new Date();
    expect((await remindQuietPeople(db, id('me'), now)).status).toBe('sent');
    const later = new Date(now.getTime() + REMIND_WINDOW_MS - 60_000);
    expect((await remindQuietPeople(db, id('me'), later)).status).toBe('wait');
    // Both rows moved 8 days back: the window has passed for the sender and for the recipient
    const eightDaysAgo = new Date(Date.now() - REMIND_WINDOW_MS - 24 * 60 * 60 * 1000);
    await db.notificationDelivery.updateMany({ where: { userId: { in: [id('me'), id('quiet')] } }, data: { createdAt: eightDaysAgo } });
    const next = await remindQuietPeople(db, id('me'));
    expect(next.status).toBe('sent');
    expect(await db.notificationDelivery.count({ where: { userId: id('quiet'), eventKey: REMIND_RECIPIENT_KEY } })).toBe(1);
  });

  it('reminds one person at most once per 7 days from anyone; a press that reaches nobody keeps the week', async () => {
    // quiet is in the first handshake of both senders and brings neither of them anyone new;
    // each sender brings the other one friend (x, y), and x, y bring someone too, so nobody else is quiet
    const id = await seed('shared', ['s1', 's2', 'quiet', 'x', 'y', 'x2', 'y2'], [['s1', 'quiet'], ['s2', 'quiet'], ['s1', 's2'], ['s1', 'x'], ['s2', 'y'], ['x', 'x2'], ['y', 'y2']]);
    expect((await caller(id('s1')).growth.remind()).status).toBe('sent');
    const summary = await caller(id('s2')).growth.firstHandshake();
    expect(summary.quiet).toBe(1);
    expect(summary.remindable).toBe(0);
    expect((await caller(id('s2')).growth.remind()).status).toBe('nobody');
    expect(await db.notificationDelivery.count({ where: { userId: id('s2'), eventKey: REMIND_SENDER_KEY } })).toBe(0);
    expect(await db.notificationDelivery.count({ where: { userId: id('quiet'), eventKey: REMIND_RECIPIENT_KEY } })).toBe(1);
  });

  it('two senders at the same moment: the recipient gets one reminder, the other sender keeps the week', async () => {
    const id = await seed('race', ['s1', 's2', 'quiet', 'x', 'y', 'x2', 'y2'], [['s1', 'quiet'], ['s2', 'quiet'], ['s1', 's2'], ['s1', 'x'], ['s2', 'y'], ['x', 'x2'], ['y', 'y2']]);
    const results = await Promise.all([remindQuietPeople(db, id('s1')), remindQuietPeople(db, id('s2'))]);
    const sent = results.filter((r) => r.status === 'sent');
    expect(sent).toHaveLength(1);
    expect(await db.notificationDelivery.count({ where: { userId: id('quiet'), eventKey: REMIND_RECIPIENT_KEY } })).toBe(1);
    expect(await db.notificationDelivery.count({ where: { userId: { in: [id('s1'), id('s2')] }, eventKey: REMIND_SENDER_KEY } })).toBe(1);
  });

  it('one sender pressing twice at once uses the week once', async () => {
    const id = await seed('twice', ['me', 'q1', 'q2'], [['me', 'q1'], ['me', 'q2']]);
    const results = await Promise.all([remindQuietPeople(db, id('me')), remindQuietPeople(db, id('me'))]);
    expect(results.filter((r) => r.status === 'sent')).toHaveLength(1);
    expect(await db.notificationDelivery.count({ where: { userId: { in: [id('q1'), id('q2')] }, eventKey: REMIND_RECIPIENT_KEY } })).toBe(2);
  });

  it('skips people who muted the sender, without using up their 7 days', async () => {
    const id = await seed('muted', ['me', 'muter', 'quiet'], [['me', 'muter'], ['me', 'quiet']]);
    await db.ignoreEntry.create({ data: { fromUserId: id('muter'), toUserId: id('me') } });
    // The opposite direction (I muted them) does not stop my reminder
    await db.ignoreEntry.create({ data: { fromUserId: id('me'), toUserId: id('quiet') } });
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ quiet: 2, remindable: 1 });
    const result = await caller(id('me')).growth.remind();
    expect(result).toMatchObject({ status: 'sent', sent: 1 });
    const rows = await db.notificationDelivery.findMany({ where: { eventKey: REMIND_RECIPIENT_KEY, userId: { startsWith: 'muted-' } } });
    expect(rows.map((r) => r.userId)).toEqual([id('quiet')]);
  });

  it('a press where everyone quiet muted the sender reaches nobody and keeps the week', async () => {
    const id = await seed('allmuted', ['me', 'muter'], [['me', 'muter']]);
    await db.ignoreEntry.create({ data: { fromUserId: id('muter'), toUserId: id('me') } });
    expect(await caller(id('me')).growth.remind()).toEqual({ status: 'nobody' });
    expect(await db.notificationDelivery.count({ where: { userId: id('me'), eventKey: REMIND_SENDER_KEY } })).toBe(0);
  });

  it('does nothing without quiet people', async () => {
    const id = await seed('busy', ['me', 'a', 'x'], [['me', 'a'], ['a', 'x']]);
    expect((await caller(id('me')).growth.remind()).status).toBe('nobody');
    expect(await db.notificationDelivery.count({ where: { userId: id('me') } })).toBe(0);
  });
});

describe('reminder copy', () => {
  it('names the sender and puts the count in the right plural form', () => {
    expect(reminderCopy('ru', 'Анна', 2)).toEqual({
      title: 'Анна',
      body: 'В нашей общей сети 2 человека: мои друзья и их друзья. Сеть растёт, когда ты добавляешь своих, а они своих.',
    });
    expect(reminderCopy('ru', 'Анна', 25).body).toContain('25 человек:');
    expect(reminderCopy('ru', 'Анна', 12_000).body).toContain('12\u202f000 человек:');
    expect(reminderCopy('en', 'Ann', 1).body).toContain('has 1 person:');
    expect(reminderCopy('en-US', 'Ann', 7).body).toContain('has 7 people:');
  });
});
