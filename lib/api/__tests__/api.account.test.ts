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
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import { newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import api, { isDiaryAccountChangedError } from '../api';
import { logout } from '../auth';
import useAuthStore from '@/components/store/authStore';
import { diaryDraftKey } from '@/lib/utils/diaryDraft';
import * as tokenManager from '@/lib/auth/tokenManager';

const userResponse = (id: string) => ({ status: 200, data: { user: { id } } });
const success = (config: InternalAxiosRequestConfig) => ({
  config, status: 201, statusText: 'Created', headers: {}, data: { id: 1 },
});

const jwt = (sub: string) => `header.${btoa(JSON.stringify({ sub })).replace(/=/g, '')}.signature`;

describe('갱신 쿠키의 계정 변경', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    localStorage.clear();
  });

  it.each(['new', 'legacy'] as const)('%s 세션의 일반 POST는 다른 계정 토큰으로 재시도하지 않는다', async kind => {
    localStorage.clear();
    if (kind === 'new') writeAuthSession(newAuthSession(jwt('a'), 'a'));
    else localStorage.setItem(AUTH_TOKEN_KEY, jwt('a'));
    useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const a = diaryDraftKey('a', '2026-01-01');
    const b = diaryDraftKey('b', '2026-01-01');
    localStorage.setItem(a, 'draft-a');
    localStorage.setItem(b, 'draft-b');
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: `Bearer ${jwt('b')}` } });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw { config, response: { status: 401 } };
    });
    await expect(api.post('/friends', { target: 'x' }, { adapter })).rejects.toThrow('인증 계정');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(location.href).toBe('/login');
    expect(localStorage.getItem(a)).toBe('draft-a');
    expect(localStorage.getItem(b)).toBe('draft-b');
  });

  it('새 세션의 본인 조회가 다른 계정을 반환하면 초안을 보존하고 로그인을 요구한다', async () => {
    localStorage.clear();
    writeAuthSession(newAuthSession(jwt('a'), 'a'));
    useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const draft = diaryDraftKey('a', '2026-01-01');
    localStorage.setItem(draft, 'draft-a');
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({ ...success(config), ...userResponse('b') }));
    await expect(api.get('/auth/me', { guardFreshAuth: true, adapter })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(location.href).toBe('/login');
    expect(localStorage.getItem(draft)).toBe('draft-a');
  });

  it.each(['new', 'legacy'] as const)('%s 세션에 이미 다른 계정 토큰이 있으면 전송과 초안 삭제를 막는다', async kind => {
    localStorage.clear();
    if (kind === 'new') writeAuthSession(newAuthSession(jwt('b'), 'a'));
    else localStorage.setItem(AUTH_TOKEN_KEY, jwt('b'));
    useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const draft = diaryDraftKey('a', '2026-01-01');
    localStorage.setItem(draft, 'draft-a');
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
    await expect(api.post('/friends', {}, { adapter })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).not.toHaveBeenCalled();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(location.href).toBe('/login');
    expect(localStorage.getItem(draft)).toBe('draft-a');
  });

  it('계정이 다른 토큰으로 로그아웃해도 이전 계정 초안을 삭제하지 않는다', async () => {
    localStorage.clear();
    writeAuthSession(newAuthSession(jwt('b'), 'a'));
    useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const draft = diaryDraftKey('a', '2026-01-01');
    localStorage.setItem(draft, 'draft-a');
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    await logout();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(location.href).toBe('/login');
    expect(localStorage.getItem(draft)).toBe('draft-a');
  });
});

it.each([401, 403])('일반 갱신이 %s로 거절되면 현재 세션을 종료하고 로그인으로 이동한다', async status => {
  localStorage.clear();
  writeAuthSession(newAuthSession(jwt('a'), 'a'));
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  const draft = diaryDraftKey('a', '2026-01-01');
  localStorage.setItem(draft, 'draft-a');
  const location = { href: '' };
  vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
  vi.spyOn(axios, 'post').mockRejectedValue({ response: { status } });
  try {
    await expect(tokenManager.refreshAccessToken()).rejects.toMatchObject({ response: { status } });
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(location.href).toBe('/login');
    expect(localStorage.getItem(draft)).toBe('draft-a');
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    localStorage.clear();
  }
});

describe('작성 요청 계정 확인', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('확인 중 토큰이 바뀌면 본문을 전송하지 않는다', async () => {
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      localStorage.setItem(AUTH_TOKEN_KEY, 'token-b');
      return userResponse('a');
    });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
    await expect(api.post('/diary', { content: '본문' }, {
      expectedUserId: 'a', adapter,
    })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).not.toHaveBeenCalled();
  });

  it('401 재발급 계정이 다르면 등록을 재시도하지 않는다', async () => {
    const get = vi.spyOn(axios, 'get')
      .mockResolvedValueOnce(userResponse('a'))
      .mockResolvedValueOnce(userResponse('b'));
    vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer token-b' } });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw { config, response: { status: 401 } };
    }) as unknown as AxiosAdapter;
    const request = api.post('/diary', { content: '본문' }, {
      expectedUserId: 'a', adapter,
    });
    await expect(request).rejects.toSatisfy(isDiaryAccountChangedError);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('401 재발급 계정이 같을 때만 새 토큰으로 한 번 재시도한다', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue(userResponse('a'));
    vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer token-a2' } });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      if (config.headers.Authorization === 'Bearer token-a') {
        throw { config, response: { status: 401 } };
      }
      return success(config);
    });
    await expect(api.post('/diary/ai/generate', { content: '본문' }, {
      expectedUserId: 'a', adapter,
    })).resolves.toMatchObject({ status: 201 });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(2);
    expect(adapter.mock.calls[1][0].headers.Authorization).toBe('Bearer token-a2');
  });

  it('만료된 토큰의 본인 확인도 갱신한 뒤 재확인한다', async () => {
    const get = vi.spyOn(axios, 'get')
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce(userResponse('a'));
    vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer token-a2' } });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
    await api.post('/diary', { content: '본문' }, { expectedUserId: 'a', adapter });
    expect(get).toHaveBeenCalledTimes(2);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer token-a2');
  });
});

it('재발급 중 취소된 요청은 갱신이 끝나도 다시 보내지 않는다', async () => {
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  const controller = new AbortController();
  let resolveRefresh!: (value: unknown) => void;
  const refresh = vi.spyOn(axios, 'post').mockReturnValueOnce(
    new Promise(resolve => { resolveRefresh = resolve; }),
  );
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    throw { config, response: { status: 401 } };
  });
  const request = api.get('/auth/me', { signal: controller.signal, adapter });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  controller.abort();
  resolveRefresh({ headers: { authorization: 'Bearer token-a2' } });
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(adapter).toHaveBeenCalledTimes(1);
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('초안 확인의 늦은 응답', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it.each([401, 403, 200])('계정 변경 뒤 도착한 %s 응답은 무시한다', async status => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    const refresh = vi.spyOn(axios, 'post');
    let finish!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      started();
      await new Promise<void>(resolve => { finish = resolve; });
      if (status !== 200) throw { config, response: { status } };
      return { ...success(config), status: 200 };
    });
    const request = api.get('/auth/me', { guardFreshAuth: true, adapter });
    await startedPromise;
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-b');
    finish();
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(refresh).not.toHaveBeenCalled();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('token-b');
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('전송 직전 본인 확인의 현재 토큰 403은 인증 정리를 한 번 수행한다', async () => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
    vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 403 } });
    const cleanup = vi.spyOn(tokenManager, 'handleAuthFailure').mockResolvedValue(undefined);
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
    await expect(api.post('/diary', { content: '본문' }, { expectedUserId: 'a', adapter })).rejects.toThrow();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(adapter).not.toHaveBeenCalled();
  });

  it.each(['token', 'session'] as const)('계정 %s 변경 뒤 도착한 전송 전 403은 현재 인증과 초안을 유지한다', async change => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
    const draft = diaryDraftKey('a', '2026-01-01');
    localStorage.setItem(draft, '보존할 초안');
    let fail!: (error: unknown) => void;
    const me = vi.spyOn(axios, 'get').mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    const cleanup = vi.spyOn(tokenManager, 'handleAuthFailure').mockResolvedValue(undefined);
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
    const request = api.post('/diary', { content: '본문' }, { expectedUserId: 'a', adapter });
    await vi.waitFor(() => expect(me).toHaveBeenCalledTimes(1));
    if (change === 'token') localStorage.setItem(AUTH_TOKEN_KEY, 'token-b');
    else localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'b' } } }));
    fail({ response: { status: 403 } });
    await expect(request).rejects.toThrow();
    expect(cleanup).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe(change === 'token' ? 'token-b' : 'token-a');
    expect(JSON.parse(localStorage.getItem('auth-storage') ?? 'null').state.user.id).toBe(change === 'session' ? 'b' : 'a');
    expect(localStorage.getItem(draft)).toBe('보존할 초안');
  });

  it('통신 오류는 확인된 계정 불일치로 분류하지 않는다', async () => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('offline'));
    const request = api.post('/diary', {}, { expectedUserId: 'a' });
    await expect(request).rejects.not.toSatisfy(isDiaryAccountChangedError);
  });
});

it('재발급한 B 토큰의 본인 확인 후 로그아웃해도 이전 A의 초안을 지우지 않는다', async () => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  useAuthStore.setState({ authStatus: 'authenticated', isLoggedIn: true, user: {
    id: 'a', email: 'a@example.com', nickname: 'a', avatar: '',
  } });
  const a = diaryDraftKey('a', '2026-01-01');
  const b = diaryDraftKey('b', '2026-01-01');
  localStorage.setItem(a, 'draft-a');
  localStorage.setItem(b, 'draft-b');
  vi.spyOn(axios, 'get').mockResolvedValueOnce(userResponse('a')).mockResolvedValueOnce(userResponse('b'));
  vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer token-b' } });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    throw { config, response: { status: 401 } };
  });
  try {
    await expect(api.post('/diary', {}, { expectedUserId: 'a', adapter }))
      .rejects.toSatisfy(isDiaryAccountChangedError);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();

    const location = { href: '' };
    vi.spyOn(api, 'post').mockResolvedValueOnce({});
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    await logout();
    expect(localStorage.getItem(a)).toBe('draft-a');
    expect(localStorage.getItem(b)).toBe('draft-b');
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(location.href).toBe('/login');
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    localStorage.clear();
  }
});

it('최신 본인 조회가 저장된 사용자와 다르면 오래된 인증만 무효화한다', async () => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-b');
  useAuthStore.setState({ authStatus: 'authenticated', isLoggedIn: true, user: {
    id: 'a', email: 'a@example.com', nickname: 'a', avatar: '',
  } });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({
    ...success(config), ...userResponse('b'),
  }));
  try {
    await expect(api.get('/auth/me', { guardFreshAuth: true, adapter }))
      .rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(useAuthStore.getState().user).toBeNull();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    const stored = JSON.parse(localStorage.getItem('auth-storage') ?? 'null');
    expect(stored?.state?.user ?? null).toBeNull();

    useAuthStore.getState().login({ id: 'b', email: 'b@example.com', nickname: 'b', avatar: '' });
    const a = diaryDraftKey('a', '2026-01-01');
    const b = diaryDraftKey('b', '2026-01-01');
    localStorage.setItem(a, 'draft-a');
    localStorage.setItem(b, 'draft-b');
    vi.spyOn(api, 'post').mockResolvedValueOnce({});
    vi.stubGlobal('window', { localStorage, location: { href: '' }, dispatchEvent: vi.fn() });
    await logout();
    expect(localStorage.getItem(a)).toBe('draft-a');
    expect(localStorage.getItem(b)).toBe('draft-b');
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    localStorage.clear();
  }
});

describe('로그아웃 중 요청 경합', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    localStorage.clear();
  });

  const startAccount = (id: string) => {
    writeAuthSession(newAuthSession(`token-${id}`));
    useAuthStore.getState().login({ id, email: `${id}@example.com`, nickname: id, avatar: '' });
  };

  it.each(['verification', 'retry'] as const)('%s 대기 중 로그아웃하면 등록을 보내지 않는다', async phase => {
    localStorage.clear();
    startAccount('a');
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    let finishMe!: (value: unknown) => void;
    let finishPost!: () => void;
    let finishLogout!: (value: unknown) => void;
    const me = vi.spyOn(axios, 'get').mockImplementation(() =>
      phase === 'verification' ? new Promise(resolve => { finishMe = resolve; }) : Promise.resolve(userResponse('a')));
    const diaryAdapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      if (phase === 'retry') {
        await new Promise<void>(resolve => { finishPost = resolve; });
        throw { config, response: { status: 401 } };
      }
      return success(config);
    });
    const originalAdapter = api.defaults.adapter;
    const logoutAdapter = vi.fn((config: InternalAxiosRequestConfig) =>
      new Promise(resolve => { finishLogout = () => resolve({ ...success(config), status: 200 }); }));
    api.defaults.adapter = logoutAdapter as unknown as AxiosAdapter;
    const refresh = vi.spyOn(axios, 'post');
    try {
      const writing = api.post('/diary', {}, { expectedUserId: 'a', adapter: diaryAdapter });
      await vi.waitFor(() => expect(phase === 'verification' ? me : diaryAdapter).toHaveBeenCalledTimes(1));
      const leaving = logout();
      await vi.waitFor(() => expect(logoutAdapter).toHaveBeenCalledTimes(1));
      expect(localStorage.getItem('auth-storage')).toBeNull();
      if (phase === 'verification') finishMe(userResponse('a'));
      else finishPost();
      await expect(writing).rejects.toMatchObject({ code: 'ERR_CANCELED' });
      expect(diaryAdapter).toHaveBeenCalledTimes(phase === 'verification' ? 0 : 1);
      expect(refresh).not.toHaveBeenCalled();
      finishLogout({});
      await leaving;
    } finally {
      api.defaults.adapter = originalAdapter;
    }
  });

  it.each([401, 403])('새 로그인 뒤 이전 로그아웃의 %s 응답은 새 세션에 영향을 주지 않는다', async status => {
    localStorage.clear();
    startAccount('a');
    vi.stubGlobal('window', { localStorage, location: { href: '' }, dispatchEvent: vi.fn() });
    let finish!: () => void;
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      await new Promise<void>(resolve => { finish = resolve; });
      throw { config, response: { status } };
    });
    const originalAdapter = api.defaults.adapter;
    api.defaults.adapter = adapter;
    const refresh = vi.spyOn(axios, 'post');
    try {
      const leaving = logout();
      await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
      startAccount('b');
      finish();
      await leaving;
      expect(refresh).not.toHaveBeenCalled();
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('token-b');
      expect(useAuthStore.getState().user?.id).toBe('b');
    } finally {
      api.defaults.adapter = originalAdapter;
    }
  });
});

it('이미 전송한 등록의 201은 로그아웃 후에도 전달한다', async () => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
  vi.spyOn(axios, 'get').mockResolvedValue(userResponse('a'));
  let finish!: () => void;
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    await new Promise<void>(resolve => { finish = resolve; });
    return success(config);
  });
  try {
    const request = api.post('/diary', {}, { expectedUserId: 'a', adapter });
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    localStorage.removeItem('auth-storage');
    localStorage.removeItem(AUTH_TOKEN_KEY);
    finish();
    await expect(request).resolves.toMatchObject({ status: 201 });
  } finally {
    vi.restoreAllMocks();
    localStorage.clear();
  }
});

it('로그아웃 뒤 도착한 본인 확인 401은 재발급하지 않는다', async () => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
  let fail!: (error: unknown) => void;
  const me = vi.spyOn(axios, 'get').mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  const refresh = vi.spyOn(axios, 'post');
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => success(config));
  try {
    const request = api.post('/diary', {}, { expectedUserId: 'a', adapter });
    await vi.waitFor(() => expect(me).toHaveBeenCalledTimes(1));
    localStorage.removeItem('auth-storage');
    fail({ response: { status: 401 } });
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(refresh).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    localStorage.clear();
  }
});
