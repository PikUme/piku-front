import axios, { AxiosError } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { BearerUserMismatchError, verifyBearerUser } from '../verifyBearer';

afterEach(() => vi.restoreAllMocks());

it('후보 토큰으로 직접 본인을 확인하고 매번 새 URL을 사용한다', async () => {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { user: { id: 'a' } } });
  await expect(verifyBearerUser('candidate', 'a')).resolves.toBe('a');
  await verifyBearerUser('candidate', 'a');
  expect(get.mock.calls[0][1]).toMatchObject({
    withCredentials: true, headers: { Authorization: 'Bearer candidate' },
    params: { __pikuFresh: expect.any(String) },
  });
  expect(get.mock.calls[0][1]?.params.__pikuFresh).not.toBe(get.mock.calls[1][1]?.params.__pikuFresh);
  await expect(verifyBearerUser('candidate', 'b')).rejects.toBeInstanceOf(BearerUserMismatchError);
});

it('후보 확인 오류의 요청 자격을 제거한다', async () => {
  const error = new AxiosError('offline');
  error.config = { headers: { Authorization: 'Bearer candidate' } } as never;
  vi.spyOn(axios, 'get').mockRejectedValue(error);
  await expect(verifyBearerUser('candidate', 'a')).rejects.toBe(error);
  expect((error.config as unknown as { headers: Record<string, string> }).headers.Authorization).toBeUndefined();
});
