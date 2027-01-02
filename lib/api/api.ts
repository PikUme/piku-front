import { legacyFingerprint } from '@/lib/auth/legacyFingerprint';
import { assertNotificationSession, assertSessionCurrent } from '@/lib/auth/sessionLedger';
import { hasProblemType } from '@/lib/utils/apiError';
// api.ts
import axios, { AxiosError, AxiosHeaders, type AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';
import { getServerURL } from '@/lib/utils/url';
import { getAuthSession, sameSession, withAuthCookieLock, type AuthSession } from '@/lib/auth/sessionCoordinator';
import { invalidateStaleDiaryIdentity } from '@/lib/auth/diaryAccountIdentity';
import { safeAxiosError } from '@/lib/auth/safeAxiosError';
import {
  getAccessToken,
  refreshAccessToken,
  handleAuthFailure,
  hasMismatchedTokenOwner,
} from '@/lib/auth/tokenManager';

// 작성 요청은 실제 전송 토큰의 사용자와 호출 시점의 작성자를 대조한다.
declare module 'axios' {
  interface AxiosRequestConfig {
    expectedUserId?: string;
    expectedDeviceId?: string;
    guardFreshAuth?: boolean;
    requireStoredDiaryUser?: boolean;
    authSession?: Omit<AuthSession, 'token'>;
    skipAuthRefresh?: boolean;
    notificationDetail?: boolean;
    anonymousPublic?: boolean;
  }
}

// Axios 설정에는 토큰 원문을 저장하지 않는다.
const requestSession = (config?: InternalAxiosRequestConfig): AuthSession | undefined => {
  if (!config?.authSession) return undefined;
  const authorization = config.headers?.Authorization;
  return { ...config.authSession, token: typeof authorization === 'string' && authorization.startsWith('Bearer ')
    ? authorization.slice(7) : null };
};

const applyRequestSession = (config: InternalAxiosRequestConfig, session: AuthSession) => {
  const { token, ...stamp } = session;
  config.authSession = stamp;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  else delete config.headers.Authorization;
};

const safeError = safeAxiosError;

// 원장 확인과 정상 갱신이 겹치면 같은 로그인만 잠금 해제 후 다시 확인한다.
const validateSessionAcrossRefresh = async (
  expected: AuthSession, allowUnrecorded: boolean, notificationUserId?: string,
): Promise<AuthSession> => {
  let candidate = getAuthSession();
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!sameSession(expected, candidate) || candidate.loggingOut || candidate.transitioning ||
        candidate.failureId || candidate.verificationPending ||
        (expected.userId && candidate.userId !== expected.userId) ||
        candidate.revision < expected.revision ||
        (candidate.revision === expected.revision && candidate.token !== expected.token))
      throw new axios.CanceledError();
    if (candidate.uncertain) {
      await withAuthCookieLock(async () => {});
      const latest = getAuthSession();
      if (latest.uncertain && latest.revision === candidate.revision && latest.token === candidate.token)
        throw new axios.CanceledError();
      candidate = latest;
      continue;
    }
    try {
      if (notificationUserId) await assertNotificationSession(candidate, notificationUserId);
      else await assertSessionCurrent(candidate, allowUnrecorded);
    } catch {
      const latest = getAuthSession();
      if (latest.id === candidate.id && latest.revision === candidate.revision &&
          latest.token === candidate.token && !latest.uncertain) throw new axios.CanceledError();
      candidate = latest;
      continue;
    }
    const latest = getAuthSession();
    if (latest.id === candidate.id && latest.revision === candidate.revision &&
        latest.token === candidate.token && !latest.uncertain && !latest.loggingOut &&
        !latest.transitioning && !latest.failureId && !latest.verificationPending) return latest;
    candidate = latest;
  }
  throw new axios.CanceledError();
};

// 공개 화면에서 실제 사용하는 경로와 메서드만 익명 요청으로 전환할 수 있다.
const isPublicRequest = (config: InternalAxiosRequestConfig) => {
  if (config.notificationDetail || config.guardFreshAuth || config.expectedUserId !== undefined ||
      config.expectedDeviceId !== undefined || typeof config.url !== 'string') return false;
  const path = config.url.split('?')[0];
  const method = config.method?.toLowerCase();
  if (method === 'post') {
    return ['/auth/signup/nickname-reservations', '/auth/send-verification/sign-up',
      '/auth/send-verification/password-reset', '/auth/verify-code', '/auth/password-reset'].includes(path);
  }
  if (method !== 'get') return false;
  return ['/auth/email', '/auth/email-domains', '/characters/fixed', '/search', '/diary', '/comments'].includes(path) ||
    /^\/diary\/\d+$/.test(path) || /^\/comments\/\d+\/replies$/.test(path) ||
    /^\/users\/[^/]+\/profile-preview$/.test(path);
};

export class DiaryAccountChangedError extends Error {
  constructor() {
    super('인증 계정이 변경되었습니다.');
    this.name = 'DiaryAccountChangedError';
  }
}

export const isDiaryAccountChangedError = (error: unknown): error is DiaryAccountChangedError =>
  error instanceof DiaryAccountChangedError;

const accountUnavailableError = () => new Error('인증 계정이 변경되었거나 확인되지 않았습니다.');

const storedDiaryUserId = (): string | undefined => {
  try {
    const stored = JSON.parse(localStorage.getItem('auth-storage') ?? 'null') as {
      state?: { isLoggedIn?: boolean; user?: { id?: unknown } };
    } | null;
    const id = stored?.state?.user?.id;
    return stored?.state?.isLoggedIn === true && typeof id === 'string' && id.trim() ? id : undefined;
  } catch {
    return undefined;
  }
};

const diarySessionEnded = (config: { expectedUserId?: string; requireStoredDiaryUser?: boolean }) => {
  if (getAuthSession().loggingOut) return true;
  if (!config.expectedUserId) return false;
  const storedId = storedDiaryUserId();
  return storedId ? storedId !== config.expectedUserId : config.requireStoredDiaryUser === true;
};

const verifyRequestAccount = async (
  token: string | null,
  expectedUserId: string,
  allowRefresh: boolean,
  config: InternalAxiosRequestConfig,
): Promise<string> => {
  if (!token || typeof expectedUserId !== 'string' || !expectedUserId.trim()) {
    throw accountUnavailableError();
  }
  const expected = requestSession(config);
  try {
    const response = await axios.get(`${getServerURL()}/auth/me`, {
      withCredentials: true,
      params: { __pikuFresh: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}` },
      headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache, no-store' },
    });
    const current = getAuthSession();
    if (expected && !sameSession(expected, current)) throw new axios.CanceledError();
    if (current.token !== token || (expected && current.revision !== expected.revision)) {
      if (allowRefresh && current.token) {
        applyRequestSession(config, current);
        return verifyRequestAccount(current.token, expectedUserId, false, config);
      }
      throw accountUnavailableError();
    }
    if (response.status !== 200) throw accountUnavailableError();
    const actualUserId = response.data?.user?.id;
    if (typeof actualUserId !== 'string' || !actualUserId.trim()) throw accountUnavailableError();
    if (await invalidateStaleDiaryIdentity(actualUserId, token)) throw new DiaryAccountChangedError();
    if (actualUserId !== expectedUserId) throw new DiaryAccountChangedError();
    return token;
  } catch (error) {
    if (isDiaryAccountChangedError(error)) throw error;
    const current = getAuthSession();
    if (diarySessionEnded(config) || (expected && !sameSession(expected, current)) || current.loggingOut)
      throw new axios.CanceledError();
    if (allowRefresh && current.token && (current.token !== token || (expected && current.revision !== expected.revision))) {
      applyRequestSession(config, current);
      return verifyRequestAccount(current.token, expectedUserId, false, config);
    }
    if ((error as AxiosError).response?.status === 403) {
      await handleAuthFailure(expected);
      throw accountUnavailableError();
    }
    if (allowRefresh && (error as AxiosError).response?.status === 401) {
      try {
        const refreshed = await refreshAccessToken(expected);
        if (diarySessionEnded(config)) throw new axios.CanceledError();
        applyRequestSession(config, getAuthSession());
        return await verifyRequestAccount(refreshed, expectedUserId, false, config);
      } catch (refreshError) {
        if (isDiaryAccountChangedError(refreshError)) throw refreshError;
        throw accountUnavailableError();
      }
    }
    throw accountUnavailableError();
  }
};

/**
 * 프로젝트 전역으로 사용될 Axios 인스턴스.
 * baseURL, withCredentials 등 공통 설정을 포함합니다.
 */
const api = axios.create({
  baseURL: getServerURL(),
  withCredentials: true,
});

// 비동기 인터셉터가 실행되기 전에 호출 시점의 세션을 고정한다.
const captureRequestSession = (config: AxiosRequestConfig = {}): AxiosRequestConfig => {
  if (typeof window === 'undefined' || config.authSession) return config;
  const { token, ...authSession } = getAuthSession();
  const headers = AxiosHeaders.concat(config.headers as Parameters<typeof AxiosHeaders.from>[0]);
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  return { ...config, headers, authSession };
};

for (const method of ['get', 'delete', 'head', 'options'] as const) {
  const request = api[method].bind(api);
  api[method] = ((url: string, config?: AxiosRequestConfig) =>
    request(url, captureRequestSession(config))) as typeof api[typeof method];
}
for (const method of ['post', 'put', 'patch', 'postForm', 'putForm', 'patchForm'] as const) {
  const request = api[method].bind(api);
  api[method] = ((url: string, data?: unknown, config?: AxiosRequestConfig) =>
    request(url, data, captureRequestSession(config))) as typeof api[typeof method];
}
const request = api.request.bind(api);
api.request = ((config: AxiosRequestConfig | string, options?: AxiosRequestConfig) => {
  if (typeof config === 'string') return request(captureRequestSession({ ...options, url: config }));
  return request(captureRequestSession(config));
}) as typeof api.request;

const guardedApi = new Proxy(api, {
  apply: (_target, _thisArg, args: [AxiosRequestConfig | string, AxiosRequestConfig?]) => {
    const [config, options] = args;
    return typeof config === 'string'
      ? api(config, captureRequestSession(options))
      : api(captureRequestSession(config));
  },
});

/**
 * 요청 인터셉터 (Request Interceptor)
 * - 모든 API 요청이 보내지기 전에 실행됩니다.
 * - 로컬 스토리지에서 accessToken을 가져와 요청 헤더에 'Authorization'으로 추가합니다.
 * - 서버 사이드 렌더링(SSR) 환경에서는 로컬 스토리지가 없으므로, 클라이언트 사이드에서만 동작합니다.
 */
api.interceptors.request.use(async config => {
  if (typeof window === 'undefined') {
    if (config.expectedUserId !== undefined) throw accountUnavailableError();
    return config;
  }

  // 로그인, 회원가입 요청의 경우 토큰을 헤더에 추가하지 않음
  if (config.method?.toLowerCase() === 'post' &&
      (config.url === '/auth/login' || config.url === '/auth/signup')) {
    delete config.authSession;
    delete config.headers.Authorization;
    return config;
  }

  if (config.authSession?.id === 'legacy')
    config.authSession.legacySourceFingerprint = await legacyFingerprint(requestSession(config)?.token ?? null);
  let session = getAuthSession();
  // 로그아웃 대기 중에도 공개 요청은 익명으로 보낸다.
  const publicRequest = isPublicRequest(config);
  const anonymousPublicRequest = () => {
    delete config.authSession;
    delete config.headers.Authorization;
    config.skipAuthRefresh = true;
    return config;
  };
  const endedUncertain = (current: typeof session) => current.uncertain &&
    (current.transitioning || current.failureId || current.verificationPending);
  if ((session.loggingOut || endedUncertain(session)) && publicRequest) return anonymousPublicRequest();
  if (session.uncertain && config.url !== '/auth/logout') {
    if (session.transitioning || session.failureId || session.verificationPending) throw new axios.CanceledError();
    const before = requestSession(config) ?? session;
    await withAuthCookieLock(async () => {});
    session = getAuthSession();
    if (!sameSession(before, session)) throw new axios.CanceledError();
    // 잠금이 풀린 뒤에도 불확실하면 종료된 갱신으로 보고 공개 요청만 익명으로 보낸다.
    if ((session.loggingOut || session.uncertain) && publicRequest) return anonymousPublicRequest();
    if (session.uncertain || session.transitioning || session.failureId || session.verificationPending)
      throw new axios.CanceledError();
  }
  if (config.anonymousPublic && publicRequest) return anonymousPublicRequest();
  if (session.token && config.authSession) {
    try {
      if (config.url === '/auth/logout') await assertSessionCurrent(session, true);
      else session = await validateSessionAcrossRefresh(session, config.url === '/auth/me');
    } catch {
      // 기존 로그인 이행 중 원장이 없거나 익명으로 수렴한 경우 공개 경로만 익명으로 허용한다.
      if (publicRequest) {
        const { default: useAuthStore } = await import('@/components/store/authStore');
        const status = useAuthStore.getState().authStatus;
        if (status === 'anonymous' || status === 'checking') return anonymousPublicRequest();
      }
      throw new axios.CanceledError();
    }
  }
  if (hasMismatchedTokenOwner(session)) {
    if (!session.loggingOut) await handleAuthFailure(session);
    throw new axios.CanceledError();
  }
  if (config.expectedDeviceId && localStorage.getItem('deviceId') !== config.expectedDeviceId) throw new axios.CanceledError();
  if (session.loggingOut && !config.skipAuthRefresh) {
    throw new axios.CanceledError();
  }
  if (config.authSession) {
    const expected = requestSession(config)!;
    if (!sameSession(expected, session) ||
        ((config as InternalAxiosRequestConfig & { _retry?: boolean })._retry &&
          (expected.revision !== session.revision || expected.token !== session.token)))
      throw new axios.CanceledError();
  }
  let token = session.token;
  if (config.guardFreshAuth && config.url === '/auth/logout') {
    const expectedAuthorization = config.headers.Authorization || undefined;
    const currentAuthorization = token ? `Bearer ${token}` : undefined;
    if (expectedAuthorization !== currentAuthorization) throw new axios.CanceledError();
  }
  applyRequestSession(config, session);
  const notificationRequest = config.notificationDetail ||
    (typeof config.url === 'string' && /^\/sse(?:\/|$)/.test(config.url));
  if (notificationRequest) {
    if (!session.userId) throw new axios.CanceledError();
    session = await validateSessionAcrossRefresh(session, false, session.userId);
    applyRequestSession(config, session);
    token = session.token;
  }
  if (typeof config.url === 'string' && config.method?.toLowerCase() === 'get' &&
      (/^\/auth\/me$/.test(config.url) || /^\/sse\/(notifications|subscribe)$/.test(config.url) ||
       (config.notificationDetail && /^\/diary\/\d+$/.test(config.url)))) {
    config.params = { ...config.params, __pikuFresh: globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    config.headers['Cache-Control'] = 'no-cache, no-store';
  }
  if (config.expectedUserId !== undefined) {
    config.requireStoredDiaryUser ??= storedDiaryUserId() !== undefined;
    const retry = (config as InternalAxiosRequestConfig & { _retry?: boolean })._retry;
    token = await verifyRequestAccount(token, config.expectedUserId, !retry, config);
    if (diarySessionEnded(config)) throw new axios.CanceledError();
  }
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/**
 * 응답 인터셉터 (Response Interceptor)
 * - API 응답을 받은 후 실행됩니다.
 * - 401 Unauthorized 에러 발생 시, tokenManager를 통해 토큰 재발급을 수행합니다.
 * - 리프레시 토큰까지 만료된 경우, handleAuthFailure()로 로그아웃 처리합니다.
 */
const isStaleFreshRequest = (config?: InternalAxiosRequestConfig) => {
  if (!config?.guardFreshAuth) return false;
  const current = getAuthSession();
  const expected = requestSession(config);
  return Boolean(expected && (!sameSession(expected, current) ||
    (config.url === '/auth/logout' && (expected.token !== current.token || expected.revision !== current.revision))));
};

api.interceptors.response.use(
  async response => {
    if (response.config.authSession?.id === 'legacy')
      response.config.authSession.legacySourceFingerprint = await legacyFingerprint(requestSession(response.config)?.token ?? null);
    let current = getAuthSession();
    // 확정된 일기 작성 응답은 계정 전환 뒤에도 날짜 초안 정리에 전달한다.
    const sentDiaryCreated = response.config.method?.toLowerCase() === 'post' &&
      response.config.url === '/diary' && Boolean(response.config.expectedUserId) && response.status === 201;
    // 정상 갱신 중 도착한 응답은 잠금 해제 후 같은 로그인인지 확인한다.
    const sentSession = requestSession(response.config);
    if (!sentDiaryCreated && current.uncertain && !current.transitioning && !current.failureId && sentSession &&
        sameSession(sentSession, current) && response.config.url !== '/auth/logout') {
      await withAuthCookieLock(async () => {});
      current = getAuthSession();
    }
    if ((current.uncertain || current.transitioning || current.failureId) && response.config.authSession &&
        response.config.url !== '/auth/logout' && !sentDiaryCreated) throw new axios.CanceledError();
    // 로그아웃 전에 보낸 일반 요청은 화면의 인증 상태를 복원할 수 없다.
    if (current.loggingOut && response.config.authSession && response.config.url !== '/auth/logout' && !sentDiaryCreated)
      throw new axios.CanceledError();
    if (current.token && response.config.authSession && response.config.url !== '/auth/logout' && !sentDiaryCreated) {
      current = await validateSessionAcrossRefresh(sentSession ?? current, response.config.url === '/auth/me',
        response.config.notificationDetail || /^\/sse(?:\/|$)/.test(response.config.url ?? '')
          ? sentSession?.userId : undefined);
    }
    if (response.config.notificationDetail ||
        (typeof response.config.url === 'string' && /^\/sse(?:\/|$)/.test(response.config.url))) {
      const expected = requestSession(response.config);
      if (!expected?.userId || !sameSession(expected, current)) throw new axios.CanceledError();
      current = await validateSessionAcrossRefresh(expected, false, expected.userId);
    }
    if ((!sentDiaryCreated && isStaleFreshRequest(response.config)) ||
        (!sentDiaryCreated && response.config.authSession &&
          !sameSession(requestSession(response.config)!, getAuthSession()))) throw new axios.CanceledError();
    if (response.config.guardFreshAuth && response.config.url === '/auth/me' && response.status === 200) {
      const id = response.data?.user?.id;
      const authorization = response.config.headers?.Authorization;
      if (typeof id === 'string' && id.trim() && typeof authorization === 'string' &&
          authorization.startsWith('Bearer ')) {
        if (await invalidateStaleDiaryIdentity(id, authorization.slice(7))) throw new axios.CanceledError();
      }
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
    };
    if (originalRequest?.authSession?.id === 'legacy')
      originalRequest.authSession.legacySourceFingerprint = await legacyFingerprint(requestSession(originalRequest)?.token ?? null);

    // 이미 전송한 일기의 확정 중복은 이전 계정의 날짜 초안 정리에 전달한다.
    const sentDiaryConflict = originalRequest?.method?.toLowerCase() === 'post' &&
      originalRequest.url === '/diary' && Boolean(originalRequest.expectedUserId) &&
      error.response?.status === 409 &&
      hasProblemType(error, 'https://api.pikume.com/problems/diary/conflict');
    if (sentDiaryConflict) return Promise.reject(safeError(error));

    if (originalRequest?.signal?.aborted || isStaleFreshRequest(originalRequest) ||
        (originalRequest?.authSession && !sameSession(requestSession(originalRequest)!, getAuthSession()))) {
      return Promise.reject(new axios.CanceledError());
    }

    let active = getAuthSession();
    if (originalRequest?.authSession && active.uncertain && !active.transitioning && !active.failureId &&
        !originalRequest.skipAuthRefresh && sameSession(requestSession(originalRequest)!, active)) {
      await withAuthCookieLock(async () => {});
      active = getAuthSession();
    }
    if (originalRequest?.authSession && (active.uncertain || active.transitioning || active.failureId))
      return Promise.reject(new axios.CanceledError());

    if (originalRequest?.expectedUserId && diarySessionEnded(originalRequest)) {
      return Promise.reject(new axios.CanceledError());
    }

    // 403 에러인 경우 인증 실패 처리
    if (error.response?.status === 403) {
      if (requestSession(originalRequest)?.token && !originalRequest.skipAuthRefresh) {
        await handleAuthFailure(requestSession(originalRequest));
      }
      return Promise.reject(safeError(error));
    }

    // 401 에러이고, 재시도한 요청이 아닐 경우
    if (error.response?.status === 401 && requestSession(originalRequest)?.token && !originalRequest.skipAuthRefresh && !originalRequest._retry &&
      originalRequest.url !== '/auth/login' &&
      originalRequest.url !== '/auth/reissue') {

      originalRequest._retry = true;

      try {
        // tokenManager가 중복 요청 방지 및 토큰 갱신을 처리
        const newAccessToken = await refreshAccessToken(requestSession(originalRequest));
        // 재발급은 공유되지만 취소된 원 요청은 다시 보내지 않는다.
        const retrySession = getAuthSession();
        if (originalRequest.signal?.aborted || !sameSession(requestSession(originalRequest)!, retrySession) ||
            retrySession.token !== newAccessToken || retrySession.uncertain || retrySession.loggingOut ||
            retrySession.transitioning || retrySession.failureId) {
          return Promise.reject(new axios.CanceledError());
        }

        // 새로 발급받은 토큰으로 원래 요청의 헤더를 수정
        applyRequestSession(originalRequest, retrySession);

        // 원래 요청을 다시 시도
        return api(originalRequest);
      } catch (refreshError) {
        // 401/403 재발급 실패는 refreshAccessToken 내부에서 인증 정리됨.
        // 네트워크 오류나 5xx는 기존 토큰을 보존한 채 호출자에게 전파됨.
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(safeError(error));
  },
);

export default guardedApi;
