'use client';

import {
  Compass,
  Ellipsis,
  HelpCircle,
  Home,
  LogOut,
  Search,
  Settings,
  SquarePen,
  User,
} from 'lucide-react';
import Link from 'next/link';
import { useState, useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { logout } from '@/lib/api/auth';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import BottomNavSurface, {
  getBottomNavIconClassName,
  useAdaptiveBottomNavInk,
  useBottomNavLensDrag,
} from './BottomNavSurface';
import type { BottomNavCursorRefractionRuntime } from './BottomNavSurface';
import InquiryModal from './InquiryModal';

const controlClassName =
  'pointer-events-auto flex h-12 w-full [touch-action:pan-y_pinch-zoom] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400/70 dark:focus-visible:ring-orange-300/70';
const BottomNav = () => {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  const todayDate = `${year}-${month}-${day}`;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isInquiryModalOpen, setIsInquiryModalOpen] = useState(false);
  const hasModalHistoryEntryRef = useRef(false);
  const pathname = usePathname();
  const router = useRouter();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<HTMLSpanElement>(null);
  const refractionStrengthRef = useRef<((strength: number) => void) | null>(null);
  const cursorRefractionRef = useRef<BottomNavCursorRefractionRuntime | null>(null);
  const { navRef, tones } = useAdaptiveBottomNavInk<HTMLElement>(
    5,
    pathname,
  );
  useBodyScrollLock(isModalOpen);

  const handleLogout = async () => {
    try { await logout(); }
    catch { window.alert('로그아웃을 완료하지 못했습니다. 다시 시도해 주세요.'); }
  };

  const openMoreMenu = () => {
    setIsModalOpen(true);
  };

  const openInquiryModal = () => {
    setIsInquiryModalOpen(true);
    setIsModalOpen(false);
  };

  const closeModalSurface = () => {
    if (hasModalHistoryEntryRef.current) {
      hasModalHistoryEntryRef.current = false;
      window.history.back();
    }
    setIsModalOpen(false);
    setIsInquiryModalOpen(false);
  };

  useEffect(() => {
    const isAnyModalOpen = isModalOpen || isInquiryModalOpen;

    if (!isAnyModalOpen || hasModalHistoryEntryRef.current) {
      return;
    }

    window.history.pushState({ modal: 'bottom-nav-menu' }, '');
    hasModalHistoryEntryRef.current = true;
  }, [isModalOpen, isInquiryModalOpen]);

  useEffect(() => {
    const handlePopState = () => {
      if (!hasModalHistoryEntryRef.current) {
        return;
      }

      hasModalHistoryEntryRef.current = false;
      setIsModalOpen(false);
      setIsInquiryModalOpen(false);
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const isPathActive = (path: string, exact = true) =>
    exact ? pathname === path : pathname.startsWith(path);

  const isMoreActive =
    isModalOpen ||
    pathname.startsWith('/profile') ||
    pathname.startsWith('/settings') ||
    pathname.startsWith('/friends');
  const isDiaryCreateActive = pathname.startsWith('/diary/new/');
  const activeIndex = isMoreActive
    ? 4
    : isPathActive('/')
      ? 0
      : isPathActive('/feed')
        ? 1
        : isDiaryCreateActive
          ? 2
          : isPathActive('/search')
            ? 3
            : null;

  const { skipTravelIndexRef } = useBottomNavLensDrag({
    navRef,
    surfaceRef,
    selectionRef,
    refractionStrengthRef,
    cursorRefractionRef,
    activeIndex,
    itemCount: 5,
    onSelect: index => {
      if (index === 4) {
        openMoreMenu();
        return;
      }
      const paths = ['/', '/feed', `/diary/new/${todayDate}`, '/search'];
      const path = paths[index];
      if (path && path !== pathname) router.push(path);
    },
  });

  return (
    <>
      <style jsx>{`
        @keyframes slide-up {
          from {
            transform: translateY(100%);
          }
          to {
            transform: translateY(0);
          }
        }
        .animate-slide-up {
          animation: slide-up 0.25s ease-out;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-slide-up {
            animation: none;
          }
        }
      `}</style>
      <footer className="pointer-events-none fixed left-[50vw] bottom-0 z-20 h-[calc(84px_+_env(safe-area-inset-bottom))] w-[min(100vw,390px)] -translate-x-1/2 xl:hidden">
        <div
          className="pointer-events-none absolute inset-x-3 bottom-[calc(8px_+_env(safe-area-inset-bottom))] h-16"
        >
          <BottomNavSurface
            testIdPrefix="bottom-nav"
            itemCount={5}
            activeIndex={activeIndex}
            isActionPressed={false}
            navRef={navRef}
            cursorDisabled={isModalOpen || isInquiryModalOpen}
            cursorRefractionRef={cursorRefractionRef}
            surfaceRef={surfaceRef}
            selectionRef={selectionRef}
            skipTravelIndexRef={skipTravelIndexRef}
            refractionStrengthRef={refractionStrengthRef}
          />
          <nav
            ref={navRef}
            aria-label="모바일 하단 네비게이션"
            className="pointer-events-none relative grid h-full grid-cols-5 items-center"
          >
            <Link
              href="/"
              draggable={false}
              data-bottom-nav-index={0}
              aria-label="홈"
              aria-current={isPathActive('/') ? 'page' : undefined}
              className={controlClassName}
            >
              <Home
                aria-hidden="true"
                className={getBottomNavIconClassName(activeIndex === 0, tones[0] ?? 'dark')}
                data-ink-tone={activeIndex === 0 ? 'brand' : tones[0]}
                strokeWidth={2}
              />
            </Link>

            <Link
              href="/feed"
              draggable={false}
              data-bottom-nav-index={1}
              aria-label="피드"
              aria-current={isPathActive('/feed') ? 'page' : undefined}
              className={controlClassName}
            >
              <Compass
                aria-hidden="true"
                className={getBottomNavIconClassName(activeIndex === 1, tones[1] ?? 'dark')}
                data-ink-tone={activeIndex === 1 ? 'brand' : tones[1]}
                strokeWidth={2}
              />
            </Link>

            <Link
              href={`/diary/new/${todayDate}`}
              draggable={false}
              data-bottom-nav-index={2}
              aria-label="오늘의 일기"
              aria-current={isDiaryCreateActive ? 'page' : undefined}
              className={controlClassName}
            >
              <SquarePen
                aria-hidden="true"
                className={getBottomNavIconClassName(
                  activeIndex === 2,
                  tones[2] ?? 'dark',
                )}
                data-ink-tone={activeIndex === 2 ? 'brand' : tones[2]}
                strokeWidth={2}
              />
            </Link>

            <Link
              href="/search"
              draggable={false}
              data-bottom-nav-index={3}
              aria-label="검색"
              aria-current={isPathActive('/search') ? 'page' : undefined}
              className={controlClassName}
            >
              <Search
                aria-hidden="true"
                className={getBottomNavIconClassName(activeIndex === 3, tones[3] ?? 'dark')}
                data-ink-tone={activeIndex === 3 ? 'brand' : tones[3]}
                strokeWidth={2}
              />
            </Link>

            <button
              type="button"
              draggable={false}
              data-bottom-nav-index={4}
              aria-label="더보기"
              aria-expanded={isModalOpen}
              onClick={openMoreMenu}
              className={`${controlClassName} cursor-pointer`}
            >
              <Ellipsis
                aria-hidden="true"
                className={getBottomNavIconClassName(activeIndex === 4, tones[4] ?? 'dark')}
                data-ink-tone={activeIndex === 4 ? 'brand' : tones[4]}
                strokeWidth={2}
              />
            </button>
          </nav>
        </div>
      </footer>
      {isModalOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40"
          onClick={closeModalSurface}
        >
          <div
            className="absolute bottom-0 left-0 right-0 animate-slide-up rounded-t-2xl bg-white p-4 shadow-lg dark:bg-gray-800 motion-reduce:animate-none"
            onClick={e => e.stopPropagation()}
          >
            <nav className="flex flex-col space-y-2">
              <Link
                href="/profile"
                onClick={() => setIsModalOpen(false)}
                className="flex items-center rounded-lg p-3 text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <User className="mr-4 h-6 w-6" />
                <span>프로필</span>
              </Link>
              <Link
                href="/settings"
                onClick={() => setIsModalOpen(false)}
                className="flex items-center rounded-lg p-3 text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <Settings className="mr-4 h-6 w-6" />
                <span>설정</span>
              </Link>
              <button
                onClick={openInquiryModal}
                className="flex w-full items-center rounded-lg p-3 text-left text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <HelpCircle className="mr-4 h-6 w-6" />
                <span>피드백</span>
              </button>
              <button
                onClick={handleLogout}
                className="flex w-full items-center rounded-lg p-3 text-left text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <LogOut className="mr-4 h-6 w-6" />
                <span>로그아웃</span>
              </button>
            </nav>
          </div>
        </div>
      )}
      {isInquiryModalOpen && <InquiryModal onClose={closeModalSurface} />}
    </>
  );
};

export default BottomNav;
