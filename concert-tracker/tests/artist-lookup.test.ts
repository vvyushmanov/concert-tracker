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
  const first = await artistByMbid(id(3), `${P}Mgzavrebi`);
  const kept = await artist('Mgzavrebi');
  eq([first, kept?.mbid, kept?.mbidSource, kept?.mbidCheckedAt], [{ id: kept?.id, created: true }, id(3), 'musicbrainz', null], 'a new one, with its MBID, in the letters that were typed');
  await followArtist(friend, { artistId: kept!.id });
  const asked = musicbrainz.asked.length;
  eq([await artistByMbid(id(3), `Мгзавреби ${P}`), musicbrainz.asked.length], [{ id: kept!.id, created: false }, asked], 'whoever types another name of theirs gets the same one, and nobody is asked');
  eq([(await lookUpArtist(friend, `Мгзавреби ${P}`)).choices[0], (await lookUpArtist(fan, `Мгзавреби ${P}`)).choices[0].following], [{ mbid: id(3), name: 'Mgzavrebi', about: 'Georgia', following: true }, false], 'the choice has the name we have, and says who follows them');

  has(theirs(4, `${P}Rush`));
  await lookUpArtist(fan, `${P}Rush`);
  musicbrainz.answers('unreachable');
  const all = await Promise.all(Array.from({ length: 8 }, () => artistByMbid(id(4), `${P}Rush`)));
  eq([new Set(all.map((a) => typeof a === 'object' && a.id)).size, all.filter((a) => typeof a === 'object' && a.created).length], [1, 1], 'eight at the same moment make one artist, and what the look-up has said isn’t asked again');

  console.log('— when the name is here already —');
  has(...gojiras);
  await artistByMbid(id(1), `${P}Gojira`);
  eq([await artistByMbid(id(2), `${P}Gojira`), (await artist('Gojira'))?.mbid], ['namesake', id(1)], 'with another MBID: a name is one artist’s');
  const bare = (name: string) => prisma.artist.create({ data: { name: P + name, mbidCheckedAt: 5, createdAt: now, updatedAt: now } });
  const [lone, loved] = [await bare('Lone'), await bare('Loved')];
  await followArtist(friend, { artistId: loved.id });
  has(theirs(5, `${P}Lone`), theirs(6, `${P}Loved`));
  eq([await artistByMbid(id(5), `${P}Lone`), (await artist('Lone'))?.mbid], [{ id: lone.id, created: false }, id(5)], 'without one, and nobody’s: it is this one now');
  eq([await artistByMbid(id(6), `${P}Loved`), (await artist('Loved'))?.mbid], [{ id: loved.id, created: false }, null], 'somebody follows it: who that is isn’t for others to say');

  console.log('— when it can’t be known —');
  has();
  eq([await artistByMbid(id(7), `${P}Gone`), await artist('Gone')], ['unknown', null], 'nobody has that MBID: nothing is stored');
  musicbrainz.answers('unreachable');
  eq([await artistByMbid(id(7), `${P}Gone`), await artist('Gone')], ['busy', null], 'nor without an answer');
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
