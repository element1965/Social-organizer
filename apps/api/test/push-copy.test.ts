import { describe, expect, it } from 'vitest';
import { localizedPush, pushDate } from '../src/services/push-copy.js';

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
});
