'use client';

import ConcertDrawer from './components/ConcertDrawer';
import { useConcertUrl } from './useConcertUrl';
import { useViewerToday } from '@/lib/useViewerToday';

/** The concert drawer alone, for a viewer with no list: a shared `?concert=ID` link still opens. */
export default function SharedConcertDrawer({ serverToday }: { serverToday: number }) {
  const today = useViewerToday(serverToday);
  const { concertId, openConcert, closeConcert } = useConcertUrl();
  return (
    <ConcertDrawer concertId={concertId} today={today} onClose={closeConcert} onOpenConcert={openConcert} />
  );
}
