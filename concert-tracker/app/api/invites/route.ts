import { auth } from '@/auth';
import { createInvite, MAX_OPEN_INVITES, openInvites } from '@/lib/invites';
import { availableProviders } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { publicOrigin } from '@/lib/publicUrl';

export const dynamic = 'force-dynamic';

const nowSec = () => Math.floor(Date.now() / 1000);

/** Who asks, and whose links they get to see: their own, or everybody's with `?all=1`, for an admin (#227). */
async function asking(request: Request): Promise<{ userId: number; isAdmin: boolean; query: URLSearchParams; whose: number | null } | Response> {
  const user = (await auth())?.user;
  if (!user?.id) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const [userId, isAdmin, query] = [parseInt(user.id), user.role === 'ADMIN', new URL(request.url).searchParams];
  const all = query.get('all') === '1';
  return all && !isAdmin ? Response.json({ error: 'Forbidden' }, { status: 403 }) : { userId, isAdmin, query, whose: all ? null : userId };
}

/** The invitations that still work (#196), without their links: only their hashes are stored. `ready`: this server has an app to join with. */
export async function GET(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  return Response.json({ invites: await openInvites(who.whose, nowSec()), ready: (await availableProviders()).length > 0 });
}

/** A new link. It is in this answer and nowhere else. */
export async function POST(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  const now = nowSec();
  if ((await openInvites(who.userId, now)).length >= MAX_OPEN_INVITES) {
    return Response.json({ error: `You have ${MAX_OPEN_INVITES} links that nobody has used yet. Take one back first.` }, { status: 409 });
  }
  const { id, token } = await createInvite(who.userId, now);
  return Response.json(
    { made: { id, url: `${publicOrigin(request.headers)}/invite/${token}` }, invites: await openInvites(who.whose, now), ready: true },
    { status: 201, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** `?id=`: the link stops working. Everybody takes back their own, an admin any. */
export async function DELETE(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  const id = Number(who.query.get('id') ?? NaN);
  if (!Number.isInteger(id)) return Response.json({ error: 'id is required' }, { status: 400 });
  await prisma.invite.deleteMany({ where: { id, ...(who.isAdmin ? {} : { createdById: who.userId }) } });
  return Response.json({ invites: await openInvites(who.whose, nowSec()), ready: true });
}
