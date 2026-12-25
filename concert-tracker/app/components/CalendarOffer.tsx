'use client';

/** Once, right after the first concert they are Going to: the calendar "Concerts" in their Google Calendar (#359). The server says when (lib/googleCalendar/account.ts). */
import { useEffect, useRef, useState } from 'react';
import { CalendarCheck } from 'lucide-react';
import { onSaved } from '@/lib/savedMarks';

const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';

export default function CalendarOffer() {
  const [open, setOpen] = useState(false);
  /** Whatever the answer was, it doesn't become a yes later. */
  const asked = useRef(false);
  useEffect(() => onSaved(async ({ status }) => {
    if (status !== 'GOING' || asked.current) return;
    asked.current = true;
    const r = await fetch('/api/settings/calendar/offer', { method: 'POST' }).catch(() => null);
    if (r?.ok && (await r.json().catch(() => null))?.offer) setOpen(true);
  }), []);

  if (!open) return null;
  return (
    // Above a concert's panel, which fills a phone's screen
    <section aria-labelledby="calendar-offer" className="fixed inset-x-4 bottom-[calc(var(--bar-bottom)+1rem)] z-[55] mx-auto max-w-md rounded-xl bg-white p-4 text-gray-900 shadow-xl ring-1 ring-gray-300 dark:bg-gray-800 dark:text-gray-100 dark:ring-gray-600">
      <h2 id="calendar-offer" role="status" className="flex items-center gap-2 font-semibold"><CalendarCheck aria-hidden="true" className="h-5 w-5 flex-none" />Have it in your Google Calendar?</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Every concert you mark as Going gets into a calendar of its own there, and changes when the concert does.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {/* Not a Link: it leaves the site */}
        <a href="/api/google/connect?to=calendar" className={`${button} bg-blue-700 text-white hover:bg-blue-800`}>Yes, connect it</a>
        <button type="button" onClick={() => setOpen(false)} className={`${button} text-gray-800 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700`}>No, thanks</button>
      </div>
    </section>
  );
}
