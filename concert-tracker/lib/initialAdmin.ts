/**
 * The first admin account, created by prisma/seed.ts when the database has no admin.
 * Its password comes from ADMIN_INITIAL_PASSWORD, or is random and printed once.
 */
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';

/** The same minimum the admin panel asks for (app/api/admin/users). */
export const MIN_PASSWORD_LENGTH = 6;

type Env = Record<string, string | undefined>;

/** Unset or blank means "generate one". A set but too short password is an error, not a fallback. */
export function initialAdminPassword(env: Env): { password: string; generated: boolean } {
  // A secret mounted from a file often ends with a newline, which nobody can type at sign-in.
  const fromEnv = (env.ADMIN_INITIAL_PASSWORD ?? '').replace(/[\r\n]+$/, '');
  if (fromEnv.trim() === '') return { password: randomBytes(18).toString('base64url'), generated: true };
  if (fromEnv.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_INITIAL_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return { password: fromEnv, generated: false };
}

/** Create the admin if there is none. An existing admin is never changed, whatever the env says. */
export async function ensureInitialAdmin(
  db: Pick<PrismaClient, 'user'>,
  env: Env,
  log: (line: string) => void = console.log,
): Promise<void> {
  const admins = await db.user.count({ where: { role: 'ADMIN' } });
  if (admins > 0) {
    log(`✅ Admin user(s) already exist (${admins} found). Skipping creation.`);
    return;
  }

  const { password, generated } = initialAdminPassword(env);
  const now = Math.floor(Date.now() / 1000);
  await db.user.create({
    data: {
      username: 'admin',
      hashedPassword: await bcrypt.hash(password, 10),
      role: 'ADMIN',
      createdAt: now,
      updatedAt: now,
    },
  });

  log('✅ No admin user found, created one:');
  log('   Username: admin');
  if (generated) {
    log(`   Password: ${password}`);
    log('   ⚠️  Random, and shown only this once: save it now.');
  } else {
    log('   Password: the one in ADMIN_INITIAL_PASSWORD');
  }
}
