import type { AuthSession } from '@/lib/auth/sessionCoordinator';
import type {
  SseTabToWorkerMessage,
  SseWorkerToTabMessage,
} from './sharedWorkerProtocol';

interface SseSharedWorkerConnectionOptions {
  token: string;
  session?: AuthSession;
  serverUrl: string;
  onFailure?: () => void;
  onExpired?: () => void;
  onMessage: (message: SseWorkerToTabMessage) => void;
}

interface SseSharedWorkerConnection {
  clientId: string;
  notifyVisible: (token: string | null, session?: AuthSession) => void;
  postSessionChanged: (session: AuthSession) => void;
  suspendSession: (session: AuthSession) => void;
  postTokenRefreshSucceeded: (token: string, session?: AuthSession, requestId?: number) => void;
  postTokenRefreshFailed: (hasAccessToken: boolean, session?: AuthSession, requestId?: number) => void;
  dispose: () => void;
}

let activePort: MessagePort | null = null;
let activeClientId: string | null = null;

export const isMobileBrowserForSseWorkerFallback = () => {
  if (typeof navigator === 'undefined') {
    return false;
  }

  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
};

const createClientId = () => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const postToActiveWorker = (message: SseTabToWorkerMessage) => {
  activePort?.postMessage(message);
};

export const publishUnreadCountToSseWorker = (count: number, sessionId: string, expectedCount?: number, changeId?: string) => {
  if (!activeClientId) {
    return;
  }

  postToActiveWorker({
    type: 'UNREAD_COUNT_CHANGED',
    clientId: activeClientId,
    sessionId,
    count,
    expectedCount,
    changeId,
  });
};

export const requestUnreadSnapshot = (sessionId: string) => {
  if (activeClientId) postToActiveWorker({ type: 'REFRESH_UNREAD_COUNT', clientId: activeClientId, sessionId });
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('piku-notification-resync', { detail: sessionId }));
};

export const createSseSharedWorkerConnection = ({
  token,
  session,
  serverUrl,
  onMessage,
  onFailure,
  onExpired,
}: SseSharedWorkerConnectionOptions): SseSharedWorkerConnection | null => {
  if (
    typeof window === 'undefined' ||
    !session?.userId || session.loggingOut || session.uncertain ||
    !('SharedWorker' in window) ||
    isMobileBrowserForSseWorkerFallback()
  ) {
    return null;
  }

  try {
    const worker = new SharedWorker(
      new URL('./sse.shared-worker.ts', import.meta.url),
      {
        name: `piku-sse-v2:${encodeURIComponent(session!.id)}:${encodeURIComponent(serverUrl)}:${encodeURIComponent(session!.userId ?? '')}`,
        type: 'module',
      },
    );
    const { port } = worker;
    const clientId = createClientId();

    let disposed = false;
    let ready = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const fail = () => {
      if (disposed) return;
      dispose();
      onFailure?.();
    };
    const timer = setTimeout(fail, 5000);
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      if (heartbeat) clearInterval(heartbeat);
      worker.onerror = null;
      port.onmessage = null;
      port.onmessageerror = null;
      port.postMessage({ type: 'DISCONNECT', clientId });
      if (activePort === port) { activePort = null; activeClientId = null; }
      port.close();
    };
    worker.onerror = fail;
    port.onmessageerror = fail;
    port.onmessage = (event: MessageEvent<SseWorkerToTabMessage>) => {
      if (disposed) return;
      if (event.data.type === 'PORT_EXPIRED') { dispose(); onExpired?.(); return; }
      if (event.data.type === 'PORT_REJECTED') { fail(); return; }
      if (event.data.type === 'READY') {
        if (ready) return;
        ready = true; clearTimeout(timer);
        activePort = port;
        activeClientId = clientId;
        heartbeat = setInterval(() => port.postMessage({ type: 'PING', clientId }), 30000);
        return;
      }
      if (ready) onMessage(event.data);
    };
    port.start();
    port.postMessage({
      type: 'CONNECT',
      clientId,
      token,
      serverUrl,
      ...(session ? { session } : {}),
    } satisfies SseTabToWorkerMessage);

    return {
      clientId,
      notifyVisible: (visibleToken, currentSession) => {
        port.postMessage({
          type: 'VISIBILITY_VISIBLE',
          clientId,
          token: visibleToken,
          ...(currentSession ? { session: currentSession } : {}),
        } satisfies SseTabToWorkerMessage);
      },
      suspendSession: (currentSession) => {
        port.postMessage({ type: 'SUSPEND_SESSION', clientId, session: currentSession } satisfies SseTabToWorkerMessage);
      },
      postSessionChanged: (currentSession) => {
        port.postMessage({
          type: 'SESSION_CHANGED',
          clientId,
          session: currentSession,
        } satisfies SseTabToWorkerMessage);
      },
      postTokenRefreshSucceeded: (newToken, currentSession, requestId) => {
        port.postMessage({
          type: 'TOKEN_REFRESHED', requestId,
          clientId,
          token: newToken,
          ...(currentSession ? { session: currentSession } : {}),
        } satisfies SseTabToWorkerMessage);
      },
      postTokenRefreshFailed: (hasAccessToken, currentSession, requestId) => {
        port.postMessage({
          type: 'TOKEN_REFRESH_FAILED', requestId,
          ...(currentSession ? { session: currentSession } : {}),
          clientId,
          hasAccessToken,
        } satisfies SseTabToWorkerMessage);
      },
      dispose,
    };
  } catch {
    activePort = null;
    activeClientId = null;
    return null;
  }
};
