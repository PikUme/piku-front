import api from '@/lib/api/api';
import {
  clearSessionLogoutMark, getAuthSession, getDeviceId, markSessionLoggingOut, newAuthSession,
  sameSession, withAuthCookieLock, writeAuthSession,
} from '@/lib/auth/sessionCoordinator';
import { isRefreshRejected, refreshAccessTokenWhileLocked } from '@/lib/auth/tokenManager';
import useAuthStore from '@/components/store/authStore';
import { clearDiaryDraftsForUser } from '@/lib/utils/diaryDraft';
import generateUUID from '@/lib/utils/uuidGenerator';
import { PwdResetRequest } from '@/types/auth';
import { EmailVerificationRequest } from '@/types/auth';
import type {
  User,
  SignupVerificationSentResponse,
  SignupEmailVerifiedResponse,
  SignupNicknameReservation,
} from '@/types/auth';
import type { MessageResponse } from '@/types/api';

interface SignupData {
  email: string;
  password: string;
  nickname: string;
  character: string;
  emailVerificationToken: string;
}

export const signup = async (data: SignupData): Promise<MessageResponse> => {
  const { character, ...rest } = data;
  const response = await api.post<MessageResponse>('/auth/signup', {
    ...rest,
    fixedCharacterId: Number(character),
  }, { headers: { 'Cache-Control': 'no-store' } });
  return response.data;
};

export const sendSignUpVerificationEmail = async (
  email: string,
): Promise<SignupVerificationSentResponse> => {
  const response = await api.post<SignupVerificationSentResponse>(
    '/auth/send-verification/sign-up',
    { email },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  return response.data;
};

export const reserveSignupNickname = async (
  email: string,
  emailVerificationToken: string,
  nickname: string,
): Promise<SignupNicknameReservation> => {
  const response = await api.post<SignupNicknameReservation>(
    '/auth/signup/nickname-reservations',
    { email, emailVerificationToken, nickname },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  return response.data;
};

export const getAllowedEmailDomains = async () => {
  const response = await api.get('/auth/email-domains');
  return response.data;
};

export function verifyCode(data: EmailVerificationRequest & { type: 'SIGN_UP' }): Promise<SignupEmailVerifiedResponse>;
export function verifyCode(data: EmailVerificationRequest & { type: 'PASSWORD_RESET' }): Promise<MessageResponse>;
export function verifyCode(data: EmailVerificationRequest): Promise<MessageResponse>;
export async function verifyCode(data: EmailVerificationRequest): Promise<MessageResponse> {
  const response = await api.post<MessageResponse>('/auth/verify-code', data, {
    headers: { 'Cache-Control': 'no-store' },
  });
  return response.data;
}

export const sendVerificationCode = async (
  email: string,
  type: 'SIGN_UP' | 'PASSWORD_RESET',
): Promise<MessageResponse> => {
  const response = await api.post<MessageResponse>(
    '/auth/send-verification/password-reset',
    { email, type },
  );
  return response.data;
};

export const resetPassword = async (
  data: PwdResetRequest,
): Promise<MessageResponse> => {
  const response = await api.post<MessageResponse>('/auth/password-reset', data);
  return response.data;
};

interface LoginData {
  email: string;
  password: string;
}

export const login = (data: LoginData) => withAuthCookieLock(async () => {
  let deviceId = getDeviceId();
  if (!deviceId) {
    deviceId = generateUUID();
    localStorage.setItem('deviceId', deviceId);
  }
  const previous = getAuthSession();
  if (previous.token) writeAuthSession({ ...previous, uncertain: true });
  let response;
  try {
    response = await api.post('/auth/login', data, {
      headers: { 'Device-Id': deviceId },
      skipAuthRefresh: true,
    });
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (previous.token && status && status < 500) writeAuthSession(previous);
    throw error;
  }
  const header = response.headers['authorization'];
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || !response.data?.user) throw new Error('인증 정보가 올바르지 않습니다.');
  writeAuthSession(newAuthSession(token));
  useAuthStore.getState().login(response.data.user);
  return response;
});

export const getCurrentUser = async (options?: { fresh?: boolean; signal?: AbortSignal }): Promise<User> => {
  const response = options?.fresh || options?.signal
    ? await api.get('/auth/me', {
        ...(options.fresh ? { headers: { 'Cache-Control': 'no-cache, no-store' }, guardFreshAuth: true } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      })
    : await api.get('/auth/me');
  if (options?.fresh && (response.status !== 200 || typeof response.data?.user?.id !== 'string' ||
      !response.data.user.id.trim())) {
    throw new Error('인증 계정을 확인할 수 없습니다.');
  }
  return response.data.user;
};

// 탭의 메모리 상태는 다른 탭의 로그인으로 오래된 값이 될 수 있다.
const getStoredLogoutUserId = (): string | undefined => {
  try {
    const token = getAuthSession().token;
    if (!token?.trim()) return undefined;
    const stored = JSON.parse(localStorage.getItem('auth-storage') ?? 'null') as {
      state?: { isLoggedIn?: unknown; user?: { id?: unknown } };
    } | null;
    const id = stored?.state?.user?.id;
    if (stored?.state?.isLoggedIn !== true || typeof id !== 'string' || !id.trim() ||
        getAuthSession().token !== token) return undefined;
    return id;
  } catch {
    return undefined;
  }
};

export const logout = (): Promise<void> => {
  const expected = getAuthSession();
  if (expected.token) markSessionLoggingOut(expected);
  return withAuthCookieLock(async () => {
    const current = getAuthSession();
    if (!sameSession(expected, current)) return;
    // 저장된 현재 세션의 계정만 정리한다. 확인할 수 없으면 초안을 보존한다.
    const userId = getStoredLogoutUserId();
    const screenUserId = useAuthStore.getState().user?.id;
    writeAuthSession({ ...current, loggingOut: true });
    if (userId) {
      try {
        if (getStoredLogoutUserId() === userId) localStorage.removeItem('auth-storage');
      } catch { /* 저장소 오류는 로그아웃을 막지 않는다. */ }
      try { clearDiaryDraftsForUser(userId); } catch { /* 동일 */ }
    }
    for (const id of new Set([userId, screenUserId])) {
      if (typeof id === 'string' && id.trim()) {
        window.dispatchEvent(new CustomEvent('diary-drafts-logout', { detail: { userId: id } }));
      }
    }
    const deviceId = getDeviceId();
    const sendLogout = (token: string | null) => api.post('/auth/logout', undefined, {
      guardFreshAuth: true,
      skipAuthRefresh: true,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(deviceId ? { 'Device-Id': deviceId } : {}),
      },
    });
    try {
      try {
        await sendLogout(current.token);
      } catch (error) {
        if (!current.token || !isRefreshRejected(error) || !sameSession(current, getAuthSession())) throw error;
        // 잠금 안에서 한 번 갱신하고 같은 기기의 로그아웃을 재시도한다.
        const refreshed = await refreshAccessTokenWhileLocked(current, true);
        await sendLogout(refreshed);
      }
    } catch {
      // 서버 로그아웃 실패에도 로컬 세션은 종료한다.
    } finally {
      if (sameSession(current, getAuthSession())) {
        if (userId) {
          try { clearDiaryDraftsForUser(userId); } catch { /* 동일 */ }
        }
        writeAuthSession(newAuthSession(null));
        localStorage.removeItem('deviceId');
        useAuthStore.getState().logout();
        window.location.href = '/login';
      }
    }
  }).finally(() => clearSessionLogoutMark(expected));
};
