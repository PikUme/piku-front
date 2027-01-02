'use client';

import { useEffect, useState } from 'react';
import { getAuthSession, isLoginAttemptPending, sameSession } from './sessionCoordinator';
import { verifyNotificationSession } from './sessionLedger';
import { BearerUserMismatchError } from './verifyBearer';

export const useVerifiedNotificationSession = (userId?: string, enabled = true) => {
  const [epoch, setEpoch] = useState(0);
  const [suspended, setSuspended] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [verified, setVerified] = useState<{ id: string; revision: number; userId: string } | null>(null);
  useEffect(() => {
    const update = () => setEpoch(n => n + 1);
    const suspend = () => { setSuspended(true); };
    const resume = () => { setRevalidating(true); setSuspended(false); update(); };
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
        setRevalidating(false);
      }
    }).catch(async error => {
      if (!active) return;
      setVerified(null);
      setRevalidating(false);
      if (error instanceof BearerUserMismatchError && sameSession(session, getAuthSession())) {
        const { handleAuthFailure } = await import('./tokenManager');
        await handleAuthFailure(session);
      }
    });
    return () => { active = false; };
  }, [epoch, userId, enabled, suspended]);
  const current = getAuthSession();
  const retainedIdentity = enabled && !isLoginAttemptPending() && !!verified && verified.id === current.id &&
    verified.userId === userId && current.userId === userId && !!current.token && !current.loggingOut && !current.transitioning && !current.failureId;
  const sameIdentity = retainedIdentity && !suspended && !revalidating;
  return { retainedIdentity, identityVerified: sameIdentity, credentialVerified: sameIdentity && !current.uncertain &&
    verified?.revision === current.revision };
};
