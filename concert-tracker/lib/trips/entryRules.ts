/**
 * Who needs a visa where (#219). The rules come from Wikipedia, as github.com/Riedel-David/Visa-requirements
 * reads its articles once a week, under CC BY-SA 4.0. entryRules.json is a copy that comes with the app,
 * so that it has some from the first minute and without that project; tools/entry-rules.ts makes a new
 * one. Once a day the job entry-rules looks which articles were read anew, and stores those in the
 * table EntryRules. For each passport the later of the two counts.
 *
 * Server only.
 */
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { ask, askAgain, found, type Asker, type Lookup } from '@/lib/providers/lookup';
import { retryWrite } from '@/lib/retryWrite';
import copy from './entryRules.json';
import type { Rules } from './visas';
import { pack, readIndex, readPassport, SOURCE, unpack, type Stored } from './wikiRules';

/** That project reads the articles every week. When it hasn't for this long, nobody looks after it any more, and a person has to find another source. */
const ABANDONED = 60 * DAY;
/** All 199 take some 20 s. */
const DEADLINE_S = 15 * 60;
/** It isn't there, or has changed its form: no need to ask for the other 190. */
const GIVE_UP_AFTER = 3;

export interface PassportRules {
  /** Wikipedia's, that they are from. */
  article: string;
  /** When it was changed last, unix seconds. */
  asOf: number;
  rules: Rules;
}
const COPY = copy as { passports: Record<string, Stored> };

/** The passports there are rules for: "de". */
export const PASSPORTS: ReadonlySet<string> = new Set(Object.keys(COPY.passports));

/** Null: there are none for it. */
export async function passportRules(passport: string): Promise<PassportRules | null> {
  if (!PASSPORTS.has(passport)) return null;
  const own = COPY.passports[passport];
  const row = await prisma.entryRules.findUnique({ where: { passport } });
  // Of the same article, the copy: it is made anew when wikiRules.ts reads something in another way
  const { article, asOf, rules } = row && row.asOf > own.asOf ? { ...row, rules: JSON.parse(row.rules) as Stored['rules'] } : own;
  return { article, asOf, rules: unpack(rules) };
}

const query = <T>(path: string, read: (body: any) => T, asker: Asker): Promise<Lookup<T>> =>
  askAgain(() => ask(new URL(path, SOURCE), 30, (body) => found(read(body)), { signal: asker.signal }), path, asker);

/** Store the rules of each article that was read anew. The later run goes on where this one ended. */
export async function refreshEntryRules(asker: Asker, now = Math.floor(Date.now() / 1000)): Promise<RunResult> {
  const index = await query('index.json', readIndex, asker);
  if (index.kind !== 'found') return { outcome: 'FAILED', error: `the list of passports: ${index.detail}` };
  const { readAt } = index.value;
  const passports = index.value.passports.filter((p) => PASSPORTS.has(p.passport));
  const rows = await prisma.entryRules.findMany({ select: { passport: true, revision: true } });
  const stored = new Map(rows.map((r) => [r.passport, r.revision]));
  const changed = passports.filter((p) => (stored.get(p.passport) ?? COPY.passports[p.passport].revision) !== p.revision);

  let done = 0;
  let inARow = 0;
  const wrong: string[] = [];
  for (const { passport, ...data } of changed) {
    const rules = await query(`passports/${passport.toUpperCase()}.json`, (file) => readPassport(file, { passport, ...data }), asker);
    if (rules.kind !== 'found') {
      wrong.push(`${passport}: ${rules.detail}`);
      if (++inARow === GIVE_UP_AFTER) break;
      continue;
    }
    inARow = 0;
    asker.signal?.throwIfAborted();
    const row = { ...data, rules: JSON.stringify(pack(rules.value)) };
    await retryWrite(() => prisma.entryRules.upsert({ where: { passport }, create: { passport, ...row }, update: row }));
    done++;
  }
  const abandoned = now - readAt > ABANDONED ? [`${SOURCE} hasn’t read Wikipedia since ${concertDayKey(readAt)}`] : [];
  return {
    outcome: wrong.length === 0 ? 'DONE' : done > 0 ? 'PARTIAL' : 'FAILED',
    summary: `${passports.length} passports, ${changed.length} with a new article, ${done} stored`,
    error: [...abandoned, ...wrong.slice(0, 5)].join('; ') || null,
  };
}

/** Look for new ones now. null: a run is at it already. */
export function runEntryRules(): Promise<RunResult | null> {
  const tag = jobTag('entry-rules');
  return runTask({ job: 'entry-rules', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, (signal) => refreshEntryRules({ tag, signal }));
}
