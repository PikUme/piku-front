import { AUTH_TOKEN_KEY } from '@/lib/constants';


const SESSION_KEY = 'piku-auth-session-v1';
const LOCK_NAME = 'piku-auth-cookie-v1';
const LOGOUT_KEY = 'piku-auth-logout-v1:';
const pendingLogouts = new Map<string, string | undefined>();
let loginAttempts = 0;
export const isLoginAttemptPending = () => loginAttempts > 0;
export const beginLocalLoginAttempt = () => {
  loginAttempts++;
  window.dispatchEvent?.(new Event('piku-auth-session'));
  return () => {
    loginAttempts--;
    window.dispatchEvent?.(new Event('piku-auth-session'));
  };
};

export interface AuthSession {
  id: string;
  revision: number;
  generation?: number;
  token: string | null;
  uncertain?: boolean;
  transitioning?: boolean;
  loggingOut?: boolean;
  failureId?: string;
  userId?: string;
  legacySourceFingerprint?: string;
  verificationPending?: boolean;
}

export class AuthSessionChangedError extends Error {
  constructor() {
    super('인증 계정이 변경되었습니다.');
    this.name = 'AuthSessionChangedError';
  }
}

const newId = () => globalThis.crypto?.randomUUID?.() ??
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// 기존 로그인은 첫 갱신 시 같은 세션으로 이어진다.
export const getAuthSession = (): AuthSession => {
  if (typeof window === 'undefined') return { id: 'anonymous', revision: 0, token: null };
  try {
  const raw = localStorage.getItem(SESSION_KEY);
  if (raw) {
    try {
      const session = JSON.parse(raw) as AuthSession;
      if (typeof session.id === 'string' && Number.isSafeInteger(session.revision) &&
          (typeof session.token === 'string' || session.token === null)) {
        return { ...session, loggingOut: (pendingLogouts.has(session.id) || localStorage.getItem(LOGOUT_KEY + session.id) !== null) || undefined };
      }
    } catch { /* 손상된 상태는 이전 토큰으로 복구하지 않는다. */ }
    return { id: 'invalid', revision: 0, token: null };
  }
  const token = localStorage.getItem(AUTH_TOKEN_KEY);
  return { id: 'legacy', revision: 0, token,
    loggingOut: (pendingLogouts.has('legacy') || localStorage.getItem(LOGOUT_KEY + 'legacy') !== null) || undefined };
  } catch { return { id: 'invalid', revision: 0, token: null }; }
};

// 본체를 덮어쓰지 않는 세션별 표시다. 다른 탭의 새 로그인에는 영향을 주지 않는다.
export const getLogoutOwner = (session: AuthSession): string | undefined => {
  if (pendingLogouts.has(session.id)) return pendingLogouts.get(session.id);
  try {
    const value = JSON.parse(localStorage.getItem(LOGOUT_KEY + session.id) ?? 'null');
    return typeof value?.userId === 'string' && value.userId.trim() ? value.userId : undefined;
  } catch { return undefined; }
};

export const markSessionLoggingOut = (session: AuthSession, userId?: string) => {
  const owner = getLogoutOwner(session) ?? userId;
  pendingLogouts.set(session.id, owner);
  try { localStorage.setItem(LOGOUT_KEY + session.id, JSON.stringify({ userId: owner })); } catch { /* 이 탭에서 로그아웃 의도를 유지한다. */ }
  window.dispatchEvent?.(new Event('piku-auth-session'));
};

export const clearSessionLogoutMark = (session: AuthSession) => {
  pendingLogouts.delete(session.id);
  try { localStorage.removeItem(LOGOUT_KEY + session.id); } catch { /* 저장소 오류 */ }
};

export const sameSession = (a: AuthSession, b: AuthSession) => {
  if (a.id === b.id) return a.id !== 'legacy' || a.token === b.token || b.revision > a.revision;
  if (a.id === 'legacy' && a.legacySourceFingerprint && b.legacySourceFingerprint) return a.legacySourceFingerprint === b.legacySourceFingerprint;
  if (b.id === 'legacy' && b.legacySourceFingerprint && a.legacySourceFingerprint) return b.legacySourceFingerprint === a.legacySourceFingerprint;
  return false;
};

export const writeAuthSession = (session: AuthSession) => {
  // 하나의 값을 세대와 토큰의 원자적인 기준으로 사용한다.
  const { loggingOut, ...stored } = session;
  if (loggingOut && localStorage.getItem(LOGOUT_KEY + session.id) === null) markSessionLoggingOut(session);
  const serialized = JSON.stringify(stored);
  localStorage.setItem(SESSION_KEY, serialized);
  try {
    if (session.token) localStorage.setItem(AUTH_TOKEN_KEY, session.token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch (error) {
    // 두 번째 저장이 실패하면 새 사본과 구 토큰 모두 다음 문서에서 선택되지 않게 한다.
    // 잠금 중에도 다른 세션이 관찰되면 그 사본은 보존한다.
    try {
      if (localStorage.getItem(SESSION_KEY) === serialized) {
        const invalid = JSON.stringify({ id: 'invalid', revision: 0, token: null, generation: session.generation });
        try {
          localStorage.setItem(SESSION_KEY, invalid);
          if (localStorage.getItem(SESSION_KEY) === invalid) localStorage.removeItem(AUTH_TOKEN_KEY);
        } catch {
          // 무효 표시를 쓸 수 없으면 구 토큰부터 제거한 뒤 본인 사본만 삭제한다.
          if (localStorage.getItem(SESSION_KEY) === serialized) {
            localStorage.removeItem(AUTH_TOKEN_KEY);
            if (localStorage.getItem(SESSION_KEY) === serialized && localStorage.getItem(AUTH_TOKEN_KEY) === null)
              localStorage.removeItem(SESSION_KEY);
          }
        }
      }
    } catch { /* 저장소 자체가 중단되면 이 문서의 원장에서도 사용을 막는다. */ }
    window.dispatchEvent?.(new Event('piku-auth-session'));
    throw error;
  }
  window.dispatchEvent?.(new Event('piku-auth-session'));
};

export const newAuthSession = (token: string | null, userId?: string): AuthSession => ({
  id: newId(), generation: (getAuthSession().generation ?? 0) + 1, revision: 0, token, ...(userId ? { userId } : {}),
});

export const getDeviceId = () =>
  typeof window === 'undefined' ? null : localStorage.getItem('deviceId');

// Web Locks가 없는 브라우저는 IndexedDB의 동일 저장소 쓰기 트랜잭션으로
// 탭 사이를 직렬화한다. 작업이 끝날 때까지 요청을 유지한다.
const withIndexedDbLock = <T>(work: () => Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('브라우저에서 인증 동기화를 사용할 수 없습니다.'));
      return;
    }
    const opening = indexedDB.open(LOCK_NAME, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('lock');
    opening.onerror = () => reject(opening.error);
    opening.onblocked = () => reject(new Error('인증 동기화를 시작할 수 없습니다.'));
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction('lock', 'readwrite');
      const store = tx.objectStore('lock');
      let done = false;
      let result: T;
      let failure: unknown;
      const keepAlive = () => {
        const request = store.get('owner');
        request.onsuccess = () => {
          if (!done) keepAlive();
        };
      };
      const acquire = store.get('owner');
      acquire.onsuccess = () => {
        keepAlive();
        Promise.resolve().then(work).then(
          value => { result = value; done = true; },
          error => { failure = error; done = true; },
        );
      };
      tx.oncomplete = () => { db.close(); if (failure !== undefined) reject(failure); else resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error ?? new Error('인증 동기화가 중단되었습니다.')); };
    };
  });

export const withAuthCookieLock = <T>(work: () => Promise<T>): Promise<T> => {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(LOCK_NAME, () => work());
  }
  return withIndexedDbLock(work);
};
