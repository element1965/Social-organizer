import { TELEGRAM_BOT_USERNAME } from '../deployment.js';
import { createUserWithReferralSlug } from '../services/referral-slug.service.js';
import { z } from 'zod';
import { router, publicProcedure, protectedProcedure, authAttemptProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import bcrypt from 'bcryptjs';
import {
  verifyToken,
  generateLinkingCode,
  tokenIssuedMs,
  issuedBeforeEmailProof,
} from '../services/auth.service.js';
import { issueSignInTokens, issueTokensIf } from '../services/session.service.js';
import { validateTelegramInitData, validateTelegramWidget, isTelegramWidgetEnabled, telegramBotId, type TelegramUserData } from '../services/telegram.service.js';
import { applyBotStartInvite } from '../services/invite-fallback.service.js';
import { claimLinkingCode, LinkCodeRateLimitError } from '../services/link-code.service.js';
import type { Context } from '../context.js';
import {
  agreeTelegramLink, askTelegramLink, dropTelegramLink, finishTelegramLink, telegramLinkRequest,
} from '../services/telegram-link.service.js';
import { verifyGoogleIdToken } from '../services/google.service.js';
import { resolveExternalIdentity, AccountExistsError, isUniqueViolation } from '../services/identity.service.js';
import { requestEmailCode, verifyEmailCode, EmailCodeError } from '../services/email-code.service.js';
import { isMailConfigured, MailUnavailableError } from '../services/mail.service.js';
import { campaignFrom, type Campaign, DEFAULT_INTENTION_AMOUNT, LINKING_CODE_TTL_MINUTES } from '@so/shared';
import { SUPPORTED_LANGUAGES } from '@so/i18n';
import { returnToAccount } from '../services/account-restore.service.js';
import { isUploadedAvatar } from '../services/avatar.service.js';
import { hit, HOUR } from '../services/rate-limit.service.js';
import { pushLanguage } from '../services/push-copy.js';

/** Six digits are few: without a limit one account could hold a large part of them, and a typed code could be theirs. */
const LINK_CODES_PER_HOUR = 20;

/**
 * Link-code redemption for tRPC callers: limited per IP, 429 when over the limit (SO-14). The code is spent
 * here, before the caller writes anything (SEC-4); null when it is wrong, expired or already used.
 */
async function linkCodeOrThrow(ctx: { db: Context['db']; ip: string }, code: string) {
  try {
    return await claimLinkingCode(ctx.db, code, [`ip:${ctx.ip}`]);
  } catch (err) {
    if (err instanceof LinkCodeRateLimitError) {
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: err.message });
    }
    throw err;
  }
}

/**
 * Find or create the user behind a verified Telegram identity (Mini App initData or the
 * web Login Widget) and refresh the profile photo and @username contact. Returns the userId and whether the
 * account was created just now (the client starts the first run for a new one, as for the other sign-ins).
 * A parallel first sign-in (two tabs, two devices) loses the unique-constraint race and then reads the
 * account the other request created, as resolveExternalIdentity does for Google and Apple.
 */
export async function signInTelegramUser(
  db: Context['db'],
  tgUser: TelegramUserData,
  platformToken: string,
  campaign?: Campaign,
): Promise<{ userId: string; isNew: boolean }> {
  try {
    return await signInTelegramOnce(db, tgUser, platformToken, campaign);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return { ...(await signInTelegramOnce(db, tgUser, platformToken, campaign)), isNew: false };
  }
}

async function signInTelegramOnce(
  db: Context['db'],
  tgUser: TelegramUserData,
  platformToken: string,
  campaign?: Campaign,
): Promise<{ userId: string; isNew: boolean }> {
  const platformId = String(tgUser.id);
  let platformAccount = await db.platformAccount.findUnique({
    where: {
      platform_platformId: {
        platform: 'TELEGRAM',
        platformId,
      },
    },
    include: { user: true },
  });

  let userId: string;
  let isNew = false;

  if (platformAccount?.user.deletedAt) {
    // Muted by the bot: signing in again brings the account back. Deleted by its owner: this is a new start.
    const tgName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ');
    if (await returnToAccount(db, platformAccount.userId, { name: tgName, photoUrl: tgUser.photo_url }) === 'released') {
      platformAccount = null;
    } else {
      platformAccount.user.photoUrl = null;
    }
  }

  if (platformAccount) {
    userId = platformAccount.userId;
    // Update user photo if changed, unless the person uploaded their own
    if (tgUser.photo_url && platformAccount.user.photoUrl !== tgUser.photo_url && !isUploadedAvatar(platformAccount.user.photoUrl)) {
      await db.user.update({
        where: { id: userId },
        data: { photoUrl: tgUser.photo_url },
      });
    }
  } else {
    const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || `User_${platformId}`;
    // One of our languages, as for push copy: `fil` (Filipino) must not become `fi` (Finnish)
    const lang = pushLanguage(tgUser.language_code);
    const user = await createUserWithReferralSlug(db, {
      name,
      photoUrl: tgUser.photo_url || null,
      language: lang,
      monthlyBudget: DEFAULT_INTENTION_AMOUNT,
      remainingBudget: DEFAULT_INTENTION_AMOUNT,
      onboardingCompleted: true,
      platformAccounts: {
        create: {
          platform: 'TELEGRAM',
          platformId,
          accessToken: platformToken,
        },
      },
    }, campaign);
    userId = user.id;
    isNew = true;
  }

  // Auto-save/update Telegram username as contact
  if (tgUser.username) {
    await db.userContact.upsert({
      where: { userId_type: { userId, type: 'telegram' } },
      update: { value: tgUser.username },
      create: { userId, type: 'telegram', value: tgUser.username },
    });
  }

  // Safety net: apply invite token tracked by the bot on /start, in case the
  // mini app lost it (failed load, menu-button open without start_param)
  applyBotStartInvite(db, userId, platformId).catch((err) => {
    console.error('[loginWithTelegram] invite fallback failed:', err);
  });
  return { userId, isNew };
}

/** The verified Telegram and the code of the "Connect Telegram" link that opened the mini app. */
function telegramLinkOrThrow(initData: string): { code: string; platformId: string; telegram: string } {
  const tgUser = validateTelegramInitData(initData);
  if (!tgUser) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid Telegram initData' });
  const startParam = new URLSearchParams(initData).get('start_param');
  if (!startParam?.startsWith('link_')) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Not a link request' });
  const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ');
  return {
    code: startParam.slice('link_'.length),
    platformId: String(tgUser.id),
    telegram: tgUser.username ? `${name} (@${tgUser.username})` : name,
  };
}

function toEmailCodeTrpcError(err: unknown): unknown {
  if (err instanceof EmailCodeError) {
    const code = err.code === 'RESEND_TOO_SOON' || err.code === 'TOO_MANY_CODES' || err.code === 'TOO_MANY_ATTEMPTS'
      ? 'TOO_MANY_REQUESTS' : 'BAD_REQUEST';
    // "CODE:number" — seconds to wait or attempts left, for the hint on the screen
    const n = err.retryInSec ?? err.attemptsLeft;
    return new TRPCError({ code, message: n != null ? `${err.code}:${n}` : err.code });
  }
  if (err instanceof MailUnavailableError) return new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: err.message });
  return err;
}

export const authRouter = router({
  /**
   * Retired: an e-mail typed at password sign-up was never proven, so it could reserve someone else's address
   * (SEC-1). No client calls it any more (accounts are created by e-mail code, Google, Apple or Telegram);
   * the procedure stays so an old caller gets a clear refusal instead of NOT_FOUND.
   */
  registerWithEmail: authAttemptProcedure
    .input(z.object({
      email: z.string().email(),
      password: z.string().min(6),
      name: z.string().min(1).optional(),
      campaign: z.unknown().optional(),
    }))
    .mutation(() => {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'PASSWORD_SIGNUP_RETIRED: sign in with a code sent to your e-mail' });
    }),

  loginWithEmail: authAttemptProcedure
    .input(z.object({
      email: z.string().email(),
      password: z.string().min(1),
    }))
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.db.user.findUnique({
        where: { email: input.email.toLowerCase() },
        omit: { passwordHash: false },
      });

      if (!user || !user.passwordHash) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
      }

      const comparedHash = user.passwordHash;
      const validPassword = await bcrypt.compare(input.password, comparedHash);
      if (!validPassword) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
      }

      // The compare takes a while: a first mailbox proof may have ended this password meanwhile (SEC-1).
      // Tokens come only if the stored hash is still the one that was compared, checked under the row lock.
      const tokens = await issueTokensIf(ctx.db, user.id, (row) => row.passwordHash === comparedHash);
      if (!tokens) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
      }

      return { ...tokens, userId: user.id };
    }),

  loginWithTelegram: publicProcedure
    .input(z.object({
      initData: z.string().min(1),
      campaign: z.unknown().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const tgUser = validateTelegramInitData(input.initData);
      if (!tgUser) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid Telegram initData' });
      }

      // A "Connect Telegram" link only signs in here; connecting is a separate answer (telegramLinkAgree)
      const { userId, isNew } = await signInTelegramUser(ctx.db, tgUser, input.initData, campaignFrom(input.campaign));

      const { accessToken, refreshToken } = await issueSignInTokens(ctx.db, userId);

      return { accessToken, refreshToken, userId, isNew };
    }),

  /** The mini app opened by a "Connect Telegram" link: what connecting would do. Changes nothing. */
  telegramLinkAsk: publicProcedure
    .input(z.object({ initData: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { code, platformId, telegram } = telegramLinkOrThrow(input.initData);
      return { telegram, ...(await askTelegramLink(ctx.db, code, platformId, [`ip:${ctx.ip}`, `tg:${platformId}`])) };
    }),

  /** "Connect" pressed in the mini app. `kind` is what the person was shown. */
  telegramLinkAgree: publicProcedure
    .input(z.object({ initData: z.string().min(1), kind: z.enum(['attach', 'absorb', 'fold']) }))
    .mutation(async ({ ctx, input }) => {
      const { code, platformId } = telegramLinkOrThrow(input.initData);
      const result = await agreeTelegramLink(ctx.db, code, platformId, input.initData, input.kind, [`ip:${ctx.ip}`, `tg:${platformId}`]);
      return { result };
    }),

  /** The session that pressed "Connect Telegram" watches its request. */
  telegramLinkRequest: protectedProcedure
    .input(z.object({ requestId: z.string() }))
    .query(({ ctx, input }) => telegramLinkRequest(ctx.db, ctx.userId, input.requestId)),

  /** The second confirmation. The session goes on in the account that stays. */
  telegramLinkFinish: protectedProcedure
    .input(z.object({ requestId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const userId = await finishTelegramLink(ctx.db, ctx.userId, input.requestId);
      if (!userId) return { ok: false as const };
      return { ok: true as const, ...(await issueSignInTokens(ctx.db, userId)), userId };
    }),

  telegramLinkDrop: protectedProcedure
    .input(z.object({ requestId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await dropTelegramLink(ctx.db, ctx.userId, input.requestId);
      return { ok: true as const };
    }),

  loginWithGoogle: publicProcedure
    .input(z.object({
      idToken: z.string().min(1),
      campaign: z.unknown().optional(),
      language: z.enum(SUPPORTED_LANGUAGES).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const googleUser = await verifyGoogleIdToken(input.idToken);
      if (!googleUser) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid Google token' });
      }

      // 1–3. Known Google account, same proven e-mail, or a new person (SO-21)
      let userId: string;
      let isNew: boolean;
      try {
        ({ userId, isNew } = await resolveExternalIdentity(ctx.db, {
          platform: 'GOOGLE',
          platformId: googleUser.sub,
          campaign: campaignFrom(input.campaign),
          language: input.language,
          verifiedEmail: googleUser.email_verified ? googleUser.email : null,
          name: googleUser.name,
          photoUrl: googleUser.picture || null,
          accessToken: input.idToken,
        }));
      } catch (err) {
        if (err instanceof AccountExistsError) throw new TRPCError({ code: 'CONFLICT', message: err.message, cause: err });
        throw err;
      }

      const { accessToken, refreshToken } = await issueSignInTokens(ctx.db, userId);

      return { accessToken, refreshToken, userId, isNew };
    }),

  /** Which sign-in methods this server can offer right now: a disabled one is hidden, not broken (SO-21). */
  methods: publicProcedure.query(() => ({
    google: !!process.env.GOOGLE_CLIENT_ID,
    apple: !!process.env.APPLE_SERVICE_ID,
    email: isMailConfigured(),
    telegramWidget: isTelegramWidgetEnabled(),
    telegramBot: TELEGRAM_BOT_USERNAME,
    // The bot's public numeric id (the part of the token before ":", not the secret). The site's own Telegram
    // button opens Telegram's login popup with it, so the page never swaps in Telegram's smaller widget.
    telegramBotId: isTelegramWidgetEnabled() ? telegramBotId() : null,
  })),

  /** Sends a one-time code. Same answer for registered and unknown addresses. */
  requestEmailCode: authAttemptProcedure
    .input(z.object({ email: z.string().trim().email().max(254), lang: z.string().max(10).optional() }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await requestEmailCode(ctx.db, input.email, input.lang);
      } catch (err) {
        throw toEmailCodeTrpcError(err);
      }
    }),

  /** Checks the code: the proven address signs in to its account or creates one. */
  verifyEmailCode: authAttemptProcedure
    .input(z.object({
      email: z.string().trim().email().max(254),
      code: z.string().regex(/^\d{6}$/),
      campaign: z.unknown().optional(),
      language: z.enum(SUPPORTED_LANGUAGES).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      try {
        const { userId, isNew } = await verifyEmailCode(ctx.db, input.email, input.code, campaignFrom(input.campaign), input.language);
        return { ...(await issueSignInTokens(ctx.db, userId)), userId, isNew };
      } catch (err) {
        throw toEmailCodeTrpcError(err);
      }
    }),

  /** Telegram sign-in on the website (Login Widget), checked on the server. */
  loginWithTelegramWidget: publicProcedure
    .input(z.object({
      id: z.number().int().positive(),
      first_name: z.string().max(256),
      last_name: z.string().max(256).optional(),
      username: z.string().max(64).optional(),
      photo_url: z.string().url().max(1024).optional(),
      auth_date: z.number().int(),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      campaign: z.unknown().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!isTelegramWidgetEnabled()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'TELEGRAM_WIDGET_DISABLED' });
      const { campaign, ...signedData } = input;
      const tgUser = validateTelegramWidget(signedData);
      if (!tgUser) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid Telegram login data' });
      const { userId, isNew } = await signInTelegramUser(ctx.db, tgUser, `widget:${input.auth_date}`, campaignFrom(campaign));
      return { ...(await issueSignInTokens(ctx.db, userId)), userId, isNew };
    }),

  refresh: publicProcedure
    .input(z.object({ refreshToken: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const payload = verifyToken(input.refreshToken, 'refresh');
      if (!payload) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid refresh token' });
      }
      // A deleted account gets no new tokens, and neither does a session from before the first mailbox proof
      // (SEC-1); checked under the row lock, so a proof running at the same moment cannot be overtaken
      const issuedMs = tokenIssuedMs(payload);
      const tokens = await issueTokensIf(ctx.db, payload.sub, (row) =>
        !row.deletedAt && !issuedBeforeEmailProof(issuedMs, row.emailVerifiedAt));
      if (!tokens) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid refresh token' });
      }
      return tokens;
    }),

  generateLinkCode: protectedProcedure
    .mutation(async ({ ctx }) => {
      if (!hit(`link-code-new:${ctx.userId}`, LINK_CODES_PER_HOUR, HOUR)) {
        throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many codes, try again later' });
      }
      const code = generateLinkingCode();
      const expiresAt = new Date(Date.now() + LINKING_CODE_TTL_MINUTES * 60 * 1000);
      // Only the latest code of a person works
      const [, row] = await ctx.db.$transaction([
        ctx.db.linkingCode.deleteMany({ where: { userId: ctx.userId } }),
        ctx.db.linkingCode.create({ data: { userId: ctx.userId, code, expiresAt } }),
      ]);
      console.log(`[link-code] issued for user ${ctx.userId} from ip:${ctx.ip}`);
      return { code, expiresAt, requestId: row.id };
    }),

  /** Login on a new device using a 6-digit link code generated in Settings */
  loginWithLinkCode: authAttemptProcedure
    .input(z.object({ code: z.string().length(6) }))
    .mutation(async ({ ctx, input }) => {
      const linkingCode = await linkCodeOrThrow(ctx, input.code);
      if (!linkingCode) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Invalid or expired code' });
      }

      // Check the user still exists
      const user = await ctx.db.user.findUnique({ where: { id: linkingCode.userId } });
      if (!user || user.deletedAt) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found' });
      }

      const { accessToken, refreshToken } = await issueSignInTokens(ctx.db, user.id);

      return { accessToken, refreshToken, userId: user.id };
    }),

  /**
   * Retired: it set an unproven e-mail and a password on an account (SEC-1). No client calls it any more;
   * the e-mail sign-in is the code flow, which proves the address. The procedure stays so an old caller gets a clear refusal instead of NOT_FOUND.
   */
  claimWithLinkCode: authAttemptProcedure
    .input(z.object({
      code: z.string().length(6),
      email: z.string().email(),
      password: z.string().min(6),
    }))
    .mutation(() => {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'CLAIM_RETIRED: sign in with a code sent to your e-mail' });
    }),
});
