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
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(otherServer.postMessage).not.toHaveBeenCalled();
    other.send({ type: 'VISIBILITY_VISIBLE', clientId: 'other', token: b.token, session: b });
    other.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'other', sessionId: b.id, count: 13 });
    sources[0].onmessage?.({ data: 'new' });
    expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
    expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
    const bController = setup(), bPort = new Port();
    connect(bController, bPort, 'b', b);
    sources[1].onmessage?.({ data: '13' });
    expect(bPort.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 13 });
    expect(first.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 8 });
  });
  it('첫 유효한 숫자 전에 증가를 만들지 않고 0도 초기값으로 전파한다', () => {
    const controller = setup(), port = new Port();
    connect(controller, port, 'tab', a);
    port.postMessage.mockClear();
    sources[0].onmessage?.({ data: 'invalid' });
    expect(port.postMessage).not.toHaveBeenCalled();
    sources[0].onmessage?.({ data: '0' });
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 0 });
  });
  it('읽음 변경은 같은 세션의 포트에만 반영하고 마지막 포트 해제 시 연결을 닫는다', () => {
    const controller = setup(), first = new Port(), second = new Port();
    connect(controller, first, 'first', a); connect(controller, second, 'second', a);
    sources[0].onmessage?.({ data: '7' });
    first.send({ type: 'UNREAD_COUNT_CHANGED', clientId: 'first', sessionId: b.id, count: 13 });
    expect(second.postMessage).toHaveBeenLastCalledWith({ type: 'SET_UNREAD_COUNT', count: 7 });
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
