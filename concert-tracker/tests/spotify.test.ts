/**
 * Integration test for Spotify (#165): connecting, collecting plays, counting them, and what
 * happens when it breaks. Spotify is tests/fake-spotify.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/spotify.test.ts
 */
import './require-test-db';
import { execFileSync } from 'node:child_process';
import { ASK_AGAIN } from '@/lib/metadata/askAgain';
import { withPlays } from '@/lib/plays';
import { prisma } from '@/lib/prisma';
import { publicOrigin } from '@/lib/publicUrl';
import { open, seal } from '@/lib/secretBox';
import { APP_KEYS, disconnect, getSpotifyState, LASTS, setCollecting, spotifyApp } from '@/lib/spotify/account';
import { followFromSpotify } from '@/lib/spotify/artists';
import { collectPlays, EVERY, nextCollection } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';
import { followArtist, unfollowArtist } from '@/lib/userArtists';
import { connect } from './connect-spotify';
import { FAKE_APP, FakeSpotify } from './fake-spotify';

const P = '__test_spotify_';
const HOUR = 3_600;
const DAY = 24 * HOUR;
const now = Math.floor(Date.now() / 1000);
const BACK = 'https://concerts.example/api/spotify/callback';

const said: string[] = [];
const log = console.log;
console.log = (...line) => (/^\[job=spotify\]/.test(String(line[0])) ? said.push(line.join(' ')) : log(...line));
console.warn = console.error = (...line) => said.push(line.map(String).join(' '));

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const saveApp = (app: typeof FAKE_APP | null) => prisma.$transaction(async (tx) => {
  await tx.setting.deleteMany({ where: { key: { in: APP_KEYS } } });
  if (app) await tx.setting.createMany({ data: [app.clientId, app.clientSecret].map((value, i) => ({ key: APP_KEYS[i], value, valueType: 'string', createdAt: now, updatedAt: now })) });
});
async function cleanup() {
  await prisma.jobRun.deleteMany({ where: { job: { in: ['spotify', 'metadata'] } } });
  await saveApp(null);
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // follows, plays, accounts and notifications too
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
}

const spotify = new FakeSpotify();

async function main() {
  const { checkSpotifyNow, runSpotify, spotifyRound } = await import('@/lib/spotify/job');
  await cleanup();
  process.env.AUTH_SECRET = 'test-secret';
  await spotify.playAll();

  const A = `${P}Alpha`;
  const B = `${P}Beta`;
  const artists: Record<string, number> = {};
  for (const name of [A, B]) artists[name] = (await prisma.artist.create({ data: { name } })).id;
  const makeUser = async (name: string, follows: Record<string, object> = { [A]: {}, [B]: {} }) => {
    const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: now, updatedAt: now } });
    for (const [artist, data] of Object.entries(follows)) await prisma.userArtist.create({ data: { userId: id, artistId: artists[artist], createdAt: now, updatedAt: now, ...data } });
    return id;
  };
  const join = async (name: string, plays: { artist: string; at: number }[], follows?: Record<string, object>, at = now) => {
    const id = await makeUser(name, follows);
    spotify.account(name).plays = plays;
    eq((await connect(id, FAKE_APP, name, BACK, at)).kind, 'ok', `${name} connects`);
    return id;
  };
  const shown = async (userId: number, artist: string) => {
    const { playcount, playcount12month, recent } = withPlays(await prisma.userArtist.findUniqueOrThrow({ where: { userId_artistId: { userId, artistId: artists[artist] } } }));
    return [playcount, playcount12month, recent];
  };
  const row = (userId: number) => prisma.spotifyAccount.findUniqueOrThrow({ where: { userId } });
  const told = async (userId: number) => (await prisma.notification.findMany({ where: { userId, type: 'SPOTIFY' }, orderBy: { id: 'asc' } })).map((n) => n.message);
  const stored = (userId: number) => prisma.spotifyPlay.count({ where: { userId } });

  log('\nsealed');
  const sealed = seal('a refresh token', 'x');
  eq(open(sealed, 'x'), 'a refresh token', 'opens');
  const changed = Buffer.from(sealed, 'base64url');
  changed[changed.length - 1] ^= 1;
  eq([open(sealed, 'y'), open(changed.toString('base64url'), 'x'), open('', 'x'), open('nonsense', 'x')], [null, null, null, null], 'not for another purpose, not changed, not nonsense');
  process.env.AUTH_SECRET = 'another server';
  eq(open(sealed, 'x'), null, 'not on another server');
  process.env.AUTH_SECRET = 'test-secret';

  log('\nour own address');
  delete process.env.PUBLIC_URL;
  eq(publicOrigin(new Headers({ host: '127.0.0.1:3000' })), 'http://127.0.0.1:3000', 'as asked');
  eq(publicOrigin(new Headers({ host: 'web:3000', 'x-forwarded-host': 'a.example', 'x-forwarded-proto': 'https' })), 'https://a.example', 'as the proxy was asked');
  process.env.PUBLIC_URL = 'https://concerts.example/';
  eq(publicOrigin(new Headers({ host: 'web:3000' })), 'https://concerts.example', 'PUBLIC_URL before all');

  log('\nwithout an app');
  const nobody = await makeUser('nobody');
  eq(await getSpotifyState(nobody), { available: false, account: null, plays: null, file: [], onlyFromSpotify: 0 }, 'the settings know there is none');
  eq((await runSpotify(now)).summary, 'nobody was due', 'a round without anybody');
  eq([spotify.calls.length, await nextCollection()], [0, null], 'nobody is asked');
  await saveApp({ ...FAKE_APP, clientSecret: '' });
  eq(await spotifyApp(), null, 'an ID without a secret is none');
  await saveApp(FAKE_APP);

  log('\nconnect and collect');
  const ann = await join('ann', [
    { artist: A, at: now - 3 * HOUR }, { artist: A, at: now - 2 * HOUR }, { artist: A.toLowerCase(), at: now - HOUR },
    { artist: B, at: now - 90 * 60, with: A } as never, { artist: `${P}stranger`, at: now - 80 * 60 },
  ]);
  eq((await row(ann)).refreshToken.includes('refresh:ann'), false, 'the token is not readable in the database');
  await collectPlays(ann, now);
  await recountPlays(ann, now);
  eq([await stored(ann), await shown(ann, A), await shown(ann, B)], [5, [3, 3, true], [1, 1, true]], 'every play once, for the first artist, whatever the case');
  eq(await getSpotifyState(ann), {
    available: true,
    account: { name: 'ann', signsIn: true, until: now + LASTS, collectPlays: true, checkedAt: now, trouble: null, problem: null, gap: null, lacks: false, follows: { pull: false, push: false, checkedAt: null, problem: null, toPush: 0 } },
    plays: { count: 5, from: now - 3 * HOUR },
    file: [],
    onlyFromSpotify: 0,
  }, 'the settings show it');
  const calls = spotify.calls.length;
  await collectPlays(ann, now + EVERY - 1);
  eq(spotify.calls.length, calls, 'not asked again before half an hour is over');
  spotify.account('ann').plays.push({ artist: B, at: now + 60 });
  await Promise.all([1, 2, 3].map(() => collectPlays(ann, now + EVERY)));
  eq([spotify.calls.length - calls, await stored(ann)], [2, 6], 'three processes at once: one of them asks, and only the new play is added');
  await runSpotify(now + EVERY);
  eq(await shown(ann, B), [2, 2, true], 'the round counts them');
  eq(await nextCollection(), now + 2 * EVERY, 'the next one is due in half an hour');

  log('\nwith numbers of Last.fm');
  const may = now - 200 * DAY;
  const bob = await join('bob', [{ artist: A, at: may - DAY }, { artist: A, at: now - HOUR }, { artist: B, at: now - 2 * HOUR }], {
    [A]: { playcount: 100, playcount12month: 40, playcountAt: may, recent: true },
    [B]: { playcount: 7, playcount12month: 2, playcountAt: null, updatedAt: may },
  });
  await runSpotify(now);
  eq(await shown(bob, A), [101, 40, true], 'what Last.fm may have counted is not added, what came later is; 12 months: the larger');
  eq(await shown(bob, B), [8, 2, true], 'a number without a time is as old as its row');
  const kept = await prisma.userArtist.findMany({ where: { userId: bob }, orderBy: { playcount: 'desc' }, select: { playcount: true, playcount12month: true, updatedAt: true } });
  eq(kept, [{ playcount: 100, playcount12month: 40, updatedAt: now }, { playcount: 7, playcount12month: 2, updatedAt: may }], "Last.fm's own numbers stay");
  await prisma.spotifyPlay.createMany({ data: Array.from({ length: 120 }, (_, i) => ({ userId: bob, playedAt: may - 2 * DAY - i, trackId: 'file', artistName: A, source: 'file' })) });
  await recountPlays(bob, now);
  eq((await shown(bob, A))[0], 122, 'Spotify knows more of the time before: its number, and what came later');
  await recountPlays(bob, may + 366 * DAY);
  eq(await shown(bob, A), [122, 1, true], "Last.fm's 12 months are over: only what Spotify has of the last ones");
  await recountPlays(bob, now + 366 * DAY);
  eq(await shown(bob, A), [122, 0, false], 'nothing in a year');

  const ivy = await makeUser('ivy', {
    [A]: { playcount: 10, playcount12month: 4, playcountAt: may, recent: true },
    [B]: { playcount: 5, playcount12month: 3, playcountAt: now - 366 * DAY, recent: true },
  });
  await runSpotify(now);
  eq([await shown(ivy, A), await shown(ivy, B)], [[10, 4, true], [5, 0, false]], 'without Spotify they are shown too, those of 12 months until these are over');

  log('\nunfollowed and followed again (#279)');
  const kim = await join('kim', [{ artist: A, at: may - DAY }, { artist: A, at: now - HOUR }, { artist: B, at: now - 2 * HOUR }], {
    [A]: { playcount: 100, playcount12month: 40, playcountAt: may },
    [B]: { playcount: 7, playcount12month: 2, playcountAt: null, updatedAt: may },
  });
  await runSpotify(now);
  const numbers = [await shown(kim, A), await shown(kim, B)];
  eq(numbers, [[101, 40, true], [8, 2, true]], "Last.fm's and Spotify's");
  const unfollowBoth = async () => { for (const name of [A, B]) await unfollowArtist(kim, artists[name]); };
  const again = async () => { await recountPlays(kim, now); return [await shown(kim, A), await shown(kim, B)]; };
  const aside = () => prisma.unfollowedPlays.count({ where: { userId: kim } });
  await unfollowBoth();
  eq([await prisma.userArtist.count({ where: { userId: kim } }), await aside()], [0, 2], "Last.fm's are put aside");
  for (const name of [A, B]) await followArtist(kim, { name });
  eq([await again(), await aside()], [numbers, 0], 'by hand: the same numbers, also of one without a time');
  await unfollowBoth();
  eq((await followFromSpotify(kim, [A, B].map((name) => ({ id: '', name })))).names, [A, B], 'from Spotify');
  eq([await again(), await aside()], [numbers, 0], 'the same');
  await followFromSpotify(kim, [{ id: '', name: A }]);
  await followArtist(kim, { name: A });
  eq(await again(), numbers, 'following whom they follow changes nothing');
  await unfollowBoth();
  await disconnect(kim, { plays: true, follows: true });
  for (const name of [A, B]) await followArtist(kim, { name });
  eq(await again(), [[100, 40, true], [7, 2, true]], "without Spotify: Last.fm's numbers aren't Spotify's to delete");
  await followArtist(ivy, { name: A });
  await unfollowBoth();
  await followArtist(ivy, { name: B });
  eq([await shown(ivy, A), await aside()], [[10, 4, true], 2], "nobody gets another user's");

  log('\na hole');
  const cat = await join('cat', [{ artist: A, at: now - 10 * HOUR }]);
  await collectPlays(cat, now);
  eq((await getSpotifyState(cat)).account?.gap, null, 'the first look has none');
  const many = (from: number) => Array.from({ length: 50 }, (_, i) => ({ artist: A, at: from + i * 100 }));
  spotify.account('cat').plays.push(...many(now + DAY));
  await collectPlays(cat, now + 2 * DAY);
  eq((await getSpotifyState(cat)).account?.gap, { from: now - 10 * HOUR, to: now + DAY }, '50 plays, all newer than ours: some may be missing');
  spotify.account('cat').plays.push(...many(now + 5 * DAY));
  await collectPlays(cat, now + 6 * DAY);
  eq((await getSpotifyState(cat)).account?.gap, { from: now - 10 * HOUR, to: now + 5 * DAY }, 'a second one makes it longer');
  spotify.account('cat').plays.push({ artist: A, at: now + 6 * DAY });
  await collectPlays(cat, now + 7 * DAY);
  eq((await getSpotifyState(cat)).account?.gap?.to, now + 5 * DAY, 'a full list that goes back to ours is no hole');

  spotify.account('cat').plays = [{ artist: A, at: now + 8 * DAY }];
  await collectPlays(cat, now + 9 * DAY);
  eq((await getSpotifyState(cat)).account?.gap?.to, now + 5 * DAY, 'nor is a short list: Spotify had room for more');

  log('\nno answer');
  const dan = await join('dan', [{ artist: A, at: now - HOUR }]);
  await collectPlays(dan, now);
  const { answers } = spotify.account('dan');
  const state = async (id: number) => { const r = await row(id); return [r.state, r.problem, r.nextAt - now]; };
  let t = now + EVERY;
  answers.token.push({ status: 503, body: 'oops' });
  await collectPlays(dan, t);
  eq(await state(dan), ['retry', 'HTTP 503', 2 * EVERY], 'an error on their side: again in half an hour');
  answers.recent.push({ status: 429, body: { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } }, retryAfter: 7200 });
  await collectPlays(dan, (t += EVERY));
  eq(await state(dan), ['retry', 'HTTP 429 (QUOTA_EXCEEDED)', 2 * EVERY + 7200], 'too many requests: when they say');
  answers.recent.push({ status: 200, body: { items: [{ when: 'x' }] } });
  await collectPlays(dan, (t += 7200));
  eq((await state(dan)).slice(0, 2), ['retry', 'HTTP 200 without the expected data'], "a reply we can't read is no answer, not zero plays");
  eq([await told(dan), await stored(dan)], [[], 1], 'the user is not bothered, nothing is lost');
  answers.recent.push({ status: 500 }, { status: 500 }, { status: 500 });
  await collectPlays(dan, (t = now + DAY));
  eq(await told(dan), [], 'nor before a day of it is over');
  await collectPlays(dan, (t += EVERY));
  await collectPlays(dan, (t += EVERY));
  eq(await told(dan), ["Spotify hasn't answered for a day: HTTP 500. The app goes on asking, but what you listen to meanwhile may not be counted."], 'a day of silence is told, once');
  await collectPlays(dan, (t += EVERY));
  eq([(await state(dan)).slice(0, 2), (await row(dan)).told], [['ok', null], null], 'and it is over with the next answer');

  answers.token.push({ status: 502 });
  const round = await runSpotify((t += EVERY));
  eq([round.outcome, round.error], ['PARTIAL', `user ${dan}: HTTP 502`], 'the round says who got no answer');
  eq((await runSpotify((t += EVERY))).outcome, 'DONE', 'and the next one is fine');

  log('\nrefused');
  answers.recent.push({ status: 403, body: { error: { status: 403, message: 'User not registered' } } }, { status: 500 }, { status: 410 });
  await collectPlays(dan, (t += EVERY));
  eq((await row(dan)).nextAt, t + DAY, 'asked again the next day');
  const runs = async () => {
    for (let i = 0; i < 40 && (await prisma.jobRun.count({ where: { job: 'spotify', outcome: 'RUNNING' } })); i++) await new Promise((r) => setTimeout(r, 50));
    return (await prisma.jobRun.findMany({ where: { job: 'spotify' } })).map((r) => [r.outcome, r.error]);
  };
  eq(await runs(), [], 'no row yet');
  await spotifyRound('schedule', t + EVERY);
  const refusal = [['PARTIAL', `user ${dan}: HTTP 403 (User not registered)`]];
  eq(await runs(), refusal, 'until then a round for the others is no good run');
  await spotifyRound('schedule', t + EVERY);
  eq(await runs(), refusal, 'and one in which nobody is due leaves no row');
  await collectPlays(dan, (t += DAY));
  eq([(await row(dan)).state, (await row(dan)).nextAt], ['refused', t + DAY], 'a timeout in between changes nothing');
  await collectPlays(dan, (t += DAY));
  eq((await told(dan)).slice(1), ["Spotify doesn't give out what you listen to any more: HTTP 403 (User not registered). The app asks again once a day; the numbers so far stay."], 'told once');
  await recountPlays(dan, now);
  eq((await shown(dan, A))[0], 1, 'the numbers stay');

  log('\nthe connection is over');
  const eve = await join('eve', [{ artist: A, at: now - HOUR }]);
  await runSpotify(now);
  spotify.account('eve').refresh = null;
  await collectPlays(eve, now + EVERY);
  eq((await getSpotifyState(eve)).account?.trouble, 'ended', 'the settings show it');
  await runSpotify(now + 9 * DAY);
  eq((await told(eve)).length, 1, 'told once, and not asked any more');
  eq((await shown(eve, A))[0], 1, 'the numbers stay');
  eq((await connect(eve, FAKE_APP, 'eve', BACK, now + 10 * DAY)).kind, 'ok', 'connected again');
  eq([(await row(eve)).state, await stored(eve)], ['ok', 1], 'with the plays from before');
  spotify.account('eve').answers.token.push({ status: 500 });
  await collectPlays(eve, now + 10 * DAY);
  eq((await told(eve)).length, 1, 'the first try without an answer is no silence of ten days');

  log('\nthe key was changed');
  await saveApp({ ...FAKE_APP, clientId: 'typo' });
  await collectPlays(eve, now + 11 * DAY);
  eq([(await row(eve)).state, (await told(eve)).length], ['ended', 2], 'a wrong ID looks like the end');
  await saveApp({ ...FAKE_APP, clientId: 'another typo' });
  const stamped = { imageCheckedAt: now, spotifyId: '0'.repeat(22) };
  await prisma.artist.update({ where: { id: artists[A] }, data: { ...stamped, imageUrl: 'https://x.example/c.jpg', imageSource: 'coverart' } });
  await prisma.artist.update({ where: { id: artists[B] }, data: { ...stamped, imageUrl: 'https://x.example/f.jpg', imageSource: 'fanart' } });
  await prisma.providerCooldown.create({ data: { provider: 'spotify', nextAttemptAt: now + DAY, reason: 'too many requests', updatedAt: now } });
  await checkSpotifyNow();
  eq(await prisma.providerCooldown.count({ where: { provider: 'spotify' } }), 0, "another app's key: the pause of the old one is over");
  eq((await prisma.artist.findMany({ where: { id: { in: [artists[A], artists[B]] } }, orderBy: { name: 'asc' } })).map((a) => a.imageCheckedAt), [null, now], 'and who has only a cover is asked about again');
  await prisma.artist.update({ where: { id: artists[A] }, data: { imageCheckedAt: ASK_AGAIN } });
  await saveApp({ ...FAKE_APP, clientId: 'a third typo' });
  await checkSpotifyNow();
  eq((await prisma.artist.findUniqueOrThrow({ where: { id: artists[A] } })).imageCheckedAt, ASK_AGAIN, 'but an admin who wants another image of them is not forgotten');
  // From the environment, when the server starts
  await saveApp({ ...FAKE_APP, clientId: '' }); // half of it was there: the rest makes it a key
  await prisma.artist.update({ where: { id: artists[A] }, data: stamped });
  await prisma.providerCooldown.create({ data: { provider: 'spotify', nextAttemptAt: now + DAY, reason: 'too many requests', updatedAt: now } });
  const none = { FANART_API_KEY: '', TRAVELPAYOUTS_TOKEN: '', IGNAV_API_KEY: '', SETLISTFM_API_KEY: '' };
  execFileSync('npx', ['tsx', 'prisma/seed.ts'], { env: { ...process.env, ...none, SPOTIFY_CLIENT_ID: 'another typo', SPOTIFY_CLIENT_SECRET: FAKE_APP.clientSecret }, stdio: 'ignore' });
  eq([(await spotifyApp())?.clientId, await prisma.providerCooldown.count({ where: { provider: 'spotify' } }), (await prisma.artist.findUniqueOrThrow({ where: { id: artists[A] } })).imageCheckedAt], ['another typo', 0, null], 'a key from the environment does the same');
  await collectPlays(eve, now + 11 * DAY);
  eq([(await row(eve)).state, (await told(eve)).length], ['ended', 2], 'the next wrong one too, but they were told');
  await saveApp({ ...FAKE_APP, clientSecret: 'typo' });
  await checkSpotifyNow();
  await collectPlays(eve, now + 11 * DAY);
  eq(await prisma.spotifyAccount.findUnique({ where: { userId: eve }, select: { state: true, problem: true } }), { state: 'refused', problem: 'HTTP 400 (invalid_client)' }, "a wrong secret is the server's trouble");
  await saveApp(FAKE_APP);
  await checkSpotifyNow();
  await collectPlays(eve, now + 11 * DAY);
  eq((await row(eve)).state, 'ok', 'the right one again: nobody has to connect anew');

  log('\nnew refresh tokens');
  const fay = await join('fay', []);
  spotify.account('fay').rotates = true;
  await collectPlays(fay, now);
  spotify.account('fay').answers.recent.push({ status: 500 });
  await collectPlays(fay, now + EVERY);
  await collectPlays(fay, now + 2 * EVERY);
  eq((await row(fay)).state, 'ok', 'the newest one is kept, also when the rest fails');
  eq((await getSpotifyState(fay)).plays, null, 'nothing played is no trouble');
  spotify.account('fay').plays = [{ artist: A, at: now }];
  await collectPlays(fay, now + 3 * EVERY);
  eq([await stored(fay), (await row(fay)).checkedAt], [1, now + 3 * EVERY], 'and what came with a new one is stored');

  log('\nin the middle of it');
  const gus = await join('gus', [{ artist: A, at: now - HOUR }]);
  const during = async (work: () => Promise<unknown>) => {
    const ask = globalThis.fetch;
    globalThis.fetch = async (...args) => {
      const answer = await ask(...args);
      if (String(args[0]).includes('recently-played')) {
        globalThis.fetch = ask;
        await work();
      }
      return answer;
    };
    await collectPlays(gus, now);
    globalThis.fetch = ask;
  };
  await during(() => disconnect(gus, { plays: true }));
  eq([await stored(gus), (await getSpotifyState(gus)).account], [0, null], 'disconnected: nothing comes back');
  await connect(gus, FAKE_APP, 'gus', BACK, now);
  spotify.account('gus').answers.recent.push({ status: 403 });
  await during(() => connect(gus, FAKE_APP, 'gus', BACK, now));
  eq([(await row(gus)).state, await told(gus)], ['ok', []], 'connected again: an answer to the old connection says nothing about the new one');

  log('\nswitched off, disconnected');
  await collectPlays(gus, now);
  await recountPlays(gus, now);
  await setCollecting(gus, false, now);
  const before = spotify.calls.length;
  await collectPlays(gus, now + DAY);
  eq([spotify.calls.length - before, await stored(gus)], [0, 1], 'off: not asked, and nothing goes');
  spotify.account('gus').answers.recent.push({ status: 500 });
  await setCollecting(gus, true, now + 3 * DAY);
  await collectPlays(gus, now + 3 * DAY);
  eq([spotify.calls.length - before, await told(gus)], [2, []], 'on: asked at once, and the days it was off are no silence');
  await disconnect(gus, { plays: false });
  eq([await stored(gus), await shown(gus, A)], [1, [1, 1, true]], 'the plays are kept');
  await disconnect(gus, { plays: true });
  eq([await getSpotifyState(gus), await shown(gus, A)], [{ available: true, account: null, plays: null, file: [], onlyFromSpotify: 0 }, [0, 0, false]], 'and deleted later, without a connection');
  await disconnect(bob, { plays: true });
  eq(await shown(bob, A), [100, 40, true], "then Last.fm's numbers are left");

  log('\nnot everybody may');
  const hal = await makeUser('hal');
  spotify.account('hal').answers.me.push({ status: 403, body: { error: { status: 403, message: 'not on the list' } } });
  eq(await connect(hal, FAKE_APP, 'hal', BACK, now), { kind: 'refused', detail: 'HTTP 403 (not on the list)' }, 'refused by Spotify');
  eq((await getSpotifyState(hal)).account, null, 'then nothing is connected');
  spotify.account('hal').answers.me.push({ status: 500 });
  eq([(await connect(hal, FAKE_APP, 'hal', BACK, now)).kind, (await getSpotifyState(hal)).account], ['retry', null], 'and without knowing whose account it is, neither');

  log('\nbefore the 180 days are over');
  await connect(hal, FAKE_APP, 'hal', BACK, now);
  const end = now + LASTS;
  await prisma.spotifyAccount.updateMany({ where: { userId: { not: hal } }, data: { state: 'ended' } });
  await runSpotify(end - 8 * DAY);
  eq(await told(hal), [], 'not too early');
  await runSpotify(end - 7 * DAY);
  await runSpotify(end - 6 * DAY);
  eq((await told(hal)).map((m) => m.replace(/on \d+ \w+ \d{4}/, 'on <day>')), ['The connection to Spotify ends on <day>. Connect it again in the settings before that, and nothing is missed.'], 'a week before, once');

  log('\nthe last row says what is true now, also when nobody is due (#177)');
  await prisma.spotifyAccount.deleteMany({});
  await prisma.jobRun.deleteMany({ where: { job: 'spotify' } });
  const ian = await join('ian', [{ artist: A, at: now - HOUR }]);
  const rowsAfter = async (at: number) => {
    await spotifyRound('schedule', at);
    return (await runs()).map(([outcome]) => outcome);
  };
  eq(await rowsAfter(now), ['DONE'], 'a good round');
  spotify.account('ian').answers.recent.push({ status: 403, body: { error: { status: 403, message: 'User not registered' } } });
  await collectPlays(ian, now + EVERY);
  eq(await rowsAfter(now + EVERY), ['DONE', 'PARTIAL'], 'refused outside a round: the next one says so');
  eq(await rowsAfter(now + EVERY), ['DONE', 'PARTIAL'], 'once');
  await saveApp(null);
  eq(await rowsAfter(now + EVERY), ['DONE', 'PARTIAL', 'DONE'], 'without an app nobody is refused');
  await saveApp(FAKE_APP);
  await prisma.jobRun.deleteMany({ where: { job: 'spotify' } });
  eq(await rowsAfter(now + EVERY), ['PARTIAL'], 'with one they still are');
  await setCollecting(ian, false);
  await prisma.spotifyAccount.update({ where: { userId: ian }, data: { followsProblem: 'HTTP 503', followsNextAt: now + DAY } });
  eq(await rowsAfter(now + EVERY), ['PARTIAL'], 'a comparison that waits for its next try is no trouble that is over');
  await prisma.spotifyAccount.update({ where: { userId: ian }, data: { followsProblem: null } });
  for (const outcome of ['INTERRUPTED', 'FAILED'] as const) {
    await prisma.jobRun.updateMany({ where: { job: 'spotify' }, data: { outcome } });
    eq(await rowsAfter(now + EVERY), [outcome], `nor is one that has ${outcome === 'FAILED' ? 'thrown' : 'been cut off'}`);
  }
  await disconnect(ian, { plays: false });
  eq(await rowsAfter(now + EVERY), ['FAILED', 'DONE'], 'gone: the trouble is over');
  eq(await rowsAfter(now + EVERY), ['FAILED', 'DONE'], 'and nothing new leaves no row');

  eq(said.filter((line) => /refresh:|access:|fake-secret/.test(line)), [], 'no token or secret in the log');
  eq(said.filter((line) => /^\[job=spotify\].* failed|not counted/.test(line)), [], 'nothing failed on the way');
}

main()
  .catch((e) => {
    failed++;
    log('  ❌', e);
  })
  .finally(async () => {
    await cleanup();
    spotify.close();
    await prisma.$disconnect();
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
