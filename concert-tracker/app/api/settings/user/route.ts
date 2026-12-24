import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { jsonFrom } from '@/lib/requestInput';

/** What a user sets through this route, with the defaults. Their other settings have routes of their own. */
const SETTINGS = [{ key: 'MAP_PRIVACY_GLOBAL', value: 'false', valueType: 'bool' }];

export async function GET() {
  const session = await auth();
  if (!session) return new Response('Unauthorized', { status: 401 });

  const userId = parseInt(session.user.id);
  const stored = await prisma.userSetting.findMany({ where: { userId, key: { in: SETTINGS.map((s) => s.key) } } });
  return Response.json(SETTINGS.map((setting) => stored.find((s) => s.key === setting.key) ?? setting));
}

export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return new Response('Unauthorized', { status: 401 });

  const userId = parseInt(session.user.id);
  const updates: { key: string; value: unknown }[] | null = await jsonFrom(request);
  if (!Array.isArray(updates) || !updates.every((u) => typeof u?.key === 'string')) {
    return Response.json({ error: 'A list of {key, value} is required' }, { status: 400 });
  }
  const unknown = updates.find((u) => !SETTINGS.some((s) => s.key === u.key));
  if (unknown) {
    // A page from before the setting was removed
    return Response.json({ error: `There is no setting ${unknown.key} any more. Reload the page.` }, { status: 400 });
  }
  const now = Math.floor(Date.now() / 1000);

  for (const { key, value } of updates) {
    const { valueType } = SETTINGS.find((s) => s.key === key)!;
    await prisma.userSetting.upsert({
      where: { userId_key: { userId, key } },
      update: { value: String(value), valueType, updatedAt: now },
      create: { userId, key, value: String(value), valueType, createdAt: now, updatedAt: now }
    });
  }

  return Response.json({ success: true });
}
