import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { AUTH_TOKEN_KEY } from '@/lib/constants';

const auth = vi.hoisted(() => ({
  refreshAccessToken: vi.fn(),
  handleAuthFailure: vi.fn(),
}));
vi.mock('@/lib/auth/tokenManager', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth/tokenManager')>(),
  ...auth,
}));
import api from '../api';

describe('공통 인증 인터셉터', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    localStorage.setItem(AUTH_TOKEN_KEY, 'old-token');
    // 세션 갱신을 지원하는 인증 인터셉터에서도 실제 저장소 변경을 관찰한다.
    localStorage.setItem('piku-auth-session-v1', JSON.stringify({
      id: 'test-session', revision: 0, token: 'old-token',
    }));
    auth.refreshAccessToken.mockImplementation(async () => {
      localStorage.setItem(AUTH_TOKEN_KEY, 'new-token');
      localStorage.setItem('piku-auth-session-v1', JSON.stringify({
        id: 'test-session', revision: 1, token: 'new-token',
      }));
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

  it('가입 오류에서 비밀번호와 인증 요청 정보를 제거하고 문제 응답은 유지한다', async () => {
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw new AxiosError('가입 실패', undefined, config, { sensitive: true }, {
        config, status: 403, statusText: 'Forbidden', headers: {}, data: { detail: '가입 요청을 확인해주세요.' },
      });
    });
    const error = (await api.post('/auth/signup', { password: 'secret', emailVerificationToken: 'proof' }, {
      adapter, headers: { Authorization: 'Bearer secret' },
    }).catch(error => error)) as AxiosError;
    expect(error.response?.status).toBe(403);
    expect(error.response?.data).toEqual({ detail: '가입 요청을 확인해주세요.' });
    expect(error.config?.data).toBeUndefined();
    expect(error.config?.headers.Authorization).toBeUndefined();
    expect(error.request).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('secret');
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
