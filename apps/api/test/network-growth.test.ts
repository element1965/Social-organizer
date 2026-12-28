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

/** People (with Telegram linked, except `silent`) and connections under a prefix; the graph and the kept reaches are dropped afterwards. */
async function seed(prefix: string, people: string[], edges: Array<[string, string]>, deleted: string[] = [], silent: string[] = []) {
  const id = (name: string) => `${prefix}-${name}`;
  await db.user.createMany({
    data: people.map((p) => ({ id: id(p), name: p, language: p.startsWith('ru') ? 'ru' : 'en', deletedAt: deleted.includes(p) ? new Date() : null })),
  });
  await db.platformAccount.createMany({
    data: people.filter((p) => !silent.includes(p)).map((p) => ({ userId: id(p), platform: 'TELEGRAM' as const, platformId: `tg-${id(p)}` })),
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

  it('a clique of 5: everyone knows someone besides me, so nobody is quiet', async () => {
    const names = ['me', 'a', 'b', 'c', 'd'];
    const edges: Array<[string, string]> = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) edges.push([names[i]!, names[j]!]);
    const id = await seed('clique', names, edges);
    const summary = await caller(id('me')).growth.firstHandshake();
    expect(summary).toMatchObject({ total: 4, quiet: 0, remindable: 0 });
    // newForYou still counts people new to me: none here
    expect(summary.people.every((p) => p.newForYou === 0)).toBe(true);
    expect((await caller(id('me')).growth.remind()).status).toBe('nobody');
  });

  it('a person who only brought in people I already know is not quiet; one who knows only me is', async () => {
    // a knows b and c (both mine); lonely knows only me
    const id = await seed('known', ['me', 'a', 'b', 'c', 'lonely'], [
      ['me', 'a'], ['me', 'b'], ['me', 'c'], ['me', 'lonely'], ['a', 'b'], ['a', 'c'],
    ]);
    const summary = await caller(id('me')).growth.firstHandshake();
    expect(new Map(summary.people.map((p) => [p.userId, p.newForYou])).get(id('a'))).toBe(0);
    expect(summary).toMatchObject({ total: 4, quiet: 1, remindable: 1 });
    const result = await caller(id('me')).growth.remind();
    expect(result).toMatchObject({ status: 'sent', sent: 1 });
    const rows = await db.notificationDelivery.findMany({ where: { eventKey: REMIND_RECIPIENT_KEY, userId: { startsWith: 'known-' } } });
    expect(rows.map((r) => r.userId)).toEqual([id('lonely')]);
  });

  it('a deleted neighbour is not a connection: the person is still quiet', async () => {
    const id = await seed('ghost', ['me', 'a', 'ghost'], [['me', 'a'], ['a', 'ghost']], ['ghost']);
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ total: 1, quiet: 1, remindable: 1 });
  });

  it('leaves deleted contacts out of my first handshake', async () => {
    // gone2 knew only me: a deleted person is neither counted as quiet nor reminded
    const id = await seed('gone', ['me', 'a', 'gone', 'gone2', 'x'], [
      ['me', 'a'], ['me', 'gone'], ['me', 'gone2'], ['gone', 'x'],
    ], ['gone', 'gone2']);
    const summary = await caller(id('me')).growth.firstHandshake();
    expect(summary.people.map((p) => p.userId)).toEqual([id('a')]);
    expect(summary).toMatchObject({ quiet: 1, remindable: 1 });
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
    // A quiet person has one live connection only, so two senders never share one in a graph at the same time.
    // The path that remains: s1 reminds q, s1's account is then deleted and q connects with s2, for whom q is quiet now.
    const id = await seed('shared', ['s1', 's2', 'q', 'x', 'x2'], [['s1', 'q'], ['s2', 'x'], ['x', 'x2']]);
    expect((await caller(id('s1')).growth.remind()).status).toBe('sent');
    await db.user.update({ where: { id: id('s1') }, data: { deletedAt: new Date() } });
    await db.connection.create({ data: { userAId: id('s2'), userBId: id('q') } });
    invalidateGraph([id('s1'), id('s2'), id('q')]);
    clearReachCache();
    const summary = await caller(id('s2')).growth.firstHandshake();
    expect(summary.quiet).toBe(1);
    expect(summary.remindable).toBe(0);
    expect((await caller(id('s2')).growth.remind()).status).toBe('nobody');
    expect(await db.notificationDelivery.count({ where: { userId: id('s2'), eventKey: REMIND_SENDER_KEY } })).toBe(0);
    expect(await db.notificationDelivery.count({ where: { userId: id('q'), eventKey: REMIND_RECIPIENT_KEY } })).toBe(1);
  });

  it('a recipient row written a moment ago by someone else turns the press into nobody and keeps the week', async () => {
    // Stands in for the race between two senders, which the quiet rule no longer lets a graph produce:
    // the claim on the recipient row is still the guard
    const id = await seed('race', ['me', 'q'], [['me', 'q']]);
    await db.notificationDelivery.create({ data: { userId: id('q'), eventKey: REMIND_RECIPIENT_KEY, channel: 'APP' } });
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ quiet: 1, remindable: 0 });
    expect(await remindQuietPeople(db, id('me'))).toEqual({ status: 'nobody' });
    expect(await db.notificationDelivery.count({ where: { userId: id('me'), eventKey: REMIND_SENDER_KEY } })).toBe(0);
    expect(await db.notificationDelivery.count({ where: { userId: id('q'), eventKey: REMIND_RECIPIENT_KEY } })).toBe(1);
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
    // The only quiet person muted me: still counted as quiet, but nobody a press would reach
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ quiet: 1, remindable: 0 });
    expect(await caller(id('me')).growth.remind()).toEqual({ status: 'nobody' });
    expect(await db.notificationDelivery.count({ where: { userId: id('me'), eventKey: REMIND_SENDER_KEY } })).toBe(0);
  });

  it('counts and reminds only people with a channel outside the app', async () => {
    const id = await seed('silent', ['me', 'tg', 'device', 'none'], [['me', 'tg'], ['me', 'device'], ['me', 'none']], [], ['device', 'none']);
    await db.nativePushToken.create({ data: { userId: id('device'), token: 'silent-device', platform: 'android' } });
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ quiet: 3, remindable: 2 });
    expect(await caller(id('me')).growth.remind()).toMatchObject({ status: 'sent', sent: 2 });
    const rows = await db.notificationDelivery.findMany({ where: { eventKey: REMIND_RECIPIENT_KEY, userId: { startsWith: 'silent-' } } });
    expect(rows.map((r) => [r.userId, r.channel]).sort()).toEqual([[id('device'), 'APP'], [id('tg'), 'TELEGRAM']]);
  });

  it('a press where nobody quiet has a channel reaches nobody and keeps the week', async () => {
    const id = await seed('nochannel', ['me', 'none'], [['me', 'none']], [], ['none']);
    expect(await caller(id('me')).growth.firstHandshake()).toMatchObject({ quiet: 1, remindable: 0 });
    expect(await caller(id('me')).growth.remind()).toEqual({ status: 'nobody' });
    expect(await db.notificationDelivery.count({ where: { userId: { startsWith: 'nochannel-' } } })).toBe(0);
  });

  it('does nothing without quiet people', async () => {
    const id = await seed('busy', ['me', 'a', 'x'], [['me', 'a'], ['a', 'x']]);
    expect((await caller(id('me')).growth.remind()).status).toBe('nobody');
    expect(await db.notificationDelivery.count({ where: { userId: id('me') } })).toBe(0);
  });
});

describe('reminder copy', () => {
  it('names the sender and puts the count in the right plural form', () => {
    expect(reminderCopy('ru', 'Анна', 3)).toEqual({
      title: 'Анна',
      body: 'В нашей общей сети 3 человека: мои друзья и их друзья. Сеть растёт, когда ты добавляешь своих, а они своих.',
    });
    expect(reminderCopy('ru', 'Анна', 25).body).toContain('25 человек:');
    expect(reminderCopy('ru', 'Анна', 12_000).body).toContain(`${new Intl.NumberFormat('ru').format(12_000)} человек:`);
    expect(reminderCopy('en', 'Ann', 3).body).toContain('has 3 people:');
    expect(reminderCopy('en-US', 'Ann', 7).body).toContain('has 7 people:');
  });

  it('a network under 3 people gets the second sentence only', () => {
    const small = { ru: 'Сеть растёт, когда ты добавляешь своих, а они своих.', en: 'The network grows when you add your people, and they add theirs.' };
    for (const lang of ['ru', 'en'] as const) {
      expect(reminderCopy(lang, 'A', 1).body).toBe(small[lang]);
      expect(reminderCopy(lang, 'A', 2).body).toBe(small[lang]);
    }
    expect(reminderCopy('ru', 'A', 0).body).toBe(small.ru);
  });

  it('writes the count the way the app writes numbers in the recipient\'s language', () => {
    for (const lang of ['ru', 'en', 'ar', 'de']) {
      const nf = new Intl.NumberFormat(lang);
      for (const n of [259, 1234]) expect(reminderCopy(lang, 'A', n).body).toContain(nf.format(n));
      // 1 and 2: the small text where the language has it, otherwise its own counted text; never a raw grouped figure
      for (const n of [1, 2]) {
        const body = reminderCopy(lang, 'A', n).body;
        expect(body).not.toMatch(/\{\{/);
        if (/\d|[\u0660-\u0669]/.test(body)) expect(body).toContain(nf.format(n));
      }
    }
  });
});
