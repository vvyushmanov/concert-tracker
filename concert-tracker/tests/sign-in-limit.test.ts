/**
 * The limit on failed sign-in attempts (#146): the waits, by a clock of the test's own, and what
 * the check of a password makes of them.
 *
 *   npx tsx tests/sign-in-limit.test.ts
 */
import bcrypt from 'bcryptjs';
import { checkSignIn, clientAddress, deviceCookie } from '@/lib/signIn';
import { foldUsername, SignInLimit, signInKeys, waitCode, waitMessage } from '@/lib/signInLimit';

process.env.AUTH_SECRET = 'sign-in-limit-test';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
let time = 0;
const newLimit = () => new SignInLimit(() => time);
const wait = (minutes: number) => void (time += minutes * MINUTE);

function theWaits() {
  const keys = signInKeys('ann', null, null);
  let limit = newLimit();
  const fail = () => limit.begin(keys).wait / MINUTE;

  eq(Array.from({ length: 5 }, fail), [0, 0, 0, 0, 0], 'five attempts without a wait');
  eq(fail(), 1, 'then a minute');
  time += MINUTE - 1;
  eq(limit.begin(keys).wait, 1, 'to the last millisecond');
  time += 1;

  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    eq(fail(), 0, `attempt ${6 + i} after the wait`);
    waits.push(fail());
    wait(waits[i]);
  }
  eq(waits, [2, 4, 8, 15, 15, 15], 'each failure doubles the wait, up to 15 minutes');

  fail();
  wait(5);
  for (let i = 0; i < 100; i++) fail();
  eq(fail(), 10, 'attempts during the wait make it no longer');
  wait(10);
  limit.begin(keys).succeeded();
  eq(Array.from({ length: 6 }, fail), [0, 0, 0, 0, 0, 1], 'a success starts the count anew');
  wait(59);
  fail();
  eq(fail(), 2, 'the failures of 59 minutes ago still count');
  wait(60);
  eq(Array.from({ length: 6 }, fail), [0, 0, 0, 0, 0, 1], 'an hour without one and they are forgotten');

  limit = newLimit();
  for (let i = 0; i < 100_050; i++) limit.begin(signInKeys(`made-up ${i}`, null, null));
  eq(limit.size, 100_000, 'made-up names stop filling the memory');
  wait(60);
  limit.begin(keys);
  eq(limit.size, 1, 'and are gone after an hour');
}

function theAddress() {
  const limit = newLimit();
  const from = (address: string, name: string) => limit.begin(signInKeys(name, address, null));
  for (let i = 0; i < 19; i++) from('192.0.2.1', `name ${i}`);
  from('192.0.2.1', 'ann').succeeded();
  eq(from('192.0.2.1', 'bob').wait, 0, "a success isn't one of the address's 20 failures");
  eq(from('192.0.2.1', 'eve').wait / MINUTE, 1, 'after 20, under whatever names, the address waits');
  eq(from('192.0.2.2', 'eve').wait, 0, 'another address does not');
  wait(1);
  from('192.0.2.1', 'ann').succeeded();
  eq(from('192.0.2.1', 'ann').wait, 0, 'a success after the wait starts no new one');
  eq(from('192.0.2.1', 'eve').wait / MINUTE, 2, "and doesn't clear the others' failures");

  const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 192.0.2.1' });
  eq(clientAddress(headers), null, 'the header is not trusted unless told so');
  process.env.SIGN_IN_LIMIT_BY_ADDRESS = 'true';
  eq([clientAddress(headers), clientAddress(new Headers())], ['192.0.2.1', null], 'behind a proxy: what the proxy saw, not what the client says');
}

async function thePassword() {
  // Counted, not timed: how often a password was compared, and with a hash of how many rounds.
  const compare = bcrypt.compare;
  let compared: number[] = [];
  bcrypt.compare = ((password: string, hash: string) => {
    compared.push(bcrypt.getRounds(hash));
    return compare(password, hash);
  }) as typeof bcrypt.compare;

  const ann = { username: 'Ann', hashedPassword: await bcrypt.hash('right', 10) };
  // As the database compares: neither case, accents, spaces at the end nor control characters matter.
  const plain = (s: string) => s.normalize('NFKD').replace(/[\p{M}\p{C}]/gu, '').toLowerCase().trimEnd();
  let databaseUp = true;
  const findUser = async (name: string) => {
    if (!databaseUp) throw new Error('no database');
    return plain(name) === 'ann' ? ann : null;
  };
  let limit = newLimit();
  const attempt = async (username: string, password: string, more: { address?: string; deviceCookie?: string } = {}) => {
    const { user, wait } = await checkSignIn({ username, password, address: null, ...more }, { limit, findUser });
    return wait ? waitCode(wait) : (user?.username ?? 'wrong');
  };
  const answers = async (username: string) => {
    compared = [];
    const got: string[] = [];
    for (let i = 0; i < 6; i++) got.push(await attempt(username, 'guess'));
    return { got, compared };
  };

  const known = await answers('Ann');
  eq(known, { got: ['wrong', 'wrong', 'wrong', 'wrong', 'wrong', 'wait-1'], compared: [10, 10, 10, 10, 10] }, 'five guesses, then a wait without looking');
  eq(await answers('nobody'), known, 'an unknown name: the same answers after the same work');
  eq(await attempt('Ann', 'right'), 'wait-1', 'the right password has to wait as well');
  eq([await attempt('ANN', 'right'), await attempt('ánn  ', 'right')], ['wait-1', 'wait-1'], 'and so has another spelling of the name');
  compared = [];
  eq([await attempt('an\u0001n', 'right'), compared], ['wrong', [10]], 'a spelling only the database takes for the name is an unknown one');

  const cookie = await deviceCookie(ann.username);
  eq(await attempt('ann', 'right', { deviceCookie: cookie }), 'Ann', "a device she has used doesn't wait for others' failures");
  eq(await attempt('ann', 'right'), 'wait-1', 'and they still wait');
  eq(await attempt('ann', 'right', { deviceCookie: await deviceCookie('nobody') }), 'wait-1', "somebody else's device waits");
  eq(await attempt('ann', 'right', { deviceCookie: `${cookie.slice(0, -4)}AAAA` }), 'wait-1', 'and so does a made-up one');
  for (let i = 0; i < 5; i++) await attempt('ann', 'guess', { deviceCookie: cookie });
  eq(await attempt('ann', 'right', { deviceCookie: cookie }), 'wait-1', 'guesses on her device have a limit too');

  wait(1);
  eq([await attempt('ann', 'right'), await attempt('ann', 'guess'), await attempt('ann', 'right')], ['Ann', 'wrong', 'Ann'], 'after the wait she signs in, and the count starts anew');

  limit = newLimit();
  for (let i = 0; i < 4; i++) await attempt('ann', 'guess', { address: '192.0.2.1' });
  databaseUp = false;
  const errors = new Set<string>();
  for (let i = 0; i < 20; i++) await attempt('ann', 'right', { address: '192.0.2.1' }).catch((e: Error) => errors.add(e.message));
  databaseUp = true;
  eq([...errors], ['no database'], 'without a database the error comes through');
  eq([await attempt('ann', 'guess', { address: '192.0.2.1' }), await attempt('ann', 'guess', { address: '192.0.2.1' })], ['wrong', 'wait-1'], "and is nobody's failure; the four before it still count");

  limit = newLimit();
  compared = [];
  const many = await Promise.all(Array.from({ length: 50 }, () => attempt('ann', 'guess')));
  eq([compared.length, many.filter((a) => a === 'wait-1').length], [5, 45], 'fifty at once: five are looked at');
  bcrypt.compare = compare;
}

function theMessage() {
  eq(waitMessage(waitCode(1)), 'Too many attempts. Wait 1 minute, then try again.', 'one minute');
  eq(waitMessage(waitCode(MINUTE + 1)), 'Too many attempts. Wait 2 minutes, then try again.', 'rounded up');
  eq([waitMessage('credentials'), waitMessage(undefined), waitMessage('wait-'), waitMessage('wait-0')], [null, null, null, null], 'any other code is none');
  eq(foldUsername(`Zoë${' '.repeat(200)}`), 'zoe', 'spaces at the end of a name');
  eq(foldUsername('\uFDFA'.repeat(100)).length, 100, 'a name that grows when folded is cut too');
}

async function main() {
  theWaits();
  theAddress();
  await thePassword();
  theMessage();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
