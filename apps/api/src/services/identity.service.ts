import type { Campaign } from '@so/shared';
import type { SupportedLanguage } from '@so/i18n';
import { createUserWithReferralSlug } from './referral-slug.service.js';
import { Prisma, type PrismaClient } from '@so/db';
import { DEFAULT_INTENTION_AMOUNT } from '@so/shared';
import { isDeletedByOwner, returnToAccount } from './account-restore.service.js';
import { isUploadedAvatar } from './avatar.service.js';
import { markEmailProvenFirstTime } from './email-proof.service.js';
import { sessionClockDate } from './session-clock.js';

/**
 * One person = one account across sign-in methods (SO-21).
 *
 * Accounts are matched only by proven identifiers: the provider account itself
 * (Google/Apple `sub`) or an e-mail whose ownership is proven on both sides.
 * Never by a similar name, photo or an unproven e-mail.
 */

/**
 * Hide most of an e-mail for screens that must say which account exists without disclosing it:
 * "anna.petrova@gmail.com" → "an•••@gmail.com", "anna@gmail.com" → "a•••@gmail.com" (one character kept for local parts shorter than 6, two otherwise).
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '•••';
  const local = email.slice(0, at);
  const keep = local.length < 6 ? 1 : 2;
  return `${local.slice(0, keep)}•••${email.slice(at)}`;
}

export class AccountExistsError extends Error {
  /** Masked e-mail of the existing account; only the masked form ever leaves the server. */
  readonly maskedEmail: string | null;
  /** The e-mail belongs to an account whose e-mail was never proven: sign in the old way first. */
  constructor(email?: string | null) {
    super('ACCOUNT_EXISTS_OTHER_METHOD');
    this.maskedEmail = email ? maskEmail(email) : null;
  }
}

export interface ExternalIdentity {
  platform: 'GOOGLE' | 'APPLE';
  platformId: string;
  /** Present only when the provider says the e-mail is verified. */
  verifiedEmail: string | null;
  name: string;
  photoUrl?: string | null;
  accessToken?: string | null;
  campaign?: Campaign;
  language?: SupportedLanguage;
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

async function resolveOnce(db: PrismaClient, id: ExternalIdentity): Promise<{ userId: string; isNew: boolean }> {
  // 1. This provider account is already known
  const account = await db.platformAccount.findUnique({
    where: { platform_platformId: { platform: id.platform, platformId: id.platformId } },
    include: { user: { select: { photoUrl: true } } },
  });
  // An account the Telegram bot muted comes back when its owner signs in again; one its owner deleted does not
  if (account && (await returnToAccount(db, account.userId, { name: id.name, photoUrl: id.photoUrl })) !== 'released') {
    if (id.photoUrl && account.user.photoUrl !== id.photoUrl && id.platform === 'GOOGLE' && !isUploadedAvatar(account.user.photoUrl)) {
      await db.user.update({ where: { id: account.userId }, data: { photoUrl: id.photoUrl } });
    }
    return { userId: account.userId, isNew: false };
  }

  const email = id.verifiedEmail?.toLowerCase() ?? null;

  // 2. Same e-mail already has an account
  if (email) {
    const existing = await db.user.findUnique({ where: { email }, omit: { passwordHash: false } });
    // Attach only when the existing account's e-mail is proven too
    // (or it never had a password, i.e. it came from a verified provider).
    // An e-mail typed at password sign-up was never checked: the person signs in
    // the old way (e-mail code) and links the methods in Settings. Checked first, so that
    // somebody else's sign-in cannot wake and rename a muted account.
    if (existing && !existing.emailVerifiedAt && existing.passwordHash && !(await isDeletedByOwner(db, existing))) {
      throw new AccountExistsError(email);
    }
    if (existing && (await returnToAccount(db, existing.id, { name: id.name, photoUrl: id.photoUrl })) !== 'released') {
      await db.platformAccount.create({
        data: { userId: existing.id, platform: id.platform, platformId: id.platformId, accessToken: id.accessToken ?? null },
      });
      // The provider proves the mailbox. If nobody had proven it before, this is the first proof and the same
      // rule applies as for the e-mail code: sessions issued before it end (SEC-1), since an unproven address
      // on an existing account is exactly how an address gets reserved by someone else.
      if (!existing.emailVerifiedAt) await markEmailProvenFirstTime(db, existing.id);
      if (id.photoUrl && !existing.photoUrl) {
        await db.user.update({ where: { id: existing.id }, data: { photoUrl: id.photoUrl } });
      }
      return { userId: existing.id, isNew: false };
    }
  }

  // 3. New person
  const user = await createUserWithReferralSlug(db, {
    name: id.name,
    email,
    language: id.language,
    emailVerifiedAt: email ? sessionClockDate() : null,
    photoUrl: id.photoUrl || null,
    monthlyBudget: DEFAULT_INTENTION_AMOUNT,
    remainingBudget: DEFAULT_INTENTION_AMOUNT,
    onboardingCompleted: true,
    platformAccounts: {
      create: { platform: id.platform, platformId: id.platformId, accessToken: id.accessToken ?? null },
    },
  }, id.campaign);
  return { userId: user.id, isNew: true };
}

/**
 * Find or create the user for a Google/Apple identity.
 * A parallel first sign-in with the same provider account (two taps, two devices)
 * loses the unique-constraint race and then reads the account the other request created.
 */
export async function resolveExternalIdentity(db: PrismaClient, id: ExternalIdentity): Promise<{ userId: string; isNew: boolean }> {
  try {
    return await resolveOnce(db, id);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const r = await resolveOnce(db, id);
    return { ...r, isNew: false };
  }
}
