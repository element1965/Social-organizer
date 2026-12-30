import { createHmac } from 'node:crypto';
import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of ['REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY']) delete process.env[key];
  process.env.JWT_SECRET = 'local-telegram-link-test-key';
  process.env.TELEGRAM_BOT_TOKEN = 'local-test';
});

const { appRouter } = await import('../src/routers/index.js');

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
let seq = 0;

beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => dispose?.(), 30_000);

const caller = (userId: string | null = null) => appRouter.createCaller({ db, userId, ip: `198.51.100.${++seq}` });

function initData(telegramId: number, startParam?: string): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  if (startParam) params.set('start_param', startParam);
  params.set('user', JSON.stringify({ id: telegramId, first_name: `Tg ${telegramId}`, language_code: 'en' }));
  const data = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('local-test').digest();
  params.set('hash', createHmac('sha256', secret).update(data).digest('hex'));
  return params.toString();
}

/** An account made with Google. */
async function googleAccount(name: string) {
  return db.user.create({
    data: { name, email: `${name}@test.local`, emailVerifiedAt: new Date(), platformAccounts: { create: { platform: 'GOOGLE', platformId: `g-${name}` } } },
  });
}

/** An account of this Telegram, made by opening the mini app; `network` gives it one connection. */
async function telegramAccount(telegramId: number, network = false) {
  const { userId } = await caller().auth.loginWithTelegram({ initData: initData(telegramId) });
  if (network) await connect(userId);
  return userId;
}

async function connect(userId: string) {
  const friend = await db.user.create({ data: { name: 'friend' } });
  const [userAId, userBId] = [userId, friend.id].sort() as [string, string];
  await db.connection.create({ data: { userAId, userBId } });
}

/** Who signs in where: every sign-in method of the accounts, plus the accounts themselves. */
async function snapshot(ids: string[]) {
  return {
    users: await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, deletedAt: true }, orderBy: { id: 'asc' } }),
    methods: await db.platformAccount.findMany({ where: { userId: { in: ids } }, select: { userId: true, platform: true, platformId: true }, orderBy: { id: 'asc' } }),
  };
}

describe('connecting Telegram', () => {
  it('changes nothing when the link is only opened, whatever the two accounts are', async () => {
    for (const [name, senderHasNetwork, openerHasNetwork] of [['open-fold', false, true], ['open-absorb', true, false], ['open-both', false, false]] as const) {
      const telegramId = 8100 + seq;
      const sender = await googleAccount(name);
      if (senderHasNetwork) await connect(sender.id);
      const opener = await telegramAccount(telegramId, openerHasNetwork);
      const before = await snapshot([sender.id, opener]);

      const { code } = await caller(sender.id).auth.generateLinkCode();
      const data = initData(telegramId, `link_${code}`);
      const asked = await caller().auth.telegramLinkAsk({ initData: data });
      const signedIn = await caller().auth.loginWithTelegram({ initData: data });

      expect(asked).toMatchObject({ state: 'ask', kind: openerHasNetwork ? 'fold' : 'absorb', account: `${name} (${name.slice(0, 2)}•••@test.local)` });
      expect(signedIn.userId).toBe(opener);
      expect(await snapshot([sender.id, opener])).toEqual(before);
    }
  });

  it('does not attach a Telegram without an account when the link is only opened', async () => {
    const sender = await googleAccount('open-new');
    const { code } = await caller(sender.id).auth.generateLinkCode();
    const asked = await caller().auth.telegramLinkAsk({ initData: initData(8200, `link_${code}`) });
    expect(asked).toMatchObject({ state: 'ask', kind: 'attach' });
    const { userId } = await caller().auth.loginWithTelegram({ initData: initData(8200, `link_${code}`) });
    expect(userId).not.toBe(sender.id);
    expect(await db.platformAccount.count({ where: { userId: sender.id, platform: 'TELEGRAM' } })).toBe(0);
  });

  it('attaches a new Telegram after one "Connect" in Telegram', async () => {
    const me = await googleAccount('usual');
    const { code, requestId } = await caller(me.id).auth.generateLinkCode();
    const data = initData(8300, `link_${code}`);
    expect(await caller(me.id).auth.telegramLinkRequest({ requestId })).toEqual({ state: 'waiting' });
    expect(await caller().auth.telegramLinkAgree({ initData: data, kind: 'attach' })).toEqual({ result: 'linked' });
    expect(await caller(me.id).auth.telegramLinkRequest({ requestId })).toEqual({ state: 'gone' });
    expect((await caller().auth.loginWithTelegram({ initData: initData(8300) })).userId).toBe(me.id);
    // The code is spent
    expect(await caller().auth.telegramLinkAgree({ initData: initData(8301, `link_${code}`), kind: 'attach' })).toEqual({ result: 'invalid' });
  });

  it.each([['fold', false, true], ['absorb', true, false]] as const)('joins two accounts (%s) only after both answers', async (kind, myNetwork, telegramNetwork) => {
    const me = await googleAccount(`join-${kind}`);
    if (myNetwork) await connect(me.id);
    const telegramId = kind === 'fold' ? 8400 : 8401;
    const other = await telegramAccount(telegramId, telegramNetwork);
    const { code, requestId } = await caller(me.id).auth.generateLinkCode();
    const before = await snapshot([me.id, other]);

    // Only the code's owner: nothing to confirm yet
    expect(await caller(me.id).auth.telegramLinkFinish({ requestId })).toEqual({ ok: false });

    // Only Telegram
    const data = initData(telegramId, `link_${code}`);
    expect(await caller().auth.telegramLinkAgree({ initData: data, kind })).toEqual({ result: 'waiting' });
    expect(await caller().auth.telegramLinkAgree({ initData: data, kind })).toEqual({ result: 'invalid' });
    expect(await snapshot([me.id, other])).toEqual(before);

    // Nobody else can give the second answer, and the link carries nothing that could
    expect(await caller(other).auth.telegramLinkRequest({ requestId })).toEqual({ state: 'gone' });
    expect(await caller(other).auth.telegramLinkFinish({ requestId })).toEqual({ ok: false });
    expect(await caller().auth.telegramLinkAsk({ initData: initData(8499, `link_tg:${kind}:${telegramId}`) })).toMatchObject({ state: 'invalid' });
    expect(await snapshot([me.id, other])).toEqual(before);

    expect(await caller(me.id).auth.telegramLinkRequest({ requestId })).toMatchObject({ state: 'confirm', kind, telegram: `Tg ${telegramId}` });
    const [keep, gone] = kind === 'fold' ? [other, me.id] : [me.id, other];
    expect(await caller(me.id).auth.telegramLinkFinish({ requestId })).toMatchObject({ ok: true, userId: keep });
    expect(await db.user.count({ where: { id: gone } })).toBe(0);
    const methods = await db.platformAccount.findMany({ where: { userId: keep }, select: { platform: true } });
    expect(methods.map((m) => m.platform).sort()).toEqual(['GOOGLE', 'TELEGRAM']);
  });

  it('does nothing after "Cancel" of the owner, or when the accounts have changed since', async () => {
    const me = await googleAccount('drop');
    const other = await telegramAccount(8500, true);
    const first = await caller(me.id).auth.generateLinkCode();
    await caller().auth.telegramLinkAgree({ initData: initData(8500, `link_${first.code}`), kind: 'fold' });
    await caller(me.id).auth.telegramLinkDrop({ requestId: first.requestId });
    expect(await caller(me.id).auth.telegramLinkFinish({ requestId: first.requestId })).toEqual({ ok: false });

    const second = await caller(me.id).auth.generateLinkCode();
    const data = initData(8500, `link_${second.code}`);
    // Not what the accounts would do now
    expect(await caller().auth.telegramLinkAgree({ initData: data, kind: 'absorb' })).toEqual({ result: 'invalid' });
    expect(await caller().auth.telegramLinkAgree({ initData: data, kind: 'fold' })).toEqual({ result: 'waiting' });
    await connect(me.id);
    const before = await snapshot([me.id, other]);
    expect(await caller(me.id).auth.telegramLinkRequest({ requestId: second.requestId })).toEqual({ state: 'gone' });
    expect(await caller(me.id).auth.telegramLinkFinish({ requestId: second.requestId })).toEqual({ ok: false });
    expect(await snapshot([me.id, other])).toEqual(before);
  });

  it('counts wrong codes', async () => {
    const results = [];
    for (let i = 0; i < 11; i++) results.push(await caller().auth.telegramLinkAsk({ initData: initData(8600, `link_${700000 + i}`) }));
    expect(results.every((r) => r.state === 'invalid')).toBe(true);
    const me = await googleAccount('limited');
    const { code } = await caller(me.id).auth.generateLinkCode();
    expect(await caller().auth.telegramLinkAsk({ initData: initData(8600, `link_${code}`) })).toMatchObject({ state: 'invalid' });
  });
});
