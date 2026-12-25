import { NotificationType } from '@prisma/client';
import { concertHref } from '@/lib/concertFilters';

/**
 * Where a click on a notification leads. `query`: the filters to come back to (useFilterQuery).
 * The new concerts of a message (#9) come without them: a filter would hide some of what it announced.
 */
export function notificationHref(n: { id: number; type: string; concertId: number | null; tripId: number | null }, query: string): string {
  if (n.tripId != null) return `/trips/${n.tripId}`;
  if (n.concertId != null) return concertHref(n.concertId, query);
  if (n.type === NotificationType.NEW_CONCERTS) return `/?news=${n.id}`;
  if (n.type === NotificationType.SPOTIFY) return '/settings?tab=spotify';
  if (n.type === NotificationType.CALENDAR) return '/settings?tab=calendar';
  if (n.type === NotificationType.BACKUP) return '/settings?tab=backup';
  if (n.type === NotificationType.TRIP) return '/trips';
  return '/friends';
}
