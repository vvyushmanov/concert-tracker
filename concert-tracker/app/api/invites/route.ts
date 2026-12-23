import { auth } from '@/auth';
import { createInvite, MAX_OPEN_INVITES, openInvites, TooManyInvites } from '@/lib/invites';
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

/** The invitations that still work (#196), without their links: only their hashes are stored. `providers`: with what somebody can join here. */
const answer = async (whose: number | null, now: number) => ({ invites: await openInvites(whose, now), providers: await availableProviders() });

export async function GET(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  return Response.json(await answer(who.whose, nowSec()));
}

/** A new link. It is in this answer and nowhere else. */
export async function POST(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  const now = nowSec();
  try {
    const { id, token } = await createInvite(who.userId, now);
    const made = { id, url: `${publicOrigin(request.headers)}/invite/${token}` };
    return Response.json({ made, ...(await answer(who.whose, now)) }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (!(e instanceof TooManyInvites)) throw e;
    const error = `You have ${MAX_OPEN_INVITES} links that nobody has used yet. Take one back first.`;
    return Response.json({ error, ...(await answer(who.whose, now)) }, { status: 409 });
  }
}

/** `?id=`: the link stops working. Everybody takes back their own, an admin any. */
export async function DELETE(request: Request) {
  const who = await asking(request);
  if (who instanceof Response) return who;
  const id = Number(who.query.get('id') ?? NaN);
  if (!Number.isInteger(id)) return Response.json({ error: 'id is required' }, { status: 400 });
  await prisma.invite.deleteMany({ where: { id, ...(who.isAdmin ? {} : { createdById: who.userId }) } });
  return Response.json(await answer(who.whose, nowSec()));
}
