/**
 * Prices in the currency they were paid in, and what they are in euros (#391). Pure functions, for server and
 * browser. The rates come from lib/exchangeRates.ts.
 */
import { formatPrice, type Price } from '@/lib/concertRow';

/** Who pays with what. Of a country with two, the one its shops ask for. */
const BY_CURRENCY: Record<string, string> = {
  EUR: 'ad at ax be bg bl cy de ee es fi fr gf gp gr hr ie it lt lu lv mc me mf mq mt nl pm pt re si sk sm tf va xk yt',
  USD: 'as bq ec fm gu io mh mp pr pw sv tc tl um us vg vi',
  GBP: 'gb gg gs im je',
  AED: 'ae', AFN: 'af', ALL: 'al', AMD: 'am', AOA: 'ao', ARS: 'ar', AUD: 'au cc cx hm ki nf nr tv', AWG: 'aw', AZN: 'az', BAM: 'ba', BBD: 'bb', BDT: 'bd',
  BHD: 'bh', BIF: 'bi', BMD: 'bm', BND: 'bn', BOB: 'bo', BRL: 'br', BSD: 'bs', BTN: 'bt', BWP: 'bw', BYN: 'by', BZD: 'bz', CAD: 'ca', CDF: 'cd', CHF: 'ch li',
  CLP: 'cl', CNY: 'cn', COP: 'co', CRC: 'cr', CUP: 'cu', CVE: 'cv', CZK: 'cz', DJF: 'dj', DKK: 'dk fo gl', DOP: 'do', DZD: 'dz', EGP: 'eg', ERN: 'er', ETB: 'et',
  FJD: 'fj', FKP: 'fk', GEL: 'ge', GHS: 'gh', GIP: 'gi', GMD: 'gm', GNF: 'gn', GTQ: 'gt', GYD: 'gy', HKD: 'hk', HNL: 'hn', HTG: 'ht', HUF: 'hu', IDR: 'id',
  ILS: 'il ps', INR: 'in', IQD: 'iq', IRR: 'ir', ISK: 'is', JMD: 'jm', JOD: 'jo', JPY: 'jp', KES: 'ke', KGS: 'kg', KHR: 'kh', KMF: 'km', KPW: 'kp', KRW: 'kr',
  KWD: 'kw', KYD: 'ky', KZT: 'kz', LAK: 'la', LBP: 'lb', LKR: 'lk', LRD: 'lr', LSL: 'ls', LYD: 'ly', MAD: 'ma eh', MDL: 'md', MGA: 'mg', MKD: 'mk', MMK: 'mm',
  MNT: 'mn', MOP: 'mo', MRU: 'mr', MUR: 'mu', MVR: 'mv', MWK: 'mw', MXN: 'mx', MYR: 'my', MZN: 'mz', NAD: 'na', NGN: 'ng', NIO: 'ni', NOK: 'no bv sj', NPR: 'np',
  NZD: 'nz ck nu pn tk', OMR: 'om', PAB: 'pa', PEN: 'pe', PGK: 'pg', PHP: 'ph', PKR: 'pk', PLN: 'pl', PYG: 'py', QAR: 'qa', RON: 'ro', RSD: 'rs', RUB: 'ru',
  RWF: 'rw', SAR: 'sa', SBD: 'sb', SCR: 'sc', SDG: 'sd', SEK: 'se', SGD: 'sg', SHP: 'sh', SOS: 'so', SRD: 'sr', SSP: 'ss', STN: 'st', SYP: 'sy', SZL: 'sz',
  THB: 'th', TJS: 'tj', TMT: 'tm', TND: 'tn', TOP: 'to', TRY: 'tr', TTD: 'tt', TWD: 'tw', TZS: 'tz', UAH: 'ua', UGX: 'ug', UYU: 'uy', UZS: 'uz', VES: 've',
  VND: 'vn', VUV: 'vu', WST: 'ws', XAF: 'cf cg cm ga gq td', XCD: 'ag ai dm gd kn lc ms vc', XCG: 'cw sx', XOF: 'bf bj ci gw ml ne sn tg', XPF: 'nc pf wf',
  YER: 'ye', ZAR: 'za', ZMW: 'zm', ZWG: 'zw',
};
const OF_COUNTRY = new Map(Object.entries(BY_CURRENCY).flatMap(([currency, codes]) => codes.split(' ').map((code) => [code, currency] as const)));

export const CURRENCIES: readonly string[] = Object.keys(BY_CURRENCY).sort();
const KNOWN = new Set(CURRENCIES);
/** Offered to everybody, first. */
export const ALWAYS = ['EUR', 'USD', 'GBP'] as const;
/** More than anybody needs. */
export const MAX_OWN = 30;

/** "ge" → "GEL"; null: we don't know. */
export const currencyOf = (country: string): string | null => OF_COUNTRY.get(country.toLowerCase()) ?? null;

/** "Georgian Lari". */
export function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames('en', { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** A price somebody paid. */
export type Money = Price;
const MAX_AMOUNT = 1_000_000_000;
/** With cents, as it was entered; null: that is no price. */
export function parseMoney(v: unknown): Money | null {
  if (typeof v !== 'object' || v === null) return null;
  const { amount, currency } = v as Record<string, unknown>;
  if (typeof amount !== 'number' || !(amount >= 0 && amount <= MAX_AMOUNT) || typeof currency !== 'string' || !KNOWN.has(currency)) return null;
  return { amount: Math.round(amount * 100) / 100, currency };
}

/** The user's own list; null: it isn't one. */
export function parseCurrencies(v: unknown): string[] | null {
  return Array.isArray(v) && v.length <= MAX_OWN && v.every((c) => KNOWN.has(c)) ? [...new Set<string>(v)] : null;
}

/** Of each currency so much is a euro. */
export type Rates = Record<string, number>;
/** Null: nobody has told us the rate. */
export function toEuros({ amount, currency }: Money, rates: Rates | undefined): number | null {
  if (currency === 'EUR') return amount;
  const rate = rates?.[currency];
  return rate ? amount / rate : null;
}

/** "GEL 380.50 (~€138)", "€66.40", "GEL 380.50" without a rate. */
export function moneyText(price: Money, rates: Rates | undefined): string {
  const euros = price.currency === 'EUR' ? null : toEuros(price, rates);
  return `${formatPrice(price, true)}${euros === null ? '' : ` (~${formatPrice({ amount: euros, currency: 'EUR' })})`}`;
}

/** What a list of currencies begins with: those for everybody, of these countries, the user's own, and `chosen`. */
export const offered = (countries: string[], own: string[], chosen: string | null = null): string[] =>
  [...new Set([...ALWAYS, ...countries.flatMap((c) => currencyOf(c) ?? []), ...own, ...(chosen ? [chosen] : [])])];
