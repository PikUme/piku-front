import { commitAuthSession } from './sessionLedger';
import { legacyFingerprint } from './legacyFingerprint';
import axios from 'axios';
import { getServerURL } from '@/lib/utils/url';
import { safeAxiosError } from './safeAxiosError';
import type { AxiosError } from 'axios';
import {
  AuthSessionChangedError, getAuthSession, getDeviceId, newAuthSession,
  sameSession, withAuthCookieLock, writeAuthSession, type AuthSession,
} from './sessionCoordinator';

import { BearerUserMismatchError, verifyBearerUser } from './verifyBearer';

export const getAccessToken = (): string | null => getAuthSession().token;

// JWT 서명을 검증하지 않는다. 세션 사이의 계정 불일치를 탐지하는 데만 사용한다.
export const accessTokenSubject = (token: string | null): string | undefined => {
  if (!token) return undefined;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return undefined;
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0));
    const subject: unknown = JSON.parse(new TextDecoder().decode(bytes)).sub;
    return typeof subject === 'string' && subject.trim() ? subject : undefined;
  } catch { return undefined; }
};

const storedUserId = (): string | undefined => {
  try {
    const stored = JSON.parse(localStorage.getItem('auth-storage') ?? 'null');
    const id: unknown = stored?.state?.user?.id;
    return stored?.state?.isLoggedIn && typeof id === 'string' && id.trim() ? id : undefined;
  } catch { return undefined; }
};

export const sessionOwner = (session: AuthSession) => session.userId ?? storedUserId() ?? accessTokenSubject(session.token);

export const hasMismatchedTokenOwner = (session: AuthSession) => {
  const subject = accessTokenSubject(session.token);
  const owner = sessionOwner(session);
  return Boolean(subject && owner && subject !== owner);
};

export const isCurrentAccountSession = (expected: AuthSession, userId: string) => {
  const current = getAuthSession();
  return Boolean(current.token && !current.loggingOut && sameSession(expected, current) &&
    sessionOwner(current) === userId && !hasMismatchedTokenOwner(current));
};

const statusOf = (error: unknown) =>
  (error as { response?: { status?: number } } | null)?.response?.status;

export const isRefreshRejected = (error: unknown) =>
  statusOf(error) === 401 || statusOf(error) === 403;

// 이 함수는 쿠키 잠금을 다시 획득하지 않는다. 호출자가 현재 세션을 확인한다.
const clearCurrentSession = async (expected: AuthSession) => {
  const current = getAuthSession();
  if (current.loggingOut || !sameSession(expected, current) || expected.revision !== current.revision || expected.token !== current.token) return;
  await commitAuthSession(newAuthSession(null), current);
  localStorage.removeItem('deviceId');
  const { default: useAuthStore } = await import('@/components/store/authStore');
  useAuthStore.getState().logout();
  window.location.href = '/login';
};

export const handleAuthFailure = (expected = getAuthSession()): Promise<void> => {
  if (typeof window === 'undefined') return Promise.resolve();
  return withAuthCookieLock(() => clearCurrentSession(expected));
};

type PendingCandidate = { snapshot: AuthSession; token: string; owner?: string };
let pendingCandidate: PendingCandidate | null = null;
// 로그아웃이나 계정 교체 뒤에는 이전 후보를 메모리에서도 폐기한다.
if (typeof window !== 'undefined') {
  const discardChangedCandidate = () => {
    if (!pendingCandidate) return;
    const current = getAuthSession(), expected = pendingCandidate.snapshot;
    if (current.loggingOut || current.id !== expected.id || current.revision !== expected.revision ||
        current.token !== expected.token || !current.verificationPending) pendingCandidate = null;
  };
  window.addEventListener?.('piku-auth-session', discardChangedCandidate);
  window.addEventListener?.('storage', discardChangedCandidate);
}
class CandidateVerificationPendingError extends Error {
  constructor() { super('인증 후보 확인을 잠시 보류합니다.'); }
}
const transientVerificationFailure = (error: unknown) => {
  if (error instanceof BearerUserMismatchError || error instanceof AuthSessionChangedError) return false;
  const status = statusOf(error);
  return status === undefined || status === 429 || status >= 500;
};
const refreshedSession = async (current: AuthSession, token: string, userId: string): Promise<AuthSession> =>
  current.id === 'legacy' && !getAuthSession().loggingOut
    ? { ...newAuthSession(token, userId), revision: current.revision + 1, legacySourceFingerprint: await legacyFingerprint(current.token) }
    : { ...current, userId, revision: current.revision + 1, token, uncertain: undefined,
        verificationPending: undefined, failureId: undefined, ...(getAuthSession().loggingOut ? { loggingOut: true } : {}) };

// 쿠키를 다시 소비하지 않고 메모리에 보관한 후보만 확인한다.
export const retryPendingVerification = () => withAuthCookieLock(async (): Promise<'recovered' | 'pending' | 'unavailable'> => {
  const candidate = pendingCandidate;
  const current = getAuthSession();
  if (!candidate) return 'unavailable';
  if (!current.verificationPending || current.loggingOut || current.id !== candidate.snapshot.id ||
      current.revision !== candidate.snapshot.revision || current.token !== candidate.snapshot.token) {
    pendingCandidate = null;
    return 'unavailable';
  }
  try {
    const id = await verifyBearerUser(candidate.token, candidate.owner);
    if (getAuthSession().loggingOut) throw new AuthSessionChangedError();
    await commitAuthSession(await refreshedSession(current, candidate.token, id), candidate.snapshot, true);
    pendingCandidate = null;
    return 'recovered';
  } catch (error) {
    if (transientVerificationFailure(error)) return 'pending';
    pendingCandidate = null;
    if (error instanceof BearerUserMismatchError || isRefreshRejected(error)) {
      if (!getAuthSession().loggingOut) await clearCurrentSession(current);
    }
    throw error;
  }
});

// 호출자는 쿠키 잠금을 보유해야 한다. 로그아웃의 만료 토큰 처리에도 사용한다.
export const refreshAccessTokenWhileLocked = async (expected: AuthSession, forLogout = false): Promise<string> => {
    const current = getAuthSession();
    if (!current.token || !sameSession(expected, current) || (current.loggingOut && !forLogout)) throw new AuthSessionChangedError();
    if (hasMismatchedTokenOwner(current)) {
      if (!current.loggingOut) await clearCurrentSession(current);
      throw new AuthSessionChangedError();
    }
    if (current.uncertain || current.transitioning || current.failureId)
      throw new Error('이전 인증 갱신 결과를 확인할 수 없습니다. 다시 로그인해 주세요.');
    // 다른 탭에서 같은 세션을 이미 갱신했다면 쿠키를 다시 소비하지 않는다.
    if (current.revision !== expected.revision || current.token !== expected.token) return current.token;
    // 응답을 받기 전에 탭이 종료되어도 같은 쿠키를 자동 재전송하지 않는다.
    const refreshSnapshot = { ...current, uncertain: true };
    await commitAuthSession(refreshSnapshot, current);
    try {
      const deviceId = getDeviceId();
      const response = await axios.post(
        `${getServerURL()}/auth/reissue`, {},
        { withCredentials: true, headers: deviceId ? { 'Device-Id': deviceId } : {} },
      );
      const header = response.headers['authorization'];
      const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) throw new Error('인증 갱신 응답을 확인할 수 없습니다.');
      if (!sameSession(current, getAuthSession())) throw new AuthSessionChangedError();
      const owner = sessionOwner(current);
      const refreshedOwner = accessTokenSubject(token);
      if (owner && ((refreshedOwner && refreshedOwner !== owner) ||
          (accessTokenSubject(current.token) && !refreshedOwner))) {
        if (!getAuthSession().loggingOut) await clearCurrentSession(current);
        throw new AuthSessionChangedError();
      }
      let verifiedId: string;
      try { verifiedId = await verifyBearerUser(token, owner); }
      catch (error) {
        if (!getAuthSession().loggingOut && transientVerificationFailure(error)) {
          const snapshot = { ...refreshSnapshot, verificationPending: true };
          pendingCandidate = { snapshot, token, owner };
          try { await commitAuthSession(snapshot, refreshSnapshot); }
          catch (commitError) { pendingCandidate = null; throw commitError; }
          throw new CandidateVerificationPendingError();
        }
        throw error;
      }
      if (!sameSession(current, getAuthSession())) throw new AuthSessionChangedError();
      await commitAuthSession(await refreshedSession(current, token, verifiedId), refreshSnapshot, true);
      return token;
    } catch (error) {
      if (!sameSession(current, getAuthSession())) throw error;
      if (error instanceof AuthSessionChangedError || error instanceof CandidateVerificationPendingError) throw error;
      if (error instanceof BearerUserMismatchError) {
        if (!getAuthSession().loggingOut) await clearCurrentSession(current);
      } else if (isRefreshRejected(error)) {
        // 명시적 로그아웃이 대기 중이면 해당 경로가 초안과 이벤트까지 정리한다.
        if (!getAuthSession().loggingOut) await clearCurrentSession(current);
      } else {
        // 서버 오류도 쿠키 소비 여부를 알 수 없으므로 구 쿠키를 재전송하지 않는다.
        await commitAuthSession({ ...current, ...(getAuthSession().loggingOut ? { loggingOut: true } : {}), uncertain: true, failureId: newAuthSession(null).id }, refreshSnapshot);
      }
      // 네트워크 또는 잘못된 성공 응답은 결과를 알 수 없어 재전송을 막는다.
      throw error && typeof error === 'object' && ('config' in error || 'isAxiosError' in error)
        ? safeAxiosError(error as AxiosError) : error;
    }
};

let pending: { session: AuthSession; promise: Promise<string> } | null = null;

export const refreshAccessToken = (expected = getAuthSession()): Promise<string> => {
  if (pending && sameSession(pending.session, expected) &&
      pending.session.revision === expected.revision) return pending.promise;

  const promise = withAuthCookieLock(async () => {
    const prepared = expected.id === 'legacy'
      ? { ...expected, legacySourceFingerprint: await legacyFingerprint(expected.token) } : expected;
    return refreshAccessTokenWhileLocked(prepared);
  });
  const entry = { session: expected, promise };
  pending = entry;
  void promise.finally(() => { if (pending === entry) pending = null; }).catch(() => {});
  return promise;
};
