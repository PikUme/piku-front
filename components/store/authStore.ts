import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { AuthStatus, User } from '@/types/auth';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import { AuthSessionChangedError, getAuthSession, isLoginAttemptPending, sameSession, withAuthCookieLock, type AuthSession } from '@/lib/auth/sessionCoordinator';
import useNotificationStore from './notificationStore';

interface AuthState {
  authStatus: AuthStatus;
  isLoggedIn: boolean;
  user: User | null;

  login: (user: User) => void;
  logout: () => void;
  checkAuth: () => Promise<void>;
}

let authCheckPromise: Promise<void> | null = null;
let verifiedAuthStamp: string | null = null;
let verifiedLogin: AuthSession | null = null;
const sameCredential = (a: AuthSession, b: AuthSession) => sameSession(a, b) &&
  a.revision === b.revision && a.token === b.token && a.userId === b.userId &&
  !!a.loggingOut === !!b.loggingOut && !!a.uncertain === !!b.uncertain &&
  !!a.transitioning === !!b.transitioning && a.failureId === b.failureId &&
  !!a.verificationPending === !!b.verificationPending;
const authStamp = (session: AuthSession, userId: string) =>
  JSON.stringify([session.id, session.revision, session.userId, userId, !!session.loggingOut,
    !!session.uncertain, !!session.transitioning, session.failureId, !!session.verificationPending]);
const rememberVerifiedLogin = (session: AuthSession, userId: string) => {
  verifiedAuthStamp = authStamp(session, userId);
  verifiedLogin = session;
};
let authCheckSession: AuthSession | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let skipAuthPersistence = false;

const normalizeUser = (user: User): User => {
  const avatar = user.avatar || user.avatarUrl || '';

  return { ...user, avatar, avatarUrl: avatar || null };
};

const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      authStatus: 'checking',
      isLoggedIn: false,
      user: null,

      login: (user) => {
        const session = getAuthSession();
        if (session.userId === user.id) rememberVerifiedLogin(session, user.id);
        else { verifiedAuthStamp = null; verifiedLogin = null; }
        set({
          authStatus: 'authenticated',
          isLoggedIn: true,
          user: normalizeUser(user),
        });
      },
      logout: () => {
        verifiedAuthStamp = null;
        verifiedLogin = null;
        set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
        if (typeof window !== 'undefined') {
          localStorage.removeItem(AUTH_TOKEN_KEY);
        }
      },
      checkAuth: async () => {
        const setAnonymousLocally = () => {
          if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
          const previous = skipAuthPersistence;
          skipAuthPersistence = true;
          try { set({ authStatus: 'anonymous', isLoggedIn: false, user: null }); }
          finally { skipAuthPersistence = previous; }
        };
        const setChecking = (user: User | null) => {
          // 확인 중인 화면 상태를 다른 탭의 영구 로그인 상태에 쓰지 않는다.
          const previous = skipAuthPersistence;
          skipAuthPersistence = true;
          try { set({ authStatus: 'checking', isLoggedIn: false, user }); }
          finally { skipAuthPersistence = previous; }
        };
        // persist 미들웨어가 accessToken을 localStorage에서 로드한 후 호출되어야 함.
        // (onRehydrateStorage 콜백을 통해)
        if (typeof window !== 'undefined') {
          const session = getAuthSession();
          const token = session.token;
          if (session.loggingOut) {
            set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
            void import('@/lib/api/auth').then(({ resumeInterruptedLogout }) => resumeInterruptedLogout(session)).catch(() => {});
            return;
          }
          if (session.verificationPending) {
            const { retryPendingVerification } = await import('@/lib/auth/tokenManager');
            let result: 'recovered' | 'pending' | 'unavailable' = 'unavailable';
            try { result = await retryPendingVerification(); } catch { /* 거절된 후보는 정리 경로에서 처리한다. */ }
            const latest = getAuthSession();
            if (!latest.verificationPending) return get().checkAuth();
            if (result === 'recovered') return get().checkAuth();
            if (result === 'unavailable' && get().authStatus !== 'authenticated') {
              setAnonymousLocally();
              return;
            }
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => { void get().checkAuth(); }, 5000);
            return;
          }
          if (session.uncertain || session.transitioning || session.failureId) {
            // 진행 중인 갱신은 잠금이 풀린 뒤 확인하고, 결과가 불명인 세션은 재전송하지 않는다.
            await withAuthCookieLock(async () => {}).catch(() => {});
            const latest = getAuthSession();
            if (!latest.uncertain && !latest.transitioning && !latest.failureId) return get().checkAuth();
            skipAuthPersistence = true;
            try { set({ authStatus: 'anonymous', isLoggedIn: false, user: null }); }
            finally { skipAuthPersistence = false; }
            return;
          }
          const user = get().user;
          if (token && user && (!session.userId || session.userId === user.id)) {
            if (get().authStatus === 'authenticated' && get().isLoggedIn &&
                verifiedAuthStamp === authStamp(session, user.id) && verifiedLogin &&
                sameCredential(verifiedLogin, session)) return;
            // 같은 로그인에서 정상 갱신된 자격은 원장을 확인하는 동안 화면 상태를 유지한다.
            // 다른 로그인이나 로그아웃 전환은 기존처럼 보호 화면을 먼저 닫는다.
            const sameVerifiedLogin = get().authStatus === 'authenticated' && get().isLoggedIn &&
              verifiedLogin && verifiedLogin.userId === user.id && session.userId === user.id &&
              sameSession(verifiedLogin, session) && !session.loggingOut;
            if (!sameVerifiedLogin && (get().authStatus !== 'checking' || get().isLoggedIn)) setChecking(user);
            try {
              const { verifyNotificationSession } = await import('@/lib/auth/sessionLedger');
              const verified = await verifyNotificationSession(session, user.id);
              const latest = getAuthSession();
              if (!sameCredential(verified, latest) || latest.loggingOut) return get().checkAuth();
              rememberVerifiedLogin(latest, user.id);
              if (get().authStatus !== 'authenticated' || !get().isLoggedIn || get().user?.id !== user.id)
                set({ authStatus: 'authenticated', isLoggedIn: true, user: normalizeUser(user) });
            } catch (error) {
              const latest = getAuthSession();
              if (!sameCredential(session, latest)) return get().checkAuth();
              if (error instanceof AuthSessionChangedError || (error as { code?: string })?.code === 'ERR_CANCELED') {
                // 원장과 사본이 다르면 다른 탭의 자격을 건드리지 않고 로그인 화면으로 이동한다.
                setAnonymousLocally();
                return;
              }
              const { BearerUserMismatchError } = await import('@/lib/auth/verifyBearer');
              const status = (error as { response?: { status?: number } }).response?.status;
              if (error instanceof BearerUserMismatchError || status === 403) {
                const { handleAuthFailure } = await import('@/lib/auth/tokenManager');
                await handleAuthFailure(session);
              } else if (status === 401) {
                try {
                  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
                  await refreshAccessToken(session);
                  return get().checkAuth();
                } catch {
                  // 갱신 결과가 불명인 경우 로그인 화면으로 이동할 수 있게 한다.
                  const current = getAuthSession();
                  if (current.uncertain || current.transitioning || current.failureId) return get().checkAuth();
                  if (current.token) {
                    if (retryTimer) clearTimeout(retryTimer);
                    retryTimer = setTimeout(() => { void get().checkAuth(); }, 5000);
                  }
                }
              } else {
                if (retryTimer) clearTimeout(retryTimer);
                retryTimer = setTimeout(() => { void get().checkAuth(); }, 5000);
              }
            }
            return;
          }

          if (!token) {
            set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
            return;
          }

          if (authCheckPromise) {
            if (authCheckSession && !sameCredential(authCheckSession, session)) {
              // 이전 세션의 복구가 끝나면 현재 세션을 다시 확인한다.
              return authCheckPromise.then(() => get().checkAuth());
            }
            return authCheckPromise;
          }

          setChecking(null);
          let checkLatest = false;
          authCheckSession = session;
          authCheckPromise = (async () => {
            try {
              const { getCurrentUser } = await import('@/lib/api/auth');
              let verifiedRequestSession = session;
              const currentUser = await getCurrentUser({ fresh: true, onVerifiedSession: value => { verifiedRequestSession = value; } });
              if (sameCredential(verifiedRequestSession, getAuthSession()) && !getAuthSession().loggingOut) {
                // 방금 성공한 본인 조회의 자격이 그대로일 때만 같은 결과를 이행한다.
                const { recordVerifiedSession } = await import('@/lib/auth/sessionLedger');
                const verified = await recordVerifiedSession(verifiedRequestSession, currentUser.id);
                if (!sameSession(verified, getAuthSession()) || getAuthSession().loggingOut) {
                  checkLatest = true;
                  return;
                }
                rememberVerifiedLogin(getAuthSession(), currentUser.id);
                set({ authStatus: 'authenticated', isLoggedIn: true, user: normalizeUser(currentUser) });
              } else {
                const current = getAuthSession();
                checkLatest = Boolean(current.token && !current.loggingOut);
              }
            } catch (error) {
              const current = getAuthSession();
              const failure = error as { code?: string; response?: { status?: number }; config?: { authSession?: { id: string; revision: number } } };
              const status = failure?.response?.status;
              const stamp = failure?.config?.authSession;
              if (!current.uncertain && !current.transitioning && !current.failureId &&
                  (status === 401 || status === 403) && stamp &&
                  stamp.id === current.id && stamp.revision === current.revision && !current.loggingOut) {
                const { handleAuthFailure } = await import('@/lib/auth/tokenManager');
                await handleAuthFailure(current);
              }
              const after = getAuthSession();
              if (!after.token || after.loggingOut || after.uncertain || after.transitioning || after.failureId) {
                skipAuthPersistence = true;
                try { set({ authStatus: 'anonymous', isLoggedIn: false, user: null }); }
                finally { skipAuthPersistence = false; }
              } else if (!sameCredential(session, after)) {
                checkLatest = true;
              } else if (error instanceof AuthSessionChangedError || failure?.code === 'ERR_CANCELED') {
                setAnonymousLocally();
              } else if (failure?.code !== 'ERR_CANCELED' && (!status || status === 429 || status >= 500)) {
                // 네트워크 장애는 세션을 지우지 않고 복구를 다시 시도한다.
                if (retryTimer) clearTimeout(retryTimer);
                retryTimer = setTimeout(() => { void get().checkAuth(); }, 5000);
              } else if (status && status < 500 && status !== 401 && status !== 403) {
                // 계정을 확인할 수 없는 응답에서는 보호 화면을 열지 않는다.
                set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
              }
            } finally {
              authCheckPromise = null;
              authCheckSession = null;
              if (checkLatest) queueMicrotask(() => { void get().checkAuth(); });
            }
          })();

          return authCheckPromise;
        }
      }
    }),
    {
      name: 'auth-storage', // 로컬 스토리지에 저장될 때 사용될 키 이름
      storage: createJSONStorage(() => {
        if (typeof window === 'undefined') throw new Error('브라우저 저장소를 사용할 수 없습니다.');
        return {
          getItem: key => localStorage.getItem(key),
          removeItem: key => localStorage.removeItem(key),
          setItem: (key, value) => {
            if (skipAuthPersistence) return;
            try { localStorage.setItem(key, value); }
            catch { localStorage.removeItem(key); }
          },
        };
      }), // accessToken은 localStorage에 저장
      // refreshToken은 persist 대상에서 제외 (HttpOnly 쿠키로 관리된다고 가정)
      partialize: (state) => ({ isLoggedIn: state.isLoggedIn, user: state.user }),
      // persist된 스토리지로부터 상태가 성공적으로 복원(rehydrated)된 후에 checkAuth를 호출.
      onRehydrateStorage: () => {
        return (state, error) => {
          if (state && typeof window !== 'undefined') {
            state.checkAuth();
          } else if (error) {
            console.error("Failed to rehydrate auth store", error);
          }
        };
      },
    }
  )
);

if (typeof window !== 'undefined') {
  useAuthStore.subscribe((state, previous) => {
    const previousId = previous.user?.id;
    if (previousId && previousId !== state.user?.id) {
      useNotificationStore.getState().setUnreadCount(0);
    }
  });

  const recoverFromSharedSession = () => {
    const session = getAuthSession();
    const currentUser = useAuthStore.getState().user;
    if (session.token && !session.loggingOut && session.userId && currentUser?.id === session.userId) {
      if (session.failureId || session.transitioning || session.verificationPending) void useAuthStore.getState().checkAuth();
      return;
    }
    skipAuthPersistence = true;
    try {
      useAuthStore.setState({ authStatus: session.token && !session.loggingOut ? 'checking' : 'anonymous',
        isLoggedIn: false, user: null });
      if (session.token && !session.loggingOut) void useAuthStore.getState().checkAuth();
    } finally {
      skipAuthPersistence = false;
    }
  };

  window.addEventListener('piku-auth-session', () => {
    const current = getAuthSession();
    // 로그인 시도는 완료 후, 갱신 결과 불명은 잠금 해제 후 화면 상태에 반영한다.
    if (current.token && !current.loggingOut && !isLoginAttemptPending() &&
        (current.failureId || current.transitioning || current.verificationPending))
      void useAuthStore.getState().checkAuth();
  });

  window.addEventListener('storage', event => {
    if (event.key?.startsWith('piku-auth-logout-v1:')) {
      const current = getAuthSession();
      // 현재 세션에 남아 있는 표시만 인계한다. 완료되거나 교체된 세션은 무시한다.
      if (event.newValue === null || event.key !== 'piku-auth-logout-v1:' + current.id ||
          !current.loggingOut || localStorage.getItem(event.key) === null) return;
      skipAuthPersistence = true;
      try {
        void useAuthStore.getState().checkAuth();
      } finally {
        skipAuthPersistence = false;
      }
      return;
    }
    if (event.key === 'piku-auth-session-v1') {
      const current = getAuthSession();
      try {
        const previous = JSON.parse(event.oldValue ?? 'null') as { id?: string } | null;
        if (!current.loggingOut && current.token && !current.userId && useAuthStore.getState().user &&
            (previous?.id === current.id || (previous === null && current.id === 'legacy'))) return;
      } catch { /* 손상된 이전 값은 현재 세션으로 확인한다. */ }
      recoverFromSharedSession();
      return;
    }
    if (event.key !== 'auth-storage') return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    // 사용자 캐시가 없어도 현재 세션이 유효하면 메모리 사용자 또는 /me로 복구한다.
    if (localStorage.getItem('auth-storage') === null) {
      recoverFromSharedSession();
      return;
    }
    if (getAuthSession().loggingOut) return;
    void Promise.resolve(useAuthStore.persist.rehydrate()).then(() => useAuthStore.getState().checkAuth());
  });
}

export default useAuthStore;
