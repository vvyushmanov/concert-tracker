'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLayoutEffect, type ComponentProps } from 'react';

/** Where a link to the open page leads, if that has another query, until the address has it. */
let leadingTo: string | null = null;

/** What leads to the page that is open leads to its top. Next.js 16 leaves it where it is, unless it was loaded with another query. */
export function toTopIfOpen(href: string) {
  const to = new URL(href, window.location.href);
  leadingTo = null;
  if (to.href === window.location.href) window.scrollTo(0, 0);
  else if (to.pathname === window.location.pathname) leadingTo = to.href;
}

/** For AppShell. Not at the press already: the browser keeps the place of the entry that is left, for Back. */
export function useWayToTop() {
  const params = useSearchParams();
  useLayoutEffect(() => {
    if (leadingTo === window.location.href) window.scrollTo(0, 0);
    leadingTo = null;
  }, [params]);
}

/** A link in the bars. */
export default function BarLink(props: ComponentProps<typeof Link> & { href: string }) {
  return <Link {...props} onNavigate={() => toTopIfOpen(props.href)} />;
}
