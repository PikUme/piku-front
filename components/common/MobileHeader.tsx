'use client';

import Link from 'next/link';
import { Bell } from 'lucide-react';
import useNotificationStore from '../store/notificationStore';
import { useHeaderVisibility } from '@/hooks/useHeaderVisibility';

const MobileHeader = () => {
  const { unreadCount, notificationVisible } = useNotificationStore();
  const isHeaderVisible = useHeaderVisibility();

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-30 flex items-center justify-between h-14 px-4 bg-white dark:bg-black border-b border-gray-200 dark:border-gray-800 transition-transform duration-200 ease-out xl:hidden ${
        isHeaderVisible ? 'translate-y-0' : '-translate-y-full'
      }`}
    >
      <Link href="/" className="text-xl font-bold font-serif">
        PikUme
      </Link>
      <Link href="/notifications" className="relative p-1">
        <Bell className="w-6 h-6" />
        {notificationVisible !== false && unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-red-500 px-1 text-xs text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </Link>
    </header>
  );
};

export default MobileHeader;
