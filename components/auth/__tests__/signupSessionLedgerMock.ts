// 컴포넌트 테스트에서 세션 원장을 문서 저장소에 연결한다.
import { AuthSessionChangedError, getAuthSession, newAuthSession, sameSession, writeAuthSession, type AuthSession } from '@/lib/auth/sessionCoordinator';

export async function assertSessionCurrent(expected: AuthSession) {
  const current = getAuthSession();
  if (!sameSession(expected, current) || expected.token !== current.token || expected.revision !== current.revision)
    throw new AuthSessionChangedError();
}

export async function commitAuthSession(next: AuthSession, expected: AuthSession, _verified = false, isCurrent: () => boolean = () => true) {
  await assertSessionCurrent(expected);
  if (!isCurrent()) throw new AuthSessionChangedError();
  writeAuthSession(next);
}

export async function beginLoginSession() {
  const current = getAuthSession();
  const snapshot = newAuthSession(null);
  await commitAuthSession(snapshot, current);
  return { previous: null, snapshot };
}
