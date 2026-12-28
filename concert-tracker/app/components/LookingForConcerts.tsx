'use client';

/**
 * Whose concerts are being looked for (#350). Meanwhile it asks every few seconds how far that is, and has the page loaded
 * anew when somebody is through: their concerts are then simply there. Nothing to say, nothing on the page.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Clock } from 'lucide-react';
import Waiting from '@/app/components/Waiting';
import type { Looking } from '@/lib/concertSearch/soon';
import { lookingText, onlyOf } from '@/lib/lookingText';

/** An answer that hasn't come by then doesn't hold up the next look. */
const ENOUGH_MS = 20_000;

const key = (search: Looking | null) => JSON.stringify([search?.looking, search?.later].map((all) => all?.map((a) => a.id)));

/** `artistId`: only of this artist. */
export default function LookingForConcerts({ search, artistId, className = '' }: { search: Looking | null; artistId?: number; className?: string }) {
  const router = useRouter();
  const said = onlyOf(search, artistId);
  const count = said?.looking.length ?? 0;
  const onPage = key(said);

  useEffect(() => {
    if (count === 0) return;
    let isGone = false;
    let isAsking = false; // one look at a time, however slow the answer is
    const look = async () => {
      if (document.hidden || isAsking) return;
      isAsking = true;
      const answer: { search: Looking | null } | null = await fetch('/api/user-artists/looking', { signal: AbortSignal.timeout(ENOUGH_MS) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      isAsking = false;
      if (answer && !isGone && key(onlyOf(answer.search, artistId)) !== onPage) router.refresh();
    };
    const timer = setInterval(look, count > 3 ? 10_000 : 4000); // a whole list takes some minutes, and each time the page is loaded anew
    return () => { isGone = true; clearInterval(timer); };
  }, [count, onPage, artistId, router]);

  if (!said) return null;
  if (count > 0) return <Waiting className={className}>{lookingText(said)}</Waiting>;
  return (
    <p role="status" className={`flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300 ${className}`}>
      <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none" />
      <span className="min-w-0 break-words">{lookingText(said)}</span>
    </p>
  );
}
