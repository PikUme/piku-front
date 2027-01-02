import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from '../auth';
import api from '../api';

vi.mock('../api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const mockGet = vi.mocked(api.get);
const mockPost = vi.mocked(api.post);

describe('auth API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getCurrentUser는 GET /auth/me의 user를 반환한다', async () => {
    const user = {
      id: 'u1',
      email: 'test@test.com',
      nickname: 'test',
      avatar: 'http://example.com/avatar.png',
    };
    mockGet.mockResolvedValue({ data: { user } });

    const result = await getCurrentUser();

    expect(mockGet).toHaveBeenCalledWith('/auth/me');
    expect(result).toEqual(user);
  });

  it('회원가입 인증·가입 요청은 응답을 캐시하지 않도록 no-store를 지정한다', async () => {
    mockPost.mockResolvedValue({ data: { message: 'ok', expiresAt: '2026-09-28T09:05:00' } });
    const { sendSignUpVerificationEmail, verifyCode, signup } = await import('../auth');

    await sendSignUpVerificationEmail('test@example.com');
    await verifyCode({ email: 'test@example.com', code: '123456', type: 'SIGN_UP' });
    await signup({
      email: 'test@example.com',
      password: 'Password1!',
      nickname: 'tester',
      character: '1',
      emailVerificationToken: 'token',
      agreements: { terms: true, privacy: true },
    });

    expect(mockPost).toHaveBeenNthCalledWith(1, '/auth/send-verification/sign-up', { email: 'test@example.com' }, { headers: { 'Cache-Control': 'no-store' } });
    expect(mockPost).toHaveBeenNthCalledWith(2, '/auth/verify-code', { email: 'test@example.com', code: '123456', type: 'SIGN_UP' }, { headers: { 'Cache-Control': 'no-store' } });
    expect(mockPost).toHaveBeenNthCalledWith(3, '/auth/signup', {
      email: 'test@example.com',
      password: 'Password1!',
      nickname: 'tester',
      emailVerificationToken: 'token',
      fixedCharacterId: 1,
      agreements: { terms: true, privacy: true },
    }, { headers: { 'Cache-Control': 'no-store' } });
  });

  it('회원가입 API는 두 동의 boolean 조합을 그대로 전송한다', async () => {
    mockPost.mockResolvedValue({ data: { message: 'ok' } });
    const { signup } = await import('../auth');
    const base = {
      email: 'test@example.com',
      password: 'Password1!',
      nickname: 'tester',
      character: '1',
      emailVerificationToken: 'token',
    };

    await signup({ ...base, agreements: { terms: true, privacy: false } });
    await signup({ ...base, agreements: { terms: false, privacy: true } });

    expect(mockPost).toHaveBeenNthCalledWith(1, '/auth/signup', expect.objectContaining({
      agreements: { terms: true, privacy: false },
    }), { headers: { 'Cache-Control': 'no-store' } });
    expect(mockPost).toHaveBeenNthCalledWith(2, '/auth/signup', expect.objectContaining({
      agreements: { terms: false, privacy: true },
    }), { headers: { 'Cache-Control': 'no-store' } });
  });

  it('닉네임 예약은 현재 이메일·인증 토큰·닉네임을 no-store로 보내고 서버 응답을 반환한다', async () => {
    const reservation = {
      nickname: '새이름',
      expiresAt: '2026-10-09T12:10:00Z',
    };
    mockPost.mockResolvedValueOnce({ data: reservation });
    const { reserveSignupNickname } = await import('../auth');

    await expect(
      reserveSignupNickname('tester@example.com', 'proof-token', '새이름'),
    ).resolves.toEqual(reservation);

    expect(mockPost).toHaveBeenCalledWith(
      '/auth/signup/nickname-reservations',
      {
        email: 'tester@example.com',
        emailVerificationToken: 'proof-token',
        nickname: '새이름',
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  });
});

describe('초안 인증 API', () => {
  beforeEach(() => vi.clearAllMocks());
  it('초안 본인 확인은 캐시를 우회하고 잘못된 응답을 거부한다', async () => {
    mockGet.mockResolvedValueOnce({ status: 200, data: { user: { id: '' } } });
    await expect(getCurrentUser({ fresh: true })).rejects.toThrow('인증 계정');
    expect(mockGet).toHaveBeenCalledWith('/auth/me', { headers: { 'Cache-Control': 'no-cache, no-store' }, guardFreshAuth: true });
  });
});

describe('회원가입 성공 응답 계약', () => {
  const data = {
    email: 'test@example.com', password: 'Password1!', nickname: 'tester',
    character: '1', emailVerificationToken: 'token', agreements: { terms: true, privacy: true },
  };

  beforeEach(() => vi.clearAllMocks());

  it.each([
    [{ status: 201, headers: { 'content-type': 'application/json; charset=UTF-8' }, data: { message: '완료' } }, { message: '완료' }],
    [{ status: 201, headers: { 'content-type': 'Application/JSON' }, data: { message: '완료' } }, { message: '완료' }],
    [{ status: 200, headers: { 'content-type': 'application/json' }, data: { message: '완료' } }, null],
    [{ status: 204, headers: {}, data: '' }, null],
    [{ status: 201, headers: { 'content-type': 'application/problem+json' }, data: { message: '완료' } }, null],
    [{ status: 201, headers: { 'content-type': 'application/json' }, data: { message: ' ' } }, null],
    [{ status: 201, headers: { 'content-type': 'application/json' }, data: null }, null],
  ])('응답 %j를 검사한다', async (response, expected) => {
    mockPost.mockResolvedValueOnce(response);
    const { signup } = await import('../auth');
    await expect(signup(data)).resolves.toEqual(expected);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });
});
