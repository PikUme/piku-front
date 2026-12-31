import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import FCMInitializer from '../FCMInitializer';
import useAuthStore from '@/components/store/authStore';
import { newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import { requestPermissionAndGetToken } from '@/lib/utils/fcm';
import { registerFCMToken } from '@/lib/api/user';

vi.mock('@/lib/utils/fcm', () => ({ requestPermissionAndGetToken: vi.fn() }));
vi.mock('@/lib/api/user', () => ({ registerFCMToken: vi.fn() }));

afterEach(() => { cleanup(); vi.resetAllMocks(); localStorage.clear(); });

it('권한 대기 중 계정이 바뀌면 이전 계정의 FCM 등록을 보내지 않는다', async () => {
  localStorage.clear();
  localStorage.setItem('deviceId', 'device');
  const a = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  const b = { id: 'b', email: 'b@example.test', nickname: 'b', avatar: '' };
  writeAuthSession(newAuthSession('access-a', 'a'));
  useAuthStore.getState().login(a);
  let finish!: (token: string) => void;
  vi.mocked(requestPermissionAndGetToken)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce('fcm-b');
  render(<FCMInitializer />);
  await act(async () => {
    writeAuthSession(newAuthSession('access-b', 'b'));
    useAuthStore.getState().login(b);
  });
  await waitFor(() => expect(registerFCMToken).toHaveBeenCalledTimes(1));
  await act(async () => { finish('fcm-a'); });
  expect(registerFCMToken).toHaveBeenCalledTimes(1);
  expect(registerFCMToken).toHaveBeenCalledWith('b', 'fcm-b', 'device', expect.objectContaining({ id: expect.any(String) }));
});

it('권한 대기 중 기기 ID가 바뀌면 이전 등록을 보내지 않는다', async () => {
  localStorage.clear();
  localStorage.setItem('deviceId', 'device-a');
  writeAuthSession(newAuthSession('access-a', 'a'));
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  let finish!: (token: string) => void;
  vi.mocked(requestPermissionAndGetToken).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<FCMInitializer />);
  localStorage.setItem('deviceId', 'device-b');
  await act(async () => { finish('fcm-a'); });
  expect(registerFCMToken).not.toHaveBeenCalled();
});

it('권한 대기 중 같은 계정으로 재로그인하면 새 세션만 등록한다', async () => {
  localStorage.setItem('deviceId', 'device');
  const user = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  writeAuthSession(newAuthSession('access-a', 'a'));
  useAuthStore.getState().login(user);
  let finish!: (token: string) => void;
  vi.mocked(requestPermissionAndGetToken)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce('fcm-new');
  render(<FCMInitializer />);
  const nextSession = newAuthSession('access-new', 'a');
  await act(async () => {
    writeAuthSession(nextSession);
    useAuthStore.getState().login(user);
  });
  await waitFor(() => expect(registerFCMToken).toHaveBeenCalledTimes(1));
  await act(async () => { finish('fcm-old'); });
  expect(registerFCMToken).toHaveBeenCalledTimes(1);
  expect(registerFCMToken).toHaveBeenCalledWith('a', 'fcm-new', 'device', nextSession);
});

it('같은 세션의 액세스 토큰 갱신은 FCM을 다시 등록하지 않는다', async () => {
  localStorage.setItem('deviceId', 'device');
  const user = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
  const session = newAuthSession('access-a', 'a');
  writeAuthSession(session);
  useAuthStore.getState().login(user);
  vi.mocked(requestPermissionAndGetToken).mockResolvedValue('fcm-a');
  render(<FCMInitializer />);
  await waitFor(() => expect(registerFCMToken).toHaveBeenCalledTimes(1));
  await act(async () => {
    writeAuthSession({ ...session, revision: 1, token: 'access-refreshed' });
    useAuthStore.getState().login(user);
  });
  expect(requestPermissionAndGetToken).toHaveBeenCalledTimes(1);
  expect(registerFCMToken).toHaveBeenCalledTimes(1);
});
