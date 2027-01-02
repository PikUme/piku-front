import { fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from './signupTestUtils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NETWORK_ERROR_MESSAGE } from '@/lib/utils/apiError';
import LoginClient from '../LoginClient';
import SignupClient from '../SignupClient';
import PasswordResetClient from '../PasswordResetClient';
import useAuthStore from '@/components/store/authStore';

const { mockPush, mockBack, login, sendSignUpVerificationEmail, sendVerificationCode } =
  vi.hoisted(() => ({
    mockPush: vi.fn(),
    mockBack: vi.fn(),
    login: vi.fn(),
    sendSignUpVerificationEmail: vi.fn(),
    sendVerificationCode: vi.fn(),
  }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/signup',
  useRouter: () => ({
    push: mockPush,
    replace: mockPush,
    back: mockBack,
  }),
}));

vi.mock('react-responsive', () => ({
  useMediaQuery: () => false,
}));

vi.mock('@/lib/api/auth', () => ({
  login,
  signup: vi.fn(),
  sendSignUpVerificationEmail,
  verifyCode: vi.fn(),
  getAllowedEmailDomains: vi.fn().mockResolvedValue([]),
  sendVerificationCode,
  resetPassword: vi.fn(),
}));

describe('Auth Problem Details migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, '', window.location.href);
    useAuthStore.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
  });

  it('로그인 네트워크 오류 메시지는 줄바꿈을 보존해 보여준다', async () => {
    login.mockRejectedValue(new Error('Network Error'));

    render(<LoginClient />);

    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.change(screen.getByLabelText('비밀번호'), {
      target: { value: 'password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    const message = await screen.findByText(
      (_, element) => element?.textContent === NETWORK_ERROR_MESSAGE,
    );

    expect(message).toHaveClass('whitespace-pre-line');
  });

  it('로그인 요청 중에는 로딩 스피너를 표시하고 성공 시 안내 문구 없이 즉시 홈으로 이동한다', async () => {
    let resolveLogin: ((value: unknown) => void) | undefined;
    login.mockReturnValue(
      new Promise(resolve => {
        resolveLogin = resolve;
      }),
    );

    render(<LoginClient />);

    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.change(screen.getByLabelText('비밀번호'), {
      target: { value: 'password' },
    });
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(screen.getByTestId('login-loading-spinner')).toBeInTheDocument();

    resolveLogin?.({
      headers: { authorization: 'Bearer test-token' },
      data: {
        user: {
          id: 'user-1',
          nickname: '테스터',
          avatarUrl: '/cat.png',
        },
      },
    });

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/');
    });
    expect(screen.getByTestId('login-loading-spinner')).toBeInTheDocument();
  });

  it('회원가입 인증 메일 발송 실패 시 ProblemDetail.detail을 보여준다', async () => {
    sendSignUpVerificationEmail.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/auth/email-send-failure',
          title: 'Internal Server Error',
          status: 500,
          detail: '인증 메일 발송에 실패했습니다.',
          instance: '/api/auth/send-verification/sign-up',
        },
      },
    });

    render(<SignupClient />);

    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '인증번호 받기' }));

    expect(
      await screen.findByText('인증 메일 발송에 실패했습니다.'),
    ).toBeInTheDocument();
  });

  it('회원가입 네트워크 오류 메시지는 줄바꿈을 보존해 보여준다', async () => {
    sendSignUpVerificationEmail.mockRejectedValue(new Error('Network Error'));

    render(<SignupClient />);

    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '인증번호 받기' }));

    const message = await screen.findByText(
      (_, element) => element?.textContent === NETWORK_ERROR_MESSAGE,
    );

    expect(message).toHaveClass('whitespace-pre-line');
  });

  it('비밀번호 재설정 인증 코드 발송 성공 시 MessageResponse.message를 보여준다', async () => {
    sendVerificationCode.mockResolvedValue({
      message: '서버 응답 기준 인증 코드가 발송되었습니다.',
    });

    render(<PasswordResetClient />);

    fireEvent.change(screen.getByPlaceholderText('가입한 이메일을 입력하세요'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '인증 코드 받기' }));

    expect(
      await screen.findByText('서버 응답 기준 인증 코드가 발송되었습니다.'),
    ).toBeInTheDocument();
  });

  it('비밀번호 재설정 네트워크 오류 메시지는 줄바꿈을 보존해 보여준다', async () => {
    sendVerificationCode.mockRejectedValue(new Error('Network Error'));

    render(<PasswordResetClient />);

    fireEvent.change(screen.getByPlaceholderText('가입한 이메일을 입력하세요'), {
      target: { value: 'tester@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '인증 코드 받기' }));

    const error = await screen.findByText(
      (_, element) => element?.textContent === NETWORK_ERROR_MESSAGE,
    );

    expect(error).toHaveClass('whitespace-pre-line');
  });

  it('인증 페이지들의 뒤로가기(<) 버튼은 데스크톱(xl) 이상에서 숨긴다', () => {
    const { unmount: unmountLogin } = render(<LoginClient />);
    expect(screen.getByRole('button', { name: '<' })).toHaveClass('xl:hidden');
    unmountLogin();

    const { unmount: unmountSignup } = render(<SignupClient />);
    expect(screen.getByRole('link', { name: '뒤로 가기' })).toHaveAttribute('href', '/');
    unmountSignup();

    render(<PasswordResetClient />);
    expect(screen.getByRole('button', { name: '<' })).toHaveClass('xl:hidden');
  });
});
