/** Which new concerts a user is told about, and in what words (#9): npx tsx tests/news-rules.test.ts */
import { activeRules, DEFAULT_NEWS_RULES, fitsRules, onlyFavorites, parseNewsRules, type NewsRules } from '@/lib/newsRules';
import { digestMessage } from '@/lib/newsDigest';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};

const rules = (r: Partial<NewsRules>): NewsRules => ({ ...DEFAULT_NEWS_RULES, ...r });
type C = Parameters<typeof digestMessage>[0][number] & Parameters<typeof fitsRules>[0];
let id = 0;
const artist = (name: string, playcount = 0, favorite = false, followed = true) => ({ isPrimary: false, artist: { id: ++id, name, playcount, favorite, followed } });
const concert = (artists: ReturnType<typeof artist>[], c: Partial<C> = {}): C => ({
  eventName: 'Tour 2027', dateStart: Date.UTC(2027, 2, 12) / 1000, artists,
  distanceKm: 800, countryObj: { code: 'DE' }, cityMapping: { originalCity: 'Berlin', coordsCheckedAt: null }, ...c,
});

console.log('\n== which concerts fit ==');
{
  const plain = concert([artist('A')]);
  const fav = concert([artist('A'), artist('B', 0, true)], { distanceKm: 9000, countryObj: { code: 'US' } });
  const fits = (r: Partial<NewsRules>, c = plain) => fitsRules(c, rules(r));
  eq(fits({}), true, 'by default everything on the list');
  for (const others of ['all', 'some', 'none'] as const) eq(fits({ others }, fav), true, `a favorite, wherever it plays, with the others: ${others}`);
  eq(fits({ others: 'none' }), false, 'no others');
  eq(fits({ others: 'some', countries: ['de'] }), true, 'in a chosen country');
  eq(fits({ others: 'some', countries: ['fr'] }), false, 'in another one');
  eq(fits({ others: 'some', km: 1000 }), true, 'close enough');
  eq(fits({ others: 'some', km: 500 }), false, 'too far');
  eq(fits({ others: 'some', countries: ['de'], km: 500 }), true, 'too far, but in a chosen country: one is enough');
  eq(fits({ others: 'some', countries: ['fr'], km: 1000 }), true, 'in another country, but close enough');
  eq(fits({ others: 'some' }), false, 'some, and none chosen');
  const nowhere = (coordsCheckedAt: number | null) => concert([artist('A')], { distanceKm: null, cityMapping: { originalCity: 'Berlin', coordsCheckedAt } });
  eq(fits({ others: 'some', km: 500 }, nowhere(null)), true, 'a city not looked up yet might be close');
  eq(fits({ others: 'some', km: 500 }, nowhere(5)), false, 'one nobody can find is not');
  eq(fits({ others: 'some', countries: ['fr'] }, nowhere(null)), false, 'and without a distance to keep to it does not matter');
}

console.log('\n== the conditions as they count today ==');
{
  const r = rules({ others: 'some', countries: ['de', 'fr'], km: 500 });
  eq(activeRules(r, { countries: ['de'], hasHome: true }), { ...r, countries: ['de'] }, 'a country the user turned off says nothing');
  eq(activeRules(r, { countries: null, hasHome: false }), { ...r, km: null }, 'nor does a distance without a home city; without a list of countries each one counts');
  eq(onlyFavorites(activeRules(r, { countries: ['us'], hasHome: false })), true, 'nothing left: the favorites only');
  eq([rules({}), rules({ others: 'none' }), rules({ others: 'some', km: 300 })].map(onlyFavorites), [false, true, false], 'who hears about favorites only');
}

console.log('\n== conditions from outside ==');
{
  const ok = { bell: true, telegram: false, others: 'some', countries: ['de', 'de', 'fr'], km: 500 };
  eq(parseNewsRules(ok), { ...ok, countries: ['de', 'fr'] }, 'good ones, each country once');
  eq(parseNewsRules({ ...ok, km: null, extra: 1 }), { ...ok, countries: ['de', 'fr'], km: null }, 'no distance; what is unknown is dropped');
  const bad = [null, 'x', {}, { ...ok, bell: 'yes' }, { ...ok, others: 'few' }, { ...ok, countries: 'de' }, { ...ok, countries: ['DEU'] }, { ...ok, km: 501 }, { ...ok, km: undefined }];
  eq(bad.map(parseNewsRules), bad.map(() => null), 'anything else is refused');
}

console.log('\n== the message ==');
{
  const salt = (n: number) => Array.from({ length: n }, () => concert([artist('Vow of Salt', 900, true), artist('Zed', 2000)]));
  const by = (name: string, plays: number, n = 1) => Array.from({ length: n }, () => concert([artist(name, plays)]));
  eq(digestMessage(by('Pale Harbour', 5)), 'New concert: Pale Harbour, Berlin, 12 Mar 2027.', 'one concert: which one');
  eq(digestMessage(salt(1)), 'New concert of a favorite: Vow of Salt, Berlin, 12 Mar 2027.', 'one of a favorite, who is named although another is played more');
  eq(digestMessage([...by('Low', 1), ...by('High', 50, 2)]), '3 new concerts: High (2) and Low.', 'the most played first');
  eq(digestMessage([...salt(2), concert([artist('Ember', 1000, true)])]), '3 new concerts of your favorites: Ember and Vow of Salt (2).', 'only favorites');
  eq(digestMessage([...by('E', 1), ...by('D', 2), ...by('C', 3), ...by('B', 4), ...by('A', 5), ...salt(11)]),
    '16 new concerts. Favorites: Vow of Salt (11). Also: A, B, C and 2 more.', 'favorites first, and no endless list');
  eq(digestMessage([...by('D', 2), ...by('C', 3), ...by('B', 4), ...by('A', 5)]), '4 new concerts: A, B, C and D.', '"and 1 more" is not said: the name fits as well');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
