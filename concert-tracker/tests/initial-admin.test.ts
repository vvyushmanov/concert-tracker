/** The seed's first admin (lib/initialAdmin.ts), against a fake user table. No database. */
import * as bcrypt from 'bcryptjs';
import { ensureInitialAdmin, initialAdminPassword } from '../lib/initialAdmin';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

type Row = { username: string; role: string; hashedPassword: string };

/** Only what the seed may use: any other call (update, upsert, delete) throws. */
function fakeDb(rows: Row[]) {
  const user = {
    count: async ({ where }: { where: { role: string } }) => rows.filter((r) => r.role === where.role).length,
    create: async ({ data }: { data: Row }) => { rows.push(data); return data; },
  };
  return { user } as unknown as Parameters<typeof ensureInitialAdmin>[0];
}

async function seed(rows: Row[], env: Record<string, string | undefined>) {
  const lines: string[] = [];
  await ensureInitialAdmin(fakeDb(rows), env, (l) => lines.push(l));
  return lines.join('\n');
}

async function main() {
  console.log('— the password —');
  check(initialAdminPassword({ ADMIN_INITIAL_PASSWORD: 'from-env-1' }).password === 'from-env-1', 'set: used as is');
  check(initialAdminPassword({ ADMIN_INITIAL_PASSWORD: 'from-env-1\n' }).password === 'from-env-1', 'a trailing newline is dropped');
  for (const value of [undefined, '', '  ', '\n']) {
    const r = initialAdminPassword({ ADMIN_INITIAL_PASSWORD: value });
    check(r.generated && r.password.length >= 24, `${JSON.stringify(value)}: generated`);
  }
  check(initialAdminPassword({}).password !== initialAdminPassword({}).password, 'two generated passwords differ');
  let error = '';
  try { initialAdminPassword({ ADMIN_INITIAL_PASSWORD: 'admin' }); } catch (e) { error = String(e); }
  check(error.includes('at least 6') && !error.includes("'admin'"), 'too short: an error, not a silent fallback');

  console.log('— no admin yet —');
  const set: Row[] = [{ username: 'someone', role: 'USER', hashedPassword: 'x' }];
  const setLog = await seed(set, { ADMIN_INITIAL_PASSWORD: 'from-env-1' });
  check(set.length === 2 && set[1].username === 'admin' && set[1].role === 'ADMIN', 'creates the admin');
  check(await bcrypt.compare('from-env-1', set[1].hashedPassword), 'who signs in with the env password');
  check(!setLog.includes('from-env-1'), 'the env password is not logged');

  const random: Row[] = [];
  const randomLog = await seed(random, {});
  const printed = /Password: (\S+)/.exec(randomLog)?.[1] ?? '';
  check(await bcrypt.compare(printed, random[0].hashedPassword), 'unset: the printed password signs in');
  check(!(await bcrypt.compare('admin', random[0].hashedPassword)), 'and it is not "admin"');

  console.log('— an admin exists —');
  const again = await seed(random, { ADMIN_INITIAL_PASSWORD: 'another-one' });
  check(random.length === 1 && await bcrypt.compare(printed, random[0].hashedPassword), 're-seeding leaves the admin as is');
  check(!again.includes('Password'), 'and prints no password');
  const renamed: Row[] = [{ username: 'boss', role: 'ADMIN', hashedPassword: 'kept' }];
  await seed(renamed, { ADMIN_INITIAL_PASSWORD: 'ab' });
  check(renamed.length === 1 && renamed[0].hashedPassword === 'kept', 'any admin counts, and a bad env value is then irrelevant');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
