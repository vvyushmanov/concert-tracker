/**
 * How an outside provider is asked (lib/providers): what counts as an answer, when it is asked
 * again, whose turn it is; and which places a name may mean. No database, no network.
 *
 *   npx tsx tests/providers.test.ts
 */
import { takeTurn } from '@/lib/providers/clock';
import { ask, failed, found, isBusy, notFound, parseRetryAfter, retryable, type Lookup } from '@/lib/providers/lookup';
import { geocode, searchNominatim } from '@/lib/providers/nominatim';
import { FakeProvider, type Answer } from './fake-provider';

let passed = 0;
let bad = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : bad++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};
const http = new FakeProvider();
console.warn = () => {};
const log = console.log;
const quiet = async <T>(work: () => Promise<T>): Promise<T> => {
  console.log = () => {};
  return work().finally(() => { console.log = log; });
};

const alive = setInterval(() => {}, 1000); // the timer of a request keeps no process up

async function main() {
  console.log('— Retry-After —');
  eq([parseRetryAfter('120'), parseRetryAfter(' 1.5 '), parseRetryAfter('0')], [120, 1.5, 0], 'in seconds');
  eq(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', 1445412450_000), 30, 'as a date');
  eq(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', 1445419999_000), 0, 'one that is over');
  eq([parseRetryAfter('soon'), parseRetryAfter(''), parseRetryAfter(null)].map(String), Array(3).fill('undefined'), 'none that makes sense');

  console.log('— what a reply means —');
  const URL_ = new URL('https://provider.example/x');
  const once = (a: Answer, timeoutS = 5) => {
    http.answers(a);
    return ask(URL_, timeoutS, (body) => ((body as { name?: string }).name ? found((body as { name: string }).name) : notFound('no such name')));
  };
  eq(await once({ json: { name: 'x' } }), found('x'), 'an answer');
  eq(await once({ json: {} }), notFound('no such name'), 'the answer that there is none');
  for (const [status, text] of [[408, 'timeout'], [425, 'timeout'], [429, 'rate limited'], [500, 'server error'], [503, 'server error']] as const) {
    eq(await once({ status, text: '' }), { kind: 'retryable', detail: `HTTP ${status} (${text})`, status }, `${status}: later`);
  }
  for (const status of [400, 401, 403, 404]) eq(await once({ status, text: '' }), { kind: 'config_error', detail: `HTTP ${status}`, status }, `${status}: our mistake`);
  eq(await once({ status: 429, text: '', headers: { 'Retry-After': '90' } }), retryable('HTTP 429 (rate limited)', { status: 429, retryAfter: 90 }), 'how long it wants to be left alone');
  eq(await once('unreachable'), retryable('connection error'), 'no connection');
  eq(await once('silence', 0.02), retryable('timeout'), 'no answer in time');
  for (const [text, what] of [['<html>', 'not JSON'], ['null', 'JSON that is not what was expected']]) {
    const r = await once({ text });
    eq([r.kind, failed(r) && r.detail.startsWith('malformed reply: '), failed(r) && r.status], ['retryable', true, 200], what);
  }
  eq([http.asked[0].headers.get('User-Agent'), http.asked[0].headers.get('Accept-Language')], ['ConcertTracker/1.0', 'en'], 'it is told the name of the application, and asked in English');
  const busy = (status: number, retryAfter?: number) => isBusy(retryable('x', { status, ...(retryAfter !== undefined && { retryAfter }) }));
  eq([busy(503, 1), busy(503, 30), busy(503, 31), busy(503), busy(429, 1), isBusy(notFound('x'))], [true, true, false, false, false, false], 'busy: a 503 that says to come back in a moment');
  const stop = new AbortController();
  http.answers('silence');
  const waiting = ask(URL_, 5, () => found(1), { signal: stop.signal }).then(() => 'answered', () => 'thrown');
  setTimeout(() => stop.abort(), 10);
  eq(await waiting, 'thrown', 'a job that is stopped waits for nothing');

  console.log('— turns —');
  http.answers('unreachable');
  const start = http.now;
  await takeTurn('a', 1100);
  await takeTurn('b', 1100);
  eq(http.now - start, 0, 'the first one goes at once, another provider too');
  await Promise.all([takeTurn('a', 1100), takeTurn('a', 1100)]);
  eq(http.waits, [1.1, 1.1], 'the others wait, also those who come at the same moment');
  http.now -= 24 * 3_600_000;
  http.waits = [];
  await takeTurn('a', 1100);
  eq(http.waits, [], 'a clock that was set back blocks nobody');

  console.log('— where a city is —');
  const place = { lat: '41.69', lon: '44.80', address: null };
  const where = (...answers: Answer[]) => quiet(() => { http.answers(...answers); return geocode('Testville', 'Germany', '[t]'); });
  eq(await where({ json: [place] }), found({ lat: 41.69, lon: 44.8 }), 'found, as numbers');
  eq([...http.asked[0].url.searchParams], [['q', 'Testville, Germany'], ['format', 'json'], ['limit', '1']], 'what is asked');
  eq((await where({ json: [] })).kind, 'not_found', 'no such city');
  for (const [json, what] of [[{ error: 'x' }, 'an object'], [[{ display_name: 'x' }], 'a place without coordinates'], [[{ ...place, lat: '991' }], 'coordinates out of range'],
    [[{ ...place, lon: '' }], 'an empty coordinate'], [[null], 'no place at all']] as const) {
    eq((await where({ json })).kind, 'retryable', `${what}: not an answer`);
  }
  eq(await where({ status: 503, text: '' }, 'unreachable', { json: [place] }), found({ lat: 41.69, lon: 44.8 }), 'found at the third try');
  eq(http.asked.map((a) => a.at - http.asked[0].at), [0, 1100, 3100], 'at least 1.1 s apart, then 2 s');
  await where({ status: 503, text: '' });
  eq(http.asked.length, 3, 'there is no fourth');
  await where({ status: 429, text: '', headers: { 'Retry-After': '10' } });
  eq(http.asked.map((a) => a.at - http.asked[0].at), [0, 10_000, 20_000], 'it is left alone for as long as it says');
  await where({ status: 429, text: '', headers: { 'Retry-After': '3600' } });
  eq(http.asked.length, 1, 'and not waited for, if that is long');
  await where({ status: 400, text: '' });
  eq(http.asked.length, 1, 'nor asked again when the request was wrong');

  console.log('— which places a name may mean —');
  const search = async (json: unknown, limit?: number): Promise<Lookup<{ name: string; lat: number; lon: number }[]>> => { http.answers({ json }); return searchNominatim('Paris', limit); };
  const names = async (json: unknown, limit?: number) => { const r = await search(json, limit); return r.kind === 'found' ? r.value.map((p) => p.name) : r.kind; };
  const paris = { lat: '48.8588897', lon: '2.3200410', name: 'Paris', address: { state: 'Ile-de-France', country: 'France' } };
  const texas = { lat: '33.6617962', lon: '-95.555513', name: 'Paris', address: { state: 'Texas', country: 'United States' } };
  eq(await search([paris, { ...paris, lat: '48.8534951', lon: '2.3483915' }, texas]),
    found([{ name: 'Paris, Ile-de-France, France', lat: 48.85889, lon: 2.32004 }, { name: 'Paris, Texas, United States', lat: 33.6618, lon: -95.55551 }]), 'the state tells them apart; the doubled one is there once');
  eq(Object.fromEntries(http.asked[0].url.searchParams), { q: 'Paris', format: 'jsonv2', limit: '10', addressdetails: '1', featureType: 'settlement', 'accept-language': 'en' }, 'what is asked');
  const lisbon = { lat: '38.7078', lon: '-9.1366', name: 'Lisbon', address: { state: 'Lisbon', country: 'Portugal' } };
  eq(await names([lisbon]), ['Lisbon, Portugal'], 'a state named like the city is left out');
  eq(await names([{ ...lisbon, name: undefined, display_name: 'Lisbon, Somewhere, Portugal' }]), ['Lisbon, Portugal'], 'one without a name of its own');
  eq(await names([lisbon, { ...lisbon, lat: '39.0', lon: '-9.0' }]), ['Lisbon, Portugal'], 'a city and its wider area: once');
  const state = { lat: '43.16', lon: '-75.84', name: 'New York', addresstype: 'state', address: { state: 'New York', country: 'United States' } };
  const city = { ...state, lat: '40.71', lon: '-74.01', addresstype: 'city' };
  eq(await search([state, city]), found([{ name: 'New York, United States', lat: 40.71, lon: -74.01 }]), 'not a state that is named like its city');
  eq(await names([state]), ['New York, United States'], 'unless it is all there is: Tokyo is a province');
  eq(await names([{ ...state, name: 'Quebec', address: { state: 'Quebec', country: 'Canada' } }, { ...city, name: 'Quebec City', address: { state: 'Quebec', country: 'Canada' } }]),
    ['Quebec City, Quebec, Canada'], 'nor one whose city has a longer name');
  eq((await names([state, { ...city, address: { state: 'Lincolnshire', country: 'United Kingdom' }, lat: '53.08', lon: '-0.14' }])).length, 2, 'a namesake in another country does not hide it');
  const twin = { lat: '40.0', lon: '-75.0', name: 'Newtown', addresstype: 'town', address: { county: 'Bucks County', state: 'Pennsylvania', country: 'United States' } };
  const potter = { ...twin, address: { ...twin.address, county: 'Potter County' } };
  eq(await names([twin, { ...potter, lat: '41.9', lon: '-78.0' }]), ['Newtown, Bucks County, Pennsylvania, United States', 'Newtown, Potter County, Pennsylvania, United States'], 'two of a name in one state: the county, too');
  eq((await names([twin, { ...potter, lat: '40.1', lon: '-75.1' }])).length, 2, 'neighbours of one name in two counties are two');
  eq((await names([twin, { ...twin, lat: '40.1', lon: '-75.1' }])).length, 1, 'in one county they are one');
  eq(await names([paris, texas], 1), ['Paris, Ile-de-France, France'], 'no more than asked for');
  eq([await names([]), await names([{ lat: '1', lon: '2' }])], ['not_found', 'retryable'], 'nothing by that name; and a place without a name is no answer');
  http.answers({ status: 503, text: '' }, { json: [paris] });
  eq([(await searchNominatim('Paris')).kind, http.asked.length], ['retryable', 1], 'asked once: someone is waiting');
}

main().catch((e) => { bad++; console.error(e); }).finally(() => {
  clearInterval(alive);
  log(`\n${passed} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
});
