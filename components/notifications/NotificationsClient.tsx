'use client';

import { useVerifiedNotificationSession } from '@/lib/auth/useVerifiedNotificationSession';
import { assertNotificationSession } from '@/lib/auth/sessionLedger';

import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useCallback, useState } from 'react';
import { useMediaQuery } from 'react-responsive';
import { deleteNotification, getNotifications, markNotificationAsRead, markAllNotificationsAsRead } from '@/lib/api/notification';
import { getDiaryById } from '@/lib/api/diary';
import { Notification } from '@/types/notification';
import type { DiaryDetail } from '@/types/diary';
import DiaryDetailModal from '../diary/DiaryDetailModal';
import DiaryDetailModalSkeleton from '../diary/DiaryDetailModalSkeleton';
import DiaryStoryModal from '../diary/DiaryStoryModal';
import DiaryStoryModalSkeleton from '../diary/DiaryStoryModalSkeleton';
import { getNotificationNavigationPath } from '@/lib/utils/notification';
import { getApiErrorMessage, hasProblemType } from '@/lib/utils/apiError';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useDelayedLoading } from '@/hooks/useDelayedLoading';
import { Trash2, Loader2, Check } from 'lucide-react';
import useNotificationStore from '../store/notificationStore';
import useAuthStore from '../store/authStore';
import AnonymousProfileIcon from '@/components/common/AnonymousProfileIcon';
import { getAuthSession, isLoginAttemptPending, sameSession, type AuthSession } from '@/lib/auth/sessionCoordinator';
import { publishNotificationChange, NOTIFICATION_CHANGE_KEY, isNotificationChange, newNotificationChangeId, rememberNotificationChange } from '@/lib/notifications/sessionChanges';
import { publishUnreadCountToSseWorker, requestUnreadSnapshot } from '@/lib/sse/sseSharedWorkerClient';

const RESOURCE_NOT_FOUND =
  'https://api.pikume.com/problems/common/resource-not-found';

const DIARY_MODAL_NOTIFICATION_TYPES = new Set<Notification['type']>([
  'LIKE',
  'COMMENT',
  'REPLY',
  'FRIEND_DIARY',
]);

const isAnonymousDiaryNotification = (notification: Notification) =>
  notification.relatedDiaryId !== null &&
  notification.diaryUserId === null &&
  notification.avatarUrl === null &&
  notification.nickname === '익명';

const NotificationsClient = () => {
  const { user, authStatus } = useAuthStore();
  const { retainedIdentity, identityVerified, credentialVerified } = useVerifiedNotificationSession(user?.id, authStatus === 'authenticated');
  const session = getAuthSession();
  if ((!identityVerified && !retainedIdentity) || authStatus !== 'authenticated' || !user || !session.token ||
      session.loggingOut || session.transitioning || session.failureId || session.userId !== user.id) return null;
  return <SessionNotifications key={session.id + ':' + user.id} visible={identityVerified} credentialVerified={credentialVerified} />;
};

const SessionNotifications = ({ visible, credentialVerified }: { visible: boolean; credentialVerified: boolean }) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { user, isLoggedIn } = useAuthStore();
  const session = getAuthSession();
  const sessionKey = isLoggedIn && user?.id && session.userId === user.id &&
    session.token && !session.loggingOut && !session.transitioning && !session.failureId ? session.id : null;
  useEffect(() => {
    setSelectedDiary(null);
    setIsLoadingDetail(false);
    isLoadingDetailRef.current = false;
    return () => {
      void queryClient.cancelQueries({ queryKey: ['notifications', user?.id, sessionKey] });
      queryClient.removeQueries({ queryKey: ['notifications', user?.id, sessionKey] });
    };
  }, [sessionKey, user?.id, queryClient]);
  const { setUnreadCount, decrementUnreadCount, unreadCount, snapshotVersion } = useNotificationStore();
  const listSnapshot = useRef<{ count: number; version: number } | null>(null);
  const lastListInvalidation = useRef<string | null>(null);
  const lastVerifiedRevision = useRef(session.revision);
  useEffect(() => {
    if (!credentialVerified) return;
    if (lastVerifiedRevision.current !== session.revision) {
      lastVerifiedRevision.current = session.revision;
      void queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
    }
  }, [credentialVerified, session.revision, sessionKey, user?.id, queryClient]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== NOTIFICATION_CHANGE_KEY || !isNotificationChange(event.newValue, sessionKey)) return;
      const current = getAuthSession();
      if (!user?.id || current.id !== sessionKey || current.userId !== user.id) return;
      void assertNotificationSession(current, user.id).then(() => {
        if (getAuthSession().id === sessionKey) {
          void queryClient.invalidateQueries({ queryKey: ['notifications', user.id, sessionKey] });
        }
      }).catch(() => {});
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [sessionKey, user?.id, queryClient]);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const [selectedDiary, setSelectedDiary] = useState<DiaryDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const isLoadingDetailRef = useRef(false);
  const mountedRef = useRef(true);
  const pendingRows = useRef(new Set<number>());
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const isDetailSkeletonVisible = useDelayedLoading(isLoadingDetail);
  const isDesktop = useMediaQuery({ query: '(min-width: 768px)' });
  useBodyScrollLock(Boolean(visible && (selectedDiary || isDetailSkeletonVisible)));

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetching,
    isLoading,
  } = useInfiniteQuery({
    queryKey: ['notifications', user?.id, sessionKey],
    enabled: Boolean(sessionKey && credentialVerified),
    queryFn: async ({ pageParam = 0, signal }) => {
      const current = getAuthSession();
      if (!sessionKey || current.id !== sessionKey || current.userId !== user?.id ||
          current.loggingOut || current.transitioning || current.failureId) throw new Error('인증 세션이 변경되었습니다.');
      const start = useNotificationStore.getState();
      const result = await getNotifications(pageParam, 20, signal);
      if (pageParam === 0) {
        const end = useNotificationStore.getState();
        listSnapshot.current = start.unreadCount === end.unreadCount && start.snapshotVersion === end.snapshotVersion
          ? { count: end.unreadCount, version: end.snapshotVersion ?? 0 } : null;
      }
      return result;
    },
    getNextPageParam: (lastPage) => {
      return lastPage.last ? undefined : lastPage.number + 1;
    },
    initialPageParam: 0,
  });

  // 배지가 먼저 바뀌면 목록도 다시 조회한다. 재조회가 끝나기 전 행은 수치 추정에 쓰지 않는다.
  useEffect(() => {
    if (!data || isFetching || !credentialVerified) return;
    if (listSnapshot.current?.count === unreadCount && listSnapshot.current?.version === (snapshotVersion ?? 0)) {
      lastListInvalidation.current = null;
      return;
    }
    const target = JSON.stringify([unreadCount, snapshotVersion ?? 0]);
    if (lastListInvalidation.current === target) return;
    lastListInvalidation.current = target;
    void queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
  }, [data, isFetching, unreadCount, snapshotVersion, credentialVerified, queryClient, user?.id, sessionKey]);

  const notifications = data?.pages.flatMap((page) => page.content) || [];

  const captureCount = () => {
    const state = useNotificationStore.getState();
    const version = state.snapshotVersion ?? 0;
    const listFresh = listSnapshot.current?.count === state.unreadCount && listSnapshot.current?.version === version &&
      queryClient.isFetching({ queryKey: ['notifications', user?.id, sessionKey] }) === 0;
    return { version, count: state.unreadCount, listFresh };
  };
  type CountSnapshot = ReturnType<typeof captureCount>;
  const applyCountChange = (session: AuthSession, initial: CountSnapshot, all = false) => {
    const current = captureCount();
    // 재연결의 서버 초기값이 변경 응답보다 먼저 도착하면 다시 감소시키지 않는다.
    if (!initial.listFresh || current.version !== initial.version || current.count !== initial.count) {
      requestUnreadSnapshot(session.id);
      publishNotificationChange(session.id, { resync: true });
      return;
    }
    if (all) setUnreadCount(0);
    else decrementUnreadCount();
    const count = useNotificationStore.getState().unreadCount;
    const changeId = newNotificationChangeId();
    rememberNotificationChange(changeId);
    publishUnreadCountToSseWorker(count, session.id, current.count, changeId);
    publishNotificationChange(session.id, { count, expectedCount: current.count, changeId });
  };

  const isCurrentSession = (session: AuthSession) => {
    const current = getAuthSession();
    return Boolean(!isLoginAttemptPending() && sessionKey && session.id === sessionKey && current.id === sessionKey &&
      !current.loggingOut && !current.transitioning && !current.failureId &&
      current.userId === user?.id && sameSession(session, current));
  };
  const verifyCurrent = async (session: AuthSession) => {
    if (!isCurrentSession(session) || !user?.id) return false;
    try { await assertNotificationSession(getAuthSession(), user.id); return isCurrentSession(session); }
    catch { return false; }
  };
   const requireCurrentSession = (session: AuthSession) => {
    if (!isCurrentSession(session)) throw new Error('인증 세션이 변경되었습니다.');
  };

  const readMutation = useMutation({
    mutationFn: async ({ id, session }: { id: number; session: AuthSession; count: CountSnapshot }) => {
      requireCurrentSession(session);
      await markNotificationAsRead(id);
    },
    onSuccess: async (_result, { session, count }) => {
      if (!await verifyCurrent(session)) return;
      queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
      applyCountChange(session, count);
    },
  });

  const readAllMutation = useMutation({
    mutationFn: async ({ session }: { session: AuthSession; count: CountSnapshot }) => {
      requireCurrentSession(session);
      await markAllNotificationsAsRead();
    },
    onSuccess: async (_result, { session, count }) => {
      if (!await verifyCurrent(session)) return;
      queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
      applyCountChange(session, count, true);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async ({ id, session }: { id: number; session: AuthSession; unread: boolean; count: CountSnapshot }) => {
      requireCurrentSession(session);
      await deleteNotification(id);
    },
    onSuccess: async (_result, { session, unread, count }) => {
      if (!await verifyCurrent(session)) return;
      queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
      if (unread) applyCountChange(session, count);
      else publishNotificationChange(session.id);
    },
    // 연속 삭제로 observer가 바뀌어도 각 요청의 행 잠금을 해제한다.
    onSettled: (_result, _error, { id }) => { pendingRows.current.delete(id); },
  });

  const resolveNotificationNavigationPath = (notification: Notification) => {
    const path = getNotificationNavigationPath(notification);
    if (path && !path.startsWith('/diary/')) {
      return path;
    }

    if (isAnonymousDiaryNotification(notification) && path) {
      return path;
    }

    return path;
  };

  const openNotification = async (notification: Notification) => {
    const session = getAuthSession();
    const isCurrent = () => mountedRef.current && isCurrentSession(session);
    if (!isCurrent()) return;
    if (!notification.isRead) {
      try {
        await readMutation.mutateAsync({ id: notification.id, session, count: captureCount() });
        if (!isCurrent()) return;
      } catch (error) {
        if (!isCurrent() || !await verifyCurrent(session)) return;
        if (hasProblemType(error, RESOURCE_NOT_FOUND)) {
          queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
        } else {
          alert(getApiErrorMessage(error, '알림 읽음 처리에 실패했습니다.'));
        }
      }
    }

    // 일부 일기 알림은 페이지 이동 대신 모달로 상세를 보여준다.
    if (
      DIARY_MODAL_NOTIFICATION_TYPES.has(notification.type) &&
      notification.relatedDiaryId !== null
    ) {
      if (isLoadingDetailRef.current) return;
      isLoadingDetailRef.current = true;
      setIsLoadingDetail(true);
      try {
        const diary = await getDiaryById(notification.relatedDiaryId, true);
        if (isCurrent() && await verifyCurrent(session) && isCurrent()) setSelectedDiary(diary);
      } catch (error) {
        if (!isCurrent() || !await verifyCurrent(session)) return;
        console.error('일기 정보를 불러오는데 실패했습니다:', error);
        alert(getApiErrorMessage(error, '일기 정보를 불러오는데 실패했습니다.'));
      } finally {
        if (isCurrent()) { isLoadingDetailRef.current = false; setIsLoadingDetail(false); }
      }
      return;
    }

    const url = await resolveNotificationNavigationPath(notification);
    if (url && isCurrent() && await verifyCurrent(session) && isCurrent()) {
      router.push(url);
    }
  };

  const handleNotificationClick = async (notification: Notification) => {
    if (pendingRows.current.has(notification.id)) return;
    pendingRows.current.add(notification.id);
    try { await openNotification(notification); }
    finally { pendingRows.current.delete(notification.id); }
  };

  const hasDetailHistoryEntryRef = useRef(false);

  const handleCloseModal = useCallback(() => {
    hasDetailHistoryEntryRef.current = false;
    setSelectedDiary(null);
  }, []);

  // 모달 열림 시 history 관리
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (event.state?.modal === 'notification-diary-detail') {
        return;
      }

      hasDetailHistoryEntryRef.current = false;
      handleCloseModal();
    };

    if (selectedDiary) {
      if (!hasDetailHistoryEntryRef.current) {
        window.history.pushState({ modal: 'notification-diary-detail' }, '');
        hasDetailHistoryEntryRef.current = true;
      }
      window.addEventListener('popstate', handlePopState);
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [selectedDiary, handleCloseModal]);

  const handleDeleteClick = (e: React.MouseEvent, notification: Notification) => {
    e.stopPropagation();
    if (pendingRows.current.has(notification.id)) return;
    pendingRows.current.add(notification.id);
    const session = getAuthSession();
    const isCurrent = () => mountedRef.current && isCurrentSession(session);
    deleteMutation.mutate({ id: notification.id, session, unread: !notification.isRead, count: captureCount() }, {
      onError: async (error) => {
        if (!isCurrent() || !await verifyCurrent(session)) return;
        if (hasProblemType(error, RESOURCE_NOT_FOUND)) {
          queryClient.invalidateQueries({ queryKey: ['notifications', user?.id, sessionKey] });
          return;
        }

        alert(getApiErrorMessage(error, '알림 삭제에 실패했습니다.'));
      },
    });
  };

  const handleMarkAllAsRead = () => {
    readAllMutation.mutate({ session: getAuthSession(), count: captureCount() });
  };

  // Intersection Observer를 사용한 무한스크롤
  const lastNotificationRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (isFetchingNextPage) return;
      if (observerRef.current) observerRef.current.disconnect();
      
      observerRef.current = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasNextPage) {
          fetchNextPage();
        }
      });
      
      if (node) observerRef.current.observe(node);
    },
    [isFetchingNextPage, hasNextPage, fetchNextPage]
  );

  // 같은 로그인은 확인 중에도 모달 상태를 보존하고 화면만 잠시 숨긴다.
  if (!visible) return null;
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
      </div>
    );
  }

  const hasUnreadNotifications = notifications.some(n => !n.isRead);

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-2xl font-bold">알림</h1>
        {hasUnreadNotifications && (
          <button
            onClick={handleMarkAllAsRead}
            disabled={readAllMutation.isPending}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 rounded-lg transition-colors disabled:opacity-50"
          >
            <Check size={18} />
            모두 읽기
          </button>
        )}
      </div>
      {notifications.length === 0 ? (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          모든 알림을 확인 완료했어요.
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {notifications.map((notification, index) => (
              <div
                key={notification.id}
                ref={index === notifications.length - 1 ? lastNotificationRef : null}
                className={`flex items-center justify-between p-3 rounded-lg cursor-pointer ${
                  notification.isRead
                    ? 'bg-white dark:bg-gray-800'
                    : 'bg-blue-50 dark:bg-blue-900/50'
                } hover:bg-gray-100 dark:hover:bg-gray-700`}
                onClick={() => {
                  void handleNotificationClick(notification);
                }}
              >
                <div className="flex items-center flex-1">
                  {notification.avatarUrl ? (
                    <Image
                      src={notification.avatarUrl}
                      alt={`${notification.nickname}'s avatar`}
                      width={40}
                      height={40}
                      className="rounded-full mr-4"
                    />
                  ) : isAnonymousDiaryNotification(notification) ? (
                    <AnonymousProfileIcon
                      className="mr-4 h-10 w-10"
                      iconSize={22}
                    />
                  ) : null}
                  <div className="flex-1">
                    <p>
                      <span className="font-semibold">{notification.nickname}</span>
                      {` ${notification.message}`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center space-x-2 ml-4">
                  {notification.thumbnailUrl && (
                    <Image
                      src={notification.thumbnailUrl}
                      alt="thumbnail"
                      width={40}
                      height={40}
                      className="rounded-md"
                    />
                  )}
                  <button
                    onClick={(e) => handleDeleteClick(e, notification)}
                    className="p-2 rounded-full hover:bg-gray-200 dark:hover:bg-gray-600"
                  >
                    <Trash2 size={20} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          
          {/* 로딩 인디케이터 */}
          {isFetchingNextPage && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
            </div>
          )}
        </>
      )}
      {isDetailSkeletonVisible &&
        (isDesktop ? (
          <DiaryDetailModalSkeleton />
        ) : (
          <DiaryStoryModalSkeleton />
        ))}
      {!isLoadingDetail &&
        selectedDiary &&
        (isDesktop ? (
          <DiaryDetailModal
            diary={selectedDiary}
            onClose={handleCloseModal}
          />
        ) : (
          <DiaryStoryModal
            diary={selectedDiary}
            onClose={handleCloseModal}
          />
        ))}
    </div>
  );
};

export default NotificationsClient;
