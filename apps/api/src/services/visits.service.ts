import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LANDING_PARTS, READING_LIMITS, VISIT_EVENTS, VISIT_PAGES, visitQuery } from '@so/shared';
import { z } from 'zod';
import { WEB_APP_URL } from '../deployment.js';
import { referrerHostname } from './landing.service.js';
import { clientIp, hit, HOUR, MINUTE } from './rate-limit.service.js';

const SEND_TIMEOUT_MS = 5_000;
/** A slow statistics service must not collect waiting requests in the memory of the app. */
const MAX_SENDING = 50;
/**
 * Umami keeps its data on the disk of the app's own database. A flood of made-up visits from many addresses must not
 * fill that disk, so everybody together can add this much a day; about 1.5 KB each.
 */
const MAX_PER_DAY = 20_000;
/** Records about reading the landing have a day of their own: they are many per visitor and must not displace visits. */
const MAX_READING_PER_DAY = 40_000;
/** One address can take only a part of that day: a meeting on one Wi-Fi fits, a script does not use up the rest. */
const MAX_READING_PER_ADDRESS = 2_000;

const visitBody = z.object({
  page: z.enum(VISIT_PAGES),
  event: z.enum(VISIT_EVENTS as unknown as [string, ...string[]]).optional(),
  query: z.record(z.string(), z.string().max(200)).optional(),
  referrerHost: z.string().max(253).optional(),
});

const pixels = z.number().int().min(0).max(100_000);
const side = pixels.min(1);
const readingBody = z.object({
  parts: z.array(z.tuple([z.enum(LANDING_PARTS), z.number().int().min(1).max(READING_LIMITS.seconds), z.union([z.literal(0), z.literal(1)])])).max(LANDING_PARTS.length),
  depth: z.number().int().min(1).max(100).optional(),
  size: z.object({ pageW: side, pageH: side, viewportW: side, viewportH: side }),
  clicks: z.array(z.tuple([pixels, pixels, pixels, pixels])).max(READING_LIMITS.clicks),
}).refine(({ parts, depth, clicks }) => parts.length || depth || clicks.length);

/**
 * Visits of the public pages go through this server to Umami (https://umami.is), which runs next to it. The browser
 * never talks to Umami, so its address and website id stay private, and the page stays free of a foreign script.
 * Umami works out the country and the city from the IP address and does not keep the address.
 * Without UMAMI_URL and UMAMI_WEBSITE_ID (local development, other installations) nothing is sent.
 */
export function registerVisitEndpoint(app: FastifyInstance) {
  const base = process.env.UMAMI_URL;
  const target = base && URL.canParse('/api/send', base) ? base : undefined;
  if (base && !target) app.log.warn('UMAMI_URL is not an address, visits are not counted');
  const website = process.env.UMAMI_WEBSITE_ID;
  const hostname = new URL(WEB_APP_URL).hostname;
  // Readings wait in a line of their own, so a burst of them cannot displace visits.
  const visits = { sending: 0 };
  const readings = { sending: 0 };
  let warnedAt = 0;

  const warn = (reason: string) => {
    if (Date.now() - warnedAt < 10 * MINUTE) return;
    warnedAt = Date.now();
    app.log.warn({ reason }, 'Visit was not counted');
  };

  /** Takes a place among the requests on their way; without one the visit is not counted. */
  const allowed = (line: typeof visits, dayKey: string, dayMax: number, cost: number) => {
    const reason = line.sending >= MAX_SENDING ? 'too many waiting' : hit(dayKey, dayMax, 24 * HOUR, cost) ? undefined : 'daily limit';
    if (reason) warn(reason);
    return !reason;
  };

  const visitor = (req: FastifyRequest) => ({
    website, hostname, ip: clientIp(req.raw),
    language: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*/i.exec(req.headers['accept-language'] ?? '')?.[0].slice(0, 35),
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 512) || 'unknown',
  });

  const send = async (path: string, body: unknown, headers: Record<string, string> = {}): Promise<string> => {
    const answer = await fetch(new URL(path, target), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error('status ' + answer.status);
    return text;
  };

  /** Not awaited by the caller: the visitor does not wait for the statistics. */
  const relay = async (line: typeof visits, work: () => Promise<unknown>) => {
    line.sending += 1;
    try {
      await work();
    } catch (error) {
      warn(error instanceof Error ? (error.message.startsWith('status ') ? error.message : error.name) : 'unknown');
    } finally {
      line.sending -= 1;
    }
  };

  app.post('/api/visit', { bodyLimit: 2048, logLevel: 'silent' }, async (req, reply) => {
    const visit = visitBody.safeParse(req.body);
    if (!visit.success) return reply.code(400).send();
    const ip = clientIp(req.raw);
    if (!hit('visit:' + ip, 120, MINUTE)) return reply.code(429).send();
    if (!target || !website) return reply.code(204).send();
    if (!allowed(visits, 'visit:all', MAX_PER_DAY, 1)) return reply.code(204).send();

    const { page, event, query, referrerHost } = visit.data;
    const search = new URLSearchParams(visitQuery(query ?? {})).toString();
    const from = referrerHostname(referrerHost);
    const payload = {
      ...visitor(req),
      url: page + (search && '?' + search),
      referrer: from ? `https://${from}/` : undefined,
      name: event,
    };
    void relay(visits, () => send('/api/send', { type: 'event', payload }));
    return reply.code(204).send();
  });

  /**
   * How the landing was read. In Umami the total of `seconds` of a section is the time spent on it and the total of
   * `reader` is the number of people who reached it; the points go to its heat maps.
   */
  app.post('/api/visit/reading', { bodyLimit: 4096, logLevel: 'silent' }, async (req, reply) => {
    const reading = readingBody.safeParse(req.body);
    if (!reading.success) return reply.code(400).send();
    const who = visitor(req);
    const { parts, depth, size, clicks } = reading.data;
    const cost = 2 * parts.length + clicks.length + (depth ? 2 : 0) + (clicks.length ? 1 : 0);
    if (!hit('reading:' + who.ip, 30, MINUTE) || !hit('reading-day:' + who.ip, MAX_READING_PER_ADDRESS, 24 * HOUR, cost)) {
      return reply.code(429).send();
    }
    if (!target || !website) return reply.code(204).send();
    if (!allowed(readings, 'reading:all', MAX_READING_PER_DAY, cost)) return reply.code(204).send();

    const event = (name: string, data: Record<string, number>) => ({ type: 'event', payload: { ...who, url: '/', name, data } });
    void relay(readings, async () => {
      const answer = JSON.parse(await send('/api/batch', [
        ...depth ? [event('landing_read', { depth })] : [],
        ...parts.map(([part, seconds, first]) => event('section_' + part, first ? { seconds, reader: 1 } : { seconds })),
        ...clicks.length ? [event('landing_press', { presses: clicks.length })] : [],
      ])) as { cache?: string | null };
      // The heat map takes points only with the mark of a visit Umami has just counted; a bot gets none.
      if (!answer.cache || !(depth || clicks.length)) return;
      await send('/api/record', {
        type: 'heatmap',
        payload: {
          website,
          events: [
            ...depth ? [{ type: 'scroll', url: '/', scrollPct: depth, ...size }] : [],
            ...clicks.map(([x, y, pageX, pageY]) => ({ type: 'click', url: '/', x, y, pageX, pageY, ...size })),
          ],
        },
      }, { 'x-umami-cache': answer.cache, 'User-Agent': who.userAgent });
    });
    return reply.code(204).send();
  });
}
