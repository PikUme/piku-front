'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getAuthSession, getDeviceId, sameSession } from '@/lib/auth/sessionCoordinator';
import useAuthStore from '../store/authStore';
import { requestPermissionAndGetToken } from '@/lib/utils/fcm';
import { registerFCMToken } from '@/lib/api/user';

const subscribeToSession = (notify: () => void) => {
  window.addEventListener('piku-auth-session', notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener('piku-auth-session', notify);
    window.removeEventListener('storage', notify);
  };
};
const getSessionId = () => getAuthSession().id;
const getServerSessionId = () => 'anonymous';

const FCMInitializer = () => {
  if (process.env.NEXT_PUBLIC_E2E_TEST === '1') {
    return null;
  }

  const { isLoggedIn, user } = useAuthStore();
  const sessionId = useSyncExternalStore(subscribeToSession, getSessionId, getServerSessionId);
  const registered = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoggedIn || !user) return;
    const session = getAuthSession();
    const deviceId = getDeviceId();
    if (!session.token || !deviceId || session.loggingOut) return;
    const key = session.id + ':' + deviceId;
    if (registered.current === key) return;
    let active = true;
    const initializeFCM = async () => {
      try {
        const token = await requestPermissionAndGetToken();
        const current = getAuthSession();
        if (!active || !token || current.loggingOut || !sameSession(session, current) ||
            getDeviceId() !== deviceId || useAuthStore.getState().user?.id !== user.id) return;
        await registerFCMToken(user.id, token, deviceId, session);
        if (active && sameSession(session, getAuthSession())) registered.current = key;
      } catch { /* 알림 등록 실패는 로그인 상태에 영향을 주지 않는다. */ }
    };
    void initializeFCM();
    return () => { active = false; };
  }, [isLoggedIn, user?.id, sessionId]);

  return null; // 이 컴포넌트는 UI를 렌더링하지 않습니다.
};

export default FCMInitializer;
