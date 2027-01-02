'use client';

import { useEffect, useState } from 'react';
import { getAuthSession, isLoginAttemptPending, sameSession } from './sessionCoordinator';
import { verifyNotificationSession } from './sessionLedger';
import { BearerUserMismatchError } from './verifyBearer';

export const useVerifiedNotificationSession = (userId?: string, enabled = true) => {
  const [epoch, setEpoch] = useState(0);
  const [suspended, setSuspended] = useState(false);
  const [verified, setVerified] = useState<{ id: string; revision: number; userId: string } | null>(null);
  useEffect(() => {
    const update = () => setEpoch(n => n + 1);
    const suspend = () => { setVerified(null); setSuspended(true); };
    const resume = () => { setVerified(null); setSuspended(false); update(); };
    // 일반 탭 전환은 연결을 유지한다. 복귀할 때만 화면 표시를 다시 확인한다.
    const visibility = () => { if (document.visibilityState === 'visible') resume(); };
    window.addEventListener('piku-auth-session', update);
    window.addEventListener('storage', update);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('piku-auth-session', update);
      window.removeEventListener('storage', update);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useEffect(() => {
    let active = true;
    const session = getAuthSession();
    if (suspended || isLoginAttemptPending() || !enabled || !userId || !session.token || session.loggingOut || session.transitioning ||
        session.uncertain || session.failureId) return;
    void verifyNotificationSession(session, userId).then(current => {
      if (active && sameSession(current, getAuthSession())) {
        setVerified({ id: current.id, revision: current.revision, userId });
      }
    }).catch(async error => {
      if (!active) return;
      setVerified(null);
      if (error instanceof BearerUserMismatchError && sameSession(session, getAuthSession())) {
        const { handleAuthFailure } = await import('./tokenManager');
        await handleAuthFailure(session);
      }
    });
    return () => { active = false; };
  }, [epoch, userId, enabled, suspended]);
  const current = getAuthSession();
  const sameIdentity = !suspended && !isLoginAttemptPending() && !!verified && verified.id === current.id && verified.userId === userId &&
    !current.loggingOut && !current.transitioning && !current.failureId;
  return { identityVerified: sameIdentity, credentialVerified: sameIdentity && !current.uncertain &&
    verified?.revision === current.revision };
};
