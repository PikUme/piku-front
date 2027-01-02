import { getAuthSession, newAuthSession, sameSession, writeAuthSession, AuthSessionChangedError, type AuthSession } from './sessionCoordinator';
import { legacyFingerprint } from './legacyFingerprint';
import { verifyBearerUser } from './verifyBearer';

const DB = 'piku-auth-ledger-v1';
// 공유 저장소가 없을 때도 문서가 처음 본 세션을 기준으로 삼는다.
const initialTabRecord = getAuthSession();
let tabRecord: AuthSession | null = null;
let tabVerified = false;
let sharedUnavailable = typeof indexedDB === 'undefined';
if (sharedUnavailable) tabRecord = initialTabRecord;
const equal = (a: AuthSession, b: AuthSession) => sameSession(a, b) &&
  a.revision === b.revision && a.token === b.token && a.userId === b.userId &&
  !!a.uncertain === !!b.uncertain && !!a.transitioning === !!b.transitioning &&
  a.failureId === b.failureId && !!a.verificationPending === !!b.verificationPending;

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
    // 공유 원장 사용 중 관찰한 최신 세대와 종료 표시를 유지한다.
    tabRecord ??= initialTabRecord;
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
    const remember = () => {
      if (result) {
        if (!tabRecord || !equal(tabRecord, result) || !!tabRecord.loggingOut !== !!result.loggingOut) tabVerified = false;
        tabRecord = result;
      }
    };
    tx.oncomplete = () => { remember(); db.close(); resolve(result); };
    tx.onabort = tx.onerror = () => {
      // 비교 실패에서 확인한 원장도 이후 저장소 장애의 기준으로 사용한다.
      if (failure) remember();
      db.close();
      reject(failure ?? tx.error ?? new Error('인증 저장에 실패했습니다.'));
    };
  });
};

export const hasSharedSessionLedger = () => !sharedUnavailable;

// 쿠키 변경 잠금 안에서 호출한다. 원장과 브라우저 사본이 다르면 자격을 사용하지 않는다.
export const commitAuthSession = async (next: AuthSession, expected: AuthSession, verified = false, isCurrent: () => boolean = () => true) => {
  const previous = tabRecord;
  if (!isCurrent()) throw new AuthSessionChangedError();
  await transact(expected, next);
  if (!isCurrent()) {
    // 저장 중 화면을 떠났으면 동일 세션과 버전일 때만 이전 상태로 복구한다.
    try { await transact(next, expected); } catch { /* 새 세션은 보존한다. */ }
    throw new AuthSessionChangedError();
  }
  tabVerified = verified || Boolean(tabVerified && previous && previous.id === next.id &&
    previous.revision === next.revision && previous.token === next.token);
  try { writeAuthSession(next); }
  catch (error) {
    tabVerified = false;
    // 익명 상태에서 첫 사본 저장만 실패했다면 전송 전 상태로 되돌린다.
    // 기존 유효 자격이나 바뀐 사본은 복원하지 않는다.
    const mirror = getAuthSession();
    const recovery = !next.token && !expected.token && !expected.loggingOut && equal(mirror, expected)
      ? expected : { id: 'invalid', revision: 0, token: null, generation: next.generation };
    try { await transact(next, recovery); } catch { /* 다른 세션은 보존한다. */ }
    throw error;
  }
};

// 명시적 로그인은 잠금 안에서 원장을 기준으로 새 시도를 시작한다.
export const beginLoginSession = async (): Promise<{ previous: AuthSession | null; snapshot: AuthSession }> => {
  const record = await transact();
  const mirror = getAuthSession();
  const previous = record && equal(record, mirror) && record.token && record.userId &&
    !record.loggingOut && !mirror.loggingOut && !record.uncertain && !record.transitioning && !record.failureId ? record : null;
  // 사본이 오래되었거나 저장에 실패한 경우 이전 자격을 복원 후보로 사용하지 않는다.
  const snapshot = previous
    ? { ...previous, uncertain: true, transitioning: true }
    : { ...newAuthSession(null), generation: Math.max(record?.generation ?? 0, mirror.generation ?? 0) + 1 };
  await commitAuthSession(snapshot, record ?? mirror);
  return { previous, snapshot };
};

// 해당 자격으로 성공한 본인 조회를 원장에 반영한다.
export const recordVerifiedSession = async (expected: AuthSession, userId: string): Promise<AuthSession> => {
  if (!expected.token || !userId || expected.loggingOut || expected.uncertain || expected.transitioning ||
      expected.failureId || (expected.userId && expected.userId !== userId)) throw new AuthSessionChangedError();
  const { withAuthCookieLock } = await import('./sessionCoordinator');
  return withAuthCookieLock(async () => {
    if (!equal(getAuthSession(), expected)) throw new AuthSessionChangedError();
    const latest = await transact();
    if (latest && (latest.loggingOut || !equal(latest, expected))) throw new AuthSessionChangedError();
    const next = expected.id === 'legacy'
      ? { ...newAuthSession(expected.token, userId), legacySourceFingerprint: await legacyFingerprint(expected.token) }
      : expected.userId ? expected : newAuthSession(expected.token, userId);
    await commitAuthSession(next, expected, true);
    return next;
  });
};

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
  return recordVerifiedSession(expected, userId);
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
  // 이전 저장 실패로 남은 무효 원장은 익명 사본에서 명시적으로 시작하는 가입만 복구할 수 있다.
  const recoverAnonymous = allowUnrecorded && record?.id === 'invalid' && !record.token &&
    !record.loggingOut && !expected.token && !expected.loggingOut &&
    (expected.id === 'legacy' || expected.id === 'invalid');
  if ((record?.loggingOut && !allowUnrecorded) || !equal(getAuthSession(), expected) || (sharedUnavailable && !tabVerified && !allowUnrecorded) ||
      (record ? !equal(record, expected) && !recoverAnonymous : !allowUnrecorded))
    throw new AuthSessionChangedError();
};
