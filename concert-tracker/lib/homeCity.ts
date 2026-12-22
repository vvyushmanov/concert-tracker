/** The user's home city and "closer to home" threshold, in UserSetting (#38). Server only. */
import { prisma } from '@/lib/prisma';
import { DEFAULT_NEAR_HOURS, isNearHours, parsePlace, type HomeInfo, type Place } from '@/lib/distance';

const HOME_KEY = 'HOME_CITY';
const NEAR_KEY = 'NEAR_HOURS';

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export async function getHome(userId: number): Promise<HomeInfo> {
  const rows = await prisma.userSetting.findMany({ where: { userId, key: { in: [HOME_KEY, NEAR_KEY] } } });
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  const near = Number(value(NEAR_KEY));
  return {
    home: parsePlace(parseJson(value(HOME_KEY) ?? 'null')),
    nearHours: isNearHours(near) ? near : DEFAULT_NEAR_HOURS,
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

/** null removes the home city. */
export async function setHome(userId: number, home: Place | null): Promise<void> {
  if (home) await put(userId, HOME_KEY, JSON.stringify(home), 'json');
  else await prisma.userSetting.deleteMany({ where: { userId, key: HOME_KEY } });
}

export async function setNearHours(userId: number, hours: number): Promise<void> {
  await put(userId, NEAR_KEY, String(hours), 'int');
}
