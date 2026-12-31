import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiary, generateAiPhotos, getMonthlyDiaries, getUserGallery, updateDiary } from '../diary';
import api from '../api';

vi.mock('../api', () => ({
  default: {
    patch: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const mockPatch = vi.mocked(api.patch);

describe('diary API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('updateDiary는 status와 content만 JSON으로 PATCH 전송한다', async () => {
    const payload = {
      status: 'FRIENDS' as const,
      content: '수정한 일기',
    };
    const response = {
      diaryId: 1,
      ...payload,
      updatedAt: '2026-06-02T10:00:00',
    };
    mockPatch.mockResolvedValue({ data: response });

    const result = await updateDiary(1, payload);

    expect(mockPatch).toHaveBeenCalledWith('/diary/1', payload);
    expect(result).toEqual(response);
  });
});

const mockGet = vi.mocked(api.get);
const mockPost = vi.mocked(api.post);

describe('generateAiPhotos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('일기 내용과 characterId를 함께 POST 전송한다', async () => {
    const photo = { id: 10, url: 'https://example.com/ai.png' };
    mockPost.mockResolvedValue({ data: photo });

    const result = await generateAiPhotos('오늘의 일기', 7, 'u1');

    expect(mockPost).toHaveBeenCalledWith('/diary/ai/generate', {
      content: '오늘의 일기',
      characterId: 7,
    }, { expectedUserId: 'u1' });
    expect(result).toEqual(photo);
  });

  it('내용이 비어 있으면 POST하지 않는다', async () => {
    await expect(generateAiPhotos('   ', 7, 'u1')).resolves.toBeNull();

    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('getUserGallery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('첫 페이지 요청 시 cursor 없이 limit 10을 보낸다', async () => {
    mockGet.mockResolvedValue({
      data: { items: [], nextCursor: null, hasNext: false },
    });

    await getUserGallery('user-1');

    expect(mockGet).toHaveBeenCalledWith('/diary/user/user-1/gallery', {
      params: { limit: 10 },
    });
  });

  it('cursor가 있으면 cursor와 limit을 함께 보낸다', async () => {
    mockGet.mockResolvedValue({
      data: { items: [], nextCursor: null, hasNext: false },
    });

    await getUserGallery('user-1', 'cursor-1');

    expect(mockGet).toHaveBeenCalledWith('/diary/user/user-1/gallery', {
      params: { cursor: 'cursor-1', limit: 10 },
    });
  });
});

it('초안 월별 확인만 캐시를 우회하고 배열이 아닌 응답을 거부한다', async () => {
  mockGet.mockResolvedValueOnce({ status: 200, data: [] });
  await expect(getMonthlyDiaries('u1', 2026, 1, { fresh: true })).resolves.toEqual([]);
  expect(mockGet).toHaveBeenCalledWith('/diary/user/u1/monthly?year=2026&month=1', {
    headers: { 'Cache-Control': 'no-cache, no-store' }, guardFreshAuth: true,
  });
  mockGet.mockResolvedValueOnce({ status: 200, data: null });
  await expect(getMonthlyDiaries('u1', 2026, 1, { fresh: true })).rejects.toThrow();
});

it('등록은 작성자와 multipart를 전달하고 201만 성공으로 처리한다', async () => {
  const diary = { content: '본문', status: 'PRIVATE', date: '2026-01-02', imageInfos: [] };
  const photo = new File(['photo'], 'photo.png', { type: 'image/png' });
  mockPost.mockResolvedValueOnce({ status: 201, data: { id: 1 } });
  await expect(createDiary({ diary, photos: [photo] }, 'u1')).resolves.toEqual({ id: 1 });
  const [url, form, config] = mockPost.mock.calls[0];
  expect(url).toBe('/diary');
  expect((form as FormData).get('photos')).toBe(photo);
  expect(config).toMatchObject({ expectedUserId: 'u1' });
  mockPost.mockResolvedValueOnce({ status: 200, data: {} });
  await expect(createDiary({ diary }, 'u1')).rejects.toThrow('등록 결과');
});
