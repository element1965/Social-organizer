import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LANGUAGES } from '@so/i18n';

const { create, findUnique, upsert } = vi.hoisted(() => ({ create: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() }));
vi.mock('openai', () => ({ default: class { chat = { completions: { create } }; } }));
vi.mock('@so/db', () => ({ getDb: () => ({ translationCache: { findUnique, upsert } }) }));

import { languageName, translateBroadcastMessage, translateFaqItem, translateText, translateWithCache } from '../src/services/translate.service.js';

const answer = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const prompt = () => create.mock.calls[0]![0].messages[0].content as string;

describe('the language a translation asks the model for', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue(answer('Відкрити'));
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({});
  });

  it('has an English name for every language of the app', () => {
    for (const code of SUPPORTED_LANGUAGES) expect(languageName(code)).toMatch(/^[A-Z][a-z]+/);
    expect(['uk', 'be', 'no', 'sr', 'zh'].map(languageName))
      .toEqual(['Ukrainian', 'Belarusian', 'Norwegian', 'Serbian (Cyrillic)', 'Simplified Chinese']);
    expect(languageName('not a code')).toBe('not a code');
  });

  it('names the language in every prompt', async () => {
    await translateBroadcastMessage('Открыть', 'uk');
    expect(prompt()).toContain('to Ukrainian.');
    create.mockClear();
    await translateText('Открыть', 'ru', 'be');
    expect(prompt()).toContain('from Russian to Belarusian.');
    create.mockClear();
    create.mockResolvedValue(answer('{"question":"q","answer":"a"}'));
    await translateFaqItem('q', 'a', 'ru', 'uk');
    expect(prompt()).toContain('from Russian to Ukrainian.');
  });

  it('does not reuse translations cached under the old prompt', async () => {
    await translateWithCache('Открыть', 'uk');
    const { sourceHash, language } = findUnique.mock.calls[0]![0].where.sourceHash_language;
    expect(language).toBe('uk');
    expect(sourceHash).not.toBe(createHash('md5').update('Открыть').digest('hex'));
    expect(upsert.mock.calls[0]![0].create).toMatchObject({ sourceHash, language: 'uk', translated: 'Відкрити' });
  });
});
