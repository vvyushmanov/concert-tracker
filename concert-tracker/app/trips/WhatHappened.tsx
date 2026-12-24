'use client';

import { useEffect, useState } from 'react';
import Bottom from './Bottom';
import { send } from './send';
import { takeSaid, useRefresh, type Said } from './useRefresh';

/** On "My trips": a trip was deleted a moment ago, and can come back. */
export default function WhatHappened() {
  const { refresh } = useRefresh();
  const [said, setSaid] = useState<Said | null>(null);
  useEffect(() => {
    const message = takeSaid();
    if (message) setSaid(message);
  }, []);

  const restore = async () => {
    const answer = await send(`/${said!.deleted}`, 'PATCH', { deleted: false });
    if (!answer?.ok) return setSaid({ ...said!, text: 'The trip is not back yet. Try again in a moment.' });
    setSaid(null);
    refresh();
  };
  return <Bottom message={said && { text: said.text, onClose: () => setSaid(null), ...(said.deleted && { button: 'Undo', onPress: restore }) }} />;
}
