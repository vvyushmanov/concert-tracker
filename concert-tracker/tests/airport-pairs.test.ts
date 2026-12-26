/** Several airports at once when looking for a flight (#417): which pairs are searched, and how their offers compare. Pure functions. */
import { arrivalAirports } from '@/lib/flights/airports';
import { inTurns } from '@/lib/inTurns';
import { codesOf, costOf, pairsOf } from '@/lib/trips/airportPairs';

let failed = 0;
function eq(actual: unknown, expected: unknown, label: string) {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a === b) console.log(`  ✓ ${label}`);
  else { failed++; console.error(`  ✗ ${label}\n      got  ${a}\n      want ${b}`); }
}

async function main() {
  const list = arrivalAirports({ lat: 48.21, lon: 16.37 });
  console.log('Which airports:');
  eq(codesOf(undefined, 'VIE', list), ['VIE'], 'the plan’s own until others are picked');
  eq(codesOf(['BTS', 'BUD'], 'VIE', list), ['BTS', 'BUD'], 'those picked');
  eq([codesOf('all', 'VIE', list).length === list.length, codesOf('all', 'XXX', list)[0], codesOf('all', 'VIE', [])], [true, 'XXX', ['VIE']], 'all of them, the plan’s own among them');
  eq(pairsOf(['LIS', 'FAO'], ['VIE', 'BTS']).map((p) => `${p.home}-${p.city}`), ['LIS-VIE', 'LIS-BTS', 'FAO-VIE', 'FAO-BTS'], 'each with each');
  eq([pairsOf(['LIS', 'FAO'], ['FAO']).length, pairsOf([], ['VIE']).length], [1, 0], 'none from an airport to itself, nor without one');

  console.log('What they cost:');
  const offer = (euros: number, minutes: (number | null)[]) => ({ euros, legs: minutes.map((m) => ({ minutes: m })) });
  eq([costOf(offer(100, [120, 120]), 0), costOf(offer(100, [120]), 0)], [160, 130], 'price and time');
  eq([costOf(offer(100, [120, 120]), 160), costOf(offer(100, [120]), 80)], [190, 145], 'and an hour to and from the airports of each flight');
  eq(costOf(offer(100, [null]), 0), 100, 'of one entered without its time the price');

  console.log('In turns:');
  let [now, most] = [0, 0];
  const done: number[] = [];
  const stop = new AbortController();
  const run = async (n: number) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); now--; done.push(n); };
  const three = inTurns(3);
  await Promise.all([1, 2, 3, 4, 5, 6, 7].map((n) => three(() => run(n))));
  eq([most, [...done].sort()], [3, [1, 2, 3, 4, 5, 6, 7]], 'all of them, three at a time');
  done.length = 0;
  const ended = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((n) => three(async () => { await run(n); stop.abort(); }, stop.signal)));
  eq([done.length, ended.filter((e) => e.status === 'rejected').length], [3, 3], 'no new one after a stop');
  await Promise.allSettled([1, 2, 3].map(() => three(() => Promise.reject(new Error('no')))));
  [now, most] = [0, 0];
  await Promise.all([1, 2, 3, 4, 5].map((n) => three(() => run(n))));
  eq(most, 3, 'one that failed gives its turn back');

  console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}
main();
