const LONG: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };

/** The short mark after a year ("2026 г.", "2026 р.") stays on the line of its year. */
function keepYearMark(text: string): string {
  return text.replace(/(\d{4})\s(\p{L}{1,2}\.)/gu, '$1\u00a0$2');
}

export function formatLongDate(value: Date | string, lang: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return keepYearMark(date.toLocaleDateString(lang, LONG));
}

/** Two days with what they share said once: "28 June – 26 July 2026". */
export function formatLongDateRange(from: Date | string, to: Date | string, lang: string): string {
  const start = new Date(from);
  const end = new Date(to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '';
  // formatRange throws when the days are in the wrong order
  if (start > end) return formatLongDate(start, lang);
  return keepYearMark(new Intl.DateTimeFormat(lang, LONG).formatRange(start, end));
}

export function formatDayMonth(value: Date | string, lang: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(lang, { day: 'numeric', month: 'long' });
}

export function relativeTime(value: Date | string, lang: string): string {
  const date = new Date(value);
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  if (diffSec < 3600) return rtf.format(-Math.max(1, Math.round(diffSec / 60)), 'minute');
  if (diffSec < 86400) return rtf.format(-Math.round(diffSec / 3600), 'hour');
  return rtf.format(-Math.round(diffSec / 86400), 'day');
}
