import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthSession, newAuthSession, writeAuthSession, type AuthSession } from '../sessionCoordinator';

const verify = vi.hoisted(() => vi.fn());
vi.mock('../verifyBearer', () => ({ verifyBearerUser: verify, BearerUserMismatchError: class extends Error {} }));
vi.mock('@/components/store/authStore', () => ({
  default: { getState: () => ({ login: vi.fn(), logout: vi.fn(), user: null }) },
}));

// 브라우저 트랜잭션의 읽기와 쓰기를 비동기로 전달하는 작은 저장소 대역이다.
const database = () => {
  let current: AuthSession | undefined;
  const open = vi.fn(() => {
    const request: any = {};
    queueMicrotask(() => {
      request.result = {
        close() {},
        transaction(_name: string, mode: string) {
          let aborted = false;
          const tx: any = {
            abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); },
            objectStore() {
              return {
                get() {
                  const read: any = {};
                  queueMicrotask(() => {
                    read.result = current && { ...current };
                    try { read.onsuccess?.(); } catch { tx.abort(); }
                    if (!aborted) queueMicrotask(() => tx.oncomplete?.());
                  });
                  return read;
                },
                put(value: AuthSession) {
                  if (mode !== 'readwrite') throw new Error('readonly');
                  current = { ...value };
                },
              };
            },
          };
          return tx;
        },
      };
      request.onsuccess?.();
    });
    return request;
  });
  return { open, read: () => current };
};

describe('공통 인증 원장', () => {
  let db: ReturnType<typeof database>;
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    db = database();
    vi.stubGlobal('indexedDB', db);
    verify.mockReset().mockImplementation(async (_token: string, id: string) => id);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

  it('기존 로그인은 해당 사용자 확인 후 한 번만 이행한다', async () => {
    localStorage.setItem('am', 'legacy-token');
    const ledger = await import('../sessionLedger');
    const original = getAuthSession();
    const [one, two] = await Promise.all([
      ledger.verifyNotificationSession(original, 'a'),
      ledger.verifyNotificationSession(original, 'a').catch(() => null),
    ]);
    expect(one.userId).toBe('a');
    expect(one.id).not.toBe('legacy');
    expect(db.read()).toMatchObject({ id: one.id, userId: 'a' });
    expect(two === null || two.id === one.id).toBe(true);
    await ledger.assertNotificationSession(one, 'a');
    expect(verify).toHaveBeenCalledWith('legacy-token', 'a');
  });

  it('늦은 저장소 이벤트와 이전 자격의 저장이 최신 세션을 덮지 않는다', async () => {
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    await ledger.verifyNotificationSession(a, 'a');
    const b = newAuthSession('token-b', 'b');
    await ledger.commitAuthSession(b, a);
    writeAuthSession(a); // 구형 탭이 오래된 브라우저 사본을 다시 쓴 상황
    await expect(ledger.assertNotificationSession(a, 'a')).rejects.toThrow();
    await expect(ledger.commitAuthSession({ ...a, revision: 1 }, a)).rejects.toThrow();
    expect(db.read()).toMatchObject({ id: b.id, userId: 'b' });
  });

  it('후보 사용자 불일치와 네트워크 오류에서는 원장을 만들지 않는다', async () => {
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    verify.mockRejectedValueOnce(new Error('mismatch')).mockRejectedValueOnce(new Error('offline'));
    await expect(ledger.verifyNotificationSession(a, 'a')).rejects.toThrow('mismatch');
    await expect(ledger.verifyNotificationSession(a, 'a')).rejects.toThrow('offline');
    expect(db.read()).toBeUndefined();
    expect(getAuthSession().id).toBe(a.id);
  });

  it('브라우저 사본 저장 실패는 원장을 무효화해 이전 자격의 사용을 막는다', async () => {
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    await ledger.verifyNotificationSession(a, 'a');
    const b = newAuthSession('token-b', 'b');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    await expect(ledger.commitAuthSession(b, a)).rejects.toThrow();
    expect(db.read()?.id).toBe('invalid');
    await expect(ledger.assertNotificationSession(a, 'a')).rejects.toThrow();
  });

  it('가입 전 익명 사본 첫 저장 실패 후 원장을 복구하고 수동 재시도한다', async () => {
    const ledger = await import('../sessionLedger');
    const previous = getAuthSession();
    const originalSet = Storage.prototype.setItem;
    let fail = true;
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'piku-auth-session-v1' && fail) { fail = false; throw new DOMException('full', 'QuotaExceededError'); }
      originalSet.call(this, key, value);
    });
    await expect(ledger.beginLoginSession()).rejects.toThrow();
    expect(db.read()).toMatchObject({ id: previous.id, token: null });
    expect(getAuthSession()).toEqual(previous);
    await ledger.assertSessionCurrent(previous, true);
    const retry = await ledger.beginLoginSession();
    expect(db.read()).toMatchObject({ id: retry.snapshot.id, token: null });
    set.mockRestore();
  });

  it('무효 원장과 익명 사본만 명시적 가입에서 복구하며 다른 탭의 유효 세션은 보호한다', async () => {
    const ledger = await import('../sessionLedger');
    const previous = getAuthSession();
    await ledger.commitAuthSession({ id: 'invalid', revision: 0, token: null }, previous);
    localStorage.removeItem('piku-auth-session-v1');
    const anonymous = getAuthSession();
    await ledger.assertSessionCurrent(anonymous, true);
    const retry = await ledger.beginLoginSession();
    const other = newAuthSession('other-token', 'other');
    await ledger.commitAuthSession(other, retry.snapshot, true);
    localStorage.removeItem('piku-auth-session-v1');
    await expect(ledger.assertSessionCurrent(getAuthSession(), true)).rejects.toThrow();
    expect(db.read()).toMatchObject({ id: other.id, token: 'other-token' });
  });

  it('첫 로그인 사본 저장이 한 번 실패해도 명시적 재로그인으로 복구한다', async () => {
    const ledger = await import('../sessionLedger');
    const first = await ledger.beginLoginSession();
    const a = newAuthSession('token-a', 'a');
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(ledger.commitAuthSession(a, first.snapshot, true)).rejects.toThrow();
    set.mockRestore();
    expect(db.read()?.id).toBe('invalid');
    const retry = await ledger.beginLoginSession();
    expect(retry.previous).toBeNull();
    const b = newAuthSession('token-b', 'b');
    await ledger.commitAuthSession(b, retry.snapshot, true);
    await ledger.assertNotificationSession(b, 'b');
    await expect(ledger.assertNotificationSession(a, 'a')).rejects.toThrow();
  });

  it('오래된 사본이 원장 B를 덮어도 새 로그인만 복구하고 늦은 응답은 거절한다', async () => {
    const ledger = await import('../sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    await ledger.commitAuthSession(b, a, true);
    writeAuthSession(a);
    const first = await ledger.beginLoginSession();
    expect(first.previous).toBeNull();
    expect(first.snapshot.token).toBeNull();
    const second = await ledger.beginLoginSession();
    const c = newAuthSession('token-c', 'c');
    await ledger.commitAuthSession(c, second.snapshot, true);
    await expect(ledger.commitAuthSession(newAuthSession('late', 'a'), first.snapshot, true)).rejects.toThrow();
    await ledger.assertNotificationSession(c, 'c');
  });

  it('로그아웃 갱신 결과가 불명이고 사본이 지워져도 새 로그인으로 복구한다', async () => {
    const ledger = await import('../sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    await ledger.markLedgerLoggingOut(a);
    const marked = { ...a, loggingOut: true, uncertain: true, failureId: 'failed' };
    await ledger.commitAuthSession(marked, a);
    await expect(ledger.commitAuthSession(newAuthSession(null), a)).rejects.toThrow();
    localStorage.removeItem('piku-auth-session-v1');
    localStorage.removeItem('am');
    const retry = await ledger.beginLoginSession();
    expect(retry.previous).toBeNull();
    const b = newAuthSession('token-b', 'b');
    await ledger.commitAuthSession(b, retry.snapshot, true);
    await ledger.assertNotificationSession(b, 'b');
  });

  it('로그아웃 원장이 있어도 공개 요청은 익명으로 보내고 보호 요청은 차단한다', async () => {
    const ledger = await import('../sessionLedger');
    const { markSessionLoggingOut } = await import('../sessionCoordinator');
    const { default: api } = await import('@/lib/api/api');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    markSessionLoggingOut(a, 'a');
    await ledger.markLedgerLoggingOut(a);
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', data: {}, headers: {} }));
    await api.get('/auth/email-domains', { adapter });
    await api.get('/diary', { adapter });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(adapter.mock.calls.every(([config]) => !config.headers.Authorization)).toBe(true);
    await expect(api.get('/sse/notifications', { adapter })).rejects.toThrow();
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it.each([200, 204])('같은 로그인 갱신 중 지연된 %s 응답은 재전송 없이 전달한다', async status => {
    const ledger = await import('../sessionLedger');
    const { default: api } = await import('@/lib/api/api');
    const { refreshAccessToken } = await import('../tokenManager');
    const { default: axios } = await import('axios');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    let respond!: () => void, renew!: () => void;
    const adapter = vi.fn(async config => {
      await new Promise<void>(resolve => { respond = resolve; });
      return { config, status, statusText: 'OK', data: {}, headers: {} };
    });
    const reissue = vi.spyOn(axios, 'post').mockImplementation(async () => {
      await new Promise<void>(resolve => { renew = resolve; });
      return { headers: { authorization: 'Bearer renewed' } };
    });
    const request = status === 204 ? api.patch('/sse/1', undefined, { adapter }) : api.get('/sse/notifications', { adapter });
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    const refresh = refreshAccessToken(a);
    await vi.waitFor(() => expect(reissue).toHaveBeenCalledTimes(1));
    respond();
    renew();
    await expect(refresh).resolves.toBe('renewed');
    await expect(request).resolves.toMatchObject({ status });
    expect(adapter).toHaveBeenCalledTimes(1);
    await ledger.assertNotificationSession(getAuthSession(), 'a');
  });

  it.each(['요청', '응답'])('원장 %s 확인 중 시작한 정상 갱신은 같은 로그인만 한 번 처리한다', async phase => {
    const ledger = await import('../sessionLedger');
    const { default: api } = await import('@/lib/api/api');
    const { refreshAccessToken } = await import('../tokenManager');
    const { default: axios } = await import('axios');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    let releaseRead!: () => void, respond!: () => void, renew!: () => void;
    const adapter = vi.fn(async config => {
      if (phase === '응답') await new Promise<void>(resolve => { respond = resolve; });
      return { config, status: 204, statusText: 'No Content', data: {}, headers: {} };
    });
    const reissue = vi.spyOn(axios, 'post').mockImplementation(async () => {
      await new Promise<void>(resolve => { renew = resolve; });
      return { headers: { authorization: 'Bearer renewed' } };
    });
    const originalOpen = db.open.getMockImplementation()!;
    const delayRead = () => db.open.mockImplementationOnce(() => {
      const request: any = {};
      releaseRead = () => {
        const actual: any = originalOpen();
        queueMicrotask(() => { request.result = actual.result; request.onsuccess?.(); });
      };
      return request;
    });
    if (phase === '요청') delayRead();
    const operation = api.patch('/sse/1', undefined, { adapter });
    if (phase === '응답') {
      await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
      delayRead(); respond();
    }
    await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'));
    const refresh = refreshAccessToken(a);
    await vi.waitFor(() => expect(reissue).toHaveBeenCalledTimes(1));
    releaseRead(); renew();
    await expect(refresh).resolves.toBe('renewed');
    await expect(operation).resolves.toMatchObject({ status: 204 });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls[0][0].headers.Authorization).toBe(phase === '요청' ? 'Bearer renewed' : 'Bearer token-a');
  });

  it('후보 확인 유실 뒤 로그인 거절은 이전 계정을 복원하지 않는다', async () => {
    const ledger = await import('../sessionLedger');
    const { login } = await import('@/lib/api/auth');
    const { default: api } = await import('@/lib/api/api');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    verify.mockClear().mockRejectedValueOnce(new Error('offline'));
    const post = vi.spyOn(api, 'post')
      .mockResolvedValueOnce({ headers: { authorization: 'Bearer token-b' }, data: { user: { id: 'b' } } })
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce({ headers: { authorization: 'Bearer token-c' }, data: { user: { id: 'c' } } });
    await expect(login({ email: 'b@example.test', password: 'test' })).rejects.toThrow('offline');
    await expect(login({ email: 'b@example.test', password: 'wrong' })).rejects.toMatchObject({ response: { status: 401 } });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith('token-b', 'b');
    expect(getAuthSession().token).toBeNull();
    await login({ email: 'c@example.test', password: 'test' });
    expect(post).toHaveBeenCalledTimes(3);
    await ledger.assertNotificationSession(getAuthSession(), 'c');
  });

  it('잠금 대기 중에도 로그인 시도 표시를 유지하고 첫 로그인 거절 뒤 공개 요청을 허용한다', async () => {
    const { login } = await import('@/lib/api/auth');
    const { default: api } = await import('@/lib/api/api');
    const { isLoginAttemptPending, withAuthCookieLock } = await import('../sessionCoordinator');
    let release!: () => void;
    const holding = withAuthCookieLock(() => new Promise<void>(resolve => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    vi.spyOn(api, 'post').mockRejectedValueOnce({ response: { status: 401 } });
    const pending = login({ email: 'a@example.test', password: 'wrong' });
    expect(isLoginAttemptPending()).toBe(true);
    release();
    await holding;
    await expect(pending).rejects.toMatchObject({ response: { status: 401 } });
    expect(isLoginAttemptPending()).toBe(false);
    expect(getAuthSession().uncertain).toBeFalsy();
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', data: {}, headers: {} }));
    await api.get('/auth/email-domains', { adapter });
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('공유 원장 장애 뒤에도 관찰한 새 세션을 이전 사본으로 되돌리지 않는다', async () => {
    const ledger = await import('../sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a);
    await ledger.verifyNotificationSession(a, 'a');
    await ledger.commitAuthSession(b, a, true);
    await ledger.assertNotificationSession(b, 'b');
    writeAuthSession(a);
    await expect(ledger.assertNotificationSession(a, 'a')).rejects.toThrow();
    db.open.mockImplementationOnce(() => { throw new Error('denied'); });
    await expect(ledger.verifyNotificationSession(a, 'a')).rejects.toThrow();
    await expect(ledger.assertNotificationSession(a, 'a')).rejects.toThrow();
    expect(ledger.hasSharedSessionLedger()).toBe(false);
  });

  it('공유 저장소가 없는 첫 익명 탭은 다른 탭 로그인을 채택하지 않는다', async () => {
    vi.stubGlobal('indexedDB', { open() { throw new Error('denied'); } });
    const ledger = await import('../sessionLedger');
    const b = newAuthSession('token-b', 'b');
    writeAuthSession(b);
    await expect(ledger.verifyNotificationSession(b, 'b')).rejects.toThrow();
    expect(verify).not.toHaveBeenCalled();
    const retry = await ledger.beginLoginSession();
    expect(retry.previous).toBeNull();
    const c = newAuthSession('token-c', 'c');
    await ledger.commitAuthSession(c, retry.snapshot, true);
    await ledger.assertNotificationSession(c, 'c');
  });

  it('원장을 열 수 없으면 확인한 탭 세션만 유지하고 다른 탭의 값을 채택하지 않는다', async () => {
    vi.stubGlobal('indexedDB', { open() { throw new Error('denied'); } });
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    await ledger.verifyNotificationSession(a, 'a');
    expect(ledger.hasSharedSessionLedger()).toBe(false);
    await ledger.assertNotificationSession(a, 'a');
    const b = newAuthSession('token-b', 'b');
    writeAuthSession(b);
    await expect(ledger.verifyNotificationSession(b, 'b')).rejects.toThrow();
    await expect(ledger.assertNotificationSession(b, 'b')).rejects.toThrow();
  });

  it('두 번째 토큰 저장 실패 뒤 새 문서는 후보와 구 토큰을 선택하지 않고 명시적 로그인으로 복구한다', async () => {
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, work: () => unknown) => work() } });
    const coordinator = await import('../sessionCoordinator');
    const a = coordinator.newAuthSession('token-a', 'a');
    coordinator.writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    await ledger.verifyNotificationSession(a, 'a');
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn(async (config: import('axios').InternalAxiosRequestConfig) => {
      const id = JSON.parse(config.data).email === 'b@example.test' ? 'b' : 'c';
      return { config, status: 200, statusText: 'OK', headers: { authorization: 'Bearer token-' + id },
        data: { user: { id, email: id + '@example.test', nickname: id, avatar: '' } } };
    });
    api.defaults.adapter = adapter;
    const originalSet = Storage.prototype.setItem;
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'am' && value === 'token-b') throw new DOMException('full', 'QuotaExceededError');
      originalSet.call(this, key, value);
    });
    const { login } = await import('@/lib/api/auth');
    await expect(login({ email: 'b@example.test', password: 'test' })).rejects.toThrow();
    expect(coordinator.getAuthSession()).toMatchObject({ id: 'invalid', token: null });
    expect(localStorage.getItem('am')).toBeNull();
    set.mockRestore();
    verify.mockClear();

    vi.resetModules(); // 새 문서처럼 탭 메모리 원장도 초기화한다.
    const fresh = await import('../sessionCoordinator');
    const freshLedger = await import('../sessionLedger');
    expect(fresh.getAuthSession()).toMatchObject({ id: 'invalid', token: null });
    await expect(freshLedger.verifyNotificationSession(fresh.getAuthSession(), 'b')).rejects.toThrow();
    expect(verify).not.toHaveBeenCalled();
    const { default: freshApi } = await import('@/lib/api/api');
    freshApi.defaults.adapter = adapter;
    const { login: retryLogin } = await import('@/lib/api/auth');
    await retryLogin({ email: 'c@example.test', password: 'test' });
    expect(fresh.getAuthSession()).toMatchObject({ token: 'token-c', userId: 'c' });
    await freshLedger.assertNotificationSession(fresh.getAuthSession(), 'c');
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('두 번째 저장 실패 사이 다른 탭이 바꾼 세션은 무효화하지 않는다', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const coordinator = await import('../sessionCoordinator');
    const a = coordinator.newAuthSession('token-a', 'a');
    coordinator.writeAuthSession(a);
    const ledger = await import('../sessionLedger');
    // 공유 원장 없이도 원래 탭의 기준을 먼저 확인한다.
    const originalSet = Storage.prototype.setItem;
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, work: () => unknown) => work() } });
    await ledger.verifyNotificationSession(a, 'a');
    const b = coordinator.newAuthSession('token-b', 'b'), c = coordinator.newAuthSession('token-c', 'c');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'am' && value === 'token-b') {
        originalSet.call(this, 'piku-auth-session-v1', JSON.stringify(c));
        originalSet.call(this, 'am', c.token!);
        throw new DOMException('full', 'QuotaExceededError');
      }
      originalSet.call(this, key, value);
    });
    await expect(ledger.commitAuthSession(b, a, true)).rejects.toThrow();
    expect(coordinator.getAuthSession()).toMatchObject({ id: c.id, token: 'token-c' });
    expect(localStorage.getItem('am')).toBe('token-c');
    vi.resetModules();
    const fresh = await import('../sessionCoordinator');
    expect(fresh.getAuthSession()).toMatchObject({ id: c.id, token: 'token-c' });
  });

});

it('저장 중 취소된 가입 자격은 브라우저에 반영하지 않고 원장을 복구한다', async () => {
  vi.resetModules();
  localStorage.clear();
  const db = database();
  vi.stubGlobal('indexedDB', db);
  try {
    const sessions = await import('../sessionCoordinator');
    const ledger = await import('../sessionLedger');
    const previous = sessions.getAuthSession();
    const next = sessions.newAuthSession('test-access', 'user');
    let checks = 0;
    await expect(ledger.commitAuthSession(next, previous, true, () => ++checks === 1)).rejects.toThrow();
    expect(sessions.getAuthSession().token).toBeNull();
    expect(db.read()).toMatchObject({ id: previous.id, token: null });
  } finally { vi.unstubAllGlobals(); localStorage.clear(); }
});
