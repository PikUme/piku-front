import { AUTH_TOKEN_KEY } from '@/lib/constants';

const SESSION_KEY = 'piku-auth-session-v1';
const LOCK_NAME = 'piku-auth-cookie-v1';
const LOGOUT_KEY = 'piku-auth-logout-v1:';

export interface AuthSession {
  id: string;
  revision: number;
  generation?: number;
  token: string | null;
  uncertain?: boolean;
  loggingOut?: boolean;
  failureId?: string;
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
  const raw = localStorage.getItem(SESSION_KEY);
  if (raw) {
    try {
      const session = JSON.parse(raw) as AuthSession;
      if (typeof session.id === 'string' && Number.isSafeInteger(session.revision) &&
          (typeof session.token === 'string' || session.token === null)) {
        return { ...session, loggingOut: localStorage.getItem(LOGOUT_KEY + session.id) === '1' || undefined };
      }
    } catch { /* 손상된 상태는 이전 토큰으로 복구하지 않는다. */ }
    return { id: 'invalid', revision: 0, token: null };
  }
  return { id: 'legacy', revision: 0, token: localStorage.getItem(AUTH_TOKEN_KEY),
    loggingOut: localStorage.getItem(LOGOUT_KEY + 'legacy') === '1' || undefined };
};

// 본체를 덮어쓰지 않는 세션별 표시다. 다른 탭의 새 로그인에는 영향을 주지 않는다.
export const markSessionLoggingOut = (session: AuthSession) => {
  localStorage.setItem(LOGOUT_KEY + session.id, '1');
  window.dispatchEvent?.(new Event('piku-auth-session'));
};

export const clearSessionLogoutMark = (session: AuthSession) =>
  localStorage.removeItem(LOGOUT_KEY + session.id);

export const sameSession = (a: AuthSession, b: AuthSession) =>
  a.id === b.id && (a.id !== 'legacy' || a.token === b.token || b.revision > a.revision);

export const writeAuthSession = (session: AuthSession) => {
  // 하나의 값을 세대와 토큰의 원자적인 기준으로 사용한다.
  const { loggingOut, ...stored } = session;
  if (loggingOut) localStorage.setItem(LOGOUT_KEY + session.id, '1');
  localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
  if (session.token) localStorage.setItem(AUTH_TOKEN_KEY, session.token);
  else localStorage.removeItem(AUTH_TOKEN_KEY);
  window.dispatchEvent?.(new Event('piku-auth-session'));
};

export const newAuthSession = (token: string | null): AuthSession => ({
  id: newId(), generation: (getAuthSession().generation ?? 0) + 1, revision: 0, token,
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
