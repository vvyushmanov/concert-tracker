'use client';

import Link from 'next/link';
import type { ComponentProps } from 'react';

/** A link in the bars. The one to the page that is open leads to its top: Next.js 16 loads that page again, but leaves it where it is. */
export default function BarLink(props: ComponentProps<typeof Link> & { href: string }) {
  return (
    <Link
      {...props}
      onNavigate={() => {
        if (new URL(props.href, window.location.href).href === window.location.href) window.scrollTo(0, 0);
      }}
    />
  );
}
