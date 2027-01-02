// 알림 변경 신호에는 자격을 넣지 않는다. 수신 탭은 원장을 다시 확인한다.
export const NOTIFICATION_CHANGE_KEY = 'piku-notification-change-v1';

export const publishNotificationChange = (sessionId: string) => {
  try {
    localStorage.setItem(NOTIFICATION_CHANGE_KEY, JSON.stringify({
      sessionId, nonce: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    }));
  } catch { /* 저장소를 사용할 수 없으면 이 탭의 조회만 갱신한다. */ }
};

export const isNotificationChange = (value: string | null, sessionId: string | null) => {
  if (!value || !sessionId) return false;
  try { return JSON.parse(value)?.sessionId === sessionId; }
  catch { return false; }
};
