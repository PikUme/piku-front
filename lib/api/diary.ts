import api from './api';
import type {
  CursorPage,
  DiaryDetail,
  PrivacyStatus,
  DiaryUpdateRequest,
  DiaryUpdateResponse,
} from '@/types/diary';

interface DiaryImageInfo {
  type: 'AI_IMAGE' | 'USER_IMAGE';
  order: number;
  aiPhotoId?: number;
  photoIndex?: number;
}

interface DiaryDTO {
  status: string;
  content: string;
  imageInfos: DiaryImageInfo[];
  date: string;
}

export interface DiaryCreateRequest {
  diary: DiaryDTO;
  photos?: File[];
}

const requireAuthorId = (userId: string) => {
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('인증 계정을 확인할 수 없습니다.');
  }
};

export const createDiary = async (diaryData: DiaryCreateRequest, expectedUserId: string) => {
  requireAuthorId(expectedUserId);
  const formData = new FormData();

  // DiaryDTO를 JSON 문자열로 변환하여 추가
  formData.append('diary', new Blob([JSON.stringify(diaryData.diary)], { type: 'application/json' }));

  // 사용자 사진 파일 추가
  if (diaryData.photos) {
    diaryData.photos.forEach(photoFile => {
      formData.append('photos', photoFile);
    });
  }

  const response = await api.post('/diary', formData, {
    expectedUserId,
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  if (response.status !== 201) {
    throw new Error('일기 등록 결과를 확인할 수 없습니다.');
  }
  return response.data;
};

export const updateDiary = async (
  diaryId: number,
  diaryData: DiaryUpdateRequest,
): Promise<DiaryUpdateResponse> => {
  const response = await api.patch(`/diary/${diaryId}`, {
    status: diaryData.status,
    content: diaryData.content,
  });
  return response.data;
};

export const getRemainingAiRequests = async (): Promise<number> => {
  const response = await api.get('/diary/ai/generate');
  return response.data.remainingRequests;
};

export const generateAiPhotos = async (
  content: string,
  characterId: number,
  expectedUserId: string,
) => {
  if (!content || content.trim().length === 0) {
    return null;
  }

  requireAuthorId(expectedUserId);
  const photo = await api.post('/diary/ai/generate', {
    content,
    characterId,
  }, { expectedUserId });
  return photo.data;
};

export interface CalendarDiaryResponseDTO {
  diaryId: number;
  coverPhotoUrl: string;
  date: string; // 'yyyy-MM-dd'
  imageCount?: number;
  status?: PrivacyStatus;
}

export const getUserGallery = async (
  userId: string,
  cursor?: string | null,
  limit = 10,
): Promise<CursorPage<CalendarDiaryResponseDTO>> => {
  const params: { cursor?: string; limit: number } = { limit };

  if (cursor != null) {
    params.cursor = cursor;
  }

  const response = await api.get<CursorPage<CalendarDiaryResponseDTO>>(
    `/diary/user/${userId}/gallery`,
    { params },
  );

  return response.data;
};

export const getMonthlyDiaries = async (
  userId: string,
  year: number,
  month: number,
  options?: { fresh?: boolean; signal?: AbortSignal },
): Promise<CalendarDiaryResponseDTO[]> => {
  try {
    const url = `/diary/user/${userId}/monthly?year=${year}&month=${month}`;
    const response = options?.fresh || options?.signal
      ? await api.get(url, {
          ...(options.fresh ? { headers: { 'Cache-Control': 'no-cache, no-store' }, guardFreshAuth: true } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        })
      : await api.get(url);
    if (options?.fresh && (response.status !== 200 || !Array.isArray(response.data))) {
      throw new Error('일기 작성 여부를 확인할 수 없습니다.');
    }
    return response.data;
  } catch (error) {
    if (!options?.fresh && !options?.signal) console.error('Error fetching monthly diaries:', error);
    throw error;
  }
};

export const getDiaryById = async (
  diaryId: number,
  notificationDetail = false,
  options?: { authenticated?: boolean; anonymousPublic?: boolean },
): Promise<DiaryDetail> => {
  try {
    const response = await api.get<DiaryDetail>(`/diary/${diaryId}`, {
      notificationDetail, ...(options?.authenticated ? { guardFreshAuth: true } : {}),
      ...(options?.anonymousPublic ? { anonymousPublic: true } : {}),
    });
    return response.data;
  } catch (error) {
    console.error('일기 상세 조회 API 오류:', error);
    throw error;
  }
};

export const deleteDiary = async (diaryId: number): Promise<void> => {
  try {
    await api.delete(`/diary/${diaryId}`);
  } catch (error) {
    console.error('일기 삭제 API 오류:', error);
    throw error;
  }
};
