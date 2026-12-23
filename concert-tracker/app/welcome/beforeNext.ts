/** What a step of the setup still has to do when somebody goes on (#198): artists ticked, but not followed yet. */
import { createContext, useContext, useEffect } from 'react';

/** False: it didn't work, and they stay. */
type Work = () => Promise<boolean>;
/** From SetupFrame.tsx. Outside the setup it does nothing. */
export const BeforeNext = createContext<(work: Work | null) => void>(() => {});

export function useBeforeNext(work: Work | null) {
  const announce = useContext(BeforeNext);
  // After every render: the work is a new function each time.
  useEffect(() => announce(work));
  useEffect(() => () => announce(null), [announce]);
}
