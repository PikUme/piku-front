'use client';

import { useEffect, useState } from 'react';
import useAuthStore from '@/components/store/authStore';
import { getAuthSession } from '@/lib/auth/sessionCoordinator';

// 기존 로그인 확인을 기다리되 응답이 없는 경우 공개 화면은 익명으로 연다.
export const usePublicContentIdentity = () => {
  const { authStatus, user } = useAuthStore();
  const hasToken = Boolean(getAuthSession().token);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (authStatus !== 'checking' || !hasToken) {
      setTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setTimedOut(true), 10000);
    return () => clearTimeout(timer);
  }, [authStatus, hasToken]);
  if (authStatus === 'checking' && hasToken) return timedOut ? 'anonymous-fallback' : null;
  return authStatus === 'authenticated' && user ? 'user:' + user.id : 'anonymous';
};
