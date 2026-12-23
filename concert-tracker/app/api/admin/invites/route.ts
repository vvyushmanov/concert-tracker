import { auth } from '@/auth';
import { createInvite } from '@/lib/invites';
import { availableProviders } from '@/lib/identities';
import { prisma } from '@/lib/prisma';
import { publicOrigin } from '@/lib/publicUrl';

export const dynamic = 'force-dynamic';

const nowSec = () => Math.floor(Date.now() / 1000);
async function admin(): Promise<number | null> {
  const user = (await auth())?.user;
  return user?.role === 'ADMIN' ? parseInt(user.id) : null;
}
const forbidden = () => Response.json({ error: 'Forbidden' }, { status: 403 });
const open = async () => (await prisma.invite.findMany({ where: { expiresAt: { gt: nowSec() } }, include: { createdBy: { select: { username: true } } }, orderBy: { id: 'desc' } }))
  .map(({ id, expiresAt, createdBy }) => ({ id, expiresAt, by: createdBy.username }));

/** The invitations that still work (#196), without their links: only their hashes are stored. `ready`: this server has an app to join with. */
export async function GET() {
  if ((await admin()) === null) return forbidden();
  return Response.json({ invites: await open(), ready: (await availableProviders()).length > 0 });
}

/** A new link. It is in this answer and nowhere else. */
export async function POST(request: Request) {
  const userId = await admin();
  if (userId === null) return forbidden();
  const { id, token } = await createInvite(userId, nowSec());
  return Response.json({ made: { id, url: `${publicOrigin(request.headers)}/invite/${token}` }, invites: await open(), ready: true }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}

/** `?id=`: the link stops working. */
export async function DELETE(request: Request) {
  if ((await admin()) === null) return forbidden();
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id)) return Response.json({ error: 'id is required' }, { status: 400 });
  await prisma.invite.deleteMany({ where: { id } });
  return Response.json({ invites: await open(), ready: true });
}
