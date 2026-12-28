import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import api from '../api';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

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
