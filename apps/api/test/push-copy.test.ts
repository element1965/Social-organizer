import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@so/i18n';
import { localizedPush, pushDate, pushLanguage } from '../src/services/push-copy.js';

describe('push copy in the recipient language', () => {
  it('fills placeholders from the recipient locale', () => {
    expect(localizedPush('ru', 'reviewOpened', 'https://app.test/x', { name: 'Анна' })).toEqual({
      title: 'Жалобы на потребность',
      body: 'Анна — автор потребности, на которую поступили жалобы. Вы что-то знаете?',
      url: 'https://app.test/x',
    });
  });

  it('reads English for an unknown language and keeps a placeholder without a value', () => {
    const push = localizedPush('xx', 'inactivityWarning', 'https://app.test');
    expect(push.title).toBe('Your Social Organizer profile will be deleted');
    expect(push.body).toContain('{{date}}');
  });

  it('formats the date in the recipient language', () => {
    const date = new Date(Date.UTC(2028, 11, 16));
    const body = localizedPush('de', 'inactivityWarning', 'https://app.test', { date: pushDate('de', date) }).body;
    expect(body).toContain('16. Dezember 2028');
    expect(body).not.toContain('{{');
  });

  it('falls back to the base of a legacy code before English', () => {
    expect(pushLanguage('ru-RU')).toBe('ru');
    expect(pushLanguage('fil')).toBe('en');
    expect(pushLanguage('fil-PH')).toBe('en');
    expect(pushLanguage('PT_br')).toBe('pt');
    expect(pushLanguage(' de ')).toBe('de');
    expect(pushLanguage('xx-YY')).toBe('en');
    expect(pushLanguage(null)).toBe('en');
    expect(localizedPush('ru-RU', 'reviewOpened', 'https://app.test/x', { name: 'Анна' }).title).toBe('Жалобы на потребность');
  });

  it('writes a Serbian date with the genitive month and no doubled punctuation', () => {
    const date = new Date(Date.UTC(2028, 11, 16));
    expect(pushDate('sr', date)).toBe('16. децембра 2028');
    expect(pushDate('sr', new Date(Date.UTC(2027, 0, 1)))).toBe('1. јануара 2027');
    const body = localizedPush('sr', 'inactivityWarning', 'https://app.test', { date: pushDate('sr', date) }).body;
    expect(body).toContain('обрисан 16. децембра 2028, јер');
    expect(body).not.toContain('.,');
  });

  it('keeps the plain Intl date in every other language', () => {
    const date = new Date(Date.UTC(2028, 11, 16));
    for (const lang of SUPPORTED_LANGUAGES.filter((code) => code !== 'sr')) {
      expect(pushDate(lang, date)).toBe(
        date.toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
      );
    }
  });
});
