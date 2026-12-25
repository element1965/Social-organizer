import assert from 'node:assert/strict';
import { test } from 'node:test';
import i18next from 'i18next';
import { englishFallback } from '../src/lib/englishFallback.ts';

const LOCALES = {
  en: { hello: 'Hello', onlyEnglish: 'Only here', people_one: '{{count}} person', people_other: '{{count}} people' },
  ru: { hello: 'Привет' },
  de: { hello: 'Hallo' },
};

/** An instance set up like lib/i18n.ts for a visitor who reads `lng`; `reads` records what was downloaded. */
async function start(lng, broken = []) {
  const reads = [];
  const i18n = i18next.createInstance();
  await i18n
    .use({
      type: 'backend',
      init() {},
      read(language, _ns, done) {
        reads.push(language);
        if (broken.includes(language)) done(new Error('no file'), null);
        else done(null, LOCALES[language]);
      },
    })
    .init({ lng, fallbackLng: lng === 'en' ? 'en' : false, supportedLngs: ['en', 'ru', 'de'], load: 'languageOnly' });
  return { i18n, reads };
}

test('only the visitor language is downloaded at the start', async () => {
  const { i18n, reads } = await start('ru');
  assert.deepEqual(reads, ['ru']);
  assert.equal(i18n.t('hello'), 'Привет');
  assert.equal(i18n.t('onlyEnglish'), 'onlyEnglish');
});

test('English fills a missing text once it is loaded, also after a language change', async () => {
  const { i18n, reads } = await start('ru');
  let loads = 0;
  const ensure = englishFallback(i18n, async () => { loads += 1; return { default: LOCALES.en }; });
  await Promise.all([ensure(), ensure()]);
  assert.equal(loads, 1);
  assert.equal(i18n.t('hello'), 'Привет');
  assert.equal(i18n.t('onlyEnglish'), 'Only here');
  assert.equal(i18n.t('people', { count: 2 }), '2 people');
  assert.equal(i18n.getFixedT('en')('hello'), 'Hello');
  await i18n.changeLanguage('de');
  assert.equal(i18n.t('hello'), 'Hallo');
  assert.equal(i18n.t('onlyEnglish'), 'Only here');
  assert.deepEqual(reads, ['ru', 'de']);
});

test('English picked before the fallback came is complete and is not loaded twice', async () => {
  const { i18n, reads } = await start('ru');
  await i18n.changeLanguage('en');
  assert.equal(i18n.t('hello'), 'Hello');
  assert.equal(i18n.t('onlyEnglish'), 'Only here');
  let loads = 0;
  await englishFallback(i18n, async () => { loads += 1; return { default: LOCALES.en }; })();
  assert.equal(loads, 0);
  assert.deepEqual(reads, ['ru', 'en']);
});

test('a language whose file is missing shows English and says so', async () => {
  const { i18n } = await start('ru', ['ru']);
  assert.equal(i18n.hasResourceBundle('ru', 'translation'), false);
  await englishFallback(i18n, async () => ({ default: LOCALES.en }))();
  await i18n.changeLanguage(i18n.language);
  assert.equal(i18n.t('hello'), 'Hello');
  assert.equal(i18n.resolvedLanguage, 'en');
});

test('a failed load is tried again', async () => {
  const { i18n } = await start('ru');
  let loads = 0;
  const ensure = englishFallback(i18n, async () => {
    loads += 1;
    if (loads === 1) throw new Error('offline');
    return { default: LOCALES.en };
  });
  await assert.rejects(ensure());
  await ensure();
  assert.equal(i18n.t('onlyEnglish'), 'Only here');
});
