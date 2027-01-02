import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import ProfileEditPageClient from '../ProfileEditPageClient';

const { router, getProfile, updateProfile, checkNickname, login, store } = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
  getProfile: vi.fn(), updateProfile: vi.fn(), checkNickname: vi.fn(), login: vi.fn(),
  store: { user: { id: 'a', email: 'a@example.test', nickname: '기존', avatar: '' } },
}));

vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/components/store/authStore', () => ({
  default: Object.assign(() => ({ ...store, login }), { getState: () => ({ ...store, login }) }),
}));
vi.mock('@/lib/api/user', () => ({
  getUserProfile: getProfile, updateUserProfile: updateProfile, checkNicknameAvailability: checkNickname,
}));
vi.mock('@/lib/api/character', () => ({ getFixedCharacters: vi.fn().mockResolvedValue([]) }));
vi.mock('@/components/auth/CharacterSelection', () => ({ default: () => null }));

const profile = (nickname: string) => ({
  id: 'a', userId: 'a', nickname, avatar: '', isOwner: true, monthlyDiaryCount: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a', 'a'));
  vi.spyOn(window, 'alert').mockImplementation(() => {});
  getProfile.mockResolvedValueOnce(profile('기존')).mockResolvedValue(profile('재로그인'));
  checkNickname.mockResolvedValue({ success: true, message: '사용 가능' });
});

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it('동일 세션 갱신은 입력을 유지하고 같은 계정 재로그인은 새 폼을 로드한다', async () => {
  let finish!: (value: unknown) => void;
  updateProfile.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ success: true, newNickname: '새 입력' });
  render(<ProfileEditPageClient />);
  const nickname = await screen.findByLabelText('닉네임');
  fireEvent.change(nickname, { target: { value: '이전 입력' } });
  act(() => {
    const current = getAuthSession();
    writeAuthSession({ ...current, token: 'access-rotated', revision: current.revision + 1 });
  });
  expect(nickname).toHaveValue('이전 입력');
  expect(getProfile).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '중복확인' }));
  await screen.findByText('사용 가능');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(updateProfile).toHaveBeenCalledTimes(1);
  act(() => { writeAuthSession(newAuthSession('access-relogin', 'a')); });
  await waitFor(() => expect(screen.getByLabelText('닉네임')).toHaveValue('재로그인'));
  await act(async () => { finish({ success: true, newNickname: '이전 입력' }); });
  expect(login).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('닉네임'), { target: { value: '새 입력' } });
  fireEvent.click(screen.getByRole('button', { name: '중복확인' }));
  await screen.findByText('사용 가능');
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
  expect(updateProfile.mock.calls[1][1].session.id).toBe(getAuthSession().id);
  expect(login).toHaveBeenCalledWith(expect.objectContaining({ nickname: '새 입력' }));
});
