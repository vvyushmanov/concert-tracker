/**
 * What a trip takes at the borders (#219): out of the source's file, by the rules, and by what a user says. No database.
 *
 *   npx tsx tests/trip-visas.test.ts
 */
import { DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import copy from '@/lib/trips/entryRules.json';
import { otherConcerts, DEFAULT_LIMITS, versions, visasFor, type TripConcert, type TripRules, type Way } from '@/lib/trips/rules';
import { entries, SCHENGEN, visaOf, visasOf, visaTag, visaText, type Own, type OwnRules, type Rules, type Word } from '@/lib/trips/visas';
import { AHEAD_DAYS, goodWeeks, turnedDownWith } from '@/lib/trips/weeks';
import { pack, readIndex, readPassport, unpack, type Stored } from '@/lib/trips/wikiRules';
import type { City } from '@/lib/trips/rides';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const throws = (run: () => unknown, msg: string) => {
  let threw = false;
  try { run(); } catch { threw = true; }
  eq(threw, true, msg);
};
const d = (key: string) => parseDayKey(key)!;

console.log('\nthe source');
const line = (destination: string, status: string, more = {}) => ({ destination, area: null, status, alternative_statuses: [], allowed_stay_days: null, notes: null, ...more });
/** Enough of them to be taken for a whole page. */
const rest = Array.from({ length: 160 }, (_, i) => line(String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)).toUpperCase(), 'visa_required'));
const read = (...lines: object[]) => readPassport({ source_revision: '7', records: [...rest, ...lines] as any }, { passport: 'xx', revision: '7' });
eq(read(line('TR', 'visa_free', { allowed_stay_days: 90 })).tr, { word: 'free', days: 90 }, 'free, for 90 days');
eq(read(line('TR', 'visa_free', { alternative_statuses: ['evisa'] })).tr, { word: 'evisa', days: null }, 'free only for some: what it takes else');
eq(read(line('EG', 'visa_on_arrival', { alternative_statuses: ['evisa'] })).eg.word, 'arrival', 'on arrival, or online before: on arrival');
eq([read(line('GB', 'evisa')).gb.word, read(line('US', 'visa_free')).us.word, read(line('KR', 'visa_free')).kr.word], ['visa', 'eta', 'eta'], 'a slow online visa is a visa; ESTA and K-ETA are asked for before');
eq(read(line('CN', 'visa_free', { notes: 'Visa-free until 31 December 2027.' })).cn.word, 'unknown', 'free for a while only: to be checked');
eq(read(line('DE', 'visa_free', { notes: 'Until the end of 2026 ETIAS isn’t needed' })).de.word, 'free', 'but not in the Schengen countries');
eq(read(line('AL', 'visa_required', { notes: 'Holders of a valid Schengen visa may enter.' })).al, { word: 'visa', days: null, viaSchengen: true }, 'a Schengen visa may do');
eq([read(line('AF', 'admission_refused')).af.word, read(line('AF', 'something_new')).af.word], ['refused', 'unknown'], 'closed; and a word nobody knows yet');
eq(read(line('GR', 'visa_free'), line('GR', 'permit_required', { area: 'Mount Athos' })).gr.word, 'free', 'a part of a country says nothing of the rest');
throws(() => readPassport({ source_revision: '8', records: rest as any }, { passport: 'xx', revision: '7' }), 'from another revision than the list says');
throws(() => readPassport({ source_revision: '7', records: rest.slice(0, 40) as any }, { passport: 'xx', revision: '7' }), 'half a page');
const listed = { source_url: 'https://en.wikipedia.org/wiki/Visa_requirements_for_X_citizens', source_revision: 7, source_timestamp: '2026-12-01T10:00:00Z' };
eq(readIndex({ generated_at: '2026-12-21T00:00:00Z', passports: { XX: listed } }).passports, [{ passport: 'xx', article: listed.source_url, revision: '7', asOf: Date.UTC(2026, 11, 1, 10) / 1000 }], 'the list');
throws(() => readIndex({ generated_at: '2026-12-21T00:00:00Z', passports: { XX: { ...listed, source_url: 'javascript:alert(1)' } } }), 'an address that isn’t Wikipedia’s');

console.log('\nthe copy that comes with the app');
const passports = Object.entries((copy as unknown as { passports: Record<string, Stored> }).passports);
eq(passports.length > 190 && passports.every(([, p]) => Object.keys(unpack(p.rules)).length >= 150), true, `${passports.length} passports, each with its countries`);
eq(passports.every(([, p]) => JSON.stringify(pack(unpack(p.rules))) === JSON.stringify(p.rules)), true, 'stored and read again: the same');

console.log('\na trip');
const OUT = d('2027-04-10'), BACK = d('2027-04-18'), TODAY = d('2027-01-04');
const rules = (words: Record<string, Word>): Rules => Object.fromEntries(Object.entries(words).map(([code, word]) => [code, { word, days: word === 'free' ? 90 : null }]));
const schengen = (word: Word) => Object.fromEntries('at be bg ch cz de dk ee es fi fr gr hr hu is it li lt lu lv mt nl no pl pt ro se si sk'.split(' ').map((c) => [c, word]));
const WORLD: Rules = { ...rules({ ...schengen('visa'), gb: 'visa', tr: 'evisa', rs: 'free', jp: 'eta', eg: 'arrival', kp: 'refused' }), al: { word: 'visa', days: null, viaSchengen: true } };
const own = (say: Own['say'], more: Partial<Own> = {}): Own => ({ say, until: null, weeks: null, ...more });
const NAMES: Record<string, string> = { at: 'Austria', de: 'Germany', gb: 'United Kingdom', tr: 'Türkiye', rs: 'Serbia', jp: 'Japan', eg: 'Egypt', kp: 'North Korea', al: 'Albania', va: 'Vatican', no: 'Norway' };
const on = (code: string, said: OwnRules = {}, { today = TODAY, home = null as string | null, passport = 'xx', world = WORLD, back = BACK } = {}) =>
  visaOf(entries(passport, world, said, home)(code, NAMES[code] ?? code), { out: OUT, back }, today);
const says = (...args: Parameters<typeof on>) => [on(...args).state, visaTag(on(...args)), visaText(on(...args))];

eq(says('rs'), ['free', 'No visa needed', 'No visa needed, for up to 90 days'], 'free');
eq(says('jp').slice(0, 2), ['eta', 'Online permit'], 'an online permit');
eq(says('eg').slice(0, 2), ['arrival', 'Visa on arrival'], 'on arrival');
eq(says('kp'), ['refused', 'Closed to your passport', 'Closed to tourists with your passport'], 'closed');
eq(says('zz').slice(0, 2), ['unknown', 'Check the entry rules'], 'a country the rules don’t know');
eq(says('at'), ['need', 'Visa: apply by 27 Feb', 'You need a visa: apply by Sat 27 Feb, 6 weeks before the trip'], 'a visa: six weeks before');
eq(says('tr'), ['need', 'Visa: apply by 20 Mar', 'You need an online visa: apply by Sat 20 Mar, 3 weeks before the trip'], 'an online one: three');
eq([on('at', {}, { today: d('2027-02-27') }).state, on('at', {}, { today: d('2027-02-28') }).state], ['need', 'late'], 'the last day to apply, and the day after');
eq(says('at', {}, { today: d('2027-03-01') })[1], 'Too late for a visa', 'too late');
eq([on('at').entry.name, on('va').entry.area, on('gb').entry.area], ['Schengen countries', SCHENGEN, 'gb'], 'the Schengen countries are one, with the Vatican in them');

console.log('\nwhat the user says');
const have = (until: string) => ({ [SCHENGEN]: own('have', { until: d(until) }) });
eq(says('at', have('2027-04-18')), ['have', 'You have a visa', 'Your visa is valid until 18 Apr 2027'], 'a visa that is valid to the last day');
eq(says('at', have('2027-04-17')), ['need', 'Visa: apply by 27 Feb', 'Your visa ends on 17 Apr 2027, before the trip does. You need a visa: apply by Sat 27 Feb, 6 weeks before the trip'], 'one that ends before the trip counts as none');
eq(on('at', { [SCHENGEN]: own('rules', { weeks: 12 }) }).by, OUT - 12 * 7 * DAY, 'weeks of their own');
eq([on('at', { [SCHENGEN]: own('applied') }).state, on('at', { [SCHENGEN]: own('free') }).state, on('rs', { rs: own('visa') }).state, on('at', { [SCHENGEN]: own('no') }).state], ['applied', 'free', 'need', 'no'], 'applied, needs none, needs one, won’t go there');
eq([on('de', { de: own('no') }).state, on('at', { de: own('no') }).state], ['no', 'need'], 'of one Schengen country: of that one alone');
eq([on('al', have('2027-05-01')).state, on('al', have('2027-04-01')).state, on('gb', have('2027-05-01')).state], ['maybe', 'need', 'need'], 'their Schengen visa may do in Albania while it lasts, and doesn’t in Britain');
eq([on('at', {}, { passport: 'at' }).state, on('de', {}, { passport: 'at' }).state, on('gb', {}, { passport: 'at' }).state], ['free', 'free', 'need'], 'a passport of a Schengen country is good in all of them');
eq([says('at', {}, { home: 'at' })[2], on('de', {}, { home: 'at' }).state, says('tr', {}, { home: 'tr' })[2]], ['You live in one of them', 'free', 'You live there'], 'who lives there gets in');
const one = { ...WORLD, no: { word: 'refused' as Word, days: null } };
eq([on('no', have('2027-05-01'), { world: one }).state, on('at', have('2027-05-01'), { world: one }).state], ['refused', 'have'], 'one Schengen country that is closed stands apart, whatever visa one has for the others');
eq(on('no', { [SCHENGEN]: own('no') }, { world: { ...WORLD, no: { word: 'free' as Word, days: null } } }).state, 'no', '“I won’t go there” holds for the one that stands apart, too');

const known = (said: OwnRules = {}, passport = 'xx') => { const entry = entries(passport, WORLD, said, null); return Object.fromEntries(['at', 'cz', 'de', 'gb', 'rs', 'tr', 'al'].map((c) => [c, entry(c, NAMES[c] ?? c)])); };
eq(visasOf(known(), ['at', 'rs', 'cz', 'gb'], { out: OUT, back: BACK }, TODAY).map((v) => v.entry.area), [SCHENGEN, 'gb', 'rs'], 'a trip: each area once, the worst first');
eq([visasOf(known(), ['at'], { out: TODAY, back: BACK }, TODAY), visasOf(null, ['at'], { out: OUT, back: BACK }, TODAY)], [[], []], 'nothing once it has begun, or without a passport');

console.log('\nplans and weeks');
const place = (key: number, name: string, country: string, lat: number, lon: number): City => ({ key, name, country, countryName: NAMES[country] ?? country, lat, lon });
const WIEN = place(1, 'Wien', 'at', 48.2, 16.37), SUBOTICA = place(2, 'Subotica', 'rs', 46.1, 19.67), BUDAPEST = place(3, 'Budapest', 'hu', 47.5, 19.04), NOVI_SAD = place(4, 'Novi Sad', 'rs', 45.25, 19.85);
let n = 0;
const show = (day: string, city: City, plays = 100, way: Partial<Way> = {}): TripConcert => {
  n++;
  return {
    id: n, who: `Band ${n}`, what: null, day: d(day), last: d(day), city, venue: 'Hall', status: 'NONE', delisted: false, acts: [{ id: n, favorite: false, plays }], ticket: null,
    way: { by: 'air', hours: 3.5, hoursOut: 3.5, euros: 70, basis: 'fare', from: 'LIS', to: 'XXX', lands: null, airportKm: 18, fareDays: null, ahead: 1, ...way },
  };
};
const tripRules = (said: OwnRules = {}, today = TODAY): TripRules => {
  const entry = entries('xx', WORLD, said, null);
  return { ...DEFAULT_LIMITS, rideHours: 6, nearHours: 4, today, going: [], visas: Object.fromEntries(['at', 'rs', 'hu', 'sk'].map((c) => [c, entry(c, NAMES[c] ?? c)])) };
};
const list = [show('2027-04-13', SUBOTICA), show('2027-04-15', BUDAPEST, 5000), show('2027-04-17', NOVI_SAD)];
const cities = (r: TripRules, must = [list[0]]) => versions(list, r, must).find((v) => v.length === 'week')!.plan?.picks.map((c) => c.city.name);
eq(cities(tripRules()), ['Subotica', 'Budapest'], 'in time for a visa: the plan crosses the border');
eq(cities(tripRules({}, d('2027-03-15'))), ['Subotica', 'Novi Sad'], 'too late for one: it adds no concert there');
eq(cities(tripRules({ [SCHENGEN]: own('no') })), ['Subotica', 'Novi Sad'], 'nor one in a country they won’t go to');
eq(cities(tripRules({}, d('2027-03-15')), [list[1]]), ['Subotica', 'Budapest'], 'but around a concert there, it plans the trip all the same');
const late = tripRules({}, d('2027-03-15'));
const plan = versions(list, late, [list[0]]).find((v) => v.length === 'week')!.plan!;
eq(otherConcerts(list, plan, late).map((s) => [s.concert.city.name, s.visa?.state]), [['Budapest', 'late']], 'it is among the other concerts, with the word on it');
eq(otherConcerts(list, plan, tripRules({ [SCHENGEN]: own('no') })), [], 'not when they won’t go there');
const border = { out: OUT, back: BACK, picks: [show('2027-04-13', NOVI_SAD, 100, { to: 'VIE', lands: 'at' })] };
eq(visasFor(border, tripRules()).map((v) => v.entry.area), [SCHENGEN, 'rs'], 'an airport across the border counts');

{
  const far = [show('2027-04-13', WIEN), show('2027-04-15', BUDAPEST), show('2027-05-11', SUBOTICA), show('2027-05-13', NOVI_SAD)];
  const weeks = (said: OwnRules, easy = false) => goodWeeks(far, tripRules(said), [], new Set(), easy).map((p) => [p.picks[0].city.name, visasFor(p, tripRules(said))[0].state]);
  eq(AHEAD_DAYS < 90 && weeks({}).sort(), [['Subotica', 'free'], ['Wien', 'need']], 'good weeks with a visa and without');
  eq(weeks({ [SCHENGEN]: own('rules', { weeks: 20 }) }), [['Subotica', 'free'], ['Wien', 'late']], 'too late for a visa: last');
  eq(weeks({}, true), [['Subotica', 'free']], 'only where it takes no new visa');
  eq(weeks({ [SCHENGEN]: own('no') }), [['Subotica', 'free']], 'none where they won’t go');
  eq(weeks({ [SCHENGEN]: own('have', { until: d('2027-04-20') }) }, true).sort(), [['Subotica', 'free'], ['Wien', 'have']], 'a visa they have is no new one');
}
{
  // Two weeks on the same days, and one of them needs a visa
  const both = [show('2027-04-13', WIEN, 9000), show('2027-04-15', BUDAPEST, 9000), show('2027-04-14', SUBOTICA), show('2027-04-16', NOVI_SAD)];
  const shown = (r: TripRules, known: TripConcert[] = [], easy = false) => goodWeeks(both, r, [], new Set(known.map((c) => c.id)), easy);
  const named = (weeks: ReturnType<typeof shown>) => weeks.map((p) => p.picks.map((c) => c.city.name).join('+'));
  const r = tripRules({ [SCHENGEN]: own('rules', { weeks: 20 }) });
  const [sure, late] = shown(r);
  eq(named([sure, late]), ['Subotica+Novi Sad', 'Wien+Budapest'], 'one that is too late may be on the days of another');
  eq([named(shown(r, turnedDownWith(late, [sure, late], both, r))), named(shown(r, turnedDownWith(sure, [sure, late], both, r)))], [['Subotica+Novi Sad'], ['Wien+Budapest']], 'turned down, either leaves the other');
  eq(named(shown(r, [...turnedDownWith(late, [sure, late], both, r), ...turnedDownWith(sure, [sure, late], both, r)])), [], 'and both can be');
  const [easy] = shown(tripRules(), [], true);
  eq([named([easy]), named(shown(tripRules(), turnedDownWith(easy, [easy], both, tripRules(), true)))], [['Subotica+Novi Sad'], ['Wien+Budapest']], 'turned down among those without a new visa: the one with a visa was never seen, and comes');
}
{
  // What isn't shown on the days of a week goes with it
  const BEOGRAD = place(5, 'Beograd', 'rs', 44.8, 20.46);
  const r = tripRules({ [SCHENGEN]: own('rules', { weeks: 20 }) });
  const named = (weeks: ReturnType<typeof goodWeeks>) => weeks.map((p) => p.picks.map((c) => c.city.name).join('+'));
  const after = (concerts: TripConcert[]) => {
    const weeks = goodWeeks(concerts, r);
    return [named(weeks), named(goodWeeks(concerts, r, [], new Set(turnedDownWith(weeks[0], weeks, concerts, r).map((c) => c.id))))];
  };
  eq(after([show('2027-04-13', SUBOTICA), show('2027-04-15', NOVI_SAD), show('2027-04-15', BUDAPEST)]), [['Subotica+Novi Sad'], []], 'turned down: nor does one come that takes a visa, with a concert that was in no week');
  const both = [show('2027-04-13', SUBOTICA), show('2027-04-15', NOVI_SAD), show('2027-04-14', WIEN), show('2027-04-16', BUDAPEST)];
  const closed = tripRules({ [SCHENGEN]: own('no') });
  const [week] = goodWeeks(both, closed);
  const known = new Set(turnedDownWith(week, [week], both, closed).map((c) => c.id));
  eq([named([week]), named(goodWeeks(both, tripRules({ [SCHENGEN]: own('have', { until: d('2027-12-31') }) }), [], known))], [['Subotica+Novi Sad'], ['Subotica+Budapest']], 'where they won’t go, nothing is turned down: it comes when they will');
  const favorite = show('2027-04-13', BUDAPEST);
  favorite.acts[0].favorite = true;
  eq(after([show('2027-04-13', NOVI_SAD), show('2027-04-15', BEOGRAD, 5000), show('2027-04-15', SUBOTICA), favorite]), [['Novi Sad+Beograd', 'Budapest+Subotica'], ['Budapest+Subotica']], 'nor one with a concert that one needing a visa has, too');
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
