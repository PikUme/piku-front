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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_TOKEN_KEY } from '@/lib/constants';
import { logout } from '../auth';
import api from '../api';
import * as drafts from '@/lib/utils/diaryDraft';
import axios from 'axios';
import { newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

vi.mock('../api', () => ({ default: { post: vi.fn() } }));
vi.mock('@/components/store/authStore', () => ({
  default: { getState: () => ({ user: { id: 'u1' }, logout: vi.fn() }) },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('명시적 로그아웃', () => {
  it('서버 요청 전에 본인 초안과 이탈 경고를 정리하고 실패해도 로그아웃한다', async () => {
    const dispatchEvent = vi.fn();
    const location = { href: '' };
    vi.stubGlobal('window', { dispatchEvent, location, localStorage });
    const own = drafts.diaryDraftKey('u1', '2026-01-01');
    const ownSecond = drafts.diaryDraftKey('u1', '2026-01-02');
    const other = drafts.diaryDraftKey('u2', '2026-01-01');
    [own, ownSecond, other].forEach(key => localStorage.setItem(key, 'draft'));
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u1' } } }));
    let atRequest: { own: string | null; second: string | null; other: string | null; eventCount: number } | undefined;
    vi.mocked(api.post).mockImplementationOnce(async () => {
      atRequest = {
        own: localStorage.getItem(own), second: localStorage.getItem(ownSecond),
        other: localStorage.getItem(other), eventCount: dispatchEvent.mock.calls.filter(call => call[0].type === 'diary-drafts-logout').length,
      };
      throw new Error('offline');
    });

    await logout();
    expect(atRequest).toEqual({ own: null, second: null, other: 'draft', eventCount: 1 });
    const draftEvent = dispatchEvent.mock.calls.find(call => call[0].type === 'diary-drafts-logout')![0];
    expect(draftEvent.detail).toEqual({ userId: 'u1' });
    expect(api.post).toHaveBeenCalledWith('/auth/logout', undefined, {
      guardFreshAuth: true, skipAuthRefresh: true, headers: { Authorization: 'Bearer token-a' },
    });
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(location.href).toBe('/login');
  });

  it('초안 삭제 오류가 로그아웃을 막지 않는다', async () => {
    const location = { href: '' };
    vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
    vi.spyOn(drafts, 'clearDiaryDraftsForUser').mockImplementationOnce(() => { throw new Error('storage'); });
    vi.mocked(api.post).mockResolvedValueOnce({});
    localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u1' } } }));
    await logout();
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
    expect(location.href).toBe('/login');
  });
});

it('메모리의 이전 계정과 저장된 세션이 다르면 저장된 계정의 초안만 삭제한다', async () => {
  const dispatchEvent = vi.fn();
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent, location, localStorage });
  const oldKey = drafts.diaryDraftKey('u1', '2026-01-01');
  const currentKey = drafts.diaryDraftKey('u2', '2026-01-01');
  const currentSecond = drafts.diaryDraftKey('u2', '2026-01-02');
  [oldKey, currentKey, currentSecond].forEach(key => localStorage.setItem(key, 'draft'));
  writeAuthSession(newAuthSession('token-b'));
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u2' } } }));
  vi.mocked(api.post).mockResolvedValueOnce({});

  await logout();
  expect(localStorage.getItem(oldKey)).toBe('draft');
  expect(localStorage.getItem(currentKey)).toBeNull();
  expect(localStorage.getItem(currentSecond)).toBeNull();
  expect(dispatchEvent.mock.calls.filter(call => call[0].type === 'diary-drafts-logout').map(call => call[0].detail.userId)).toEqual(['u2', 'u1']);
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
  expect(location.href).toBe('/login');
});

it.each([
  { token: 'token-b', stored: null },
  { token: 'token-b', stored: '{broken' },
  { token: 'token-b', stored: JSON.stringify({ state: { isLoggedIn: false, user: { id: 'u2' } } }) },
  { token: 'token-b', stored: JSON.stringify({ state: { isLoggedIn: true, user: { id: 123 } } }) },
  { token: null, stored: JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u2' } } }) },
])('세션 계정을 확인할 수 없으면 모든 초안을 보존한다', async ({ token, stored }) => {
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  const keys = ['u1', 'u2'].map(id => drafts.diaryDraftKey(id, '2026-01-01'));
  keys.forEach(key => localStorage.setItem(key, 'draft'));
  if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
  if (stored) localStorage.setItem('auth-storage', stored);
  vi.mocked(api.post).mockResolvedValueOnce({});

  await logout();
  keys.forEach(key => expect(localStorage.getItem(key)).toBe('draft'));
  expect(location.href).toBe('/login');
});

it('로그아웃 요청이 느려도 시작 즉시 다른 탭의 인증을 무효화하고 늦은 초안을 정리한다', async () => {
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  const own = drafts.diaryDraftKey('u1', '2026-01-01');
  const other = drafts.diaryDraftKey('u2', '2026-01-01');
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u1' } } }));
  localStorage.setItem(own, 'draft');
  localStorage.setItem(other, 'other');
  let finish!: (value: object) => void;
  vi.mocked(api.post).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = logout();
  await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
  expect(localStorage.getItem('auth-storage')).toBeNull();
  expect(localStorage.getItem(own)).toBeNull();
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('token-a');
  // 로그아웃 통지가 도착하기 직전에 다른 탭이 저장한 값도 정리한다.
  localStorage.setItem(own, 'late draft');
  finish({});
  await pending;
  expect(localStorage.getItem(own)).toBeNull();
  expect(localStorage.getItem(other)).toBe('other');
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
  expect(location.href).toBe('/login');
});

it('로그아웃 대기 중 새 계정으로 로그인하면 새 계정과 초안을 보존한다', async () => {
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  const a = drafts.diaryDraftKey('u1', '2026-01-01');
  const b = drafts.diaryDraftKey('u2', '2026-01-01');
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u1' } } }));
  localStorage.setItem(a, 'draft-a');
  let finish!: (value: object) => void;
  vi.mocked(api.post).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = logout();
  await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
  writeAuthSession(newAuthSession('token-b'));
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u2' } } }));
  localStorage.setItem(b, 'draft-b');
  finish({});
  await pending;
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe('token-b');
  expect(localStorage.getItem(b)).toBe('draft-b');
  expect(JSON.parse(localStorage.getItem('auth-storage')!).state.user.id).toBe('u2');
  expect(location.href).toBe('');
});

it('로그아웃 대기 중 같은 계정의 토큰이 갱신되어도 로컬 로그아웃한다', async () => {
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  localStorage.setItem(AUTH_TOKEN_KEY, 'token-a');
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'u1' } } }));
  let finish!: (value: object) => void;
  vi.mocked(api.post).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = logout();
  await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
  const { writeAuthSession, getAuthSession } = await import('@/lib/auth/sessionCoordinator');
  writeAuthSession({ ...getAuthSession(), revision: 1, token: 'token-a2' });
  finish({});
  await pending;
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
  expect(location.href).toBe('/login');
});


it('만료된 액세스 토큰은 같은 잠금에서 갱신 후 로그아웃하고 기기를 마지막에 지운다', async () => {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location: { href: '' }, localStorage });
  localStorage.setItem(AUTH_TOKEN_KEY, 'expired');
  localStorage.setItem('deviceId', 'device-a');
  const refresh = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed' } });
  vi.mocked(api.post).mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({});
  await logout();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh.mock.calls[0][2]).toMatchObject({ withCredentials: true, headers: { 'Device-Id': 'device-a' } });
  expect(api.post).toHaveBeenNthCalledWith(2, '/auth/logout', undefined, {
    guardFreshAuth: true, skipAuthRefresh: true,
    headers: { Authorization: 'Bearer renewed', 'Device-Id': 'device-a' },
  });
  expect(localStorage.getItem('deviceId')).toBeNull();
  expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBeNull();
});


it('잠금을 기다리는 동안 다른 탭이 사용자 상태를 지워도 로그아웃 소유자의 초안을 정리한다', async () => {
  const { withAuthCookieLock, getAuthSession, getLogoutOwner } = await import('@/lib/auth/sessionCoordinator');
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  writeAuthSession(newAuthSession('access-a'));
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user: { id: 'a' } } }));
  const own = drafts.diaryDraftKey('a', '2026-01-01'), other = drafts.diaryDraftKey('b', '2026-01-01');
  localStorage.setItem(own, 'own'); localStorage.setItem(other, 'other');
  let release!: () => void;
  const held = withAuthCookieLock(() => new Promise<void>(resolve => { release = resolve; }));
  await vi.waitFor(() => expect(release).toBeDefined());
  vi.mocked(api.post).mockResolvedValueOnce({});
  const leaving = logout();
  expect(getLogoutOwner(getAuthSession())).toBe('a');
  localStorage.removeItem('auth-storage');
  release();
  await held; await leaving;
  expect(localStorage.getItem(own)).toBeNull();
  expect(localStorage.getItem(other)).toBe('other');
});

it('중단된 로그아웃은 같은 세션만 잠금에서 마무리하고 새 로그인은 보존한다', async () => {
  const { getAuthSession, markSessionLoggingOut } = await import('@/lib/auth/sessionCoordinator');
  const { resumeInterruptedLogout } = await import('../auth');
  const location = { href: '' };
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), location, localStorage });
  writeAuthSession(newAuthSession('access-a'));
  const old = getAuthSession();
  markSessionLoggingOut(old, 'a');
  const own = drafts.diaryDraftKey('a', '2026-01-01');
  localStorage.setItem(own, 'own');
  vi.mocked(api.post).mockResolvedValueOnce({});
  await resumeInterruptedLogout(old);
  expect(localStorage.getItem(own)).toBeNull();
  expect(getAuthSession().token).toBeNull();
  writeAuthSession(newAuthSession('access-b'));
  await resumeInterruptedLogout(old);
  expect(getAuthSession().token).toBe('access-b');
  expect(api.post).toHaveBeenCalledTimes(1);
});
