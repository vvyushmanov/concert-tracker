/**
 * A session follows its user: at every request it takes the name and the role the database has now, and
 * the session of an account that is gone is over. One look-up by the primary key (auth.ts, `jwt`).
 */
import type { JWT } from '@auth/core/jwt';
import type { PrismaClient } from '@prisma/client';

/** The session's token as its user is now; null: there is no such user, and Auth.js ends the session. */
export async function followUser(token: JWT, db: Pick<PrismaClient, 'user'>): Promise<JWT | null> {
  const id = Number(token.id);
  if (!Number.isSafeInteger(id)) return null;
  let user;
  try {
    user = await db.user.findUnique({ where: { id }, select: { username: true, role: true } });
  } catch (error) {
    // An error here would make Auth.js delete the cookie: a database that is restarting would sign everybody out.
    console.error('The session keeps the role it had, the database gave no answer:', error);
    return token;
  }
  return user && { ...token, name: user.username, username: user.username, role: user.role };
}
