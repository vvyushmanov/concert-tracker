'use client';

/** A line under the top bar while the next page is on its way, so that a press on a link never looks like nothing happened (#419). */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { pageAddress, pageChange } from '@/lib/pageChange';

/** A page that is there by then needs no sign. */
const A_MOMENT_MS = 250;
/** It never came. */
const ENOUGH_MS = 60_000;

export default function PageProgress() {
  const address = pageAddress(usePathname(), useSearchParams());
  const isGoing = useSyncExternalStore(pageChange.subscribe, pageChange.isGoing, () => false);
  useEffect(() => pageChange.arrived(address), [address]);
  // Not a `status`: it stands on every page, mostly empty
  return <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[var(--bar-top)] z-[60]">{isGoing && <Line />}</div>;
}

function Line() {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timers = [setTimeout(() => setLate(true), A_MOMENT_MS), setTimeout(pageChange.giveUp, ENOUGH_MS)];
    return () => timers.forEach(clearTimeout);
  }, []);
  return isLate && (
    <>
      <span className="sr-only">The page is loading.</span>
      <span aria-hidden="true" className="page-progress" />
    </>
  );
}
