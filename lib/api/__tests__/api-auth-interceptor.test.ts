import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';

const auth = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
  handleAuthFailure: vi.fn(),
}));
vi.mock('@/lib/auth/tokenManager', () => auth);
import api from '../api';

describe('공통 인증 인터셉터', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.getAccessToken.mockReturnValue('old-token');
    auth.refreshAccessToken.mockImplementation(async () => {
      auth.getAccessToken.mockReturnValue('new-token');
      return 'new-token';
    });
  });

  it.each(['/auth/signup', '/auth/login', '/auth/reissue'])('%s의 401은 갱신하거나 재전송하지 않는다', async url => {
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw { config, response: { status: 401 } };
    });
    await expect(api.post(url, {}, { adapter })).rejects.toMatchObject({ response: { status: 401 } });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
    expect(auth.handleAuthFailure).not.toHaveBeenCalled();
  });

  it('가입 POST의 403은 로그아웃·갱신·재전송 없이 전달한다', async () => {
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw { config, response: { status: 403, data: { detail: '가입 요청을 확인해주세요.' } } };
    });
    await expect(api.post('/auth/signup', {}, { adapter })).rejects.toMatchObject({
      response: { status: 403, data: { detail: '가입 요청을 확인해주세요.' } },
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
    expect(auth.handleAuthFailure).not.toHaveBeenCalled();
  });

  it('일반 API의 403은 기존 인증 실패 처리를 수행한다', async () => {
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw { config, response: { status: 403 } };
    });
    await expect(api.get('/auth/me', { adapter })).rejects.toMatchObject({ response: { status: 403 } });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(auth.handleAuthFailure).toHaveBeenCalledTimes(1);
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('일반 API의 401은 갱신 후 원 요청을 한 번 재시도한다', async () => {
    let attempts = 0;
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      attempts += 1;
      if (attempts === 1) throw { config, response: { status: 401 } };
      expect(config.headers.Authorization).toBe('Bearer new-token');
      return { config, status: 200, statusText: 'OK', headers: {}, data: { user: {} } };
    });
    await expect(api.get('/auth/me', { adapter })).resolves.toMatchObject({ status: 200 });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(auth.refreshAccessToken).toHaveBeenCalledTimes(1);
  });
});
