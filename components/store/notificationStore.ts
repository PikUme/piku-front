import { create } from 'zustand';

interface NotificationState {
  unreadCount: number;
  snapshotVersion: number;
  notificationVisible: boolean;
  setUnreadSnapshot: (count: number) => void;
  setNotificationVisible: (visible: boolean) => void;
  setUnreadCount: (count: number) => void;
  incrementUnreadCount: () => void;
  decrementUnreadCount: () => void;
}

const useNotificationStore = create<NotificationState>((set) => ({
  unreadCount: 0,
  snapshotVersion: 0,
  notificationVisible: false,
  setUnreadSnapshot: (count) => set(state => ({ unreadCount: count, snapshotVersion: state.snapshotVersion + 1 })),
  setNotificationVisible: (notificationVisible) => set({ notificationVisible }),
  setUnreadCount: (count) => set({ unreadCount: count }),
  incrementUnreadCount: () => set((state) => ({ unreadCount: state.unreadCount + 1 })),
  decrementUnreadCount: () => set((state) => ({ unreadCount: Math.max(0, state.unreadCount - 1) })),
}));

export default useNotificationStore;
