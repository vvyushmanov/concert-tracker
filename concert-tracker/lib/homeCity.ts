/** The user's home city, "closer to home" threshold (#38) and departure airports (#39), in UserSetting. Server only. */
import { prisma } from '@/lib/prisma';
import { DEFAULT_NEAR_HOURS, isNearHours, parsePlace, type Departure, type HomeInfo, type Place } from '@/lib/distance';
import { airport, MAX_DEPARTURES, suggestDepartures, type Airport } from '@/lib/flights/airports';

const HOME_KEY = 'HOME_CITY';
const NEAR_KEY = 'NEAR_HOURS';
const DEPARTURES_KEY = 'DEPARTURE_AIRPORTS';

export const toDeparture = ({ code, city, name, country }: Airport): Departure => ({ code, city, name, country });

/** Airport codes as sent by the browser or stored; null when the list is not one we take. */
export function parseDepartures(v: unknown): Departure[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_DEPARTURES) return null;
  const airports = Array.from(new Set(v)).map((code) => (typeof code === 'string' ? airport(code) : undefined));
  return airports.every((a) => a !== undefined) ? airports.map(toDeparture) : null;
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export async function getHome(userId: number): Promise<HomeInfo> {
  const rows = await prisma.userSetting.findMany({ where: { userId, key: { in: [HOME_KEY, NEAR_KEY, DEPARTURES_KEY] } } });
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  const near = Number(value(NEAR_KEY));
  const home = parsePlace(parseJson(value(HOME_KEY) ?? 'null'));
  const own = home && parseDepartures(parseJson(value(DEPARTURES_KEY) ?? 'null'));
  return {
    home,
    nearHours: isNearHours(near) ? near : DEFAULT_NEAR_HOURS,
    departures: own ?? (home ? suggestDepartures(home).map(toDeparture) : []),
    departuresSuggested: !own,
  };
}

async function put(userId: number, key: string, value: string, valueType: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await prisma.userSetting.upsert({
    where: { userId_key: { userId, key } },
    update: { value, valueType, updatedAt: now },
    create: { userId, key, value, valueType, createdAt: now, updatedAt: now },
  });
}

/** null removes the home city. The airports go with it: from another city they are others. */
export async function setHome(userId: number, home: Place | null): Promise<void> {
  await setDepartures(userId, null);
  if (home) await put(userId, HOME_KEY, JSON.stringify(home), 'json');
  else await prisma.userSetting.deleteMany({ where: { userId, key: HOME_KEY } });
}

export async function setNearHours(userId: number, hours: number): Promise<void> {
  await put(userId, NEAR_KEY, String(hours), 'int');
}

/** null: back to the ones suggested from the home city. */
export async function setDepartures(userId: number, departures: Departure[] | null): Promise<void> {
  if (departures) await put(userId, DEPARTURES_KEY, JSON.stringify(departures.map((d) => d.code)), 'json');
  else await prisma.userSetting.deleteMany({ where: { userId, key: DEPARTURES_KEY } });
}
