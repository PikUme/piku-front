'use client';

import { freshSseUrl } from '@/lib/sse/freshUrl';

import { useEffect, useRef, useState } from 'react';
import { useVerifiedNotificationSession } from '@/lib/auth/useVerifiedNotificationSession';
import { hasSharedSessionLedger, assertNotificationSession } from '@/lib/auth/sessionLedger';
import useAuthStore from '../store/authStore';
import { getAuthSession, sameSession, type AuthSession } from '@/lib/auth/sessionCoordinator';
import { getServerURL } from '@/lib/utils/url';
import { EventSourcePolyfill } from 'event-source-polyfill';
import useNotificationStore from '../store/notificationStore';
import {
  getAccessToken,
  refreshAccessToken,
} from '@/lib/auth/tokenManager';
import { NOTIFICATION_CHANGE_KEY, NOTIFICATION_CHANGE_EVENT, readNotificationChange, rememberNotificationChange } from '@/lib/notifications/sessionChanges';
import { createSseSharedWorkerConnection, publishUnreadCountToSseWorker, requestUnreadSnapshot } from '@/lib/sse/sseSharedWorkerClient';
import type { SseWorkerToTabMessage } from '@/lib/sse/sharedWorkerProtocol';

const EVENT_SOURCE_CLOSED = 2;
const INITIAL_RECONNECT_DELAY = 3000;
const MAX_RECONNECT_DELAY = 30000;
const MAX_TRANSPORT_ERROR_AUTO_RECONNECTS = 3;

const getSseErrorStatus = (event: unknown): number | undefined => {
  if (typeof event !== 'object' || event === null || !('status' in event)) {
    return undefined;
  }

  return (event as { status?: number }).status;
};

const isAuthErrorStatus = (status: number | undefined): boolean =>
  status === 401 || status === 403;

const SSEInitializer = () => {
  if (process.env.NEXT_PUBLIC_E2E_TEST === '1') {
    return null;
  }

  const { isLoggedIn, user } = useAuthStore();
  const { identityVerified, credentialVerified } = useVerifiedNotificationSession(user?.id, isLoggedIn);
  const { setUnreadCount, setUnreadSnapshot, setNotificationVisible, incrementUnreadCount } = useNotificationStore();
  const eventSourceRef = useRef<EventSourcePolyfill | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectDelayRef = useRef(INITIAL_RECONNECT_DELAY);
  const transportErrorCountRef = useRef(0);
  const [epoch, setEpoch] = useState(0);
  const [forceDirect, setForceDirect] = useState(false);

  useEffect(() => {
    setNotificationVisible(identityVerified);
  }, [identityVerified, setNotificationVisible]);

  useEffect(() => {
    const syncChange = (event: StorageEvent) => {
      if (event.key !== NOTIFICATION_CHANGE_KEY) return;
      const change = readNotificationChange(event.newValue);
      const current = getAuthSession();
      if (!change || change.sessionId !== current.id || !current.userId || current.userId !== user?.id) return;
      void assertNotificationSession(current, current.userId).then(() => {
        if (!sameSession(current, getAuthSession())) return;
        if (!rememberNotificationChange(change.changeId)) return;
        if (change.resync) { requestUnreadSnapshot(current.id); return; }
        if (typeof change.count !== 'number') return;
        const count = useNotificationStore.getState().unreadCount;
        if (count !== change.expectedCount) { requestUnreadSnapshot(current.id); return; }
        setUnreadCount(change.count);
        publishUnreadCountToSseWorker(change.count, current.id, change.expectedCount, change.changeId);
      }).catch(() => {});
    };
    window.addEventListener('storage', syncChange);
    return () => window.removeEventListener('storage', syncChange);
  }, [user?.id, setUnreadCount]);

  useEffect(() => {
    const stamp = () => {
      const s = getAuthSession();
      return JSON.stringify([s.id, s.userId, !!s.loggingOut, !!s.transitioning, !!s.failureId, !!s.uncertain]);
    };
    let previous = stamp();
    const sync = () => {
      const next = stamp();
      if (next === previous) return;
      const old = JSON.parse(previous) as unknown[];
      const current = JSON.parse(next) as unknown[];
      previous = next;
      if (old[0] !== current[0] || old[1] !== current[1] || current[2] || current[3] || current[4]) setUnreadCount(0);
      setForceDirect(false);
      setEpoch(n => n + 1);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { setUnreadCount(0); setForceDirect(false); setEpoch(n => n + 1); }
    };
    window.addEventListener('piku-auth-session', sync);
    window.addEventListener('storage', sync);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('piku-auth-session', sync);
      window.removeEventListener('storage', sync);
      window.removeEventListener('pageshow', restore);
    };
  }, [setUnreadCount]);

  useEffect(() => {
    if (!isLoggedIn || !credentialVerified || !user?.id) {
      return;
    }

    let isMounted = true;
    let isFirstMessage = true;
    let sharedWorkerConnection: ReturnType<
      typeof createSseSharedWorkerConnection
    > = null;

    const clearReconnectTimeout = () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      clearReconnectTimeout();
      const delay = reconnectDelayRef.current;
      reconnectDelayRef.current = Math.min(
        reconnectDelayRef.current * 2,
        MAX_RECONNECT_DELAY,
      );
      reconnectTimeoutRef.current = setTimeout(() => {
        reconnectTimeoutRef.current = null;
        const currentToken = getAccessToken();
        if (isMounted && currentToken) {
          connect(currentToken);
        }
      }, delay);
    };

    const owner = getAuthSession();
    const owns = () => {
      const current = getAuthSession();
      return isMounted && sameSession(owner, current) && current.userId === owner.userId &&
        (!current.userId || current.userId === user?.id) &&
        !!current.token && !current.loggingOut && !current.uncertain;
    };
    let workerMessages = Promise.resolve();
    const handleWorkerMessage = (message: SseWorkerToTabMessage) => {
      if (!owns()) return;
      workerMessages = workerMessages.then(async () => {
        await assertNotificationSession(getAuthSession(), user!.id);
        if (!owns()) return;
      switch (message.type) {
        case 'READY':
          break;
        case 'SET_UNREAD_COUNT':
          if (message.changeId && !rememberNotificationChange(message.changeId)) break;
          if (message.snapshot) setUnreadSnapshot(message.count);
          else setUnreadCount(message.count);
          break;
        case 'INCREMENT_UNREAD_COUNT':
          incrementUnreadCount();
          break;
        case 'REQUEST_TOKEN_REFRESH':
          const requestedSession = message.session ?? getAuthSession();
          refreshAccessToken(requestedSession)
            .then((newToken) => {
              if (isMounted && !getAuthSession().loggingOut && sameSession(requestedSession, getAuthSession()) && getAccessToken() === newToken) {
                sharedWorkerConnection?.postTokenRefreshSucceeded(newToken, getAuthSession(), message.requestId);
              }
            })
            .catch(() => {
              if (isMounted && sameSession(requestedSession, getAuthSession())) {
                sharedWorkerConnection?.postTokenRefreshFailed(
                  Boolean(getAccessToken()), getAuthSession(), message.requestId,
                );
              }
            });
          break;
        case 'AUTH_FAILED':
          break;
      }
      }).catch(() => {});
    };

    const token = getAccessToken();
    if (!token || !owns()) return;

    sharedWorkerConnection = forceDirect || !hasSharedSessionLedger() ? null : createSseSharedWorkerConnection({
      token,
      session: getAuthSession(),
      serverUrl: getServerURL(),
      onMessage: handleWorkerMessage,
      onFailure: () => { if (isMounted) setForceDirect(true); },
      onExpired: () => { if (isMounted) setEpoch(n => n + 1); },
    });

    if (sharedWorkerConnection) {
      const handleWorkerVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          if (owns()) sharedWorkerConnection?.notifyVisible(getAccessToken(), getAuthSession());
        }
      };

      let workerSession = getAuthSession();
      const handleSessionChange = () => {
        const current = getAuthSession();
        if (sameSession(workerSession, current) && workerSession.revision === current.revision &&
            Boolean(workerSession.loggingOut) === Boolean(current.loggingOut)) return;
        workerSession = current;
        if (sameSession(owner, current)) sharedWorkerConnection?.postSessionChanged(current);
        else sharedWorkerConnection?.dispose();
      };
      const handlePageHide = () => { sharedWorkerConnection?.dispose(); sharedWorkerConnection = null; };
      window.addEventListener('pagehide', handlePageHide);
      window.addEventListener('piku-auth-session', handleSessionChange);
      window.addEventListener('storage', handleSessionChange);
      document.addEventListener('visibilitychange', handleWorkerVisibilityChange);

      return () => {
        isMounted = false;
        sharedWorkerConnection?.dispose();
        window.removeEventListener('pagehide', handlePageHide);
        window.removeEventListener('piku-auth-session', handleSessionChange);
        window.removeEventListener('storage', handleSessionChange);
        document.removeEventListener(
          'visibilitychange',
          handleWorkerVisibilityChange,
        );
      };
    }

    const connect = async (token: string, connectionSession: AuthSession = getAuthSession()) => {
      try { await assertNotificationSession(connectionSession, user!.id); } catch { return; }
      if (!owns() || getAuthSession().token !== token) return;
      // 언마운트 체크
      if (!owns() || connectionSession.loggingOut || !connectionSession.token) return;

      // 중복 연결 방지
      if (eventSourceRef.current && eventSourceRef.current.readyState !== EVENT_SOURCE_CLOSED) {
        return;
      }

      const sseUrl = `${getServerURL()}/sse/subscribe`;
      eventSourceRef.current = new EventSourcePolyfill(freshSseUrl(sseUrl), {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        withCredentials: true,
        heartbeatTimeout: 86400000, // 24시간
      });

      isFirstMessage = true; // 재연결 시 초기 메세지 처리

      eventSourceRef.current.onopen = () => {
        reconnectDelayRef.current = INITIAL_RECONNECT_DELAY;
        transportErrorCountRef.current = 0;
      };

      const source = eventSourceRef.current;
      let directMessages = Promise.resolve();
      eventSourceRef.current.onmessage = (event: { data: string }) => {
        directMessages = directMessages.then(async () => {
          const current = getAuthSession();
          if (current.id !== connectionSession.id || current.userId !== connectionSession.userId ||
              current.revision !== connectionSession.revision || current.token !== connectionSession.token) return;
          await assertNotificationSession(connectionSession, user!.id);
          const latest = getAuthSession();
          if (eventSourceRef.current !== source || !owns() || latest.id !== connectionSession.id ||
              latest.userId !== connectionSession.userId || latest.revision !== connectionSession.revision ||
              latest.token !== connectionSession.token) return;
          if (isFirstMessage) {
            const count = parseInt(event.data, 10);
            if (Number.isSafeInteger(count) && count >= 0 && /^\d+$/.test(event.data)) {
              setUnreadSnapshot(count);
              isFirstMessage = false;
            }
          } else {
            incrementUnreadCount();
          }
        }).catch(() => {});
      };

      eventSourceRef.current.onerror = async (event: unknown) => {
        if (eventSourceRef.current !== source) return;
        source.close();
        eventSourceRef.current = null;
        try { await assertNotificationSession(getAuthSession(), user!.id); } catch { return; }
        if (!owns() || !isMounted) return;

        const status = getSseErrorStatus(event);
        if (status === undefined) {
          transportErrorCountRef.current += 1;
          if (
            transportErrorCountRef.current >=
            MAX_TRANSPORT_ERROR_AUTO_RECONNECTS
          ) {
            return;
          }
        } else {
          transportErrorCountRef.current = 0;
        }

        if (!isAuthErrorStatus(status)) {
          scheduleReconnect();
          return;
        }

        // 인증 실패가 명확한 경우에만 토큰 리프레시 시도 후 재연결
        refreshAccessToken(connectionSession)
          .then((newToken) => {
            // 리프레시 성공 → 새 토큰으로 즉시 재연결
            if (isMounted) {
              connect(newToken);
            }
          })
          .catch(() => {
            if (isMounted && getAccessToken()) {
              scheduleReconnect();
            }
          });
      };
    };

    const resync = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== owner.id || !owns()) return;
      clearReconnectTimeout();
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      const current = getAuthSession();
      if (current.token) void connect(current.token, current);
    };
    // 초기 숫자를 기다리는 직접 연결에는 이미 완료된 변경이 반영되지 않았을 수 있다.
    const resyncInitial = (sessionId?: string) => {
      if (sessionId !== owner.id || !isFirstMessage || !eventSourceRef.current) return;
      resync(new CustomEvent('piku-notification-resync', { detail: sessionId }));
    };
    const localChange = (event: Event) => resyncInitial((event as CustomEvent<string>).detail);
    const storageChange = (event: StorageEvent) => {
      if (event.key === NOTIFICATION_CHANGE_KEY) resyncInitial(readNotificationChange(event.newValue)?.sessionId);
    };
    window.addEventListener(NOTIFICATION_CHANGE_EVENT, localChange);
    window.addEventListener('storage', storageChange);
    window.addEventListener('piku-notification-resync', resync);
    // 초기 연결
    connect(token);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const currentToken = getAccessToken();
        if (currentToken && owns()) {
          connect(currentToken);
        }
      }
    };

    let connectedSession = getAuthSession();
    const handleSessionChange = () => {
      const current = getAuthSession();
      if (sameSession(connectedSession, current) && connectedSession.revision === current.revision &&
          Boolean(connectedSession.loggingOut) === Boolean(current.loggingOut)) return;
      connectedSession = current;
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      clearReconnectTimeout();
      if (current.token && !current.loggingOut) connect(current.token, current);
    };
    const handlePageHide = () => {
      clearReconnectTimeout();
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('piku-auth-session', handleSessionChange);
    window.addEventListener('storage', handleSessionChange);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      clearReconnectTimeout();
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      window.removeEventListener(NOTIFICATION_CHANGE_EVENT, localChange);
      window.removeEventListener('storage', storageChange);
      window.removeEventListener('piku-notification-resync', resync);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('piku-auth-session', handleSessionChange);
      window.removeEventListener('storage', handleSessionChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isLoggedIn, user?.id, credentialVerified, epoch, forceDirect, setUnreadCount, setUnreadSnapshot, incrementUnreadCount]);

  return null;
};

export default SSEInitializer;
