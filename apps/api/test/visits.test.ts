import { VISIT_PAGES, visitPage, visitQuery } from '@so/shared';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hit, HOUR } from '../src/services/rate-limit.service.js';
import { registerVisitEndpoint } from '../src/services/visits.service.js';

const send = vi.fn();
let app: ReturnType<typeof Fastify>;

async function start(configured = true, address = 'http://umami.test:3000') {
  vi.stubEnv('UMAMI_URL', configured ? address : '');
  vi.stubEnv('UMAMI_WEBSITE_ID', configured ? 'site-id' : '');
  app = Fastify();
  registerVisitEndpoint(app);
  await app.ready();
}

beforeEach(() => {
  send.mockReset().mockImplementation(async () => new Response('{}'));
  vi.stubGlobal('fetch', send);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await app?.close();
});

const visit = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/visit', payload, headers });
const sent = () => JSON.parse(send.mock.calls[0]![1].body).payload;

it('passes a visit on with the address, the browser and the language of the visitor', async () => {
  await start();
  const answer = await visit(
    { page: '/', referrerHost: 'L.Facebook.com', query: { utm_source: 'facebook', utm_campaign: 'New year RU', fbclid: 'IwAR-personal' } },
    { 'x-real-ip': '203.0.113.7', 'user-agent': 'Browser/1', 'accept-language': 'uk-UA,uk;q=0.9' },
  );
  expect(answer.statusCode).toBe(204);
  expect(String(send.mock.calls[0]![0])).toBe('http://umami.test:3000/api/send');
  expect(sent()).toMatchObject({
    website: 'site-id', ip: '203.0.113.7', userAgent: 'Browser/1', language: 'uk-UA',
    url: '/?utm_source=facebook&utm_campaign=New+year+RU&fbclid=1', referrer: 'https://l.facebook.com/',
  });
  expect(send.mock.calls[0]![1].body).not.toContain('IwAR-personal');
});

it('refuses a page or an event that is not on the list', async () => {
  await start();
  for (const payload of [{ page: '/invite/anna' }, { page: '/me' }, { page: '/', event: 'other' }, {}]) {
    expect((await visit(payload)).statusCode).toBe(400);
  }
  expect(send).not.toHaveBeenCalled();
});

it('answers the visitor when the statistics are off, broken or slow', async () => {
  await start(false);
  expect((await visit({ page: '/' })).statusCode).toBe(204);
  await app.close();

  await start(true, 'umami without a scheme');
  expect((await visit({ page: '/' })).statusCode).toBe(204);
  expect(send).not.toHaveBeenCalled();
  await app.close();

  await start();
  send.mockRejectedValueOnce(new Error('unavailable'));
  expect((await visit({ page: '/' })).statusCode).toBe(204);

  send.mockImplementation(() => new Promise(() => undefined));
  for (let i = 0; i < 60; i++) expect((await visit({ page: '/' })).statusCode).toBe(204);
  expect(send).toHaveBeenCalledTimes(51);
});

const size = { pageW: 390, pageH: 9000, viewportW: 390, viewportH: 844 };
const read = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/visit/reading', payload, headers });

it('lets one address take only a part of the day, and readings never displace visits', async () => {
  await start();
  send.mockImplementation(() => new Promise(() => undefined));
  const reading = { parts: [], size, clicks: Array(30).fill([1, 1, 1, 1]) };
  for (let i = 0; i < 55; i++) await read(reading, { 'x-real-ip': `198.51.100.${i}` });
  expect(send).toHaveBeenCalledTimes(50);
  await visit({ page: '/' }, { 'x-real-ip': '203.0.113.70' });
  expect(send).toHaveBeenCalledTimes(51);

  hit('reading-day:203.0.113.71', 2_000, 24 * HOUR, 1_990);
  expect((await read(reading, { 'x-real-ip': '203.0.113.71' })).statusCode).toBe(429);
});

it('stops at the daily limit for everybody together, so a flood cannot fill the disk', async () => {
  await start();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 48 * HOUR);
    for (let i = 0; i < 19_999; i++) hit('visit:all', 20_000, 24 * HOUR);
    expect((await visit({ page: '/' }, { 'x-real-ip': '203.0.113.50' })).statusCode).toBe(204);
    expect((await visit({ page: '/' }, { 'x-real-ip': '203.0.113.51' })).statusCode).toBe(204);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('passes on how the landing was read: seconds per section, then the points of the heat maps', async () => {
  await start();
  send.mockImplementation(async (url: URL) => new Response(url.pathname === '/api/batch' ? '{"cache":"mark"}' : '{"ok":true}'));
  const answer = await read(
    { parts: [['hero', 12, 1], ['faq', 40, 0]], depth: 80, size, clicks: [[10, 20, 10, 2020]] },
    { 'x-real-ip': '203.0.113.60', 'user-agent': 'Browser/1' },
  );
  expect(answer.statusCode).toBe(204);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const [events, points] = send.mock.calls.map(([, init]) => JSON.parse(init.body));
  expect(events.map((e: { payload: { name: string; data: object } }) => [e.payload.name, e.payload.data])).toEqual([
    ['landing_read', { depth: 80 }], ['section_hero', { seconds: 12, reader: 1 }], ['section_faq', { seconds: 40 }], ['landing_press', { presses: 1 }],
  ]);
  expect(events[0].payload).toMatchObject({ website: 'site-id', ip: '203.0.113.60', userAgent: 'Browser/1', url: '/' });
  expect(points).toEqual({ type: 'heatmap', payload: { website: 'site-id', events: [
    { type: 'scroll', url: '/', scrollPct: 80, ...size },
    { type: 'click', url: '/', x: 10, y: 20, pageX: 10, pageY: 2020, ...size },
  ] } });
  expect(send.mock.calls[1]![1].headers).toMatchObject({ 'x-umami-cache': 'mark', 'User-Agent': 'Browser/1' });
});

it('sends no points for a bot and refuses a reading that is not one', async () => {
  await start();
  await read({ parts: [], depth: 10, size, clicks: [[1, 1, 1, 1]] });
  await new Promise((done) => setTimeout(done, 20));
  expect(send).toHaveBeenCalledTimes(1);

  await read({ parts: [['hero', 5, 0]], size, clicks: [] });
  await new Promise((done) => setTimeout(done, 20));
  expect(send).toHaveBeenCalledTimes(2);

  const good = { parts: [], depth: 10, size, clicks: [] };
  for (const bad of [
    { ...good, parts: [['other', 5, 1]] }, { ...good, parts: [['hero', 5000, 1]] }, { ...good, depth: 101 }, { ...good, depth: undefined },
    { ...good, size: { ...size, pageH: 0 } }, { ...good, clicks: Array(31).fill([1, 1, 1, 1]) }, { ...good, clicks: [['a', 1, 1, 1]] },
  ]) expect((await read(bad)).statusCode).toBe(400);
  expect(send).toHaveBeenCalledTimes(2);
});

it('counts public pages only and keeps tokens and ids out', () => {
  for (const page of VISIT_PAGES.filter((known) => known !== '/invite' && known !== '/sos')) expect(visitPage(page)).toBe(page);
  expect(visitPage('/invite/anna')).toBe('/invite');
  expect(visitPage('/sos/c123/')).toBe('/sos');
  for (const path of ['/invite', '/i/anna', '/me', '/person/1', '/auth/apple/done', '/auth/google/callback', '/nothing']) {
    expect(visitPage(path)).toBeUndefined();
  }
});

it('keeps campaign names in any alphabet and drops addresses, codes and other parameters', () => {
  expect(visitQuery(new URLSearchParams(
    'utm_source=ig&utm_campaign=Новий%20рік&utm_content=me@example.org&utm_term=https://a.b&invite=anna&code=1&gclid=abc',
  ))).toEqual({ utm_source: 'ig', utm_campaign: 'Новий рік', gclid: '1' });
});
