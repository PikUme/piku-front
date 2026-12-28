import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '@/lib/api/api';
import { getAuthSession, newAuthSession, withAuthCookieLock, writeAuthSession } from '../sessionCoordinator';
import { refreshAccessToken, refreshAccessTokenWhileLocked } from '../tokenManager';

vi.mock('@/components/store/authStore', () => ({
  default: { getState: () => ({ logout: vi.fn(), user: null }) },
}));

beforeEach(() => {
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a'));
  localStorage.setItem('deviceId', 'device-a');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('인증 세션 교체', () => {
  it('서로 다른 탭의 갱신은 같은 세대에서 쿠키를 한 번만 소비한다', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer access-a' } });
    const snapshot = getAuthSession();
    const results = await Promise.all([
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
    ]);
    expect(results).toEqual(['access-a', 'access-a']);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][2]).toMatchObject({ withCredentials: true, headers: { 'Device-Id': 'device-a' } });
    expect(getAuthSession().revision).toBe(snapshot.revision + 1);
  });

  it('응답 유실 후 대기 중인 요청과 다음 인증 거절은 구 쿠키를 다시 보내지 않는다', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('network'));
    const snapshot = getAuthSession();
    const attempts = await Promise.allSettled([
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
    ]);
    expect(attempts.map(a => a.status)).toEqual(['rejected', 'rejected']);
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(post).toHaveBeenCalledTimes(1);
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    await expect(refreshAccessToken()).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAuthSession().token).toBeNull();
    expect(location.href).toBe('/login');
  });

  it('명시적 503은 세션을 유지하고 새 요청에서 다시 시도할 수 있다', async () => {
    const post = vi.spyOn(axios, 'post')
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ headers: { authorization: 'Bearer access-b' } });
    await expect(refreshAccessToken()).rejects.toMatchObject({ response: { status: 503 } });
    expect(getAuthSession().token).toBe('access-a');
    await expect(refreshAccessToken()).resolves.toBe('access-b');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([502, 504])('게이트웨이 %s 이후 대기 요청과 새 요청은 구 쿠키를 재전송하지 않는다', async status => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue({ response: { status } });
    const snapshot = getAuthSession();
    const attempts = await Promise.allSettled([
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
    ]);
    expect(attempts.map(a => a.status)).toEqual(['rejected', 'rejected']);
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(post).toHaveBeenCalledTimes(1);
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    await expect(refreshAccessToken()).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAuthSession().token).toBeNull();
    expect(location.href).toBe('/login');
  });

  it('지연된 401은 같은 토큰 문자열의 새 세대를 한 번만 사용한다', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer access-a' } });
    let finish!: () => void;
    const adapter = vi.fn(async config => {
      if (adapter.mock.calls.length === 1) {
        await new Promise<void>(resolve => { finish = resolve; });
        throw { config, response: { status: 401 } };
      }
      return { config, status: 200, statusText: 'OK', data: {}, headers: {} };
    });
    const request = api.get('/test', { adapter });
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    await refreshAccessToken();
    finish();
    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('이전 계정 요청의 지연된 401은 새 로그인으로 재시도하지 않는다', async () => {
    const post = vi.spyOn(axios, 'post');
    let finish!: () => void;
    const adapter = vi.fn(async config => {
      await new Promise<void>(resolve => { finish = resolve; });
      throw { config, response: { status: 401 } };
    });
    const request = api.get('/test', { adapter });
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    writeAuthSession(newAuthSession('access-b'));
    finish();
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(getAuthSession().token).toBe('access-b');
  });
});
