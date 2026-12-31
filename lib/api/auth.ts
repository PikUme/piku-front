import api from '@/lib/api/api';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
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

export const getCurrentUser = async (): Promise<User> => {
  const response = await api.get('/auth/me');
  return response.data.user;
};

export const logout = async (): Promise<void> => {
  try {
    localStorage.removeItem('deviceId');
    await api.post('/auth/logout');
  } catch (error) {
    console.error('Logout failed:', error);
    // 서버 로그아웃에 실패하더라도 클라이언트 측 로그아웃은 진행되어야 하므로 에러를 다시 throw하지 않습니다.
  } finally {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    window.location.href = '/login';
  }
};
