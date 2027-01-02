import { getAuthSession, sameSession, writeAuthSession, AuthSessionChangedError, type AuthSession } from './sessionCoordinator';
import { verifyBearerUser } from './verifyBearer';

const DB = 'piku-auth-ledger-v1';
let tabRecord: AuthSession | null = null;
let tabVerified = false;
let sharedUnavailable = typeof indexedDB === 'undefined';
const equal = (a: AuthSession, b: AuthSession) => sameSession(a, b) &&
  a.revision === b.revision && a.token === b.token && a.userId === b.userId &&
  !!a.uncertain === !!b.uncertain && !!a.transitioning === !!b.transitioning &&
  a.failureId === b.failureId;

const open = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open(DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('sessions');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('인증 저장소를 사용할 수 없습니다.'));
});

const transact = async (expected?: AuthSession, next?: AuthSession): Promise<AuthSession | null> => {
  if (sharedUnavailable) {
    if (next && expected) {
      if ((tabRecord && !equal(tabRecord, expected)) || (!tabRecord && !equal(getAuthSession(), expected))) throw new AuthSessionChangedError();
      if (tabRecord?.loggingOut && !next.loggingOut && next.token) throw new AuthSessionChangedError();
      tabRecord = next;
    }
    return tabRecord;
  }
  let db: IDBDatabase;
  try { db = await open(); }
  catch {
    sharedUnavailable = true;
    tabRecord = null;
    tabVerified = false;
    return transact(expected, next);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', next ? 'readwrite' : 'readonly');
    const store = tx.objectStore('sessions');
    const request = store.get('current');
    let result: AuthSession | null = null;
    let failure: Error | undefined;
    request.onsuccess = () => {
      result = request.result as AuthSession | undefined ?? null;
      if (next && expected) {
        if ((result && (!equal(result, expected) || (result.loggingOut && !next.loggingOut && next.token))) ||
            (!result && !equal(getAuthSession(), expected))) {
          failure = new AuthSessionChangedError();
          tx.abort();
          return;
        }
        store.put(next, 'current');
        result = next;
      }
    };
    tx.oncomplete = () => { db.close(); resolve(result); };
    tx.onabort = tx.onerror = () => { db.close(); reject(failure ?? tx.error ?? new Error('인증 저장에 실패했습니다.')); };
  });
};

export const hasSharedSessionLedger = () => !sharedUnavailable;

// 쿠키 변경 잠금 안에서 호출한다. 원장과 브라우저 사본이 다르면 자격을 사용하지 않는다.
export const commitAuthSession = async (next: AuthSession, expected: AuthSession, verified = false) => {
  const previous = tabRecord;
  await transact(expected, next);
  if (sharedUnavailable) {
    tabVerified = verified || Boolean(tabVerified && previous && previous.id === next.id &&
      previous.revision === next.revision && previous.token === next.token);
  }
  try { writeAuthSession(next); }
  catch (error) {
    const invalid = { id: 'invalid', revision: 0, token: null };
    try { await transact(next, invalid); } catch { /* 원장 확인 실패 시에도 자격을 사용하지 않는다. */ }
    throw error;
  }
};

// 기존 로그인은 본인 조회로 확인한 뒤에만 원장에 이행한다.
export const verifyNotificationSession = async (expected: AuthSession, userId: string): Promise<AuthSession> => {
  if (!expected.token || expected.loggingOut || expected.uncertain || expected.transitioning ||
      (expected.userId && expected.userId !== userId)) throw new AuthSessionChangedError();
  const record = await transact();
  if (record) {
    if (record.loggingOut) throw new AuthSessionChangedError();
    if (!equal(record, expected) || !equal(getAuthSession(), expected)) throw new AuthSessionChangedError();
    if (record.userId === userId && (!sharedUnavailable || tabVerified)) return expected;
  }
  await verifyBearerUser(expected.token, userId);
  const { withAuthCookieLock, newAuthSession } = await import('./sessionCoordinator');
  return withAuthCookieLock(async () => {
    if (!equal(getAuthSession(), expected)) throw new AuthSessionChangedError();
    const latest = await transact();
    if (latest) {
      if (latest.loggingOut) throw new AuthSessionChangedError();
      if (!equal(latest, expected)) throw new AuthSessionChangedError();
      if (latest.userId === userId && (!sharedUnavailable || tabVerified)) return latest;
    }
    const next = expected.userId ? expected : newAuthSession(expected.token, userId);
    await commitAuthSession(next, expected, true);
    return next;
  });
};

export const assertNotificationSession = async (expected: AuthSession, userId: string) => {
  const record = await transact();
  if (!record || record.loggingOut || (sharedUnavailable && !tabVerified) || !equal(record, expected) || !equal(getAuthSession(), expected) ||
      expected.userId !== userId || getAuthSession().loggingOut || expected.uncertain ||
      expected.transitioning || expected.failureId) throw new AuthSessionChangedError();
};

// 로그아웃 의도는 서버 응답 전에 워커 원장에도 반영한다.
export const markLedgerLoggingOut = async (session: AuthSession) => {
  await transact(session, { ...session, loggingOut: true });
};

// 일반 요청도 브라우저 사본이 공유 원장의 현재 자격과 일치해야 한다.
export const assertSessionCurrent = async (expected: AuthSession, allowUnrecorded = false) => {
  const record = await transact();
  if ((record?.loggingOut && !allowUnrecorded) || !equal(getAuthSession(), expected) || (sharedUnavailable && !tabVerified && !allowUnrecorded) ||
      (record ? !equal(record, expected) : !allowUnrecorded))
    throw new AuthSessionChangedError();
};
