'use client';

import { useEffect, useState } from 'react';
import Bottom from './Bottom';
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
    const res = await fetch(`/api/trips/${said!.deleted}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deleted: false }) }).catch(() => null);
    if (!res?.ok) return setSaid({ ...said!, text: 'The trip is not back yet. Try again in a moment.' });
    setSaid(null);
    refresh();
  };
  return <Bottom message={said && { text: said.text, onClose: () => setSaid(null), ...(said.deleted && { button: 'Undo', onPress: restore }) }} />;
}
