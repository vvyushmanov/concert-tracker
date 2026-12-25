/** How a user can sign in (#196): shown and changed in the settings. Server only. */
import bcrypt from 'bcryptjs';
import { availableProviders } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { type SignInLimit, waitCode, waitMessage } from '@/lib/signInLimit';
import { passwordProblem } from '@/lib/users';

export interface AccountState {
  username: string;
  password: boolean;
  /** Null: not connected. `available`: this server has an app there. */
  google: { available: boolean; name: string | null; /** It also keeps the calendar "Concerts" (#237). */ calendar: boolean; /** And copies of the backup (#326). */ drive: boolean };
  /** `connected` without a `name`: they connected it before one could sign in with it. */
  spotify: { available: boolean; name: string | null; connected: boolean };
}

export async function getAccountState(userId: number): Promise<AccountState | null> {
  const [user, available] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { username: true, hashedPassword: true, identities: true, spotifyAccount: { select: { userId: true } }, googleCalendar: { select: { state: true } }, driveBackup: { select: { state: true } } } }),
    availableProviders(),
  ]);
  if (!user) return null;
  const name = (provider: string) => user.identities.find((i) => i.provider === provider)?.name ?? null;
  return {
    username: user.username,
    password: user.hashedPassword !== '',
    google: { available: available.includes('google'), name: name('google'), calendar: user.googleCalendar !== null && user.googleCalendar.state !== 'off', drive: user.driveBackup !== null && user.driveBackup.state !== 'off' },
    spotify: { available: available.includes('spotify'), name: name('spotify'), connected: user.spotifyAccount !== null },
  };
}

/** Why it wasn't changed; null: it was. Whoever has a password must know it. */
export async function setPassword(userId: number, current: string, password: string, limit: SignInLimit): Promise<string | null> {
  const problem = passwordProblem(password);
  if (problem) return problem;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return 'There is no such user any more';
  if (user.hashedPassword) {
    // Limited as at the sign-in, so that a browser left open is no way to guess it. With a count of
    // its own: strangers' failures there don't make anybody wait here.
    const attempt = limit.begin([{ id: `password:${userId}`, free: 5 }]);
    if (attempt.wait) return waitMessage(waitCode(attempt.wait));
    if (!(await bcrypt.compare(current, user.hashedPassword))) return 'That is not your current password';
    attempt.succeeded();
  }
  const hashedPassword = await bcrypt.hash(password, 10);
  // Only in place of the one that was checked
  const { count } = await prisma.user.updateMany({ where: { id: userId, hashedPassword: user.hashedPassword }, data: { hashedPassword, updatedAt: Math.floor(Date.now() / 1000) } });
  return count === 1 ? null : 'The password has just been changed somewhere else. Try again.';
}
