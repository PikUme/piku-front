'use client';

import { Compass, LogIn, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import BottomNavSurface, {
  getBottomNavIconClassName,
  useBottomNavActionPress,
  useAdaptiveBottomNavInk,
} from './BottomNavSurface';

const controlClassName =
  'pointer-events-auto flex h-12 w-full touch-manipulation items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400/70 dark:focus-visible:ring-orange-300/70';

const GuestBottomNav = () => {
  const pathname = usePathname();
  const { isActionPressed, actionPressHandlers } = useBottomNavActionPress();
  const { navRef, tones } = useAdaptiveBottomNavInk<HTMLElement>(
    3,
    pathname,
  );
  const activeIndex = pathname === '/feed' ? 0 : pathname === '/search' ? 2 : null;

  return (
    <footer className="pointer-events-none fixed left-[50vw] bottom-0 z-20 h-[calc(84px_+_env(safe-area-inset-bottom))] w-[min(100vw,390px)] -translate-x-1/2 xl:hidden">
      <div
        className="pointer-events-none absolute inset-x-3 bottom-[calc(8px_+_env(safe-area-inset-bottom))] h-16"
      >
        <BottomNavSurface
          testIdPrefix="guest-bottom-nav"
          itemCount={3}
          activeIndex={activeIndex}
          isActionPressed={isActionPressed}
        />

        <nav
          ref={navRef}
          aria-label="모바일 게스트 하단 네비게이션"
          className="pointer-events-none relative grid h-full grid-cols-3 items-center"
        >
          <Link
            href="/feed"
            aria-label="피드"
            aria-current={pathname === '/feed' ? 'page' : undefined}
            className={controlClassName}
          >
            <Compass
              aria-hidden="true"
              className={getBottomNavIconClassName(activeIndex === 0, tones[0] ?? 'dark')}
              data-ink-tone={activeIndex === 0 ? 'brand' : tones[0]}
              strokeWidth={2}
            />
          </Link>

          <Link
            href="/login"
            aria-label="로그인"
            aria-current={pathname === '/login' ? 'page' : undefined}
            className={controlClassName}
            {...actionPressHandlers}
          >
            <LogIn
              aria-hidden="true"
              className={getBottomNavIconClassName(false, tones[1] ?? 'dark')}
              data-ink-tone={tones[1]}
              strokeWidth={2}
            />
          </Link>

          <Link
            href="/search"
            aria-label="검색"
            aria-current={pathname === '/search' ? 'page' : undefined}
            className={controlClassName}
          >
            <Search
              aria-hidden="true"
              className={getBottomNavIconClassName(activeIndex === 2, tones[2] ?? 'dark')}
              data-ink-tone={activeIndex === 2 ? 'brand' : tones[2]}
              strokeWidth={2}
            />
          </Link>
        </nav>
      </div>
    </footer>
  );
};

export default GuestBottomNav;
