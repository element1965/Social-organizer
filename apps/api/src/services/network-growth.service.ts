import type { PrismaClient } from '@so/db';
import { resources } from '@so/i18n';
import { WEB_APP_URL } from '../deployment.js';
import { getGraph, type Graph } from './graph-cache.service.js';
import { networkReach, publicFigure } from './network.service.js';
import { deliverMany, reachableOutsideApp, type OutgoingEvent } from './delivery.service.js';
import { pushLanguage } from './push-copy.js';
import { tgEscape } from './tg-html.js';

/**
 * Growth of a person's network through their first handshake (the «Сеть» tab):
 * - for every person of my first handshake, how many people they bring me that I do not have yet:
 *   their live connections minus me and minus my own first handshake (overlaps between my contacts are not
 *   removed: two of my people who share a friend both count that friend);
 * - who is quiet: a person of my live first handshake with no live confirmed connection besides me (they have
 *   not brought anyone into the network yet). Someone who only knows people I already know is not quiet: the
 *   card says «have not invited anyone yet», and that person has. One rule (`quietPeople`) for the card's count
 *   and for who gets the reminder;
 * - "Remind them": one person-to-person message to the quiet people.
 *   A sender presses it once per 7 days; one person gets such a reminder at most once per 7 days, from anyone.
 *   It leaves no row in the app's feed, so a person with neither Telegram nor a push device cannot get it: they
 *   are not counted as reminded, and a press that finds only such people does not use up the sender's week.
 *
 * Both limits are rows in notification_deliveries with a fixed key, so the unique (userId, eventKey) pair is
 * the claim: a row younger than the window blocks, an older one is removed right before the next claim.
 */

export const REMIND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** On a recipient, written by the delivery claim itself */
export const REMIND_RECIPIENT_KEY = 'netremind';
/** On the sender, written before anything is sent */
export const REMIND_SENDER_KEY = 'netremind-sent';

/**
 * One synchronous pass over the graph: mark me and my live first handshake, then count, for each of them,
 * the live neighbours that are not marked. 150 contacts with a few hundred connections each is a few
 * ten thousand steps, no database query.
 */
export function newPeopleForViewer(graph: Graph, viewerId: string): Map<string, number> {
  const out = new Map<string, number>();
  const me = graph.find(viewerId);
  if (me === undefined) return out;
  const first: number[] = [];
  graph.eachNeighbour(me, (n) => {
    if (!graph.isDeleted(n) && n !== me) first.push(n);
  });
  const mine = new Set<number>(first);
  mine.add(me);
  for (const person of first) {
    let fresh = 0;
    graph.eachNeighbour(person, (n) => {
      if (!mine.has(n) && !graph.isDeleted(n)) fresh++;
    });
    out.set(graph.ids[person]!, fresh);
  }
  return out;
}

/**
 * The quiet people of my first handshake: live, and with no live connection besides me. A deleted neighbour
 * does not count as a connection. A synchronous pass over the graph, like `newPeopleForViewer`.
 */
export function quietPeople(graph: Graph, viewerId: string): string[] {
  const me = graph.find(viewerId);
  if (me === undefined) return [];
  const out: string[] = [];
  graph.eachNeighbour(me, (person) => {
    if (person === me || graph.isDeleted(person)) return;
    let other = false;
    graph.eachNeighbour(person, (n) => {
      if (!other && n !== me && n !== person && !graph.isDeleted(n)) other = true;
    });
    if (!other) out.push(graph.ids[person]!);
  });
  return out;
}

/** People who got a reminder less than 7 days ago (from anyone), among `userIds`. */
async function recentlyReminded(db: PrismaClient, userIds: string[], now: Date): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.notificationDelivery.findMany({
    where: { userId: { in: userIds }, eventKey: REMIND_RECIPIENT_KEY, createdAt: { gt: new Date(now.getTime() - REMIND_WINDOW_MS) } },
    select: { userId: true },
  });
  return new Set(rows.map((r) => r.userId));
}

/** When the sender may press again, or null when they may now. */
export async function remindAvailableAt(db: PrismaClient, senderId: string, now = new Date()): Promise<Date | null> {
  const row = await db.notificationDelivery.findUnique({
    where: { userId_eventKey: { userId: senderId, eventKey: REMIND_SENDER_KEY } },
    select: { createdAt: true },
  });
  if (!row) return null;
  const at = new Date(row.createdAt.getTime() + REMIND_WINDOW_MS);
  return at > now ? at : null;
}

export interface GrowthSummary {
  people: Array<{ userId: string; newForYou: number }>;
  /** Live people in my first handshake */
  total: number;
  /** Of them, people with no live connection besides me (`quietPeople`) */
  quiet: number;
  /** Quiet people with Telegram or a push device, not reminded in the last 7 days, who did not mute me: the ones a press would reach */
  remindable: number;
  /** When I may press again (ISO), null when I may now */
  availableAt: string | null;
}

/** Of these people, those who muted the sender (IgnoreEntry from them to the sender): no reminder from the sender reaches them. */
async function mutedSender(db: PrismaClient, ids: string[], senderId: string): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.ignoreEntry.findMany({
    where: { fromUserId: { in: ids }, toUserId: senderId },
    select: { fromUserId: true },
  });
  return new Set(rows.map((r) => r.fromUserId));
}

/** Of the quiet people, those a reminder from this sender would reach now. One rule for the button and for the press. */
async function remindTargets(db: PrismaClient, quiet: string[], senderId: string, now: Date): Promise<string[]> {
  const [reminded, muted, reachable] = await Promise.all([
    recentlyReminded(db, quiet, now), mutedSender(db, quiet, senderId), reachableOutsideApp(db, quiet),
  ]);
  return quiet.filter((id) => reachable.has(id) && !reminded.has(id) && !muted.has(id));
}

export async function growthSummary(db: PrismaClient, viewerId: string, now = new Date()): Promise<GrowthSummary> {
  const graph = await getGraph(db);
  const people = [...newPeopleForViewer(graph, viewerId).entries()].map(([userId, newForYou]) => ({ userId, newForYou }));
  const quietIds = quietPeople(graph, viewerId);
  const [targets, availableAt] = await Promise.all([remindTargets(db, quietIds, viewerId, now), remindAvailableAt(db, viewerId, now)]);
  return {
    people,
    total: people.length,
    quiet: quietIds.length,
    remindable: targets.length,
    availableAt: availableAt?.toISOString() ?? null,
  };
}

type ReminderCopy = {
  title?: string; bodySmall?: string;
  body_zero?: string; body_one?: string; body_two?: string; body_few?: string; body_many?: string; body_other?: string;
};

/** Below this many people in the sender's network the message leaves out the count («1 человек: мои друзья…»). */
export const REMINDER_COUNT_FROM = 3;

/**
 * The reminder text in the recipient's language: the sender's name as the title, the body in the plural form of
 * the count, the count written the way the app writes numbers in that language (Intl.NumberFormat). A network
 * under 3 people gets only the second sentence (`bodySmall`); a language that has no `bodySmall` yet keeps its
 * own counted text rather than switching to English.
 */
export function reminderCopy(lang: string | null | undefined, senderName: string, people: number): { title: string; body: string } {
  const language = pushLanguage(lang);
  const own = (resources[language] as unknown as { push?: { networkReminder?: ReminderCopy } }).push?.networkReminder;
  const en = (resources.en as unknown as { push: { networkReminder: ReminderCopy } }).push.networkReminder;
  const category = new Intl.PluralRules(language).select(people) as 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
  const pick = (copy: ReminderCopy | undefined, cat: string) => copy?.[`body_${cat}` as keyof ReminderCopy];
  const counted = pick(own, category) ?? pick(own, 'other');
  const small = people < REMINDER_COUNT_FROM ? own?.bodySmall ?? (counted ? undefined : en.bodySmall) : undefined;
  const body = small ?? counted ?? pick(en, new Intl.PluralRules('en').select(people)) ?? en.body_other ?? '';
  const title = (own?.title ?? en.title ?? '{{name}}').replace(/\{\{\s*name\s*\}\}/g, senderName);
  return { title, body: body.replace(/\{\{\s*count\s*\}\}/g, new Intl.NumberFormat(language).format(people)) };
}

export type RemindResult =
  | { status: 'sent'; sent: number; availableAt: string }
  | { status: 'nobody' }
  | { status: 'wait'; availableAt: string };

/**
 * "Remind them": the server finds the quiet people again (the client sends no ids), skips those reminded in
 * the last 7 days, those who muted the sender and those with no channel outside the app, claims the sender's week, and hands one message per person to their channel.
 * A press that would reach nobody does not use up the sender's week.
 */
export async function remindQuietPeople(db: PrismaClient, senderId: string, now = new Date()): Promise<RemindResult> {
  const waitUntil = await remindAvailableAt(db, senderId, now);
  if (waitUntil) return { status: 'wait', availableAt: waitUntil.toISOString() };

  const quiet = quietPeople(await getGraph(db), senderId);
  // A person who muted the sender gets no reminder from them, and it does not use up their 7 days
  const targets = await remindTargets(db, quiet, senderId, now);
  if (targets.length === 0) return { status: 'nobody' };

  const windowStart = new Date(now.getTime() - REMIND_WINDOW_MS);
  // The sender's week: an expired row goes, then the unique pair decides between two presses at once
  await db.notificationDelivery.deleteMany({ where: { userId: senderId, eventKey: REMIND_SENDER_KEY, createdAt: { lte: windowStart } } });
  try {
    await db.notificationDelivery.create({ data: { userId: senderId, eventKey: REMIND_SENDER_KEY, channel: 'APP', createdAt: now } });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== 'P2002') throw err;
    const at = await remindAvailableAt(db, senderId, now);
    return { status: 'wait', availableAt: (at ?? new Date(now.getTime() + REMIND_WINDOW_MS)).toISOString() };
  }

  const releaseWeek = () => db.notificationDelivery.deleteMany({ where: { userId: senderId, eventKey: REMIND_SENDER_KEY, createdAt: now } });
  let outcomes: Awaited<ReturnType<typeof deliverMany>>;
  try {
    // Expired recipient rows go too; a fresh one (another sender a moment ago) makes the claim a duplicate
    await db.notificationDelivery.deleteMany({ where: { userId: { in: targets }, eventKey: REMIND_RECIPIENT_KEY, createdAt: { lte: windowStart } } });
    const [sender, reach] = await Promise.all([
      db.user.findUnique({ where: { id: senderId }, select: { name: true } }),
      networkReach(db, senderId),
    ]);
    const name = sender?.name?.trim() || 'Social Organizer';
    const people = publicFigure(reach).people;
    const url = `${WEB_APP_URL}/add`;
    const event = (): OutgoingEvent => ({
      key: REMIND_RECIPIENT_KEY,
      kind: 'network',
      push: (lang) => ({ ...reminderCopy(lang, name, people), url }),
      telegram: (lang) => {
        const copy = reminderCopy(lang, name, people);
        const open = (resources[pushLanguage(lang)] as unknown as { tgBot?: { open?: string } }).tgBot?.open ?? 'Open';
        return {
          text: `<b>${tgEscape(copy.title)}</b>\n\n${tgEscape(copy.body)}`,
          replyMarkup: { inline_keyboard: [[{ text: `📱 ${open}`, web_app: { url } }]] },
        };
      },
    });
    outcomes = await deliverMany(db, targets, event);
  } catch (err) {
    // The press failed before anything was handed over reliably: the sender keeps the week
    await releaseWeek();
    throw err;
  }
  let sent = 0;
  for (const outcome of outcomes.values()) if (outcome !== 'duplicate' && outcome !== 'noRecipient' && outcome !== 'muted') sent++;
  if (sent === 0) {
    // Everyone was taken by another sender in the same moment: the week is not used up
    await releaseWeek();
    return { status: 'nobody' };
  }
  return { status: 'sent', sent, availableAt: new Date(now.getTime() + REMIND_WINDOW_MS).toISOString() };
}
