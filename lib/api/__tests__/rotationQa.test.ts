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

it('지연 401은 이후 같은 토큰 갱신과 별도 503 뒤에도 최신 세대를 재사용한다', async () => {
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
  await expect(request).resolves.toMatchObject({ status: 200 });
  expect(adapter).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(2);
});
