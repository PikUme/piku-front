import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import FeedClient from '../FeedClient';
import { getFeedCursor } from '@/lib/api/feed';
import { getDiaryById } from '@/lib/api/diary';
import { addLike, removeLike } from '@/lib/api/like';
import { trackEvent } from '@/lib/analytics/events';
import type { CursorPage, FeedDiary } from '@/types/diary';
import { FriendshipStatus } from '@/types/friend';

const mockViewport = vi.hoisted(() => ({
  isDesktop: true,
}));

vi.mock('@/lib/api/feed', () => ({
  getFeedCursor: vi.fn(),
}));

vi.mock('@/lib/api/diary', () => ({
  getDiaryById: vi.fn(),
}));

vi.mock('@/lib/api/like', () => ({
  addLike: vi.fn(),
  removeLike: vi.fn(),
}));

vi.mock('@/lib/analytics/events', () => ({
  trackEvent: vi.fn(),
  FEED_CLICK: 'feed_click',
  FEED_LIKE: 'feed_like',
}));

vi.mock('react-responsive', () => ({
  useMediaQuery: () => mockViewport.isDesktop,
}));

vi.mock('../FeedCard', () => ({
  default: ({
    post,
    onLikeToggle,
    onContentClick,
    onCommentClick,
    onCommentCreated,
  }: {
    post: FeedDiary;
    onLikeToggle: (id: number) => void;
    onContentClick: () => void;
    onCommentClick: () => void;
    onCommentCreated?: (id: number) => void;
  }) => (
    <div data-testid={`feed-card-${post.diaryId}`}>
      {post.content}
      <span data-testid={`status-${post.diaryId}`}>{post.status}</span>
      <span data-testid={`comment-count-${post.diaryId}`}>{post.commentCount}</span>
      <span data-testid={`like-count-${post.diaryId}`}>{post.likeCount}</span>
      <span data-testid={`like-status-${post.diaryId}`}>{post.isLiked ? 'liked' : 'not-liked'}</span>
      <button data-testid={`content-btn-${post.diaryId}`} onClick={onContentClick}>open</button>
      <button data-testid={`comment-btn-${post.diaryId}`} onClick={onCommentClick}>comment</button>
      <button data-testid={`submit-comment-${post.diaryId}`} onClick={() => onCommentCreated?.(post.diaryId)}>submit comment</button>
      <button data-testid={`like-btn-${post.diaryId}`} onClick={() => onLikeToggle(post.diaryId)}>like</button>
    </div>
  ),
}));

vi.mock('../../diary/DiaryDetailModal', () => ({
  default: ({
    diary,
    onCommentCountChange,
    onLikeChange,
  }: {
    diary: FeedDiary;
    onCommentCountChange?: (diaryId: number, count: number) => void;
    onLikeChange?: (
      diaryId: number,
      nextLike: { likeCount: number; isLiked: boolean },
    ) => void;
  }) => (
    <div data-testid="diary-detail-modal">
      <span data-testid="detail-content">{diary.content}</span>
      <span data-testid="detail-status">{diary.status}</span>
      <button
        data-testid="detail-comment-count-update"
        onClick={() => onCommentCountChange?.(diary.diaryId, 2)}
      >
        update detail comments
      </button>
      <button
        data-testid="detail-like-update"
        onClick={() =>
          onLikeChange?.(diary.diaryId, { likeCount: 7, isLiked: true })
        }
      >
        update detail like
      </button>
    </div>
  ),
}));

vi.mock('../../diary/DiaryStoryModal', () => ({
  default: ({
    onCommentViewToggle,
    onCommentCountChange,
    onLikeChange,
    diary,
  }: {
    diary: FeedDiary;
    onCommentViewToggle?: (isOpen: boolean) => void;
    onCommentCountChange?: (diaryId: number, count: number) => void;
    onLikeChange?: (
      diaryId: number,
      nextLike: { likeCount: number; isLiked: boolean },
    ) => void;
  }) => (
    <div data-testid="diary-story-modal">
      <span data-testid="story-content">{diary.content}</span>
      <span data-testid="story-status">{diary.status}</span>
      <button
        data-testid="open-detail-comment"
        onClick={() => onCommentViewToggle?.(true)}
      >
        open detail comment
      </button>
      <button
        data-testid="close-detail-comment"
        onClick={() => onCommentViewToggle?.(false)}
      >
        close detail comment
      </button>
      <button
        data-testid="story-comment-count-update"
        onClick={() => onCommentCountChange?.(diary.diaryId, 2)}
      >
        update story comments
      </button>
      <button
        data-testid="story-like-update"
        onClick={() =>
          onLikeChange?.(diary.diaryId, { likeCount: 8, isLiked: true })
        }
      >
        update story like
      </button>
    </div>
  ),
}));

vi.mock('../../diary/StoryCommentModal', () => ({
  default: () => <div data-testid="story-comment-modal" />,
}));

// IntersectionObserver mock - class 형태로 정의
let intersectionCallback: IntersectionObserverCallback;
class MockIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    intersectionCallback = callback;
  }
  observe = vi.fn();
  disconnect = vi.fn();
  unobserve = vi.fn();
  root = null;
  rootMargin = '';
  thresholds = [0];
  takeRecords = vi.fn().mockReturnValue([]);
}
vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

const mockGetFeedCursor = vi.mocked(getFeedCursor);
const mockGetDiaryById = vi.mocked(getDiaryById);

const makeFeedItem = (id: number): FeedDiary => ({
  diaryId: id,
  status: 'PUBLIC',
  content: `diary-${id}`,
  imgUrls: [],
  date: '2025-10-01',
  nickname: `user-${id}`,
  avatar: '',
  userId: `uid-${id}`,
  createdAt: '2025-10-01T00:00:00',
  commentCount: 0,
  likeCount: 0,
  isLiked: false,
  friendStatus: FriendshipStatus.NONE,
  isOwner: false,
});

const makeDiaryDetail = (id: number) => ({
  ...makeFeedItem(id),
  comments: [],
  updatedAt: '2025-10-01T00:00:00',
});

const makeResponse = (
  ids: number[],
  nextCursor: string | null,
  hasNext: boolean,
): CursorPage<FeedDiary> => ({
  items: ids.map(makeFeedItem),
  nextCursor,
  hasNext,
});

const createPendingPromise = <T,>() => new Promise<T>(() => {});

const createDeferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
};

describe('FeedClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetFeedCursor.mockReset();
    mockViewport.isDesktop = true;
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('기존 로그인 확인 중에는 피드를 요청하지 않고 확인 후 한 번 조회한다', async () => {
    const { default: store } = await import('@/components/store/authStore');
    const { newAuthSession, writeAuthSession } = await import('@/lib/auth/sessionCoordinator');
    writeAuthSession(newAuthSession('token-a', 'a'));
    store.setState({ authStatus: 'checking', isLoggedIn: false, user: null });
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], null, false));
    const view = render(<FeedClient />);
    try {
      expect(screen.getByRole('status', { name: '피드를 불러오는 중' })).toBeInTheDocument();
      expect(mockGetFeedCursor).not.toHaveBeenCalled();
      await act(async () => {
        store.setState({ authStatus: 'authenticated', isLoggedIn: true,
          user: { id: 'a', email: 'a@example.test', nickname: 'a', avatar: '' } });
      });
      expect(await screen.findByTestId('feed-card-1')).toBeInTheDocument();
      expect(mockGetFeedCursor).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount(); store.setState({ authStatus: 'anonymous', isLoggedIn: false, user: null }); localStorage.clear();
    }
  });

  it('첫 로드 시 cursor 없이 최신순으로 요청한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1, 2, 3], 'cursor-1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenCalledWith(null, 20, 'latest');
    });
  });

  it('첫 렌더부터 카드 스켈레톤 2개를 표시한다', () => {
    const markup = renderToStaticMarkup(<FeedClient />);

    expect(markup).toContain('data-testid="feed-sort-subheader"');
    expect(markup.match(/data-testid="feed-skeleton-card"/g) ?? []).toHaveLength(2);
  });

  it('첫 페이지를 불러오는 동안 카드 스켈레톤 2개를 표시한다', async () => {
    mockGetFeedCursor.mockReturnValue(
      createPendingPromise<CursorPage<FeedDiary>>(),
    );

    render(<FeedClient />);

    const loadingStatus = await screen.findByRole('status', {
      name: '피드를 불러오는 중',
    });

    expect(screen.getByTestId('feed-sort-subheader')).toBeInTheDocument();
    expect(
      within(loadingStatus).getAllByTestId('feed-skeleton-card'),
    ).toHaveLength(2);
    expect(screen.queryByText('피드를 불러오는 중...')).not.toBeInTheDocument();
  });

  it('피드 아이템을 렌더링한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1, 2, 3], 'cursor-1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeDefined();
      expect(screen.getByTestId('feed-card-2')).toBeDefined();
      expect(screen.getByTestId('feed-card-3')).toBeDefined();
    });
  });

  it('최신순과 추천순 서브헤더를 렌더링하고 최신순을 기본 선택한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1, 2, 3], 'cursor-1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-sort-subheader')).toBeInTheDocument();
    });

    const sortButtons = within(screen.getByTestId('feed-sort-subheader')).getAllByRole('button');
    expect(sortButtons.map(button => button.textContent)).toEqual(['최신순', '추천순']);
    expect(screen.getByRole('button', { name: '최신순' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '추천순' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('정렬 변경 시 기존 목록을 초기화하고 새 정렬로 첫 페이지를 요청한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([1, 2, 3], 'cursor-1', true));
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([10, 11], 'cursor-recommended-1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '추천순' }));
    });

    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenCalledWith(null, 20, 'recommended');
    });

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-10')).toBeInTheDocument();
      expect(screen.getByTestId('feed-card-11')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('feed-card-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '최신순' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '추천순' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('정렬 변경 요청 중에는 이전 목록 대신 카드 스켈레톤 2개를 표시한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(
      makeResponse([1, 2], 'cursor-latest-1', true),
    );
    mockGetFeedCursor.mockReturnValueOnce(
      createPendingPromise<CursorPage<FeedDiary>>(),
    );

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '추천순' }));
    });

    const loadingStatus = await screen.findByRole('status', {
      name: '피드를 불러오는 중',
    });

    expect(screen.queryByTestId('feed-card-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('feed-sort-subheader')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '추천순' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      within(loadingStatus).getAllByTestId('feed-skeleton-card'),
    ).toHaveLength(2);
  });

  it('같은 정렬로 돌아와도 가장 최근 요청의 결과만 반영한다', async () => {
    const latestA = createDeferred<CursorPage<FeedDiary>>();
    const recommendedB = createDeferred<CursorPage<FeedDiary>>();
    const latestC = createDeferred<CursorPage<FeedDiary>>();
    mockGetFeedCursor
      .mockReturnValueOnce(latestA.promise)
      .mockReturnValueOnce(recommendedB.promise)
      .mockReturnValueOnce(latestC.promise);

    render(<FeedClient />);

    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenNthCalledWith(1, null, 20, 'latest');
    });

    fireEvent.click(screen.getByRole('button', { name: '추천순' }));
    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenNthCalledWith(
        2,
        null,
        20,
        'recommended',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '최신순' }));
    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenNthCalledWith(3, null, 20, 'latest');
    });

    await act(async () => {
      latestA.resolve(makeResponse([1], null, false));
    });

    let loadingStatus = screen.getByRole('status', {
      name: '피드를 불러오는 중',
    });
    expect(
      within(loadingStatus).getAllByTestId('feed-skeleton-card'),
    ).toHaveLength(2);
    expect(screen.queryAllByTestId(/^feed-card-/)).toHaveLength(0);

    await act(async () => {
      recommendedB.resolve(makeResponse([2], null, false));
    });

    loadingStatus = screen.getByRole('status', {
      name: '피드를 불러오는 중',
    });
    expect(
      within(loadingStatus).getAllByTestId('feed-skeleton-card'),
    ).toHaveLength(2);
    expect(screen.queryAllByTestId(/^feed-card-/)).toHaveLength(0);

    await act(async () => {
      latestC.resolve(makeResponse([3], null, false));
    });

    expect(await screen.findByTestId('feed-card-3')).toBeInTheDocument();
    expect(screen.queryByTestId('feed-card-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('feed-card-2')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('status', { name: '피드를 불러오는 중' }),
    ).not.toBeInTheDocument();
  });

  it('정렬 변경 전에 등록된 관찰 콜백은 새 정렬의 다음 페이지를 요청하지 않는다', async () => {
    const recommended = createDeferred<CursorPage<FeedDiary>>();
    const staleObserverRequest = createDeferred<CursorPage<FeedDiary>>();
    mockGetFeedCursor
      .mockResolvedValueOnce(makeResponse([1], 'old-cursor', true))
      .mockReturnValueOnce(recommended.promise)
      .mockReturnValueOnce(staleObserverRequest.promise);

    render(<FeedClient />);

    expect(await screen.findByTestId('feed-card-1')).toBeInTheDocument();
    const oldSortIntersectionCallback = intersectionCallback;

    fireEvent.click(screen.getByRole('button', { name: '추천순' }));
    await waitFor(() => {
      expect(mockGetFeedCursor).toHaveBeenNthCalledWith(
        2,
        null,
        20,
        'recommended',
      );
    });

    await act(async () => {
      oldSortIntersectionCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        new MockIntersectionObserver(
          () => {},
        ) as unknown as IntersectionObserver,
      );
    });

    expect(mockGetFeedCursor).toHaveBeenCalledTimes(2);

    await act(async () => {
      recommended.resolve(makeResponse([10], null, false));
    });

    expect(await screen.findByTestId('feed-card-10')).toBeInTheDocument();
    expect(screen.queryByTestId('feed-card-1')).not.toBeInTheDocument();
  });

  it('이미 선택된 정렬을 다시 누르면 재요청하지 않고 기존 목록을 유지한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([10, 11], 'cursor-latest-1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-10')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '최신순' })).toHaveAttribute('aria-pressed', 'true');
    });

    expect(mockGetFeedCursor).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '최신순' }));
    });

    expect(mockGetFeedCursor).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('feed-card-10')).toBeInTheDocument();
    expect(screen.getByTestId('feed-card-11')).toBeInTheDocument();
    expect(screen.queryByText('피드를 불러오는 중...')).not.toBeInTheDocument();
  });

  it('중복 diaryId를 제거한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([1, 2], 'cursor-1', true));
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([2, 3], 'cursor-2', false));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeDefined();
      expect(screen.getByTestId('feed-card-2')).toBeDefined();
    });

    // IntersectionObserver 콜백으로 다음 페이지 트리거
    await act(async () => {
      intersectionCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        new MockIntersectionObserver(() => {}) as unknown as IntersectionObserver,
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-3')).toBeDefined();
    });

    const cards = screen.getAllByTestId(/^feed-card-/);
    const ids = cards.map(c => c.getAttribute('data-testid'));
    expect(ids).toEqual(['feed-card-1', 'feed-card-2', 'feed-card-3']);
  });

  it('다음 페이지를 불러오는 동안 기존 목록 아래에 카드 스켈레톤 1개를 표시한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(
      makeResponse([1, 2], 'cursor-1', true),
    );
    mockGetFeedCursor.mockReturnValueOnce(
      createPendingPromise<CursorPage<FeedDiary>>(),
    );

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('feed-card-2')).toBeInTheDocument();
    });

    await act(async () => {
      intersectionCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        new MockIntersectionObserver(() => {}) as unknown as IntersectionObserver,
      );
    });

    expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
    expect(screen.getByTestId('feed-card-2')).toBeInTheDocument();
    expect(screen.getAllByTestId('feed-skeleton-card')).toHaveLength(1);
  });

  it('hasNext가 false이면 종료 메시지를 표시한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], null, false));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByText('모든 피드를 다 봤어요!')).toBeDefined();
    });
  });

  it('첫 페이지 실패 시 에러 상태와 재시도 버튼을 표시한다', async () => {
    mockGetFeedCursor.mockRejectedValue(new Error('Network error'));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByText('피드를 불러오지 못했습니다.')).toBeDefined();
      expect(screen.getByText('다시 시도')).toBeDefined();
    });
  });

  it('다음 페이지 실패 시 기존 목록을 유지하고 재시도 버튼을 표시한다', async () => {
    mockGetFeedCursor.mockResolvedValueOnce(makeResponse([1, 2], 'cursor-1', true));
    mockGetFeedCursor.mockRejectedValueOnce(new Error('Network error'));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('feed-card-1')).toBeDefined();
      expect(screen.getByTestId('feed-card-2')).toBeDefined();
    });

    // 다음 페이지 로드 트리거
    await act(async () => {
      intersectionCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        new MockIntersectionObserver(() => {}) as unknown as IntersectionObserver,
      );
    });

    await waitFor(() => {
      expect(screen.getByText('불러오기 실패')).toBeDefined();
      expect(screen.getByText('다시 시도')).toBeDefined();
    });

    // 기존 목록 유지 확인
    expect(screen.getByTestId('feed-card-1')).toBeDefined();
    expect(screen.getByTestId('feed-card-2')).toBeDefined();
  });

  it('좋아요 성공 시 카운트가 증가하고 feed_like 이벤트를 발행한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    vi.mocked(addLike).mockResolvedValue({ diaryId: 1, likeCount: 1, isLiked: true });

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('not-liked');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('like-btn-1'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('liked');
      expect(screen.getByTestId('like-count-1')).toHaveTextContent('1');
    });

    expect(addLike).toHaveBeenCalledWith(1);
    expect(trackEvent).toHaveBeenCalledWith('feed_like', { diaryId: 1 });
  });

  it('좋아요 실패 시 원래 상태로 rollback한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    vi.mocked(addLike).mockRejectedValue(new Error('Server error'));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('not-liked');
      expect(screen.getByTestId('like-count-1')).toHaveTextContent('0');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('like-btn-1'));
    });

    // rollback 후 원래 상태
    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('not-liked');
      expect(screen.getByTestId('like-count-1')).toHaveTextContent('0');
    });
  });

  it('피드 카드에서 댓글 생성 성공을 알리면 댓글 수를 증가시킨다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('comment-count-1')).toHaveTextContent('0');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('submit-comment-1'));
    });

    expect(screen.getByTestId('comment-count-1')).toHaveTextContent('1');
  });

  it('피드에서 연 일기 상세의 댓글 수 변경을 피드 카드에 반영한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockResolvedValue(makeDiaryDetail(1));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('comment-count-1')).toHaveTextContent('0');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    await act(async () => {
      fireEvent.click(await screen.findByTestId('detail-comment-count-update'));
    });

    expect(screen.getByTestId('comment-count-1')).toHaveTextContent('2');
  });

  it('피드에서 연 데스크톱 상세의 좋아요 변경을 피드 카드에 반영한다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockResolvedValue(makeDiaryDetail(1));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('not-liked');
      expect(screen.getByTestId('like-count-1')).toHaveTextContent('0');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    await act(async () => {
      fireEvent.click(await screen.findByTestId('detail-like-update'));
    });

    expect(screen.getByTestId('like-status-1')).toHaveTextContent('liked');
    expect(screen.getByTestId('like-count-1')).toHaveTextContent('7');
  });

  it('피드에서 연 모바일 상세의 좋아요 변경을 피드 카드에 반영한다', async () => {
    mockViewport.isDesktop = false;
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockResolvedValue(makeDiaryDetail(1));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('like-status-1')).toHaveTextContent('not-liked');
      expect(screen.getByTestId('like-count-1')).toHaveTextContent('0');
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    await act(async () => {
      fireEvent.click(await screen.findByTestId('story-like-update'));
    });

    expect(screen.getByTestId('like-status-1')).toHaveTextContent('liked');
    expect(screen.getByTestId('like-count-1')).toHaveTextContent('8');
  });

  it('일기 상세 조회 실패 시 backend detail을 alert로 보여준다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/diary/not-found',
          title: 'Not Found',
          status: 404,
          detail: '존재하지 않는 일기입니다.',
          instance: '/api/diary/1',
        },
      },
    });

    const alertSpy = vi.spyOn(window, 'alert');

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('content-btn-1')).toBeDefined();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('존재하지 않는 일기입니다.');
    });
  });

  it('모바일에서 피드 댓글 모달은 뒤로가기 시 피드로 돌아간다', async () => {
    mockViewport.isDesktop = false;
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('comment-btn-1')).toBeDefined();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('comment-btn-1'));
    });

    expect(screen.getByTestId('story-comment-modal')).toBeInTheDocument();
    expect(pushStateSpy).toHaveBeenCalledWith({ modal: 'feed-comment' }, '');

    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.queryByTestId('story-comment-modal')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
  });

  it('모바일에서 피드 사진 상세 모달은 뒤로가기 시 피드로 돌아간다', async () => {
    mockViewport.isDesktop = false;
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockResolvedValue(makeDiaryDetail(1));
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('content-btn-1')).toBeDefined();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    expect(await screen.findByTestId('diary-story-modal')).toBeInTheDocument();
    expect(pushStateSpy).toHaveBeenCalledWith({ modal: 'feed-diary-detail' }, '');

    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.queryByTestId('diary-story-modal')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('feed-card-1')).toBeInTheDocument();
  });

  it('모바일에서 상세 댓글을 수동으로 닫은 뒤 뒤로가기하면 상세 모달을 유지한다', async () => {
    mockViewport.isDesktop = false;
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', true));
    mockGetDiaryById.mockResolvedValue(makeDiaryDetail(1));

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('content-btn-1')).toBeDefined();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('content-btn-1'));
    });

    expect(await screen.findByTestId('diary-story-modal')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('open-detail-comment'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('close-detail-comment'));
    });

    fireEvent.popState(window, { state: { modal: 'feed-diary-detail' } });

    expect(screen.getByTestId('diary-story-modal')).toBeInTheDocument();
  });

  it('피드에서 일기 상세 조회가 200ms 이상 지연될 때만 모달 스켈레톤을 보여주고 중복 클릭을 막는다', async () => {
    mockGetFeedCursor.mockResolvedValue(makeResponse([1], 'c1', false));
    let resolveDiary: ((value: ReturnType<typeof makeDiaryDetail>) => void) | undefined;
    mockGetDiaryById.mockReturnValueOnce(
      new Promise<ReturnType<typeof makeDiaryDetail>>(resolve => {
        resolveDiary = resolve;
      }),
    );

    render(<FeedClient />);

    await waitFor(() => {
      expect(screen.getByTestId('content-btn-1')).toBeInTheDocument();
    });

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('content-btn-1'));
      fireEvent.click(screen.getByTestId('content-btn-1'));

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
        resolveDiary?.(makeDiaryDetail(1));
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
