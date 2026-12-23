import { createContext } from 'react';

/** Asks for the counts in the bars again, for a page that changed what they count (AppShell.tsx). */
export const ReloadBadges = createContext<() => void>(() => {});
