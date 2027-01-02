import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import FriendsClient from '../FriendsClient';
import { acceptFriendRequest, getFriendRequests } from '@/lib/api/friend';

const { searchParamsState } = vi.hoisted(() => ({
  searchParamsState: { value: '' },
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(searchParamsState.value),
}));

vi.mock('../FriendList', () => ({
  default: () => <div data-testid="friend-list">친구 목록</div>,
}));

vi.mock('@/components/common/UserProfile', () => ({
  default: ({ nickname }: { nickname: string }) => <span>{nickname}</span>,
}));

vi.mock('@/lib/api/friend', () => ({
  getFriendRequests: vi.fn(),
  acceptFriendRequest: vi.fn(),
  rejectFriendRequest: vi.fn(),
}));

const mockGetFriendRequests = vi.mocked(getFriendRequests);
let intersectionCallback: IntersectionObserverCallback;
class MockIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) { intersectionCallback = callback; }
  observe = vi.fn();
  disconnect = vi.fn();
}
vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

const firstPage = { requests: [{ userId: 'user-1', nickname: '첫 요청', avatar: '' }], hasNext: true, totalElements: 12 };

describe('FriendsClient', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    searchParamsState.value = '';
    mockGetFriendRequests.mockResolvedValue({
      requests: [],
      hasNext: false,
      totalElements: 0,
    });
  });

  it('기본 진입 시 친구 목록 탭을 보여준다', async () => {
    render(<FriendsClient />);

    expect(screen.getByTestId('friend-list')).toBeInTheDocument();
    expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockGetFriendRequests).toHaveBeenCalledWith(0, 10);
    });
  });

  it('tab=requests 쿼리로 진입하면 친구 요청 탭을 보여준다', async () => {
    searchParamsState.value = 'tab=requests';

    render(<FriendsClient />);

    expect(await screen.findByText('받은 친구 요청이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('friend-list')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockGetFriendRequests).toHaveBeenCalledWith(0, 10);
    });
  });

  it('첫 렌더에서는 조회 성공 전 빈 목록과 스켈레톤을 표시하지 않는다', () => {
    searchParamsState.value = 'tab=requests';

    const html = renderToString(<FriendsClient />);

    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('받은 친구 요청이 없습니다.');
  });

  it('첫 조회를 기다리는 동안 빈 목록을 숨기고 빈 응답 성공 후 표시한다', async () => {
    searchParamsState.value = 'tab=requests';
    let resolvePage!: (value: Awaited<ReturnType<typeof getFriendRequests>>) => void;
    mockGetFriendRequests.mockReturnValueOnce(new Promise(resolve => { resolvePage = resolve; }));
    render(<FriendsClient />);

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();

    await act(async () => resolvePage({ requests: [], hasNext: false, totalElements: 0 }));

    expect(screen.getByText('받은 친구 요청이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('최초 페이지 이후에는 교차 이벤트를 기다리고 전체 요청 수를 배지에 표시한다', async () => {
    searchParamsState.value = 'tab=requests';
    mockGetFriendRequests.mockResolvedValueOnce(firstPage).mockResolvedValue({ requests: [], hasNext: false, totalElements: 12 });
    render(<FriendsClient />);
    await screen.findByText('첫 요청');
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10]]);
  });

  it('추가 조회를 중복 실행하지 않고 같은 사용자는 한 번만 표시하며 마지막 페이지에서 멈춘다', async () => {
    searchParamsState.value = 'tab=requests';
    let resolveNext!: (value: typeof firstPage) => void;
    mockGetFriendRequests.mockResolvedValueOnce(firstPage).mockReturnValueOnce(new Promise(resolve => { resolveNext = resolve; }));
    render(<FriendsClient />);
    await screen.findByText('첫 요청');
    await act(async () => {
      const callback = intersectionCallback;
      callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10], [1, 10]]);
    await act(async () => resolveNext({ requests: [...firstPage.requests, { userId: 'user-2', nickname: '둘째 요청', avatar: '' }], hasNext: false, totalElements: 12 }));
    expect(screen.getAllByText('첫 요청')).toHaveLength(1);
    expect(screen.getByText('둘째 요청')).toBeInTheDocument();
    await act(async () => intersectionCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(mockGetFriendRequests).toHaveBeenCalledTimes(2);
  });

  it('첫 조회 실패를 자동 반복하지 않고 사용자가 같은 페이지를 재시도할 수 있다', async () => {
    searchParamsState.value = 'tab=requests';
    mockGetFriendRequests.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ...firstPage, hasNext: false });
    render(<FriendsClient />);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
    expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10]]);
    fireEvent.click(retry);
    await screen.findByText('첫 요청');
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10], [0, 10]]);
  });

  it('추가 요청 조회 실패 후 목록과 총개수를 유지하고 같은 페이지를 재시도한다', async () => {
    searchParamsState.value = 'tab=requests';
    mockGetFriendRequests.mockResolvedValueOnce(firstPage).mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ requests: [{ userId: 'user-2', nickname: '둘째 요청', avatar: '' }], hasNext: false, totalElements: 12 });
    render(<FriendsClient />);
    await screen.findByText('첫 요청');
    await act(async () => intersectionCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(screen.getByText('첫 요청')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
    expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await screen.findByText('둘째 요청');
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10], [1, 10], [1, 10]]);
  });

  it('친구 목록 탭으로 돌아간 뒤 이전 요청 목록 교차 이벤트를 무시한다', async () => {
    searchParamsState.value = 'tab=requests';
    mockGetFriendRequests.mockResolvedValueOnce(firstPage);
    render(<FriendsClient />);
    await screen.findByText('첫 요청');
    const callback = intersectionCallback;
    fireEvent.click(screen.getByRole('button', { name: '친구 목록' }));
    await act(async () => callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10]]);
  });

  it('첫 조회가 200ms 이상 걸릴 때만 요청 행 5개를 표시하고 성공하면 교체한다', async () => {
    vi.useFakeTimers();
    try {
      searchParamsState.value = 'tab=requests';
      let resolvePage!: (value: typeof firstPage) => void;
      mockGetFriendRequests.mockReturnValueOnce(new Promise(resolve => { resolvePage = resolve; }));
      render(<FriendsClient />);

      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(199); });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByRole('status')).toHaveTextContent('친구 요청 목록을 불러오는 중');
      expect(screen.getAllByTestId('friend-request-skeleton-row')).toHaveLength(5);
      expect(screen.queryByRole('button', { name: '수락' })).not.toBeInTheDocument();

      await act(async () => resolvePage(firstPage));
      expect(screen.getByText('첫 요청')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '수락' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '거절' })).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('빠른 첫 응답과 추가 응답에는 스켈레톤이 나타나지 않는다', async () => {
    vi.useFakeTimers();
    try {
      searchParamsState.value = 'tab=requests';
      mockGetFriendRequests.mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce({ requests: [], hasNext: false, totalElements: 12 });
      await act(async () => { render(<FriendsClient />); });
      expect(screen.getByText('첫 요청')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      await act(async () => {
        intersectionCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10], [1, 10]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('추가 조회가 지연되면 기존 목록과 총개수 아래에 한 행을 표시하고 실패와 재시도에 정리한다', async () => {
    vi.useFakeTimers();
    try {
      searchParamsState.value = 'tab=requests';
      let rejectPage!: (reason: Error) => void;
      mockGetFriendRequests.mockResolvedValueOnce(firstPage)
        .mockReturnValueOnce(new Promise((_, reject) => { rejectPage = reject; }))
        .mockResolvedValueOnce({ requests: [], hasNext: false, totalElements: 12 });
      await act(async () => { render(<FriendsClient />); });
      act(() => {
        intersectionCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(screen.getByText('첫 요청')).toBeInTheDocument();
      expect(screen.getByText('12')).toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.getAllByTestId('friend-request-skeleton-row')).toHaveLength(1);
      expect(screen.getByText('첫 요청')).toBeInTheDocument();
      await act(async () => rejectPage(new Error('network')));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 시도' })); });
      expect(mockGetFriendRequests.mock.calls).toEqual([[0, 10], [1, 10], [1, 10]]);
      expect(screen.getByText('첫 요청')).toBeInTheDocument();
      expect(screen.getByText('12')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('친구 목록 탭에서는 요청 로딩과 오류를 표시하지 않고 요청 탭 복귀 시 오류를 보여준다', async () => {
    vi.useFakeTimers();
    try {
      let rejectPage!: (reason: Error) => void;
      mockGetFriendRequests.mockReturnValueOnce(new Promise((_, reject) => { rejectPage = reject; }));
      render(<FriendsClient />);
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '친구 요청' }));
      expect(screen.getByRole('status')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '친구 목록' }));
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      await act(async () => rejectPage(new Error('network')));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '친구 요청' }));
      expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
      expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });


  it('마지막 요청 수락 중 추가 조회가 진행되거나 실패하면 빈 안내를 표시하지 않는다', async () => {
    vi.useFakeTimers();
    try {
      searchParamsState.value = 'tab=requests';
      let rejectPage!: (reason: Error) => void;
      mockGetFriendRequests.mockResolvedValueOnce(firstPage)
        .mockReturnValueOnce(new Promise((_, reject) => { rejectPage = reject; }));
      vi.mocked(acceptFriendRequest).mockResolvedValue({ isAccepted: true, message: '수락 완료' });
      await act(async () => { render(<FriendsClient />); });
      act(() => {
        intersectionCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '수락' })); });
      expect(screen.queryByText('첫 요청')).not.toBeInTheDocument();
      expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.getAllByTestId('friend-request-skeleton-row')).toHaveLength(1);
      await act(async () => rejectPage(new Error('network')));
      expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
      expect(screen.queryByText('받은 친구 요청이 없습니다.')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

});
