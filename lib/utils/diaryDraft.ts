import type { PrivacyStatus } from '@/types/diary';

const PREFIX = 'pikume:diary-draft:v1:';
const PRIVACY: PrivacyStatus[] = ['PUBLIC', 'FRIENDS', 'PRIVATE', 'ANONYMOUS'];

export type DiaryDraft = {
  version: 1;
  content: string;
  status: PrivacyStatus;
  updatedAt: number;
};

export type DraftRead = { ok: true; draft: DiaryDraft | null } | { ok: false };

export const diaryDraftKey = (userId: string, date: string) =>
  `${PREFIX}${encodeURIComponent(userId)}:${date}`;

const isDraft = (value: unknown): value is DiaryDraft => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const draft = value as Partial<DiaryDraft>;
  return draft.version === 1 && typeof draft.content === 'string' &&
    draft.content.length > 0 && draft.content.length <= 500 &&
    PRIVACY.includes(draft.status as PrivacyStatus) &&
    typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt) && draft.updatedAt > 0;
};

export const readDiaryDraft = (userId: string, date: string): DraftRead => {
  try {
    const raw = window.localStorage.getItem(diaryDraftKey(userId, date));
    if (!raw) return { ok: true, draft: null };
    try {
      const value: unknown = JSON.parse(raw);
      return { ok: true, draft: isDraft(value) ? value : null };
    } catch {
      return { ok: true, draft: null };
    }
  } catch {
    return { ok: false };
  }
};

export const saveDiaryDraft = (userId: string, date: string, content: string, status: PrivacyStatus): boolean => {
  try {
    if (!content) window.localStorage.removeItem(diaryDraftKey(userId, date));
    else window.localStorage.setItem(diaryDraftKey(userId, date), JSON.stringify({
      version: 1, content: content.slice(0, 500), status, updatedAt: Date.now(),
    } satisfies DiaryDraft));
    return true;
  } catch {
    return false;
  }
};

export const clearDiaryDraft = (userId: string, date: string): boolean => {
  try {
    window.localStorage.removeItem(diaryDraftKey(userId, date));
    return true;
  } catch {
    return false;
  }
};

export const clearDiaryDraftsForUser = (userId: string): boolean => {
  try {
    const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    keys.forEach(key => window.localStorage.removeItem(key));
    return true;
  } catch {
    return false;
  }
};
