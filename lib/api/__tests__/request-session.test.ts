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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import api from '../api';
import { createComment } from '../comment';
import { markAllNotificationsAsRead } from '../notification';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

beforeEach(() => {
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a', 'a'));
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('댓글 호출 직후 계정이 바뀌면 새 계정으로 전송하지 않는다', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const adapter = vi.fn();
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  try {
    const request = createComment({ diaryId: 1, content: '댓글' });
    writeAuthSession(newAuthSession('access-b', 'b'));
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).not.toHaveBeenCalled();
  } finally {
    api.interceptors.request.eject(interceptor);
    log.mockRestore();
  }
});

it('모두 읽음 호출 직후 같은 계정이 재로그인해도 이전 요청을 취소한다', async () => {
  const adapter = vi.fn();
  const interceptor = api.interceptors.request.use(config => { config.adapter = adapter; return config; });
  try {
    const request = markAllNotificationsAsRead();
    writeAuthSession(newAuthSession('access-a-new', 'a'));
    await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).not.toHaveBeenCalled();
  } finally {
    api.interceptors.request.eject(interceptor);
  }
});

it('같은 세션에서 갱신된 토큰은 호출 당시 요청에 사용할 수 있다', async () => {
  const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', headers: {}, data: {} }));
  const request = api.get('/relation', { adapter });
  const current = getAuthSession();
  writeAuthSession({ ...current, token: 'access-new', revision: current.revision + 1 });
  await expect(request).resolves.toMatchObject({ status: 200 });
  expect(adapter.mock.calls[0][0].headers.Authorization).toBe('Bearer access-new');
});
