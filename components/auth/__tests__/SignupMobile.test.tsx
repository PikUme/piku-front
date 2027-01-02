import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from './signupTestUtils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SignupClient from '../SignupClient';
import api from '@/lib/api/api';
import { login } from '@/lib/api/auth';
import { getAuthSession } from '@/lib/auth/sessionCoordinator';
import useAuthStore from '@/components/store/authStore';
import { notifyManager, onlineManager } from '@tanstack/react-query';

notifyManager.setScheduler(callback => queueMicrotask(callback));

const { media, push } = vi.hoisted(() => ({ media: { desktop: false }, push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: push }),
  usePathname: () => '/signup',
}));
vi.mock('react-responsive', () => ({ useMediaQuery: () => media.desktop }));
vi.mock('@/lib/auth/sessionLedger', () => import('./signupSessionLedgerMock'));
vi.mock('@/lib/auth/verifyBearer', () => ({
  verifyBearerUser: vi.fn(async (_token: string, id?: string) => id),
  BearerUserMismatchError: class extends Error {},
}));
vi.mock('@/lib/api/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const sent = { message: '발송', expiresAt: '2099-10-01T09:05:00', resendAvailableAt: '2099-10-01T09:01:00' };
const verified = { message: '완료', emailVerificationToken: 'proof', expiresAt: '2099-10-01T09:10:00' };
const post = vi.mocked(api.post);
let reservationExpiresAt = '2099-10-01T09:10:00';
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));

async function verify() {
  change('이메일', 'tester@example.test');
  await click('인증번호 받기');
  expect(screen.getByLabelText('인증번호')).toBeInTheDocument();
  await act(async () => change('인증번호', '123456'));
  expect(screen.getByLabelText('비밀번호')).toBeInTheDocument();
}

async function toCharacter() {
  await verify();
  change('비밀번호', 'password1!');
  await click('다음');
  change('닉네임', '테스터');
  await click('중복 확인');
  await click('다음');
  fireEvent.click(screen.getByLabelText('모두 동의'));
  await click('다음');
  await act(async () => {});
  await click('여우');
}

function popBack() {
  fireEvent(window, new PopStateEvent('popstate', { state: { pikumeSignupStep: 'character' } }));
}

describe('모바일 웹 가입', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    media.desktop = false;
    reservationExpiresAt = '2099-10-01T09:10:00';
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState({}, '', window.location.href);
    window.__pikumeSignupDocumentContext = { initialPathname: '/signup', navigationType: 'navigate', restoreAllowed: null };
    vi.mocked(api.get).mockImplementation(async url => ({
      data: url === '/characters/fixed'
        ? [{ id: 1, type: 'FIXED', displayImageUrl: '/base_image_1.webp' }]
        : ['example.test'],
    }));
    post.mockImplementation(async url => {
      if (url === '/auth/send-verification/sign-up') return { data: sent };
      if (url === '/auth/verify-code') return { data: verified };
      if (url === '/auth/signup/nickname-reservations') return { data: { nickname: '테스터', expiresAt: reservationExpiresAt } };
      return { status: 201, headers: { 'content-type': 'application/json' }, data: { message: '가입 완료' } };
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each(['버튼', 'Enter'])('PC에서 입력한 인증번호는 모바일에서 %s로 인증한다', async submit => {
    media.desktop = true;
    const view = render(<SignupClient />);
    fireEvent.change(screen.getByPlaceholderText('이메일을 입력해주세요'), { target: { value: 'tester@example.test' } });
    await click('전송');
    fireEvent.change(screen.getByPlaceholderText('인증코드를 입력하세요'), { target: { value: '123456' } });
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    await click('다음');
    const code = screen.getByLabelText('인증번호');
    expect(code).toHaveValue('123456');
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(0);
    let resolveVerify!: (value: unknown) => void;
    post.mockImplementationOnce(() => new Promise(resolve => { resolveVerify = resolve; }));
    if (submit === '버튼') fireEvent.click(screen.getByRole('button', { name: '인증하기' }));
    else fireEvent.submit(code.closest('form')!);
    fireEvent.submit(code.closest('form')!);
    expect(screen.getByRole('button', { name: /인증하기/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /재전송/ })).toBeDisabled();
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(1);
    await act(async () => resolveVerify({ data: verified }));
    expect(screen.getByLabelText('비밀번호')).toBeInTheDocument();
  });

  it('예약 만료 후 타이머 갱신 전에도 버튼과 Enter로 다음 단계에 진입하지 않는다', async () => {
    vi.useFakeTimers();
    reservationExpiresAt = new Date(Date.now() + 1500).toISOString();
    await act(async () => render(<SignupClient />));
    await verify();
    change('비밀번호', 'password1!');
    await click('다음');
    change('닉네임', '테스터');
    await click('중복 확인');
    expect(screen.getByRole('button', { name: '다음' })).toBeEnabled();
    vi.setSystemTime(Date.now() + 1600);
    await click('다음');
    fireEvent.submit(screen.getByLabelText('닉네임').closest('form')!);
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(0);
  });

  it.each(['agreements', 'character'] as const)('예약이 %s 단계에서 만료되면 닉네임 재확인을 요구한다', async stage => {
    vi.useFakeTimers();
    reservationExpiresAt = new Date(Date.now() + 2000).toISOString();
    await act(async () => render(<SignupClient />));
    await verify();
    change('비밀번호', 'password1!');
    await click('다음');
    change('닉네임', '테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    await click('중복 확인');
    await click('다음');
    if (stage === 'character') {
      fireEvent.click(screen.getByLabelText('모두 동의'));
      await click('다음');
      await act(async () => {});
      await click('여우');
    }
    await act(async () => vi.advanceTimersByTime(3000));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(0);
  });

  it('자동 인증 후 비밀번호 한 번과 약관 시트를 거쳐 가입 완료한다', async () => {
    await act(async () => render(<SignupClient />));
    await verify();
    change('비밀번호', 'password1#');
    expect(screen.getByRole('button', { name: '비밀번호 보기' })).toBeInTheDocument();
    await click('비밀번호 보기');
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('type', 'text');
    await click('다음');
    change('닉네임', '테스터');
    await click('중복 확인');
    await click('다음');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await click('이용약관 보기');
    await click('동의');
    fireEvent.click(screen.getByLabelText('개인정보 처리방침 동의'));
    await click('다음');
    await act(async () => {});
    await click('여우');
    await click('가입하기');
    expect(screen.getByRole('heading', { name: '가입이 완료됐어요' })).toBeInTheDocument();
    expect(screen.queryByText(/테스터님/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '로그인하기' })).not.toBeInTheDocument();
    expect(screen.getByText('다시 로그인해 주세요')).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/auth/signup', {
      email: 'tester@example.test', password: 'password1#', nickname: '테스터',
      fixedCharacterId: 1, emailVerificationToken: 'proof', agreements: { terms: true, privacy: true },
    }, { headers: { 'Cache-Control': 'no-store', 'Device-Id': expect.any(String) }, skipAuthRefresh: true });
    expect(window.sessionStorage.getItem('pikume:signup-email-verification:v1')).toBeNull();
  });

  it('발송된 주소로 돌아오면 재발송 없이 인증번호 입력을 재개한다', async () => {
    await act(async () => render(<SignupClient />));
    change('이메일', 'tester@example.test');
    await click('인증번호 받기');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '이메일 수정' })));
    await click('다음');
    expect(screen.getByLabelText('인증번호')).toBeInTheDocument();
    expect(post.mock.calls.filter(([url]) => url === '/auth/send-verification/sign-up')).toHaveLength(1);
  });

  it('인증 후 데스크톱 전환 시 비밀번호 확인을 요구한다', async () => {
    const view = render(<SignupClient />);
    await verify();
    change('비밀번호', 'password1!');
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByPlaceholderText('비밀번호를 다시 입력해주세요')).toHaveValue('');
    expect(screen.getByPlaceholderText('비밀번호를 입력해주세요')).toHaveValue('password1!');
  });

  it('검증 응답을 기다리며 주소를 바꾸면 이전 응답을 무시한다', async () => {
    let resolveVerify!: (value: unknown) => void;
    await act(async () => render(<SignupClient />));
    change('이메일', 'tester@example.test');
    await click('인증번호 받기');
    post.mockImplementationOnce(() => new Promise(resolve => { resolveVerify = resolve; }));
    fireEvent.change(screen.getByLabelText('인증번호'), { target: { value: '123456' } });
    await click('이메일 수정');
    change('이메일', 'other@example.test');
    await click('인증번호 받기');
    await act(async () => resolveVerify({ data: verified }));
    expect(screen.getByLabelText('인증번호')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('pikume:signup-email-verification:v1')).toBeNull();
    expect(post).toHaveBeenCalledWith('/auth/send-verification/sign-up', { email: 'other@example.test' }, { headers: { 'Cache-Control': 'no-store' } });
  });

  it('전송 전 이메일 입력은 화면 너비 변경 후에도 보존한다', async () => {
    const view = render(<SignupClient />);
    change('이메일', 'draft@example.test');
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByPlaceholderText('이메일을 입력해주세요')).toHaveValue('draft@example.test');
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByLabelText('이메일')).toHaveValue('draft@example.test');
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['이메일', '비밀번호', '닉네임'])('%s 편집 취소는 이전 답과 값을 복원한다', async label => {
    await act(async () => render(<SignupClient />));
    await toCharacter();
    await click(`${label} 수정`);
    change(label, label === '이메일' ? 'other@example.test' : label === '비밀번호' ? 'invalid' : '새이름');
    await act(async () => popBack());
    expect(screen.getByRole('heading', { name: '캐릭터를 선택해 주세요' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `${label} 수정` })).toBeInTheDocument();
    await click('가입하기');
    expect(post).toHaveBeenCalledWith('/auth/signup', {
      email: 'tester@example.test', password: 'password1!', nickname: '테스터',
      fixedCharacterId: 1, emailVerificationToken: 'proof', agreements: { terms: true, privacy: true },
    }, { headers: { 'Cache-Control': 'no-store', 'Device-Id': expect.any(String) }, skipAuthRefresh: true });
  });

  it.each(['agreements', 'nickname'] as const)('이전 단계의 %s 답이 비면 이메일 다음에 해당 단계로 돌아간다', async missing => {
    await act(async () => render(<SignupClient />));
    await toCharacter();
    const popTo = (step: string) => fireEvent(window, new PopStateEvent('popstate', { state: { pikumeSignupStep: step } }));
    await act(async () => popTo('agreements'));
    if (missing === 'agreements') fireEvent.click(screen.getByLabelText('모두 동의'));
    await act(async () => popTo('nickname'));
    if (missing === 'nickname') change('닉네임', '');
    await act(async () => popTo('password'));
    await act(async () => popTo('email'));
    if (missing === 'agreements') expect(screen.queryByRole('button', { name: '약관 동의 수정' })).not.toBeInTheDocument();
    if (missing === 'nickname') expect(screen.queryByRole('button', { name: '닉네임 수정' })).not.toBeInTheDocument();
    await click('다음');
    if (missing === 'agreements') {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    } else {
      expect(screen.getByLabelText('닉네임')).toHaveValue('');
      expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    }
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(0);
  });

  it.each([
    ['/feed', false], ['/login', false], ['/feed', true], ['/login', true],
  ] as const)('완료한 %s 가입 화면을 뒤로 재마운트하면 목적지로 복귀한다 (흐름 표시만 %s)', async (destination, markerOnly) => {
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
    const first = render(<SignupClient />);
    await toCharacter();
    post.mockResolvedValueOnce({
      status: 201, headers: { 'content-type': 'application/json', ...(destination === '/feed' ? { authorization: 'Bearer access' } : {}) },
      data: { message: '가입 완료', ...(destination === '/feed' ? { user: { id: 'user', nickname: '테스터' } } : {}) },
    });
    vi.useFakeTimers();
    await click('가입하기');
    await act(async () => vi.advanceTimersByTime(1800));
    expect(push).toHaveBeenCalledWith(destination);
    const state = window.history.state;
    if (markerOnly) {
      const { pikumeSignupDestination, ...withoutDestination } = state;
      window.history.replaceState(withoutDestination, '', window.location.href);
    }
    first.unmount();
    window.__pikumeSignupDocumentContext = { initialPathname: '/signup', navigationType: 'back_forward', restoreAllowed: null };
    push.mockClear();
    await act(async () => render(<SignupClient />));
    expect(window.history.state.pikumeSignupFlow).toBe(state.pikumeSignupFlow);
    expect(push).toHaveBeenCalledWith(destination);
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
  });

  it('캐릭터 단계에서 새로고침한 뒤 비밀번호 뒤로가기는 새 흐름의 이메일로 돌아간다', async () => {
    const first = render(<SignupClient />);
    await toCharacter();
    first.unmount();
    window.__pikumeSignupDocumentContext = { initialPathname: '/signup', navigationType: 'reload', restoreAllowed: null };
    await act(async () => render(<SignupClient />));
    expect(screen.getByLabelText('비밀번호', { exact: true })).toBeInTheDocument();
    change('비밀번호', 'password1!');
    await click('뒤로 가기');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    expect(screen.getByLabelText('이메일', { exact: true })).toHaveValue('tester@example.test');
    expect(screen.queryByLabelText('닉네임', { exact: true })).not.toBeInTheDocument();
    await act(async () => fireEvent(window, new PopStateEvent('popstate', { state: {
      pikumeSignupFlow: 'previous-document', pikumeSignupStep: 'agreements', pikumeSignupIndex: 4,
    } })));
    expect(screen.getByLabelText('이메일', { exact: true })).toHaveValue('tester@example.test');
  });

  it('데스크톱 인증 후 모바일 비밀번호 뒤로가기는 이메일 입력으로 돌아간다', async () => {
    media.desktop = true;
    const view = render(<SignupClient />);
    fireEvent.change(screen.getByPlaceholderText('이메일을 입력해주세요'), { target: { value: 'tester@example.test' } });
    await click('전송');
    fireEvent.change(screen.getByPlaceholderText('인증코드를 입력하세요'), { target: { value: '123456' } });
    await click('인증');
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByLabelText('비밀번호')).toBeInTheDocument();
    await click('뒤로 가기');
    expect(screen.getByLabelText('이메일')).toHaveValue('tester@example.test');
    expect(screen.queryByLabelText('인증번호')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '이메일 수정' })).not.toBeInTheDocument();
  });

  it('재인증 중에는 이메일만 수정하고 완료 후 답변을 단계 역순으로 표시한다', async () => {
    await act(async () => render(<SignupClient />));
    await toCharacter();
    await click('이메일 수정');
    change('이메일', 'other@example.test');
    await click('인증번호 받기');
    expect(screen.getByLabelText('인증번호')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /수정$/ }).map(button => button.getAttribute('aria-label')))
      .toEqual(['이메일 수정']);
    await act(async () => change('인증번호', '654321'));
    expect(screen.getByRole('heading', { name: '닉네임을 입력해 주세요' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    await click('중복 확인');
    await click('다음');
    expect(screen.getByRole('heading', { name: '캐릭터를 선택해 주세요' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /수정$/ }).map(button => button.getAttribute('aria-label')))
      .toEqual(['약관 동의 수정', '닉네임 수정', '비밀번호 수정', '이메일 수정']);
  });

  it('편집 중 다른 답을 수정할 수 없고 취소한 비밀번호는 가입에 사용하지 않는다', async () => {
    await act(async () => render(<SignupClient />));
    await toCharacter();
    await click('비밀번호 수정');
    change('비밀번호', 'different1!');
    expect(screen.queryByRole('button', { name: '닉네임 수정' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('비밀번호')).toHaveValue('different1!');
    await act(async () => popBack());
    expect(screen.getByRole('button', { name: '비밀번호 수정' })).toBeInTheDocument();
    await click('가입하기');
    expect(post).toHaveBeenCalledWith('/auth/signup', {
      email: 'tester@example.test', password: 'password1!', nickname: '테스터',
      fixedCharacterId: 1, emailVerificationToken: 'proof', agreements: { terms: true, privacy: true },
    }, { headers: { 'Cache-Control': 'no-store', 'Device-Id': expect.any(String) }, skipAuthRefresh: true });
  });

  it('화면 너비를 왕복한 편집도 취소하면 원래 비밀번호로 가입한다', async () => {
    const view = render(<SignupClient />);
    await toCharacter();
    await click('비밀번호 수정');
    change('비밀번호', 'different1!');
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    await act(async () => popBack());
    expect(screen.getByRole('button', { name: '비밀번호 수정' })).toBeInTheDocument();
    await click('가입하기');
    expect(post).toHaveBeenCalledWith('/auth/signup', expect.objectContaining({ password: 'password1!' }), expect.anything());
  });

  it.each([false, true])('모바일 선택 후 데스크톱 가입은 제출 ID와 같은 캐릭터를 표시한다, 중간 데스크톱 선택 %s', async selectOnDesktop => {
    vi.mocked(api.get).mockImplementation(async url => ({
      data: url === '/characters/fixed' ? [
        { id: 1, type: 'FOX', displayImageUrl: '/base_image_1.webp' },
        { id: 2, type: 'BREAD', displayImageUrl: '/base_image_3.webp' },
      ] : ['example.test'],
    }));
    const view = render(<SignupClient />);
    await toCharacter();
    if (selectOnDesktop) {
      media.desktop = true;
      await act(async () => view.rerender(<SignupClient />));
      fireEvent.click(screen.getByAltText('캐릭터 여우'));
      media.desktop = false;
      await act(async () => view.rerender(<SignupClient />));
      await act(async () => {});
    }
    await click('빵');
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    fireEvent.change(screen.getByPlaceholderText('비밀번호를 다시 입력해주세요'), { target: { value: 'password1!' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '회원 가입' })));
    expect(post).toHaveBeenCalledWith('/auth/signup', expect.objectContaining({ fixedCharacterId: 2 }), expect.anything());
    expect(screen.getByRole('img', { name: '빵' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '여우' })).not.toBeInTheDocument();
  });

  it('예약 중 뒤로가기를 막고 취소한 닉네임을 가입에 사용하지 않는다', async () => {
    let resolveReservation!: (value: unknown) => void;
    await act(async () => render(<SignupClient />));
    await toCharacter();
    await click('닉네임 수정');
    change('닉네임', '새이름');
    post.mockImplementationOnce(() => new Promise(resolve => { resolveReservation = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '중복 확인' }));
    expect(screen.getByRole('button', { name: '뒤로 가기' })).toBeDisabled();
    await act(async () => popBack());
    expect(screen.getByLabelText('닉네임')).toHaveValue('새이름');
    await act(async () => resolveReservation({ data: { nickname: '새이름', expiresAt: '2099-10-01T09:10:00' } }));
    await act(async () => popBack());
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    post.mockImplementationOnce(async () => ({ data: { nickname: '테스터', expiresAt: '2099-10-01T09:10:00' } }));
    await click('중복 확인');
    await click('다음');
    await act(async () => {});
    await click('가입하기');
    expect(post).toHaveBeenCalledWith('/auth/signup', expect.objectContaining({ nickname: '테스터' }), expect.anything());
  });

  it('가입 중 답변과 캐릭터를 잠그고 제출한 값으로 완료한다', async () => {
    let resolveSignup!: (value: unknown) => void;
    await act(async () => render(<SignupClient />));
    await toCharacter();
    post.mockImplementationOnce(() => new Promise(resolve => { resolveSignup = resolve; }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '가입하기' })); });
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '여우' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '닉네임 수정' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '뒤로 가기' })).toBeDisabled();
    await act(async () => resolveSignup({ status: 201, headers: { 'content-type': 'application/json' }, data: { message: '완료' } }));
    expect(screen.getByRole('heading', { name: '가입이 완료됐어요' })).toBeInTheDocument();
    const character = screen.getByRole('img', { name: '여우' });
    expect(character).toBeInTheDocument();
    expect(character.parentElement?.querySelector('[aria-hidden="true"]')?.children).toHaveLength(2);
  });

  it('다른 탭 로그인 뒤 대기 중인 가입을 취소하고 로그인한 계정으로 이동한다', async () => {
    await act(async () => { render(<SignupClient />); });
    await toCharacter();
    let finishLogin!: (value: object) => void;
    post.mockReturnValueOnce(new Promise(resolve => { finishLogin = resolve; }));
    let signingIn!: ReturnType<typeof login>;
    await act(async () => { signingIn = login({ email: 'b@example.test', password: 'password1!' }); });
    expect(post.mock.calls.filter(([url]) => url === '/auth/login')).toHaveLength(1);
    await click('가입하기');
    await act(async () => {
      finishLogin({ headers: { authorization: 'Bearer token-b' }, data: { user: { id: 'b', nickname: 'B', avatar: '' } } });
      await signingIn;
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/feed'));
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(0);
    expect(getAuthSession().token).toBe('token-b');
    expect(useAuthStore.getState().user?.id).toBe('b');
    expect(screen.queryByRole('heading', { name: '가입이 완료됐어요' })).not.toBeInTheDocument();
    useAuthStore.getState().logout();
    localStorage.clear();
  });

  it('예약 중 이메일 중복은 이메일 입력으로 돌아가 안내한다', async () => {
    await act(async () => render(<SignupClient />));
    await verify();
    change('비밀번호', 'password1!');
    await click('다음');
    change('닉네임', '테스터');
    post.mockRejectedValueOnce({ response: { status: 409, data: {
      type: 'https://api.pikume.com/problems/auth/email-already-exists', title: 'Conflict',
      code: 'EMAIL_ALREADY_EXISTS', status: 409, detail: '이미 가입된 이메일입니다.',
      instance: '/api/auth/signup/nickname-reservations',
    } } });
    await click('중복 확인');
    expect(screen.getByLabelText('이메일')).toHaveValue('tester@example.test');
    expect(screen.getByText(/이미 가입된 이메일입니다/)).toBeInTheDocument();
  });

  it('발송 대기 중 이메일을 잠그고 서버 재전송 대기에는 Enter도 막는다', async () => {
    let rejectSend!: (value: unknown) => void;
    await act(async () => render(<SignupClient />));
    change('이메일', 'tester@example.test');
    post.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    fireEvent.click(screen.getByRole('button', { name: '인증번호 받기' }));
    expect(screen.getByLabelText('이메일')).toBeDisabled();
    await act(async () => rejectSend({ response: { status: 429, headers: { 'retry-after': '60' }, data: {
      type: 'about:blank', title: 'Too Many Requests', instance: '/api/auth/send-verification/sign-up',
      code: 'RATE_LIMITED', status: 429, detail: '잠시 후 다시 시도해주세요.',
    } } }));
    expect(screen.getByRole('button', { name: '인증번호 받기' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('이메일').closest('form')!);
    expect(post.mock.calls.filter(([url]) => url === '/auth/send-verification/sign-up')).toHaveLength(1);
  });

  it('오답 인증은 화면 너비 전환만으로 재시도하지 않는다', async () => {
    const view = render(<SignupClient />);
    change('이메일', 'tester@example.test');
    await click('인증번호 받기');
    post.mockRejectedValueOnce({ response: { status: 400, data: { type: 'about:blank', title: 'Bad Request', status: 400, instance: '/api/auth/verify-code', code: 'CODE_MISMATCH', detail: '번호를 확인해주세요.' } } });
    await act(async () => change('인증번호', '123456'));
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(1);
    await click('다시 인증하기');
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(2);
  });

  it('화면 전환 중에는 캐릭터 목록 캐시를 재사용한다', async () => {
    const view = render(<SignupClient />);
    await toCharacter();
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByRole('button', { name: '여우' })).toBeInTheDocument();
    expect(vi.mocked(api.get).mock.calls.filter(([url]) => url === '/characters/fixed')).toHaveLength(1);
  });

  it('가입 예약이 없다는 응답은 이메일 인증을 유지하고 닉네임 재확인으로 돌아간다', async () => {
    await act(async () => { render(<SignupClient />); });
    await toCharacter();
    post.mockRejectedValueOnce({ response: { status: 409, data: {
      code: 'NICKNAME_RESERVATION_REQUIRED',
      type: 'https://api.pikume.com/problems/user/nickname-reservation-required',
      detail: '닉네임 중복을 다시 확인해 주세요.',
      title: 'Conflict', status: 409, instance: '/api/auth/signup',
    } } });
    await click('가입하기');
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getAllByText('닉네임 중복을 다시 확인해 주세요.')).toHaveLength(1);
    expect(screen.queryByText('닉네임 중복을 확인해 주세요.')).not.toBeInTheDocument();
    await click('중복 확인');
    await click('다음');
    expect(screen.getByRole('heading', { name: '캐릭터를 선택해 주세요' })).toBeInTheDocument();
  });

  it.each([
    null,
    { nickname: 42, expiresAt: '2099-10-01T09:10:00' },
    { nickname: '   ', expiresAt: '2099-10-01T09:10:00' },
    { nickname: '테스터', expiresAt: null },
    { nickname: '테스터', expiresAt: 4102444800000 },
    { nickname: '테스터', expiresAt: '잘못된 시각' },
    { nickname: '테스터', expiresAt: '2000-01-01T00:00:00Z' },
  ])('잘못된 예약 응답 %j은 인증을 유지하고 재확인 후 가입한다', async reservation => {
    await act(async () => { render(<SignupClient />); });
    await verify();
    change('비밀번호', 'password1!');
    await click('다음');
    change('닉네임', '테스터');
    post.mockResolvedValueOnce({ data: reservation });
    await click('중복 확인');
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    await click('중복 확인');
    await click('다음');
    fireEvent.click(screen.getByLabelText('모두 동의'));
    await click('다음');
    await act(async () => {});
    await click('여우');
    await click('가입하기');
    expect(post).toHaveBeenCalledWith('/auth/signup', expect.objectContaining({
      nickname: '테스터', emailVerificationToken: 'proof',
    }), expect.anything());
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(1);
  });

  it('재확인에서 거부한 닉네임은 편집을 취소해도 복원하지 않는다', async () => {
    await act(async () => { render(<SignupClient />); });
    await toCharacter();
    await click('닉네임 수정');
    change('닉네임', '다른이름');
    change('닉네임', '테스터');
    post.mockRejectedValueOnce({ response: { status: 409, data: {
      type: 'https://api.pikume.com/problems/user/nickname-conflict', title: 'Conflict', status: 409,
      code: 'NICKNAME_CONFLICT', detail: '이미 사용 중인 닉네임입니다.', instance: '/api/auth/signup/nickname-reservations',
    } } });
    await click('중복 확인');
    expect(screen.getAllByText('이미 사용 중인 닉네임입니다.')).toHaveLength(1);
    change('닉네임', '세번째');
    await act(async () => popBack());
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    expect(post.mock.calls.filter(([url]) => url === '/auth/signup')).toHaveLength(0);
  });

  it('가입 예약 상태를 확인할 수 없으면 이메일을 유지하고 닉네임을 재확인한다', async () => {
    await act(async () => { render(<SignupClient />); });
    await toCharacter();
    post.mockRejectedValueOnce({ response: { status: 503, data: {
      type: 'https://api.pikume.com/problems/nickname-reservation/unavailable',
      status: 503, title: 'Service unavailable', detail: '예약 상태를 확인하지 못했습니다. 다시 확인해 주세요.',
      instance: '/api/auth/signup',
    } } });
    await click('가입하기');
    expect(screen.getByLabelText('닉네임')).toHaveValue('테스터');
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    expect(screen.getAllByText('예약 상태를 확인하지 못했습니다. 다시 확인해 주세요.')).toHaveLength(1);
    await click('중복 확인');
    await click('다음');
    expect(screen.getByRole('heading', { name: '캐릭터를 선택해 주세요' })).toBeInTheDocument();
    expect(post.mock.calls.filter(([url]) => url === '/auth/verify-code')).toHaveLength(1);
  });

  it('일반 503은 닉네임 예약을 해제하지 않는다', async () => {
    await act(async () => { render(<SignupClient />); });
    await toCharacter();
    post.mockRejectedValueOnce({ response: { status: 503, data: {
      type: 'about:blank', title: 'Service unavailable', status: 503, detail: '서비스를 이용할 수 없습니다.',
      instance: '/api/auth/signup',
    } } });
    await click('가입하기');
    expect(screen.getByRole('heading', { name: '캐릭터를 선택해 주세요' })).toBeInTheDocument();
    expect(screen.getByText('서비스를 이용할 수 없습니다.')).toBeInTheDocument();
  });

  it('약관 시트는 포커스를 가두고 닫으면 이전 위치로 복원한다', async () => {
    await act(async () => { render(<SignupClient />); });
    await verify();
    change('비밀번호', 'password1#');
    await click('다음');
    change('닉네임', '테스터');
    await click('중복 확인');
    await click('다음');
    const opener = screen.getByRole('button', { name: '다음' });
    opener.focus();
    await click('다음');
    const dialog = screen.getByRole('dialog');
    const first = screen.getByRole('button', { name: '약관 닫기' });
    expect(first).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '이용약관 보기' }));
    expect(screen.getByRole('heading', { name: '이용약관' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '이용약관 보기' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('닉네임')).toHaveFocus();
  });

  it('약관에서 오프라인이 된 뒤 재연결하면 캐릭터 조회를 재개한다', async () => {
    try {
      await act(async () => { render(<SignupClient />); });
      await verify();
      change('비밀번호', 'password1!');
      await click('다음');
      change('닉네임', '테스터');
      await click('중복 확인');
      await click('다음');
      fireEvent.click(screen.getByLabelText('모두 동의'));
      onlineManager.setOnline(false);
      await click('다음');
      expect(screen.queryByRole('button', { name: '여우' })).not.toBeInTheDocument();
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.getByRole('button', { name: '여우' })).toBeInTheDocument());
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('모바일에서 비밀번호를 고치면 PC 확인값의 오류를 현재 값으로 다시 계산한다', async () => {
    const view = render(<SignupClient />);
    await toCharacter();
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    fireEvent.change(screen.getByPlaceholderText('비밀번호를 다시 입력해주세요'), { target: { value: 'password1#' } });
    expect(screen.getByRole('button', { name: '회원 가입' })).toBeDisabled();
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    await click('비밀번호 수정');
    change('비밀번호', 'password1#');
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    expect(screen.getByPlaceholderText('비밀번호를 다시 입력해주세요')).toHaveValue('password1#');
    expect(screen.queryByText('비밀번호가 일치하지 않습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '회원 가입' })).toBeEnabled();
  });

  it('닉네임 충돌 시 다음 버튼과 Enter를 모두 막는다', async () => {
    await act(async () => render(<SignupClient />));
    await verify();
    change('비밀번호', 'password1!');
    await click('다음');
    change('닉네임', '테스터');
    post.mockRejectedValueOnce({ response: { status: 409, data: {
      type: 'https://api.pikume.com/problems/user/nickname-conflict', title: 'Conflict', status: 409,
      code: 'NICKNAME_CONFLICT', detail: '이미 사용 중인 닉네임입니다.', instance: '/api/auth/signup/nickname-reservations',
    } } });
    await click('중복 확인');
    expect(screen.getAllByText('이미 사용 중인 닉네임입니다.')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('닉네임').closest('form')!);
    expect(screen.getByLabelText('닉네임')).toBeInTheDocument();
  });

  it('새 이메일은 기존 증명을 폐기하고 인증을 다시 요청한다', async () => {
    await act(async () => render(<SignupClient />));
    await verify();
    await click('이메일 수정');
    change('이메일', 'other@example.test');
    await click('인증번호 받기');
    expect(screen.getByLabelText('인증번호')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('pikume:signup-email-verification:v1')).toBeNull();
    expect(post).toHaveBeenCalledWith('/auth/send-verification/sign-up', { email: 'other@example.test' }, { headers: { 'Cache-Control': 'no-store' } });
  });

it('모바일 가입 약관 오류는 해당 동의 화면으로 돌아가고 예약을 유지한다', async () => {
  await act(async () => render(<SignupClient />));
  await toCharacter();
  post.mockRejectedValueOnce({ response: { status: 400, data: {
    type: 'about:blank', title: '입력 오류', status: 400, detail: '동의를 확인해주세요.',
    instance: '/api/auth/signup', fieldErrors: { 'agreements.privacy': '개인정보 동의를 확인해주세요.' },
  } } });
  await click('가입하기');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByLabelText('개인정보 처리방침 동의')).not.toBeChecked();
  expect(screen.getByLabelText('이용약관 동의')).toBeChecked();
  expect(screen.getByText(/개인정보 동의를 확인해주세요/)).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('개인정보 처리방침 동의'));
  await click('다음');
  await click('가입하기');
  expect(screen.getByRole('heading', { name: '가입이 완료됐어요' })).toBeInTheDocument();
  expect(post.mock.calls.filter(([url]) => url === '/auth/signup/nickname-reservations')).toHaveLength(1);
});


it('약관 오류 복귀 후 닫기는 한 번에 이전 단계로 이동한다', async () => {
  localStorage.clear();
  window.history.replaceState({}, '', window.location.href);
  await act(async () => render(<SignupClient />));
  await toCharacter();
  post.mockRejectedValueOnce({ response: { status: 400, data: {
    type: 'about:blank', title: '입력 오류', status: 400, detail: '동의를 확인해주세요.',
    instance: '/api/auth/signup', fieldErrors: { 'agreements.terms': '동의를 확인해주세요.' },
  } } });
  await click('가입하기');
  await screen.findByRole('dialog');
  await click('약관 닫기');
  await screen.findByLabelText('닉네임');
});


  it('토큰 오류 자동 복귀 후 브라우저 이력 이동이 인증 안내를 지우지 않는다', async () => {
    await act(async () => render(<SignupClient />));
    await toCharacter();
    post.mockRejectedValueOnce({ response: { status: 400, data: {
      type: 'https://api.pikume.com/problems/email-verification/verification-invalid',
      title: '인증 오류', status: 400, detail: '이메일 인증을 다시 완료해주세요.',
      instance: '/api/auth/signup', code: 'VERIFICATION_INVALID',
    } } });
    await click('가입하기');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    expect(screen.getByLabelText('이메일', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('이메일 인증을 다시 완료해주세요.')).toBeInTheDocument();
  });

  it.each(['agreements', 'nickname'] as const)('화면 전환 후 %s 오류에서 한 번의 뒤로가기로 이전 단계에 복귀한다', async field => {
    const view = render(<SignupClient />);
    await toCharacter();
    media.desktop = true;
    await act(async () => view.rerender(<SignupClient />));
    media.desktop = false;
    await act(async () => view.rerender(<SignupClient />));
    post.mockRejectedValueOnce({ response: { status: field === 'agreements' ? 400 : 409, data: {
      type: 'about:blank', title: '입력 오류', status: field === 'agreements' ? 400 : 409,
      detail: '다시 확인해 주세요.', instance: '/api/auth/signup',
      ...(field === 'agreements' ? { fieldErrors: { 'agreements.terms': '동의를 확인해 주세요.' } }
        : { code: 'NICKNAME_RESERVATION_REQUIRED' }),
    } } });
    await click('가입하기');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    await click(field === 'agreements' ? '약관 닫기' : '뒤로 가기');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
    expect(screen.getByLabelText(field === 'agreements' ? '닉네임' : '비밀번호', { exact: true })).toBeInTheDocument();
  });
});
