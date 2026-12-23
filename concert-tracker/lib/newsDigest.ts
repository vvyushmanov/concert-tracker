/**
 * The message after a crawl: what it brought for each user, by their own conditions (#9).
 * One message for everything, the favorites first; nothing that fits, no message.
 *
 * What is new is lib/news.ts, what fits is lib/newsRules.ts. `User.notifiedUntil` is the
 * line behind which everything was looked at, so a concert is announced once, whoever asks
 * (another pod, a restart) and however the conditions change later. A concert can come
 * twice only when a favorite joins its bill afterwards: that is the news then.
 *
 * Server only. lib/jobSchedule.ts calls announceNewConcerts() when a crawl is over.
 */
import { format } from 'date-fns';
import { NotificationType, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getRelevantConcerts } from '@/lib/concerts';
import { concertDay, serverToday } from '@/lib/concertDates';
import { rowArtists, type RowConcert } from '@/lib/concertRow';
import { jobTag } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { getNews } from '@/lib/news';
import { activeRules, DEFAULT_NEWS_RULES, fitsRules, hasFavorite, parseNewsRules, type NewsRules } from '@/lib/newsRules';
import { trimNotifications } from '@/lib/notifications';
import { retryWrite } from '@/lib/retryWrite';
import { telegramAvailable } from '@/lib/telegram';
import { COMMIT_LAG_SECONDS } from '@/lib/visits';

const KEY = 'NEWS_RULES';
/** A user takes less than a second. */
const DEADLINE_S = 5 * 60;
const nowSec = () => Math.floor(Date.now() / 1000);

function parseJson(s: string | null | undefined): unknown {
  try {
    return JSON.parse(s ?? 'null');
  } catch {
    return null;
  }
}

/** As the user chose them, or the default: everything on their list, under the bell. */
export async function getNewsRules(userId: number, db: Prisma.TransactionClient = prisma): Promise<NewsRules> {
  const row = await db.userSetting.findUnique({ where: { userId_key: { userId, key: KEY } } });
  return parseNewsRules(parseJson(row?.value)) ?? DEFAULT_NEWS_RULES;
}

/**
 * Some of the conditions; the others stay as they are stored, whatever an open page still shows.
 * False: not one we know, and nothing was changed.
 *
 * Telegram needs a connected chat. Whoever changes that does it here, in `together`, so that the
 * two never disagree: a message for a chat that is gone would reach nobody.
 */
export async function changeNewsRules(userId: number, change: unknown, together?: (tx: Prisma.TransactionClient) => Promise<void>): Promise<boolean> {
  if (!change || typeof change !== 'object' || Array.isArray(change)) return false;
  const now = nowSec();
  return retryWrite(() =>
    prisma.$transaction(async (tx) => {
      // Whoever is overtaken between reading and writing is refused by the database, and starts again.
      const rules = parseNewsRules({ ...(await getNewsRules(userId, tx)), ...change });
      if (!rules) return false;
      await together?.(tx);
      const chat = await tx.telegramChat.findUnique({ where: { userId } });
      const value = JSON.stringify({ ...rules, telegram: rules.telegram && !!chat?.chatId });
      await tx.userSetting.upsert({
        where: { userId_key: { userId, key: KEY } },
        update: { value, valueType: 'json', updatedAt: now },
        create: { userId, key: KEY, value, valueType: 'json', createdAt: now, updatedAt: now },
      });
      return true;
    })
  );
}

/** The user's list and their conditions as they count today. */
async function listFor(userId: number) {
  const [{ concerts, home, hasFavorites }, rules, countries] = await Promise.all([
    getRelevantConcerts(userId, { upcomingFrom: serverToday() }),
    getNewsRules(userId),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { country: { select: { code: true, name: true } } } }),
  ]);
  const chosen = countries.map(({ country }) => ({ code: country.code.toLowerCase(), name: country.name }));
  // Without a list of countries the user sees all of them, so each one can be chosen.
  const active = activeRules(rules, { countries: chosen.length ? chosen.map((c) => c.code) : null, hasHome: home.home !== null });
  return { concerts, home, hasFavorites, rules, active, countries: chosen };
}

export interface NewsSettings {
  rules: NewsRules;
  /** The countries to choose from: the user's own, or those of the concerts on their list. */
  countries: { code: string; name: string }[];
  homeCity: string | null;
  hasFavorites: boolean;
  /** How many of the concerts on the user's list fit the conditions. */
  fits: number;
  total: number;
}

/** What the settings page shows. */
export async function getNewsSettings(userId: number): Promise<NewsSettings> {
  const { concerts, home, hasFavorites, rules, active, countries } = await listFor(userId);
  const options = new Map(countries.map((c) => [c.code, c.name]));
  if (countries.length === 0) {
    for (const c of concerts) options.set(c.countryObj.code.toLowerCase(), c.countryObj.name);
    // One chosen earlier, without a concert today: it can still be taken off.
    const gone = rules.countries.filter((code) => !options.has(code));
    for (const c of gone.length ? await prisma.country.findMany({ where: { code: { in: gone } } }) : []) options.set(c.code.toLowerCase(), c.name);
  }
  return {
    rules,
    countries: Array.from(options, ([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name)),
    homeCity: home.home?.name ?? null,
    hasFavorites,
    fits: concerts.filter((c) => fitsRules(c, active)).length,
    total: concerts.length,
  };
}

/** The concerts to tell a user about: news since `since`, by `until`, that fits. */
async function digestFor(userId: number, since: number, until: number): Promise<any[]> {
  const { concerts, active } = await listFor(userId);
  // What is being written right now waits for the next time.
  const settled = concerts
    .filter((c) => c.createdAt <= until)
    .map((c) => ({ ...c, artists: c.artists.filter((a: { createdAt: number }) => a.createdAt <= until) }));
  const [news, favorites] = await Promise.all([getNews(userId, settled, since), getNews(userId, settled, since, true)]);
  return settled.filter((c) => c.status === 'NONE' && ((news.has(c.id) && fitsRules(c, active)) || favorites.has(c.id)));
}

type DigestConcert = RowConcert & { cityMapping: { originalCity: string } };

/** How many artists of each kind a message names. */
const NAMED = 3;

const and = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]);

/** "Vow of Salt (11), Pale Harbour and 2 more", the most played first. */
function names(concerts: DigestConcert[]): string {
  const by = new Map<string, { n: number; plays: number }>();
  for (const c of concerts) {
    const name = rowArtists(c)[0] ?? c.eventName;
    const plays = c.artists?.find((a) => a.artist.name === name)?.artist.playcount ?? 0;
    by.set(name, { n: (by.get(name)?.n ?? 0) + 1, plays });
  }
  const all = Array.from(by).sort(([, a], [, b]) => b.plays - a.plays || b.n - a.n).map(([name, { n }]) => (n > 1 ? `${name} (${n})` : name));
  // "and 1 more" would take as much room as the name
  return and(all.length <= NAMED + 1 ? all : [...all.slice(0, NAMED), `${all.length - NAMED} more`]);
}

/** Plain text, for the bell. `concerts`: not empty. */
export function digestMessage(concerts: DigestConcert[]): string {
  const favorites = concerts.filter(hasFavorite);
  const others = concerts.filter((c) => !hasFavorite(c));
  if (concerts.length === 1) {
    const [c] = concerts;
    const who = rowArtists(c)[0] ?? c.eventName;
    return `New concert${favorites.length ? ' of a favorite' : ''}: ${who}, ${c.cityMapping.originalCity}, ${format(concertDay(c.dateStart), 'd MMM yyyy')}.`;
  }
  const head = `${concerts.length} new concerts`;
  if (favorites.length === 0) return `${head}: ${names(others)}.`;
  if (others.length === 0) return `${head} of your favorites: ${names(favorites)}.`;
  return `${head}. Favorites: ${names(favorites)}. Also: ${names(others)}.`;
}

/** Tell one user. The number of concerts in the message; 0: nothing to tell, or told already. */
async function announceTo(user: { id: number; notifiedUntil: number | null; createdAt: number }, now: number): Promise<number> {
  const until = now - COMMIT_LAG_SECONDS;
  const since = user.notifiedUntil ?? user.createdAt;
  if (since >= until) return 0;
  // With both channels off the line moves on all the same: what this crawl brought is not made up for later.
  const rules = await getNewsRules(user.id);
  const concerts = rules.bell || rules.telegram ? await digestFor(user.id, since, until) : [];
  // Without a bot (its token is gone) those who chose Telegram find it under the bell.
  const inTelegram = rules.telegram && telegramAvailable();
  const told = await retryWrite(() =>
    prisma.$transaction(async (tx) => {
      // Together, and only from the line this began at: another pod may have told them meanwhile.
      const { count } = await tx.user.updateMany({ where: { id: user.id, notifiedUntil: user.notifiedUntil }, data: { notifiedUntil: until } });
      if (count === 0 || concerts.length === 0) return 0;
      await tx.notification.create({
        data: {
          userId: user.id, type: NotificationType.NEW_CONCERTS, message: digestMessage(concerts), createdAt: now,
          inApp: rules.bell || !inTelegram, telegramAt: inTelegram ? now : null, // lib/telegramOutbox.ts sends it
          ...(concerts.length === 1 ? { concertId: concerts[0].id } : { concertIds: JSON.stringify(concerts.map((c) => c.id)) }),
        },
      });
      return concerts.length;
    })
  );
  if (told > 0) await trimNotifications(user.id);
  return told;
}

/** One message to everyone a crawl brought something for. null: a run is at it already. */
export function announceNewConcerts(now: number = nowSec()): Promise<RunResult | null> {
  const tag = jobTag('news');
  return runTask({ job: 'news', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, (signal) => tellEverybody(now, tag, signal));
}

/** The work of it. Another pod may do the same at this moment: nobody is told twice. */
export async function tellEverybody(now: number, tag: string, signal?: AbortSignal): Promise<RunResult> {
  const users = await prisma.user.findMany({
    where: { artists: { some: {} } },
    select: { id: true, notifiedUntil: true, createdAt: true },
    orderBy: { id: 'asc' },
  });
  let messages = 0;
  const failed: string[] = [];
  for (const user of users) {
    signal?.throwIfAborted();
    try {
      const n = await announceTo(user, now);
      if (n > 0) messages += 1;
      if (n > 0) console.log(`${tag} user ${user.id}: a message about ${n} new concert(s)`);
    } catch (e) {
      failed.push(`user ${user.id}: ${e instanceof Error ? e.message : String(e)}`);
      console.error(`${tag} user ${user.id}: no message, the next run tries again:`, e);
    }
  }
  return {
    outcome: failed.length > 0 ? 'FAILED' : 'DONE',
    summary: `${messages} message(s) for ${users.length} user(s)`,
    error: failed.length > 0 ? `${failed.length} user(s) not told. ${failed[0]}` : null,
  };
}

export interface Digest {
  id: number;
  createdAt: number;
  /** The concerts it was about; one merged into another since is that one. */
  concertIds: number[];
}

/** The concerts of a message as they are now, those still on the user's list. */
export async function messageConcerts(userId: number, id: number) {
  const row = await prisma.notification.findFirst({ where: { id, userId, type: NotificationType.NEW_CONCERTS } });
  const stored = row?.concertId != null ? [row.concertId] : idsIn(row?.concertIds);
  const ids = new Set(await merged(stored));
  return (await listFor(userId)).concerts.filter((c) => ids.has(c.id));
}

const idsIn = (concertIds: string | null | undefined): number[] => {
  const stored = parseJson(concertIds);
  return Array.isArray(stored) ? stored.filter((n): n is number => Number.isInteger(n)) : [];
};

/** The ids as they are today: one merged into another since is that one, once. */
async function merged(ids: number[]): Promise<number[]> {
  const aliases = new Map((await prisma.concertAlias.findMany({ where: { oldId: { in: ids } } })).map((a) => [a.oldId, a.concertId]));
  return Array.from(new Set(ids.map((n) => aliases.get(n) ?? n)));
}

/** The message behind `/?news=<id>`; null when it is not one of the user's own, or about nothing to list. */
export async function getDigest(userId: number, id: number): Promise<Digest | null> {
  const row = await prisma.notification.findFirst({ where: { id, userId, type: NotificationType.NEW_CONCERTS } });
  const ids = idsIn(row?.concertIds);
  if (!row || ids.length === 0) return null;
  return { id, createdAt: row.createdAt, concertIds: await merged(ids) };
}
