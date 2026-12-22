'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import BottomBar from './BottomBar';
import TopBar from './TopBar';
import { useFilterQuery } from '@/app/useFilterQuery';
import { takeEarlyClick } from '@/lib/earlyClick';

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
  onUnreadChange: () => void;
  onLogout: () => void;
}

/** Counts for the badges, polled every 30 seconds while signed in. */
function useCounts(signedIn: boolean) {
  const [unread, setUnread] = useState(0);
  const [requests, setRequests] = useState(0);

  const loadUnread = useCallback(async () => {
    try {
      const res = await fetch('/api/notifications');
      if (res.ok) setUnread((await res.json()).unreadCount);
    } catch (error) {
      console.error('Failed to fetch notifications:', error);
    }
  }, []);
  const loadRequests = useCallback(async () => {
    try {
      const res = await fetch('/api/friends/requests');
      if (res.ok) setRequests((await res.json()).incoming.length);
    } catch (error) {
      console.error('Failed to fetch friend requests:', error);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const load = () => {
      loadUnread();
      loadRequests();
    };
    load();
    const interval = setInterval(load, 30000);
    return () => clearInterval(interval);
  }, [signedIn, loadUnread, loadRequests]);

  return { unread, requests, loadUnread };
}

/** Clicks a button again that was clicked before it worked. */
function useEarlyClick() {
  const button = useRef<HTMLButtonElement | null>(null);
  // Part of the same step that makes the buttons work: a click is either kept or React's, never both.
  useLayoutEffect(() => {
    button.current = takeEarlyClick();
  }, []);
  // After the effects of everything on the page, which may set a component to its first state.
  useEffect(() => {
    button.current?.click();
    button.current = null;
  }, []);
}

/** The bars around every page. The sign-in page has none: nothing there leads anywhere yet. */
export default function AppShell({ children }: { children: React.ReactNode }) {
  useEarlyClick();
  const pathname = usePathname();
  const filters = useFilterQuery();
  const router = useRouter();
  const user = useSession().data?.user;
  const bars = pathname !== '/login';
  const { unread, requests, loadUnread } = useCounts(bars && !!user);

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
    onUnreadChange: loadUnread,
    onLogout: logout,
  };

  return (
    <>
      {bars && (
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-1 focus:z-[70] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gray-900"
        >
          Skip to content
        </a>
      )}
      {bars && <TopBar {...props} />}
      <main id="main-content" tabIndex={-1} className={`outline-none ${bars ? 'pt-[var(--bar-top)] pb-[var(--bar-bottom)]' : ''}`}>
        {children}
      </main>
      {bars && <BottomBar {...props} />}
    </>
  );
}
