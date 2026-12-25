import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { firstScreen } from '../src/lib/firstScreen.ts';
import { languageOfTag } from '../src/lib/regionLanguages.ts';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const FILES = {
  app: ['app.js', 'app.css'], graph: ['graph.js'], landing: ['landing.js'], invite: ['invite.js'],
  locales: Object.fromEntries(['en', 'ru', 'no', 'he', 'id', 'fi', 'vi'].map((code) => [code, `${code}.js`])),
};
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace('%SUPPORTED_LANGUAGES%', Object.keys(FILES.locales).join(' '))
  .replace('/* start files, written by the build */ {}', JSON.stringify(FILES));

/** Runs the first script of index.html for a visit and returns the links it adds and the requests it sends. */
function start({ url = '/', stored = {}, session = {}, languages = ['en-US'], native = false, blocked = false } = {}) {
  const at = new URL(url, 'https://example.test');
  const storage = (data) => ({
    getItem(key) {
      if (blocked) throw new Error('blocked');
      return data[key] ?? null;
    },
  });
  const added = [];
  const requests = [];
  const window = native ? { Capacitor: { isNativePlatform: () => true } } : {};
  const fetch = (address) => { requests.push(address); return Promise.reject(new Error('offline')); };
  vm.runInNewContext(script, {
    window, fetch, URLSearchParams, location: at, navigator: { languages, language: languages[0] },
    localStorage: storage(stored), sessionStorage: storage(session),
    document: {
      createElement: () => ({ setAttribute(name, value) { this[name] = value; } }),
      head: { appendChild: (link) => added.push(link) },
    },
  });
  return { added, requests, window };
}
const links = (visit) => start(visit).added;
const names = (visit) => links(visit).filter((link) => link.href.startsWith('/assets/')).map((link) => link.href.slice(8));
const locale = (visit) => names(visit).filter((name) => /^[a-z]{2}\.js$/.test(name));

test('the preloads and the app agree on the first screen', () => {
  const parts = { app: ['app.js', 'app.css', 'graph.js'], landing: ['landing.js'], invite: ['invite.js'], null: [] };
  const token = { accessToken: 'x' };
  const visits = [
    ['/', {}], ['/', token], ['/', { ...token, pendingInviteToken: 'abc' }], ['/?invite=abc', {}], ['/?invite=abc', token],
    ['/invite/a-b_1', {}], ['/invite/a-b_1', token], ['/i/anna', {}], ['/people', token], ['/how', {}], ['/login', {}], ['/invite/', {}],
  ];
  for (const native of [false, true]) {
    for (const [url, stored] of visits) {
      const { pathname, search } = new URL(url, 'https://example.test');
      const screen = firstScreen({ pathname, search, session: !!stored.accessToken, pendingInvite: !!stored.pendingInviteToken, native, telegram: false });
      const expected = parts[screen];
      assert.deepEqual(names({ url, stored, native }).filter((name) => name !== 'en.js'), expected, `${url} ${JSON.stringify(stored)} native ${native}`);
    }
  }
});

test('a guest never asks for the signed-in screens, and the Mini App never for the guest home', () => {
  assert.ok(!names().some((name) => /app|graph/.test(name)));
  assert.deepEqual(names({ url: '/#tgWebAppData=1' }), ['en.js']);
  assert.equal(firstScreen({ pathname: '/', search: '', session: false, pendingInvite: false, native: false, telegram: true }), null);
});

test('the visitor language is found as in src/lib/i18n.ts', () => {
  assert.deepEqual(locale({ languages: ['ru-RU', 'en'] }), ['ru.js']);
  assert.deepEqual(locale({ languages: ['xx', 'vi'] }), ['vi.js']);
  assert.deepEqual(locale({ languages: ['xx'] }), ['en.js']);
  assert.deepEqual(locale({ languages: ['ru'], stored: { language: 'fi' } }), ['fi.js']);
  assert.deepEqual(locale({ url: '/?lang=ru', stored: { language: 'fi' } }), ['ru.js']);
  assert.deepEqual(locale({ url: '/?lang=ru', stored: { language: 'fi' }, session: { 'so.appliedLinkLanguages': '["ru"]' } }), ['fi.js']);
  // "fil" is Filipino, not Finnish; the old and the Norwegian codes have our names
  assert.deepEqual(locale({ languages: ['fil-PH', 'en'] }), ['en.js']);
  for (const tag of ['nb-NO', 'nn', 'iw', 'in']) assert.deepEqual(locale({ languages: [tag] }), [`${languageOfTag(tag)}.js`]);
});

test('only a guest of an invite asks who invites before the code arrives', () => {
  const guest = start({ url: '/invite/a-b_1?src=qr' });
  assert.deepEqual(guest.requests, [`/trpc/invite.getByToken?input=${encodeURIComponent('{"token":"a-b_1"}')}`]);
  assert.equal(guest.window.soInvite.token, 'a-b_1');
  assert.equal(start({ url: '/i/anna' }).window.soInvite.token, 'anna');
  for (const visit of [{ url: '/invite/abc', stored: { accessToken: 'x' } }, { url: '/invite/abc#tgWebAppData=1' }, { url: '/' }, { url: '/invite/' }]) {
    const { requests, window } = start(visit);
    assert.deepEqual([requests, window.soInvite], [[], undefined], visit.url);
  }
});

test('blocked storage does not stop the start', () => {
  assert.deepEqual(names({ blocked: true, languages: ['ru'] }), ['ru.js', 'landing.js']);
});

test('the graph comes last and with low priority, styles as styles', () => {
  const added = links({ stored: { accessToken: 'x' } });
  assert.equal(added.at(-1).href, '/assets/graph.js');
  assert.equal(added.at(-1).fetchpriority, 'low');
  const css = added.find((link) => link.href.endsWith('.css'));
  assert.deepEqual([css.rel, css.as], ['preload', 'style']);
  assert.ok(added.filter((link) => link.href.endsWith('.js')).every((link) => link.rel === 'modulepreload' && link.crossOrigin === ''));
});

test('the page works without the build step', () => {
  assert.match(html, /\/\* start files, written by the build \*\/ \{\}/);
  // The worker keeps every file it finds as src="/assets/…" or href="/assets/…" with the shell (sw.js, assetUrlsOf)
  assert.doesNotMatch(html, /(?:src|href)="\/assets\//);
});
