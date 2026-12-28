import type { SupportedLanguage } from '@so/i18n/languages';

/**
 * Which languages people around here use most, for the top of the language picker. The place comes from the
 * device's time zone: it needs no permission, no request and no IP lookup, works offline and is not fooled by a
 * VPN. Only languages the app has are listed, the most used first; English and Ukrainian are added by the picker itself.
 */
const ZONES: Record<string, string> = {
  // Europe
  'uk ru': 'Europe/Kyiv Europe/Kiev Europe/Uzhgorod Europe/Zaporozhye Europe/Simferopol',
  'ru be': 'Europe/Minsk',
  ru: 'Europe/Moscow Europe/Kaliningrad Europe/Samara Europe/Volgograd Europe/Saratov Europe/Astrakhan Europe/Ulyanovsk Europe/Kirov'
    + ' Asia/Yekaterinburg Asia/Omsk Asia/Novosibirsk Asia/Barnaul Asia/Tomsk Asia/Novokuznetsk Asia/Krasnoyarsk Asia/Irkutsk Asia/Chita'
    + ' Asia/Yakutsk Asia/Khandyga Asia/Vladivostok Asia/Ust-Nera Asia/Magadan Asia/Sakhalin Asia/Srednekolymsk Asia/Kamchatka Asia/Anadyr'
    + ' Asia/Almaty Asia/Qyzylorda Asia/Qostanay Asia/Aqtobe Asia/Aqtau Asia/Atyrau Asia/Oral Asia/Tashkent Asia/Samarkand Asia/Bishkek'
    + ' Asia/Dushanbe Asia/Ashgabat Asia/Yerevan Asia/Tbilisi Europe/Riga Europe/Tallinn',
  'ru pl': 'Europe/Vilnius',
  'tr ru': 'Asia/Baku',
  'ro ru uk': 'Europe/Chisinau Europe/Tiraspol',
  ro: 'Europe/Bucharest',
  'pl uk': 'Europe/Warsaw',
  'cs uk': 'Europe/Prague',
  'cs de': 'Europe/Bratislava',
  'de tr ar': 'Europe/Berlin Europe/Busingen',
  'de tr sr': 'Europe/Vienna',
  'de fr it': 'Europe/Zurich',
  'de it': 'Europe/Vaduz',
  'fr de pt': 'Europe/Luxembourg',
  'fr ar': 'Europe/Paris Africa/Tunis Africa/Djibouti Africa/Ndjamena',
  'fr it': 'Europe/Monaco',
  'nl fr de': 'Europe/Brussels',
  'nl tr ar': 'Europe/Amsterdam',
  it: 'Europe/Rome Europe/Vatican Europe/San_Marino Europe/Malta Europe/Tirane',
  es: 'Europe/Madrid Atlantic/Canary Africa/Ceuta Europe/Gibraltar Africa/Malabo',
  'es fr pt': 'Europe/Andorra',
  pt: 'Europe/Lisbon Atlantic/Madeira Atlantic/Azores Atlantic/Cape_Verde Africa/Bissau Africa/Luanda Africa/Maputo Africa/Sao_Tome Asia/Dili',
  'sv fi': 'Europe/Mariehamn',
  'sv ar': 'Europe/Stockholm',
  'fi sv ru': 'Europe/Helsinki',
  da: 'Europe/Copenhagen Atlantic/Faroe Atlantic/Faeroe Atlantic/Reykjavik America/Nuuk America/Godthab',
  no: 'Europe/Oslo Arctic/Longyearbyen Atlantic/Jan_Mayen',
  sr: 'Europe/Belgrade Europe/Podgorica Europe/Sarajevo Europe/Zagreb Europe/Skopje',
  'it de sr': 'Europe/Ljubljana',
  'tr ru de': 'Europe/Sofia',
  'de ro': 'Europe/Budapest',
  'pl ro': 'Europe/London Europe/Dublin Europe/Belfast Europe/Jersey Europe/Guernsey Europe/Isle_of_Man',
  'tr ar ru': 'Europe/Istanbul Asia/Istanbul Asia/Nicosia Asia/Famagusta',
  // Middle East and Africa
  'he ar ru': 'Asia/Jerusalem Asia/Tel_Aviv',
  ar: 'Asia/Gaza Asia/Hebron Asia/Amman Asia/Damascus Asia/Baghdad Asia/Riyadh Asia/Aden Asia/Kuwait Africa/Cairo Africa/Tripoli'
    + ' Africa/Khartoum Africa/Mogadishu',
  'ar hi': 'Asia/Dubai Asia/Qatar Asia/Bahrain Asia/Muscat',
  'ar fr': 'Asia/Beirut Africa/Casablanca Africa/El_Aaiun Africa/Algiers Africa/Nouakchott',
  fr: 'Africa/Abidjan Africa/Dakar Africa/Bamako Africa/Conakry Africa/Ouagadougou Africa/Lome Africa/Porto-Novo Africa/Niamey'
    + ' Africa/Libreville Africa/Brazzaville Africa/Kinshasa Africa/Lubumbashi Africa/Bangui Africa/Douala Africa/Kigali Africa/Bujumbura'
    + ' Indian/Antananarivo Indian/Comoro Indian/Mayotte Indian/Reunion Indian/Mauritius Pacific/Noumea Pacific/Tahiti Pacific/Marquesas'
    + ' Pacific/Gambier Pacific/Wallis Pacific/Efate America/Port-au-Prince America/Martinique America/Guadeloupe America/Cayenne'
    + ' America/St_Barthelemy America/Marigot America/Miquelon',
  // Asia and Oceania
  hi: 'Asia/Kolkata Asia/Calcutta Asia/Kathmandu Asia/Katmandu Pacific/Fiji',
  zh: 'Asia/Shanghai Asia/Chongqing Asia/Harbin Asia/Urumqi Asia/Hong_Kong Asia/Taipei Asia/Singapore Asia/Kuala_Lumpur Asia/Kuching'
    + ' Australia/Sydney Australia/Melbourne Australia/Brisbane Australia/Hobart Australia/Canberra Australia/Adelaide Australia/Darwin'
    + ' Australia/Perth Pacific/Auckland',
  'zh pt': 'Asia/Macau',
  ja: 'Asia/Tokyo',
  ko: 'Asia/Seoul Asia/Pyongyang',
  th: 'Asia/Bangkok',
  'th vi': 'Asia/Vientiane',
  vi: 'Asia/Ho_Chi_Minh Asia/Saigon',
  'vi zh': 'Asia/Phnom_Penh',
  id: 'Asia/Jakarta Asia/Pontianak Asia/Makassar Asia/Jayapura',
  // America: Spanish everywhere south of the United States unless a line here says otherwise
  'es zh vi': 'America/New_York America/Detroit America/Chicago America/Denver America/Boise America/Phoenix America/Los_Angeles'
    + ' America/Anchorage Pacific/Honolulu America/Indianapolis America/Louisville',
  'fr zh': 'America/Toronto America/Montreal America/Vancouver America/Edmonton America/Winnipeg America/Regina America/Halifax'
    + ' America/Moncton America/St_Johns',
  'pt es': 'America/Sao_Paulo America/Bahia America/Fortaleza America/Recife America/Maceio America/Belem America/Araguaina'
    + ' America/Manaus America/Cuiaba America/Campo_Grande America/Porto_Velho America/Boa_Vista America/Rio_Branco America/Noronha'
    + ' America/Santarem America/Eirunepe',
  nl: 'America/Paramaribo America/Curacao America/Aruba America/Kralendijk America/Lower_Princes',
};

const byZone = new Map(
  Object.entries(ZONES).flatMap(([languages, zones]) => zones.split(' ').map((zone) => [zone, languages] as const)),
);

export function regionLanguages(timeZone: string | undefined): SupportedLanguage[] {
  if (!timeZone) return [];
  const found = byZone.get(timeZone)
    ?? (/^America\/(Indiana|Kentucky|North_Dakota)\//.test(timeZone) ? 'es zh vi' : timeZone.startsWith('America/') ? 'es' : '');
  return (found ? found.split(' ') : []) as SupportedLanguage[];
}

/** Codes a browser sends for languages we keep under another one: Norwegian Bokmål and Nynorsk, old Hebrew and Indonesian. */
const ALIASES: Record<string, SupportedLanguage> = { nb: 'no', nn: 'no', iw: 'he', in: 'id' };

/** The language part of a browser tag in the app's codes ("nb-NO" → "no"). */
export function languageOfTag(tag: string): string {
  const short = tag.toLowerCase().split(/[-_]/)[0] ?? '';
  return ALIASES[short] ?? short;
}

/**
 * The picker's order: on top the current language, the device's own, the region's, English and Ukrainian
 * (the project comes from Ukraine), then all the others by their own names. Nothing is listed twice.
 */
export function orderLanguages(
  names: Record<SupportedLanguage, string>,
  current: SupportedLanguage,
  deviceTags: readonly string[],
  timeZone: string | undefined,
): { near: SupportedLanguage[]; rest: SupportedLanguage[] } {
  const all = Object.keys(names) as SupportedLanguage[];
  const device = deviceTags.map(languageOfTag).filter((code): code is SupportedLanguage => code in names);
  const near = [...new Set<SupportedLanguage>([current, ...device, ...regionLanguages(timeZone), 'en', 'uk'])];
  const rest = all.filter((code) => !near.includes(code)).sort((a, b) => names[a].localeCompare(names[b], 'en'));
  return { near, rest };
}
