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
vi.mock('@/lib/auth/useVerifiedNotificationSession', () => ({
  useVerifiedNotificationSession: (userId?: string, enabled = true) => ({
    identityVerified: !!userId && enabled,
    credentialVerified: !!userId && enabled,
  }),
}));
vi.mock('@/lib/auth/verifyBearer', () => ({
  BearerUserMismatchError: class extends Error {},
  verifyBearerUser: vi.fn(async (_token: string, id?: string) => id ?? 'a'),
}));
import { act, cleanup, render, waitFor } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import SSEInitializer from '../SSEInitializer';
import useAuthStore from '@/components/store/authStore';
import api from '@/lib/api/api';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

const { sources } = vi.hoisted(() => ({
  sources: [] as Array<{
    headers: Record<string, string>;
    onerror?: (event: { status: number }) => void;
    close: ReturnType<typeof vi.fn>;
    readyState: number;
  }>,
}));

vi.mock('event-source-polyfill', () => ({
  EventSourcePolyfill: class {
    onerror?: (event: { status: number }) => void;
    readyState = 1;
    close = vi.fn(() => { this.readyState = 2; });
    headers: Record<string, string>;
    constructor(_url: string, options: { headers: Record<string, string> }) {
      this.headers = options.headers;
      sources.push(this);
    }
  },
}));

afterEach(() => {
  cleanup();
  sources.length = 0;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('SSE와 일반 API의 동시 401은 한 번 갱신하고 새 토큰으로 연결과 요청을 복구한다', async () => {
  localStorage.clear();
  vi.stubGlobal('SharedWorker', undefined);
  writeAuthSession(newAuthSession('old-access', 'a'));
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  let finishRefresh!: () => void;
  const refresh = vi.spyOn(axios, 'post').mockImplementation(async () => {
    await new Promise<void>(resolve => { finishRefresh = resolve; });
    return { headers: { authorization: 'Bearer new-access' } };
  });
  let rejectFirst!: () => void;
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    const response = { config, status: 200, statusText: 'OK', headers: {}, data: {} };
    if (adapter.mock.calls.length === 1) {
      await new Promise<void>(resolve => { rejectFirst = resolve; });
      throw new AxiosError('Unauthorized', undefined, config, undefined, { ...response, status: 401 });
    }
    return response;
  });

  render(<SSEInitializer />);
  await act(async () => {});
  expect(sources).toHaveLength(1);
  expect(sources[0].headers.Authorization).toBe('Bearer old-access');
  const request = api.get('/relation', { adapter });
  await waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  await act(async () => sources[0].onerror?.({ status: 401 }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  rejectFirst();
  await act(async () => {
    finishRefresh();
    await request;
  });
  await waitFor(() => expect(sources).toHaveLength(2));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(sources[0].close).toHaveBeenCalled();
  expect(sources[1].headers.Authorization).toBe('Bearer new-access');
  expect(adapter).toHaveBeenCalledTimes(2);
  expect(adapter.mock.calls[1][0].headers.Authorization).toBe('Bearer new-access');
  expect(getAuthSession()).toMatchObject({ token: 'new-access', revision: 1 });
});
