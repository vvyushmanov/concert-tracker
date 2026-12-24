'use client';

import { useCallback, useContext, useEffect, useState } from 'react';
import { ReloadBadges } from './BadgesContext';

export interface Notification {
  id: number;
  type: string;
  message: string;
  read: boolean;
  createdAt: number;
  fromUser: {
    id: number;
    username: string;
  } | null;
  concertId: number | null;
}

const send = (method: string, url: string, body?: object) =>
  fetch(url, { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });

/** The user's notifications, for the panel under the bell and their page (`all`). The bell follows every change. */
export function useNotifications({ all = false } = {}) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reloadBadges = useContext(ReloadBadges);

  useEffect(() => {
    fetch(all ? '/api/notifications?all=1' : '/api/notifications')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => setNotifications(data.notifications))
      .catch(() => setError("Couldn't load the notifications. Try again later."))
      .finally(() => setLoading(false));
  }, [all]);

  /** Shown only once it is done, so that nothing looks read or deleted that isn't. */
  const change = useCallback(
    async (request: () => Promise<Response>, done: (now: Notification[]) => Notification[]) => {
      setError(null);
      try {
        const res = await request();
        // 404: not there any more, for example deleted on another page, as wanted.
        // Redirected: to the sign-in page, which answers 200, and nothing was changed.
        if (res.redirected || (!res.ok && res.status !== 404)) throw new Error(`HTTP ${res.status}`);
        setNotifications(done);
        reloadBadges();
      } catch {
        setError("Couldn't save. Try again.");
      }
    },
    [reloadBadges]
  );

  return {
    notifications,
    loading,
    error,
    markAsRead: (id: number) =>
      change(
        () => send('PATCH', '/api/notifications', { notificationIds: [id] }),
        (now) => now.map((n) => (n.id === id ? { ...n, read: true } : n))
      ),
    /** All there were when the list was loaded, older ones than it shows too: not one that came since, which nobody has seen. */
    markAllAsRead: () =>
      change(
        () => send('PATCH', '/api/notifications', { markAllRead: true, upTo: Math.max(...notifications.map((n) => n.id)) }),
        (now) => now.map((n) => ({ ...n, read: true }))
      ),
    deleteNotification: (id: number) =>
      change(
        () => send('DELETE', `/api/notifications/${id}`),
        (now) => now.filter((n) => n.id !== id)
      ),
  };
}
