import type { FastifyInstance } from 'fastify';
import { VISIT_EVENTS, VISIT_PAGES, visitQuery } from '@so/shared';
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

const visitBody = z.object({
  page: z.enum(VISIT_PAGES),
  event: z.enum(VISIT_EVENTS as unknown as [string, ...string[]]).optional(),
  query: z.record(z.string(), z.string().max(200)).optional(),
  referrerHost: z.string().max(253).optional(),
});

/**
 * Visits of the public pages go through this server to Umami (https://umami.is), which runs next to it. The browser
 * never talks to Umami, so its address and website id stay private, and the page stays free of a foreign script.
 * Umami works out the country and the city from the IP address and does not keep the address.
 * Without UMAMI_URL and UMAMI_WEBSITE_ID (local development, other installations) nothing is sent.
 */
export function registerVisitEndpoint(app: FastifyInstance) {
  const base = process.env.UMAMI_URL;
  const target = base && URL.canParse('/api/send', base) ? new URL('/api/send', base) : undefined;
  if (base && !target) app.log.warn('UMAMI_URL is not an address, visits are not counted');
  const website = process.env.UMAMI_WEBSITE_ID;
  const hostname = new URL(WEB_APP_URL).hostname;
  let sending = 0;
  let warnedAt = 0;

  const warn = (reason: string) => {
    if (Date.now() - warnedAt < 10 * MINUTE) return;
    warnedAt = Date.now();
    app.log.warn({ reason }, 'Visit was not counted');
  };

  app.post('/api/visit', { bodyLimit: 2048, logLevel: 'silent' }, async (req, reply) => {
    const visit = visitBody.safeParse(req.body);
    if (!visit.success) return reply.code(400).send();
    const ip = clientIp(req.raw);
    if (!hit('visit:' + ip, 120, MINUTE)) return reply.code(429).send();
    if (!target || !website) return reply.code(204).send();
    if (sending >= MAX_SENDING) {
      warn('too many waiting');
      return reply.code(204).send();
    }

    if (!hit('visit:all', MAX_PER_DAY, 24 * HOUR)) {
      warn('daily limit');
      return reply.code(204).send();
    }

    const { page, event, query, referrerHost } = visit.data;
    const search = new URLSearchParams(visitQuery(query ?? {})).toString();
    const from = referrerHostname(referrerHost);
    const language = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*/i.exec(req.headers['accept-language'] ?? '')?.[0].slice(0, 35);
    sending += 1;
    // Not awaited: the visitor does not wait for the statistics.
    void fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'event',
        payload: {
          website, hostname, ip, language,
          userAgent: (req.headers['user-agent'] ?? '').slice(0, 512) || 'unknown',
          url: page + (search && '?' + search),
          referrer: from ? `https://${from}/` : undefined,
          name: event,
        },
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }).then(async (answer) => {
      await answer.arrayBuffer();
      if (!answer.ok) warn('status ' + answer.status);
    }).catch((error: unknown) => {
      warn(error instanceof Error ? error.name : 'unknown');
    }).finally(() => { sending -= 1; });
    return reply.code(204).send();
  });
}
