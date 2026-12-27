import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { SEARCH_KEYS, searchProblem } from '@/lib/concertSearch/settings';
import { jsonFrom } from '@/lib/requestInput';
import { checkFlightsNow } from '@/lib/flights/job';
import { APP_KEYS as GOOGLE_KEYS } from '@/lib/google/api';
import { APP_KEYS as SPOTIFY_KEYS } from '@/lib/spotify/account';
import { checkSpotifyNow } from '@/lib/spotify/job';
import { checkSetlistsNow, SETLIST_KEY } from '@/lib/setlists/store';
import { askRidesNow, CONTACT_KEY, isContact } from '@/lib/trips/rideTimes';

/** Every global setting there is: the page shows these, and no other can be stored. */
const KEYS = ['FANART_API_KEY', 'TRAVELPAYOUTS_TOKEN', 'IGNAV_API_KEY', ...SPOTIFY_KEYS, ...GOOGLE_KEYS, SETLIST_KEY, CONTACT_KEY, ...SEARCH_KEYS];

export async function GET() {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  const stored = await prisma.setting.findMany({ where: { key: { in: KEYS } } });
  return Response.json(KEYS.map((key) => stored.find((s) => s.key === key) ?? { key, value: '', valueType: 'string' }));
}

export async function PATCH(request: Request) {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  const updates: { key: string; value: unknown; valueType: string }[] | null = await jsonFrom(request);
  if (!Array.isArray(updates) || !updates.every((u) => typeof u?.key === 'string')) {
    return Response.json({ error: 'A list of {key, value, valueType} is required' }, { status: 400 });
  }
  const unknown = updates.find((u) => !KEYS.includes(u.key));
  if (unknown) {
    // A page from before the setting was removed
    return Response.json({ error: `There is no setting ${unknown.key} any more. Reload the page.` }, { status: 400 });
  }
  const contact = String(updates.find((u) => u.key === CONTACT_KEY)?.value ?? '').trim();
  if (contact && !isContact(contact)) {
    return Response.json({ error: 'TRANSITOUS CONTACT is an address on the web, beginning with https://, or for mail' }, { status: 400 });
  }
  const problem = updates.map((u) => searchProblem(u.key, String(u.value ?? ''))).find(Boolean);
  if (problem) return Response.json({ error: problem }, { status: 400 });
  const userId = parseInt(session.user.id);
  const now = Math.floor(Date.now() / 1000);
  const changed = new Set<string>();

  for (const { key, value, valueType } of updates) {
    // Get old value for audit log
    const oldSetting = await prisma.setting.findUnique({ where: { key } });
    const newValue = String(value);
    const oldValue = oldSetting?.value || null;
    
    // Only update and log if value actually changed
    if (oldValue !== newValue) {
      // Update setting
      await prisma.setting.upsert({
        where: { key },
        update: { value: newValue, valueType, updatedAt: now },
        create: { key, value: newValue, valueType, createdAt: now, updatedAt: now }
      });

      changed.add(key);

      // Create audit log entry only for actual changes
      await prisma.settingAuditLog.create({
        data: {
          userId,
          username: session.user.username,
          key,
          oldValue,
          newValue,
          createdAt: now
        }
      });
    }
  }

  // A new key ends the pause its predecessor earned.
  if (changed.has('TRAVELPAYOUTS_TOKEN')) await checkFlightsNow('aviasales');
  if (changed.has('IGNAV_API_KEY')) await checkFlightsNow('ignav');
  if (SPOTIFY_KEYS.some((key) => changed.has(key))) await checkSpotifyNow();
  if (changed.has(SETLIST_KEY)) await checkSetlistsNow();
  if (changed.has(CONTACT_KEY)) await askRidesNow();

  return Response.json({ success: true });
}
