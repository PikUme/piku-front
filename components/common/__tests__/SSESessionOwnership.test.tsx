import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const ledger = vi.hoisted(() => {
  let current: any;
  const db = {
    set(value: unknown) { current = value; },
    open() {
      const request: any = {};
      queueMicrotask(() => {
        request.result = {
          close() {},
          transaction(_name: string, mode: string) {
            let aborted = false;
            const tx: any = { abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); } };
            tx.objectStore = () => ({
              get() {
                const read: any = {};
                queueMicrotask(() => {
                  read.result = current && { ...current };
                  try { read.onsuccess?.(); } catch { tx.abort(); }
                  if (!aborted) queueMicrotask(() => tx.oncomplete?.());
                });
                return read;
              },
              put(value: unknown) {
                if (mode !== 'readwrite') throw new Error('readonly');
                current = value;
              },
            });
            return tx;
          },
        };
        request.onsuccess?.();
      });
      return request;
    },
  };
  vi.stubGlobal('indexedDB', db);
  return db;
});

import SSEInitializer from '../SSEInitializer';
import MobileHeader from '../MobileHeader';
import useAuthStore from '@/components/store/authStore';
import useNotificationStore from '@/components/store/notificationStore';
import { commitAuthSession } from '@/lib/auth/sessionLedger';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import type { SseWorkerToTabMessage } from '@/lib/sse/sharedWorkerProtocol';

class Port {
  onmessage: ((event: { data: SseWorkerToTabMessage }) => void) | null = null;
  postMessage = vi.fn();
  start = vi.fn();
  close = vi.fn();
  receive(data: SseWorkerToTabMessage) { this.onmessage?.({ data }); }
}
const ports: Port[] = [];
class Worker {
  port = new Port();
  onerror = null;
  constructor() { ports.push(this.port); }
}

afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); ports.length = 0;
  useNotificationStore.setState({ unreadCount: 0, unreadSessionId: null, notificationVisible: false });
});

it('같은 사용자 재로그인과 지연된 자격 갱신은 배지 소유권과 포트 버전을 지킨다', async () => {
  vi.stubGlobal('SharedWorker', Worker);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const user = { id: 'u1', email: 'u1@example.test', nickname: 'user', avatar: '' };
  const a = newAuthSession('token-a', user.id);
  writeAuthSession(a);
  await commitAuthSession(a, a, true);
  useAuthStore.getState().login(user);
  render(<><SSEInitializer /><MobileHeader /></>);
  await waitFor(() => expect(ports).toHaveLength(1));
  await act(async () => { ports[0].receive({ type: 'READY' }); ports[0].receive({ type: 'SET_UNREAD_COUNT', count: 7, snapshot: true }); });
  expect(await screen.findByText('7')).toBeInTheDocument();

  visibility.mockReturnValue('hidden');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  const b = newAuthSession('token-b', user.id);
  // 다른 탭이 원장과 사본을 바꾸고 storage 이벤트만 지연한다.
  ledger.set(b);
  localStorage.setItem('piku-auth-session-v1', JSON.stringify(b));
  localStorage.setItem('am', b.token!);
  visibility.mockReturnValue('visible');
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });
  await waitFor(() => expect(ports).toHaveLength(2));
  expect(screen.queryByText('7')).not.toBeInTheDocument();
  await act(async () => { ports[1].receive({ type: 'READY' }); ports[1].receive({ type: 'SET_UNREAD_COUNT', count: 13, snapshot: true }); });
  expect(await screen.findByText('13')).toBeInTheDocument();
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', {
    key: 'piku-auth-session-v1', oldValue: JSON.stringify(a), newValue: JSON.stringify(b),
  })); });
  expect(screen.getByText('13')).toBeInTheDocument();

  const renewed = { ...b, token: 'renewed-b', revision: 1 };
  ledger.set(renewed);
  localStorage.setItem('piku-auth-session-v1', JSON.stringify(renewed));
  localStorage.setItem('am', renewed.token);
  // 원장 확인을 새 자격으로 통과할 수 있어도 이전 포트의 수치는 버린다.
  await act(async () => { ports[1].receive({ type: 'SET_UNREAD_COUNT', count: 99, snapshot: true }); });
  expect(useNotificationStore.getState().unreadCount).toBe(13);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(screen.getByText('13')).toBeInTheDocument();
  await waitFor(() => expect(ports.length).toBeGreaterThanOrEqual(3));
  const latest = ports.at(-1)!;
  await act(async () => { latest.receive({ type: 'READY' }); latest.receive({ type: 'SET_UNREAD_COUNT', count: 12, snapshot: true }); });
  expect(await screen.findByText('12')).toBeInTheDocument();
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', {
    key: 'piku-auth-session-v1', oldValue: JSON.stringify(b), newValue: JSON.stringify(renewed),
  })); });
  expect(screen.getByText('12')).toBeInTheDocument();
  expect(getAuthSession().revision).toBe(1);
});
