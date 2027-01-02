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
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(location.href).toBe('');
  });

  it.each([500, 502, 503, 504])('서버 %s 이후 대기 요청과 복구 타이머는 구 쿠키를 재전송하지 않는다', async status => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue({ response: { status } });
    const snapshot = getAuthSession();
    const attempts = await Promise.allSettled([
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
      withAuthCookieLock(() => refreshAccessTokenWhileLocked(snapshot)),
    ]);
    expect(attempts.map(a => a.status)).toEqual(['rejected', 'rejected']);
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(post).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    try {
      const timer = new Promise<void>(resolve => {
        setTimeout(() => { void refreshAccessToken(snapshot).catch(() => {}).finally(resolve); }, 5000);
      });
      await vi.advanceTimersByTimeAsync(5000);
      await timer;
    } finally {
      vi.useRealTimers();
    }
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(post).toHaveBeenCalledTimes(1);
    const location = { href: '' };
    vi.stubGlobal('window', { localStorage, location, dispatchEvent: vi.fn() });
    const adapter = vi.fn(async config => { throw { config, response: { status: 401 } }; });
    await expect(api.get('/auth/me', { adapter })).rejects.toThrow();
    expect(adapter).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
    expect(location.href).toBe('');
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
