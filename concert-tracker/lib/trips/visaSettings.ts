/**
 * The user's passport and what they say themselves about visas (#219), in UserSetting. Nobody else
 * gets to see it: it is stored encrypted, no page or route of an admin or a friend reads it, and it
 * goes into no address and no log. Server only.
 */
import { homeCountry } from '@/lib/closer';
import { DAY_SECONDS } from '@/lib/concertDates';
import { resolveCountry } from '@/lib/countryNames';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { open, seal } from '@/lib/secretBox';
import { PASSPORTS, passportRules } from './entryRules';
import { entries, isSchengen, MAX_WEEKS, SAYS, SCHENGEN, type Entry, type Own, type OwnRules, type Say } from './visas';

const KEY = 'TRIP_VISAS';
const PURPOSE = 'trip visas';

export interface VisaSettings {
  /** "de". */
  passport: string;
  own: OwnRules;
}

/** What they say of one country; null when that is nothing we take, undefined when it says no more than the rules. */
function parseOwn(v: unknown): Own | null | undefined {
  const { say, until = null, weeks = null } = (v ?? {}) as Record<keyof Own, unknown>;
  if (!SAYS.includes(say as Say)) return null;
  if (say === 'have' ? !Number.isInteger(until) || (until as number) < 0 || (until as number) >= 2 ** 31 || (until as number) % DAY_SECONDS !== 0 : until !== null) return null;
  if (weeks !== null && !(Number.isInteger(weeks) && (weeks as number) >= 0 && (weeks as number) <= MAX_WEEKS)) return null;
  return say === 'rules' && weeks === null ? undefined : ({ say, until, weeks } as Own);
}

/** As sent by the browser or stored; null when it is nothing we take. */
export function parseVisas(v: unknown): VisaSettings | null {
  const { passport, own } = (v ?? {}) as Record<string, unknown>;
  if (typeof passport !== 'string' || !PASSPORTS.has(passport) || !own || typeof own !== 'object' || Array.isArray(own)) return null;
  const parsed: OwnRules = {};
  for (const [area, said] of Object.entries(own)) {
    const one = parseOwn(said);
    if (one === null || (area !== SCHENGEN && !isCountry(area))) return null;
    if (one) parsed[area] = one;
  }
  return { passport, own: parsed };
}

/** As they are stored. */
export const sealVisas = (visas: VisaSettings): string => seal(JSON.stringify(visas), PURPOSE);
/** Null: they can't be read any more (secretBox.ts). */
export function openVisas(stored: string): VisaSettings | null {
  const text = open(stored, PURPOSE);
  return text === null ? null : parseVisas(JSON.parse(text));
}

/** Null: they have set no passport. 'lost': they have, but it can't be read any more. */
export async function getVisas(userId: number): Promise<VisaSettings | 'lost' | null> {
  const row = await prisma.userSetting.findUnique({ where: { userId_key: { userId, key: KEY } } });
  return row && (openVisas(row.value) ?? 'lost');
}

export async function setVisas(userId: number, visas: VisaSettings): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const value = sealVisas(visas);
  await retryWrite(() => prisma.userSetting.upsert({
    where: { userId_key: { userId, key: KEY } },
    update: { value, updatedAt: now },
    create: { userId, key: KEY, value, valueType: 'string', createdAt: now, updatedAt: now },
  }));
}

export async function deleteVisas(userId: number): Promise<void> {
  await retryWrite(() => prisma.userSetting.deleteMany({ where: { userId, key: KEY } }));
}

/** It has no code of ISO's; the rules and the airports have it as this. */
const KOSOVO = 'xk';
const isCountry = (code: string): boolean => code === KOSOVO || resolveCountry(code)?.code === code;
const countryName = (code: string): string => (code === KOSOVO ? 'Kosovo' : resolveCountry(code)?.name ?? code.toUpperCase());

export interface PassportInfo {
  /** "Germany". */
  name: string;
  /** The rules for it are from there, as it was on that day. */
  article: string;
  asOf: number;
}

interface Facts {
  passport: PassportInfo;
  /** The countries there are rules for. */
  codes: string[];
  /** `alone`: also when it is one with the other Schengen countries. */
  entryFor: (code: string, alone?: boolean) => Entry;
}

async function factsOf(userId: number, settings: VisaSettings): Promise<Facts | null> {
  const [found, { home }] = await Promise.all([passportRules(settings.passport), getHome(userId)]);
  if (!found) return null;
  const entry = entries(settings.passport, found.rules, settings.own, home && homeCountry(home));
  return {
    passport: { name: countryName(settings.passport), article: found.article, asOf: found.asOf },
    codes: Object.keys(found.rules).filter(isCountry),
    entryFor: (code, alone) => entry(code, countryName(code), alone),
  };
}

/** What it takes this user to get into a country, by the rules and by what they have set. Null: nobody knows their passport. */
export async function visaFacts(userId: number): Promise<Facts | null> {
  const settings = await getVisas(userId);
  return settings && settings !== 'lost' ? factsOf(userId, settings) : null;
}

/** All that the settings page shows. */
export interface VisaPage {
  passports: { code: string; name: string }[];
  /** They have set one, and it can't be read any more. */
  lost: boolean;
  /** Null: not set. */
  mine: (VisaSettings & {
    info: PassportInfo;
    /** The Schengen countries together, those of them that differ, the countries the user follows, and those they say something of. */
    rows: Entry[];
    /** All others. */
    more: Entry[];
  }) | null;
}

const byName = <T extends { name: string }>(list: T[]) => list.sort((a, b) => a.name.localeCompare(b.name, 'en'));
export const passportChoices = () => byName(Array.from(PASSPORTS, (code) => ({ code, name: countryName(code) })));

export async function visaPage(userId: number): Promise<VisaPage> {
  const [settings, active] = await Promise.all([getVisas(userId), prisma.userActiveCountry.findMany({ where: { userId }, select: { country: { select: { code: true } } } })]);
  const passports = passportChoices();
  const facts = settings && settings !== 'lost' ? await factsOf(userId, settings) : null;
  if (!facts) return { passports, lost: settings !== null, mine: null };
  const { passport: info, codes, entryFor } = facts;
  const { passport, own } = settings as VisaSettings;
  const shown = [...codes.filter(isSchengen), ...active.map((c) => c.country.code.toLowerCase()), ...Object.keys(own).filter((area) => area !== SCHENGEN)];
  const rows = new Map(shown.map((code) => entryFor(code)).map((e) => [e.area, e]));
  const all = rows.get(SCHENGEN);
  rows.delete(SCHENGEN);
  return {
    passports, lost: false,
    mine: {
      passport, own, info,
      rows: [...(all ? [all] : []), ...byName(Array.from(rows.values()))],
      more: byName(codes.filter((code) => !rows.has(code)).map((code) => entryFor(code, true))),
    },
  };
}
