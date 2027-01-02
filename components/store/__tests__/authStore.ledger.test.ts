import { webcrypto } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthSession, newAuthSession, writeAuthSession, type AuthSession } from '@/lib/auth/sessionCoordinator';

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


describe('실제 인증 복구와 공유 원장', () => {
  let db: ReturnType<typeof database>;
  let listeners: Array<[string, EventListenerOrEventListenerObject]> = [];
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    db = database();
    vi.stubGlobal('indexedDB', db);
    vi.stubGlobal('crypto', webcrypto);
    listeners = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      listeners.push([type, listener]); add(type, listener, options);
    });
  });
  afterEach(() => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); vi.useRealTimers();
  });

  it('공유 원장 장애 뒤 다른 탭 자격 이벤트는 확인 화면에 고정되거나 채택되지 않는다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a);
    await ledger.commitAuthSession(a, a, true);
    db.open.mockImplementationOnce(() => { throw new Error('denied'); });
    await ledger.assertNotificationSession(a, 'a');
    const { default: store } = await import('../authStore');
    store.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn();
    api.defaults.adapter = adapter;
    const b = newAuthSession('token-b', 'b');
    writeAuthSession(b);
    window.dispatchEvent(new StorageEvent('storage', { key: 'piku-auth-session-v1', newValue: JSON.stringify(b) }));
    await vi.waitFor(() => expect(store.getState().authStatus).toBe('anonymous'));
    expect(getAuthSession()).toMatchObject({ id: b.id, token: 'token-b' });
    expect(adapter).not.toHaveBeenCalled();
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(15000);
    expect(store.getState().authStatus).toBe('anonymous');
    expect(adapter).not.toHaveBeenCalled();
  });

  it('부팅 시 원장 B와 오래된 사본 A가 다르면 사본을 지우지 않고 로그인 가능 상태로 간다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    await ledger.commitAuthSession(b, a, true);
    writeAuthSession(a);
    localStorage.setItem('auth-storage', JSON.stringify({
      state: { isLoggedIn: true, user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } }, version: 0,
    }));
    const { default: store } = await import('../authStore');
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn(); api.defaults.adapter = adapter;
    await store.getState().checkAuth();
    expect(store.getState().authStatus).toBe('anonymous');
    expect(getAuthSession().id).toBe(a.id);
    expect(db.read()?.id).toBe(b.id);
    expect(adapter).not.toHaveBeenCalled();
  });

  it('기존 토큰 본인 조회 성공을 이행에 재사용해 두 번째 401을 만들지 않는다', async () => {
    localStorage.setItem('am', 'legacy-a');
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK',
      data: { user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } }, headers: {} }));
    api.defaults.adapter = adapter;
    const direct = vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 401 } });
    const { default: store } = await import('../authStore');
    await store.getState().checkAuth();
    expect(store.getState()).toMatchObject({ authStatus: 'authenticated', user: { id: 'a' } });
    expect(getAuthSession()).toMatchObject({ userId: 'a', token: 'legacy-a' });
    expect(getAuthSession().id).not.toBe('legacy');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(direct).not.toHaveBeenCalled();
  });

  it('기존 토큰 갱신은 불투명 ID로 이행하고 지연된 같은 로그인 요청은 한 번만 재발급한다', async () => {
    localStorage.setItem('am', 'legacy-a');
    const { default: api } = await import('@/lib/api/api');
    let release!: () => void;
    const adapter = vi.fn(async config => {
      if (config.headers.Authorization === 'Bearer legacy-a') {
        if (config.headers['X-Test'] === 'slow') await new Promise<void>(resolve => { release = resolve; });
        throw new AxiosError('Unauthorized', undefined, config, undefined,
          { config, status: 401, statusText: 'Unauthorized', headers: {}, data: {} });
      }
      return { config, status: 200, statusText: 'OK', data: {}, headers: {} };
    });
    api.defaults.adapter = adapter;
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    const reissue = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    const slow = api.get('/auth/me', { headers: { 'X-Test': 'slow' } });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await api.get('/auth/me');
    const migrated = getAuthSession();
    expect(migrated.id).not.toBe('legacy');
    expect(migrated).toMatchObject({ userId: 'a', token: 'renewed-a' });
    release(); await slow;
    expect(reissue).toHaveBeenCalledTimes(1);
    expect(getAuthSession().id).toBe(migrated.id);
  });

  it.each(['unauthorized', 'mismatch'] as const)('후보 %s 응답은 일시 장애로 보류하지 않는다', async outcome => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const reissue = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      if (outcome === 'unauthorized') throw { response: { status: 401 } };
      return { status: 200, data: { user: { id: 'b' } } };
    });
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    await expect(refreshAccessToken(a)).rejects.toThrow();
    expect(getAuthSession().token).toBeNull();
    expect(getAuthSession().verificationPending).toBeFalsy();
    expect(reissue).toHaveBeenCalledTimes(1);
  });

  it('보류 후보는 계정 교체 후 채택하지 않는다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const reissue = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    const me = vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 503 } });
    const { refreshAccessToken, retryPendingVerification } = await import('@/lib/auth/tokenManager');
    await expect(refreshAccessToken(a)).rejects.toThrow();
    const b = newAuthSession('token-b', 'b');
    await ledger.commitAuthSession(b, getAuthSession(), true);
    me.mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    await expect(retryPendingVerification()).resolves.toBe('unavailable');
    expect(getAuthSession().id).toBe(b.id);
    expect(reissue).toHaveBeenCalledTimes(1);
  });

  it('재발급 성공 후 후보 확인 장애는 기존 화면을 유지하고 본인 조회만 복구한다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: store } = await import('../authStore');
    store.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const reissue = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    const me = vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 503 } });
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    await expect(refreshAccessToken(a)).rejects.toThrow();
    await store.getState().checkAuth();
    expect(store.getState().authStatus).toBe('authenticated');
    expect(getAuthSession()).toMatchObject({ token: 'token-a', uncertain: true, verificationPending: true });
    me.mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    await store.getState().checkAuth();
    expect(getAuthSession()).toMatchObject({ id: a.id, token: 'renewed-a', revision: 1 });
    expect(store.getState().authStatus).toBe('authenticated');
    expect(reissue).toHaveBeenCalledTimes(1);
  });
});
