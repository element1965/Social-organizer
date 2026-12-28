import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { PrismaClient } from '@so/db';
import { findSosPreview, pickLanguage, renderSosPreview } from '../src/services/invite-preview.service.js';

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const url = 'https://example.org/sos/need12345';
const meta = (page: string, key: string) =>
  page.match(new RegExp(`<meta property="${key}" content="([^"]*)"`))?.[1];

const states = [
  { status: 'ACTIVE', en: 'By joining, you confirm that you know this person personally.', ru: 'Присоединяясь, вы подтверждаете, что знаете этого человека лично.' },
  { status: 'BLOCKED', en: 'Intentions have reached the amount needed.', ru: 'Сбор намерений достиг нужной суммы.' },
  { status: 'CLOSED', en: 'This Need is closed.', ru: 'Потребность закрыта.' },
];

for (const name of ['Марко', 'Любовь', 'Ольга']) {
  for (const { status, en, ru } of states) {
    // Supply only the selected DB fields. The public preview pipeline runs without touching Postgres.
    const db = {
      collection: {
        findUnique: async () => ({ status, creator: { name: `${name} Фамилия`, photoUrl: null, language: 'ru', deletedAt: null } }),
      },
    } as unknown as PrismaClient;
    const preview = await findSosPreview(db, 'need12345');
    assert.ok(preview);
    for (const [requested, title, description] of [
      ['ru-RU', `${name} просит о содействии`, ru],
      ['en', `${name} needs assistance`, en],
    ]) {
      const lang = pickLanguage(requested, undefined, preview.language);
      const page = renderSosPreview(html, preview, { lang, url, origin: 'https://example.org' });
      assert.equal(meta(page, 'og:title'), title);
      assert.equal(meta(page, 'og:description'), description);
    }
  }
}

console.log('Public Need preview passed for three names, three states and two languages.');
