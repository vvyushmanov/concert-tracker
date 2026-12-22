'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { LogOut, Menu, Settings, X } from 'lucide-react';
import { ADMIN_NAV, BOTTOM_BAR_ITEMS, NAV, isActive, type NavItem } from './nav';
import { Avatar, Badge } from './TopBar';
import { filterPageHref } from '@/lib/concertFilters';
import type { ShellProps } from './AppShell';

const TAB =
  'flex h-full w-full flex-col items-center justify-center gap-1 text-[11px] font-medium leading-none';
const ICON_PILL = 'relative flex h-7 w-14 items-center justify-center rounded-full';

/** Navigation below 1024 px: four tabs on a phone, all six on a tablet, and "More" with the rest. */
export default function BottomBar({ pathname, filters, user, isAdmin, requests, onLogout }: ShellProps) {
  const sheetRef = useRef<HTMLDialogElement>(null);
  const onPhoneBar = (item: NavItem) => NAV.slice(0, BOTTOM_BAR_ITEMS).includes(item);
  const settings: NavItem = { href: '/settings', label: 'Settings', icon: Settings };
  const current = [...NAV, settings, ...(isAdmin ? ADMIN_NAV : [])].find((item) => isActive(item.href, pathname));
  // Lit when the current page is in the sheet: Countries and Friends are there on a phone only.
  const more = !current || onPhoneBar(current)
    ? { text: 'text-shell-mute', pill: '', icon: '' }
    : NAV.includes(current)
      ? { text: 'text-shell-mute max-sm:text-white', pill: 'max-sm:bg-shell-active', icon: 'max-sm:text-shell-brand' }
      : { text: 'text-white', pill: 'bg-shell-active', icon: 'text-shell-brand' };
  const close = () => sheetRef.current?.close();

  // Turning a tablet can bring back the top navigation while the sheet is open.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1024px)');
    const onChange = () => wide.matches && sheetRef.current?.close();
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);

  return (
    <>
      <nav aria-label="Main" className="shell lg:hidden fixed inset-x-0 bottom-0 z-40 bg-shell pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex h-14 max-w-xl sm:max-w-2xl">
          {NAV.map((item) => {
            const { href, label, icon: Icon } = item;
            const active = item === current;
            return (
              <li key={href} className={`flex-1 ${onPhoneBar(item) ? '' : 'max-sm:hidden'}`}>
                <Link href={filterPageHref(href, filters)} aria-current={active ? 'page' : undefined} className={`${TAB} ${active ? 'text-white' : 'text-shell-mute'}`}>
                  <span className={`${ICON_PILL} ${active ? 'bg-shell-active' : ''}`}>
                    <Icon aria-hidden="true" className={`h-5 w-5 ${active ? 'text-shell-brand' : ''}`} />
                    {href === '/friends' && requests > 0 && <TabBadge count={requests} />}
                  </span>
                  {label}
                </Link>
              </li>
            );
          })}
          <li className="flex-1">
            <button type="button" aria-haspopup="dialog" onClick={() => sheetRef.current?.showModal()} className={`${TAB} ${more.text}`}>
              <span className={`${ICON_PILL} ${more.pill}`}>
                <Menu aria-hidden="true" className={`h-5 w-5 ${more.icon}`} />
                {requests > 0 && (
                  <span className="sm:hidden">
                    <TabBadge count={requests} />
                  </span>
                )}
              </span>
              More
            </button>
          </li>
        </ul>
      </nav>

      <dialog
        ref={sheetRef}
        aria-label="Menu"
        // A click on the backdrop lands on the dialog itself: its content fills it.
        onClick={(e) => e.target === e.currentTarget && close()}
        className="shell fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full max-w-xl max-h-[85dvh] overflow-y-auto rounded-t-2xl bg-white dark:bg-gray-900 p-0 text-gray-900 dark:text-gray-100 backdrop:bg-black/50"
      >
        <div className="px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-3 pb-2">
            {user && <Avatar name={user.username} />}
            <p className="min-w-0 flex-1 truncate font-semibold">{user?.username}</p>
            <button
              type="button"
              aria-label="Close menu"
              onClick={close}
              className="flex h-11 w-11 flex-none items-center justify-center rounded-lg bg-gray-100 dark:bg-gray-800"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
          <SheetLinks label="More pages" items={[...NAV.filter((item) => !onPhoneBar(item)), settings]} pathname={pathname} requests={requests} onNavigate={close} />
          {isAdmin && (
            <div className="mt-2 border-t border-gray-200 dark:border-gray-700 pt-3">
              <p className="px-3 pb-1 text-xs font-semibold text-gray-600 dark:text-gray-400">Admin</p>
              <SheetLinks label="Admin" items={ADMIN_NAV} pathname={pathname} requests={0} onNavigate={close} />
            </div>
          )}
          <div className="mt-2 border-t border-gray-200 dark:border-gray-700 pt-2">
            <button type="button" onClick={onLogout} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 font-medium">
              <LogOut aria-hidden="true" className="h-5 w-5 text-gray-500 dark:text-gray-400" />
              Log out
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}

function TabBadge({ count }: { count: number }) {
  return (
    <span className="absolute -top-1 right-0">
      <Badge count={count} what="friend requests" />
    </span>
  );
}

function SheetLinks(props: { label: string; items: NavItem[]; pathname: string; requests: number; onNavigate: () => void }) {
  return (
    <nav aria-label={props.label}>
      <ul>
        {props.items.map(({ href, label, icon: Icon }) => (
          <li key={href} className={NAV.some((item) => item.href === href) ? 'sm:hidden' : ''}>
            <Link
              href={href}
              onClick={props.onNavigate}
              aria-current={isActive(href, props.pathname) ? 'page' : undefined}
              className="flex min-h-12 items-center gap-3 rounded-lg px-3 font-medium aria-[current=page]:bg-gray-100 dark:aria-[current=page]:bg-gray-800"
            >
              <Icon aria-hidden="true" className="h-5 w-5 text-gray-500 dark:text-gray-400" />
              {label}
              {href === '/friends' && props.requests > 0 && (
                <span className="ml-auto">
                  <Badge count={props.requests} what="requests" />
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
