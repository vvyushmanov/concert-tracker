/**
 * Passwords stored by an earlier bcryptjs still sign in (#327): version 2 wrote `$2a$`, 3 writes `$2b$`.
 * The hashes here were made by bcryptjs 2.4.3.
 *
 *   npx tsx tests/password-hashes.test.ts
 */
import bcrypt from 'bcryptjs';
import { checkSignIn } from '@/lib/signIn';
import { SignInLimit } from '@/lib/signInLimit';
import { passwordProblem } from '@/lib/users';

let failed = 0;
function check(cond: boolean, msg: string) {
  if (!cond) failed++;
  console.log(`  ${cond ? '✅' : '❌'} ${msg}`);
}

const PASSWORD = 'Motörhead, 1975';
const OLD = '$2a$10$EzQ1Nln1NPIelq9fZ/3od.m6umWCZCPolSts2qF.3aKOKO/JJfrdW';
const LONGEST = 'x'.repeat(72);
const OLD_CUT = '$2a$04$q39WPC4nSoKF8e5ejV7Uk.PCc2PeAVqAlhARk7tiNZvC5uNspVOUa'; // of LONGEST + ' and more'

async function signsIn(hashedPassword: string, password: string) {
  const limit = new SignInLimit(() => 0);
  const findUser = async () => ({ username: 'ann', hashedPassword });
  const { user } = await checkSignIn({ username: 'ann', password, address: null }, { limit, findUser });
  return user !== null;
}

async function main() {
  check(await signsIn(OLD, PASSWORD), 'a password stored by version 2 signs in');
  check(!(await signsIn(OLD, 'Motorhead, 1975')), 'and another one does not');
  check(await signsIn(OLD.replace('$2a$', '$2b$'), PASSWORD), 'the prefix makes no difference: $2b$');
  check(await signsIn(await bcrypt.hash(PASSWORD, 10), PASSWORD), 'and so does one stored now');

  // Both versions read 72 bytes and ignore the rest, without a word: the limit is ours to keep
  check(await signsIn(OLD_CUT, `${LONGEST} and more`), 'a longer one that was cut off still signs in');
  check(passwordProblem(LONGEST) === null && passwordProblem(`${LONGEST}x`) !== null, 'nobody picks one that would be cut off');
  check(passwordProblem(`${'x'.repeat(71)}é`) !== null, 'counted in bytes, not in letters');

  if (failed) process.exit(1);
}

main();
