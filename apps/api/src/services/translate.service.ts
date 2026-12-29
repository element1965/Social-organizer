import OpenAI from 'openai';
import { createHash } from 'crypto';
import { getDb } from '@so/db';

let grok: OpenAI | null = null;
function getGrok(): OpenAI {
  if (!grok) {
    grok = new OpenAI({
      apiKey: process.env.XAI_API_KEY || 'missing',
      baseURL: 'https://api.x.ai/v1',
    });
  }
  return grok;
}

let openai: OpenAI | null = null;
function getOpenAI(): OpenAI {
  if (!openai) {
    openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY || 'missing',
    });
  }
  return openai;
}

/** The whole answer of a model, or null when it is empty or was cut at the token limit. */
function completeText(choice: OpenAI.Chat.Completions.ChatCompletion.Choice | undefined): string | null {
  if (choice?.finish_reason === 'length') return null;
  return choice?.message?.content?.trim() || null;
}

const PLACEHOLDER = /\{\w+\}/g;

const LANGUAGE_NAMES = new Intl.DisplayNames(['en'], { type: 'language' });
/** The script our own locale files use, where a language has more than one. */
const SCRIPTS: Record<string, string> = { sr: 'sr-Cyrl', zh: 'zh-Hans' };

/** The English name of a language for a prompt: a model reads the bare code "uk" as British English. */
export function languageName(code: string): string {
  try {
    return LANGUAGE_NAMES.of(SCRIPTS[code] ?? code) ?? code;
  } catch {
    return code;
  }
}

async function callLLM(systemPrompt: string, userPrompt: string): Promise<string> {
  const messages: { role: 'system' | 'user'; content: string }[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  try {
    const res = await getGrok().chat.completions.create({
      model: 'grok-3-mini',
      max_tokens: 2000,
      messages,
    });
    const text = completeText(res.choices[0]);
    if (text) return text;
  } catch (err) {
    console.error('[Translate] Grok failed, falling back to OpenAI:', err);
  }

  const res = await getOpenAI().chat.completions.create({
    model: 'gpt-4o-mini',
    max_tokens: 2000,
    messages,
  });
  const text = completeText(res.choices[0]);
  // Callers fall back to the original text; an empty or cut-off one must never be kept as a translation
  if (!text) throw new Error('The translation is empty or cut off');
  return text;
}

export async function translateText(text: string, fromLang: string, toLang: string): Promise<string> {
  const systemPrompt = `You are a professional translator. Translate from ${languageName(fromLang)} to ${languageName(toLang)}. Only return the translation, nothing else.`;
  return callLLM(systemPrompt, text);
}

export async function translateFaqItem(
  question: string,
  answer: string,
  fromLang: string,
  toLang: string,
): Promise<{ question: string; answer: string }> {
  const systemPrompt = `You are a professional translator. Translate from ${languageName(fromLang)} to ${languageName(toLang)}. Return ONLY a JSON object with "question" and "answer" fields. No markdown, no explanation.`;
  const userPrompt = JSON.stringify({ question, answer });

  const result = await callLLM(systemPrompt, userPrompt);
  try {
    const cleaned = result.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    // Fallback: translate separately
    const q = await translateText(question, fromLang, toLang);
    const a = await translateText(answer, fromLang, toLang);
    return { question: q, answer: a };
  }
}

export async function translateBroadcastMessage(text: string, toLang: string): Promise<string> {
  const systemPrompt = `You are a professional translator. Translate the following message to ${languageName(toLang)}. Only return the translation, nothing else. Preserve any HTML tags and any {placeholder} in curly braces exactly as written.`;
  const translated = await callLLM(systemPrompt, text);
  const lost = text.match(PLACEHOLDER)?.find((name) => !translated.includes(name));
  if (lost) throw new Error(`The translation lost ${lost}`);
  return translated;
}

/** Part of the cache key. Raise it when the prompt changes, so translations made with the old one are not reused. */
const CACHE_VERSION = 'v2';

/**
 * Translate with persistent DB cache.
 * Checks translation_cache table first; only calls LLM on cache miss.
 * Returns original text for Russian (base language).
 */
export async function translateWithCache(text: string, toLang: string): Promise<string> {
  if (toLang === 'ru') return text;

  const sourceHash = createHash('md5').update(`${CACHE_VERSION}:${text}`).digest('hex');
  const db = getDb();

  // Check DB cache
  const cached = await db.translationCache.findUnique({
    where: { sourceHash_language: { sourceHash, language: toLang } },
  });
  if (cached?.translated) return cached.translated;

  // Cache miss — call LLM
  const translated = await translateBroadcastMessage(text, toLang);

  // Persist to DB (fire-and-forget upsert to avoid race conditions)
  await db.translationCache.upsert({
    where: { sourceHash_language: { sourceHash, language: toLang } },
    create: { sourceHash, language: toLang, translated },
    update: { translated },
  }).catch((err) => {
    console.error('[TranslationCache] Failed to save:', err);
  });

  return translated;
}
