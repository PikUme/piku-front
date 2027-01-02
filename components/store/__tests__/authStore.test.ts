vi.mock('@/lib/auth/sessionLedger', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth/sessionLedger')>(),
  verifyNotificationSession: vi.fn(async session => session),
  recordVerifiedSession: vi.fn(async session => session),
}));
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act } from '@testing-library/react';
import useAuthStore from '../authStore';
import { AUTH_TOKEN_KEY } from '@/lib/constants';

const { getCurrentUserMock } = vi.hoisted(() => ({
  getCurrentUserMock: vi.fn(),
}));

vi.mock('@/lib/api/auth', () => ({
  getCurrentUser: getCurrentUserMock,
}));

describe('authStore login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    act(() => {
      useAuthStore.setState({
        authStatus: 'checking',
        isLoggedIn: false,
        user: null,
      });
    });
  });

  it('AuthStatus 타입으로 인증 확인 상태를 관리한다', () => {
    const status = useAuthStore.getState().authStatus;

    expect(status).toBe('checking');
  });

  it('토큰과 유저가 있으면 authenticated 상태로 확정한다', async () => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'access-token');

    await act(async () => {
      useAuthStore.setState({
        user: {
          id: 'u1',
          email: 'test@test.com',
          nickname: 'test',
          avatar: 'http://example.com/img.png',
        },
      });
      await useAuthStore.getState().checkAuth();
    });

    expect(useAuthStore.getState().authStatus).toBe('authenticated');
    expect(useAuthStore.getState().isLoggedIn).toBe(true);
  });

  it('저장된 avatar와 avatarUrl이 다르면 인증 복원 시 avatar 기준으로 맞춘다', async () => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'access-token');

    await act(async () => {
      useAuthStore.setState({
        user: {
          id: 'u1',
          email: 'test@test.com',
          nickname: 'test',
          avatar: 'characters/fixed/base_image_2.webp',
          avatarUrl: 'characters/fixed/base_image_1.webp',
        },
      });
      await useAuthStore.getState().checkAuth();
    });

    const user = useAuthStore.getState().user;
    expect(user?.avatar).toContain('characters/fixed/base_image_2.webp');
    expect(user?.avatarUrl).toBe(user?.avatar);
  });

  it('토큰이 없으면 anonymous 상태로 확정한다', async () => {
    await act(async () => {
      await useAuthStore.getState().checkAuth();
    });

    expect(useAuthStore.getState().authStatus).toBe('anonymous');
    expect(useAuthStore.getState().isLoggedIn).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('기존 로그인 복구 중 갱신 결과가 불명이면 자격을 보존하고 로그인 화면으로 수렴한다', async () => {
    const { newAuthSession, writeAuthSession, getAuthSession } = await import('@/lib/auth/sessionCoordinator');
    writeAuthSession(newAuthSession('access-a', 'a'));
    getCurrentUserMock.mockImplementationOnce(async () => {
      writeAuthSession({ ...getAuthSession(), uncertain: true, failureId: 'failed' });
      throw { response: { status: 503 } };
    });
    vi.useFakeTimers();
    try {
      await act(async () => { await useAuthStore.getState().checkAuth(); });
      expect(useAuthStore.getState().authStatus).toBe('anonymous');
      expect(getAuthSession()).toMatchObject({ token: 'access-a', uncertain: true });
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(getCurrentUserMock).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('토큰은 있지만 유저가 없으면 현재 사용자 API로 인증 상태를 복구한다', async () => {
    localStorage.setItem(AUTH_TOKEN_KEY, 'access-token');
    getCurrentUserMock.mockResolvedValue({
      id: 'u1',
      email: 'test@test.com',
      nickname: 'test',
      avatar: 'characters/fixed/img.png',
    });

    await act(async () => {
      await useAuthStore.getState().checkAuth();
    });

    const user = useAuthStore.getState().user;
    expect(getCurrentUserMock).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().authStatus).toBe('authenticated');
    expect(useAuthStore.getState().isLoggedIn).toBe(true);
    expect(user?.id).toBe('u1');
    expect(user?.avatar).toContain('characters/fixed/img.png');
  });

  it('avatar 필드가 있으면 서버 주소를 붙이지 않고 그대로 사용한다', () => {
    act(() => {
      useAuthStore.getState().login({
        id: 'u1',
        email: 'test@test.com',
        nickname: 'test',
        avatar: 'characters/fixed/img.png',
      });
    });

    const user = useAuthStore.getState().user;
    expect(useAuthStore.getState().authStatus).toBe('authenticated');
    expect(user?.avatar).toBe('characters/fixed/img.png');
  });

  it('avatarUrl 필드만 있으면 fallback으로 사용한다', () => {
    act(() => {
      useAuthStore.getState().login({
        id: 'u1',
        email: 'test@test.com',
        nickname: 'test',
        avatar: '',
        avatarUrl: 'characters/fixed/img.png',
      });
    });

    const user = useAuthStore.getState().user;
    expect(user?.avatar).toContain('characters/fixed/img.png');
    expect(user?.avatarUrl).toBe(user?.avatar);
  });

  it('새 avatar로 로그인하면 이전 avatarUrl도 같은 값으로 갱신한다', () => {
    act(() => {
      useAuthStore.getState().login({
        id: 'u1',
        email: 'test@test.com',
        nickname: 'test',
        avatar: 'characters/fixed/base_image_2.webp',
        avatarUrl: 'characters/fixed/base_image_1.webp',
      });
    });

    const user = useAuthStore.getState().user;
    expect(user?.avatar).toContain('characters/fixed/base_image_2.webp');
    expect(user?.avatarUrl).toBe(user?.avatar);
  });

  it('avatar가 이미 http URL이면 그대로 사용한다', () => {
    act(() => {
      useAuthStore.getState().login({
        id: 'u1',
        email: 'test@test.com',
        nickname: 'test',
        avatar: 'http://example.com/img.png',
      });
    });

    const user = useAuthStore.getState().user;
    expect(user?.avatar).toBe('http://example.com/img.png');
  });
});

it('다른 탭의 로그아웃 저장값 삭제는 이전 사용자를 복구하지 않는다', async () => {
  const { getAuthSession, newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  writeAuthSession(newAuthSession('access-a'));
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  writeAuthSession({ ...getAuthSession(), loggingOut: true });
  localStorage.removeItem('auth-storage');
  window.dispatchEvent(new StorageEvent('storage', { key: 'auth-storage', newValue: null }));
  await useAuthStore.getState().checkAuth();
  expect(useAuthStore.getState().user).toBeNull();
  expect(useAuthStore.getState().isLoggedIn).toBe(false);
  expect(JSON.parse(localStorage.getItem('auth-storage') ?? '{}').state?.isLoggedIn).not.toBe(true);
  localStorage.clear();
});

it('사용자 캐시 저장이 실패해도 세션 전환을 복구하고 삭제 이벤트를 다시 저장하지 않는다', async () => {
  const { newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  const a = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  const b = { id: 'b', email: 'b@example.test', nickname: 'long b', avatar: '' };
  localStorage.clear();
  writeAuthSession(newAuthSession('token-a', 'a'));
  useAuthStore.getState().login(a);
  const previous = localStorage.getItem('piku-auth-session-v1');
  localStorage.removeItem('auth-storage');
  writeAuthSession(newAuthSession('token-b', 'b'));
  getCurrentUserMock.mockResolvedValue(b);
  const original = Storage.prototype.setItem;
  const writes: string[] = [];
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'auth-storage') {
      writes.push(value);
      throw new DOMException('full', 'QuotaExceededError');
    }
    return original.call(this, key, value);
  });
  try {
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'piku-auth-session-v1', oldValue: previous, newValue: localStorage.getItem('piku-auth-session-v1'),
    }));
    await act(async () => { await useAuthStore.getState().checkAuth(); });
    expect(useAuthStore.getState().user?.id).toBe('b');
    window.dispatchEvent(new StorageEvent('storage', { key: 'auth-storage', newValue: null }));
    expect(useAuthStore.getState().user?.id).toBe('b');
    expect(writes.every(value => !value.includes('"isLoggedIn":false'))).toBe(true);
    expect(localStorage.getItem('auth-storage')).toBeNull();
  } finally { storage.mockRestore(); localStorage.clear(); }
});


it('로그아웃과 계정 전환은 알림 수를 지우고 같은 계정 갱신은 유지한다', async () => {
  const { default: notifications } = await import('../notificationStore');
  const { newAuthSession, getAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  const a = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  const b = { id: 'b', email: 'b@example.test', nickname: 'b', avatar: '' };
  localStorage.clear();
  writeAuthSession(newAuthSession('token-a', 'a'));
  useAuthStore.getState().login(a);
  notifications.getState().setUnreadCount(7);
  const session = getAuthSession();
  writeAuthSession({ ...session, token: 'token-a-new', revision: session.revision + 1 });
  useAuthStore.getState().login(a);
  expect(notifications.getState().unreadCount).toBe(7);
  writeAuthSession(newAuthSession('token-b', 'b'));
  useAuthStore.getState().login(b);
  expect(notifications.getState().unreadCount).toBe(0);
  notifications.getState().setUnreadCount(4);
  useAuthStore.getState().logout();
  expect(notifications.getState().unreadCount).toBe(0);
  localStorage.clear();
});

it('이전 사용자 복구 중 새 세션이 저장되면 성공 응답 뒤 현재 사용자를 다시 확인한다', async () => {
  const { newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  const b = { id: 'b', email: 'b@example.test', nickname: 'b', avatar: '' };
  localStorage.clear();
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  writeAuthSession(newAuthSession('token-a', 'a'));
  let finish!: (user: typeof b) => void;
  getCurrentUserMock.mockReset()
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(b);
  const old = useAuthStore.getState().checkAuth();
  await vi.waitFor(() => expect(getCurrentUserMock).toHaveBeenCalledTimes(1));
  const previous = localStorage.getItem('piku-auth-session-v1');
  writeAuthSession(newAuthSession('token-b', 'b'));
  localStorage.removeItem('auth-storage');
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'piku-auth-session-v1', oldValue: previous, newValue: localStorage.getItem('piku-auth-session-v1'),
  }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'auth-storage', newValue: null }));
  const latest = useAuthStore.getState().checkAuth();
  finish(b);
  await old;
  await latest;
  await vi.waitFor(() => expect(useAuthStore.getState().user?.id).toBe('b'));
  expect(useAuthStore.getState().authStatus).toBe('authenticated');
  expect(getCurrentUserMock).toHaveBeenCalledTimes(2);
  localStorage.clear();
});
