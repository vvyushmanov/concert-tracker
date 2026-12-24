'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import Bottom, { type Message } from './Bottom';
import { send } from './send';
import { takeSaid, useRefresh } from './useRefresh';

interface List {
  /** Tells the user something at the bottom of the page, in place of what was said there before. */
  say: (message: Message | null) => void;
  /** Loads the lists again. */
  refresh: () => void;
}
const Context = createContext<List>({ say: () => {}, refresh: () => {} });
export const useList = () => useContext(Context);

/** Around the lists of trips: what has just happened, and a trip that was deleted a moment ago can come back. */
export default function WhatHappened({ children }: { children: ReactNode }) {
  const { refresh } = useRefresh();
  const [message, say] = useState<Message | null>(null);
  useEffect(() => {
    const said = takeSaid();
    if (!said) return;
    const restore = async () => {
      const answer = await send(`/${said.deleted}`, 'PATCH', { deleted: false });
      if (!answer?.ok) return say({ text: 'The trip is not back yet. Try again in a moment.', ...undo });
      say(null);
      refresh();
    };
    const undo = said.deleted ? { button: 'Undo', onPress: restore } : {};
    // eslint-disable-next-line react-hooks/set-state-in-effect -- taking the message empties it, and a status that is on the page from the start isn't read out
    say({ text: said.text, ...undo });
  }, [refresh]);

  const list = useMemo(() => ({ say, refresh }), [refresh]);
  return (
    <Context.Provider value={list}>
      {children}
      <Bottom message={message && { ...message, onClose: () => say(null) }} />
    </Context.Provider>
  );
}
