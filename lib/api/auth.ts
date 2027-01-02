import { beginLoginSession, commitAuthSession, markLedgerLoggingOut } from '@/lib/auth/sessionLedger';
import { verifyBearerUser } from '@/lib/auth/verifyBearer';
import api from '@/lib/api/api';
import {
  AuthSessionChangedError, beginLocalLoginAttempt, clearSessionLogoutMark, getAuthSession, getDeviceId, getLogoutOwner, markSessionLoggingOut, newAuthSession,
  sameSession, withAuthCookieLock, writeAuthSession,
} from '@/lib/auth/sessionCoordinator';
import { hasMismatchedTokenOwner, isRefreshRejected, refreshAccessTokenWhileLocked } from '@/lib/auth/tokenManager';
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

export const login = (data: LoginData) => {
  const finishAttempt = beginLocalLoginAttempt();
  return withAuthCookieLock(async () => {
    let deviceId = getDeviceId();
    if (!deviceId) {
      deviceId = generateUUID();
      localStorage.setItem('deviceId', deviceId);
    }
    const { previous, snapshot: loginSnapshot } = await beginLoginSession();
    let response;
    try {
      response = await api.post('/auth/login', data, {
        headers: { 'Device-Id': deviceId },
        skipAuthRefresh: true,
      });
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (previous?.token && status && status < 500) {
        try {
          if (getAuthSession().id === previous.id) {
            await verifyBearerUser(previous.token!, previous.userId);
            if (getAuthSession().id === previous.id) await commitAuthSession({ ...previous, uncertain: undefined, transitioning: undefined }, loginSnapshot, true);
          }
        } catch { /* 유효성을 확인하지 못하면 알림을 계속 중단한다. */ }
      }
      throw error;
    }
    const header = response.headers['authorization'];
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token || !response.data?.user) throw new Error('인증 정보가 올바르지 않습니다.');
    const userId = response.data.user.id;
    if (typeof userId !== 'string' || !userId.trim()) throw new Error('인증 정보가 올바르지 않습니다.');
    await verifyBearerUser(token, userId);
    if (getAuthSession().id !== loginSnapshot.id) throw new AuthSessionChangedError();
    const next = { ...newAuthSession(token, userId), generation: (loginSnapshot.generation ?? 0) + 1 };
    await commitAuthSession(next, loginSnapshot, true);
    try { useAuthStore.getState().login(response.data.user); }
    catch { localStorage.removeItem('auth-storage'); }
    return response;
  }).finally(finishAttempt);
};

export const getCurrentUser = async (options?: { fresh?: boolean; signal?: AbortSignal; onVerifiedSession?: (session: ReturnType<typeof getAuthSession>) => void }): Promise<User> => {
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
  if (options?.onVerifiedSession && response.config?.authSession) {
    const authorization = response.config.headers?.Authorization;
    if (typeof authorization === 'string' && authorization.startsWith('Bearer '))
      options.onVerifiedSession({ ...response.config.authSession, token: authorization.slice(7) });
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
    const session = getAuthSession();
    if (stored?.state?.isLoggedIn !== true || typeof id !== 'string' || !id.trim() ||
        (session.userId && session.userId !== id) || session.token !== token) return undefined;
    return id;
  } catch {
    return undefined;
  }
};

export const logout = (): Promise<void> => {
  const expected = getAuthSession();
  const owner = hasMismatchedTokenOwner(expected) ? undefined :
    getLogoutOwner(expected) ?? expected.userId ?? getStoredLogoutUserId();
  if (expected.token) markSessionLoggingOut(expected, owner);
  const revoke = expected.token ? markLedgerLoggingOut(expected).catch(() => {}) : Promise.resolve();
  return withAuthCookieLock(async () => {
    await revoke;
    const current = getAuthSession();
    if (!sameSession(expected, current)) return;
    // 저장된 현재 세션의 계정만 정리한다. 확인할 수 없으면 초안을 보존한다.
    const userId = hasMismatchedTokenOwner(current) ? undefined : owner ?? getLogoutOwner(current);
    const screenUserId = useAuthStore.getState().user?.id;
    // 표시가 저장되지 않아도 잠금 안에서 서버 로그아웃을 진행한다.
    markSessionLoggingOut(current, userId);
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
    let finalSession = current;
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
        finalSession = getAuthSession();
        await sendLogout(refreshed);
      }
    } catch {
      // 서버 로그아웃 실패에도 로컬 세션은 종료한다.
    } finally {
      if (sameSession(current, getAuthSession())) {
        if (userId) {
          try { clearDiaryDraftsForUser(userId); } catch { /* 동일 */ }
        }
        const anonymous = newAuthSession(null);
        try { await commitAuthSession(anonymous, finalSession); }
        catch {
          const latest = getAuthSession();
          if (latest.id !== finalSession.id || latest.revision !== finalSession.revision ||
              latest.token !== finalSession.token) return;
          // 저장 공간이 없어도 현재 세션의 로컬 자격은 제거한다.
          try { localStorage.removeItem('piku-auth-session-v1'); } catch { /* 저장소 오류 */ }
          try { localStorage.removeItem('am'); } catch { /* 저장소 오류 */ }
        }
        localStorage.removeItem('auth-storage');
        localStorage.removeItem('deviceId');
        try { useAuthStore.getState().logout(); } catch { /* 저장 공간 오류 */ }
        window.location.href = '/login';
      }
    }
  }).then(() => { clearSessionLogoutMark(expected); });
};


// 탭 종료로 남은 로그아웃은 같은 잠금에서 현재 세션을 다시 확인해 마무리한다.
export const resumeInterruptedLogout = (expected: ReturnType<typeof getAuthSession>) => {
  const current = getAuthSession();
  if (!current.loggingOut || !sameSession(expected, current)) return Promise.resolve();
  return logout();
};
