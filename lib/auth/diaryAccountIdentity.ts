import { getAuthSession } from '@/lib/auth/sessionCoordinator';
import { handleAuthFailure, sessionOwner } from '@/lib/auth/tokenManager';

// 계정 불일치에서는 초안을 건드리지 않고 현재 인증만 종료한다.
export const invalidateStaleDiaryIdentity = async (actualUserId: string, token: string): Promise<boolean> => {
  if (typeof window === 'undefined' || !actualUserId || !token) return false;
  const session = getAuthSession();
  if (session.token !== token || session.loggingOut) return false;
  const owner = sessionOwner(session);
  if (!owner || owner === actualUserId) return false;
  await handleAuthFailure(session);
  return true;
};
