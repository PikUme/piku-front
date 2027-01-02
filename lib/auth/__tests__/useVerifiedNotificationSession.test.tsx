import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { newAuthSession, writeAuthSession } from '../sessionCoordinator';
import { useVerifiedNotificationSession } from '../useVerifiedNotificationSession';

const verify = vi.hoisted(() => vi.fn());
vi.mock('../sessionLedger', () => ({ verifyNotificationSession: verify }));
afterEach(() => { vi.resetAllMocks(); localStorage.clear(); });

it('복귀 시 확인이 지연되거나 원장이 달라지면 이전 목록과 배지를 표시하지 않는다', async () => {
  const a = newAuthSession('token-a', 'a');
  writeAuthSession(a);
  verify.mockResolvedValueOnce(a);
  const { result } = renderHook(() => useVerifiedNotificationSession('a'));
  await waitFor(() => expect(result.current.credentialVerified).toBe(true));
  let reject!: (error: Error) => void;
  verify.mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(result.current.identityVerified).toBe(false);
  act(() => { window.dispatchEvent(new Event('pageshow')); });
  expect(result.current.identityVerified).toBe(false);
  await act(async () => { reject(new Error('ledger changed')); });
  expect(result.current.identityVerified).toBe(false);
});

it('일반 탭 숨김은 연결을 유지하고 복귀 시에는 확인 전까지 표시하지 않는다', async () => {
  const a = newAuthSession('token-a', 'a');
  writeAuthSession(a);
  verify.mockResolvedValueOnce(a);
  const { result } = renderHook(() => useVerifiedNotificationSession('a'));
  await waitFor(() => expect(result.current.credentialVerified).toBe(true));
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.credentialVerified).toBe(true);
  let finish!: (value: typeof a) => void;
  verify.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  visibility.mockReturnValue('visible');
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(result.current.identityVerified).toBe(false);
  await act(async () => { finish(a); });
  await waitFor(() => expect(result.current.credentialVerified).toBe(true));
  visibility.mockRestore();
});

it('같은 로그인 갱신은 새 자격 검증 뒤 복원한다', async () => {
  const a = newAuthSession('token-a', 'a');
  writeAuthSession(a);
  verify.mockResolvedValueOnce(a);
  const { result } = renderHook(() => useVerifiedNotificationSession('a'));
  await waitFor(() => expect(result.current.credentialVerified).toBe(true));
  const refreshing = { ...a, uncertain: true };
  act(() => writeAuthSession(refreshing));
  expect(result.current.identityVerified).toBe(true);
  expect(result.current.credentialVerified).toBe(false);
  const next = { ...a, revision: 1, token: 'token-new' };
  verify.mockResolvedValueOnce(next);
  act(() => writeAuthSession(next));
  await waitFor(() => expect(result.current.credentialVerified).toBe(true));
});
