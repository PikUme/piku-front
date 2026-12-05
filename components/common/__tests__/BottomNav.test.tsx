import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BottomNav from '../BottomNav';
import GuestBottomNav from '../GuestBottomNav';
import {
  getBottomNavIconClassName,
  getBottomNavInkToneFromRgb,
} from '../BottomNavSurface';

const { pathnameState } = vi.hoisted(() => ({
  pathnameState: { value: '/' },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.value,
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

vi.mock('@/lib/api/auth', () => ({
  logout: vi.fn(),
}));

vi.mock('../InquiryModal', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="inquiry-modal">
      <button onClick={onClose}>피드백 닫기</button>
    </div>
  ),
}));

const getControlLabels = (footer: HTMLElement) =>
  Array.from(footer.querySelectorAll('a, button')).map(element =>
    element.getAttribute('aria-label'),
  );

describe('BottomNav', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameState.value = '/';
  });

  it.each([
    [16, 16, 16, 'light'],
    [250, 250, 250, 'dark'],
    [128, 128, 128, 'dark'],
  ])(
    'RGB(%s, %s, %s) 배경은 충분한 중립 잉크 톤으로 매핑한다',
    (red, green, blue, tone) => {
      expect(getBottomNavInkToneFromRgb(red, green, blue)).toBe(tone);
    },
  );

  it('비선택 잉크는 무채색 밝기만 바꾸고 선택 오렌지는 유지한다', () => {
    expect(getBottomNavIconClassName(false, 'dark')).toContain(
      'text-neutral-950',
    );
    expect(getBottomNavIconClassName(false, 'light')).toContain(
      'text-neutral-50',
    );
    expect(getBottomNavIconClassName(true, 'light')).toContain(
      'text-orange-500 dark:text-orange-400',
    );
  });

  it('로그인 사용자 하단 네비게이션은 홈, 피드, 오늘의 일기, 검색, 더보기 순서다', () => {
    const { container } = render(<BottomNav />);
    const footer = container.querySelector('footer');

    expect(footer).not.toBeNull();
    expect(getControlLabels(footer!)).toEqual([
      '홈',
      '피드',
      '오늘의 일기',
      '검색',
      '더보기',
    ]);
    expect(screen.getByRole('link', { name: '홈' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: '피드' })).toHaveAttribute(
      'href',
      '/feed',
    );
    expect(screen.getByRole('link', { name: '오늘의 일기' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/diary\/new\/\d{4}-\d{2}-\d{2}$/),
    );
    expect(screen.getByRole('link', { name: '검색' })).toHaveAttribute(
      'href',
      '/search',
    );
    expect(screen.getByRole('button', { name: '더보기' })).toBeInTheDocument();
    expect(footer!.querySelector('img')).not.toBeInTheDocument();
  });

  it('390px 최대 폭과 84px 프레임 안에 하나의 64px 유리 캡슐을 둔다', () => {
    const { container } = render(<BottomNav />);

    const footer = screen.getByRole('navigation', {
      name: '모바일 하단 네비게이션',
    }).parentElement?.parentElement;
    const capsule = screen.getByTestId('bottom-nav-surface');

    expect(footer).toHaveClass(
      'h-[calc(84px_+_env(safe-area-inset-bottom))]',
      'w-[min(100vw,390px)]',
      'left-[50vw]',
      'z-20',
    );
    expect(capsule.parentElement).toHaveClass(
      'inset-x-3',
      'h-16',
      'bottom-[calc(8px_+_env(safe-area-inset-bottom))]',
    );
    expect(capsule).toHaveClass(
      'rounded-full',
      'backdrop-blur-[3px]',
      'bg-white/[0.025]',
      'dark:bg-white/[0.025]',
    );
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '0',
    );
    expect(screen.getByTestId('bottom-nav-selection')).toHaveClass(
      'h-12',
      'rounded-full',
      'duration-[300ms]',
      '[transition-timing-function:cubic-bezier(.2,0,.2,1)]',
      'motion-reduce:transition-none',
    );
    const selectionStyle = screen.getByTestId('bottom-nav-selection').style;
    expect(selectionStyle.width).toBe('calc(20% - 8px)');
    expect(selectionStyle.maxWidth).toBe('64px');
    expect(screen.getByTestId('bottom-nav-selection').firstElementChild).toHaveClass(
      'bottom-nav-lens-travel',
    );
    expect(
      Array.from(container.querySelectorAll('style'))
        .map(style => style.textContent)
        .join('\n'),
    ).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('일기 작성 경로는 기존 날짜별 링크를 유지하고 선택 탭처럼 lens와 주황색을 갱신한다', () => {
    pathnameState.value = '/search';
    const { rerender } = render(<BottomNav />);
    const action = screen.getByRole('link', { name: '오늘의 일기' });
    const icon = action.querySelector('svg');

    expect(action).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/diary\/new\/\d{4}-\d{2}-\d{2}$/),
    );
    expect(icon).not.toHaveClass('text-orange-500');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '3',
    );

    act(() => {
      pathnameState.value = '/diary/new/2026-12-04';
      rerender(<BottomNav />);
    });
    expect(action).toHaveAttribute('aria-current', 'page');
    expect(icon).toHaveClass('h-6', 'w-6', 'text-orange-500', 'dark:text-orange-400');
    expect(icon).toHaveAttribute('stroke-width', '2');
    expect(icon).toHaveAttribute('data-ink-tone', 'brand');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '2',
    );

    act(() => {
      pathnameState.value = '/search';
      rerender(<BottomNav />);
    });
    expect(action).not.toHaveAttribute('aria-current');
    expect(icon).not.toHaveClass('text-orange-500');
    expect(icon).not.toHaveAttribute('data-ink-tone', 'brand');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '3',
    );
  });

  it.each([
    ['/', '홈', '0'],
    ['/feed', '피드', '1'],
    ['/diary/new/2026-12-04', '오늘의 일기', '2'],
    ['/search', '검색', '3'],
  ])('%s 경로는 %s를 선택한다', (pathname, label, index) => {
    pathnameState.value = pathname;

    render(<BottomNav />);

    const link = screen.getByRole('link', { name: label });
    const icon = link.querySelector('svg');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(icon).toHaveClass('text-orange-500');
    expect(icon).toHaveClass('dark:text-orange-400');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      index,
    );
  });

  it.each(['/diary/123', '/diary/123/edit'])(
    '다이어리 상세·편집 경로 %s는 작성 Action을 활성화하지 않는다',
    pathname => {
      pathnameState.value = pathname;

      render(<BottomNav />);

      const icon = screen
        .getByRole('link', { name: '오늘의 일기' })
        .querySelector('svg');
      expect(icon).not.toHaveClass('text-orange-500');
      expect(icon).not.toHaveAttribute('data-ink-tone', 'brand');
      expect(screen.queryByTestId('bottom-nav-selection')).not.toBeInTheDocument();
    },
  );

  it('프로필 계열 경로와 열린 메뉴는 더보기 선택 렌즈를 표시한다', () => {
    pathnameState.value = '/friends';

    const { rerender } = render(<BottomNav />);

    expect(
      screen.getByRole('button', { name: '더보기' }).querySelector('svg'),
    ).toHaveClass('text-orange-500');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '4',
    );

    pathnameState.value = '/';
    rerender(<BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));

    expect(screen.getByRole('button', { name: '더보기' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '4',
    );

    pathnameState.value = '/diary/new/2026-12-04';
    rerender(<BottomNav />);
    expect(
      screen.getByRole('button', { name: '더보기' }).querySelector('svg'),
    ).toHaveClass('text-orange-500');
    expect(
      screen.getByRole('link', { name: '오늘의 일기' }).querySelector('svg'),
    ).not.toHaveClass('text-orange-500');
    expect(screen.getByTestId('bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '4',
    );
  });

  it('모바일 더보기 메뉴에서 뒤로가기를 하면 메뉴만 닫고 페이지를 유지한다', async () => {
    const pushStateSpy = vi.spyOn(window.history, 'pushState');

    render(<BottomNav />);

    fireEvent.click(screen.getByRole('button', { name: '더보기' }));

    expect(screen.getByRole('link', { name: '프로필' })).toBeInTheDocument();
    await waitFor(() => {
      expect(pushStateSpy).toHaveBeenCalledWith({ modal: 'bottom-nav-menu' }, '');
    });

    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: '프로필' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '더보기' })).toBeInTheDocument();
  });

  it('모바일 더보기에서 연 피드백 모달은 뒤로가기 시 피드백만 닫고 페이지를 유지한다', async () => {
    render(<BottomNav />);

    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    fireEvent.click(screen.getByRole('button', { name: '피드백' }));

    expect(screen.getByTestId('inquiry-modal')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '프로필' })).not.toBeInTheDocument();

    fireEvent.popState(window);

    await waitFor(() => {
      expect(screen.queryByTestId('inquiry-modal')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '더보기' })).toBeInTheDocument();
  });

  it('게스트 네비게이션은 피드, 로그인, 검색 목적지와 순서를 유지한다', () => {
    const { container } = render(<GuestBottomNav />);
    const footer = container.querySelector('footer');

    expect(footer).not.toBeNull();
    expect(getControlLabels(footer!)).toEqual(['피드', '로그인', '검색']);
    expect(screen.getByRole('link', { name: '피드' })).toHaveAttribute(
      'href',
      '/feed',
    );
    expect(screen.getByRole('link', { name: '로그인' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(screen.getByRole('link', { name: '검색' })).toHaveAttribute(
      'href',
      '/search',
    );
    expect(footer!.querySelector('img')).not.toBeInTheDocument();

    const loginIcon = screen
      .getByRole('link', { name: '로그인' })
      .querySelector('svg');
    expect(loginIcon).toHaveClass('h-6', 'w-6', 'text-neutral-950');
    expect(loginIcon).toHaveAttribute('stroke-width', '2');
    expect(loginIcon?.querySelector('circle')).toBeInTheDocument();
  });

  it.each([
    ['/feed', '피드', '0'],
    ['/login', '로그인', '1'],
    ['/search', '검색', '2'],
  ])('게스트 %s 경로는 %s를 선택한다', (pathname, label, index) => {
    pathnameState.value = pathname;

    render(<GuestBottomNav />);

    expect(screen.getByRole('link', { name: label })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: label }).querySelector('svg')).toHaveClass(
      'text-orange-500',
    );
    expect(screen.getByTestId('guest-bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      index,
    );
  });

  it('게스트 로그인 경로는 프로필 아이콘과 공통 선택 렌즈를 사용한다', () => {
    pathnameState.value = '/login';

    render(<GuestBottomNav />);

    const loginLink = screen.getByRole('link', { name: '로그인' });
    const icon = loginLink.querySelector('svg');
    expect(loginLink).toHaveAttribute('aria-current', 'page');
    expect(loginLink).toHaveAttribute('href', '/login');
    expect(icon).toHaveClass('h-6', 'w-6', 'text-orange-500');
    expect(icon).toHaveAttribute('data-ink-tone', 'brand');
    expect(icon).toHaveAttribute('stroke-width', '2');
    expect(screen.getByTestId('guest-bottom-nav-selection')).toHaveAttribute(
      'data-active-index',
      '1',
    );
    expect(screen.getByTestId('guest-bottom-nav-surface')).toHaveAttribute(
      'data-action-pressed',
      'false',
    );
  });
});
