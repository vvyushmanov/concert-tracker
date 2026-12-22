/** The made-up concerts of ux/seed.ts, fresh for every run (their dates count from today), without the last run's users. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

export default async function globalSetup() {
  const prisma = new PrismaClient();
  await prisma.user.deleteMany({ where: { username: { startsWith: 'ui-' } } });
  await prisma.$disconnect();
  execFileSync('npx', ['tsx', 'ux/seed.ts'], { cwd: path.join(__dirname, '..'), stdio: 'inherit' });
}
