/** The made-up concerts of ux/seed.ts, fresh for every run (their dates count from today), without the last run's users. */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { FAKE_GOOGLE } from '../tests/fake-google';
import { FAKE_APP } from '../tests/fake-spotify';

export default async function globalSetup() {
  const prisma = new PrismaClient();
  await prisma.user.deleteMany({ where: { username: { startsWith: 'ui-' } } });
  await prisma.providerCooldown.deleteMany(); // a pause of the last run
  await prisma.searchAnswer.deleteMany();
  // Every connection the settings offer goes to the fake one (#165). It is setlist.fm too, and knows nobody (#17).
  const keys = {
    SPOTIFY_CLIENT_ID: FAKE_APP.clientId, SPOTIFY_CLIENT_SECRET: FAKE_APP.clientSecret,
    GOOGLE_CLIENT_ID: FAKE_GOOGLE.clientId, GOOGLE_CLIENT_SECRET: FAKE_GOOGLE.clientSecret,
    SETLISTFM_API_KEY: 'fake',
  };
  for (const [key, value] of Object.entries(keys)) {
    await prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value, valueType: 'string', createdAt: 0, updatedAt: 0 } });
  }
  await prisma.$disconnect();
  execFileSync('npx', ['tsx', 'ux/seed.ts'], { cwd: path.join(__dirname, '..'), stdio: 'inherit' });
}
