import { createHmac } from 'node:crypto';
import type { PrismaClient } from '@so/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

vi.hoisted(() => {
  for (const key of [
    'ADMIN_IDS', 'TELEGRAM_BOT_TOKEN', 'REDIS_URL', 'FIREBASE_SERVICE_ACCOUNT',
    'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'APNS_KEY', 'RESEND_API_KEY',
  ]) delete process.env[key];
  process.env.JWT_SECRET = 'local-single-sign-in-test-key';
});

// The provider's answer is encoded in the test token: "<sub>"; anything else is a forged token
vi.mock('../src/services/google.service.js', () => ({
  verifyGoogleIdToken: async (token: string) => token.startsWith('google-')
    ? { sub: token, email: `${token}@test.local`, email_verified: true, name: 'Google User' }
    : null,
}));

const { appRouter } = await import('../src/routers/index.js');
const { findOrCreateAppleUser } = await import('../src/services/apple.service.js');
const { signInTelegramUser } = await import('../src/routers/auth.router.js');

let db: PrismaClient;
let dispose: (() => Promise<void>) | undefined;
let ipSeq = 0;
beforeAll(async () => {
  ({ db, dispose } = await createTestDatabase());
}, 60_000);
afterAll(async () => dispose?.(), 30_000);

function caller(userId: string | null = null) {
  return appRouter.createCaller({ db, userId, ip: `198.51.100.${++ipSeq}` });
}

async function emailSignIn(key: string) {
  const email = `${key}@mail.test`;
  const code = '246810';
  await db.emailLoginCode.create({
    data: {
      email,
      codeHash: createHmac('sha256', process.env.JWT_SECRET!).update(`${email}:${code}`).digest('hex'),
      expiresAt: new Date(Date.now() + 600_000),
    },
  });
  return caller().auth.verifyEmailCode({ email, code });
}

type SignIn = (key: string) => Promise<{ userId: string; isNew: boolean }>;
const telegramIds = new Map<string, number>();
const methods: Array<[string, SignIn]> = [
  ['Google', async (key) => caller().auth.loginWithGoogle({ idToken: `google-${key}` })],
  ['Apple', async (key) => findOrCreateAppleUser(db, { sub: `apple-${key}`, email: null, email_verified: false }, 'Apple User')],
  ['Telegram', async (key) => {
    if (!telegramIds.has(key)) telegramIds.set(key, 990_000 + telegramIds.size);
    return signInTelegramUser(db, { id: telegramIds.get(key)!, first_name: 'Tg' }, `tg-${key}`);
  }],
  ['e-mail code', emailSignIn],
];

describe.each(methods)('sign-in with %s', (name, signIn) => {
  const slug = name.replace(/\W/g, '');

  it('opens the same account the second time, and an invite gives the inviter one request', async () => {
    const inviter = `inviter-${slug}`;
    await db.user.create({ data: { id: inviter, name: inviter } });
    const { token } = await caller(inviter).invite.generate();

    const first = await signIn(`invited-${slug}`);
    expect(first.isNew).toBe(true);
    await caller(first.userId).invite.accept({ token, viaLink: true });
    const again = await signIn(`invited-${slug}`);
    expect(again).toMatchObject({ isNew: false, userId: first.userId });
    await caller(again.userId).invite.accept({ token, viaLink: true });

    const requests = await db.pendingConnection.findMany({ where: { toUserId: inviter } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ fromUserId: first.userId, status: 'PENDING' });

    // Confirmed once; opening another invite of the same person does not duplicate the connection
    await caller(inviter).pending.accept({ pendingId: requests[0]!.id });
    const { token: next } = await caller(inviter).invite.generate();
    await caller(first.userId).invite.accept({ token: next, viaLink: true }).catch(() => undefined);
    expect(await db.connection.count({ where: { OR: [{ userAId: inviter }, { userBId: inviter }] } })).toBe(1);
    expect(await db.pendingConnection.count({ where: { toUserId: inviter, status: 'PENDING' } })).toBe(0);
  });

  // A code works once, so its parallel case is covered in security-db.test.ts
  it.skipIf(name === 'e-mail code')('makes one account when the first sign-in runs several times at once', async () => {
    const before = await db.user.count();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => signIn(`parallel-${slug}`)));
    const ids = new Set(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.userId] : [])));
    expect(results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason).slice(-300))).toEqual([]);
    expect(ids.size).toBe(1);
    expect(await db.user.count()).toBe(before + 1);
  });
});

describe('refusals', () => {
  it('says that a code has expired, and a new code then works', async () => {
    const email = 'expired@mail.test';
    await db.emailLoginCode.create({
      data: {
        email,
        codeHash: createHmac('sha256', process.env.JWT_SECRET!).update(`${email}:135790`).digest('hex'),
        createdAt: new Date(Date.now() - 700_000),
        expiresAt: new Date(Date.now() - 100_000),
      },
    });
    await expect(caller().auth.verifyEmailCode({ email, code: '135790' })).rejects.toThrow(/CODE_EXPIRED/);
    expect(await db.user.count({ where: { email } })).toBe(0);
    expect(await emailSignIn('expired')).toMatchObject({ isNew: true });
  });

  it('refuses a forged Google token', async () => {
    const before = await db.user.count();
    await expect(caller().auth.loginWithGoogle({ idToken: 'forged' })).rejects.toThrow();
    expect(await db.user.count()).toBe(before);
  });
});
