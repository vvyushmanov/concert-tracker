/**
 * Google is disconnected (#196): the calendar "Concerts" (#237) and the backup on Google Drive (#326) go with
 * it, and stay there as they are. Only here the permission is given back: Google takes back all the app may
 * do for this user at once, on every server that shares the app. Server only.
 */
import { forgetDrive } from '@/lib/driveBackup/account';
import { openToken as openDrive } from '@/lib/driveBackup/copy';
import { disconnectCalendar } from '@/lib/googleCalendar/account';
import { openToken as openCalendar } from '@/lib/googleCalendar/sync';
import { prisma } from '@/lib/prisma';
import { revoke } from './http';

export async function disconnectGoogle(userId: number): Promise<void> {
  const [calendar, drive] = await Promise.all([
    prisma.googleCalendar.findUnique({ where: { userId }, select: { refreshToken: true } }),
    prisma.driveBackup.findUnique({ where: { userId }, select: { refreshToken: true } }),
  ]);
  await disconnectCalendar(userId, 'forget');
  await forgetDrive(userId);
  // Switched off, they have their keys still, for this. One that is over takes nothing back: then the other one may.
  // If Google doesn't answer, the app stays among those in their Google account, and nobody here has the key.
  for (const refresh of [calendar && openCalendar(calendar.refreshToken), drive && openDrive(drive.refreshToken)]) {
    if (refresh && (await revoke(refresh)).kind === 'ok') return console.log(`[google] user ${userId}: permission given back`);
  }
}
