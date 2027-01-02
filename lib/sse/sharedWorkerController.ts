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
  isSessionSuspensionCurrent?: (session: AuthSession) => Promise<boolean>;
  createEventSource: (
    url: string,
    options: SseEventSourceOptions,
  ) => SseEventSourceLike;
}

interface PortState {
  clientId: string | null;
  port: SseWorkerMessagePort;
  lease?: ReturnType<typeof setTimeout>;
  pendingClientId?: string;
  attempt?: number;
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
  isSessionSuspensionCurrent,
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
  let resyncPending = false;
  let resyncAgain = false;
  let connectionLifetime = 0;
  const seenChanges = new Set<string>();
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
      resyncPending = false;
      resyncAgain = false;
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
          // 연결을 연 뒤 변경이 더 들어오면 이 초기값은 오래되었을 수 있다.
          if (resyncPending && resyncAgain) {
            resyncAgain = false;
            closeEventSource();
            clearReconnectTimeout();
            connect();
            return;
          }
          unreadCount = normalizeUnreadCount(nextCount);
          resyncPending = false;
          resyncAgain = false;
          broadcast({ type: 'SET_UNREAD_COUNT', count: unreadCount, snapshot: true });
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

  const refreshUnreadSnapshot = () => {
    if (resyncPending) {
      resyncAgain = true;
      return;
    }
    resyncPending = true;
    resyncAgain = false;
    closeEventSource();
    clearReconnectTimeout();
    connect();
  };

  const applyUnreadCount = (count: number, changeId?: string) => {
    unreadCount = normalizeUnreadCount(count);
    broadcast({ type: 'SET_UNREAD_COUNT', count: unreadCount, ...(changeId ? { changeId } : {}) });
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
      connectionLifetime++;
      serverUrl = null;
      unreadCount = null;
      seenChanges.clear();
      resyncPending = false;
      resyncAgain = false;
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

  const compatibleConnection = (incoming: AuthSession, server: string) => {
    if (!session) return true;
    return incoming.id === session.id && incoming.userId === session.userId && server === serverUrl &&
      !isOlderSession(incoming) && (incoming.revision !== session.revision || incoming.token === session.token);
  };

  const rejectPort = (port: SseWorkerMessagePort, state: PortState) => {
    if (ports.get(port) !== state || state.clientId !== null) return;
    postToPort(port, { type: 'PORT_REJECTED' });
    removePort(port);
  };

  const activatePort = (port: SseWorkerMessagePort, state: PortState, message: Extract<SseTabToWorkerMessage, { type: 'CONNECT' }>) => {
    const incoming = message.session;
    if (state.clientId !== null) return;
    if (!incoming?.userId || !incoming.token || message.token !== incoming.token || incoming.loggingOut ||
        incoming.uncertain || incoming.transitioning || incoming.failureId || !compatibleConnection(incoming, message.serverUrl)) {
      rejectPort(port, state);
      return;
    }
    const attempt = (state.attempt ?? 0) + 1;
    state.attempt = attempt;
    state.pendingClientId = message.clientId;
    renewLease(port);
    const finish = (valid: boolean) => {
      if (ports.get(port) !== state || state.attempt !== attempt || state.pendingClientId !== message.clientId) return;
      if (!valid || !compatibleConnection(incoming, message.serverUrl)) { rejectPort(port, state); return; }
      // 새 포트가 활성화되면 이전 포트에서 지연된 중단 신호는 적용하지 않는다.
      connectionLifetime++;
      // 원장 확인 전에는 기존 연결과 배지를 변경하지 않는다.
      if (!sameCredential(session, incoming)) adoptSession(incoming);
      session = incoming;
      token = incoming.token;
      serverUrl = message.serverUrl;
      state.clientId = message.clientId;
      state.pendingClientId = undefined;
      try { connectNow(); } catch { postToPort(port, { type: 'PORT_REJECTED' }); removePort(port); return; }
      postToPort(port, { type: 'READY' });
      if (unreadCount !== null) postToPort(port, { type: 'SET_UNREAD_COUNT', count: unreadCount });
    };
    if (!isSessionCurrent) { finish(true); return; }
    void isSessionCurrent(incoming).then(finish).catch(() => finish(false));
  };

  // 비동기 검사 이후에도 같은 포트와 연결 수명을 확인한다.
  const withCurrentPort = (port: SseWorkerMessagePort, state: PortState, action: () => void) => {
    const owner = session;
    const clientId = state.clientId;
    if (!owner || !clientId) return;
    const finish = (valid: boolean) => {
      if (valid && ports.get(port) === state && state.clientId === clientId && sameCredential(session, owner)) action();
    };
    if (!isSessionCurrent) { finish(true); return; }
    void isSessionCurrent(owner).then(finish).catch(() => {});
  };

  const withIncomingPort = (port: SseWorkerMessagePort, state: PortState, incoming: AuthSession, action: () => void) => {
    const owner = session;
    const clientId = state.clientId;
    const finish = (valid: boolean) => {
      if (valid && ports.get(port) === state && state.clientId === clientId &&
          sameCredential(session, owner) && compatibleConnection(incoming, serverUrl ?? '')) action();
    };
    if (!isSessionCurrent) { finish(true); return; }
    void isSessionCurrent(incoming).then(finish).catch(() => {});
  };

  const handleMessage = (
    port: SseWorkerMessagePort,
    message: SseTabToWorkerMessage,
  ) => {
    const state = ports.get(port);
    if (!state) return;
    if (message.type === 'CONNECT') { activatePort(port, state, message); return; }
    if (message.type === 'DISCONNECT' && state.pendingClientId === message.clientId) { removePort(port); return; }
    if (state.clientId !== message.clientId) return;
    if ('session' in message && message.session && session &&
        (message.session.id !== session.id || message.session.userId !== session.userId)) return;

    switch (message.type) {
      case 'SUSPEND_SESSION': {
        const incoming = message.session;
        const owner = session;
        const lifetime = connectionLifetime;
        if (!owner || incoming.id !== owner.id || incoming.userId !== owner.userId ||
            incoming.revision !== owner.revision || incoming.token !== owner.token) break;
        // 포트는 곧 닫힐 수 있다. 다른 포트가 남아 있어도 해당 연결 수명만 중단한다.
        const suspend = (valid: boolean) => {
          if (!valid || lifetime !== connectionLifetime || !sameCredential(session, owner)) return;
          connectionLifetime++;
          token = null;
          unreadCount = null;
          resyncPending = false;
          resyncAgain = false;
          clearReconnectTimeout();
          clearRefreshTimeout();
          isRefreshingToken = false;
          refreshPort = null;
          closeEventSource();
          broadcast({ type: 'SET_UNREAD_COUNT', count: 0 });
        };
        if (isSessionSuspensionCurrent) void isSessionSuspensionCurrent(incoming).then(suspend).catch(() => {});
        else suspend(!isSessionCurrent);
        break;
      }
      case 'PING':
        renewLease(port);
        break;
      case 'VISIBILITY_VISIBLE': {
        const incoming = message.session;
        if (!incoming || !message.token || message.token !== incoming.token || incoming.loggingOut ||
            incoming.uncertain || incoming.transitioning || incoming.failureId || !session ||
            !compatibleConnection(incoming, serverUrl ?? '')) break;
        withIncomingPort(port, state, incoming, () => {
          if (!sameCredential(session, incoming)) adoptSession(incoming);
          session = incoming;
          token = incoming.token;
          if (unreadCount !== null) postToPort(port, { type: 'SET_UNREAD_COUNT', count: unreadCount });
          if (!eventSource) connectNow();
        });
        break;
      }
      case 'SESSION_CHANGED': {
        const incoming = message.session;
        if (incoming.id !== session?.id || isOlderSession(incoming)) break;
        if (incoming.loggingOut || incoming.transitioning || incoming.uncertain || incoming.failureId) {
          adoptSession(incoming);
          session = incoming;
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
        if (!incoming.token || !compatibleConnection(incoming, serverUrl ?? '')) break;
        withIncomingPort(port, state, incoming, () => {
          if (!sameCredential(session, incoming)) adoptSession(incoming);
          session = incoming;
          token = incoming.token;
          if (!eventSource) connectNow();
        });
        break;
      }
      case 'TOKEN_REFRESHED': {
        if (refreshPort !== port || message.requestId !== activeRefreshId) break;
        const incoming = message.session;
        if (!incoming || message.token !== incoming.token || incoming.uncertain || incoming.loggingOut ||
            incoming.transitioning || incoming.failureId || isOlderSession(incoming) ||
            !compatibleConnection(incoming, serverUrl ?? '')) break;
        if (session && incoming.revision === session.revision) break;
        withIncomingPort(port, state, incoming, () => {
          if (refreshPort !== port || message.requestId !== activeRefreshId) return;
          adoptSession(incoming);
          token = incoming.token;
          session = incoming;
          isRefreshingToken = false;
          refreshPort = null;
          clearRefreshTimeout();
          clearReconnectTimeout();
          closeEventSource();
          connectNow();
        });
        break;
      }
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
        withCurrentPort(port, state, () => {
          if (message.changeId) {
            if (seenChanges.has(message.changeId)) return;
            seenChanges.add(message.changeId);
            if (seenChanges.size > 256) seenChanges.delete(seenChanges.values().next().value!);
          }
          // 진행 중인 초기값보다 나중에 적용된 변경은 새 서버 조회에 포함한다.
          if (resyncPending || isFirstMessage) {
            resyncPending = true;
            resyncAgain = true;
            return;
          }
          if (message.expectedCount !== undefined && unreadCount !== message.expectedCount) {
            refreshUnreadSnapshot();
          } else if (unreadCount !== message.count) applyUnreadCount(message.count, message.changeId);
        });
        break;
      case 'REFRESH_UNREAD_COUNT':
        if (message.sessionId === session?.id) withCurrentPort(port, state, refreshUnreadSnapshot);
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
