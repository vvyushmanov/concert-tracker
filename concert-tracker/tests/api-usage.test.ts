/** What of the outside services' limits is used, and who is paused (lib/apiUsage.ts). */
import './require-test-db';
import { apiLimits } from '../lib/apiUsage';
import { countByHand, countForDays, countPaidRequest, FREE_ONCE } from '../lib/flights/limits';
import { prisma } from '../lib/prisma';

let failed = 0;
function eq(got: unknown, want: unknown, msg: string) {
  if (JSON.stringify(got) === JSON.stringify(want)) console.log(`  ✅ ${msg}`);
  else { failed++; console.error(`  ❌ ${msg}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const clear = async () => { await prisma.providerUsage.deleteMany(); await prisma.providerCooldown.deleteMany(); };
  await clear();
  const used = async () => Object.fromEntries((await apiLimits(now)).quotas.map((q) => [`${q.service} ${q.quota}`, q.used]));
  eq(await used(), { 'ignav free': 0, 'ignav jobs_day': 0, 'ignav jobs_day_trips': 0, 'ignav jobs_30d': 0, 'ignav by_hand_day': 0, 'ignav by_hand_30d': 0, 'ignav days_day': 0, 'ignav days_30d': 0, 'transitous day': 0 }, 'nothing yet: every limit is there with 0');

  const today = now - (now % 86_400);
  await prisma.providerUsage.createMany({ data: [
    { provider: 'ignav', day: today - 200 * 86_400, requests: 500 }, { provider: 'ignav-by-hand', day: today - 2 * 86_400, requests: 7 }, { provider: 'transitous', day: today, requests: 100_000 },
  ] });
  await countPaidRequest();
  await countPaidRequest(true);
  await countByHand();
  await countForDays();
  const all = await used();
  eq(all, { 'ignav free': 511, 'ignav jobs_day': 2, 'ignav jobs_day_trips': 1, 'ignav jobs_30d': 2, 'ignav by_hand_day': 1, 'ignav by_hand_30d': 8, 'ignav days_day': 1, 'ignav days_30d': 1, 'transitous day': 300 },
    'the free ones are all there ever were, one for a trip counted once; what was turned away is not used');
  eq((await apiLimits(now)).quotas.find((q) => q.quota === 'free')?.limit, FREE_ONCE, 'of so many');

  const pause = (provider: string, reason: string, seconds: number) => ({ provider, reason, nextAttemptAt: now + seconds, updatedAt: now });
  await prisma.providerCooldown.createMany({ data: [
    pause('spotify', '1 failure(s) in a row, last: its quota is used up', 100), pause('ignav', 'refused: HTTP 402 (billing_required)', 200), pause('fanart', '3 failure(s) in a row, last: timeout', -1),
  ] });
  eq((await apiLimits(now)).paused.sort((a, b) => a.until - b.until), [
    { service: 'spotify-photos', why: 'limit', until: now + 100 }, { service: 'ignav', why: 'limit', until: now + 200 },
  ], 'who is paused, and why; not whose pause is over');
  await clear();
  await prisma.$disconnect();
  process.exit(failed ? 1 : 0);
}
void main();
