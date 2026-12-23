/** A new user, made by an admin or by an invitation, and the rules for names and passwords. */
import type { Prisma, Role } from '@prisma/client';
import { SETUP_SETTING } from '@/lib/setup';

/** What is wrong with this name; null: nothing. Whether somebody has it already only the database knows. */
export const usernameProblem = (name: string): string | null =>
  name.length < 3 || name.length > 100 ? 'Username must be between 3 and 100 characters' : null;

/** For a password somebody picks for themselves. bcrypt reads 72 bytes and ignores the rest. */
export const passwordProblem = (password: string): string | null =>
  password.length < 8 ? 'The password needs at least 8 characters'
  : Buffer.byteLength(password) > 72 ? 'The password is too long: 72 bytes at most'
  : null;

/** The user and their settings, and the setup waits for their first visit. No LASTFM_API_KEY among them: without a key of their own they use the global one. */
export async function addUser(tx: Prisma.TransactionClient, data: { username: string; hashedPassword: string; role: Role }, now: number) {
  const stamps = { createdAt: now, updatedAt: now };
  const settings = [{ key: 'MIN_PLAYCOUNT', value: '1', valueType: 'int' }, { key: 'LASTFM_USER', value: '', valueType: 'string' }, SETUP_SETTING];
  return tx.user.create({
    data: { ...data, ...stamps, settings: { create: settings.map((s) => ({ ...s, ...stamps })) } },
    select: { id: true, username: true, role: true, createdAt: true, updatedAt: true },
  });
}
