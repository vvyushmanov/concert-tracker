/**
 * The trains and buses of a trip's rides (#222), docs/TRIPS.md: asked for when somebody opens a plan, one
 * question after the other, and kept for everybody. Without TRANSITOUS_CONTACT nobody is asked, and a ride stays
 * an estimate. Server only.
 */
import tzOf from '@photostructure/tz-lookup';
import { pointOfCity } from '@/lib/cityGroups';
import { DAY_SECONDS as DAY, serverToday, utcDayStart } from '@/lib/concertDates';
import { distanceKm } from '@/lib/distance';
import { endPause, Guard } from '@/lib/flights/limits';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { similarDay, type Ask, type End, type Known, type Part, type Times } from './timetable';
import { askTransitous, type At } from './transitous';

export const CONTACT_KEY = 'TRANSITOUS_CONTACT';
/** They want to be asked before more than 720 a day; staging and production are two of the same. */
export const PER_DAY = 300;
/** Farther apart nobody goes by land (rides.ts: 10 hours at most). */
const FARTHEST_KM = 800;
const LAST_DAY_AHEAD = 366;
/** A page that waits behind so many questions has its estimate. */
const LINE = 20;

/** On globalThis: they count all of this server as one. */
const line = ((globalThis as { __rideTimes?: { last: Promise<unknown>; waiting: number; failures: number } }).__rideTimes ??= { last: Promise.resolve(), waiting: 0, failures: 0 });

/** An address on the web or for mail, as it can stand in a header. */
export const isContact = (value: string): boolean => /^(https?:\/\/[\w.-]+\.[a-z]{2,}(\/[\w./~%+-]*)?|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/i.test(value) && value.length <= 200;
async function contact(): Promise<string | null> {
  const value = (await prisma.setting.findUnique({ where: { key: CONTACT_KEY } }))?.value.trim() ?? '';
  return isContact(value) ? value : null;
}
/** Another contact was saved. */
export async function askRidesNow(): Promise<void> {
  await endPause('transitous');
  line.failures = 0;
}

/** About a kilometre: enough for a city, and nobody's address. */
const round = (n: number): number => Number(n.toFixed(2));
async function placeOf(userId: number, end: End): Promise<At | null> {
  if (end === 'home') {
    const { home } = await getHome(userId);
    return home && { lat: round(home.lat), lon: round(home.lon) };
  }
  const city = await pointOfCity(end);
  return city && { lat: round(city.lat), lon: round(city.lon) };
}

const read = (row: { connections: string }): Times => JSON.parse(row.connections);
/** A timetable changes now and then, and more often shortly before; one that isn't out yet may come any day. */
const keptFor = (times: Times, day: number, now: number): number => (times === 'later' || day - now < 14 * DAY ? DAY : 7 * DAY);

/**
 * What the timetables have for a ride. Without a train or bus in it the estimate stays. While those of its day
 * aren't out yet, what they have for the same day of the week in a few weeks (#386).
 */
export async function rideTimes(userId: number, { from, to, day, part }: Ask, now = Math.floor(Date.now() / 1000)): Promise<Known> {
  const [a, b] = await Promise.all([placeOf(userId, from), placeOf(userId, to)]);
  const today = serverToday(now);
  if (!a || !b || distanceKm(a, b) > FARTHEST_KM || day < today || day > today + LAST_DAY_AHEAD * DAY) return { times: null, like: null };
  const times = await timesOn(a, b, day, part, now);
  const like = times === 'later' ? similarDay(day, today) : null;
  const those = like === null ? null : await timesOn(a, b, like, part, now);
  return those && those !== 'later' && those.length > 0 ? { times: those, like } : { times, like: null };
}

async function timesOn(a: At, b: At, day: number, part: Part, now: number): Promise<Times | null> {
  const today = serverToday(now);
  const key = { fromAt: `${a.lat},${a.lon}`, toAt: `${b.lat},${b.lon}`, day, part };
  if (key.fromAt === key.toAt) return null;
  const known = () => prisma.rideTimes.findUnique({ where: { fromAt_toAt_day_part: key } });
  const fresh = (row: { askedAt: number; connections: string } | null) => row !== null && row.askedAt > now - keptFor(read(row), day, now);

  const row = await known();
  // What was known stays until there is another answer
  const old = row && read(row);
  if (fresh(row) || line.waiting >= LINE) return old;
  const who = await contact();
  if (!who) return old;

  line.waiting++;
  const asked = line.last.then(async (): Promise<Times | null> => {
    const meanwhile = await known();
    if (meanwhile && fresh(meanwhile)) return read(meanwhile);
    const guard = await Guard.load('transitous');
    if (guard.paused || !(await countRequest(now))) return old;
    guard.failures = line.failures;
    const answer = await askTransitous(who, a, b, day, part, { from: tzOf(a.lat, a.lon), to: tzOf(b.lat, b.lon) }, now);
    await guard.record(answer);
    line.failures = guard.failures;
    if (answer.kind !== 'ok') return old;
    // Trains they had are worth more than none
    const times = answer.value === 'later' && old?.length ? old : answer.value;
    const data = { connections: JSON.stringify(times), askedAt: now };
    await retryWrite(() => prisma.rideTimes.upsert({ where: { fromAt_toAt_day_part: key }, update: data, create: { ...key, ...data } }));
    await retryWrite(() => prisma.rideTimes.deleteMany({ where: { day: { lt: today } } }));
    return times;
  }).finally(() => { line.waiting--; });
  line.last = asked.catch(() => {});
  return asked;
}

/** False: enough for today. Counted before it is sent. */
async function countRequest(now: number): Promise<boolean> {
  const key = { provider: 'transitous', day: utcDayStart(now) };
  const used = await retryWrite(() => prisma.providerUsage.upsert({ where: { provider_day: key }, update: { requests: { increment: 1 } }, create: { ...key, requests: 1 } }));
  if (used.requests === PER_DAY + 1) console.warn(`[trips] transitous: ${PER_DAY} requests today, no more until tomorrow`);
  return used.requests <= PER_DAY;
}
