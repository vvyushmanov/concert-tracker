/**
 * The exchange rates of a day (#391), and a user's own currencies. The bank is tests/fake-provider.ts. Needs a test
 * database (tools/test-db.sh):
 *
 *   tools/ts-tests.sh exchange-rates
 */
import './require-test-db';
import { CURRENCIES } from '@/lib/currencies';
import { getRates, refreshRates } from '@/lib/exchangeRates';
import { changeOwnCurrency, getOwnCurrencies } from '@/lib/ownCurrencies';
import { prisma } from '@/lib/prisma';
import { FakeProvider } from './fake-provider';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const P = '__test_rates_';
const row = (quote: string, rate: unknown, more: object = {}) => ({ date: '2026-12-26', base: 'EUR', quote, rate, ...more });
const many = (rate: number) => CURRENCIES.filter((c) => c !== 'EUR').slice(0, 40).map((c) => row(c, rate));

async function main() {
  const http = new FakeProvider();
  const run = () => refreshRates({ tag: '[test]' });
  await prisma.exchangeRate.deleteMany();

  console.log('the rates');
  http.answers({ json: [...many(2), row('XAU', 0.0003), row('DOGE', 9), row('ZMW', 'much'), row('ZAR', 0), row('YER', 5, { base: 'USD' }), row('VND', 5, { date: 'today' })] });
  eq(await run(), { outcome: 'DONE', summary: '40 currencies' }, 'those of today’s money');
  eq([http.asked.length, http.asked[0].url.href], [1, 'https://api.frankfurter.dev/v2/rates?base=EUR'], 'in one request that says nothing of a user');
  const rates = await getRates();
  eq([rates.AED, rates.XAU, rates.ZAR, Object.keys(rates).length], [2, undefined, undefined, 40] as any, 'no gold, no coins, nothing that is no rate');
  http.answers({ json: many(3).slice(1) });
  await run();
  eq([(await getRates()).AFN, (await getRates()).AED], [3, 2], 'the next day; one it has no more keeps its last');
  for (const [answer, what] of [[{ json: many(9).slice(0, 5) }, 'a short list'], [{ json: { rates: {} } }, 'another form'], [{ status: 500, text: '' }, 'an error'], ['unreachable', 'silence']] as const) {
    http.answers(answer);
    eq([(await run()).outcome, (await getRates()).AFN], ['FAILED', 3], `${what} changes nothing`);
  }

  console.log('a user’s own currencies');
  const [me, other] = await Promise.all(['me', 'other'].map(async (n) => (await prisma.user.create({ data: { username: P + n, hashedPassword: '', createdAt: 1, updatedAt: 1 } })).id));
  eq([await getOwnCurrencies(me), await changeOwnCurrency(me, 'PLN', true), await changeOwnCurrency(me, 'GEL', true), await changeOwnCurrency(me, 'PLN', true)], [[], ['PLN'], ['PLN', 'GEL'], ['GEL', 'PLN']], 'added, each once');
  await Promise.all(['TRY', 'AMD', 'RSD'].map((c) => changeOwnCurrency(me, c, true)));
  eq([(await getOwnCurrencies(me)).sort(), await getOwnCurrencies(other)], [['AMD', 'GEL', 'PLN', 'RSD', 'TRY'], []], 'three at once lose none, and nobody else has them');
  eq((await changeOwnCurrency(me, 'PLN', false)).includes('PLN'), false, 'and taken away');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
    await prisma.exchangeRate.deleteMany();
    await prisma.$disconnect();
    console.log(failed === 0 ? '\nAll good.' : `\n${failed} failed.`);
    process.exit(failed === 0 ? 0 : 1);
  });
