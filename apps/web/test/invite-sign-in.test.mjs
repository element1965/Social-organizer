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

const { afterSignInPath, saveSignInRedirect, setPendingInvite, takeSignInRedirect } = await import(
  '../src/components/onboarding/flow.ts'
);

beforeEach(() => {
  local.clear();
  session.clear();
});

for (const isNew of [true, false]) {
  const who = isNew ? 'a new account' : 'an existing account';

  test(`${who} lands on the invite when the sign-in page passes it on (Google, Telegram, e-mail code)`, () => {
    assert.equal(afterSignInPath('u1', isNew, '/invite/anna'), '/invite/anna');
  });

  test(`${who} lands on the invite after Apple or a return to the app, where only this tab remembers it`, () => {
    saveSignInRedirect('/invite/anna');
    assert.equal(afterSignInPath('u1', isNew, takeSignInRedirect()), '/invite/anna');
  });

  test(`${who} lands on the invite after a cancelled attempt and a sign-in with another method`, () => {
    setPendingInvite('anna');
    saveSignInRedirect('/invite/anna');
    takeSignInRedirect(); // the cancelled attempt used it up
    assert.equal(afterSignInPath('u1', isNew, null), '/invite/anna');
  });
}
