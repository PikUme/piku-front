// 단위 테스트에서는 세션 원장을 메모리의 현재 세션으로 대체한다.
// 원장 자체의 트랜잭션은 별도 테스트에서 실제 구현을 사용한다.
vi.mock('@/lib/auth/sessionLedger', async () => {
  const sessions = await import('@/lib/auth/sessionCoordinator');
  return {
    hasSharedSessionLedger: () => true,
    assertSessionCurrent: async () => {},
    markLedgerLoggingOut: async () => {},
    beginLoginSession: async () => {
      const previous = sessions.getAuthSession();
      const snapshot = previous.token ? { ...previous, uncertain: true, transitioning: true } : previous;
      if (previous.token) sessions.writeAuthSession(snapshot);
      return { previous: previous.token ? previous : null, snapshot };
    },
    commitAuthSession: async (next: import('@/lib/auth/sessionCoordinator').AuthSession) => sessions.writeAuthSession(next),
    recordVerifiedSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) => expected,
    verifyNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) => expected,
    assertNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession, userId: string) => {
      const current = sessions.getAuthSession();
      if (!sessions.sameSession(expected, current) || current.loggingOut || current.userId !== userId)
        throw new sessions.AuthSessionChangedError();
    },
  };
});
vi.mock('@/lib/auth/verifyBearer', () => ({
  BearerUserMismatchError: class extends Error {},
  verifyBearerUser: vi.fn(async (_token: string, id?: string) => id ?? 'a'),
}));
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import api from '../api';
import { getAuthSession, markSessionLoggingOut, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import { logout } from '../auth';
import useAuthStore from '@/components/store/authStore';
import { diaryDraftKey } from '@/lib/utils/diaryDraft';

beforeEach(() => {
  localStorage.clear();
  writeAuthSession(newAuthSession('access-old'));
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const rotate = () => {
  const session = getAuthSession();
  writeAuthSession({ ...session, token: 'access-new', revision: session.revision + 1 });
};
const ok = (config: InternalAxiosRequestConfig) => ({
  config, status: 200, statusText: 'OK', headers: {}, data: { user: { id: 'a' } },
});

it.each(['/auth/me', '/diary/ai/generate'])('같은 세션의 지연 401은 %s를 새 토큰으로 재시도한다', async path => {
  let finish!: () => void;
  const refresh = vi.spyOn(axios, 'post');
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    if (adapter.mock.calls.length === 1) {
      await new Promise<void>(resolve => { finish = resolve; });
      throw new AxiosError('Unauthorized', undefined, config, undefined, { ...ok(config), status: 401 });
    }
    return ok(config);
  });
  const me = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
  const request = api.post(path, {}, { adapter, ...(path.includes('diary') ? { expectedUserId: 'a' } : { guardFreshAuth: true }) });
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  rotate();
  finish();
  await expect(request).resolves.toMatchObject({ status: 200 });
  expect(adapter).toHaveBeenCalledTimes(2);
  expect(adapter.mock.calls[1][0].headers.Authorization).toBe('Bearer access-new');
  expect(refresh).not.toHaveBeenCalled();
  if (path.includes('diary')) expect(me).toHaveBeenCalledTimes(2);
});

it('전송 전 본인 확인이 늦게 401이면 새 토큰으로 계정을 다시 확인한다', async () => {
  let fail!: (e: unknown) => void;
  const me = vi.spyOn(axios, 'get')
    .mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ status: 200, data: { user: { id: 'a' } } });
  const refresh = vi.spyOn(axios, 'post');
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ok(config));
  const request = api.post('/diary', {}, { expectedUserId: 'a', adapter });
  await vi.waitFor(() => expect(me).toHaveBeenCalledTimes(1));
  rotate();
  fail({ response: { status: 401 } });
  await expect(request).resolves.toMatchObject({ status: 200 });
  expect(me).toHaveBeenCalledTimes(2);
  expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer access-new');
  expect(refresh).not.toHaveBeenCalled();
});

it('오류 설정과 직렬화에 토큰이나 요청 본문이 남지 않는다', async () => {
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    expect(config.authSession).not.toHaveProperty('token');
    throw new AxiosError('Unavailable', undefined, config, undefined, { ...ok(config), status: 500 });
  });
  try {
    await api.post('/relation', { password: 'secret-body' }, { adapter });
    throw new Error('expected rejection');
  } catch (error) {
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain('access-old');
    expect(serialized).not.toContain('secret-body');
    expect((error as AxiosError).config?.headers.Authorization).toBeUndefined();
    expect((error as AxiosError).config?.data).toBeUndefined();
  }
});

it('로그아웃 진행 중 작성 요청은 전송하지 않는다', async () => {
  writeAuthSession({ ...getAuthSession(), loggingOut: true });
  const adapter = vi.fn();
  await expect(api.post('/diary', {}, { expectedUserId: 'a', adapter })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(adapter).not.toHaveBeenCalled();
});

it.each(['success', 'unavailable'] as const)('갱신 중 로그아웃을 시작해도 %s 응답은 로그아웃 표시를 유지한다', async outcome => {
  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
  let finish!: () => void;
  const post = vi.spyOn(axios, 'post').mockImplementation(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    if (outcome === 'unavailable') throw { response: { status: 503 } };
    return { headers: { authorization: 'Bearer access-new' } };
  });
  const refresh = refreshAccessToken();
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  writeAuthSession({ ...getAuthSession(), loggingOut: true });
  finish();
  await Promise.allSettled([refresh]);
  expect(getAuthSession().loggingOut).toBe(true);
  await expect(refreshAccessToken()).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
});

it('로그아웃 표시를 쓰는 사이 새 로그인이 와도 새 세션을 덮지 않는다', async () => {
  const original = Storage.prototype.setItem;
  let switched = false;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (!switched && key.startsWith('piku-auth-logout-v1:')) {
      switched = true;
      writeAuthSession(newAuthSession('access-b'));
    }
    original.call(this, key, value);
  });
  const post = vi.spyOn(api, 'post');
  await logout();
  expect(getAuthSession().token).toBe('access-b');
  expect(getAuthSession().loggingOut).toBeFalsy();
  expect(post).not.toHaveBeenCalled();
});

it('재발급 오류는 상태를 유지하면서 기기와 인증 정보를 제거한다', async () => {
  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
  const config = { headers: axios.AxiosHeaders.from({ 'Device-Id': 'device-secret', Authorization: 'Bearer access-old' }), data: 'secret-body' };
  const error = new AxiosError('Unavailable', undefined, config, undefined, {
    config, status: 503, statusText: 'Unavailable', headers: {}, data: {},
  });
  vi.spyOn(axios, 'post').mockRejectedValue(error);
  try {
    await refreshAccessToken();
    throw new Error('expected rejection');
  } catch (caught) {
    expect((caught as AxiosError).response?.status).toBe(503);
    expect(JSON.stringify(caught)).not.toContain('device-secret');
    expect((caught as AxiosError).config?.headers?.['Device-Id']).toBeUndefined();
    expect((caught as AxiosError).config?.headers?.Authorization).toBeUndefined();
    expect((caught as AxiosError).config?.data).toBeUndefined();
  }
});

it('갱신 거절 중 명시적 로그아웃은 본인 초안과 이탈 경고를 정리한다', async () => {
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  const own = diaryDraftKey('a', '2026-01-01'), other = diaryDraftKey('b', '2026-01-01');
  localStorage.setItem(own, 'draft-a'); localStorage.setItem(other, 'draft-b');
  let rejectRefresh!: (error: unknown) => void;
  const post = vi.spyOn(axios, 'post').mockReturnValue(new Promise((_, reject) => { rejectRefresh = reject; }));
  vi.spyOn(api, 'post').mockResolvedValue({ status: 200 });
  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
  const refreshing = refreshAccessToken();
  const settled = Promise.allSettled([refreshing]);
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const events: string[] = [];
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: (event: Event) => { events.push(event.type); } });
  const leaving = logout();
  rejectRefresh({ response: { status: 401 } });
  await settled;
  await leaving;
  expect(localStorage.getItem(own)).toBeNull();
  expect(localStorage.getItem(other)).toBe('draft-b');
  expect(events).toContain('diary-drafts-logout');
  expect(getAuthSession().token).toBeNull();
  expect(location.href).toBe('/login');
  vi.unstubAllGlobals();
});

it('로그아웃 중 완료된 프로필 요청은 화면의 사용자를 복원하지 않는다', async () => {
  let finish!: () => void;
  const restoreUser = vi.fn();
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    await new Promise<void>(resolve => { finish = resolve; });
    return ok(config);
  });
  const request = api.patch('/users/me', {}, { adapter }).then(restoreUser);
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  markSessionLoggingOut(getAuthSession());
  localStorage.removeItem('auth-storage');
  finish();
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(restoreUser).not.toHaveBeenCalled();
  expect(localStorage.getItem('auth-storage')).toBeNull();
});

it('이미 전송한 일기 등록의 201과 로그아웃 응답은 로그아웃 중에도 전달한다', async () => {
  let finish!: () => void;
  const me = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    await new Promise<void>(resolve => { finish = resolve; });
    return { ...ok(config), status: 201 };
  });
  const request = api.post('/diary', {}, { expectedUserId: 'a', adapter });
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  markSessionLoggingOut(getAuthSession());
  finish();
  await expect(request).resolves.toMatchObject({ status: 201 });
  expect(me).toHaveBeenCalledTimes(1);
  const logoutAdapter = vi.fn(async (config: InternalAxiosRequestConfig) => ok(config));
  await expect(api.post('/auth/logout', undefined, { guardFreshAuth: true, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer access-old' }, adapter: logoutAdapter }))
    .resolves.toMatchObject({ status: 200 });
});

it('지연 401은 별도 갱신 결과가 불명인 경우 재전송하지 않는다', async () => {
  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
  const refresh = vi.spyOn(axios, 'post')
    .mockResolvedValueOnce({ headers: { authorization: 'Bearer access-old' } })
    .mockRejectedValueOnce({ response: { status: 503 } });
  let finish!: () => void;
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    if (adapter.mock.calls.length === 1) {
      await new Promise<void>(resolve => { finish = resolve; });
      throw new AxiosError('Unauthorized', undefined, config, undefined, { ...ok(config), status: 401 });
    }
    return ok(config);
  });
  const request = api.get('/auth/me', { guardFreshAuth: true, adapter });
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  await expect(refreshAccessToken()).resolves.toBe('access-old');
  await expect(refreshAccessToken()).rejects.toMatchObject({ response: { status: 503 } });
  finish();
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(adapter).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('사용자 복구의 재시도도 401이면 세션을 종료하고 타이머로 재발급하지 않는다', async () => {
  const session = getAuthSession();
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  const post = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer access-new' } });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError('Unauthorized', undefined, config, undefined, { ...ok(config), status: 401 });
  });
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  try {
    await useAuthStore.getState().checkAuth();
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAuthSession().token).toBeNull();
    expect(location.href).toBe('/login');
    expect(getAuthSession().id).not.toBe(session.id);
    expect(useAuthStore.getState().authStatus).toBe('anonymous');
  } finally {
    api.interceptors.request.eject(interceptor);
    vi.unstubAllGlobals();
  }
});

it('이전 사용자 복구의 늦은 401은 새 세션을 종료하지 않는다', async () => {
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  let finish!: () => void;
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    if (adapter.mock.calls.length > 1) return { ...ok(config), data: { user: { id: 'b', nickname: 'b', avatar: '' } } };
    await new Promise<void>(resolve => { finish = resolve; });
    throw new AxiosError('Unauthorized', undefined, config, undefined, { ...ok(config), status: 401 });
  });
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  const post = vi.spyOn(axios, 'post');
  try {
    const checking = useAuthStore.getState().checkAuth();
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    writeAuthSession(newAuthSession('access-b'));
    finish();
    await checking;
    await vi.waitFor(() => expect(useAuthStore.getState().user?.id).toBe('b'));
    expect(getAuthSession().token).toBe('access-b');
    expect(post).not.toHaveBeenCalled();
  } finally {
    api.interceptors.request.eject(interceptor);
  }
});

it('중단된 로그아웃 초기화는 잠금에서 정리하고 공개 요청은 인증 없이 허용한다', async () => {
  const { markSessionLoggingOut } = await import('@/lib/auth/sessionCoordinator');
  const current = getAuthSession();
  markSessionLoggingOut(current, 'a');
  localStorage.removeItem('auth-storage');
  const own = diaryDraftKey('a', '2026-01-01');
  localStorage.setItem(own, 'draft');
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ok(config));
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  try {
    await api.get('/auth/email-domains');
    await api.get('/diary');
    expect(adapter.mock.calls[0][0].headers.Authorization).toBeUndefined();
    expect(adapter.mock.calls[1][0].headers.Authorization).toBeUndefined();
    await useAuthStore.getState().checkAuth();
    await vi.waitFor(() => expect(getAuthSession().token).toBeNull());
    expect(localStorage.getItem(own)).toBeNull();
    expect(location.href).toBe('/login');
  } finally {
    api.interceptors.request.eject(interceptor);
    vi.unstubAllGlobals();
  }
});

it.each([400, 429, 503])('사용자 복구 %s 응답은 세션을 보존하고 상태를 결정한다', async status => {
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    expect(config.headers['Cache-Control']).toContain('no-store');
    throw new AxiosError('Unavailable', undefined, config, undefined, { ...ok(config), status });
  });
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    await useAuthStore.getState().checkAuth();
    expect(getAuthSession().token).toBe('access-old');
    expect(useAuthStore.getState().authStatus).toBe(status === 400 ? 'anonymous' : 'checking');
    const retries = timers.mock.calls.flatMap((args, i) => args[1] === 5000 ? [timers.mock.results[i].value] : []);
    expect(retries).toHaveLength(status === 400 ? 0 : 1);
    retries.forEach(timer => clearTimeout(timer));
  } finally {
    api.interceptors.request.eject(interceptor);
  }
});

it('새 계정 사용자 저장이 실패해도 이전 계정으로 복구하거나 이전 초안을 삭제하지 않는다', async () => {
  const { login } = await import('../auth');
  const a = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  const b = { id: 'b', email: 'b@example.test', nickname: 'a much longer nickname', avatar: '' };
  writeAuthSession(newAuthSession('access-a', 'a'));
  useAuthStore.getState().login(a);
  const ownA = diaryDraftKey('a', '2026-01-01'), ownB = diaryDraftKey('b', '2026-01-01');
  localStorage.setItem(ownA, 'a-draft'); localStorage.setItem(ownB, 'b-draft');
  const originalSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'auth-storage' && value.includes('a much longer nickname')) throw new DOMException('full', 'QuotaExceededError');
    return originalSet.call(this, key, value);
  });
  const post = vi.spyOn(api, 'post')
    .mockResolvedValueOnce({ headers: { authorization: 'Bearer access-b' }, data: { user: b } })
    .mockResolvedValueOnce({});
  await login({ email: b.email, password: 'test' });
  expect(getAuthSession()).toMatchObject({ token: 'access-b', userId: 'b' });
  expect(localStorage.getItem('auth-storage')).toBeNull();
  // 이전 탭에 남아 있던 A 사용자도 B 세션의 소유자로 신뢰하지 않는다.
  useAuthStore.setState({ authStatus: 'authenticated', isLoggedIn: true, user: a });
  originalSet.call(localStorage, 'auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: a } }));
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({ ...ok(config), data: { user: b } }));
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  try {
    await useAuthStore.getState().checkAuth();
    expect(useAuthStore.getState().user?.id).toBe('b');
    // 저장소에 A가 남아 있어도 로그아웃 소유자로 선택하지 않는다.
    originalSet.call(localStorage, 'auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: a } }));
    await logout();
    expect(localStorage.getItem(ownA)).toBe('a-draft');
    expect(localStorage.getItem(ownB)).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    api.interceptors.request.eject(interceptor);
    vi.unstubAllGlobals();
  }
});

it('로그아웃 표시 저장이 실패해도 잠금에서 기기 로그아웃과 로컬 정리를 수행한다', async () => {
  localStorage.setItem('deviceId', 'device-a');
  const originalSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith('piku-auth-logout-v1:')) throw new DOMException('full', 'QuotaExceededError');
    return originalSet.call(this, key, value);
  });
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  try {
    const generation = getAuthSession().generation ?? 0;
    await logout();
    expect(post).toHaveBeenCalledWith('/auth/logout', undefined, expect.objectContaining({
      headers: expect.objectContaining({ 'Device-Id': 'device-a', Authorization: 'Bearer access-old' }),
    }));
    expect(getAuthSession().token).toBeNull();
    expect(getAuthSession().generation).toBe(generation + 1);
    expect(localStorage.getItem('deviceId')).toBeNull();
    expect(location.href).toBe('/login');
  } finally { vi.unstubAllGlobals(); }
});

it('잠금 거절 시 로그아웃 의도를 유지하고 잠금 복구 후 재시도한다', async () => {
  const originalRequest = navigator.locks.request;
  const request = vi.spyOn(navigator.locks, 'request').mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  try {
    await expect(logout()).rejects.toMatchObject({ name: 'AbortError' });
    expect(getAuthSession()).toMatchObject({ token: 'access-old', loggingOut: true });
    expect(post).not.toHaveBeenCalled();
    request.mockImplementation(originalRequest);
    await logout();
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAuthSession().token).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

it('저장 공간이 완전히 없어도 잠금에서 로그아웃하고 이전 토큰을 제거한다', async () => {
  localStorage.setItem('deviceId', 'device-a');
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  try {
    await logout();
    expect(post).toHaveBeenCalledWith('/auth/logout', undefined, expect.objectContaining({
      headers: expect.objectContaining({ 'Device-Id': 'device-a' }),
    }));
    expect(getAuthSession().token).toBeNull();
    expect(localStorage.getItem('deviceId')).toBeNull();
    expect(location.href).toBe('/login');
  } finally { vi.unstubAllGlobals(); }
});

it('두 잠금 수단이 없으면 쿠키 요청 없이 로그아웃 의도를 유지한다', async () => {
  const locks = navigator.locks;
  vi.stubGlobal('navigator', { locks: undefined });
  vi.stubGlobal('indexedDB', undefined);
  const post = vi.spyOn(api, 'post');
  try {
    await expect(logout()).rejects.toThrow();
    expect(getAuthSession()).toMatchObject({ token: 'access-old', loggingOut: true });
    expect(post).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(navigator.locks).toBe(locks);
  post.mockResolvedValue({});
  await logout();
});

it('갱신 중 다른 탭의 로그아웃이 중단되면 화면을 잠그고 한 번만 로그아웃한다', async () => {
  const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
  const session = getAuthSession();
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  let finish!: () => void;
  const refresh = vi.spyOn(axios, 'post').mockImplementation(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    return { headers: { authorization: 'Bearer access-new' } };
  });
  const post = vi.spyOn(api, 'post').mockResolvedValue({});
  const refreshing = refreshAccessToken(session);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  const key = 'piku-auth-logout-v1:' + session.id;
  const marker = JSON.stringify({ userId: 'a' });
  localStorage.setItem(key, marker);
  const notify = () => window.dispatchEvent(new StorageEvent('storage', { key, newValue: marker }));
  notify(); notify();
  expect(useAuthStore.getState().authStatus).toBe('anonymous');
  expect(useAuthStore.getState().user).toBeNull();
  expect(post).not.toHaveBeenCalled();
  finish();
  await refreshing;
  await vi.waitFor(() => expect(getAuthSession().token).toBeNull());
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/auth/logout', undefined, expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer access-new' }),
  }));
});

it('이전 세션의 로그아웃 표시나 이미 삭제된 표시는 현재 계정을 잠그지 않는다', () => {
  const current = newAuthSession('access-b', 'b');
  writeAuthSession(current);
  useAuthStore.getState().login({ id: 'b', email: 'b@example.test', nickname: 'b', avatar: '' });
  const key = 'piku-auth-logout-v1:old-session';
  localStorage.setItem(key, '{}');
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: '{}' }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'piku-auth-logout-v1:' + current.id, newValue: '{}' }));
  expect(useAuthStore.getState().user?.id).toBe('b');
  expect(getAuthSession().token).toBe('access-b');
});


it.each(['diary-conflict', 'other-conflict'] as const)('계정 전환 뒤 %s 응답은 확정 일기 충돌만 전달한다', async kind => {
  const me = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
  let finish!: () => void;
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    await new Promise<void>(resolve => { finish = resolve; });
    throw new AxiosError('Conflict', undefined, config, undefined, {
      ...ok(config), status: 409, data: {
        type: kind === 'diary-conflict' ? 'https://api.pikume.com/problems/diary/conflict' : 'other',
        title: 'Conflict', status: 409, detail: 'Conflict', instance: '/api/diary',
      },
    });
  });
  const own = diaryDraftKey('a', '2026-01-01'), otherDate = diaryDraftKey('a', '2026-01-02');
  const otherUser = diaryDraftKey('b', '2026-01-01');
  [own, otherDate, otherUser].forEach(key => localStorage.setItem(key, 'draft'));
  const result = api.post('/diary', {}, { expectedUserId: 'a', adapter }).catch(error => error);
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  writeAuthSession(newAuthSession('access-b', 'b'));
  finish();
  const error = await result;
  if (kind === 'diary-conflict') {
    const { hasProblemType } = await import('@/lib/utils/apiError');
    const { clearDiaryDraft } = await import('@/lib/utils/diaryDraft');
    expect(error.response?.status).toBe(409);
    expect(hasProblemType(error, 'https://api.pikume.com/problems/diary/conflict')).toBe(true);
    clearDiaryDraft('a', '2026-01-01');
    expect(localStorage.getItem(own)).toBeNull();
  } else {
    expect(error.code).toBe('ERR_CANCELED');
    expect(localStorage.getItem(own)).toBe('draft');
  }
  expect(localStorage.getItem(otherDate)).toBe('draft');
  expect(localStorage.getItem(otherUser)).toBe('draft');
  expect(adapter).toHaveBeenCalledTimes(1);
  expect(me).toHaveBeenCalledTimes(1);
});
