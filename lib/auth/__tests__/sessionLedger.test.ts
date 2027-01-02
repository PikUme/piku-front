import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthSession, newAuthSession, writeAuthSession, type AuthSession } from '../sessionCoordinator';

const verify = vi.hoisted(() => vi.fn());
vi.mock('../verifyBearer', () => ({ verifyBearerUser: verify }));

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
});
