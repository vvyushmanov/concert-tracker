/**
 * Integration test for signing in with Google and Spotify (#196): whose account it is, connecting
 * and disconnecting, invitations, passwords. The providers are tests/fake-google.ts and
 * tests/fake-spotify.ts; the way there and back is in ui-tests/accounts.spec.ts.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/identities.test.ts
 */
import './require-test-db';
import bcrypt from 'bcryptjs';
import { encode } from 'next-auth/jwt';
import { getAccountState, setPassword } from '@/lib/account';
import { APP_KEYS as GOOGLE_KEYS, authorizeUrl, googleApp, newSecrets, whoIsIt } from '@/lib/google/api';
import { availableProviders, linkAccount, unlinkAccount, whose } from '@/lib/identities';
import { createInvite, INVITE_LASTS, join, MAX_OPEN_INVITES, openInvite, openInvites, TooManyInvites } from '@/lib/invites';
import { ticketFor, userOf } from '@/lib/oauth/ticket';
import { prisma } from '@/lib/prisma';
import { checkSignIn } from '@/lib/signIn';
import { SignInLimit } from '@/lib/signInLimit';
import { APP_KEYS as SPOTIFY_KEYS, disconnect, LASTS, logIn, renew } from '@/lib/spotify/account';
import { connect } from './connect-spotify';
import { FAKE_GOOGLE, FakeGoogle } from './fake-google';
import { FAKE_APP, FakeSpotify } from './fake-spotify';

process.env.AUTH_SECRET ??= 'identities-test';
const P = '__test_identities_';
const now = Math.floor(Date.now() / 1000);
const BACK = 'https://concerts.example/api/google/callback';
const log = console.log;
console.log = (...line) => (/^\[job=spotify\]/.test(String(line[0])) ? undefined : log(...line));

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const KEYS = [...GOOGLE_KEYS, ...SPOTIFY_KEYS];
const saveKeys = (values: string[]) => prisma.$transaction([
  prisma.setting.deleteMany({ where: { key: { in: KEYS } } }),
  prisma.setting.createMany({ data: values.map((value, i) => ({ key: KEYS[i], value, valueType: 'string', createdAt: now, updatedAt: now })) }),
]);
const BOTH = [FAKE_GOOGLE.clientId, FAKE_GOOGLE.clientSecret, FAKE_APP.clientId, FAKE_APP.clientSecret];
async function cleanup() {
  await saveKeys([]);
  await prisma.settingAuditLog.deleteMany({ where: { newValue: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // identities, invitations and friendships too
}
const makeUser = async (name: string, hashedPassword = '') =>
  (await prisma.user.create({ data: { username: P + name, hashedPassword, createdAt: now, updatedAt: now } })).id;
const account = (subject: string) => ({ subject: P + subject, name: `${subject}@example.com` });

const google = new FakeGoogle();
const spotify = new FakeSpotify();

async function whoComesBack() {
  log('\nwho comes back from Google');
  const app = (await googleApp())!;
  const secrets = newSecrets();
  const url = new URL(await authorizeUrl(app, secrets, BACK));
  const asked = Object.fromEntries(url.searchParams);
  eq([asked.scope, asked.prompt, asked.code_challenge_method], ['openid email', 'select_account', 'S256'], 'the address asks for nothing but who they are');
  const back = (more: object = {}) => {
    const code = google.code({ account: 'ann', nonce: secrets.nonce, challenge: asked.code_challenge, redirectUri: BACK, ...more });
    return new URLSearchParams({ state: secrets.state, code });
  };
  const kind = async (...args: Parameters<typeof whoIsIt>) => (await whoIsIt(...args)).kind;
  eq(await whoIsIt(app, back(), secrets, BACK), { kind: 'ok', subject: 'sub-ann', name: 'ann@example.com' }, 'their ID and address');
  eq(await kind(app, back(), { ...secrets, state: 'another' }, BACK), 'failed', 'not from another attempt');
  eq(await kind(app, back(), { ...secrets, verifier: newSecrets().verifier }, BACK), 'failed', 'nor with a code from another browser');
  eq(await kind(app, back({ nonce: 'another' }), secrets, BACK), 'failed', 'nor with a token made for another attempt');
  for (const [claims, what] of [[{ aud: 'another-app' }, 'for another app'], [{ exp: now - 3600 }, 'that is too old'], [{ iss: 'https://evil.example' }, 'from somebody else']] as const) {
    google.claims = claims;
    eq(await kind(app, back(), secrets, BACK), 'failed', `nor with a token ${what}`);
  }
  google.claims = { email: undefined };
  eq(await whoIsIt(app, back(), secrets, BACK), { kind: 'ok', subject: 'sub-ann', name: 'Google account' }, 'without an address it has another name');
  eq(await kind({ ...app, clientSecret: 'wrong' }, back(), secrets, BACK), 'refused', 'a wrong secret is told apart');
  google.claims = { nonce: 'x'.repeat(50) };
  const wrong = await whoIsIt(app, back(), secrets, BACK);
  eq(wrong.kind === 'failed' && !wrong.detail.includes('eyJ'), true, 'what goes into the log has no token in it');
}

async function connecting() {
  log('\nconnecting and disconnecting');
  const [ann, bob] = [await makeUser('ann', await bcrypt.hash('her password', 4)), await makeUser('bob')];
  eq(await linkAccount(ann, 'google', account('Abc'), now), true, 'an account is connected');
  eq((await whose('google', P + 'Abc'))?.userId, ann, 'and found');
  eq([await whose('google', P + 'aBC'), await whose('spotify', P + 'Abc')], [null, null], 'but not another one: capitals count, and so does the provider');
  eq(await linkAccount(bob, 'google', account('Abc'), now), false, "somebody else can't have it too");
  eq((await whose('google', P + 'Abc'))?.userId, ann, 'and it stays where it was');
  eq(await linkAccount(ann, 'google', account('Xyz'), now), true, 'another account of hers');
  eq([await whose('google', P + 'Abc'), (await whose('google', P + 'Xyz'))?.userId], [null, ann], 'takes the place of the first');
  eq([await unlinkAccount(ann, 'google'), await whose('google', P + 'Xyz')], [true, null], 'with a password it can be disconnected');
  eq(await unlinkAccount(ann, 'google'), true, 'also twice');

  log('\nthe last way in');
  await linkAccount(bob, 'google', account('bob'), now);
  eq([await unlinkAccount(bob, 'google'), (await whose('google', P + 'bob'))?.userId], [false, bob], 'it stays');
  await linkAccount(bob, 'spotify', account('bob'), now);
  await saveKeys(BOTH.slice(0, 2));
  eq([await availableProviders(), await unlinkAccount(bob, 'google')], [['google'], false], "a provider this server has no app for doesn't count");
  await saveKeys(BOTH);
  for (let i = 0; i < 5; i++) {
    await Promise.all([linkAccount(bob, 'google', account('bob'), now), linkAccount(bob, 'spotify', account('bob'), now)]);
    const both = await Promise.all([unlinkAccount(bob, 'google'), unlinkAccount(bob, 'spotify')]);
    eq([both.filter(Boolean).length, await prisma.identity.count({ where: { userId: bob } })], [1, 1], `of two at once one is refused (${i + 1})`);
  }
}

async function inviting() {
  log('\ninvitations');
  const host = await makeUser('host');
  const [country] = await prisma.country.findMany({ take: 1 });
  await prisma.userActiveCountry.create({ data: { userId: host, countryId: country.id, createdAt: now } });
  const { token, expiresAt } = await createInvite(host, now);
  eq([expiresAt - now, await prisma.invite.count({ where: { tokenHash: token } })], [INVITE_LASTS, 0], "it lasts a week, and the table doesn't know the link");
  eq((await openInvite(token, now))?.by, { id: host, username: `${P}host` }, 'it says who invites');
  eq([await openInvite(token.toLowerCase(), now), await openInvite('', now), await openInvite(token, expiresAt)], [null, null, null], 'not to a made-up one, nor when it is over');

  eq(await join(token, `${P}host`, 'google', account('eve'), now), { kind: 'name' }, 'a name can be taken');
  const eve = await join(token, `${P}eve`, 'google', account('eve'), now);
  eq(eve.kind, 'joined', 'then another one is picked');
  const user = await prisma.user.findUniqueOrThrow({ where: { username: `${P}eve` }, include: { identities: true, activeCountries: true, settings: true } });
  eq([user.role, user.hashedPassword, user.identities.map((i) => i.provider), user.activeCountries.map((c) => c.countryId), user.settings.map((x) => x.key)], ['USER', '', ['google'], [country.id], ['SETUP']], 'a user without a password, with the countries of whoever invited them, and the setup waits');
  eq((await prisma.friendship.findMany({ where: { friendId: user.id } })).map((f) => [f.userId, f.status]), [[host, 'ACCEPTED']], 'and as their friend');
  eq((await prisma.notification.findMany({ where: { userId: host } })).map((n) => [n.type, n.fromUserId, n.message]), [['FRIEND_ACCEPTED', user.id, `${P}eve has joined by your invitation`]], 'who is told');
  eq([await join(token, `${P}eve2`, 'google', account('eve2'), now), await openInvite(token, now)], [{ kind: 'gone' }, null], 'it works once');

  const old = await createInvite(host, now - INVITE_LASTS);
  eq(await join(old.token, `${P}late`, 'google', account('late'), now), { kind: 'gone' }, 'not after a week');
  const second = await createInvite(host, now);
  eq(await prisma.invite.count({ where: { createdById: host } }), 1, 'and old ones are cleared away');
  const guest = await createInvite(user.id, now);
  const list = async (whose: number | null, at = now) => (await openInvites(whose, at)).filter((i) => i.by.startsWith(P)).map((i) => [i.id, i.by]);
  eq([await list(host), await list(user.id)], [[[second.id, `${P}host`]], [[guest.id, `${P}eve`]]], 'everybody has a list of their own links');
  eq([await list(null), await list(null, now + INVITE_LASTS)], [[[guest.id, `${P}eve`], [second.id, `${P}host`]], []], "an admin sees everybody's, the newest first, as long as they work");
  await prisma.invite.delete({ where: { id: guest.id } });
  const many = await Promise.allSettled(Array.from({ length: MAX_OPEN_INVITES + 5 }, () => createInvite(user.id, now)));
  eq([many.filter((i) => i.status === 'fulfilled').length, many.filter((i) => i.status === 'rejected' && i.reason instanceof TooManyInvites).length, (await list(user.id)).length], [MAX_OPEN_INVITES, 5, MAX_OPEN_INVITES], 'of many at once only ten are made');
  const two = await Promise.all(['one', 'two'].map((name) => join(second.token, P + name, 'google', account(name), now)));
  eq([two.map((j) => j.kind).sort(), await prisma.user.count({ where: { username: { in: [`${P}one`, `${P}two`] } } })], [['gone', 'joined'], 1], 'of two at once one joins');
  const links = await Promise.all([createInvite(host, now), createInvite(host, now)]);
  const twice = await Promise.allSettled(links.map(({ token: t }, i) => join(t, `${P}twin${i}`, 'google', account('twin'), now)));
  eq([twice.filter((j) => j.status === 'fulfilled').length, await prisma.user.count({ where: { username: { startsWith: `${P}twin` } } })], [1, 1], 'one account joins once, also with two links at once');
}

async function passwords() {
  log('\npasswords');
  const cat = await makeUser('cat');
  await linkAccount(cat, 'google', account('cat'), now);
  const limit = () => new SignInLimit(() => 0);
  const check = async (password: string) => (await checkSignIn({ username: `${P}cat`, password, address: null }, { limit: limit(), findUser: (username) => prisma.user.findUnique({ where: { username } }) })).user?.id ?? null;
  eq([await check(''), await check('anything')], [null, null], 'without a password no password is right');
  eq((await getAccountState(cat))?.password, false, 'the settings know');
  eq(await setPassword(cat, '', 'short', limit()), 'The password needs at least 8 characters', 'too short');
  eq(await setPassword(cat, '', 'ü'.repeat(40), limit()), 'The password is too long: 72 bytes at most', 'too long');
  eq([await setPassword(cat, '', 'first password', limit()), await check('first password')], [null, cat], 'the first one needs no other');
  eq([await setPassword(cat, '', 'second password', limit()), await setPassword(cat, 'wrong', 'second password', limit())], Array(2).fill('That is not your current password'), 'the next one does');
  eq([await setPassword(cat, 'first password', 'second password', limit()), await check('first password'), await check('second password')], [null, null, cat], 'then it takes its place');
  const same = limit();
  const tries: (string | null)[] = [];
  for (let i = 0; i < 6; i++) tries.push(await setPassword(cat, 'wrong', 'third password', same));
  eq([tries[4], /^Too many attempts/.test(tries[5] ?? '')], ['That is not your current password', true], 'guessing it is limited');
  eq([await unlinkAccount(cat, 'google'), (await getAccountState(cat))?.google], [true, { available: true, name: null, calendar: false, drive: false }], 'and with a password Google can go');

  log('\ntickets');
  const other = await encode({ secret: process.env.AUTH_SECRET!, salt: 'authjs.session-token', token: { userId: cat } });
  eq([await userOf(await ticketFor(cat)), await userOf(other), await userOf('made up')], [cat, null, null], 'only a ticket is one');
}

async function withSpotify() {
  log('\nsigning in with Spotify');
  const [dan, fay] = [await makeUser('dan'), await makeUser('fay')];
  const row = () => prisma.spotifyAccount.findUniqueOrThrow({ where: { userId: dan } });
  const login = async (name: string) => {
    const answer = await logIn(FAKE_APP, name, BACK);
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    return answer.value;
  };
  eq([(await connect(dan, FAKE_APP, 'dan', BACK, now)).kind, (await whose('spotify', 'acc-dan'))?.userId], ['ok', dan], 'whoever connects it can sign in with it');
  eq([(await connect(fay, FAKE_APP, 'dan', BACK, now)).kind, await prisma.spotifyAccount.count({ where: { userId: fay } })], ['taken', 0], "somebody else can't connect the same");
  eq([await disconnect(dan, { plays: true }), await prisma.spotifyAccount.count({ where: { userId: dan } })], [false, 1], 'the last way in is not disconnected');

  await prisma.spotifyAccount.update({ where: { userId: dan }, data: { collectPlays: false, state: 'retry', problem: 'x', followsSeen: true } });
  const before = await row();
  eq(await renew(dan, await login('dan'), now + 60), false, 'signing in leaves a connection as it is');
  let after = await row();
  eq([after.connectedAt, after.collectPlays, after.followsSeen, after.state, after.problem], [before.connectedAt, false, true, 'ok', null], 'their choices and the 180 days too, but it works again');
  eq(after.refreshToken !== before.refreshToken, true, 'with the newer login');
  await prisma.spotifyAccount.update({ where: { userId: dan }, data: { state: 'ended' } });
  eq(await renew(dan, await login('dan'), now + 120), true, 'one that is over is made anew');
  after = await row();
  eq([after.connectedAt, after.state, after.collectPlays], [now + 120, 'ok', false], 'from that day on, with the same choices');
  eq(await renew(dan, await login('dan'), now + 120 + LASTS), true, 'after 180 days too');
  await prisma.spotifyAccount.deleteMany({ where: { userId: dan } });
  eq([await renew(dan, await login('dan'), now), (await row()).name], [true, 'dan'], 'and one that is gone comes back');
  await linkAccount(dan, 'google', account('dan'), now);
  eq([await disconnect(dan, { plays: true }), await whose('spotify', 'acc-dan')], [true, null], 'with Google connected it can be disconnected, and nobody signs in with it');
}

async function main() {
  process.env.GOOGLE_ACCOUNTS_URL = await google.listen();
  process.env.SPOTIFY_API_URL = process.env.SPOTIFY_ACCOUNTS_URL = await spotify.listen();
  await cleanup();
  await saveKeys(BOTH);
  await whoComesBack();
  await connecting();
  await inviting();
  await passwords();
  await withSpotify();
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    google.close();
    spotify.close();
    log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
