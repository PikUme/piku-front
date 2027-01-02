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
import { updateUserProfile } from '../user';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

beforeEach(() => {
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a', 'a'));
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('이전 폼이 저장된 새 세션으로 요청을 보내지 않는다', async () => {
  const session = getAuthSession();
  const adapter = vi.fn();
  writeAuthSession(newAuthSession('access-b', 'b'));
  const patch = vi.spyOn(api, 'patch');
  await expect(updateUserProfile({ newNickname: '새 이름' }, { userId: 'a', session }))
    .rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(patch).not.toHaveBeenCalled();
  expect(adapter).not.toHaveBeenCalled();
});

it('전송 직전 세션이 바뀌면 인터셉터가 새 계정에 요청을 보내지 않는다', async () => {
  const session = getAuthSession();
  const adapter = vi.fn();
  const original = api.patch.bind(api);
  const patch = vi.spyOn(api, 'patch').mockImplementation((url, data, config) =>
    original(url, data, { ...config, adapter }));
  const request = updateUserProfile({ newNickname: '새 이름' }, { userId: 'a', session });
  writeAuthSession(newAuthSession('access-b', 'b'));
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(adapter).not.toHaveBeenCalled();
});

it('이미 보낸 프로필 저장 응답은 계정 변경 뒤 전달하지 않는다', async () => {
  const session = getAuthSession();
  let finish!: () => void;
  const original = api.patch.bind(api);
  const adapter = vi.fn(async config => {
    await new Promise<void>(resolve => { finish = resolve; });
    return { config, status: 200, statusText: 'OK', headers: {}, data: { success: true } };
  });
  vi.spyOn(api, 'patch').mockImplementation((url, data, config) => original(url, data, { ...config, adapter }));
  const request = updateUserProfile({ newNickname: '새 이름' }, { userId: 'a', session });
  await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  writeAuthSession(newAuthSession('access-b', 'b'));
  finish();
  await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' });
});
