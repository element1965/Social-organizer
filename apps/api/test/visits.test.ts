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
