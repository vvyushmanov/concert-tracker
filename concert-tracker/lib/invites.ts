/** Links with which one new person each can join (#196), docs/SIGN_IN.md. Server only. */
import { createHash, randomBytes } from 'crypto';
import { FriendshipStatus, NotificationType } from '@prisma/client';
import { link, type Account, type ProviderId } from '@/lib/identities';
import { trimNotifications } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { addUser } from '@/lib/users';

export const INVITE_LASTS = 7 * 86_400;
/** Of one user at a time (#227): enough for a round of friends, and nobody fills the table. */
export const MAX_OPEN_INVITES = 10;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class TooManyInvites extends Error {}

/** The token is only here: the table has its hash. Throws TooManyInvites when all of the user's are open. */
export async function createInvite(createdById: number, now: number): Promise<{ id: number; token: string; expiresAt: number }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = now + INVITE_LASTS;
  await retryWrite(() => prisma.invite.deleteMany({ where: { expiresAt: { lte: now } } }));
  const { id } = await retryWrite(() => prisma.$transaction(async (tx) => {
    // One at a time for each user: of many at once every one would count the same few links
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${createdById} FOR UPDATE`;
    if ((await tx.invite.count({ where: { createdById, expiresAt: { gt: now } } })) >= MAX_OPEN_INVITES) throw new TooManyInvites();
    return tx.invite.create({ data: { tokenHash: hash(token), createdById, createdAt: now, expiresAt } });
  }));
  return { id, token, expiresAt };
}

/** The links that still work, the newest first: of one user, or of everybody (null). */
export async function openInvites(createdById: number | null, now: number): Promise<{ id: number; expiresAt: number; by: string }[]> {
  const found = await prisma.invite.findMany({
    where: { expiresAt: { gt: now }, ...(createdById === null ? {} : { createdById }) },
    include: { createdBy: { select: { username: true } } },
    orderBy: { id: 'desc' },
  });
  return found.map(({ id, expiresAt, createdBy }) => ({ id, expiresAt, by: createdBy.username }));
}

/** Whose invitation it is; null: used, taken back, too old or made up. */
export async function openInvite(token: string, now: number): Promise<{ id: number; by: { id: number; username: string } } | null> {
  const found = await prisma.invite.findUnique({ where: { tokenHash: hash(token) }, include: { createdBy: { select: { id: true, username: true } } } });
  return found && found.expiresAt > now ? { id: found.id, by: found.createdBy } : null;
}

export type Joined = { kind: 'joined'; userId: number } | { kind: 'gone' } | { kind: 'name' };

/** A new user with this account as their way in, and whoever invited them as their first friend. All of it, or nothing. */
export async function join(token: string, username: string, provider: ProviderId, account: Account, now: number): Promise<Joined> {
  const joined = await retryWrite(() => prisma.$transaction(async (tx) => {
    const invite = await tx.invite.findUnique({ where: { tokenHash: hash(token) }, include: { createdBy: { include: { activeCountries: true } } } });
    if (!invite || invite.expiresAt <= now) return { kind: 'gone' as const };
    if (await tx.user.findUnique({ where: { username }, select: { id: true } })) return { kind: 'name' as const };
    // Of two at once only one deletes it.
    if ((await tx.invite.deleteMany({ where: { id: invite.id } })).count === 0) return { kind: 'gone' as const };
    const by = invite.createdBy;
    const stamps = { createdAt: now, updatedAt: now };
    const { id: userId } = await addUser(tx, { username, hashedPassword: '', role: 'USER' }, now);
    if (!(await link(tx, userId, provider, account, now))) throw new Error('the account has just become somebody else’s');
    // A start: the setup shows them next (#198), and they change what they like.
    await tx.userActiveCountry.createMany({ data: by.activeCountries.map(({ countryId }) => ({ userId, countryId, createdAt: now })) });
    await tx.friendship.create({ data: { userId: by.id, friendId: userId, status: FriendshipStatus.ACCEPTED, ...stamps } });
    await tx.notification.create({ data: { userId: by.id, type: NotificationType.FRIEND_ACCEPTED, fromUserId: userId, message: `${username} has joined by your invitation`, createdAt: now } });
    await tx.settingAuditLog.create({ data: { userId: by.id, username: by.username, key: 'USER_MANAGEMENT', oldValue: null, newValue: `${username} joined by invitation`, createdAt: now } });
    return { kind: 'joined' as const, userId, by: by.id };
  }));
  if (joined.kind === 'joined') await trimNotifications(joined.by);
  return joined.kind === 'joined' ? { kind: 'joined', userId: joined.userId } : joined;
}
