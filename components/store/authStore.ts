import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { AuthStatus, User } from '@/types/auth';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import { getAuthSession, sameSession } from '@/lib/auth/sessionCoordinator';

interface AuthState {
  authStatus: AuthStatus;
  isLoggedIn: boolean;
  user: User | null;

  login: (user: User) => void;
  logout: () => void;
  checkAuth: () => Promise<void>;
}

let authCheckPromise: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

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
        set({
          authStatus: 'authenticated',
          isLoggedIn: true,
          user: normalizeUser(user),
        });
      },
      logout: () => {
        set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
        if (typeof window !== 'undefined') {
          localStorage.removeItem(AUTH_TOKEN_KEY);
        }
      },
      checkAuth: async () => {
        // persist 미들웨어가 accessToken을 localStorage에서 로드한 후 호출되어야 함.
        // (onRehydrateStorage 콜백을 통해)
        if (typeof window !== 'undefined') {
          const session = getAuthSession();
          const token = session.token;
          if (session.loggingOut) {
            set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
            return;
          }
          const user = get().user;
          if (token && user) {
            set({
              authStatus: 'authenticated',
              isLoggedIn: true,
              user: normalizeUser(user),
            });
            // refreshToken은 HttpOnly이므로 클라이언트에서 읽거나 설정하지 않음.
            // 로그인 시 스토어에 저장했던 refreshToken은 페이지 새로고침 후에는 null일 수 있음.
            return;
          }

          if (!token) {
            set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
            return;
          }

          if (authCheckPromise) {
            return authCheckPromise;
          }

          set({ authStatus: 'checking' });
          authCheckPromise = (async () => {
            try {
              const { getCurrentUser } = await import('@/lib/api/auth');
              const currentUser = await getCurrentUser();
              if (sameSession(session, getAuthSession()) && !getAuthSession().loggingOut) {
                set({ authStatus: 'authenticated', isLoggedIn: true, user: normalizeUser(currentUser) });
              }
            } catch {
              const current = getAuthSession();
              if (!current.token || current.loggingOut) {
                set({ authStatus: 'anonymous', isLoggedIn: false, user: null });
              } else if (sameSession(session, current)) {
                // 네트워크 장애는 세션을 지우지 않고 복구를 다시 시도한다.
                if (retryTimer) clearTimeout(retryTimer);
                retryTimer = setTimeout(() => { void get().checkAuth(); }, 5000);
              }
            } finally {
              authCheckPromise = null;
            }
          })();

          return authCheckPromise;
        }
      }
    }),
    {
      name: 'auth-storage', // 로컬 스토리지에 저장될 때 사용될 키 이름
      storage: createJSONStorage(() => localStorage), // accessToken은 localStorage에 저장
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
  window.addEventListener('storage', event => {
    if (event.key !== 'auth-storage') return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    // 삭제 이벤트에서는 이전 메모리 사용자를 재저장하거나 복구하지 않는다.
    if (event.newValue === null && localStorage.getItem('auth-storage') === null) {
      useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
      return;
    }
    if (getAuthSession().loggingOut) return;
    void Promise.resolve(useAuthStore.persist.rehydrate()).then(() => useAuthStore.getState().checkAuth());
  });
}

export default useAuthStore;
