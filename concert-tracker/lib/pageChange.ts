/**
 * On the way to another page: from the press on a link until the page is there. Next.js says when it starts
 * (instrumentation-client.ts), app/components/PageProgress.tsx when it is over, and shows it.
 */
let isGoing = false;
let here = '';
const listeners = new Set<() => void>();
const set = (going: boolean) => {
  isGoing = going;
  listeners.forEach((listener) => listener());
};

/** Path and query, as `pageAddress` writes them: "#trips" is on the same page. */
export const pageAddress = (pathname: string, params: { toString(): string }) => `${pathname}?${params}`;

export const pageChange = {
  /** "Back" has changed the browser's address before it starts, so it is compared with the page that is shown. */
  start: (url: string) => {
    const to = new URL(url, window.location.href);
    set(pageAddress(to.pathname, to.searchParams) !== here);
  },
  arrived: (address: string) => {
    here = address;
    set(false);
  },
  giveUp: () => set(false),
  isGoing: () => isGoing,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
