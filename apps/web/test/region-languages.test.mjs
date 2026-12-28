import assert from 'node:assert/strict';
import test from 'node:test';
import { languageNames } from '@so/i18n/languages';
import { languageOfTag, orderLanguages, regionLanguages } from '../src/lib/regionLanguages.ts';

test('the region puts its own languages first', () => {
  const kyiv = orderLanguages(languageNames, 'ru', ['ru-RU', 'en-US'], 'Europe/Kyiv');
  assert.deepEqual(kyiv.near, ['ru', 'en', 'uk']);
  assert.deepEqual(orderLanguages(languageNames, 'en', ['en-US'], 'Europe/Zurich').near, ['en', 'de', 'fr', 'it', 'uk']);
  assert.deepEqual(orderLanguages(languageNames, 'en', ['sw-KE'], 'Africa/Nairobi').near, ['en', 'uk']);
});

test('every language is listed exactly once, whatever the place', () => {
  for (const zone of [undefined, 'Etc/UTC', 'Asia/Jerusalem', 'America/Bogota', ...Intl.supportedValuesOf('timeZone')]) {
    const { near, rest } = orderLanguages(languageNames, 'sr', ['he', 'zz'], zone);
    assert.deepEqual([...near, ...rest].sort(), Object.keys(languageNames).sort(), String(zone));
    for (const code of regionLanguages(zone)) assert.ok(code in languageNames, `${zone}: ${code}`);
  }
});

test('browser codes for the same language are understood', () => {
  assert.equal(languageOfTag('nb-NO'), 'no');
  assert.equal(languageOfTag('iw'), 'he');
  assert.equal(languageOfTag('pt-BR'), 'pt');
});
