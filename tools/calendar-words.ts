/**
 * Make concert-tracker/lib/pageCheck/calendarWords.json anew: the names of the months and of the days of
 * the week in the languages pages about concerts are written in (#347), in Latin letters as fold() makes them.
 *
 *     cd concert-tracker && npx tsx ../tools/calendar-words.ts
 *
 * They come from Node itself (Unicode CLDR). They are kept in a file because the Node in our image knows
 * only English: asked there, it would answer every language in English.
 */
import { writeFileSync } from 'fs';
import { fold } from '../concert-tracker/lib/sameShow';

const LANGUAGES = ['en', 'en-GB', 'de', 'de-AT', 'fr', 'es', 'it', 'pt', 'ca', 'nl', 'da', 'sv', 'nb', 'fi', 'is', 'et', 'lv', 'lt', 'pl', 'cs', 'sk', 'sl',
  'hr', 'sr', 'sr-Latn', 'bs', 'mk', 'bg', 'ro', 'hu', 'sq', 'el', 'tr', 'az', 'ru', 'uk', 'be', 'kk', 'ka', 'hy'];
/** What people write and CLDR doesn't know. */
const MORE_MONTHS: [string, number][] = [['mrz', 3], ['maerz', 3], ['sept', 9], ['jänner', 1], ['juill', 7], ['mrt', 3]];
/** Words that are a short month elsewhere: "sold out 12", "set 9", "12 San Francisco". */
const NOT_MONTHS = new Set(['out', 'set', 'san']);
/** And small words that are a short day of the week elsewhere: "from 30 July to 1 August", "on 12 March", Polish "do 12.03.". */
const NOT_WEEKDAYS = new Set(['on', 'to', 'do']);

const months = new Map<string, Set<number>>();
const weekdays = new Map<string, Set<number>>();
const add = (to: Map<string, Set<number>>, name: string, n: number, shortest: number) => {
  for (const word of fold(name).match(/\p{L}+/gu) ?? []) if (word.length >= shortest) to.set(word, (to.get(word) ?? new Set()).add(n));
};
const part = (language: string, options: Intl.DateTimeFormatOptions, type: string, at: Date) =>
  new Intl.DateTimeFormat(language, { ...options, timeZone: 'UTC' }).formatToParts(at).find((p) => p.type === type)?.value ?? '';

for (const language of LANGUAGES) {
  if (!Intl.DateTimeFormat.supportedLocalesOf(language).length) throw new Error(`this Node doesn't know ${language}`);
  for (const style of ['long', 'short'] as const) {
    for (let m = 1; m <= 12; m++) {
      const at = new Date(Date.UTC(2027, m - 1, 12));
      // alone, and beside a day: "март" and "12 марта"
      for (const name of [part(language, { month: style }, 'month', at), part(language, { month: style, day: 'numeric' }, 'month', at)]) if (/\p{L}/u.test(name)) add(months, name, m, 3);
    }
    for (let d = 0; d < 7; d++) add(weekdays, part(language, { weekday: style }, 'weekday', new Date(Date.UTC(2027, 0, 3 + d))), d, 2); // 3 January 2027 is a Sunday
  }
}
for (const [name, m] of MORE_MONTHS) add(months, name, m, 3);
for (const word of NOT_MONTHS) months.delete(word);
for (const word of NOT_WEEKDAYS) weekdays.delete(word);

const lines = (of: Map<string, Set<number>>) => [...of].sort(([a], [b]) => (a < b ? -1 : 1)).map(([word, n]) => `    ${JSON.stringify(word)}: [${[...n].sort((a, b) => a - b).join(', ')}]`).join(',\n');
writeFileSync(`${__dirname}/../concert-tracker/lib/pageCheck/calendarWords.json`, `{\n  "months": {\n${lines(months)}\n  },\n  "weekdays": {\n${lines(weekdays)}\n  }\n}\n`);
console.log(`${months.size} names of months, ${weekdays.size} of days of the week`);
