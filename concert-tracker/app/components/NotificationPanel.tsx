'use client';

import { useRouter } from 'next/navigation';
import { CalendarCheck, CalendarX, CloudAlert, Headphones, Music, Plane, TriangleAlert, UserCheck, UserPlus, X } from 'lucide-react';
import { NotificationType } from '@prisma/client';
import Waiting from '@/app/components/Waiting';
import { useFilterQuery } from '@/app/useFilterQuery';
import { toTopIfOpen } from './BarLink';
import { notificationHref } from './notificationLink';
import { useNotifications, type Notification } from './useNotifications';

interface NotificationPanelProps {
  onClose: () => void;
}

export default function NotificationPanel({ onClose }: NotificationPanelProps) {
  const { notifications, loading, error, markAsRead, markAllAsRead, deleteNotification } = useNotifications();
  const router = useRouter();
  const filterQuery = useFilterQuery();

  const open = (href: string) => {
    onClose();
    toTopIfOpen(href);
    router.push(href);
  };

  const handleNotificationClick = async (notification: Notification) => {
    if (!notification.read) {
      await markAsRead(notification.id);
    }
    open(notificationHref(notification, filterQuery));
  };

  const formatTime = (timestamp: number) => {
    const date = new Date(timestamp * 1000);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  return (
    <div
      // On a phone the panel is as wide as the screen; the bell isn't at its edge.
      className="max-sm:fixed max-sm:inset-x-2 max-sm:top-[var(--bar-top)] sm:absolute sm:right-0 sm:top-full mt-2 sm:w-96 bg-white dark:bg-gray-800 rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 z-50"
    >
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
        <h2 className="text-xl font-bold text-gray-900 dark:text-white">Notifications</h2>
        {notifications.some(n => !n.read) && (
          <button
            onClick={markAllAsRead}
            className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            Mark all read
          </button>
        )}
      </div>

      {error && <p role="alert" className="px-4 pt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* Notifications List */}
      <div className="max-h-[min(24rem,60dvh)] overflow-y-auto">
        {loading ? (
          <Waiting className="justify-center p-8">Loading notifications…</Waiting>
        ) : notifications.length === 0 && error ? null : notifications.length === 0 ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            No notifications
          </div>
        ) : (
          notifications.map((notification) => (
            <div
              key={notification.id}
              className={`flex items-start border-b border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors ${
                !notification.read ? 'bg-blue-50 dark:bg-blue-900/20' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => handleNotificationClick(notification)}
                className="flex min-w-0 flex-1 items-start gap-3 p-4 text-left"
              >
                {notification.type === NotificationType.FRIEND_REQUEST && (
                  <UserPlus aria-hidden="true" className="h-5 w-5 flex-none text-blue-600 dark:text-blue-400" />
                )}
                {notification.type === NotificationType.FRIEND_ACCEPTED && (
                  <UserCheck aria-hidden="true" className="h-5 w-5 flex-none text-green-700 dark:text-green-400" />
                )}
                {notification.type === NotificationType.CONCERT_GONE && (
                  <TriangleAlert aria-hidden="true" className="h-5 w-5 flex-none text-amber-700 dark:text-amber-400" />
                )}
                {notification.type === NotificationType.CONCERT_BACK && (
                  <CalendarCheck aria-hidden="true" className="h-5 w-5 flex-none text-green-700 dark:text-green-400" />
                )}
                {notification.type === NotificationType.NEW_CONCERTS && (
                  <Music aria-hidden="true" className="h-5 w-5 flex-none text-blue-600 dark:text-blue-400" />
                )}
                {notification.type === NotificationType.SPOTIFY && (
                  <Headphones aria-hidden="true" className="h-5 w-5 flex-none text-amber-700 dark:text-amber-400" />
                )}
                {notification.type === NotificationType.CALENDAR && (
                  <CalendarX aria-hidden="true" className="h-5 w-5 flex-none text-amber-700 dark:text-amber-400" />
                )}
                {notification.type === NotificationType.BACKUP && (
                  <CloudAlert aria-hidden="true" className="h-5 w-5 flex-none text-amber-700 dark:text-amber-400" />
                )}
                {notification.type === NotificationType.TRIP && (
                  <Plane aria-hidden="true" className="h-5 w-5 flex-none text-blue-600 dark:text-blue-400" />
                )}
                <span className="min-w-0 text-sm text-gray-900 dark:text-white">
                  {notification.message}
                  <span className="mt-1 block text-xs text-gray-600 dark:text-gray-400">{formatTime(notification.createdAt)}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => deleteNotification(notification.id)}
                aria-label={`Delete: ${notification.message}`}
                className="flex h-11 w-11 flex-none items-center justify-center text-gray-500 dark:text-gray-400 hover:text-red-700 dark:hover:text-red-400"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          ))
        )}
      </div>

      {/* Footer */}
      {notifications.length > 0 && (
        <div className="p-3 border-t border-gray-200 dark:border-gray-700 text-center">
          <button
            onClick={() => open('/notifications')}
            className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
          >
            View all notifications
          </button>
        </div>
      )}
    </div>
  );
}
