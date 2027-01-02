import api from '@/lib/api/api';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import useAuthStore from '@/components/store/authStore';
import { clearDiaryDraftsForUser } from '@/lib/utils/diaryDraft';
import generateUUID from '@/lib/utils/uuidGenerator';
import type { Agreements, EmailVerificationRequest, PwdResetRequest } from '@/types/auth';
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
  agreements: Agreements;
}

export const signup = async (data: SignupData): Promise<MessageResponse | null> => {
  const { character, ...rest } = data;
  const response = await api.post<MessageResponse>('/auth/signup', {
    ...rest,
    fixedCharacterId: Number(character),
  }, { headers: { 'Cache-Control': 'no-store' } });
  const contentType = String(response.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
  const body: unknown = response.data;
  if (response.status !== 201 || contentType !== 'application/json'
    || !body || typeof body !== 'object' || Array.isArray(body)
    || !('message' in body) || typeof body.message !== 'string' || !body.message.trim()) {
    return null;
  }
  return { message: body.message };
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

export const login = async (data: LoginData) => {
  let deviceId = localStorage.getItem('deviceId');
  if (!deviceId) {
      deviceId = generateUUID(); // 브라우저 지원
      localStorage.setItem('deviceId', deviceId);
  }

  const response = await api.post('/auth/login', data, {
    headers: {
      'Device-Id': deviceId,
    },
  });
  return response;
};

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
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!token?.trim()) return undefined;
    const stored = JSON.parse(localStorage.getItem('auth-storage') ?? 'null') as {
      state?: { isLoggedIn?: unknown; user?: { id?: unknown } };
    } | null;
    const id = stored?.state?.user?.id;
    if (stored?.state?.isLoggedIn !== true || typeof id !== 'string' || !id.trim() ||
        localStorage.getItem(AUTH_TOKEN_KEY) !== token) return undefined;
    return id;
  } catch {
    return undefined;
  }
};

export const logout = async (): Promise<void> => {
  // 저장된 현재 세션의 계정만 정리한다. 확인할 수 없으면 초안을 보존한다.
  const userId = getStoredLogoutUserId();
  const screenUserId = useAuthStore.getState().user?.id;
  if (userId) {
    try {
      // 서버 응답을 기다리는 동안 다른 탭이 다시 저장하지 못하게 한다.
      if (getStoredLogoutUserId() === userId) localStorage.removeItem('auth-storage');
    } catch {
      // 저장소 오류가 로그아웃을 막지 않는다.
    }
    try {
      clearDiaryDraftsForUser(userId);
    } catch {
      // 저장소 오류가 로그아웃을 막지 않는다.
    }
  }
  // 다른 탭에서 계정이 바뀌었어도 현재 화면의 이탈 경고를 해제한다.
  for (const id of new Set([userId, screenUserId])) {
    if (typeof id === 'string' && id.trim()) {
      window.dispatchEvent(new CustomEvent('diary-drafts-logout', { detail: { userId: id } }));
    }
  }
  try {
    localStorage.removeItem('deviceId');
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    await api.post('/auth/logout', undefined, {
      guardFreshAuth: true,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch {
    // 서버 로그아웃 실패 시에도 로컬 로그아웃을 진행한다.
  } finally {
    const currentUserId = getStoredLogoutUserId();
    if (!currentUserId || currentUserId === userId) {
      if (userId) {
        try {
          clearDiaryDraftsForUser(userId);
        } catch {
          // 저장소 오류가 로그아웃을 막지 않는다.
        }
      }
      if (currentUserId === userId && userId) localStorage.removeItem('auth-storage');
      localStorage.removeItem(AUTH_TOKEN_KEY);
      window.location.href = '/login';
    }
  }
};
