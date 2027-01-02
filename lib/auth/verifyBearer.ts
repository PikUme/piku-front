import axios from 'axios';
import { safeAxiosError } from './safeAxiosError';
import { getServerURL } from '@/lib/utils/url';
export class BearerUserMismatchError extends Error {
  constructor() { super('인증 계정이 변경되었습니다.'); }
}

// 인증 후보는 일반 인터셉터를 거치지 않고 해당 자격으로 직접 확인한다.
export const verifyBearerUser = async (token: string, expectedId?: string): Promise<string> => {
  const response = await axios.get(`${getServerURL()}/auth/me`, {
    withCredentials: true,
    params: { __pikuFresh: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}` },
    headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache, no-store' },
  }).catch(error => { throw axios.isAxiosError(error) ? safeAxiosError(error) : error; });
  const id: unknown = response.data?.user?.id;
  if (response.status !== 200 || typeof id !== 'string' || !id.trim())
    throw new Error('인증 계정을 확인할 수 없습니다.');
  if (expectedId && id !== expectedId) throw new BearerUserMismatchError();
  return id;
};

