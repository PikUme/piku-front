import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSseSharedWorkerController, type SseWorkerMessagePort } from '../sharedWorkerController';
import type { SseTabToWorkerMessage, SseWorkerToTabMessage } from '../sharedWorkerProtocol';
import type { AuthSession } from '@/lib/auth/sessionCoordinator';

class Port implements SseWorkerMessagePort {
  onmessage: ((event: { data: SseTabToWorkerMessage }) => void) | null = null;
  postMessage = vi.fn<(message: SseWorkerToTabMessage) => void>();
  start = vi.fn();
  send(data: SseTabToWorkerMessage) { this.onmessage?.({ data }); }
}
class Source {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 1;
  close = vi.fn(() => { this.readyState = 2; });
}
const a: AuthSession = { id: 'session-a', userId: 'a', token: 'token-a', revision: 0, generation: 1 };
const b: AuthSession = { id: 'session-b', userId: 'b', token: 'token-b', revision: 0, generation: 2 };

describe('세션별 SSE 워커', () => {
  const sources: Source[] = [];
  const urls: string[] = [];
  beforeEach(() => { vi.useFakeTimers(); sources.length = 0; urls.length = 0; });
  afterEach(() => vi.useRealTimers());
  const setup = () => createSseSharedWorkerController({ createEventSource: url => {
    urls.push(url);
    const source = new Source();
    sources.push(source);
    return source;
  } });
  const connect = (controller: ReturnType<typeof setup>, port: Port, clientId: string, session: AuthSession, serverUrl = '/api') => {
    controller.connectPort(port);
    port.send({ type: 'CONNECT', clientId, session, token: session.token!, serverUrl });
  };
  const refreshId = (port: Port) => {
    const message = port.postMessage.mock.calls.map(([m]) => m).reverse().find(m => m.type === 'REQUEST_TOKEN_REFRESH');
    return message?.type === 'REQUEST_TOKEN_REFRESH' ? message.requestId : undefined;
  };
  it('같은 세션만 연결과 배지를 공유하고 다른 계정과 서버를 거절한다', () => {
    const controller = setup(), first = new Port(), second = new Port(), other = new Port(), otherServer = new Port();
    connect(controller, first, 'first', a);
    connect(controller, second, 'second', a);
    sources[0].onmessage?.({ data: '7' });
    connect(controller, other, 'other', b);
    connect(controller, otherServer, 'server', a, '/other');
    expect(sources).toHaveLength(1);
    expect(other.postMessage).toHaveBeenCalledWith({ type: 'PORT_REJECTED' });
    expect(otherServer.postMessage).toHaveBeenCalledWith({ type: 'PORT_REJECTED' });
    other.send({ type: 'VISIBILITY_VISIBLE', clientId: 'other', token: b.token, session: b });
    other.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'other', sessionId: b.id, count: 13 });
    sources[0].onmessage?.({ data: 'new' });
    expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
    expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
    const bController = setup(), bPort = new Port();
    connect(bController, bPort, 'b', b);
    sources[1].onmessage?.({ data: '13' });
    expect(bPort.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 13, snapshot: true });
    expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
  });
  it('첫 유효한 숫자 전에 증가를 만들지 않고 0도 초기값으로 전파한다', () => {
    const controller = setup(), port = new Port();
    connect(controller, port, 'tab', a);
    port.postMessage.mockClear();
    sources[0].onmessage?.({ data: 'invalid' });
    expect(port.postMessage).not.toHaveBeenCalled();
    sources[0].onmessage?.({ data: '0' });
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0, snapshot: true });
  });
  it('읽음 변경은 같은 세션의 포트에만 반영하고 마지막 포트 해제 시 연결을 닫는다', () => {
    const controller = setup(), first = new Port(), second = new Port();
    connect(controller, first, 'first', a); connect(controller, second, 'second', a);
    sources[0].onmessage?.({ data: '7' });
    first.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'first', sessionId: b.id, count: 13 });
    expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true });
    first.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'first', sessionId: a.id, count: 2 });
    expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 2 });
    first.send({ type: 'DISCONNECT', clientId: 'first' });
    expect(sources[0].close).not.toHaveBeenCalled();
    second.send({ type: 'DISCONNECT', clientId: 'second' });
    expect(sources[0].close).toHaveBeenCalled();
  });
  it('갱신 재위임 전에 받은 응답과 다른 포트의 응답은 무시한다', () => {
    const controller = setup(), first = new Port(), second = new Port();
    connect(controller, first, 'first', a); connect(controller, second, 'second', a);
    sources[0].onerror?.({ status: 401 });
    const old = refreshId(first);
    vi.advanceTimersByTime(10000);
    const next = refreshId(second);
    expect(next).not.toBe(old);
    const renewed = { ...a, revision: 1, token: 'renewed' };
    first.send({ type: 'TOKEN_REFRESHED', clientId: 'first', requestId: old, token: 'renewed', session: renewed });
    second.send({ type: 'TOKEN_REFRESHED', clientId: 'second', requestId: old, token: 'renewed', session: renewed });
    expect(sources).toHaveLength(1);
    second.send({ type: 'TOKEN_REFRESHED', clientId: 'second', requestId: next, token: 'renewed', session: renewed });
    expect(sources).toHaveLength(2);
    sources[0].onmessage?.({ data: '99' });
    expect(second.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 99 });
    expect(urls[0]).toContain('__pikuFresh=');
    expect(urls[0]).not.toBe(urls[1]);
  });
  it('로그아웃과 지연 이벤트는 연결을 되살리지 않는다', () => {
    const controller = setup(), port = new Port();
    connect(controller, port, 'tab', a);
    port.send({ type: 'SESSION_CHANGED', clientId: 'tab', session: { ...a, loggingOut: true } });
    sources[0].onmessage?.({ data: '9' });
    port.send({ type: 'VISIBILITY_VISIBLE', clientId: 'tab', session: a, token: a.token });
    vi.runAllTimers();
    expect(sources).toHaveLength(1);
    expect(sources[0].close).toHaveBeenCalled();
  });
  it('일시 장애는 기존 세션으로 한 번만 재연결한다', () => {
    const controller = setup(), port = new Port();
    connect(controller, port, 'tab', a);
    sources[0].onerror?.({ status: 503 });
    vi.advanceTimersByTime(3000);
    expect(sources).toHaveLength(2);
    expect(port.postMessage.mock.calls.some(([m]) => m.type === 'REQUEST_TOKEN_REFRESH')).toBe(false);
  });
});

it('원장이 바뀌면 지연된 연결과 이벤트를 사용하지 않는다', async () => {
  vi.useFakeTimers();
  let valid = true;
  let release!: (valid: boolean) => void;
  const sources: Source[] = [];
  const guard = vi.fn(async () => valid);
  const controller = createSseSharedWorkerController({
    isSessionCurrent: guard,
    createEventSource: () => { const source = new Source(); sources.push(source); return source; },
  });
  const port = new Port();
  controller.connectPort(port);
  port.send({ type: 'CONNECT', clientId: 'tab', session: a, token: a.token!, serverUrl: '/api' });
  await Promise.resolve();
  expect(sources).toHaveLength(1);
  port.postMessage.mockClear();
  guard.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  sources[0].onmessage?.({ data: '13' });
  await Promise.resolve();
  valid = false;
  release(false);
  await Promise.resolve();
  expect(port.postMessage).not.toHaveBeenCalled();
  sources[0].onerror?.({ status: 503 });
  try {
    vi.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(sources).toHaveLength(1);
    expect(sources[0].close).toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('탭이 사라져 포트 갱신이 없으면 연결을 닫고 ping은 만료를 연장한다', () => {
  vi.useFakeTimers();
  try {
    const source = new Source();
    const controller = createSseSharedWorkerController({ createEventSource: () => source });
    const port = new Port();
    controller.connectPort(port);
    port.send({ type: 'CONNECT', clientId: 'tab', session: a, token: a.token!, serverUrl: '/api' });
    vi.advanceTimersByTime(250000);
    port.send({ type: 'PING', clientId: 'tab' });
    vi.advanceTimersByTime(250000);
    expect(source.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50000);
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'PORT_EXPIRED' });
    expect(source.close).toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('동일 자격의 새 객체가 연결 중 들어와도 지연된 첫 배지와 후속 증가를 순서대로 전달한다', async () => {
  let release!: (valid: boolean) => void;
  const guard = vi.fn(async () => true);
  const source = new Source();
  const controller = createSseSharedWorkerController({ isSessionCurrent: guard, createEventSource: () => source });
  const first = new Port(), second = new Port();
  controller.connectPort(first);
  first.send({ type: 'CONNECT', clientId: 'first', session: { ...a }, token: a.token!, serverUrl: '/api' });
  await Promise.resolve();
  guard.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  source.onmessage?.({ data: '7' });
  await Promise.resolve();
  controller.connectPort(second);
  second.send({ type: 'CONNECT', clientId: 'second', session: { ...a }, token: a.token!, serverUrl: '/api' });
  second.send({ type: 'VISIBILITY_VISIBLE', clientId: 'second', session: { ...a }, token: a.token });
  source.onmessage?.({ data: 'new' });
  release(true);
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 }));
  expect(first.postMessage.mock.calls.filter(([m]) => m.type === 'SET_UNREAD_COUNT').map(([m]) => m.type === 'SET_UNREAD_COUNT' ? m.count : -1)).toEqual([7, 8]);
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  second.send({ type: 'DISCONNECT', clientId: 'second' });
});

it('원장이 거절한 새 포트는 준비·배지·변경을 받지 못하고 기존 연결은 유지한다', async () => {
  const source = new Source();
  const create = vi.fn(() => source);
  const guard = vi.fn(async () => true);
  const controller = createSseSharedWorkerController({ createEventSource: create, isSessionCurrent: guard });
  const first = new Port(), rejected = new Port();
  controller.connectPort(first);
  first.send({ type: 'CONNECT', clientId: 'first', session: a, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  source.onmessage?.({ data: '7' });
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true }));
  guard.mockResolvedValueOnce(false);
  controller.connectPort(rejected);
  rejected.send({ type: 'CONNECT', clientId: 'bad', session: { ...a }, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(rejected.postMessage).toHaveBeenCalledWith({ type: 'PORT_REJECTED' }));
  rejected.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'bad', sessionId: a.id, count: 4 });
  rejected.send({ type: 'PING', clientId: 'bad' });
  expect(rejected.postMessage).toHaveBeenCalledTimes(1);
  expect(first.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 4 });
  expect(source.close).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
  first.send({ type: 'DISCONNECT', clientId: 'first' });
});

it('동시 연결은 원장 확인과 포트 수명 이후 한 SSE만 열고 취소된 연결은 활성화하지 않는다', async () => {
  let release!: (valid: boolean) => void;
  const guard = vi.fn(async () => true).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const source = new Source(), create = vi.fn(() => source);
  const controller = createSseSharedWorkerController({ createEventSource: create, isSessionCurrent: guard });
  const first = new Port(), second = new Port(), third = new Port();
  controller.connectPort(first);
  first.send({ type: 'CONNECT', clientId: 'first', session: { ...a }, token: a.token!, serverUrl: '/api' });
  expect(first.postMessage).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  controller.connectPort(second);
  second.send({ type: 'CONNECT', clientId: 'second', session: { ...a }, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  release(true);
  await Promise.resolve();
  expect(first.postMessage).not.toHaveBeenCalled();
  controller.connectPort(third);
  third.send({ type: 'CONNECT', clientId: 'third', session: { ...a }, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(third.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  expect(create).toHaveBeenCalledTimes(1);
  second.send({ type: 'DISCONNECT', clientId: 'second' });
  third.send({ type: 'DISCONNECT', clientId: 'third' });
});

it('거절된 새 자격의 복귀와 읽음 변경은 기존 SSE와 배지를 건드리지 않는다', async () => {
  const source = new Source(), create = vi.fn(() => source);
  const guard = vi.fn(async (session: AuthSession) => session.revision === 0);
  const controller = createSseSharedWorkerController({ createEventSource: create, isSessionCurrent: guard });
  const port = new Port();
  controller.connectPort(port);
  port.send({ type: 'CONNECT', clientId: 'tab', session: a, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  source.onmessage?.({ data: '7' });
  await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true }));
  port.postMessage.mockClear();
  const invalid = { ...a, revision: 1, token: 'new' };
  port.send({ type: 'VISIBILITY_VISIBLE', clientId: 'tab', session: invalid, token: 'new' });
  await Promise.resolve();
  expect(port.postMessage).not.toHaveBeenCalled();
  expect(source.close).not.toHaveBeenCalled();
  guard.mockResolvedValue(false);
  port.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'tab', sessionId: a.id, count: 4 });
  await Promise.resolve();
  expect(port.postMessage).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
  port.send({ type: 'DISCONNECT', clientId: 'tab' });
});

it('같은 변경의 중복은 무시하고 서로 다른 동시 변경은 서버 초기값으로 맞춘다', () => {
  const sources: Source[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: () => {
    const source = new Source(); sources.push(source); return source;
  } });
  const first = new Port(), second = new Port();
  controller.connectPort(first); controller.connectPort(second);
  first.send({ type: 'CONNECT', clientId: 'first', session: a, token: a.token!, serverUrl: '/api' });
  second.send({ type: 'CONNECT', clientId: 'second', session: a, token: a.token!, serverUrl: '/api' });
  sources[0].onmessage?.({ data: '7' });
  first.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'first', sessionId: a.id, count: 6, expectedCount: 7, changeId: 'one' });
  second.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'second', sessionId: a.id, count: 6, expectedCount: 7, changeId: 'one' });
  expect(sources).toHaveLength(1);
  second.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'second', sessionId: a.id, count: 6, expectedCount: 7, changeId: 'two' });
  expect(sources).toHaveLength(2);
  sources[1].onmessage?.({ data: '5' });
  expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 5, snapshot: true });
  expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 5, snapshot: true });
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  second.send({ type: 'DISCONNECT', clientId: 'second' });
});

it('늦은 읽음 결과의 스냅샷 재요청은 연결을 직렬화하고 최신 초기값을 전달한다', () => {
  const sources: Source[] = [];
  const controller = createSseSharedWorkerController({ createEventSource: () => {
    const source = new Source(); sources.push(source); return source;
  } });
  const port = new Port();
  controller.connectPort(port);
  port.send({ type: 'CONNECT', clientId: 'tab', session: a, token: a.token!, serverUrl: '/api' });
  sources[0].onmessage?.({ data: '7' });
  port.send({ type: 'REFRESH_UNREAD_COUNT', clientId: 'tab', sessionId: a.id });
  port.send({ type: 'REFRESH_UNREAD_COUNT', clientId: 'tab', sessionId: a.id });
  expect(sources).toHaveLength(2);
  sources[1].onmessage?.({ data: '6' });
  expect(sources).toHaveLength(3);
  sources[2].onmessage?.({ data: '6' });
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 6, snapshot: true });
  port.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'tab', sessionId: a.id, count: 5, expectedCount: 7 });
  expect(sources).toHaveLength(4);
  port.send({ type: 'DISCONNECT', clientId: 'tab' });
});


it.each(['refresh', 'change'] as const)('재동기화 도중 %s가 오면 오래된 초기값을 버리고 두 포트를 최신값에 맞춘다', async kind => {
  const sources: Source[] = [];
  const controller = createSseSharedWorkerController({
    isSessionCurrent: async () => true,
    createEventSource: () => { const source = new Source(); sources.push(source); return source; },
  });
  const first = new Port(), second = new Port();
  controller.connectPort(first); controller.connectPort(second);
  first.send({ type: 'CONNECT', clientId: 'first', session: a, token: a.token!, serverUrl: '/api' });
  second.send({ type: 'CONNECT', clientId: 'second', session: a, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  sources[0].onmessage?.({ data: '7' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true }));
  first.send({ type: 'REFRESH_UNREAD_COUNT', clientId: 'first', sessionId: a.id });
  await vi.waitFor(() => expect(sources).toHaveLength(2));
  if (kind === 'refresh') {
    second.send({ type: 'REFRESH_UNREAD_COUNT', clientId: 'second', sessionId: a.id });
  } else {
    second.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'second', sessionId: a.id,
      expectedCount: 6, count: 0, changeId: 'all' });
  }
  await Promise.resolve(); await Promise.resolve();
  sources[1].onmessage?.({ data: '6' });
  await vi.waitFor(() => expect(sources).toHaveLength(3));
  expect(first.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 6, snapshot: true });
  expect(second.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 6, snapshot: true });
  sources[2].onmessage?.({ data: '0' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0, snapshot: true }));
  expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0, snapshot: true });
  expect(sources.filter(source => source.readyState !== 2)).toHaveLength(1);
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  second.send({ type: 'DISCONNECT', clientId: 'second' });
  expect(sources.filter(source => source.readyState !== 2)).toHaveLength(0);
});


it('첫 숫자 전 읽음 변경도 이전 초기값을 버리고 한 연결로 최신값을 받는다', async () => {
  const sources: Source[] = [];
  const controller = createSseSharedWorkerController({
    isSessionCurrent: async () => true,
    createEventSource: () => { const source = new Source(); sources.push(source); return source; },
  });
  const first = new Port(), second = new Port();
  controller.connectPort(first); controller.connectPort(second);
  first.send({ type: 'CONNECT', clientId: 'first', session: a, token: a.token!, serverUrl: '/api' });
  second.send({ type: 'CONNECT', clientId: 'second', session: a, token: a.token!, serverUrl: '/api' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenCalledWith({ type: 'READY' }));
  second.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'second', sessionId: a.id, count: 0, expectedCount: 7 });
  await Promise.resolve(); await Promise.resolve();
  sources[0].onmessage?.({ data: '7' });
  await vi.waitFor(() => expect(sources).toHaveLength(2));
  expect(first.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true });
  sources[1].onmessage?.({ data: '0' });
  await vi.waitFor(() => expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0, snapshot: true }));
  expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0, snapshot: true });
  expect(sources.filter(source => source.readyState !== 2)).toHaveLength(1);
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  second.send({ type: 'DISCONNECT', clientId: 'second' });
});

it('로그인 시도 중 다른 포트가 남아도 이전 숫자를 폐기하고 거절 후 새 초기값을 받는다', async () => {
  const sources: Source[] = [];
  const controller = createSseSharedWorkerController({
    isSessionCurrent: async () => true, isSessionSuspensionCurrent: async () => true,
    createEventSource: () => { const source = new Source(); sources.push(source); return source; },
  });
  const first = new Port(), second = new Port(), restored = new Port();
  for (const [port, clientId] of [[first, 'first'], [second, 'second']] as const) {
    controller.connectPort(port);
    port.send({ type: 'CONNECT', clientId, session: a, token: a.token!, serverUrl: '/api' });
    await Promise.resolve();
  }
  sources[0].onmessage?.({ data: '7' }); await Promise.resolve(); await Promise.resolve();
  first.send({ type: 'SUSPEND_SESSION', clientId: 'first', session: a });
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  await Promise.resolve();
  expect(sources[0].close).toHaveBeenCalled();
  sources[0].onmessage?.({ data: 'old' });
  expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0 });
  second.postMessage.mockClear();
  controller.connectPort(restored);
  restored.send({ type: 'CONNECT', clientId: 'restored', session: a, token: a.token!, serverUrl: '/api' });
  await Promise.resolve();
  expect(sources).toHaveLength(2);
  expect(restored.postMessage).not.toHaveBeenCalledWith({ type: 'SET_UNREAD_COUNT', count: 7 });
  sources[1].onmessage?.({ data: '8' }); await Promise.resolve(); await Promise.resolve();
  sources[1].onmessage?.({ data: 'new' });
  for (let n = 0; n < 10; n++) await Promise.resolve();
  expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 9 });
  restored.send({ type: 'DISCONNECT', clientId: 'restored' });
  second.send({ type: 'DISCONNECT', clientId: 'second' });
});

it('지연된 로그인 중단은 복원된 연결을 닫지 않고 일반 포트 해제도 연결을 유지한다', async () => {
  const sources: Source[] = [];
  let finish!: (valid: boolean) => void;
  const controller = createSseSharedWorkerController({
    isSessionCurrent: async () => true,
    isSessionSuspensionCurrent: () => new Promise(resolve => { finish = resolve; }),
    createEventSource: () => { const source = new Source(); sources.push(source); return source; },
  });
  const first = new Port(), second = new Port();
  controller.connectPort(first);
  first.send({ type: 'CONNECT', clientId: 'first', session: a, token: a.token!, serverUrl: '/api' });
  await Promise.resolve();
  first.send({ type: 'SUSPEND_SESSION', clientId: 'first', session: a });
  first.send({ type: 'DISCONNECT', clientId: 'first' });
  controller.connectPort(second);
  second.send({ type: 'CONNECT', clientId: 'second', session: a, token: a.token!, serverUrl: '/api' });
  await Promise.resolve();
  finish(true); await Promise.resolve();
  expect(sources).toHaveLength(2);
  expect(sources[1].close).not.toHaveBeenCalled();
  second.send({ type: 'DISCONNECT', clientId: 'second' });
});
