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
import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import { refreshAccessToken } from '../tokenManager';

vi.mock('axios', () => ({
  default: {
    post: vi.fn(),
  },
}));

const mockPost = vi.mocked(axios.post);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('tokenManager refreshAccessToken', () => {
  it('네트워크 오류로 재발급 요청이 실패하면 기존 토큰을 유지한다', async () => {
    const networkError = new Error('Network Error');
    localStorage.setItem(AUTH_TOKEN_KEY, 'existing-access-token');
    mockPost.mockRejectedValueOnce(networkError);

    await expect(refreshAccessToken()).rejects.toBe(networkError);

    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('existing-access-token');
  });

  it('서버 일시 장애로 재발급 요청이 실패하면 기존 토큰을 유지한다', async () => {
    const serverError = { response: { status: 503 } };
    localStorage.setItem(AUTH_TOKEN_KEY, 'existing-access-token');
    mockPost.mockRejectedValueOnce(serverError);

    await expect(refreshAccessToken()).rejects.toBe(serverError);

    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('existing-access-token');
  });
});

it('재발급 중 계정이 바뀌면 새 토큰을 덮어쓰지 않는다', async () => {
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  let resolveRefresh!: (value: unknown) => void;
  mockPost.mockReturnValueOnce(new Promise(resolve => { resolveRefresh = resolve; }));
  const refreshing = refreshAccessToken();
  await vi.waitFor(() => expect(mockPost).toHaveBeenCalled());
  const { writeAuthSession, newAuthSession } = await import('../sessionCoordinator');
  writeAuthSession(newAuthSession('token-b'));
  resolveRefresh({ headers: { authorization: 'Bearer token-a2' } });
  await expect(refreshing).rejects.toThrow('인증 계정');
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('token-b');
});
