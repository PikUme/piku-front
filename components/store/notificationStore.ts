import { create } from 'zustand';

interface NotificationState {
  unreadCount: number;
  unreadSessionId: string | null;
  snapshotVersion: number;
  notificationVisible: boolean;
  setUnreadSnapshot: (count: number, sessionId?: string) => void;
  setNotificationVisible: (visible: boolean) => void;
  setUnreadCount: (count: number, sessionId?: string) => void;
  incrementUnreadCount: () => void;
  decrementUnreadCount: () => void;
}

const useNotificationStore = create<NotificationState>((set) => ({
  unreadCount: 0,
  unreadSessionId: null,
  snapshotVersion: 0,
  notificationVisible: false,
  setUnreadSnapshot: (count, sessionId) => set(state => ({
    unreadCount: count, unreadSessionId: sessionId ?? state.unreadSessionId, snapshotVersion: state.snapshotVersion + 1,
  })),
  setNotificationVisible: (notificationVisible) => set({ notificationVisible }),
  setUnreadCount: (count, sessionId) => set(state => ({
    unreadCount: count, unreadSessionId: sessionId ?? state.unreadSessionId,
  })),
  incrementUnreadCount: () => set((state) => ({ unreadCount: state.unreadCount + 1 })),
  decrementUnreadCount: () => set((state) => ({ unreadCount: Math.max(0, state.unreadCount - 1) })),
}));

export default useNotificationStore;
