// 알림 변경 신호에는 자격을 넣지 않는다. 수신 탭은 원장을 다시 확인한다.
export const NOTIFICATION_CHANGE_KEY = 'piku-notification-change-v1';
export const NOTIFICATION_CHANGE_EVENT = 'piku-notification-change';

export interface NotificationCountChange { count?: number; expectedCount?: number; resync?: boolean; changeId?: string }

const seenChanges = new Set<string>();
export const newNotificationChangeId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
export const rememberNotificationChange = (id?: string) => {
  if (!id) return true;
  if (seenChanges.has(id)) return false;
  seenChanges.add(id);
  if (seenChanges.size > 256) seenChanges.delete(seenChanges.values().next().value!);
  return true;
};

export const publishNotificationChange = (sessionId: string, change: NotificationCountChange = {}) => {
  // 같은 탭의 직접 SSE 연결도 대기 중인 초기값을 폐기할 수 있게 알린다.
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(NOTIFICATION_CHANGE_EVENT, { detail: sessionId }));
  try {
    localStorage.setItem(NOTIFICATION_CHANGE_KEY, JSON.stringify({
      sessionId, ...change, nonce: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    }));
  } catch { /* 저장소를 사용할 수 없으면 이 탭의 조회만 갱신한다. */ }
};

export const readNotificationChange = (value: string | null): (NotificationCountChange & { sessionId?: string }) | null => {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
};

export const isNotificationChange = (value: string | null, sessionId: string | null) => {
  if (!value || !sessionId) return false;
  try { return JSON.parse(value)?.sessionId === sessionId; }
  catch { return false; }
};
