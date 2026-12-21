/**
 * Unit tests for safeCallbackUrl (open-redirect guard) and the price helpers.
 *
 *   npx tsx tests/callback-and-price.test.ts
 */
import { safeCallbackUrl } from '@/lib/safeCallback';
import { formatPrice, parsePrice } from '@/lib/concertRow';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg}`);
  }
}
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(ok, ok ? msg : `${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// --- safeCallbackUrl ---
for (const v of [undefined, null, '']) eq(safeCallbackUrl(v), '/', `empty ${JSON.stringify(v)} -> /`);
for (const v of ['/', '/?concert=12&cc=fr', '/map']) eq(safeCallbackUrl(v), v, `same-site path kept: ${v}`);
eq(safeCallbackUrl(['/map', '/']), '/', 'repeated ?callbackUrl= (array) -> /');
for (const v of [
  '//evil.example',
  '/a/..//evil.example',
  '/./%2e%2e//evil.example',
  '/\\evil.example',
  'https://evil.example',
  'evil',
  'javascript:alert(1)',
  // Browsers strip tab/CR/LF inside URLs, so these collapse to "//evil.example".
  '/\t/evil.example',
  '/\n/evil.example',
  '/\r/evil.example',
  '/\t\\evil.example',
  ' //evil.example',
  '\\\\evil.example',
]) eq(safeCallbackUrl(v), '/', `rejected: ${JSON.stringify(v)}`);

// --- parsePrice ---
eq(parsePrice('66.40 EUR'), { amount: 66.4, currency: 'EUR' }, 'parsePrice: dot decimal');
eq(parsePrice(' 66,5 eur '), { amount: 66.5, currency: 'EUR' }, 'parsePrice: comma decimal, trimmed, uppercased');
eq(parsePrice('€66'), null, 'parsePrice: symbol rejected');
eq(parsePrice('0 EUR'), null, 'parsePrice: zero rejected');
eq(parsePrice(66 as unknown), null, 'parsePrice: non-string rejected');

// --- formatPrice ---
eq(formatPrice({ amount: 66.4, currency: 'EUR' }), '€66', 'rounds down by default');
eq(formatPrice({ amount: 66.5, currency: 'EUR' }), '€67', 'rounds half up by default');
eq(formatPrice({ amount: 66.4, currency: 'EUR' }, true), '€66.40', 'exact keeps cents');
eq(formatPrice({ amount: 66, currency: 'EUR' }, true), '€66', 'exact integer has no decimals');
eq(formatPrice({ amount: 66.4, currency: 'GBP' }), '£66', 'GBP symbol');
eq(formatPrice({ amount: 66.4, currency: 'XYZ' }), 'XYZ\u00a066', 'unknown code is still formatted by Intl (rounded)');
eq(formatPrice({ amount: 66.4, currency: 'XYZ' }, true), 'XYZ\u00a066.40', 'unknown code, exact');
eq(formatPrice({ amount: 66.4, currency: 'TOOLONG' }), '66 TOOLONG', 'invalid code falls back (rounded)');
eq(formatPrice({ amount: 66.4, currency: 'TOOLONG' }, true), '66.4 TOOLONG', 'invalid code falls back (exact)');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
