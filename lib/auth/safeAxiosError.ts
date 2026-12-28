import type { AxiosError } from 'axios';

// 오류의 상태와 문제 응답은 유지하고 요청 인증 정보는 제거한다.
export const safeAxiosError = (error: AxiosError) => {
  error.toJSON = () => ({ name: error.name, message: error.message, code: error.code, status: error.response?.status });
  for (const config of new Set([error.config, error.response?.config])) {
    if (!config) continue;
    delete config.headers?.Authorization;
    delete config.headers?.['Device-Id'];
    delete config.headers?.Cookie;
    config.data = undefined;
  }
  error.request = undefined;
  return error;
};
