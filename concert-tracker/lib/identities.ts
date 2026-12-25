/**
 * Which Google or Spotify account signs in as which user (#196), docs/SIGN_IN.md. Always found by
 * the account's ID there, never by an email address. Server only.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';

export type ProviderId = 'google' | 'spotify';
export interface Account {
  /** Its ID there. */
  subject: string;
  /** For the user to see which one it is. */
  name: string;
}

/** With which accounts one can sign in on this server: those it has an app for, in the global settings. */
export async function availableProviders(db: Prisma.TransactionClient = prisma): Promise<ProviderId[]> {
  const providers = ['google', 'spotify'] as const;
  const keys = (id: ProviderId) => ['ID', 'SECRET'].map((key) => `${id.toUpperCase()}_CLIENT_${key}`);
  const rows = await db.setting.findMany({ where: { key: { in: providers.flatMap(keys) } } });
  return providers.filter((id) => keys(id).every((key) => rows.find((r) => r.key === key)?.value.trim()));
}

export const whose = (provider: ProviderId, subject: string) =>
  prisma.identity.findUnique({ where: { provider_subject: { provider, subject } }, select: { userId: true } });

/** From now on this account signs in as this user, in place of another one of theirs. False: it is somebody else's here. */
export async function link(tx: Prisma.TransactionClient, userId: number, provider: ProviderId, account: Account, now: number): Promise<boolean> {
  const { subject } = account;
  const name = account.name.slice(0, 255);
  const known = await tx.identity.findUnique({ where: { provider_subject: { provider, subject } } });
  if (known && known.userId !== userId) return false;
  await tx.identity.upsert({
    where: { userId_provider: { userId, provider } },
    update: { subject, name },
    create: { userId, provider, subject, name, createdAt: now },
  });
  return true;
}

/** False, and nothing changes: they would have no way to sign in any more. */
/**
 * For more than signing in, such as a calendar (#237): the account signs them in from then on, too.
 * 'other': another one does already. 'taken': it signs in somebody else. Null: it is theirs.
 */
export async function linkSame(tx: Prisma.TransactionClient, userId: number, provider: ProviderId, account: Account, now: number): Promise<'other' | 'taken' | null> {
  const known = await tx.identity.findUnique({ where: { userId_provider: { userId, provider } }, select: { subject: true } });
  if (known && known.subject !== account.subject) return 'other';
  return (await link(tx, userId, provider, account, now)) ? null : 'taken';
}

export async function unlink(tx: Prisma.TransactionClient, userId: number, provider: ProviderId): Promise<boolean> {
  // The locks: of two at once, each would count on the other's.
  const [user] = await tx.$queryRaw<{ hashedPassword: string }[]>`SELECT hashedPassword FROM User WHERE id = ${userId} FOR UPDATE`;
  const all = await tx.$queryRaw<{ provider: ProviderId }[]>`SELECT provider FROM Identity WHERE userId = ${userId} FOR UPDATE`;
  if (!all.some((i) => i.provider === provider)) return true;
  if (!user?.hashedPassword) {
    const available = await availableProviders(tx);
    if (!all.some((i) => i.provider !== provider && available.includes(i.provider))) return false;
  }
  await tx.identity.deleteMany({ where: { userId, provider } });
  return true;
}

/** Why `unlink` refused, for the settings. */
export const LAST_WAY_IN = "This is your only way to sign in. Set a password first, or connect another account (Settings, Account).";

export const linkAccount = (userId: number, provider: ProviderId, account: Account, now: number) =>
  retryWrite(() => prisma.$transaction((tx) => link(tx, userId, provider, account, now)));
export const unlinkAccount = (userId: number, provider: ProviderId) =>
  retryWrite(() => prisma.$transaction((tx) => unlink(tx, userId, provider)));
