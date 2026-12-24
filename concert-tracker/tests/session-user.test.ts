/** What a session takes from its user at every request (lib/sessionUser.ts), against a real user table. */
import './require-test-db';
import { PrismaClient } from '@prisma/client';
import { followUser } from '../lib/sessionUser';

const prisma = new PrismaClient();
let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

async function main() {
  const username = '__test_sessionuser_a';
  await prisma.user.deleteMany({ where: { username: { startsWith: '__test_sessionuser_' } } });
  const { id } = await prisma.user.create({ data: { username, hashedPassword: '', role: 'ADMIN', createdAt: 1, updatedAt: 1 } });
  const token = { id: String(id), name: username, username, role: 'ADMIN', iat: 5 };

  check(JSON.stringify(await followUser(token, prisma)) === JSON.stringify(token), 'nothing changed: the same token');

  await prisma.user.update({ where: { id }, data: { role: 'USER', username: '__test_sessionuser_b' } });
  const after = await followUser(token, prisma);
  check(after?.role === 'USER', 'the role is the one the user has now');
  check(after?.username === '__test_sessionuser_b' && after.name === after.username, 'and so is the name');
  check(after?.id === token.id && after.iat === 5, 'the rest of the token stays');
  check(token.role === 'ADMIN', "the caller's token is not touched");

  await prisma.user.delete({ where: { id } });
  check((await followUser(token, prisma)) === null, 'the account is gone: no session');
  check((await followUser({ ...token, id: 'x' }, prisma)) === null, 'a token without an ID: no session');

  const said: unknown[] = [];
  const log = console.error;
  console.error = (...args) => void said.push(args);
  const down = { user: { findUnique: async () => { throw new Error('no connection'); } } } as unknown as PrismaClient;
  const kept = await followUser(token, down);
  console.error = log;
  check(kept === token && said.length === 1, 'no answer from the database: the session stays, and the log says so');

  console.log(`\n${passed} passed, ${failed} failed`);
}

main()
  .catch((e) => { console.error(e); failed++; })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(failed ? 1 : 0);
  });
