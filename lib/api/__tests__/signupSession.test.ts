import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ post: vi.fn(), verify: vi.fn() }));
vi.mock('../api', () => ({ default: { post: mocks.post } }));
vi.mock('@/lib/auth/verifyBearer', () => ({ verifyBearerUser: mocks.verify, BearerUserMismatchError: class extends Error {} }));

const data = {
  email: 'tester@example.test', password: 'password1!', nickname: '테스터',
  character: '1', emailVerificationToken: 'proof', agreements: { terms: true, privacy: true },
};
const success = {
  status: 201, headers: { 'content-type': 'application/json; charset=utf-8', authorization: 'Bearer test-access' },
  data: { message: '가입 완료', user: { id: 'user-1', nickname: '테스터', email: data.email, avatar: '' } },
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  mocks.post.mockReset();
  mocks.verify.mockReset().mockResolvedValue('user-1');
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('가입과 공통 세션', () => {
  it('실제 원장에 검증한 사용자와 자격을 저장하고 같은 기기 ID를 보낸다', async () => {
    const { signup } = await import('../auth');
    const { getAuthSession } = await import('@/lib/auth/sessionCoordinator');
    const { default: store } = await import('@/components/store/authStore');
    mocks.post.mockResolvedValue(success);
    await expect(signup(data)).resolves.toEqual({ confirmed: true, sessionReady: true });
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/auth/signup', {
      email: data.email, password: data.password, nickname: data.nickname,
      emailVerificationToken: 'proof', agreements: { terms: true, privacy: true }, fixedCharacterId: 1,
    }, { headers: { 'Cache-Control': 'no-store', 'Device-Id': localStorage.getItem('deviceId') }, skipAuthRefresh: true });
    expect(mocks.verify).toHaveBeenCalledExactlyOnceWith('test-access', 'user-1');
    expect(getAuthSession()).toMatchObject({ token: 'test-access', userId: 'user-1' });
    expect(store.getState().user).toMatchObject({ id: 'user-1', email: data.email });
  });

  it.each([
    { status: 200, headers: success.headers, data: success.data },
    { status: 204, headers: {}, data: '' },
    { status: 201, headers: { 'content-type': 'text/plain' }, data: success.data },
    { status: 201, headers: success.headers, data: { message: '  ' } },
    { status: 201, headers: success.headers, data: [] },
  ])('계약에 맞지 않는 응답은 완료하지 않는다 %#', async response => {
    const { signup } = await import('../auth');
    mocks.post.mockResolvedValue(response);
    await expect(signup(data)).resolves.toEqual({ confirmed: false, sessionReady: false });
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it.each(['missing', 'verification', 'storage'] as const)('%s 세션 실패는 가입 성공만 유지한다', async failure => {
    const { signup } = await import('../auth');
    const { getAuthSession } = await import('@/lib/auth/sessionCoordinator');
    mocks.post.mockResolvedValue(failure === 'missing'
      ? { status: 201, headers: { 'content-type': 'application/json' }, data: { message: '가입 완료' } }
      : success);
    if (failure === 'verification') mocks.verify.mockRejectedValue(new Error('확인 실패'));
    if (failure === 'storage') {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key === 'am' && value === 'test-access') throw new Error('저장 실패');
        setItem.call(this, key, value);
      });
    }
    await expect(signup(data)).resolves.toEqual({ confirmed: true, sessionReady: false });
    expect(getAuthSession().token).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('필수 동의가 하나라도 없으면 요청하지 않는다', async () => {
    const { signup } = await import('../auth');
    await expect(signup({ ...data, agreements: { terms: true, privacy: false } })).rejects.toThrow();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('응답 유실은 그대로 전달하고 가입을 반복하지 않는다', async () => {
    const { signup } = await import('../auth');
    mocks.post.mockRejectedValue(new Error('network'));
    await expect(signup(data)).rejects.toThrow('network');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it('잠금 대기 중 로그인 계정이 바뀌면 가입을 보내지 않는다', async () => {
    const { signup, SignupSessionChangedError } = await import('../auth');
    const { newAuthSession, writeAuthSession, withAuthCookieLock } = await import('@/lib/auth/sessionCoordinator');
    let release!: () => void;
    const lock = withAuthCookieLock(() => new Promise<void>(resolve => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const pending = signup(data);
    writeAuthSession(newAuthSession('other-access', 'other-user'));
    release();
    await lock;
    await expect(pending).rejects.toBeInstanceOf(SignupSessionChangedError);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

it.each(['email', 'nickname'] as const)('잠금 획득 후 %s 만료는 가입 요청을 막는다', async reason => {
  const { signup, SignupPrerequisiteError } = await import('../auth');
  await expect(signup(data, () => true, () => reason)).rejects.toMatchObject({ reason });
  expect(mocks.post).not.toHaveBeenCalled();
  expect(SignupPrerequisiteError).toBeDefined();
});

it('익명 화면의 불확실한 이전 자격은 신규 가입을 막지 않는다', async () => {
  const { signup } = await import('../auth');
  const { newAuthSession, getAuthSession } = await import('@/lib/auth/sessionCoordinator');
  const { commitAuthSession } = await import('@/lib/auth/sessionLedger');
  const { default: store } = await import('@/components/store/authStore');
  await commitAuthSession({ ...newAuthSession('old-access', 'old-user'), uncertain: true }, getAuthSession());
  store.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null });
  mocks.post.mockResolvedValue(success);
  await expect(signup(data)).resolves.toEqual({ confirmed: true, sessionReady: true });
  expect(mocks.post).toHaveBeenCalledTimes(1);
});

it('본인 확인 중 화면 이탈은 가입 세션을 저장하지 않는다', async () => {
  const { signup } = await import('../auth');
  const { getAuthSession } = await import('@/lib/auth/sessionCoordinator');
  let current = true;
  mocks.post.mockResolvedValue(success);
  mocks.verify.mockImplementation(async () => { current = false; return 'user-1'; });
  await expect(signup(data, () => current)).resolves.toEqual({ confirmed: true, sessionReady: false });
  expect(getAuthSession().token).toBeNull();
});


it('가입 전 저장 실패는 전송 실패로 분류하고 수동 재시도만 POST한다', async () => {
  const { signup, SignupRequestNotSentError } = await import('../auth');
  const originalSet = Storage.prototype.setItem;
  let fail = true;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'piku-auth-session-v1' && fail) { fail = false; throw new Error('storage'); }
    originalSet.call(this, key, value);
  });
  mocks.post.mockResolvedValue(success);
  await expect(signup(data)).rejects.toBeInstanceOf(SignupRequestNotSentError);
  expect(mocks.post).not.toHaveBeenCalled();
  await expect(signup(data)).resolves.toEqual({ confirmed: true, sessionReady: true });
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
