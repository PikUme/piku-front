import { webcrypto } from 'node:crypto';
import axios, { AxiosError, type AxiosResponse } from 'axios';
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

  it('정상 갱신 뒤 같은 로그인 프로필 이벤트는 편집 화면을 다시 마운트하지 않는다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    const user = { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' };
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user }, version: 0 }));
    const { default: store } = await import('@/components/store/authStore');
    store.getState().login(user);
    await store.getState().checkAuth();
    const router = { replace: vi.fn(), back: vi.fn() };
    vi.doMock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/diary/1/edit' }));
    vi.doMock('next/image', () => ({ default: () => null }));
    vi.doMock('@/lib/api/diary', () => ({ getDiaryById: vi.fn().mockResolvedValue({
      diaryId: 1, content: '원래 일기', status: 'PUBLIC', imgUrls: [], userId: 'a', isOwner: true,
      date: '2026-04-05', createdAt: '', updatedAt: '', comments: [],
    }), updateDiary: vi.fn() }));
    const React = await import('react');
    const { render, screen, fireEvent, act, cleanup } = await import('@testing-library/react');
    const { default: Provider } = await import('@/providers/ReactQueryProvider');
    const { default: RequireAuth } = await import('@/components/auth/RequireAuth');
    const { default: DiaryEditForm } = await import('@/components/diary/DiaryEditForm');
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    const { default: currentAxios } = await import('axios');
    vi.spyOn(currentAxios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    vi.spyOn(currentAxios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    try {
      render(React.createElement(Provider, null, React.createElement(RequireAuth, null,
        React.createElement(DiaryEditForm, { diaryId: 1 }))));
      const input = await screen.findByLabelText('일기 내용');
      fireEvent.change(input, { target: { value: '작성 중인 내용' } });
      await act(async () => { await refreshAccessToken(a); });
      const updated = { state: { isLoggedIn: true, user: { ...user, nickname: '새 이름' } }, version: 0 };
      localStorage.setItem('auth-storage', JSON.stringify(updated));
      await act(async () => {
        window.dispatchEvent(new StorageEvent('storage', { key: 'auth-storage', newValue: JSON.stringify(updated) }));
        await store.getState().checkAuth();
      });
      expect(screen.getByLabelText('일기 내용')).toBe(input);
      expect((input as HTMLTextAreaElement).value).toBe('작성 중인 내용');
      expect(store.getState()).toMatchObject({ authStatus: 'authenticated', isLoggedIn: true, user: { id: 'a', nickname: '새 이름' } });
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      cleanup(); vi.doUnmock('next/navigation'); vi.doUnmock('next/image'); vi.doUnmock('@/lib/api/diary');
    }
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

  it('정상 재발급 중 피드 커서는 잠금 뒤 새 인증으로 한 번만 전송한다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: api } = await import('@/lib/api/api');
    const { getFeedCursor } = await import('@/lib/api/feed');
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    let renew!: () => void;
    const reissue = vi.spyOn(axios, 'post').mockImplementation(async () => {
      await new Promise<void>(resolve => { renew = resolve; });
      return { headers: { authorization: 'Bearer renewed-a' } };
    });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK',
      data: { items: [], nextCursor: null, hasNext: false }, headers: {} }));
    api.defaults.adapter = adapter;
    const refresh = refreshAccessToken(a);
    await vi.waitFor(() => expect(reissue).toHaveBeenCalledTimes(1));
    const feed = getFeedCursor('friend-bucket');
    await Promise.resolve(); await Promise.resolve();
    expect(adapter).not.toHaveBeenCalled();
    renew();
    await refresh; await feed;
    expect(adapter).toHaveBeenCalledTimes(1);
    const config = adapter.mock.calls[0][0];
    expect(config.headers.Authorization).toBe('Bearer renewed-a');
    expect(config.authSession).toMatchObject({ id: a.id, revision: 1 });
    expect(config.params).toMatchObject({ cursor: 'friend-bucket', limit: 20 });
  });

  it('재발급 결과가 불명으로 끝나면 공개 피드는 익명으로 보낸다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: api } = await import('@/lib/api/api');
    const { getFeedCursor } = await import('@/lib/api/feed');
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 503 } });
    await expect(refreshAccessToken(a)).rejects.toThrow();
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK',
      data: { items: [], nextCursor: null, hasNext: false }, headers: {} }));
    api.defaults.adapter = adapter;
    await getFeedCursor();
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls[0][0].headers.Authorization).toBeUndefined();
    expect(adapter.mock.calls[0][0].authSession).toBeUndefined();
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

  it('전송된 일기 작성의 확정 201만 계정 전환 중에도 전달한다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: api } = await import('@/lib/api/api');
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    const pending: Array<{ config: any; finish: (status: number) => void }> = [];
    api.defaults.adapter = vi.fn(config => new Promise<AxiosResponse>(resolve => {
      pending.push({ config, finish: status => resolve({ config, status, statusText: 'OK', data: {}, headers: {} }) });
    }));
    const created = api.post('/diary', {}, { expectedUserId: 'a' });
    const other = api.post('/diary', {}, { expectedUserId: 'a' });
    const otherResult = expect(other).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    await ledger.commitAuthSession(b, a, true);
    pending[0].finish(201); pending[1].finish(200);
    await expect(created).resolves.toMatchObject({ status: 201 });
    await otherResult;
  });

  it('원장 불일치로 익명 확정 후 공개 경로만 자격 없이 허용한다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    await ledger.commitAuthSession(b, a, true); writeAuthSession(a);
    localStorage.setItem('auth-storage', JSON.stringify({
      state: { isLoggedIn: true, user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } }, version: 0,
    }));
    const { default: store } = await import('../authStore');
    const { default: api } = await import('@/lib/api/api');
    const { getFeedCursor } = await import('@/lib/api/feed');
    await store.getState().checkAuth();
    expect(store.getState().authStatus).toBe('anonymous');
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK',
      data: { items: [], nextCursor: null, hasNext: false }, headers: {} }));
    api.defaults.adapter = adapter;
    await api.get('/auth/email-domains');
    for (const path of ['/auth/send-verification/sign-up', '/auth/send-verification/password-reset',
      '/auth/verify-code', '/auth/password-reset']) await api.post(path, {});
    await getFeedCursor();
    await expect(api.get('/sse/notifications')).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).toHaveBeenCalledTimes(6);
    for (const [config] of adapter.mock.calls) {
      expect(config.headers.Authorization).toBeUndefined();
      expect(config.authSession).toBeUndefined();
    }
    expect(getAuthSession().id).toBe(a.id);
    expect(db.read()?.id).toBe(b.id);
  });


  it.each(['mismatch', 'unknown'] as const)('%s 상태에서 공개 경로와 메서드만 익명으로 허용한다', async mode => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    if (mode === 'mismatch') {
      await ledger.commitAuthSession(b, a, true); writeAuthSession(a);
      localStorage.setItem('auth-storage', JSON.stringify({
        state: { isLoggedIn: true, user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } }, version: 0,
      }));
      const { default: store } = await import('../authStore');
      await store.getState().checkAuth();
      expect(store.getState().authStatus).toBe('anonymous');
    } else {
      vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 503 } });
      const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
      await expect(refreshAccessToken(a)).rejects.toThrow();
    }
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', data: {}, headers: {} }));
    api.defaults.adapter = adapter;
    const gets = ['/auth/email', '/auth/email-domains', '/characters/fixed', '/search', '/diary',
      '/diary/42', '/comments', '/comments/12/replies', '/users/user-1/profile-preview'];
    const posts = ['/auth/signup/nickname-reservations', '/auth/send-verification/sign-up',
      '/auth/send-verification/password-reset', '/auth/verify-code', '/auth/password-reset'];
    for (const path of gets) await api.get(path);
    for (const path of posts) await api.post(path, {});
    expect(adapter).toHaveBeenCalledTimes(gets.length + posts.length);
    for (const [config] of adapter.mock.calls) {
      expect(config.headers.Authorization).toBeUndefined();
      expect(config.authSession).toBeUndefined();
    }
    for (const path of ['/auth/me', '/diary/user/a/monthly?year=2026&month=1', '/diary/user/a/gallery',
      '/diary/ai/generate', '/users/a', '/users/nickname/availability', '/sse/notifications', '/relation',
      '/characters/fixed/extra', '/comments/12', '/users/a/profile-preview/extra', '/auth/login', '/auth/signup']) {
      await expect(api.get(path)).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    }
    await expect(api.get('/diary/42', { notificationDetail: true })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(api.get('/diary/42', { guardFreshAuth: true })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    for (const path of ['/characters/fixed', '/search', '/diary', '/comments', '/auth/email-domains']) {
      await expect(api.post(path, {})).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    }
    await expect(api.patch('/diary/42', {})).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(api.delete('/comments/12')).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).toHaveBeenCalledTimes(gets.length + posts.length);
  });

  it('정상 갱신 중 공개 가입·조회 요청은 새 자격을 기다린다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: api } = await import('@/lib/api/api');
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    let renew!: () => void;
    const reissue = vi.spyOn(axios, 'post').mockImplementation(async () => {
      await new Promise<void>(resolve => { renew = resolve; });
      return { headers: { authorization: 'Bearer renewed-a' } };
    });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', data: {}, headers: {} }));
    api.defaults.adapter = adapter;
    const refresh = refreshAccessToken(a);
    await vi.waitFor(() => expect(reissue).toHaveBeenCalledTimes(1));
    const requests = [api.get('/characters/fixed'), api.post('/auth/signup/nickname-reservations', {}),
      api.get('/diary/42'), api.get('/comments/12/replies')];
    await Promise.resolve(); await Promise.resolve();
    expect(adapter).not.toHaveBeenCalled();
    renew(); await refresh; await Promise.all(requests);
    expect(adapter).toHaveBeenCalledTimes(4);
    for (const [config] of adapter.mock.calls) expect(config.headers.Authorization).toBe('Bearer renewed-a');
  });


  it('후보 확인 503 뒤 로그아웃 중 로컬 이벤트는 로그아웃을 재진입하지 않는다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: store } = await import('../authStore');
    store.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
    const reissue = vi.spyOn(axios, 'post').mockResolvedValue({ headers: { authorization: 'Bearer renewed-a' } });
    const me = vi.spyOn(axios, 'get').mockRejectedValue({ response: { status: 503 } });
    const { refreshAccessToken } = await import('@/lib/auth/tokenManager');
    await expect(refreshAccessToken(a)).rejects.toThrow();
    expect(getAuthSession().verificationPending).toBe(true);
    const { default: api } = await import('@/lib/api/api');
    let finish!: () => void;
    const adapter = vi.fn(async config => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { config, status: 204, statusText: 'No Content', data: undefined, headers: {} };
    });
    api.defaults.adapter = adapter;
    const { logout } = await import('@/lib/api/auth');
    const operation = logout();
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    const checks = me.mock.calls.length;
    window.dispatchEvent(new Event('piku-auth-session'));
    window.dispatchEvent(new Event('piku-auth-session'));
    await Promise.resolve(); await Promise.resolve();
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalledTimes(checks);
    finish(); await operation;
    expect(store.getState().authStatus).toBe('anonymous');
    expect(getAuthSession().token).toBeNull();
    expect(reissue).toHaveBeenCalledTimes(1);
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('중단된 일반 갱신은 잠금 해제 후 공개 요청만 익명으로 보낸다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const uncertain = { ...a, uncertain: true };
    await ledger.commitAuthSession(uncertain, a);
    const coordinator = await import('@/lib/auth/sessionCoordinator');
    let unlock!: () => void;
    const gate = new Promise<void>(resolve => { unlock = resolve; });
    const lock = vi.spyOn(coordinator, 'withAuthCookieLock').mockImplementation(async work => {
      await gate; return work();
    });
    const { default: api } = await import('@/lib/api/api');
    const adapter = vi.fn(async config => ({ config, status: 200, statusText: 'OK', data: {}, headers: {} }));
    api.defaults.adapter = adapter;
    const publicRequest = api.get('/characters/fixed');
    const protectedRequest = expect(api.get('/auth/me')).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
    expect(adapter).not.toHaveBeenCalled();
    unlock(); await publicRequest; await protectedRequest;
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls[0][0].headers.Authorization).toBeUndefined();
    expect(adapter.mock.calls[0][0].authSession).toBeUndefined();
    expect(getAuthSession()).toMatchObject({ id: a.id, uncertain: true });
  });


  it('부팅과 다른 탭의 중단 로그아웃 표시는 한 번만 서버에 인계한다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { markSessionLoggingOut } = await import('@/lib/auth/sessionCoordinator');
    markSessionLoggingOut(a, 'a');
    const { default: api } = await import('@/lib/api/api');
    let finish!: () => void;
    const adapter = vi.fn(async config => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { config, status: 204, statusText: 'No Content', data: undefined, headers: {} };
    });
    api.defaults.adapter = adapter;
    const { default: store } = await import('../authStore');
    await store.getState().checkAuth();
    await vi.waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
    const key = 'piku-auth-logout-v1:' + a.id;
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
    await Promise.resolve(); await Promise.resolve();
    expect(adapter).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => expect(getAuthSession().token).toBeNull());
    expect(store.getState().authStatus).toBe('anonymous');
    expect(adapter).toHaveBeenCalledTimes(1);
  });


  it('401 갱신 뒤 스냅샷 사이 계정이 바뀌면 이전 요청을 새 계정으로 보내지 않는다', async () => {
    const ledger = await import('@/lib/auth/sessionLedger');
    const a = newAuthSession('token-a', 'a'), b = newAuthSession('token-b', 'b');
    writeAuthSession(a); await ledger.commitAuthSession(a, a, true);
    const { default: api } = await import('@/lib/api/api');
    const coordinator = await import('@/lib/auth/sessionCoordinator');
    const manager = await import('@/lib/auth/tokenManager');
    vi.spyOn(manager, 'refreshAccessToken').mockImplementation(async () => {
      const renewed = { ...a, token: 'renewed-a', revision: 1 };
      await ledger.commitAuthSession(renewed, a, true);
      await ledger.commitAuthSession(b, renewed, true);
      vi.spyOn(coordinator, 'getAuthSession').mockReturnValueOnce(renewed);
      return 'renewed-a';
    });
    const sent: string[] = [];
    const adapter = vi.fn(async config => {
      sent.push(config.headers.Authorization);
      throw new AxiosError('Unauthorized', undefined, config, undefined,
        { config, status: 401, statusText: 'Unauthorized', data: {}, headers: {} });
    });
    api.defaults.adapter = adapter;
    await expect(api.patch('/sse/notifications')).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['Bearer token-a']);
  });


  it('기존 로그인 본인 조회가 지연돼도 공개 상세와 댓글만 익명으로 조회한다', async () => {
    const { default: store } = await import('../authStore');
    store.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
    localStorage.setItem('am', 'legacy-token');
    const { default: api } = await import('@/lib/api/api');
    const { getDiaryById } = await import('@/lib/api/diary');
    const { getRootComments, getReplies } = await import('@/lib/api/comment');
    let finish!: () => void;
    const sent: Array<{ url?: string; authorization: unknown }> = [];
    const adapter = vi.fn(async config => {
      sent.push({ url: config.url, authorization: config.headers.Authorization });
      if (config.url === '/auth/me') await new Promise<void>(resolve => { finish = resolve; });
      return { config, status: 200, statusText: 'OK', headers: {}, data: { user: { id: 'a',
        email: 'a@example.test', nickname: 'a', avatar: '' } } };
    });
    api.defaults.adapter = adapter;
    const checking = store.getState().checkAuth();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await getDiaryById(42);
    await getRootComments(42, 0, 10);
    await getReplies(12, 0, 10);
    expect(sent.slice(1)).toEqual([
      { url: '/diary/42', authorization: undefined },
      { url: '/comments', authorization: undefined },
      { url: '/comments/12/replies', authorization: undefined },
    ]);
    await expect(api.get('/diary/42', { notificationDetail: true })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(api.get('/diary/42', { guardFreshAuth: true })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(api.get('/diary/user/a/monthly')).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    await expect(api.patch('/diary/42', {})).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    expect(adapter).toHaveBeenCalledTimes(4);
    finish(); await checking;
  });

});
