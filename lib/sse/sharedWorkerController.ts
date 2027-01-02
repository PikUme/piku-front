import { freshSseUrl } from './freshUrl';
import type { AuthSession } from '@/lib/auth/sessionCoordinator';
import type {
  SseTabToWorkerMessage,
  SseWorkerToTabMessage,
} from './sharedWorkerProtocol';

const INITIAL_RECONNECT_DELAY = 3000;
const MAX_RECONNECT_DELAY = 30000;
const MAX_TRANSPORT_ERROR_AUTO_RECONNECTS = 3;
const EVENT_SOURCE_CLOSED = 2;
const HEARTBEAT_TIMEOUT = 86400000;
const TOKEN_REFRESH_RESPONSE_TIMEOUT = 10000;

export interface SseWorkerMessagePort {
  onmessage: ((event: { data: SseTabToWorkerMessage }) => void) | null;
  postMessage: (message: SseWorkerToTabMessage) => void;
  start: () => void;
  close?: () => void;
}

export interface SseEventSourceLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  readyState: number;
  close: () => void;
}

interface SseEventSourceOptions {
  headers: Record<string, string>;
  withCredentials: boolean;
  heartbeatTimeout: number;
}

interface CreateControllerOptions {
  isSessionCurrent?: (session: AuthSession) => Promise<boolean>;
  createEventSource: (
    url: string,
    options: SseEventSourceOptions,
  ) => SseEventSourceLike;
}

interface PortState {
  clientId: string | null;
  port: SseWorkerMessagePort;
  lease?: ReturnType<typeof setTimeout>;
}

const getSseErrorStatus = (event: unknown): number | undefined => {
  if (typeof event !== 'object' || event === null || !('status' in event)) {
    return undefined;
  }

  return (event as { status?: number }).status;
};

const isAuthErrorStatus = (status: number | undefined): boolean =>
  status === 401 || status === 403;

// 메시지의 구조화 복제로 객체가 바뀌어도 같은 자격인지 비교한다.
const sameCredential = (a?: AuthSession, b?: AuthSession) => Boolean(a && b &&
  a.id === b.id && a.userId === b.userId && a.revision === b.revision && a.token === b.token &&
  !!a.loggingOut === !!b.loggingOut && !!a.uncertain === !!b.uncertain &&
  !!a.transitioning === !!b.transitioning && a.failureId === b.failureId);

const normalizeUnreadCount = (count: number): number =>
  Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;

export const createSseSharedWorkerController = ({
  createEventSource,
  isSessionCurrent,
}: CreateControllerOptions) => {
  const ports = new Map<SseWorkerMessagePort, PortState>();
  let token: string | null = null;
  let session: AuthSession | undefined;
  const isOlderSession = (incoming?: AuthSession) => Boolean(incoming && session &&
    ((incoming.generation ?? 0) < (session.generation ?? 0) ||
     (incoming.id === session.id && (incoming.revision < session.revision ||
       (session.loggingOut && !incoming.loggingOut)))));
  let serverUrl: string | null = null;
  let eventSource: SseEventSourceLike | null = null;
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelay = INITIAL_RECONNECT_DELAY;
  let transportErrorCount = 0;
  let isFirstMessage = true;
  let unreadCount: number | null = null;
  let isRefreshingToken = false;
  let refreshSequence = 0;
  let activeRefreshId: number | null = null;
  let refreshPort: SseWorkerMessagePort | null = null;
  let refreshTimeout: ReturnType<typeof setTimeout> | null = null;

  const postToPort = (
    port: SseWorkerMessagePort,
    message: SseWorkerToTabMessage,
  ) => {
    port.postMessage(message);
  };

  const broadcast = (message: SseWorkerToTabMessage) => {
    ports.forEach(({ port, clientId }) => { if (clientId !== null) postToPort(port, message); });
  };

  const clearReconnectTimeout = () => {
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = null;
    }
  };

  const clearRefreshTimeout = () => {
    if (refreshTimeout) {
      clearTimeout(refreshTimeout);
      refreshTimeout = null;
    }
  };

  const closeEventSource = () => {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };

  const adoptSession = (incoming?: AuthSession) => {
    if (!incoming || !session ||
        (incoming.id === session.id && incoming.revision === session.revision &&
         Boolean(incoming.loggingOut) === Boolean(session.loggingOut))) return;
    const accountChanged = incoming.id !== session.id || Boolean(incoming.loggingOut) !== Boolean(session.loggingOut);
    isRefreshingToken = false;
    refreshPort = null;
    clearRefreshTimeout();
    clearReconnectTimeout();
    closeEventSource();
    if (accountChanged) {
      unreadCount = null;
      broadcast({ type: 'SET_UNREAD_COUNT', count: 0 });
    }
  };

  const hasConnectedPort = () =>
    Array.from(ports.values()).some(({ clientId }) => clientId !== null);

  const connectNow = () => {
    if (!token || session?.loggingOut || !serverUrl || !hasConnectedPort() || isRefreshingToken) {
      return;
    }

    if (eventSource && eventSource.readyState !== EVENT_SOURCE_CLOSED) {
      return;
    }

    const sseUrl = `${serverUrl}/sse/subscribe`;
    eventSource = createEventSource(freshSseUrl(sseUrl), {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      withCredentials: true,
      heartbeatTimeout: HEARTBEAT_TIMEOUT,
    });
    isFirstMessage = true;

    const source = eventSource;
    eventSource.onopen = () => {
      if (eventSource !== source) return;
      reconnectDelay = INITIAL_RECONNECT_DELAY;
      transportErrorCount = 0;
    };

    const receiveMessage = (event: { data: string }) => {
      if (eventSource !== source) return;
      if (isFirstMessage) {
        const nextCount = parseInt(event.data, 10);
        if (Number.isSafeInteger(nextCount) && nextCount >= 0 && /^\d+$/.test(event.data)) {
          unreadCount = normalizeUnreadCount(nextCount);
          broadcast({ type: 'SET_UNREAD_COUNT', count: unreadCount });
          isFirstMessage = false;
        }
        return;
      }

      if (unreadCount === null) return;

      unreadCount += 1;
      broadcast({ type: 'SET_UNREAD_COUNT', count: unreadCount });
    };

    let messageQueue = Promise.resolve();
    eventSource.onmessage = event => {
      if (!isSessionCurrent || !session) { receiveMessage(event); return; }
      const owner = session;
      // 초기 배지와 후속 증가의 순서를 원장 확인 지연 중에도 유지한다.
      messageQueue = messageQueue.then(async () => {
        const valid = await isSessionCurrent(owner);
        if (valid && sameCredential(session, owner) && eventSource === source) receiveMessage(event);
      }).catch(() => {});
    };

    eventSource.onerror = (event) => {
      if (eventSource !== source) return;
      closeEventSource();

      const status = getSseErrorStatus(event);
      if (isAuthErrorStatus(status)) {
        requestTokenRefresh();
        return;
      }

      if (status === undefined) {
        transportErrorCount += 1;
        if (transportErrorCount >= MAX_TRANSPORT_ERROR_AUTO_RECONNECTS) {
          return;
        }
      } else {
        transportErrorCount = 0;
      }

      scheduleReconnect();
    };
  };

  let pendingConnection = 0;
  const connect = () => {
    if (!isSessionCurrent) { connectNow(); return; }
    const owner = session;
    const attempt = ++pendingConnection;
    if (!owner || owner.loggingOut || owner.uncertain) return;
    void isSessionCurrent(owner).then(valid => {
      if (attempt !== pendingConnection || !sameCredential(session, owner)) return;
      if (valid) connectNow();
      else { clearReconnectTimeout(); clearRefreshTimeout(); closeEventSource(); token = null; }
    }).catch(() => { if (attempt === pendingConnection) { closeEventSource(); token = null; } });
  };

  const scheduleReconnect = () => {
    clearReconnectTimeout();
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
    reconnectTimeout = setTimeout(() => {
      reconnectTimeout = null;
      connect();
    }, delay);
  };

  const requestTokenRefresh = (excludedPort?: SseWorkerMessagePort) => {
    if (isRefreshingToken) {
      return;
    }

    const nextRefreshPort = Array.from(ports.values()).find(
      ({ clientId, port }) => clientId !== null && port !== excludedPort,
    )?.port;

    if (!nextRefreshPort) {
      return;
    }

    isRefreshingToken = true;
    refreshPort = nextRefreshPort;
    const requestId = ++refreshSequence;
    activeRefreshId = requestId;
    clearRefreshTimeout();
    refreshTimeout = setTimeout(() => {
      if (activeRefreshId !== requestId) return;
      const timedOutPort = refreshPort;
      isRefreshingToken = false;
      refreshPort = null;
      refreshTimeout = null;
      requestTokenRefresh(timedOutPort ?? undefined);
    }, TOKEN_REFRESH_RESPONSE_TIMEOUT);
    postToPort(nextRefreshPort, { type: 'REQUEST_TOKEN_REFRESH', requestId, ...(session ? { session } : {}) });
  };

  const applyUnreadCount = (count: number) => {
    unreadCount = normalizeUnreadCount(count);
    broadcast({ type: 'SET_UNREAD_COUNT', count: unreadCount });
  };

  const removePort = (port: SseWorkerMessagePort) => {
    const lease = ports.get(port)?.lease;
    if (lease) clearTimeout(lease);
    ports.delete(port);
    if (refreshPort === port) {
      isRefreshingToken = false;
      refreshPort = null;
      clearRefreshTimeout();
      requestTokenRefresh(port);
    }

    if (!hasConnectedPort()) {
      clearReconnectTimeout();
      clearRefreshTimeout();
      closeEventSource();
      token = null;
      session = undefined;
      serverUrl = null;
      unreadCount = null;
      isRefreshingToken = false;
      refreshPort = null;
      transportErrorCount = 0;
      reconnectDelay = INITIAL_RECONNECT_DELAY;
    }
  };

  const renewLease = (port: SseWorkerMessagePort) => {
    const state = ports.get(port);
    if (!state) return;
    if (state.lease) clearTimeout(state.lease);
    state.lease = setTimeout(() => {
      postToPort(port, { type: 'PORT_EXPIRED' });
      removePort(port);
    }, 300000);
  };

  const handleMessage = (
    port: SseWorkerMessagePort,
    message: SseTabToWorkerMessage,
  ) => {
    const state = ports.get(port);
    if (!state) return;
    // 최초 연결의 로그인 세션과 서버만 이 워커가 소유한다.
    if (message.type === 'CONNECT') {
      if (!message.session?.userId || message.token !== message.session.token || message.session.loggingOut || message.session.uncertain ||
          (session && (message.session.id !== session.id || message.session.userId !== session.userId ||
            (message.session.revision === session.revision && message.session.token !== session.token) ||
            message.serverUrl !== serverUrl))) return;
    } else if (state.clientId !== message.clientId) return;
    if ('session' in message && message.session && session &&
        (message.session.id !== session.id || message.session.userId !== session.userId)) return;

    switch (message.type) {
      case 'PING':
        renewLease(port);
        break;
      case 'CONNECT':
        renewLease(port);
        if (state) {
          state.clientId = message.clientId;
        }
        if (!isOlderSession(message.session)) {
          adoptSession(message.session);
          token = message.session?.loggingOut ? null : message.token;
          session = message.session;
          serverUrl = message.serverUrl;
        }
        postToPort(port, { type: 'READY' });
        if (unreadCount !== null) {
          postToPort(port, { type: 'SET_UNREAD_COUNT', count: unreadCount });
        }
        connect();
        break;
      case 'VISIBILITY_VISIBLE':
        if (!message.session || message.session.id !== session?.id) break;
        if (message.session?.loggingOut && !isOlderSession(message.session)) {
          adoptSession(message.session);
          session = message.session;
          token = null;
        } else if (message.token && message.token === message.session.token && !message.session.uncertain && !isOlderSession(message.session)) {
          adoptSession(message.session);
          token = message.token;
          session = message.session ?? session;
        }
        if (unreadCount !== null) {
          postToPort(port, { type: 'SET_UNREAD_COUNT', count: unreadCount });
        }
        connect();
        break;
      case 'SESSION_CHANGED':
        if (message.session.id !== session?.id || isOlderSession(message.session)) break;
        adoptSession(message.session);
        session = message.session;
        if (message.session.loggingOut || message.session.transitioning || message.session.uncertain) {
          token = null;
          unreadCount = null;
          clearReconnectTimeout();
          clearRefreshTimeout();
          isRefreshingToken = false;
          refreshPort = null;
          closeEventSource();
          broadcast({ type: 'SET_UNREAD_COUNT', count: 0 });
          break;
        }
        token = message.session.token;
        connect();
        break;
      case 'TOKEN_REFRESHED':
        if (refreshPort !== port || message.requestId !== activeRefreshId) break;
        if (!message.session || message.token !== message.session.token || message.session.uncertain ||
            message.session.loggingOut || isOlderSession(message.session)) break;
        if (message.session && session && message.session.id === session.id &&
            message.session.revision === session.revision) break;
        adoptSession(message.session);
        token = message.session?.loggingOut ? null : message.token;
        session = message.session ?? session;
        isRefreshingToken = false;
        refreshPort = null;
        clearRefreshTimeout();
        clearReconnectTimeout();
        closeEventSource();
        connect();
        break;
      case 'TOKEN_REFRESH_FAILED':
        if (refreshPort !== port || message.requestId !== activeRefreshId) break;
        if (isOlderSession(message.session)) break;
        if (message.session) session = message.session;
        isRefreshingToken = false;
        refreshPort = null;
        clearRefreshTimeout();
        if (message.hasAccessToken) {
          scheduleReconnect();
          return;
        }
        clearReconnectTimeout();
        closeEventSource();
        token = null;
        broadcast({ type: 'AUTH_FAILED' });
        break;
      case 'UNREAD_COUNT_CHANGED':
        if (!session || session.loggingOut || message.sessionId !== session.id ||
            state?.clientId !== message.clientId) break;
        applyUnreadCount(message.count);
        break;
      case 'DISCONNECT':
        removePort(port);
        break;
      case 'LOGOUT':
        break;
    }
  };

  const connectPort = (port: SseWorkerMessagePort) => {
    ports.set(port, { clientId: null, port });
    port.onmessage = (event) => handleMessage(port, event.data);
    port.start();
  };

  return {
    connectPort,
  };
};
