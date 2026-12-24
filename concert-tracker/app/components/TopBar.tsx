'use client';

import { Bell, ChevronDown, LogOut, Settings, ShieldCheck } from 'lucide-react';
import BarLink from './BarLink';
import Dropdown from './Dropdown';
import NotificationPanel from './NotificationPanel';
import { ADMIN_NAV, NAV, isActive } from './nav';
import { filterPageHref } from '@/lib/concertFilters';
import type { ShellProps } from './AppShell';

const BAR_BUTTON =
  'flex items-center gap-1.5 h-9 px-2 xl:px-2.5 rounded-lg text-sm font-medium hover:text-white hover:bg-shell-hover aria-expanded:text-white aria-expanded:bg-shell-active transition-colors';
/** The menu that holds the current page is lit like a nav item. */
const lit = (here: boolean) => (here ? 'bg-shell-active text-white' : 'text-shell-mute');
const PANEL =
  'absolute right-0 top-full mt-2 w-56 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-lg';
const PANEL_ITEM = 'flex w-full items-center gap-3 px-4 py-2.5 text-sm text-left hover:bg-gray-100 dark:hover:bg-gray-700';

/** The app's top bar: the main navigation from 1024 px up; below that, BottomBar has it. */
export default function TopBar({ pathname, filters, user, isAdmin, unread, requests, onLogout }: ShellProps) {
  const adminHere = ADMIN_NAV.some(({ href }) => isActive(href, pathname));

  return (
    <header className="shell fixed inset-x-0 top-0 z-40 h-12 bg-shell text-shell-ink">
      <div className="page-column flex h-full items-center gap-2">
        <BarLink href={filterPageHref('/', filters)} className="mr-1 xl:mr-5 flex flex-none items-center gap-2 font-head text-[21px] font-bold leading-none">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-shell-brand" />
          Concert Tracker
        </BarLink>

        <nav aria-label="Main" className="hidden lg:flex items-center gap-0.5">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = isActive(href, pathname);
            return (
              <BarLink
                key={href}
                href={filterPageHref(href, filters)}
                aria-current={active ? 'page' : undefined}
                className={`flex h-9 items-center gap-1.5 rounded-lg px-2 xl:px-2.5 text-sm font-medium transition-colors ${
                  active ? 'bg-shell-active text-white' : 'text-shell-mute hover:bg-shell-hover hover:text-white'
                }`}
              >
                {/* From 1024 to 1279 px there is room for the words only, with an admin's menu and a badge */}
                <Icon aria-hidden="true" className={`hidden h-4 w-4 flex-none xl:block ${active ? 'text-shell-brand' : ''}`} />
                {label}
                {href === '/friends' && requests > 0 && <Badge count={requests} what="friend requests" />}
              </BarLink>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          {isAdmin && (
            <div className="hidden lg:block">
              <Dropdown
                buttonClassName={`${BAR_BUTTON} ${lit(adminHere)}`}
                button={
                  <>
                    <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                    Admin
                    <ChevronDown aria-hidden="true" className="hidden xl:block h-3.5 w-3.5" />
                  </>
                }
              >
                {(close) => (
                  <nav aria-label="Admin" className={PANEL}>
                    {ADMIN_NAV.map(({ href, label, icon: Icon }) => (
                      <BarLink
                        key={href}
                        href={href}
                        onClick={close}
                        aria-current={isActive(href, pathname) ? 'page' : undefined}
                        className={`${PANEL_ITEM} aria-[current=page]:font-semibold`}
                      >
                        <Icon aria-hidden="true" className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                        {label}
                      </BarLink>
                    ))}
                  </nav>
                )}
              </Dropdown>
            </div>
          )}

          <Dropdown
            label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
            buttonClassName={`${BAR_BUTTON} ${lit(pathname === '/notifications')} relative justify-center max-lg:h-11 max-lg:w-11`}
            button={
              <>
                <Bell aria-hidden="true" className="h-5 w-5" />
                {unread > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute right-0.5 top-0.5 max-lg:right-1 max-lg:top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-700 px-1 text-[10px] font-bold text-white"
                  >
                    {unread > 9 ? '9+' : unread}
                  </span>
                )}
              </>
            }
          >
            {(close) => <NotificationPanel onClose={close} />}
          </Dropdown>

          {user && (
          <div className="hidden lg:block">
            <Dropdown
              label={`Account: ${user.username}`}
              buttonClassName={`${BAR_BUTTON} ${lit(pathname === '/settings')}`}
              button={
                <>
                  <Avatar name={user.username} />
                  <ChevronDown aria-hidden="true" className="hidden xl:block h-3.5 w-3.5" />
                </>
              }
            >
              {(close) => (
                <div className={PANEL}>
                  <p className="truncate border-b border-gray-200 dark:border-gray-700 px-4 pb-2.5 pt-1.5 text-sm font-semibold">
                    {user.username}
                    <span className="block text-xs font-normal text-gray-600 dark:text-gray-400">{isAdmin ? 'Admin' : 'User'}</span>
                  </p>
                  <BarLink href="/settings" onClick={close} className={`${PANEL_ITEM} mt-1.5`}>
                    <Settings aria-hidden="true" className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                    Settings
                  </BarLink>
                  <button type="button" onClick={onLogout} className={PANEL_ITEM}>
                    <LogOut aria-hidden="true" className="h-4 w-4 text-gray-500 dark:text-gray-400" />
                    Log out
                  </button>
                </div>
              )}
            </Dropdown>
          </div>
          )}
        </div>
      </div>
    </header>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white">
      {name[0]?.toUpperCase() ?? '?'}
    </span>
  );
}

export function Badge({ count, what }: { count: number; what: string }) {
  return (
    <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-700 px-1 text-[11px] font-bold leading-none text-white">
      {count > 9 ? '9+' : count}
      <span className="sr-only"> {what}</span>
    </span>
  );
}
