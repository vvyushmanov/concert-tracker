/** What an admin sets of the concert search (#344): rows of Setting, on the page of the global settings. Server only. */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { DOLLAR } from './engine';

export const SEARCH_KEY = 'CONCERT_SEARCH_KEY';
/** Its row is also the lock of the budget (budget.ts), so it is there from the start (prisma/seed.ts). */
export const SEARCH_MODE = 'CONCERT_SEARCH';
const MONTH_USD = 'CONCERT_SEARCH_MONTH_USD';
const PER_DAY = 'CONCERT_SEARCH_PER_DAY';
const NEW_PER_USER = 'CONCERT_SEARCH_NEW_PER_USER';
const AT_ONCE = 'CONCERT_SEARCH_AT_ONCE';
const AT_ONCE_NEW_USER = 'CONCERT_SEARCH_AT_ONCE_NEW_USER';
export const SEARCH_KEYS = [SEARCH_KEY, SEARCH_MODE, MONTH_USD, PER_DAY, NEW_PER_USER, AT_ONCE, AT_ONCE_NEW_USER];

/** `keep`: it asks and checks, and what it finds is only counted. `store`: it becomes concerts. */
export const MODES = ['off', 'keep', 'store'] as const;
export type Mode = (typeof MODES)[number];

export interface SearchSettings {
  key: string | null;
  mode: Mode;
  /** In a calendar month (UTC), in millionths of a dollar. */
  month: number;
  /** Questions in a day (UTC), by hand and by the schedule; those at once aside. */
  perDay: number;
  /** Of one user in one run: artists asked about for the first time whom nobody else follows. A list of 500 mustn't take everybody's month. */
  newPerUser: number;
  /** Questions at once in 24 hours that one user's follows and countries bring (#350). */
  atOnce: number;
  /** The same for a new user, but once: they come with their whole list. */
  atOnceNewUser: number;
}

/** Who has just followed somebody waits for concerts, not for numbers: with `keep` nobody would see anything of a question at once (#350). */
export const isOnAtOnce = ({ key, mode }: SearchSettings): boolean => key !== null && mode === 'store';

const DEFAULTS = { [MONTH_USD]: 20, [PER_DAY]: 60, [NEW_PER_USER]: 40, [AT_ONCE]: 10, [AT_ONCE_NEW_USER]: 100 };
/** More is a slip of the finger. */
const MOST = { [MONTH_USD]: 500, [PER_DAY]: 1000, [NEW_PER_USER]: 1000, [AT_ONCE]: 1000, [AT_ONCE_NEW_USER]: 1000 };

export async function searchSettings(db: Prisma.TransactionClient = prisma): Promise<SearchSettings> {
  const rows = await db.setting.findMany({ where: { key: { in: SEARCH_KEYS } }, select: { key: true, value: true } });
  const value = (key: string) => rows.find((r) => r.key === key)?.value.trim() || null;
  const number = (key: keyof typeof DEFAULTS) => {
    const n = Number(value(key) ?? DEFAULTS[key]);
    return n >= 0 && n <= MOST[key] ? n : DEFAULTS[key];
  };
  const mode = value(SEARCH_MODE)?.toLowerCase();
  return {
    key: value(SEARCH_KEY),
    mode: MODES.find((m) => m === mode) ?? 'off',
    month: Math.round(number(MONTH_USD) * DOLLAR),
    perDay: Math.floor(number(PER_DAY)),
    newPerUser: Math.floor(number(NEW_PER_USER)),
    atOnce: Math.floor(number(AT_ONCE)),
    atOnceNewUser: Math.floor(number(AT_ONCE_NEW_USER)),
  };
}

/** Why a value can't be stored, or null. Empty: the default. */
export function searchProblem(key: string, value: string): string | null {
  const text = value.trim();
  if (!text || !SEARCH_KEYS.includes(key) || key === SEARCH_KEY) return null;
  if (key === SEARCH_MODE) return MODES.some((m) => m === text.toLowerCase()) ? null : `CONCERT SEARCH is one of ${MODES.join(', ')}`;
  const most = MOST[key as keyof typeof MOST];
  const n = Number(text);
  return n >= 0 && n <= most && (key === MONTH_USD || Number.isInteger(n)) ? null : `${key.replaceAll('_', ' ')} is a number from 0 to ${most}`;
}
