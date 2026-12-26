/**
 * How much of their limits the outside services have left (#396), for the metrics: who is paused and why,
 * and what is used of the limits there are, theirs and those we set ourselves. Server only.
 */
import { BY_HAND_PER_DAY, BY_HAND_PER_MONTH, DAYS_PER_DAY, DAYS_PER_MONTH, FREE_ONCE, PAID_FOR_TRIPS, PAID_PER_DAY, PAID_PER_MONTH, paidRequests, requestsByHand, requestsEver, requestsForDays } from '@/lib/flights/limits';
import { utcDayStart } from '@/lib/concertDates';
import { SPOTIFY_PHOTOS } from '@/lib/outbound';
import { prisma } from '@/lib/prisma';
import { whyPaused, type PauseReason } from '@/lib/providers/pauses';
import { PER_DAY as RIDES_PER_DAY } from '@/lib/trips/rideTimes';

export interface ApiLimits {
  paused: { service: string; why: PauseReason; until: number }[];
  quotas: { service: string; quota: string; used: number; limit: number }[];
}

export async function apiLimits(now = Math.floor(Date.now() / 1000)): Promise<ApiLimits> {
  const [cooldowns, jobs, trips, byHand, days, ever, rides] = await Promise.all([
    prisma.providerCooldown.findMany({ where: { nextAttemptAt: { gt: now } } }),
    paidRequests(),
    paidRequests(true),
    requestsByHand(),
    requestsForDays(),
    requestsEver(),
    prisma.providerUsage.findUnique({ where: { provider_day: { provider: 'transitous', day: utcDayStart(now) } } }),
  ]);
  return {
    // Only the photos have ever paused Spotify there: a user's own requests wait in SpotifyAccount
    paused: cooldowns.map(({ provider, reason, nextAttemptAt }) => ({ service: provider === 'spotify' ? SPOTIFY_PHOTOS : provider, why: whyPaused(reason), until: nextAttemptAt })),
    quotas: [
      { service: 'ignav', quota: 'free', used: ever, limit: FREE_ONCE },
      { service: 'ignav', quota: 'jobs_day', used: jobs.today, limit: PAID_PER_DAY },
      // A part of those of the day
      { service: 'ignav', quota: 'jobs_day_trips', used: trips.today, limit: PAID_FOR_TRIPS },
      { service: 'ignav', quota: 'jobs_30d', used: jobs.month, limit: PAID_PER_MONTH },
      { service: 'ignav', quota: 'by_hand_day', used: byHand.today, limit: BY_HAND_PER_DAY },
      { service: 'ignav', quota: 'by_hand_30d', used: byHand.month, limit: BY_HAND_PER_MONTH },
      { service: 'ignav', quota: 'days_day', used: days.today, limit: DAYS_PER_DAY },
      { service: 'ignav', quota: 'days_30d', used: days.month, limit: DAYS_PER_MONTH },
      // One over the limit is counted and not sent
      { service: 'transitous', quota: 'day', used: Math.min(rides?.requests ?? 0, RIDES_PER_DAY), limit: RIDES_PER_DAY },
    ],
  };
}
