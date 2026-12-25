/** Questions of the concert search as the app stores them (#348), made up. Nothing is asked. */
import type { Prisma } from '@prisma/client';
import { concertDayKey, DAY_SECONDS } from '../lib/concertDates';
import type { PageSeen } from '../lib/concertSearch/check';
import { prisma } from './fixtures';

const at = (site: string, more: Partial<PageSeen>): PageSeen => ({ site, url: `https://${site}/${'tour'.repeat(12)}`, opened: true, days: true, has: true, ...more });

/** Two answers about an artist of this name, a week apart, and a question that failed. → their concert that is new, and its day */
export async function madeUpSearch(artist: string): Promise<{ claimId: number; day: string }> {
  const now = Math.floor(Date.now() / 1000);
  const day = (ahead: number) => (Math.floor(now / DAY_SECONDS) + ahead) * DAY_SECONDS;
  const claim = (ahead: number, city: string, more: Partial<Prisma.SearchClaimCreateWithoutAnswerInput>, pages: PageSeen[] = []): Prisma.SearchClaimCreateWithoutAnswerInput => ({
    day: day(ahead), city, country: 'de', status: 'on', seenAt: now - 600, tries: 1, pages: JSON.stringify(pages),
    said: JSON.stringify({ venue: 'Made-up Hall', event: null, from: null, to: null, with: [], urls: pages.map((p) => p.url) }), ...more,
  });
  const ask = (daysAgo: number, more: Partial<Prisma.SearchAnswerCreateInput>) => prisma.searchAnswer.create({
    include: { claims: true },
    data: { name: artist, engine: 'claude', model: 'made-up-model', question: 4, check: 1, why: 'round', crawled: true, state: 'CHECKED', askedAt: now - daysAgo * DAY_SECONDS - 600, seconds: 30, price: 25_000, guessed: false, ...more },
  });
  await ask(9, { known: 2, knownNamed: 1, knownSeen: 1, claims: { create: [claim(40, 'Ulm', { verdict: 'confirmed', fate: 'joined', dry: true }, [at('band.example', {})])] } });
  await ask(8, { state: 'FAILED', failure: 'timeout', detail: 'No answer within 5 minutes', price: 80_000, guessed: true });
  const { claims } = await ask(0, { known: 2, knownNamed: 2, knownSeen: 1, why: 'followed', atOnce: true, claims: { create: [
    claim(40, 'Ulm', { verdict: 'confirmed', fate: 'joined', dry: true }, [at('band.example', {})]),
    claim(41, 'Freiburg im Breisgau', { verdict: 'confirmed', fate: 'new', dry: true }, [at('band.example', {}), at('club.example', { opened: false, days: false, has: false, why: 'HTTP 403' })]),
    claim(42, 'Kiel', { verdict: 'not there', why: 'day' }, [at('band.example', { has: false })]),
    claim(43, 'Hof', { verdict: 'held back', why: 'postponed' }),
  ] } });
  return { claimId: claims.find((c) => c.city.startsWith('Freiburg'))!.id, day: concertDayKey(day(41)) };
}
