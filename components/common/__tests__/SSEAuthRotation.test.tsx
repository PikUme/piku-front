import { act, cleanup, render, waitFor } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import SSEInitializer from '../SSEInitializer';
import useAuthStore from '@/components/store/authStore';
import api from '@/lib/api/api';
import { getAuthSession, newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';

const { sources } = vi.hoisted(() => ({
  sources: [] as Array<{
    headers: Record<string, string>;
    onerror?: (event: { status: number }) => void;
    close: ReturnType<typeof vi.fn>;
    readyState: number;
  }>,
}));

vi.mock('event-source-polyfill', () => ({
  EventSourcePolyfill: class {
    onerror?: (event: { status: number }) => void;
    readyState = 1;
    close = vi.fn(() => { this.readyState = 2; });
    headers: Record<string, string>;
    constructor(_url: string, options: { headers: Record<string, string> }) {
      this.headers = options.headers;
      sources.push(this);
    }
  },
}));

afterEach(() => {
  cleanup();
  sources.length = 0;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('SSE와 일반 API의 동시 401은 한 번 갱신하고 새 토큰으로 연결과 요청을 복구한다', async () => {
  localStorage.clear();
  vi.stubGlobal('SharedWorker', undefined);
  writeAuthSession(newAuthSession('old-access'));
  useAuthStore.getState().login({ id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' });
  let finishRefresh!: () => void;
  const refresh = vi.spyOn(axios, 'post').mockImplementation(async () => {
    await new Promise<void>(resolve => { finishRefresh = resolve; });
    return { headers: { authorization: 'Bearer new-access' } };
  });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    const response = { config, status: 200, statusText: 'OK', headers: {}, data: {} };
    if (adapter.mock.calls.length === 1) {
      throw new AxiosError('Unauthorized', undefined, config, undefined, { ...response, status: 401 });
    }
    return response;
  });

  render(<SSEInitializer />);
  expect(sources).toHaveLength(1);
  expect(sources[0].headers.Authorization).toBe('Bearer old-access');
  act(() => sources[0].onerror?.({ status: 401 }));
  const request = api.get('/relation', { adapter });
  await waitFor(() => expect(adapter).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  await act(async () => {
    finishRefresh();
    await request;
  });
  await waitFor(() => expect(sources).toHaveLength(2));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(sources[0].close).toHaveBeenCalled();
  expect(sources[1].headers.Authorization).toBe('Bearer new-access');
  expect(adapter).toHaveBeenCalledTimes(2);
  expect(adapter.mock.calls[1][0].headers.Authorization).toBe('Bearer new-access');
  expect(getAuthSession()).toMatchObject({ token: 'new-access', revision: 1 });
});
