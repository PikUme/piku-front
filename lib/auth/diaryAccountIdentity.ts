import useAuthStore from '@/components/store/authStore';
import { AUTH_TOKEN_KEY } from '@/lib/constants';

/**
 * 본인 조회로 확인한 계정과 저장된 인증 사용자가 다르면 이전 사용자 상태를 폐기한다.
 * 토큰은 인증 복구에 사용할 수 있도록 유지한다.
 */
export const invalidateStaleDiaryIdentity = (actualUserId: string, token: string) => {
  if (typeof window === 'undefined' || !actualUserId || !token) return;
  try {
    if (localStorage.getItem(AUTH_TOKEN_KEY) !== token) return;
    const raw = localStorage.getItem('auth-storage');
    if (!raw) return;
    const stored = JSON.parse(raw) as { state?: { user?: { id?: unknown } } } | null;
    const storedId = stored?.state?.user?.id;
    if (typeof storedId !== 'string' || !storedId.trim() || storedId === actualUserId) return;
    if (localStorage.getItem(AUTH_TOKEN_KEY) !== token) return;

    // 다른 탭도 오래된 사용자 상태를 더 이상 사용하지 않도록 한다.
    localStorage.removeItem('auth-storage');
    if (useAuthStore.getState().user?.id === storedId) {
      useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    }
  } catch {
    // 저장값을 읽을 수 없으면 기존 로그아웃의 검증 실패 경로를 사용한다.
  }
};
