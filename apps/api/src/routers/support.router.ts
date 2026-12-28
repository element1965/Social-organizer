import { z } from 'zod';
import { router, protectedProcedure } from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { isAdmin } from '../admin.js';
import { WEB_APP_URL } from '../deployment.js';
import { hit, HOUR } from '../services/rate-limit.service.js';
import { sendSupportReply, sendTelegramMessage, SUPPORT_CHAT_ID } from '../services/telegram-bot.service.js';
import { tgEscape } from '../services/tg-html.js';

function assertAdmin(userId: string) {
  if (!isAdmin(userId)) throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin only' });
}

/** Messages one person can write to support in an hour */
const WRITE_PER_HOUR = 10;

export const supportRouter = router({
  /**
   * A message to the admins about a Need or a person. It is stored in the support inbox (/support) and copied to the
   * team's support chat, both with a link to what it is about. It has no effect on the Need or the person.
   */
  write: protectedProcedure
    .input(z.object({
      about: z.object({ kind: z.enum(['need', 'person']), id: z.string().min(1).max(64) }),
      message: z.string().trim().min(1).max(2000),
    }))
    .mutation(async ({ ctx, input: { about, message } }) => {
      const [writer, target] = await Promise.all([
        ctx.db.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { name: true } }),
        about.kind === 'need'
          ? ctx.db.collection.findUnique({ where: { id: about.id }, select: { id: true } })
          : ctx.db.user.findUnique({ where: { id: about.id }, select: { id: true } }),
      ]);
      if (!target) throw new TRPCError({ code: 'NOT_FOUND' });
      if (!hit(`support-write:${ctx.userId}`, WRITE_PER_HOUR, HOUR)) {
        throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many messages, try again later' });
      }

      const link = `${WEB_APP_URL}/${about.kind === 'need' ? 'collection' : 'person'}/${target.id}`;
      const text = `${about.kind === 'need' ? 'Need' : 'Person'}: ${link}\n\n${message}`;
      await ctx.db.supportMessage.create({ data: { userId: ctx.userId, userName: writer.name, message: text } });
      // The inbox already has it: a Telegram failure must not make the person write again
      sendTelegramMessage(
        SUPPORT_CHAT_ID,
        `💬 <b>${tgEscape(writer.name)}</b>\n${WEB_APP_URL}/person/${ctx.userId}\n\n${tgEscape(text)}`,
      ).then(
        (sent) => { if (!sent) console.error('[Support] the support chat did not take the copy'); },
        (err) => console.error('[Support] copy to the support chat failed:', err),
      );
      return { ok: true as const };
    }),

  listConversations: protectedProcedure.query(async ({ ctx }) => {
    assertAdmin(ctx.userId!);
    const messages = await ctx.db.supportMessage.findMany({
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { name: true, photoUrl: true } } },
    });
    // Group by userId / platformId — one entry per conversation thread
    const map = new Map<string, {
      key: string;
      userId: string | null;
      platformId: string | null;
      userName: string | null;
      photoUrl: string | null;
      lastMessage: string;
      lastAt: Date;
      totalCount: number;
    }>();
    for (const msg of messages) {
      const key = msg.userId ?? msg.platformId ?? 'unknown';
      if (!map.has(key)) {
        map.set(key, {
          key,
          userId: msg.userId,
          platformId: msg.platformId,
          userName: msg.userName ?? msg.user?.name ?? null,
          photoUrl: msg.user?.photoUrl ?? null,
          lastMessage: msg.message || (msg.mediaType ? `[${msg.mediaType}]` : ''),
          lastAt: msg.createdAt,
          totalCount: 1,
        });
      } else {
        map.get(key)!.totalCount++;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());
  }),

  getMessages: protectedProcedure
    .input(z.object({ userId: z.string().optional(), platformId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      assertAdmin(ctx.userId!);
      if (!input.userId && !input.platformId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'userId or platformId required' });
      }
      return ctx.db.supportMessage.findMany({
        where: input.userId ? { userId: input.userId } : { platformId: input.platformId! },
        orderBy: { createdAt: 'asc' },
      });
    }),

  sendReply: protectedProcedure
    .input(z.object({
      userId: z.string().optional(),
      platformId: z.string().optional(),
      userName: z.string().optional(),
      message: z.string().max(4000).default(''),
      mediaFileId: z.string().optional(),
      mediaType: z.enum(['photo', 'video', 'document']).optional(),
      mediaName: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      assertAdmin(ctx.userId!);
      if (!input.userId && !input.platformId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'userId or platformId required' });
      }
      if (!input.message && !input.mediaFileId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'message or media required' });
      }

      // Resolve Telegram platformId so admin can reply directly via bot
      let platformId = input.platformId;
      if (!platformId && input.userId) {
        const account = await ctx.db.platformAccount.findFirst({
          where: { userId: input.userId, platform: 'TELEGRAM' },
          select: { platformId: true },
        });
        platformId = account?.platformId ?? undefined;
      }

      const msg = await ctx.db.supportMessage.create({
        data: {
          userId: input.userId ?? null,
          platformId: platformId ?? input.platformId ?? null,
          userName: input.userName ?? null,
          fromAdmin: true,
          adminId: ctx.userId!,
          message: input.message,
          mediaFileId: input.mediaFileId ?? null,
          mediaType: input.mediaType ?? null,
          mediaName: input.mediaName ?? null,
        },
      });

      // Send via Telegram bot (fire-and-forget)
      if (platformId) {
        const kind = (['photo', 'video', 'document'] as const).find((k) => k === input.mediaType);
        const media = input.mediaFileId && kind ? { kind, fileId: input.mediaFileId } : undefined;
        if (media || input.message) {
          sendSupportReply(platformId, input.message, media).then(
            (sent) => { if (!sent) console.error(`[Support] Telegram did not take the reply ${msg.id}`); },
            (err) => console.error('[Support] TG reply failed:', err),
          );
        }
      }

      return msg;
    }),
});
