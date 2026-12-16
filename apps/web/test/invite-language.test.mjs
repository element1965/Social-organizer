import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
    clear: () => data.clear(),
  };
}

const local = memoryStorage();
const session = memoryStorage();
globalThis.sessionStorage = session;
globalThis.window = { localStorage: local, sessionStorage: session, location: { origin: 'https://app.test' } };

const { takeLinkLanguage, wasLinkLanguageApplied } = await import('../src/lib/linkLanguageOnce.ts');
const { afterSignInPath, isFirstRunPending, markFirstRun, setPendingInvite, signedUpFromInvite } = await import(
  '../src/components/onboarding/flow.ts'
);

beforeEach(() => {
  local.clear();
  session.clear();
});

test('a link language applies once per value in a session', () => {
  assert.equal(takeLinkLanguage('ru'), 'ru');
  assert.equal(wasLinkLanguageApplied('ru'), true);
  // Back to the old `?lang=ru` entry, a reload of it or the next sign-in step: not applied again
  assert.equal(takeLinkLanguage('ru'), undefined);
  // A fresh link with another value still applies
  assert.equal(takeLinkLanguage('de'), 'de');
  assert.equal(takeLinkLanguage(undefined), undefined);
  assert.equal(wasLinkLanguageApplied('fr'), false);
});

test('only an account created from this invite keeps the invite language', () => {
  setPendingInvite('anna');
  assert.equal(afterSignInPath('u1', true, null), '/invite/anna');
  assert.equal(signedUpFromInvite('u1', 'anna'), true);
  assert.equal(signedUpFromInvite('u1', 'boris'), false);
  assert.equal(signedUpFromInvite('u2', 'anna'), false);
  assert.equal(signedUpFromInvite(null, 'anna'), false);
});

test('an existing account with a stale first-run flag does not count as signed up from the invite', () => {
  markFirstRun('u1');
  setPendingInvite('anna');
  // Not onboarded: the first run goes on, but the server did not create the account now
  assert.equal(afterSignInPath('u1', true, null, false), '/invite/anna');
  assert.equal(isFirstRunPending('u1'), true);
  assert.equal(signedUpFromInvite('u1', 'anna'), false);
});

test('every later sign-in replaces the mark', () => {
  setPendingInvite('anna');
  afterSignInPath('u1', true, '/invite/anna');
  assert.equal(signedUpFromInvite('u1', 'anna'), true);
  afterSignInPath('u1', false, '/invite/anna');
  assert.equal(signedUpFromInvite('u1', 'anna'), false);
  afterSignInPath('u3', true, '/settings');
  assert.equal(signedUpFromInvite('u3', 'anna'), false);
});
