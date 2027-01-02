import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  createSseSharedWorkerController,
  type SseWorkerMessagePort,
} from '../sharedWorkerController';
import type { SseTabToWorkerMessage } from '../sharedWorkerProtocol';

type PortMessage = {
  data: SseTabToWorkerMessage;
};

class MockPort implements SseWorkerMessagePort {
  onmessage: ((event: PortMessage) => void) | null = null;
  postMessage = vi.fn();
  start = vi.fn();
  close = vi.fn();

  receive(message: SseTabToWorkerMessage) {
    this.onmessage?.({ data: message });
  }
}

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = MockEventSource.OPEN;
  close = vi.fn(() => {
    this.readyState = MockEventSource.CLOSED;
  });

  constructor(
    public readonly url: string,
    public readonly options: {
      headers?: Record<string, string>;
      withCredentials?: boolean;
      heartbeatTimeout?: number;
    },
  ) {}
}

describe('createSseSharedWorkerController', () => {
  const eventSources: MockEventSource[] = [];

  beforeEach(() => {
    eventSources.length = 0;
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  const createController = () =>
    createSseSharedWorkerController({
      createEventSource: (url, options) => {
        const eventSource = new MockEventSource(url, options);
        eventSources.push(eventSource);
        return eventSource;
      },
    });

  const connect = (port: MockPort, clientId: string, token = 'access-token') => {
    port.receive({
      type: 'CONNECT',
      clientId,
      token,
      serverUrl: 'https://api.example.com/api',
    });
  };

  it('여러 탭이 연결되어도 SSE 서버 연결은 하나만 만들고 늦게 연결된 탭에 마지막 unread count를 전달한다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();

    controller.connectPort(firstPort);
    connect(firstPort, 'tab-1');

    expect(eventSources).toHaveLength(1);
    expect(eventSources[0].url).toBe('https://api.example.com/api/sse/subscribe');
    expect(eventSources[0].options.headers).toEqual({
      Authorization: 'Bearer access-token',
    });

    eventSources[0].onmessage?.({ data: '7' });

    expect(firstPort.postMessage).toHaveBeenCalledWith({
      type: 'SET_UNREAD_COUNT',
      count: 7,
    });

    controller.connectPort(secondPort);
    connect(secondPort, 'tab-2');

    expect(eventSources).toHaveLength(1);
    expect(secondPort.postMessage).toHaveBeenCalledWith({
      type: 'SET_UNREAD_COUNT',
      count: 7,
    });
  });

  it('서버 일시 장애는 모든 탭을 통틀어 하나의 backoff 재연결만 예약한다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();

    controller.connectPort(firstPort);
    controller.connectPort(secondPort);
    connect(firstPort, 'tab-1');
    connect(secondPort, 'tab-2');

    eventSources[0].onerror?.({ status: 503 });

    expect(firstPort.postMessage).not.toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
    expect(secondPort.postMessage).not.toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
    expect(eventSources).toHaveLength(1);

    vi.advanceTimersByTime(3000);

    expect(eventSources).toHaveLength(2);
  });

  it('명확한 인증 오류는 한 탭에만 token refresh를 요청하고 새 token으로 재연결한다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();

    controller.connectPort(firstPort);
    controller.connectPort(secondPort);
    connect(firstPort, 'tab-1', 'expired-token');
    connect(secondPort, 'tab-2', 'expired-token');

    eventSources[0].onerror?.({ status: 401 });

    expect(firstPort.postMessage).toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
    expect(secondPort.postMessage).not.toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
    expect(eventSources).toHaveLength(1);

    firstPort.receive({
      type: 'TOKEN_REFRESHED',
      clientId: 'tab-1',
      token: 'fresh-token',
    });

    expect(eventSources).toHaveLength(2);
    expect(eventSources[1].options.headers).toEqual({
      Authorization: 'Bearer fresh-token',
    });
  });

  it('token refresh를 맡은 탭이 연결 해제되면 다른 탭에 refresh 요청을 넘긴다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();

    controller.connectPort(firstPort);
    controller.connectPort(secondPort);
    connect(firstPort, 'tab-1', 'expired-token');
    connect(secondPort, 'tab-2', 'expired-token');

    eventSources[0].onerror?.({ status: 403 });

    expect(firstPort.postMessage).toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
    expect(secondPort.postMessage).not.toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });

    firstPort.receive({
      type: 'DISCONNECT',
      clientId: 'tab-1',
    });

    expect(secondPort.postMessage).toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
  });

  it('token refresh 응답이 없으면 다른 탭에 refresh 요청을 다시 위임한다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();

    controller.connectPort(firstPort);
    controller.connectPort(secondPort);
    connect(firstPort, 'tab-1', 'expired-token');
    connect(secondPort, 'tab-2', 'expired-token');

    eventSources[0].onerror?.({ status: 401 });

    expect(firstPort.postMessage).toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });

    vi.advanceTimersByTime(9999);

    expect(secondPort.postMessage).not.toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });

    vi.advanceTimersByTime(1);

    expect(secondPort.postMessage).toHaveBeenCalledWith({
      type: 'REQUEST_TOKEN_REFRESH',
    });
  });

  it('탭에서 보낸 unread count 변경을 모든 탭과 이후 연결 탭에 같은 count로 전파한다', () => {
    const controller = createController();
    const firstPort = new MockPort();
    const secondPort = new MockPort();
    const latePort = new MockPort();

    controller.connectPort(firstPort);
    controller.connectPort(secondPort);
    const session = { id: 'a', revision: 0, token: 'access' };
    firstPort.receive({ type: 'CONNECT', clientId: 'tab-1', token: 'access', serverUrl: '/api', session });
    secondPort.receive({ type: 'CONNECT', clientId: 'tab-2', token: 'access', serverUrl: '/api', session });
    eventSources[0].onmessage?.({ data: '5' });

    secondPort.receive({
      type: 'UNREAD_COUNT_CHANGED',
      clientId: 'tab-2',
      sessionId: 'a',
      count: 2,
    });

    expect(firstPort.postMessage).toHaveBeenLastCalledWith({
      type: 'SET_UNREAD_COUNT',
      count: 2,
    });
    expect(secondPort.postMessage).toHaveBeenLastCalledWith({
      type: 'SET_UNREAD_COUNT',
      count: 2,
    });

    controller.connectPort(latePort);
    latePort.receive({ type: 'CONNECT', clientId: 'tab-3', token: 'access', serverUrl: '/api', session });

    expect(latePort.postMessage).toHaveBeenCalledWith({
      type: 'SET_UNREAD_COUNT',
      count: 2,
    });
  });
});

it('503 이후 최신 실패 세대를 전달하고 중복 갱신 성공으로 재연결하지 않는다', () => {
  vi.useFakeTimers();
  const sources: MockEventSource[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: (url, options) => {
    const source = new MockEventSource(url, options);
    sources.push(source);
    return source;
  } });
  const port = new MockPort();
  controller.connectPort(port);
  const initial = { id: 'session', generation: 1, revision: 0, token: 'access' };
  const failed = { ...initial, failureId: 'failure' };
  const renewed = { ...initial, revision: 1, token: 'new' };
  try {
    port.receive({ type: 'CONNECT', clientId: 'tab', token: 'access', serverUrl: '/api', session: initial });
    sources[0].onerror?.({ status: 401 });
    port.receive({ type: 'TOKEN_REFRESH_FAILED', clientId: 'tab', hasAccessToken: true, session: failed });
    vi.advanceTimersByTime(3000);
    sources[1].onerror?.({ status: 401 });
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'REQUEST_TOKEN_REFRESH', session: failed });
    port.receive({ type: 'TOKEN_REFRESHED', clientId: 'tab', token: 'new', session: renewed });
    const count = sources.length;
    port.receive({ type: 'TOKEN_REFRESHED', clientId: 'tab', token: 'new', session: renewed });
    expect(sources).toHaveLength(count);
  } finally {
    port.receive({ type: 'DISCONNECT', clientId: 'tab' });
    vi.useRealTimers();
  }
});

it.each(['CONNECT', 'VISIBILITY_VISIBLE'] as const)('새 계정 %s 이후 이전 갱신 대기를 해제한다', mode => {
  vi.useFakeTimers();
  const sources: MockEventSource[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: (url, options) => {
    const source = new MockEventSource(url, options);
    sources.push(source);
    return source;
  } });
  const a = new MockPort(), b = new MockPort();
  const old = { id: 'a', generation: 1, revision: 0, token: 'a-token' };
  const next = { id: 'b', generation: 2, revision: 0, token: 'b-token' };
  try {
    controller.connectPort(a); controller.connectPort(b);
    a.receive({ type: 'CONNECT', clientId: 'a', token: 'a-token', serverUrl: '/api', session: old });
    sources[0].onmessage?.({ data: '8' });
    sources[0].onerror?.({ status: 401 });
    if (mode === 'CONNECT') {
      b.receive({ type: 'CONNECT', clientId: 'b', token: 'b-token', serverUrl: '/api', session: next });
    } else {
      b.receive({ type: 'CONNECT', clientId: 'b', token: 'a-token', serverUrl: '/api', session: old });
      b.postMessage.mockClear();
      b.receive({ type: 'VISIBILITY_VISIBLE', clientId: 'b', token: 'b-token', session: next });
    }
    sources[1].onopen?.();
    a.receive({ type: 'TOKEN_REFRESHED', clientId: 'a', token: 'a-new', session: { ...old, revision: 1 } });
    a.receive({ type: 'DISCONNECT', clientId: 'a' });
    vi.advanceTimersByTime(15000);
    expect(b.postMessage.mock.calls.filter(([m]) => m.type === 'REQUEST_TOKEN_REFRESH')).toHaveLength(0);
    expect(b.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
    expect(sources).toHaveLength(2);
  } finally {
    b.receive({ type: 'DISCONNECT', clientId: 'b' });
    vi.useRealTimers();
  }
});


it('로그아웃 시작 시 연결을 닫고 이전 탭과 갱신 응답으로 연결을 복원하지 않는다', () => {
  const sources: MockEventSource[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: (url, options) => {
    const source = new MockEventSource(url, options);
    sources.push(source);
    return source;
  } });
  const a = new MockPort(), b = new MockPort();
  const session = { id: 'a', generation: 1, revision: 0, token: 'access' };
  try {
    controller.connectPort(a); controller.connectPort(b);
    a.receive({ type: 'CONNECT', clientId: 'a', token: 'access', serverUrl: '/api', session });
    b.receive({ type: 'CONNECT', clientId: 'b', token: 'access', serverUrl: '/api', session });
    sources[0].onerror?.({ status: 401 });
    const leaving = { ...session, loggingOut: true };
    a.receive({ type: 'SESSION_CHANGED', clientId: 'a', session: leaving });
    expect(sources[0].close).toHaveBeenCalled();
    b.receive({ type: 'VISIBILITY_VISIBLE', clientId: 'b', token: 'access', session });
    b.receive({ type: 'TOKEN_REFRESHED', clientId: 'b', token: 'late', session: { ...session, revision: 1, token: 'late' } });
    expect(sources).toHaveLength(1);
    const next = { id: 'b', generation: 2, revision: 0, token: 'new-account' };
    b.receive({ type: 'SESSION_CHANGED', clientId: 'b', session: next });
    expect(sources).toHaveLength(2);
    expect(sources[1].options.headers?.Authorization).toBe('Bearer new-account');
    sources[0].onmessage?.({ data: '99' });
    expect(b.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 99 });
  } finally {
    a.receive({ type: 'DISCONNECT', clientId: 'a' });
    b.receive({ type: 'DISCONNECT', clientId: 'b' });
    vi.useRealTimers();
  }
});

it('새 세션 연결 후 지연된 이전 배지 메시지와 로그아웃 중 변경을 무시한다', () => {
  const sources: MockEventSource[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: (url, options) => {
    const source = new MockEventSource(url, options);
    sources.push(source);
    return source;
  } });
  const a = new MockPort(), b = new MockPort();
  const old = { id: 'a', generation: 1, revision: 0, token: 'a-token' };
  const next = { id: 'b', generation: 2, revision: 0, token: 'b-token' };
  try {
    controller.connectPort(a); controller.connectPort(b);
    a.receive({ type: 'CONNECT', clientId: 'a', token: old.token, serverUrl: '/api', session: old });
    b.receive({ type: 'CONNECT', clientId: 'b', token: old.token, serverUrl: '/api', session: old });
    b.receive({ type: 'SESSION_CHANGED', clientId: 'b', session: next });
    sources[1].onmessage?.({ data: '13' });
    b.postMessage.mockClear();
    a.receive({ type: 'UNREAD_COUNT_CHANGED', clientId: 'a', sessionId: 'a', count: 4 });
    expect(b.postMessage).not.toHaveBeenCalled();
    a.receive({ type: 'UNREAD_COUNT_CHANGED', clientId: 'a', sessionId: 'b', count: 12 });
    expect(b.postMessage).toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 12 });
    b.receive({ type: 'SESSION_CHANGED', clientId: 'b', session: { ...next, loggingOut: true } });
    b.postMessage.mockClear();
    a.receive({ type: 'UNREAD_COUNT_CHANGED', clientId: 'a', sessionId: 'b', count: 2 });
    expect(b.postMessage).not.toHaveBeenCalled();
  } finally {
    a.receive({ type: 'DISCONNECT', clientId: 'a' });
    b.receive({ type: 'DISCONNECT', clientId: 'b' });
    vi.useRealTimers();
  }
});
