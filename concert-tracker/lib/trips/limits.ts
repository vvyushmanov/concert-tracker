/** The user's limits for a trip (#216), in UserSetting. Server only. */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { DEFAULT_LIMITS, parseLimits, type TripLimits } from './rules';

const KEY = 'TRIP_LIMITS';

export async function getTripLimits(userId: number): Promise<TripLimits> {
  const row = await prisma.userSetting.findUnique({ where: { userId_key: { userId, key: KEY } } });
  try {
    return (row && parseLimits(JSON.parse(row.value))) || DEFAULT_LIMITS;
  } catch {
    return DEFAULT_LIMITS;
  }
}

export async function setTripLimits(userId: number, limits: TripLimits): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const value = JSON.stringify(limits);
  await retryWrite(() => prisma.userSetting.upsert({
    where: { userId_key: { userId, key: KEY } },
    update: { value, updatedAt: now },
    create: { userId, key: KEY, value, valueType: 'json', createdAt: now, updatedAt: now },
  }));
}
