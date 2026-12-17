import { z } from 'zod';
import { router, protectedProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { pickChannel } from '../services/delivery.service.js';

export const settingsRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => {
    const user = await ctx.db.user.findUnique({
      where: { id: ctx.userId },
      select: {
        language: true, theme: true, soundEnabled: true, voiceGender: true,
        fontScale: true, hideContacts: true,
        city: true, countryCode: true, latitude: true, longitude: true,
        notifyRenewalReminder: true, notifyRenewalStart: true,
        notifyChannel: true, notifyNewCollections: true,
        platformAccounts: { where: { platform: 'TELEGRAM' }, select: { id: true }, take: 1 },
        _count: { select: { pushSubscriptions: true, nativePushTokens: true } },
      },
    });
    if (!user) throw new TRPCError({ code: 'NOT_FOUND' });
    const { platformAccounts, _count, ...rest } = user;
    const telegramLinked = platformAccounts.length > 0;
    const hasPush = _count.pushSubscriptions + _count.nativePushTokens > 0;
    return {
      ...rest,
      telegramLinked,
      hasPush,
      // The one channel events go to right now (SO-45): the person's choice or the automatic one
      effectiveChannel: pickChannel({ notifyChannel: user.notifyChannel, hasPush, telegramId: telegramLinked ? 'linked' : null }),
    };
  }),

  updateLanguage: protectedProcedure
    .input(z.object({ language: z.string().min(2).max(5) }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { language: input.language }, select: { language: true } });
    }),

  updateTheme: protectedProcedure
    .input(z.object({ theme: z.enum(['LIGHT', 'DARK', 'SYSTEM']) }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { theme: input.theme }, select: { theme: true } });
    }),

  updateSound: protectedProcedure
    .input(z.object({ soundEnabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { soundEnabled: input.soundEnabled }, select: { soundEnabled: true } });
    }),

  updateVoiceGender: protectedProcedure
    .input(z.object({ voiceGender: z.enum(['MALE', 'FEMALE']) }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { voiceGender: input.voiceGender }, select: { voiceGender: true } });
    }),

  updateFontScale: protectedProcedure
    .input(z.object({ fontScale: z.number().min(0.5).max(2.0) }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { fontScale: input.fontScale }, select: { fontScale: true } });
    }),

  updateHideContacts: protectedProcedure
    .input(z.object({ hideContacts: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({ where: { id: ctx.userId }, data: { hideContacts: input.hideContacts }, select: { hideContacts: true } });
    }),

  updateNotifyRenewalReminder: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({
        where: { id: ctx.userId },
        data: { notifyRenewalReminder: input.enabled },
        select: { notifyRenewalReminder: true },
      });
    }),

  /** Both cycle notices (the reminder and the start) in one write: the app shows them as one switch */
  updateNotifyCycles: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({
        where: { id: ctx.userId },
        data: { notifyRenewalReminder: input.enabled, notifyRenewalStart: input.enabled },
        select: { notifyRenewalReminder: true, notifyRenewalStart: true },
      });
    }),

  updateNotifyRenewalStart: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({
        where: { id: ctx.userId },
        data: { notifyRenewalStart: input.enabled },
        select: { notifyRenewalStart: true },
      });
    }),

  /** One channel for event notifications: app push or Telegram, never both (SO-45) */
  updateNotifyChannel: protectedProcedure
    .input(z.object({ channel: z.enum(['APP', 'TELEGRAM']) }))
    .mutation(async ({ ctx, input }) => {
      if (input.channel === 'TELEGRAM') {
        const linked = await ctx.db.platformAccount.findFirst({
          where: { userId: ctx.userId, platform: 'TELEGRAM' }, select: { id: true },
        });
        if (!linked) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'TELEGRAM_NOT_LINKED' });
      }
      await ctx.db.user.update({ where: { id: ctx.userId }, data: { notifyChannel: input.channel } });
      return { ok: true };
    }),

  /** New collections of other people; own requests and responses are not affected (SO-45) */
  updateNotifyNewCollections: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.user.update({ where: { id: ctx.userId }, data: { notifyNewCollections: input.enabled } });
      return { ok: true };
    }),

  updateGeo: protectedProcedure
    .input(z.object({
      city: z.string().max(100).optional().nullable(),
      countryCode: z.string().length(2).optional().nullable(),
      latitude: z.number().min(-90).max(90).optional().nullable(),
      longitude: z.number().min(-180).max(180).optional().nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      return ctx.db.user.update({
        where: { id: ctx.userId },
        data: {
          city: input.city ?? undefined,
          countryCode: input.countryCode ?? undefined,
          latitude: input.latitude ?? undefined,
          longitude: input.longitude ?? undefined,
        },
        // The city and country only: exact coordinates never go back to the client (SO-14)
        select: { city: true, countryCode: true },
      });
    }),

  /** Whether the current user muted this person's Needs (PersonPage toggle). */
  isIgnored: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .query(async ({ ctx, input }) => {
      const row = await ctx.db.ignoreEntry.findUnique({
        where: { fromUserId_toUserId: { fromUserId: ctx.userId, toUserId: input.userId } },
        select: { id: true },
      });
      return { muted: !!row };
    }),

  ignoreList: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db.ignoreEntry.findMany({
      where: { fromUserId: ctx.userId },
      include: { toUser: { select: { id: true, name: true, photoUrl: true } } },
    });
  }),

  addIgnore: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.userId) throw new TRPCError({ code: 'BAD_REQUEST' });
      // Idempotent: a second tap or another device changes nothing
      await ctx.db.ignoreEntry.upsert({
        where: { fromUserId_toUserId: { fromUserId: ctx.userId, toUserId: input.userId } },
        create: { fromUserId: ctx.userId, toUserId: input.userId },
        update: {},
      });
      return { muted: true };
    }),

  removeIgnore: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.ignoreEntry.deleteMany({ where: { fromUserId: ctx.userId, toUserId: input.userId } });
      return { muted: false };
    }),
});
