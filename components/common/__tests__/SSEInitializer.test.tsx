// 단위 테스트에서는 세션 원장을 메모리의 현재 세션으로 대체한다.
// 원장 자체의 트랜잭션은 별도 테스트에서 실제 구현을 사용한다.
vi.mock('@/lib/auth/sessionLedger', async () => {
  const sessions = await import('@/lib/auth/sessionCoordinator');
  return {
    hasSharedSessionLedger: () => true,
    assertSessionCurrent: async () => {},
    markLedgerLoggingOut: async () => {},
    beginLoginSession: async () => {
      const previous = sessions.getAuthSession();
      const snapshot = previous.token ? { ...previous, uncertain: true, transitioning: true } : previous;
      if (previous.token) sessions.writeAuthSession(snapshot);
      return { previous: previous.token ? previous : null, snapshot };
    },
    commitAuthSession: async (next: import('@/lib/auth/sessionCoordinator').AuthSession) => sessions.writeAuthSession(next),
    recordVerifiedSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) => expected,
    verifyNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) => expected,
    assertNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession, userId: string) => {
      const current = sessions.getAuthSession();
      if (!sessions.sameSession(expected, current) || current.loggingOut || current.userId !== userId)
        throw new sessions.AuthSessionChangedError();
    },
  };
});
vi.mock('@/lib/auth/useVerifiedNotificationSession', () => ({
  useVerifiedNotificationSession: (userId?: string, enabled = true) => ({
    identityVerified: !!userId && enabled,
    credentialVerified: !!userId && enabled,
  }),
}));
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useAuthStore from '@/components/store/authStore';
import useNotificationStore from '@/components/store/notificationStore';
import SSEInitializer from '../SSEInitializer';
import { beginLocalLoginAttempt, getAuthSession, markSessionLoggingOut, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import type { SseWorkerToTabMessage } from '@/lib/sse/sharedWorkerProtocol';
import { NOTIFICATION_CHANGE_KEY, publishNotificationChange } from '@/lib/notifications/sessionChanges';

const { eventSources, getAccessTokenMock, refreshAccessTokenMock } = vi.hoisted(() => ({
  eventSources: [] as Array<{
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onerror?: (event?: unknown) => void;
    close: ReturnType<typeof vi.fn>;
    readyState: number;
  }>,
  getAccessTokenMock: vi.fn(),
  refreshAccessTokenMock: vi.fn(),
}));

vi.mock('@/lib/auth/tokenManager', () => ({
  getAccessToken: getAccessTokenMock,
  refreshAccessToken: refreshAccessTokenMock,
}));

vi.mock('event-source-polyfill', async () => {
  class MockEventSourcePolyfill {
    onopen?: () => void;
    onerror?: (event?: unknown) => void;
    readyState = 1;
    close = vi.fn(() => {
      this.readyState = 2;
    });

    constructor() {
      eventSources.push(this);
    }
  }

  return { EventSourcePolyfill: MockEventSourcePolyfill };
});

const user = {
  id: 'u1',
  email: 'test@test.com',
  nickname: 'test',
  avatar: 'http://example.com/avatar.png',
};

class MockMessagePort {
  onmessage: ((event: { data: SseWorkerToTabMessage }) => void) | null = null;
  postMessage = vi.fn();
  start = vi.fn();
  close = vi.fn();

  receive(message: SseWorkerToTabMessage) {
    this.onmessage?.({ data: message });
  }
}

const sharedWorkerPorts: MockMessagePort[] = [];

class MockSharedWorker {
  port = new MockMessagePort();

  constructor() {
    sharedWorkerPorts.push(this.port);
  }
}

const setUserAgent = (userAgent: string) => {
  vi.stubGlobal('navigator', {
    ...window.navigator,
    userAgent,
  });
};

describe('SSEInitializer', async () => {
  beforeEach(() => {
    localStorage.clear();
    writeAuthSession(newAuthSession('access-token', 'u1'));
    eventSources.length = 0;
    sharedWorkerPorts.length = 0;
    vi.clearAllMocks();
    getAccessTokenMock.mockReturnValue('access-token');
    refreshAccessTokenMock.mockResolvedValue('new-access-token');
    useAuthStore.setState({
      authStatus: 'authenticated',
      isLoggedIn: true,
      user,
    });
    useNotificationStore.setState({ unreadCount: 0 });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_E2E_TEST;
  });

  it('SharedWorker 지원 환경에서는 직접 SSE 대신 worker port에 연결 정보를 보낸다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);

    render(<SSEInitializer />);
    await act(async () => {});

    expect(sharedWorkerPorts).toHaveLength(1);
    expect(eventSources).toHaveLength(0);
    expect(sharedWorkerPorts[0].start).toHaveBeenCalled();
    expect(sharedWorkerPorts[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'CONNECT',
      clientId: expect.any(String),
      token: 'access-token',
      serverUrl: 'http://localhost:8080/api',
    }));
  });

  it('거절된 워커 포트는 현재 세션 확인 후 직접 SSE 하나로 복구한다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);
    render(<SSEInitializer />);
    await act(async () => {});
    await act(async () => { sharedWorkerPorts[0].receive({ type: 'PORT_REJECTED' }); });
    expect(eventSources).toHaveLength(1);
    expect(sharedWorkerPorts[0].close).toHaveBeenCalled();
    expect(sharedWorkerPorts).toHaveLength(1);
  });

  it.each(['worker', 'direct'] as const)('%s의 지연된 원장 확인에도 초기 배지와 증가 순서를 유지한다', async mode => {
    vi.stubGlobal('SharedWorker', mode === 'worker' ? MockSharedWorker : undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    const ledger = await import('@/lib/auth/sessionLedger');
    let finish!: () => void;
    const guard = vi.spyOn(ledger, 'assertNotificationSession')
      .mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    await act(async () => {
      if (mode === 'worker') {
        sharedWorkerPorts[0].receive({ type: 'READY' });
        sharedWorkerPorts[0].receive({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true });
        sharedWorkerPorts[0].receive({ type: 'SET_UNREAD_COUNT', count: 8 });
      } else {
        eventSources[0].onmessage?.({ data: '7' });
        eventSources[0].onmessage?.({ data: 'new' });
      }
    });
    expect(useNotificationStore.getState().unreadCount).toBe(0);
    await act(async () => { finish(); });
    expect(useNotificationStore.getState().unreadCount).toBe(8);
    guard.mockRestore();
  });

  it('만료된 포트는 직접 연결로 전환하지 않고 새 워커 포트에 연결한다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);
    render(<SSEInitializer />);
    await act(async () => {});
    await act(async () => {
      sharedWorkerPorts[0].receive({ type: 'READY' });
      sharedWorkerPorts[0].receive({ type: 'PORT_EXPIRED' });
    });
    expect(sharedWorkerPorts).toHaveLength(2);
    expect(eventSources).toHaveLength(0);
    expect(sharedWorkerPorts[0].close).toHaveBeenCalled();
  });

  it('원장 확인이 지연되거나 실패해도 직접 SSE 오류 연결은 즉시 닫는다', async () => {
    vi.stubGlobal('SharedWorker', undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    const ledger = await import('@/lib/auth/sessionLedger');
    let reject!: (error: Error) => void;
    const guard = vi.spyOn(ledger, 'assertNotificationSession')
      .mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    const source = eventSources[0];
    let handling: unknown;
    act(() => { handling = source.onerror?.({ status: 503 }); });
    expect(source.close).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error('offline')); await handling; });
    expect(eventSources).toHaveLength(1);
    guard.mockRestore();
  });

  it('로그인 시도는 포트를 해제하기 전에 해당 워커 연결을 중단한다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);
    render(<SSEInitializer />);
    await act(async () => {});
    const port = sharedWorkerPorts[0];
    await act(async () => { port.receive({ type: 'READY' }); });
    const current = getAuthSession();
    let finish!: () => void;
    await act(async () => { finish = beginLocalLoginAttempt(); });
    const messages = port.postMessage.mock.calls.map(([message]) => message);
    const suspend = messages.findIndex(message => message.type === 'SUSPEND_SESSION');
    const disconnect = messages.findIndex(message => message.type === 'DISCONNECT');
    expect(suspend).toBeGreaterThanOrEqual(0);
    expect(disconnect).toBeGreaterThan(suspend);
    expect(messages[suspend].session).toEqual(current);
    await act(async () => { finish(); });
  });

  it('SharedWorker가 전달한 unread count 메시지를 notificationStore에 반영한다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);

    render(<SSEInitializer />);
    await act(async () => {});

    await act(async () => {
      sharedWorkerPorts[0].receive({ type: 'READY' });
      sharedWorkerPorts[0].receive({ type: 'SET_UNREAD_COUNT', count: 4 });
    });

    expect(useNotificationStore.getState().unreadCount).toBe(4);

    await act(async () => {
      sharedWorkerPorts[0].receive({ type: 'INCREMENT_UNREAD_COUNT' });
    });

    expect(useNotificationStore.getState().unreadCount).toBe(5);
  });

  it('SharedWorker의 token refresh 요청을 기존 tokenManager로 위임하고 결과를 worker에 돌려준다', async () => {
    vi.stubGlobal('SharedWorker', MockSharedWorker);

    render(<SSEInitializer />);
    await act(async () => {});

    getAccessTokenMock.mockReturnValue('new-access-token');
    await act(async () => {
      sharedWorkerPorts[0].receive({ type: 'READY' });
      sharedWorkerPorts[0].receive({ type: 'REQUEST_TOKEN_REFRESH' });
      await Promise.resolve();
    });

    expect(refreshAccessTokenMock).toHaveBeenCalledTimes(1);
    expect(sharedWorkerPorts[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'TOKEN_REFRESHED',
      clientId: expect.any(String),
      token: 'new-access-token',
    }));
  });

  it.each([
    [
      'iOS Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
    ],
    [
      'Android Chrome',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    ],
    [
      'iOS Google app',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/322.0.0.34 Mobile/15E148 Safari/604.1',
    ],
    [
      'Android Google app',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.110 Mobile Safari/537.36 GSA/15.24.38.28.arm64',
    ],
  ])(
    '%s에서는 SharedWorker가 있어도 직접 SSE fallback을 사용한다',
    async (_browserName, userAgent) => {
      vi.stubGlobal('SharedWorker', MockSharedWorker);
      setUserAgent(userAgent);

      render(<SSEInitializer />);
    await act(async () => {});

      expect(sharedWorkerPorts).toHaveLength(0);
      expect(eventSources).toHaveLength(1);
    },
  );

  it('상태 코드 없는 네트워크 오류에서는 토큰 재발급을 시도하지 않는다', async () => {
    render(<SSEInitializer />);
    await act(async () => {});

    expect(eventSources).toHaveLength(1);

    await act(async () => {
      await eventSources[0].onerror?.({ error: new Error('NetworkError') });
    });

    expect(refreshAccessTokenMock).not.toHaveBeenCalled();
  });

  it('서버 일시 장애 응답에서는 기존 토큰으로 지연 재연결한다', async () => {
    vi.useFakeTimers();
    render(<SSEInitializer />);
    await act(async () => {});

    expect(eventSources).toHaveLength(1);

    await act(async () => {
      await eventSources[0].onerror?.({ status: 503 });
    });

    expect(refreshAccessTokenMock).not.toHaveBeenCalled();
    expect(eventSources).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    expect(getAccessTokenMock).toHaveBeenCalled();
    expect(eventSources).toHaveLength(2);
  });

  it('연속된 일시 장애에서는 재연결 지연을 지수 backoff로 늘린다', async () => {
    vi.useFakeTimers();
    render(<SSEInitializer />);
    await act(async () => {});

    await act(async () => {
      await eventSources[0].onerror?.({ status: 503 });
      vi.advanceTimersByTime(3000);
    });

    expect(eventSources).toHaveLength(2);

    await act(async () => {
      await eventSources[1].onerror?.({ status: 503 });
      vi.advanceTimersByTime(5999);
    });

    expect(eventSources).toHaveLength(2);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });

    expect(eventSources).toHaveLength(3);
  });

  it('상태 코드 없는 전송 오류가 반복되면 자동 재연결을 중단한다', async () => {
    vi.useFakeTimers();
    render(<SSEInitializer />);
    await act(async () => {});

    await act(async () => {
      await eventSources[0].onerror?.({ error: new Error('NetworkError') });
      vi.advanceTimersByTime(3000);
    });

    expect(eventSources).toHaveLength(2);

    await act(async () => {
      await eventSources[1].onerror?.({ error: new Error('NetworkError') });
      vi.advanceTimersByTime(6000);
    });

    expect(eventSources).toHaveLength(3);

    await act(async () => {
      await eventSources[2].onerror?.({ error: new Error('NetworkError') });
      vi.advanceTimersByTime(30000);
    });

    expect(eventSources).toHaveLength(3);
  });

  it('연결이 성공하면 재연결 지연을 초기값으로 되돌린다', async () => {
    vi.useFakeTimers();
    render(<SSEInitializer />);
    await act(async () => {});

    await act(async () => {
      await eventSources[0].onerror?.({ status: 503 });
      vi.advanceTimersByTime(3000);
    });

    expect(eventSources).toHaveLength(2);

    await act(async () => {
      eventSources[1].onopen?.();
      await eventSources[1].onerror?.({ status: 503 });
      vi.advanceTimersByTime(2999);
    });

    expect(eventSources).toHaveLength(2);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });

    expect(eventSources).toHaveLength(3);
  });

  it.each(['initial-local', 'reconnect-storage'] as const)('%s 숫자를 기다리는 중 읽음이 끝나면 이전 초기값을 버린다', async mode => {
    vi.stubGlobal('SharedWorker', undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    const session = getAuthSession();
    if (mode === 'reconnect-storage') {
      await act(async () => {
        eventSources[0].onmessage?.({ data: '7' });
        window.dispatchEvent(new CustomEvent('piku-notification-resync', { detail: session.id }));
      });
      expect(eventSources).toHaveLength(2);
    }
    const old = eventSources.at(-1)!;
    await act(async () => {
      useNotificationStore.getState().setUnreadCount(0);
      if (mode === 'initial-local') publishNotificationChange(session.id, { count: 0, expectedCount: 7 });
      else window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_CHANGE_KEY,
        newValue: JSON.stringify({ sessionId: session.id, count: 0, expectedCount: 7 }) }));
    });
    expect(old.close).toHaveBeenCalled();
    const fresh = eventSources.at(-1)!;
    expect(fresh).not.toBe(old);
    await act(async () => { old.onmessage?.({ data: '7' }); });
    expect(useNotificationStore.getState().unreadCount).toBe(0);
    await act(async () => { fresh.onmessage?.({ data: '0' }); });
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });

  it('직접 연결은 중복 변경을 무시하고 동시 변경은 서버 초기값으로 다시 맞춘다', async () => {
    vi.stubGlobal('SharedWorker', undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    await act(async () => { eventSources[0].onmessage?.({ data: '7' }); });
    const session = getAuthSession();
    const change = (changeId: string) => window.dispatchEvent(new StorageEvent('storage', {
      key: 'piku-notification-change-v1',
      newValue: JSON.stringify({ sessionId: session.id, changeId, expectedCount: 7, count: 6 }),
    }));
    await act(async () => { change('direct-one'); change('direct-one'); });
    expect(useNotificationStore.getState().unreadCount).toBe(6);
    expect(eventSources).toHaveLength(1);
    await act(async () => { change('direct-two'); });
    expect(eventSources).toHaveLength(2);
    await act(async () => { eventSources[1].onmessage?.({ data: '5' }); });
    expect(useNotificationStore.getState().unreadCount).toBe(5);
  });

  it('저장소 이벤트 전에도 구 자격의 직접 SSE 증가는 버리고 새 초기값을 받는다', async () => {
    vi.stubGlobal('SharedWorker', undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    await act(async () => { eventSources[0].onmessage?.({ data: '7' }); });
    const current = getAuthSession();
    const next = { ...current, revision: current.revision + 1, token: 'renewed' };
    localStorage.setItem('piku-auth-session-v1', JSON.stringify(next));
    await act(async () => { eventSources[0].onmessage?.({ data: 'new' }); });
    expect(useNotificationStore.getState().unreadCount).toBe(7);
    await act(async () => { writeAuthSession(next); });
    expect(eventSources).toHaveLength(2);
    await act(async () => { eventSources[1].onmessage?.({ data: '6' }); });
    expect(useNotificationStore.getState().unreadCount).toBe(6);
  });

  it('직접 SSE는 로그아웃 시작 시 연결을 닫고 늦은 이벤트를 무시한다', async () => {
    vi.stubGlobal('SharedWorker', undefined);
    render(<SSEInitializer />);
    await act(async () => {});
    expect(eventSources).toHaveLength(1);
    const source = eventSources[0];
    expect(source.close).not.toHaveBeenCalled();
    await act(async () => markSessionLoggingOut(getAuthSession()));
    expect(source.close).toHaveBeenCalledTimes(1);
    await act(async () => source.onmessage?.({ data: '99' }));
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });
});
