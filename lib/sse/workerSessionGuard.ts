import type { AuthSession } from '@/lib/auth/sessionCoordinator';

// 워커는 localStorage에 접근할 수 없으므로 공유 원장을 직접 확인한다.
const checkWorkerSession = async (session: AuthSession, suspension = false): Promise<boolean> => {
  if (typeof indexedDB === 'undefined' || !session.userId) return false;
  return new Promise(resolve => {
    const request = indexedDB.open('piku-auth-ledger-v1', 1);
    request.onupgradeneeded = () => { request.transaction?.abort(); };
    request.onerror = request.onblocked = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('sessions', 'readonly');
        const read = tx.objectStore('sessions').get('current');
        read.onsuccess = () => {
          const current = read.result as AuthSession | undefined;
          resolve(Boolean(current && current.id === session.id && current.userId === session.userId &&
            current.revision === session.revision && current.token === session.token &&
            !current.loggingOut && !current.failureId && (suspension
              ? (!current.uncertain && !current.transitioning) || (current.uncertain && current.transitioning)
              : !current.uncertain && !current.transitioning)));
        };
        tx.oncomplete = () => db.close();
        tx.onerror = tx.onabort = () => { db.close(); resolve(false); };
      } catch { db.close(); resolve(false); }
    };
  });
};

export const isWorkerSessionCurrent = (session: AuthSession) => checkWorkerSession(session);
export const isWorkerSessionSuspensionCurrent = (session: AuthSession) => checkWorkerSession(session, true);
