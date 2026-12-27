/**
 * The settings of a user that go into their backup, by the key of UserSetting. A new key belongs here
 * or into NOT_IN_IT (tests/backup-complete.test.ts). Each goes through the check of its own page, on
 * the way out and on the way in. Server only.
 */
import { isNearHours, parsePlace } from '@/lib/distance';
import { parseCurrencies } from '@/lib/currencies';
import { parseDepartures } from '@/lib/homeCity';
import { parseNewsRules } from '@/lib/newsRules';
import { parseLimits } from '@/lib/trips/rules';
import { openVisas, parseVisas, sealVisas } from '@/lib/trips/visaSettings';

interface Kind {
  valueType: string;
  /** What is stored, as it goes into the file. Null: it can't be read. */
  read: (stored: string) => unknown;
  /** What a file says, as it is stored. Null: nothing we take. */
  store: (said: unknown) => string | null;
}

const json = (parse: (v: unknown) => unknown): Kind => ({
  valueType: 'json',
  read: (stored) => {
    try {
      return parse(JSON.parse(stored));
    } catch {
      return null;
    }
  },
  store: (said) => {
    const value = parse(said);
    return value === null ? null : JSON.stringify(value);
  },
});

export const SETTINGS: Record<string, Kind> = {
  HOME_CITY: json(parsePlace),
  NEAR_HOURS: { ...json((v) => (isNearHours(v) ? v : null)), valueType: 'int' },
  DEPARTURE_AIRPORTS: json((v) => parseDepartures(v)?.map((d) => d.code) ?? null),
  // Telegram is a connection, which isn't in the file: who has their news there alone gets them under the bell elsewhere.
  // Where the server that reads it sends them, ./import.ts decides
  NEWS_RULES: json((v) => {
    const rules = parseNewsRules(v);
    return rules && { ...rules, bell: rules.bell || rules.telegram, telegram: false };
  }),
  TRIP_LIMITS: json(parseLimits),
  CURRENCIES: json(parseCurrencies),
  // Encrypted with the server's own secret: open in the file, or no other server could read it
  TRIP_VISAS: {
    valueType: 'string',
    read: openVisas,
    store: (said) => {
      const visas = parseVisas(said);
      return visas && sealVisas(visas);
    },
  },
  MAP_PRIVACY_GLOBAL: { ...json((v) => (typeof v === 'boolean' ? v : null)), valueType: 'bool' },
};

/** Key → why not. */
export const NOT_IN_IT: Record<string, string> = {
  SETUP: 'how far they are with the first steps on this server',
  SPOTIFY_LISTED: "an admin's word on whom this server's app at Spotify lets in",
  CALENDAR_OFFERED: 'this server has offered them its calendar',
};
