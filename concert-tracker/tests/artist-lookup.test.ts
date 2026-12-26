/**
 * Whom a typed name means, and the artist it becomes (lib/artistLookup.ts, #350). MusicBrainz is played by tests/fake-provider.ts.
 *
 *   npx tsx tests/artist-lookup.test.ts
 */
import './require-test-db';
import { artistByMbid, lookUpArtist, PATIENCE } from '@/lib/artistLookup';
import { prisma } from '@/lib/prisma';
import { followArtist } from '@/lib/userArtists';
import { FakeProvider } from './fake-provider';

const P = '__test_lookup_';
const now = Math.floor(Date.now() / 1000);
let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v)?.replaceAll(P, ''));
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};
const id = (n: number) => `dddddddd-0350-4000-8000-${String(n).padStart(12, '0')}`;
const musicbrainz = new FakeProvider();
console.warn = () => {};

const GEORGIAN = [{ name: 'Мгзавреби __test_lookup_', locale: 'ru', type: 'Artist name', primary: true }, { name: `${P}Mgzavrebi`, locale: 'en', type: 'Artist name', primary: true }];
/** One of its artists, in the search and by itself. */
const theirs = (n: number, name: string, more = {}) => ({ id: id(n), name, score: 100, aliases: [], tags: [], genres: [], relations: [], ...more });
const has = (...all: ReturnType<typeof theirs>[]) => {
  musicbrainz.answers('unreachable');
  musicbrainz.answer = (url) => {
    if (url.searchParams.has('query')) return { json: { artists: all } };
    const one = all.find((a) => url.pathname.endsWith(a.id));
    return one ? { json: one } : { status: 404, json: { error: 'Not Found' } };
  };
};
const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: now, updatedAt: now } })).id;
const artist = (name: string) => prisma.artist.findUnique({ where: { name: P + name } });

const awake = setInterval(() => {}, 1000); // a provider that is silent leaves Node with nothing to wait for

async function main() {
  const [fan, friend] = [await user('fan'), await user('friend')];

  console.log('— whom a name means —');
  const gojiras = [theirs(1, `${P}Gojira`, { disambiguation: 'French metal' }), theirs(2, `${P}Gojira`, { score: 79, disambiguation: 'vaporwave' })];
  has(...gojiras);
  eq(await lookUpArtist(fan, `${P}gojira`), { isBusy: false, isSure: false, choices: [
    { mbid: id(1), name: 'Gojira', about: 'French metal', following: false }, { mbid: id(2), name: 'Gojira', about: 'vaporwave', following: false },
  ] }, 'two of one name, with what tells them apart');
  has(gojiras[0]);
  eq((await lookUpArtist(fan, `${P}Gojira`)).isSure, true, 'one is it');
  has();
  eq(await lookUpArtist(fan, `${P}Gojria`), { isBusy: false, isSure: false, choices: [] }, 'nobody');
  musicbrainz.answers('unreachable');
  eq(await lookUpArtist(fan, `${P}Gojira`), { isBusy: true, isSure: false, choices: [] }, 'no answer isn’t nobody');
  PATIENCE.ms = 200;
  musicbrainz.answers('silence');
  eq((await lookUpArtist(fan, `${P}Gojira`)).isBusy, true, 'nor is silence: nobody waits longer than that');
  PATIENCE.ms = 15_000;
  let busy = 11;
  musicbrainz.answer = () => (busy-- > 0 ? { status: 503, headers: { 'Retry-After': '1' } } : { json: { artists: [gojiras[0]] } });
  const from = musicbrainz.now;
  eq([(await lookUpArtist(fan, `${P}Gojira`)).isSure, (musicbrainz.now - from) / 1000 <= 15], [true, true], 'while it is busy it is asked every second');

  console.log('— the artist it becomes —');
  has(theirs(3, `მგზავრები ${P}`, { aliases: GEORGIAN, area: { name: 'Georgia' } }));
  const first = await artistByMbid(fan, id(3), `${P}Mgzavrebi`);
  const kept = await artist('Mgzavrebi');
  eq([first, kept?.mbid, kept?.mbidSource, kept?.mbidCheckedAt], [{ id: kept?.id, created: true }, id(3), 'musicbrainz', null], 'a new one, with its MBID, in the letters that were typed');
  await followArtist(friend, { artistId: kept!.id });
  const asked = musicbrainz.asked.length;
  eq([await artistByMbid(fan, id(3), `Мгзавреби ${P}`), musicbrainz.asked.length], [{ id: kept!.id, created: false }, asked], 'whoever types another name of theirs gets the same one, and nobody is asked');
  eq([(await lookUpArtist(friend, `Мгзавреби ${P}`)).choices[0], (await lookUpArtist(fan, `Мгзавреби ${P}`)).choices[0].following], [{ mbid: id(3), name: 'Mgzavrebi', about: 'Georgia', following: true }, false], 'the choice has the name we have, and says who follows them');

  has(theirs(4, `${P}Rush`));
  await lookUpArtist(fan, `${P}Rush`);
  musicbrainz.answers('unreachable');
  const all = await Promise.all(Array.from({ length: 8 }, () => artistByMbid(fan, id(4), `${P}Rush`)));
  eq([new Set(all.map((a) => typeof a === 'object' && a.id)).size, all.filter((a) => typeof a === 'object' && a.created).length], [1, 1], 'eight at the same moment make one artist, and what the look-up has said isn’t asked again');

  const both = theirs(8, `ქარი ${P}`, { aliases: [{ name: `${P}Kari`, locale: 'en', type: 'Artist name', primary: true }, { name: `Кари ${P}`, locale: 'ru', type: 'Artist name', primary: true }] });
  has(both);
  await lookUpArtist(fan, `${P}Kari`);
  const alphabets = await Promise.all(Array.from({ length: 8 }, (_, i) => artistByMbid(fan, id(8), i % 2 ? `${P}Kari` : `Кари ${P}`)));
  eq([new Set(alphabets.map((a) => typeof a === 'object' && a.id)).size, await prisma.artist.count({ where: { mbid: id(8) } })], [1, 1], 'also when half of them type another alphabet');

  console.log('— when there are two of them here —');
  const old = (name: string, more: object) => prisma.artist.create({ data: { name: P + name, mbid: id(9), mbidSource: 'musicbrainz', createdAt: now, updatedAt: now, ...more } });
  const [few, many] = [await old('Dusk', {}), await old('Dusk (GE)', {})];
  await followArtist(friend, { artistId: many.id });
  has(theirs(9, `${P}Dusk`));
  const offers = async (who: number) => (await lookUpArtist(who, `${P}Dusk`)).choices.map((c) => [c.name, c.following])[0];
  eq([await offers(fan), await artistByMbid(fan, id(9), `${P}Dusk`)], [['Dusk (GE)', false], { id: many.id, created: false }], 'the one offered is the one that is followed: whom most follow');
  await followArtist(fan, { artistId: few.id });
  eq([await offers(fan), await offers(friend)], [['Dusk', true], ['Dusk (GE)', true]], 'or whom the user follows already');

  console.log('— when an MBID is from before anybody checked them —');
  const legacy = await prisma.artist.create({ data: { name: `${P}Stranger`, mbid: id(10), createdAt: now, updatedAt: now } });
  await followArtist(fan, { artistId: legacy.id });
  has(theirs(10, `${P}Ember`));
  eq((await lookUpArtist(fan, `${P}Ember`)).choices[0], { mbid: id(10), name: 'Ember', about: null, following: false }, 'it may be a stranger’s: nobody is offered for it');
  const ember = await artistByMbid(fan, id(10), `${P}Ember`);
  eq([typeof ember === 'object' && ember.created, (await artist('Ember'))?.id !== legacy.id], [true, true], 'nor followed');

  console.log('— when the name is here already —');
  has(...gojiras);
  await artistByMbid(fan, id(1), `${P}Gojira`);
  eq([await artistByMbid(fan, id(2), `${P}Gojira`), (await artist('Gojira'))?.mbid], ['namesake', id(1)], 'with another MBID: a name is one artist’s');
  const bare = (name: string) => prisma.artist.create({ data: { name: P + name, mbidCheckedAt: 5, createdAt: now, updatedAt: now } });
  const [lone, loved] = [await bare('Lone'), await bare('Loved')];
  await followArtist(friend, { artistId: loved.id });
  has(theirs(5, `${P}Lone`), theirs(6, `${P}Loved`));
  eq([await artistByMbid(fan, id(5), `${P}Lone`), (await artist('Lone'))?.mbid], [{ id: lone.id, created: false }, id(5)], 'without one, and nobody’s: it is this one now');
  eq([await artistByMbid(fan, id(6), `${P}Loved`), (await artist('Loved'))?.mbid], [{ id: loved.id, created: false }, null], 'somebody follows it: who that is isn’t for others to say');
  const before = { imageUrl: 'https://example.com/1.jpg', imageSource: 'fanart', imageCheckedAt: 5, spotifyId: 'x'.repeat(22), spotifyIdSource: 'musicbrainz', spotifyCheckedAt: 5 };
  const aged = await prisma.artist.create({ data: { name: `${P}Aged`, mbid: id(13), ...before, createdAt: now, updatedAt: now, search: { create: { nextAt: 5, answeredAt: 5 } } } });
  const same = await prisma.artist.create({ data: { name: `${P}Same`, mbid: id(17), ...before, createdAt: now, updatedAt: now, search: { create: { nextAt: 5, answeredAt: 5 } } } });
  has(theirs(14, `${P}Aged`), theirs(17, `${P}Same`));
  await artistByMbid(fan, id(14), `${P}Aged`);
  const anew = await prisma.artist.findUniqueOrThrow({ where: { id: aged.id }, include: { search: true } });
  eq([anew.mbid, ...Object.keys(before).map((k) => anew[k as keyof typeof before]), anew.search], [id(14), ...Array(7).fill(null)], 'nobody’s, with an old MBID: nothing stays of whoever that was, and they are searched for at once');
  await lookUpArtist(fan, `${P}Same`);
  await artistByMbid(fan, id(17), `${P}Same`);
  const still = await prisma.artist.findUniqueOrThrow({ where: { id: same.id }, include: { search: true } });
  eq([still.mbidSource, ...Object.keys(before).map((k) => still[k as keyof typeof before]), still.search?.answeredAt], ['musicbrainz', ...Object.values(before), 5], 'or with this very one: all of it stays');
  const taken = await prisma.artist.create({ data: { name: `${P}Taken`, mbid: id(15), createdAt: now, updatedAt: now } });
  await followArtist(friend, { artistId: taken.id });
  has(theirs(16, `${P}Taken`), theirs(15, `${P}Taken`));
  await lookUpArtist(fan, `${P}Taken`);
  eq([await artistByMbid(fan, id(16), `${P}Taken`), await artistByMbid(fan, id(15), `${P}Taken`)], ['namesake', { id: taken.id, created: false }], 'somebody’s, with an old MBID: it is that one and no other');

  const nobody = await prisma.artist.create({ data: { name: `${P}Nobody`, mbidSource: 'none', createdAt: now, updatedAt: now } });
  await followArtist(friend, { artistId: nobody.id });
  has(theirs(11, `${P}Nobody`));
  eq([await artistByMbid(fan, id(11), `${P}Nobody`), (await artist('Nobody'))?.mbid], ['namesake', null], 'whoever follows it said that it is none of those: it isn’t this one');
  await prisma.userArtist.deleteMany({ where: { artistId: nobody.id } });
  eq([await artistByMbid(fan, id(11), `${P}Nobody`), (await artist('Nobody'))?.mbid], [{ id: nobody.id, created: false }, id(11)], 'until nobody wants it any more');

  console.log('— when it wants to be left alone —');
  const at = Math.floor(musicbrainz.now / 1000);
  await prisma.providerCooldown.create({ data: { provider: 'musicbrainz', nextAttemptAt: at + 600, reason: 'made up', updatedAt: at } });
  const quiet = musicbrainz.asked.length;
  eq([(await lookUpArtist(fan, `${P}Later`)).isBusy, await artistByMbid(fan, id(12), `${P}Later`), musicbrainz.asked.length - quiet], [true, 'busy', 0], 'a pause of the jobs holds for users, too');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'musicbrainz' } });
  musicbrainz.answer = () => ({ status: 503, headers: { 'Retry-After': '900' } });
  eq([(await lookUpArtist(fan, `${P}Later`)).isBusy, (await prisma.providerCooldown.findFirst({ where: { provider: 'musicbrainz' } })) !== null], [true, true], 'and what it tells a user holds for the jobs');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'musicbrainz' } });

  const start = musicbrainz.now;
  musicbrainz.answer = () => ({ status: 503, headers: { 'Retry-After': '25' } });
  eq([(await lookUpArtist(fan, `${P}Later`)).isBusy, (musicbrainz.now - start) / 1000 < 5, (await prisma.providerCooldown.findFirst({ where: { provider: 'musicbrainz' } }))!.nextAttemptAt - Math.floor(start / 1000) >= 25], [true, true, true], 'one longer than a person waits isn’t waited out, but kept');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'musicbrainz' } });

  console.log('— when it can’t be known —');
  has();
  eq([await artistByMbid(fan, id(7), `${P}Gone`), await artist('Gone')], ['unknown', null], 'nobody has that MBID: nothing is stored');
  musicbrainz.answers('unreachable');
  eq([await artistByMbid(fan, id(7), `${P}Gone`), await artist('Gone')], ['busy', null], 'nor without an answer');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    clearInterval(awake);
    await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
    await prisma.artist.deleteMany({ where: { name: { contains: P } } });
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  });
