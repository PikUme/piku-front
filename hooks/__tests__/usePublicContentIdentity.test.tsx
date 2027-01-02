import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import useAuthStore from '@/components/store/authStore';
import { newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import { usePublicContentIdentity } from '../usePublicContentIdentity';

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
  localStorage.clear();
});

it('미확인 로그인은 제한 시간 뒤 익명으로 열고 인증 완료 시 다시 전환한다', () => {
  vi.useFakeTimers();
  writeAuthSession(newAuthSession('token-a', 'a'));
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  const { result } = renderHook(() => usePublicContentIdentity());
  expect(result.current).toBeNull();
  act(() => { vi.advanceTimersByTime(10000); });
  expect(result.current).toBe('anonymous-fallback');
  act(() => {
    useAuthStore.setState({ authStatus: 'authenticated', isLoggedIn: true,
      user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } });
  });
  expect(result.current).toBe('user:a');
});

it('자격 없는 게스트는 확인 대기 없이 공개 화면을 연다', () => {
  localStorage.clear();
  useAuthStore.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
  const { result } = renderHook(() => usePublicContentIdentity());
  expect(result.current).toBe('anonymous');
});
