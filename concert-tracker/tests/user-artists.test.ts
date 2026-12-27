/**
 * Integration test for lib/userArtists (follow / favorites / unfollow / search).
 *   npx tsx tests/user-artists.test.ts
 */
import './require-test-db';
import { prisma } from '@/lib/prisma';
import { followArtist, setFavorite, unfollowArtist, searchArtists } from '@/lib/userArtists';

const P = '__test_ua_';
const now = Math.floor(Date.now() / 1000);
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

const created = { users: [] as number[], artists: [] as number[] };

async function main() {
  const user = await prisma.user.create({ data: { username: P + 'user', hashedPassword: 'x', createdAt: now, updatedAt: now } });
  created.users.push(user.id);
  const userId = user.id;

  // Pre-existing artist to follow by id
  const known = await prisma.artist.create({ data: { name: P + 'KnownBand', createdAt: now, updatedAt: now } });
  created.artists.push(known.id);

  console.log('— followArtist —');
  const r1 = await followArtist(userId, { name: P + 'NewBand' });
  check(r1.ok, 'follow by name (new) succeeds & creates the Artist');
  check(r1.ok && r1.created === true, 'follow by name (new) reports created=true (triggers metadata enrich)');
  if (r1.ok) created.artists.push(r1.artist.id);
  const created1 = await prisma.userArtist.count({ where: { userId } });
  check(created1 === 1, `1 UserArtist row after first follow (got ${created1})`);

  const r1again = await followArtist(userId, { name: P + 'NewBand' });
  check(r1again.ok, 'follow same name again is idempotent (no error)');
  check(r1again.ok && r1again.created === false, 'following an existing-name artist reports created=false');
  const created2 = await prisma.userArtist.count({ where: { userId } });
  check(created2 === 1, `still 1 UserArtist row (idempotent, got ${created2})`);

  const source = async (name: string) => (await prisma.artist.findUniqueOrThrow({ where: { name: P + name }, select: { mbidSource: true } })).mbidSource;
  const nobody = await followArtist(userId, { name: P + 'Nobody', noneOfThese: true });
  await followArtist(userId, { name: P + 'NewBand', noneOfThese: true });
  check((await source('Nobody')) === 'none' && (await source('NewBand')) === null, 'none of those of that name: kept with a new artist, not with one we have');
  if (nobody.ok) created.artists.push(nobody.artist.id);
  await prisma.userArtist.deleteMany({ where: { userId, artist: { name: P + 'Nobody' } } });

  const r2 = await followArtist(userId, { artistId: known.id });
  check(r2.ok, 'follow by artistId succeeds');
  check(r2.ok && r2.created === false, 'follow by artistId reports created=false');
  check((await prisma.userArtist.count({ where: { userId } })) === 2, 'now 2 followed');

  console.log('— the same follow several times at once (#68) —');
  // Without the retry most of these fail: they all look first, then insert.
  for (let round = 0; round < 3; round++) {
    const name = `${P}Rush ${round}`;
    const other = await prisma.user.create({ data: { username: `${P}user ${round}`, hashedPassword: 'x', createdAt: now, updatedAt: now } });
    created.users.push(other.id);
    const all = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => followArtist(i % 2 ? userId : other.id, { name })));
    const row = await prisma.artist.findUnique({ where: { name } });
    if (row) created.artists.push(row.id);
    const good = all.flatMap((r) => (r.status === 'fulfilled' && r.value.ok ? [r.value] : []));
    check(good.length === 8, `round ${round}: all 8 succeed (got ${good.length})`);
    check(good.filter((r) => r.created).length === 1, 'exactly one of them created the artist');
    check(!!row && (await prisma.userArtist.count({ where: { artistId: row.id } })) === 2, 'each of the two users follows it once');
  }
  await prisma.userArtist.deleteMany({ where: { userId, artist: { name: { startsWith: `${P}Rush` } } } });

  const rNone = await followArtist(userId, {});
  check(!rNone.ok && rNone.status === 400, 'follow with neither id nor name → 400');
  const rMissing = await followArtist(userId, { artistId: 999999999 });
  check(!rMissing.ok && rMissing.status === 404, 'follow non-existent artistId → 404');

  console.log('— searchArtists —');
  check((await searchArtists(userId, 'a')).length === 0, 'query < 2 chars returns []');
  const found = await searchArtists(userId, P + 'known'); // lowercase → case-insensitive contains
  check(found.some((a) => a.id === known.id && a.following === true), 'search finds KnownBand case-insensitively, following=true');
  const foundNew = await searchArtists(userId, P + 'New');
  check(foundNew.some((a) => a.following === true), 'NewBand shows following=true');

  console.log('— setFavorite —');
  const row = (who: number, artistId: number) => prisma.userArtist.findUnique({ where: { userId_artistId: { userId: who, artistId } } });
  const newBand = (await prisma.artist.findUniqueOrThrow({ where: { name: P + 'NewBand' } })).id;
  const stranger = created.artists[created.artists.length - 1]; // one of the "Rush" bands: no longer followed
  const fan = created.users[1];
  await prisma.userArtist.create({ data: { userId: fan, artistId: known.id, createdAt: now, updatedAt: now } });
  await prisma.userArtist.updateMany({ where: { userId, artistId: known.id }, data: { createdAt: 1000 } });
  check((await row(userId, known.id))?.favorite === false, 'a follow is no favorite');
  check((await setFavorite(userId, [known.id, newBand, stranger], true)) === 2, 'two of three are followed, and marked');
  check(!!(await row(userId, known.id))?.favorite && !!(await row(userId, newBand))?.favorite, 'both are favorites now');
  check((await row(userId, stranger)) === null, 'marking follows nobody');
  check((await row(fan, known.id))?.favorite === false, "another user's follow of the same artist is not marked");
  check((await row(userId, known.id))?.createdAt === 1000, '"followed since" stays: news count from it');
  await followArtist(userId, { artistId: known.id });
  check(!!(await row(userId, known.id))?.favorite, 'following again keeps the mark');
  await setFavorite(userId, [newBand], false);
  check((await row(userId, newBand))?.favorite === false && !!(await row(userId, known.id))?.favorite, 'the mark comes off one of them');

  console.log('— unfollowArtist —');
  await unfollowArtist(userId, known.id);
  check((await prisma.userArtist.count({ where: { userId } })) === 1, 'unfollow removes the row');
  const afterUnfollow = await searchArtists(userId, P + 'known');
  check(afterUnfollow.some((a) => a.id === known.id && a.following === false), 'KnownBand now shows following=false');
  await followArtist(userId, { artistId: known.id });
  check((await row(userId, known.id))?.favorite === false, 'the mark went with the follow');
  await unfollowArtist(userId, known.id);
  await unfollowArtist(userId, known.id); // idempotent
  check((await prisma.userArtist.count({ where: { userId } })) === 1, 'unfollow again is idempotent');
  check((await prisma.unfollowedPlays.count({ where: { userId } })) === 0, 'without numbers of Last.fm nothing is put aside');

  console.log("— Last.fm's play counts outlive the follow (#279) —");
  const numbers = { playcount: 312, playcount12month: 45, playcountAt: 1_780_000_000 };
  const follow = (who: number, artistId: number) => prisma.userArtist.upsert({
    where: { userId_artistId: { userId: who, artistId } }, update: numbers, create: { userId: who, artistId, ...numbers, createdAt: now, updatedAt: now },
  });
  const aside = (where: { userId?: number; artistId?: number }) => prisma.unfollowedPlays.count({ where });
  await follow(userId, known.id);
  await Promise.all([1, 2, 3].map(() => unfollowArtist(userId, known.id)));
  check((await row(userId, known.id)) === null && (await aside({ userId })) === 1, 'unfollowed three times at once: put aside once');
  await Promise.all([1, 2, 3].map(() => followArtist(userId, { artistId: known.id })));
  const back = await row(userId, known.id);
  check(Object.entries(numbers).every(([key, value]) => back?.[key as keyof typeof numbers] === value), `followed three times at once: they are back (${back?.playcount}, ${back?.playcount12month}, ${back?.playcountAt})`);
  check((await aside({ userId })) === 0, 'and no longer aside');

  const [leaver, gone] = [
    await prisma.user.create({ data: { username: `${P}leaver`, hashedPassword: 'x', createdAt: now, updatedAt: now } }),
    await prisma.artist.create({ data: { name: `${P}Gone`, createdAt: now, updatedAt: now } }),
  ];
  created.users.push(leaver.id);
  created.artists.push(gone.id);
  for (const [who, artistId] of [[leaver.id, known.id], [userId, gone.id]]) {
    await follow(who, artistId);
    await unfollowArtist(who, artistId);
  }
  await prisma.artist.delete({ where: { id: gone.id } });
  check((await aside({ userId })) === 0, 'they go with the artist');
  await prisma.user.delete({ where: { id: leaver.id } });
  check((await aside({ artistId: known.id })) === 0, 'and with the user');
}

main()
  .then(async () => {
    await prisma.userArtist.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.artist.deleteMany({ where: { id: { in: created.artists } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    console.log(`\n${failed === 0 ? '✅ PASS' : '❌ FAIL'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch(async (e) => {
    console.error(e);
    try {
      await prisma.userArtist.deleteMany({ where: { userId: { in: created.users } } });
      await prisma.artist.deleteMany({ where: { id: { in: created.artists } } });
      await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    } catch {}
    await prisma.$disconnect();
    process.exit(1);
  });
