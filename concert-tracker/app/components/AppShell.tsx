'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { ReloadBadges } from './BadgesContext';
import { useWayToTop } from './BarLink';
import BottomBar from './BottomBar';
import CalendarOffer from './CalendarOffer';
import PageProgress from './PageProgress';
import TopBar from './TopBar';
import { useFilterQuery } from '@/app/useFilterQuery';
import { takeEarlyInput, typeAgain } from '@/lib/earlyInput';

export interface ShellProps {
  pathname: string;
  /** The filters that Concerts, Calendar and Map share, for the links to them (filterPageHref). */
  filters: string;
  /** Unknown for a moment when the session can't be read (server restarting): the menus stay. */
  user?: { username: string };
  isAdmin: boolean;
  /** Unread notifications. */
  unread: number;
  /** Friend requests waiting for an answer. */
  requests: number;
  onLogout: () => void;
}

/** A count from the server. An answer that a later question has overtaken is dropped. */
function useCount(url: string, read: (answer: any) => number) {
  const [count, setCount] = useState(0);
  const asked = useRef(0);
  const reading = useRef(read);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const now = reading.current(await res.json());
      if (mine === asked.current) setCount(now);
    } catch (error) {
      console.error(`Failed to fetch ${url}:`, error);
    }
  }, [url]);
  return [count, load] as const;
}

/** Counts for the badges, polled every 30 seconds while signed in. `reload`: at once, after a change. */
function useCounts(signedIn: boolean) {
  const [unread, loadUnread] = useCount('/api/notifications', (answer) => answer.unreadCount);
  const [requests, loadRequests] = useCount('/api/friends/requests', (answer) => answer.incoming.length);

  const reload = useCallback(() => {
    loadUnread();
    loadRequests();
  }, [loadUnread, loadRequests]);

  useEffect(() => {
    if (!signedIn) return;
    reload();
    const interval = setInterval(reload, 30000);
    return () => clearInterval(interval);
  }, [signedIn, reload]);

  return { unread, requests, reload };
}

/** Types text and clicks a button again that came before the page worked. */
function useEarlyInput() {
  const early = useRef<ReturnType<typeof takeEarlyInput> | null>(null);
  // Part of the same step that makes the page work: a click is either kept or React's, never both.
  useLayoutEffect(() => {
    early.current = takeEarlyInput();
  }, []);
  // After the effects of everything on the page, which may set a component to its first state. And
  // once React is through with them: only then it draws the text before the click, which may send it.
  useEffect(() => {
    const { typed, button } = early.current!;
    queueMicrotask(() => {
      typed.forEach(typeAgain);
      button?.click();
    });
  }, []);
}

/** The bars around every page. The sign-in page, an invitation and the first setup have none: nothing there leads anywhere yet. */
export default function AppShell({ children }: { children: React.ReactNode }) {
  useEarlyInput();
  useWayToTop();
  const pathname = usePathname();
  const filters = useFilterQuery();
  const router = useRouter();
  const user = useSession().data?.user;
  const bars = !['/login', '/welcome'].includes(pathname) && !pathname.startsWith('/invite/');
  const { unread, requests, reload } = useCounts(bars && !!user);

  const logout = async () => {
    // Relative client-side redirect: the server-built URL is the container's
    // bind address (0.0.0.0:3000) when there's no proxy in front, not our host
    await signOut({ redirect: false });
    router.push('/login');
    router.refresh();
  };
  const props: ShellProps = {
    pathname,
    filters,
    user,
    isAdmin: user?.role === 'ADMIN',
    unread,
    requests,
    onLogout: logout,
  };

  return (
    <ReloadBadges.Provider value={reload}>
      {bars && (
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-1 focus:z-[70] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gray-900"
        >
          Skip to content
        </a>
      )}
      {bars && <TopBar {...props} />}
      <PageProgress />
      <main id="main-content" tabIndex={-1} className={`outline-none ${bars ? 'pt-[var(--bar-top)] pb-[var(--bar-bottom)]' : ''}`}>
        {children}
      </main>
      {bars && <BottomBar {...props} />}
      {bars && <CalendarOffer />}
    </ReloadBadges.Provider>
  );
}
