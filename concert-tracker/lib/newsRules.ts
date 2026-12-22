/**
 * Which new concerts a user is told about (#9). The concerts page shows everything that
 * could interest them; a message is for what matters most. A favorite artist (#15) always
 * does, the user decides about the others. Pure functions, no React, no database.
 */
import { NO_FLIGHT_KM } from '@/lib/distance';

export const OTHERS = ['all', 'some', 'none'] as const;

export interface NewsRules {
  /** A message in the app, under the bell. */
  bell: boolean;
  /** The same message in Telegram; only true while a chat is connected (lib/telegramChat.ts). */
  telegram: boolean;
  /** Followed artists who are no favorites: all of them, some (`countries` or `km`, either is enough), or none. */
  others: (typeof OTHERS)[number];
  /** Country codes, lower case. */
  countries: string[];
  /** At most this far from the home city; null: distance doesn't count. */
  km: number | null;
}

export const KM_OPTIONS = [NO_FLIGHT_KM, 300, 500, 1000, 1500, 2000, 3000, 5000];
export const DEFAULT_NEWS_RULES: NewsRules = { bell: true, telegram: false, others: 'all', countries: [], km: null };

/** Rules as sent by the browser or stored (before there was Telegram: without it); null when they are none. */
export function parseNewsRules(v: unknown): NewsRules | null {
  if (!v || typeof v !== 'object') return null;
  const { bell, telegram = false, others, countries, km } = v as Record<keyof NewsRules, unknown>;
  if (typeof bell !== 'boolean' || typeof telegram !== 'boolean' || !OTHERS.includes(others as NewsRules['others'])) return null;
  if (!Array.isArray(countries) || countries.length > 300 || !countries.every((c) => typeof c === 'string' && /^[a-z]{2}$/.test(c))) return null;
  if (km !== null && !KM_OPTIONS.includes(km as number)) return null;
  return { bell, telegram, others: others as NewsRules['others'], countries: Array.from(new Set(countries as string[])), km: km as number | null };
}

/**
 * The rules as they count today. A country the user has turned off and a distance from a
 * home city they removed stay stored, for when these come back, but say nothing now.
 * `countries`: the user's own; null when they chose none and see them all.
 */
export function activeRules(rules: NewsRules, now: { countries: string[] | null; hasHome: boolean }): NewsRules {
  return { ...rules, countries: rules.countries.filter((c) => now.countries?.includes(c) ?? true), km: now.hasHome ? rules.km : null };
}

/** "Some" with no country and no distance chosen: only the favorites are left. */
export const onlyFavorites = (rules: NewsRules): boolean =>
  rules.others === 'none' || (rules.others === 'some' && rules.countries.length === 0 && rules.km === null);

export interface RuledConcert {
  countryObj?: { code: string } | null;
  distanceKm: number | null;
  cityMapping?: { coordsCheckedAt?: number | null } | null;
  artists?: { artist: { favorite?: boolean } }[];
}

export const hasFavorite = (c: Pick<RuledConcert, 'artists'>): boolean => (c.artists ?? []).some((a) => a.artist.favorite);

/** `rules`: from activeRules(). */
export function fitsRules(c: RuledConcert, rules: NewsRules): boolean {
  if (rules.others === 'all' || hasFavorite(c)) return true;
  if (onlyFavorites(rules)) return false;
  if (rules.countries.includes(c.countryObj?.code.toLowerCase() ?? '')) return true;
  if (rules.km === null) return false;
  // A new city whose coordinates nobody has looked up yet: one message too many is better than one lost.
  if (c.distanceKm === null) return c.cityMapping?.coordsCheckedAt == null;
  return c.distanceKm <= rules.km;
}
