// 단위 테스트에서는 세션 원장을 메모리의 현재 세션으로 대체한다.
// 원장 자체의 트랜잭션은 별도 테스트에서 실제 구현을 사용한다.
const verificationControl = vi.hoisted(() => ({ realHook: false, verify: vi.fn() }));

vi.mock('@/lib/auth/sessionLedger', async () => {
  const sessions = await import('@/lib/auth/sessionCoordinator');
  return {
    hasSharedSessionLedger: () => true,
    assertSessionCurrent: async () => {},
    markLedgerLoggingOut: async () => {},
    beginLoginSession: async () => {
      const previous = sessions.getAuthSession();
      const snapshot = previous.token ? { ...previous, uncertain: true, transitioning: true } : previous;
      if (previous.token) sessions.writeAuthSession(snapshot);
      return { previous: previous.token ? previous : null, snapshot };
    },
    commitAuthSession: async (next: import('@/lib/auth/sessionCoordinator').AuthSession) => sessions.writeAuthSession(next),
    recordVerifiedSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) => expected,
    verifyNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession) =>
      verificationControl.realHook ? verificationControl.verify(expected) : expected,
    assertNotificationSession: async (expected: import('@/lib/auth/sessionCoordinator').AuthSession, userId: string) => {
      const current = sessions.getAuthSession();
      if (!sessions.sameSession(expected, current) || current.loggingOut || current.userId !== userId)
        throw new sessions.AuthSessionChangedError();
    },
  };
});
vi.mock('@/lib/auth/useVerifiedNotificationSession', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth/useVerifiedNotificationSession')>();
  return {
    useVerifiedNotificationSession: (userId?: string, enabled = true) => verificationControl.realHook
      ? actual.useVerifiedNotificationSession(userId, enabled)
      : { retainedIdentity: !!userId && enabled, identityVerified: !!userId && enabled,
          credentialVerified: !!userId && enabled },
  };
});
import { newAuthSession, writeAuthSession } from '@/lib/auth/sessionCoordinator';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, act, within } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { Page } from '@/types/api';
import type { Notification } from '@/types/notification';
import NotificationsClient from '../NotificationsClient';
import { getDiaryById } from '@/lib/api/diary';
import {
  deleteNotification,
  getNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '@/lib/api/notification';

const mockPush = vi.fn();
const {
  mockDecrementUnreadCount,
  mockSetUnreadCount,
  mockPublishUnreadCountToSseWorker,
  mockRequestUnreadSnapshot,
  mockUnreadCountState,
} = vi.hoisted(() => ({
  mockDecrementUnreadCount: vi.fn(),
  mockSetUnreadCount: vi.fn(),
  mockPublishUnreadCountToSseWorker: vi.fn(),
  mockRequestUnreadSnapshot: vi.fn(),
  mockUnreadCountState: { value: 3, version: 0 },
}));

const mockViewport = vi.hoisted(() => ({
  isDesktop: true,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock('react-responsive', () => ({
  useMediaQuery: () => mockViewport.isDesktop,
}));

vi.mock('../../diary/DiaryDetailModal', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="diary-detail-modal">
      <button data-testid="close-detail-modal" onClick={onClose}>close</button>
    </div>
  ),
}));

vi.mock('../../diary/DiaryStoryModal', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="diary-story-modal">
      <button data-testid="close-story-modal" onClick={onClose}>close</button>
    </div>
  ),
}));

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => <img {...props} />,
}));

vi.mock('@/lib/api/notification', () => ({
  getNotifications: vi.fn(),
  markNotificationAsRead: vi.fn(),
  markAllNotificationsAsRead: vi.fn(),
  deleteNotification: vi.fn(),
}));

vi.mock('@/lib/api/diary', () => ({
  getDiaryById: vi.fn(),
}));

vi.mock('@/lib/sse/sseSharedWorkerClient', () => ({
  publishUnreadCountToSseWorker: mockPublishUnreadCountToSseWorker,
  requestUnreadSnapshot: mockRequestUnreadSnapshot,
}));

vi.mock('../../store/notificationStore', () => {
  const useNotificationStore = () => ({
    unreadCount: mockUnreadCountState.value,
    snapshotVersion: mockUnreadCountState.version,
    setUnreadCount: mockSetUnreadCount,
    decrementUnreadCount: mockDecrementUnreadCount,
  });
  useNotificationStore.getState = () => ({
    unreadCount: mockUnreadCountState.value,
    snapshotVersion: mockUnreadCountState.version,
  });

  return { default: useNotificationStore };
});

vi.mock('../../store/authStore', () => ({
  default: () => ({
    user: { id: 'a' }, authStatus: 'authenticated', isLoggedIn: true,
  }),
}));

class MockIntersectionObserver implements IntersectionObserver {
  root = null;
  rootMargin = '';
  scrollMargin = '';
  thresholds = [0];

  constructor(_callback: IntersectionObserverCallback) {}

  disconnect = vi.fn();
  observe = vi.fn();
  takeRecords = vi.fn().mockReturnValue([]);
  unobserve = vi.fn();
}

vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

const mockGetNotifications = vi.mocked(getNotifications);
const mockMarkNotificationAsRead = vi.mocked(markNotificationAsRead);
const mockGetDiaryById = vi.mocked(getDiaryById);
const mockDeleteNotification = vi.mocked(deleteNotification);

const makeNotification = (
  overrides: Partial<Notification> = {},
): Notification => ({
  id: 1,
  message: 'liked your diary',
  nickname: 'tester',
  avatarUrl: 'https://example.com/avatar.png',
  type: 'LIKE',
  relatedDiaryId: 42,
  thumbnailUrl: null,
  isRead: false,
  diaryDate: '2026-03-17',
  diaryUserId: 'user-1',
  ...overrides,
});

const makePage = (notifications: Notification[]): Page<Notification> => ({
  content: notifications,
  pageable: {
    pageNumber: 0,
    pageSize: 20,
    sort: {
      empty: true,
      sorted: false,
      unsorted: true,
    },
    offset: 0,
    paged: true,
    unpaged: false,
  },
  last: true,
  totalPages: 1,
  totalElements: notifications.length,
  size: 20,
  number: 0,
  sort: {
    empty: true,
    sorted: false,
    unsorted: true,
  },
  first: true,
  numberOfElements: notifications.length,
  empty: notifications.length === 0,
});

const renderClient = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  const result = render(
    <QueryClientProvider client={queryClient}>
      <NotificationsClient />
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
};

describe('NotificationsClient', () => {
  beforeEach(() => {
  writeAuthSession(newAuthSession('access-a', 'a'));
    vi.clearAllMocks();
    mockUnreadCountState.value = 3;
    mockUnreadCountState.version = 0;
    mockSetUnreadCount.mockImplementation((count: number) => {
      mockUnreadCountState.value = count;
    });
    mockDecrementUnreadCount.mockImplementation(() => {
      mockUnreadCountState.value = Math.max(0, mockUnreadCountState.value - 1);
    });
    mockViewport.isDesktop = true;
    mockDeleteNotification.mockResolvedValue(undefined);
    vi.mocked(markAllNotificationsAsRead).mockResolvedValue(undefined);
    mockMarkNotificationAsRead.mockResolvedValue(undefined);
    mockGetDiaryById.mockResolvedValue({
      diaryId: 42,
      content: 'content',
      date: '2026-03-17',
      status: 'PUBLIC',
      createdAt: '2026-03-17T00:00:00',
      updatedAt: '2026-03-17T00:00:00',
      isLiked: false,
      likeCount: 0,
      commentCount: 0,
      imgUrls: [],
      nickname: 'tester',
      avatar: '/avatar.png',
      userId: 'user-1',
      isOwner: false,
      comments: [],
    });
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('LIKE 알림 클릭 시 페이지 이동 대신 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([makeNotification({ message: 'liked your diary' })]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('liked your diary'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
      expect(mockMarkNotificationAsRead).toHaveBeenCalledWith(1);
      expect(mockDecrementUnreadCount).toHaveBeenCalledTimes(1);
    });
    expect(mockPublishUnreadCountToSseWorker).toHaveBeenCalledWith(2, expect.any(String), 3, expect.any(String));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('모든 알림 읽음 처리 성공 시 SharedWorker에 unread count 0을 전파한다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          id: 11,
          message: 'first unread',
        }),
        makeNotification({
          id: 12,
          message: 'second unread',
        }),
      ]),
    );

    renderClient();

    fireEvent.click(await screen.findByText('모두 읽기'));

    await waitFor(() => {
      expect(markAllNotificationsAsRead).toHaveBeenCalledTimes(1);
    });

    expect(mockPublishUnreadCountToSseWorker).toHaveBeenCalledWith(0, expect.any(String), expect.any(Number), expect.any(String));
  });

  it('목록 이후 배지가 달라졌으면 읽음 성공 뒤 서버 수를 다시 확인한다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([makeNotification({ message: 'current count matters' })]),
    );

    renderClient();

    await screen.findByText('current count matters');
    mockUnreadCountState.value = 1;

    await act(async () => {
      fireEvent.click(screen.getByText('current count matters'));
    });

    await waitFor(() => {
      expect(mockMarkNotificationAsRead).toHaveBeenCalledWith(1);
    });
    await waitFor(() => expect(mockRequestUnreadSnapshot).toHaveBeenCalledTimes(1));
    expect(mockPublishUnreadCountToSseWorker).not.toHaveBeenCalled();
  });

  it('COMMENT 알림 클릭 시 페이지 이동 대신 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'COMMENT',
          message: 'commented on your diary',
          relatedDiaryId: 84,
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('commented on your diary'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(84, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('LIKE 알림에 프로필 메타가 없어도 페이지 이동 대신 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          diaryDate: null,
          diaryUserId: null,
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('liked your diary'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('익명 LIKE 알림은 작성자 정보 없이 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          message: 'liked your anonymous diary',
          nickname: '익명',
          avatarUrl: null,
          diaryDate: null,
          diaryUserId: null,
          relatedDiaryId: 42,
        } as Partial<Notification>),
      ]),
    );

    renderClient();

    expect(
      await screen.findByRole('img', { name: '익명 프로필 아이콘' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText('liked your anonymous diary'));

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
      expect(mockMarkNotificationAsRead).toHaveBeenCalledWith(1);
    });
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByAltText("익명's avatar")).not.toBeInTheDocument();
  });

  it('닉네임만 익명인 일반 알림은 익명 프로필 아이콘으로 표시하지 않는다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          message: 'liked your diary with empty avatar',
          nickname: '익명',
          avatarUrl: null,
          diaryDate: '2026-03-17',
          diaryUserId: 'user-1',
          relatedDiaryId: 42,
        }),
      ]),
    );

    renderClient();

    expect(
      await screen.findByText('liked your diary with empty avatar'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('img', { name: '익명 프로필 아이콘' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('liked your diary with empty avatar'));

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('FRIEND_REQUEST 알림 클릭 시 친구 요청 탭으로 이동한다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'FRIEND_REQUEST',
          message: 'sent you a friend request',
          relatedDiaryId: null,
          diaryDate: null,
          diaryUserId: null,
        }),
      ]),
    );

    renderClient();

    fireEvent.click(await screen.findByText('sent you a friend request'));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/friends?tab=requests');
      expect(mockMarkNotificationAsRead).toHaveBeenCalledWith(1);
      expect(mockDecrementUnreadCount).toHaveBeenCalledTimes(1);
    });
    expect(mockGetDiaryById).not.toHaveBeenCalled();
  });

  it('FRIEND_DIARY 알림 클릭 시 페이지 이동 대신 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          id: 2,
          type: 'FRIEND_DIARY',
          message: 'posted a new diary',
          relatedDiaryId: 77,
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('posted a new diary'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(77, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('읽은 LIKE 알림 클릭 시 읽음 처리 요청 없이 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          id: 3,
          isRead: true,
          message: 'already read',
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('already read'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockMarkNotificationAsRead).not.toHaveBeenCalled();
    expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('읽음 처리 실패 시 unread count를 줄이지 않고 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([makeNotification({ message: 'liked your diary' })]),
    );
    mockMarkNotificationAsRead.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/common/resource-not-found',
          title: 'Not Found',
          status: 404,
          detail: '알림을 찾을 수 없습니다.',
          instance: '/api/sse/1',
        },
      },
    });

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('liked your diary'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('알림 삭제 실패 시 ProblemDetail.detail을 alert로 보여준다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          id: 4,
          isRead: true,
          message: 'delete me',
        }),
      ]),
    );
    mockDeleteNotification.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/common/internal-server-error',
          title: 'Internal Server Error',
          status: 500,
          detail: '알림 삭제에 실패했습니다.',
          instance: '/api/sse/4',
        },
      },
    });

    const alertSpy = vi.spyOn(window, 'alert');

    renderClient();

    fireEvent.click((await screen.findAllByRole('button'))[0]);

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('알림 삭제에 실패했습니다.');
    });
  });

  it('REPLY 알림 클릭 시 페이지 이동 대신 일기 모달을 연다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'REPLY',
          message: 'replied to your comment',
          relatedDiaryId: 42,
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('replied to your comment'));
    });

    await waitFor(() => {
      expect(mockGetDiaryById).toHaveBeenCalledWith(42, true);
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('REPLY 알림 모달은 뒤로가기 시 알림 페이지로 돌아간다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'REPLY',
          message: 'replied to your comment',
          relatedDiaryId: 42,
        }),
      ]),
    );
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('replied to your comment'));
    });

    expect(await screen.findByTestId('diary-detail-modal')).toBeInTheDocument();
    expect(pushStateSpy).toHaveBeenCalledWith(
      { modal: 'notification-diary-detail' },
      '',
    );

    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.queryByTestId('diary-detail-modal')).not.toBeInTheDocument();
    });
  });

  it('배지 변경에 따른 목록 재조회 실패는 같은 배지로 반복하지 않는다', async () => {
    mockUnreadCountState.value = 11;
    mockGetNotifications.mockResolvedValueOnce(makePage([makeNotification({ message: 'stale row' })]));
    const view = renderClient();
    try {
      await within(view.container).findByText('stale row');
      mockGetNotifications.mockRejectedValueOnce(new Error('network'));
      mockUnreadCountState.value = 10;
      mockUnreadCountState.version++;
      view.rerender(<QueryClientProvider client={view.queryClient}><NotificationsClient /></QueryClientProvider>);
      await waitFor(() => expect(mockGetNotifications).toHaveBeenCalledTimes(2));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(mockGetNotifications).toHaveBeenCalledTimes(2);
    } finally { view.unmount(); view.queryClient.clear(); }
  });

  it.each(['read', 'delete'] as const)('배지가 목록보다 먼저 갱신되면 지연된 행 %s 후 서버 수를 확인한다', async action => {
    mockUnreadCountState.value = 11;
    const stale = makePage([makeNotification({ id: 1, message: 'stale row' })]);
    mockGetNotifications.mockResolvedValueOnce(stale);
    const view = renderClient();
    let finishList!: (page: Page<Notification>) => void;
    try {
      const row = await within(view.container).findByText('stale row');
      mockGetNotifications.mockReturnValueOnce(new Promise(resolve => { finishList = resolve; }));
      mockUnreadCountState.value = 10;
      mockUnreadCountState.version++;
      view.rerender(<QueryClientProvider client={view.queryClient}><NotificationsClient /></QueryClientProvider>);
      await waitFor(() => expect(mockGetNotifications).toHaveBeenCalledTimes(2));
      if (action === 'read') fireEvent.click(row);
      else fireEvent.click(row.closest('div.flex.items-center.justify-between')!.querySelector('button')!);
      await waitFor(() => expect(mockRequestUnreadSnapshot).toHaveBeenCalledTimes(1));
      expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
      expect(mockPublishUnreadCountToSseWorker).not.toHaveBeenCalled();
      await act(async () => { finishList(makePage([makeNotification({ id: 1, isRead: true, message: 'stale row' })])); });
    } finally { view.unmount(); view.queryClient.clear(); }
  });

  it.each(['read', 'delete'] as const)('다른 행 삭제 뒤 지연 실패한 행의 %s 잠금을 해제한다', async retry => {
    mockGetNotifications.mockResolvedValue(makePage([
      makeNotification({ id: 1, message: 'first row' }),
      makeNotification({ id: 2, message: 'second row' }),
    ]));
    let failFirst!: () => void, finishSecond!: () => void;
    mockDeleteNotification
      .mockReturnValueOnce(new Promise((_resolve, reject) => { failFirst = () => reject(new Error('500')); }))
      .mockReturnValueOnce(new Promise(resolve => { finishSecond = () => resolve(undefined); }));
    const view = renderClient();
    try {
      const first = await within(view.container).findByText('first row');
      const second = await within(view.container).findByText('second row');
      const firstDelete = first.closest('div.flex.items-center.justify-between')!.querySelector('button')!;
      const secondDelete = second.closest('div.flex.items-center.justify-between')!.querySelector('button')!;
      fireEvent.click(firstDelete);
      await waitFor(() => expect(mockDeleteNotification).toHaveBeenCalledWith(1));
      fireEvent.click(secondDelete);
      await waitFor(() => expect(mockDeleteNotification).toHaveBeenCalledWith(2));
      await act(async () => { finishSecond(); });
      await act(async () => { failFirst(); });
      fireEvent.click(retry === 'read' ? first : firstDelete);
      await waitFor(() => {
        if (retry === 'read') expect(mockMarkNotificationAsRead).toHaveBeenCalledWith(1);
        else expect(mockDeleteNotification).toHaveBeenCalledTimes(3);
      });
    } finally { view.unmount(); view.queryClient.clear(); }
  });

  it.each(['same', 'different'] as const)('두 탭의 %s 항목 읽음 응답이 겹치면 서버 수로 재동기화한다', async kind => {
    mockUnreadCountState.value = 7;
    mockGetNotifications.mockResolvedValue(makePage([
      makeNotification({ id: 1, message: 'first row' }),
      makeNotification({ id: 2, message: 'second row' }),
    ]));
    let finishFirst!: () => void, finishSecond!: () => void;
    mockMarkNotificationAsRead
      .mockReturnValueOnce(new Promise(resolve => { finishFirst = () => resolve(undefined); }))
      .mockReturnValueOnce(new Promise(resolve => { finishSecond = () => resolve(undefined); }));
    const first = renderClient(), second = renderClient();
    try {
      const firstRow = await within(first.container).findByText('first row');
      const secondRow = await within(second.container).findByText(kind === 'same' ? 'first row' : 'second row');
      fireEvent.click(firstRow);
      fireEvent.click(firstRow);
      fireEvent.click(secondRow);
      await waitFor(() => expect(mockMarkNotificationAsRead).toHaveBeenCalledTimes(2));
      await act(async () => { finishFirst(); });
      await waitFor(() => expect(mockUnreadCountState.value).toBe(6));
      const serverCount = kind === 'same' ? 6 : 5;
      mockRequestUnreadSnapshot.mockImplementationOnce(() => {
        mockUnreadCountState.value = serverCount;
        mockUnreadCountState.version++;
      });
      await act(async () => { finishSecond(); });
      await waitFor(() => expect(mockRequestUnreadSnapshot).toHaveBeenCalledTimes(1));
      expect(mockUnreadCountState.value).toBe(serverCount);
      expect(mockDecrementUnreadCount).toHaveBeenCalledTimes(1);
      expect(mockPublishUnreadCountToSseWorker).toHaveBeenCalledTimes(1);
    } finally {
      first.unmount(); second.unmount(); first.queryClient.clear(); second.queryClient.clear();
    }
  });

  it('같은 로그인으로 탭에 복귀할 때 확인 중 상세를 숨기고 기존 히스토리와 함께 복원한다', async () => {
    verificationControl.realHook = true;
    verificationControl.verify.mockImplementation(async session => session);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const push = vi.spyOn(window.history, 'pushState');
    mockGetNotifications.mockResolvedValue(makePage([makeNotification({ isRead: true })]));
    const view = renderClient();
    try {
      fireEvent.click(await screen.findByText('liked your diary'));
      expect(await screen.findByTestId('diary-detail-modal')).toBeInTheDocument();
      await waitFor(() => expect(window.history.state?.modal).toBe('notification-diary-detail'));
      const pushes = push.mock.calls.length;
      visibility.mockReturnValue('hidden');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      let finish!: (session: ReturnType<typeof newAuthSession>) => void;
      verificationControl.verify.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      visibility.mockReturnValue('visible');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(screen.queryByTestId('diary-detail-modal')).not.toBeInTheDocument();
      expect(screen.queryByText('liked your diary')).not.toBeInTheDocument();
      await act(async () => { finish(JSON.parse(localStorage.getItem('piku-auth-session-v1')!)); });
      expect(await screen.findByTestId('diary-detail-modal')).toBeInTheDocument();
      expect(push).toHaveBeenCalledTimes(pushes);
      expect(window.history.state?.modal).toBe('notification-diary-detail');
      fireEvent.popState(window, { state: null });
      await waitFor(() => expect(screen.queryByTestId('diary-detail-modal')).not.toBeInTheDocument());
    } finally {
      view.unmount();
      visibility.mockRestore();
      push.mockRestore();
      verificationControl.realHook = false;
      verificationControl.verify.mockReset();
      window.history.replaceState(null, '');
    }
  });

  it('모바일에서 REPLY 알림 클릭 시 DiaryStoryModal을 연다', async () => {
    mockViewport.isDesktop = false;
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'REPLY',
          message: 'replied to your comment',
          relatedDiaryId: 42,
        }),
      ]),
    );

    renderClient();

    await act(async () => {
      fireEvent.click(await screen.findByText('replied to your comment'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('diary-story-modal')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('diary-detail-modal')).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('알림에서 일기 상세 조회가 200ms 이상 지연될 때만 모달 스켈레톤을 보여준다', async () => {
    mockGetNotifications.mockResolvedValue(
      makePage([
        makeNotification({
          type: 'LIKE',
          message: 'liked your diary',
          relatedDiaryId: 42,
          isRead: true,
        }),
      ]),
    );

    let resolveDiary:
      | ((value: Awaited<ReturnType<typeof getDiaryById>>) => void)
      | undefined;
    mockGetDiaryById.mockReturnValueOnce(
      new Promise<Awaited<ReturnType<typeof getDiaryById>>>(resolve => {
        resolveDiary = resolve;
      }),
    );

    renderClient();

    const item = await screen.findByText('liked your diary');

    vi.useFakeTimers();
    try {
      fireEvent.click(item);
      fireEvent.click(item);

      expect(mockGetDiaryById).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByTestId('diary-detail-modal-skeleton'),
      ).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(
        screen.getByTestId('diary-detail-modal-skeleton'),
      ).toBeInTheDocument();

      await act(async () => {
        resolveDiary?.({
          diaryId: 42,
          content: 'test',
          date: '2026-03-31',
          status: 'PUBLIC',
          createdAt: '2026-03-31T00:00:00Z',
          updatedAt: '2026-03-31T00:00:00Z',
          isLiked: false,
          likeCount: 0,
          commentCount: 0,
          imgUrls: ['/diary.png'],
          nickname: 'writer',
          avatar: '/avatar.png',
          userId: 'writer-1',
          isOwner: false,
          comments: [],
        });
      });

      expect(
        screen.queryByTestId('diary-detail-modal-skeleton'),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('diary-detail-modal')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each(['success', 'canceled'])('계정 전환 뒤 읽음 %s 응답은 화면을 변경하지 않는다', async outcome => {
  vi.clearAllMocks();
  const { newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a', 'a'));
  mockGetNotifications.mockResolvedValue(makePage([makeNotification()]));
  let finish!: () => void;
  mockMarkNotificationAsRead.mockReturnValue(new Promise((resolve, reject) => {
    finish = () => outcome === 'success' ? resolve(undefined) : reject(new Error('canceled'));
  }));
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
  renderClient();
  fireEvent.click(await screen.findByText('liked your diary'));
  await waitFor(() => expect(mockMarkNotificationAsRead).toHaveBeenCalled());
  writeAuthSession(newAuthSession('access-b', 'b'));
  await act(async () => { finish(); });
  expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
  expect(mockGetDiaryById).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  alert.mockRestore();
  localStorage.clear();
});

it.each(['read', 'all', 'delete'] as const)('%s 클릭 직후 계정이 바뀌면 변경 요청을 실행하지 않는다', async action => {
  const { newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
  vi.clearAllMocks();
  localStorage.clear();
  writeAuthSession(newAuthSession('access-a', 'a'));
  mockGetNotifications.mockResolvedValue(makePage([makeNotification({ message: 'notification' })]));
  renderClient();
  await screen.findByText('notification', { exact: false });
  const target = action === 'all' ? screen.getByText('모두 읽기')
    : action === 'delete' ? screen.getAllByRole('button')[1]
    : screen.getByText('notification', { exact: false });
  await act(async () => {
    fireEvent.click(target);
    writeAuthSession(newAuthSession('access-b', 'b'));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(markNotificationAsRead).not.toHaveBeenCalled();
  expect(markAllNotificationsAsRead).not.toHaveBeenCalled();
  expect(deleteNotification).not.toHaveBeenCalled();
  expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
  expect(mockSetUnreadCount).not.toHaveBeenCalled();
  localStorage.clear();
});

it('같은 세션의 변경 신호만 한 번 재조회하고 다른 로그인 신호는 무시한다', async () => {
  const { NOTIFICATION_CHANGE_KEY } = await import('@/lib/notifications/sessionChanges');
  const session = newAuthSession('access-a', 'a');
  writeAuthSession(session);
  mockGetNotifications.mockResolvedValue(makePage([makeNotification({ message: 'notification' })]));
  const { queryClient, unmount } = renderClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  try {
    await screen.findByText('notification', { exact: false });
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_CHANGE_KEY,
      newValue: JSON.stringify({ sessionId: 'other', nonce: '1' }) })));
    expect(invalidate).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_CHANGE_KEY,
      newValue: JSON.stringify({ sessionId: session.id, nonce: '2' }) })));
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications', 'a', session.id] });
    expect(localStorage.getItem(NOTIFICATION_CHANGE_KEY)).toBeNull();
  } finally { unmount(); queryClient.clear(); }
});

it.each(['read', 'all', 'delete'] as const)('%s 응답 전에 새 서버 초기값이 오면 중복 감소하지 않는다', async action => {
  vi.clearAllMocks();
  writeAuthSession(newAuthSession('access-a', 'a'));
  mockUnreadCountState.value = 7;
  mockUnreadCountState.version = 0;
  mockMarkNotificationAsRead.mockResolvedValue(undefined);
  vi.mocked(markAllNotificationsAsRead).mockResolvedValue(undefined);
  mockDeleteNotification.mockResolvedValue(undefined);
  mockGetNotifications.mockResolvedValue(makePage([makeNotification({ message: 'notification' })]));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const operation = action === 'read' ? mockMarkNotificationAsRead
    : action === 'all' ? vi.mocked(markAllNotificationsAsRead) : mockDeleteNotification;
  operation.mockReturnValue(pending);
  const { unmount, queryClient } = renderClient();
  try {
    await screen.findByText('notification', { exact: false });
    const target = action === 'all' ? screen.getByText('모두 읽기')
      : action === 'delete' ? screen.getAllByRole('button')[1] : screen.getByText('notification', { exact: false });
    fireEvent.click(target);
    await waitFor(() => expect(operation).toHaveBeenCalledTimes(1));
    mockUnreadCountState.version++;
    mockUnreadCountState.value = 6;
    await act(async () => { finish(); });
    await waitFor(() => expect(mockRequestUnreadSnapshot).toHaveBeenCalledTimes(1));
    expect(mockUnreadCountState.value).toBe(6);
    expect(mockDecrementUnreadCount).not.toHaveBeenCalled();
    expect(mockPublishUnreadCountToSseWorker).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('piku-notification-change-v1') ?? '{}')).toMatchObject({ resync: true });
  } finally { unmount(); queryClient.clear(); }
});

it.each(
  (['read', 'all', 'delete'] as const).flatMap(action =>
    (['same', 'switched', 'logout'] as const).map(session => ({ action, session })),
  ),
)('$action 발송 뒤 화면 이탈과 $session 세션에서 전역 상태만 갱신한다', async ({ action, session }) => {
  const { newAuthSession, writeAuthSession, markSessionLoggingOut, clearSessionLogoutMark } =
    await import('@/lib/auth/sessionCoordinator');
  vi.clearAllMocks();
  localStorage.clear();
  const original = newAuthSession('access-a', 'a');
  writeAuthSession(original);
  mockUnreadCountState.value = 3;
  mockDecrementUnreadCount.mockImplementation(() => { mockUnreadCountState.value--; });
  mockSetUnreadCount.mockImplementation((count: number) => { mockUnreadCountState.value = count; });
  mockGetNotifications.mockResolvedValue(makePage([makeNotification({ message: 'notification' })]));
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const operation = action === 'read' ? mockMarkNotificationAsRead
    : action === 'all' ? vi.mocked(markAllNotificationsAsRead) : mockDeleteNotification;
  operation.mockReturnValue(pending);
  const { unmount, queryClient } = renderClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  try {
    await screen.findByText('notification', { exact: false });
    const target = action === 'all' ? screen.getByText('모두 읽기')
      : action === 'delete' ? screen.getAllByRole('button')[1]
      : screen.getByText('notification', { exact: false });
    fireEvent.click(target);
    await waitFor(() => expect(operation).toHaveBeenCalledTimes(1));
    unmount();
    if (session === 'switched') writeAuthSession(newAuthSession('access-b', 'b'));
    if (session === 'logout') markSessionLoggingOut(original);
    await act(async () => { finish(); });
    if (session === 'same') {
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications', 'a', original.id] }));
      expect(mockUnreadCountState.value).toBe(action === 'all' ? 0 : 2);
      expect(mockPublishUnreadCountToSseWorker).toHaveBeenCalledWith(action === 'all' ? 0 : 2, original.id, 3, expect.any(String));
    } else {
      expect(invalidate).not.toHaveBeenCalled();
      expect(mockUnreadCountState.value).toBe(3);
      expect(mockPublishUnreadCountToSseWorker).not.toHaveBeenCalled();
    }
    expect(mockGetDiaryById).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  } finally {
    clearSessionLogoutMark(original);
    localStorage.clear();
    queryClient.clear();
  }
});
