import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BottomNav from '../BottomNav';
import GuestBottomNav from '../GuestBottomNav';
import {
  getBottomNavIconClassName,
  getBottomNavInkToneFromRgb,
} from '../BottomNavSurface';

const { pathnameState, routerState, cursorRefractionMock } = vi.hoisted(() => ({
  pathnameState: { value: '/' },
  routerState: { push: vi.fn() },
  cursorRefractionMock: {
    enabled: false,
    setPosition: vi.fn(),
    reset: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.value,
  useRouter: () => ({
    push: routerState.push,
  }),
}));

vi.mock('../BottomNavCursorRefraction', () => ({
  useBottomNavCursorRefraction: ({ disabled }: { disabled: boolean }) => ({
    enabled: cursorRefractionMock.enabled && !disabled,
    filterId: 'test-bottom-nav-cursor-refraction',
    defs:
      cursorRefractionMock.enabled && !disabled ? (
        <filter id="test-bottom-nav-cursor-refraction" />
      ) : null,
    setPosition: cursorRefractionMock.setPosition,
    reset: cursorRefractionMock.reset,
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

const FINE_MOUSE_QUERY = '(any-hover: hover) and (any-pointer: fine)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const installMediaQueries = (reducedMotion = false) => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  let reduced = reducedMotion;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return query === FINE_MOUSE_QUERY || (query === REDUCED_MOTION_QUERY && reduced);
      },
      media: query,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener !== 'function') return;
        const set = listeners.get(query) ?? new Set();
        set.add(listener as (event: MediaQueryListEvent) => void);
        listeners.set(query, set);
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === 'function') {
          listeners.get(query)?.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
    }) as MediaQueryList,
  });
  return {
    setReducedMotion(value: boolean) {
      reduced = value;
      listeners.get(REDUCED_MOTION_QUERY)?.forEach(listener =>
        listener({ matches: value } as MediaQueryListEvent),
      );
    },
    restore() {
      if (originalDescriptor) Object.defineProperty(window, 'matchMedia', originalDescriptor);
      else Reflect.deleteProperty(window, 'matchMedia');
    },
  };
};

const installElementFromPoint = (hitTest: (x: number, y: number) => Element | null) => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const originalStackDescriptor = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: vi.fn(hitTest),
  });
  Object.defineProperty(document, 'elementsFromPoint', {
    configurable: true,
    value: vi.fn(() => []),
  });
  return () => {
    if (originalDescriptor) Object.defineProperty(document, 'elementFromPoint', originalDescriptor);
    else Reflect.deleteProperty(document, 'elementFromPoint');
    if (originalStackDescriptor) {
      Object.defineProperty(document, 'elementsFromPoint', originalStackDescriptor);
    } else {
      Reflect.deleteProperty(document, 'elementsFromPoint');
    }
  };
};

const dispatchPointer = (
  target: EventTarget,
  type: string,
  init: Partial<PointerEvent> & { clientX?: number; clientY?: number },
) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries({
    pointerId: 41,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerdown' ? 1 : 0,
    clientX: 0,
    clientY: 0,
    ...init,
  })) {
    Object.defineProperty(event, key, { value, configurable: true });
  }
  target.dispatchEvent(event);
  return event;
};

const nextAnimationFrame = () =>
  new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));

const installAnimationFrameQueue = () => {
  const originalRequestDescriptor = Object.getOwnPropertyDescriptor(
    window,
    'requestAnimationFrame',
  );
  const originalCancelDescriptor = Object.getOwnPropertyDescriptor(
    window,
    'cancelAnimationFrame',
  );
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextHandle = 1;

  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      callbacks.set(handle, callback);
      return handle;
    },
  });
  Object.defineProperty(window, 'cancelAnimationFrame', {
    configurable: true,
    value: (handle: number) => callbacks.delete(handle),
  });

  return {
    pendingCount: () => callbacks.size,
    async flush(timestamp: number) {
      const scheduledHandles = Array.from(callbacks.keys());
      await act(async () => {
        for (const handle of scheduledHandles) {
          const callback = callbacks.get(handle);
          if (!callback) continue;
          callbacks.delete(handle);
          callback(timestamp);
        }
      });
    },
    restore() {
      if (originalRequestDescriptor) {
        Object.defineProperty(window, 'requestAnimationFrame', originalRequestDescriptor);
      } else {
        Reflect.deleteProperty(window, 'requestAnimationFrame');
      }
      if (originalCancelDescriptor) {
        Object.defineProperty(window, 'cancelAnimationFrame', originalCancelDescriptor);
      } else {
        Reflect.deleteProperty(window, 'cancelAnimationFrame');
      }
    },
  };
};

const getControlLabels = (footer: HTMLElement) =>
  Array.from(footer.querySelectorAll('a, button')).map(element =>
    element.getAttribute('aria-label'),
  );

const mockLensVisualRect = (
  selection: HTMLElement,
  rect: DOMRect | (() => DOMRect),
) => {
  const visual = selection.querySelector('.bottom-nav-lens-visual') as HTMLElement;
  const getRect = typeof rect === 'function' ? rect : () => rect;
  return vi.spyOn(visual, 'getBoundingClientRect').mockImplementation(getRect);
};

describe('BottomNav', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameState.value = '/';
    cursorRefractionMock.enabled = false;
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
    const glassBase = capsule.querySelector('.bottom-nav-glass-base');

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
    expect(capsule).toHaveClass('rounded-full');
    expect(capsule).not.toHaveClass('backdrop-blur-[3px]');
    expect(glassBase).toHaveClass(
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
    );
    const selectionStyle = screen.getByTestId('bottom-nav-selection').style;
    expect(selectionStyle.width).toBe('calc(20% - 8px)');
    expect(selectionStyle.maxWidth).toBe('64px');
    expect(screen.getByTestId('bottom-nav-selection').firstElementChild).toHaveClass(
      'bottom-nav-lens-visual',
    );
    expect(
      Array.from(container.querySelectorAll('style'))
        .map(style => style.textContent)
        .join('\n'),
    ).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('fine mouse optics follows the painted capsule center while the pointer reaches another icon', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const home = screen.getByRole('link', { name: '홈' });
    const homeIcon = home.querySelector('svg')!;
    const feed = screen.getByRole('link', { name: '피드' });
    const feedIcon = feed.querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const glassBase = surface.querySelector('.bottom-nav-glass-base') as HTMLElement;
    const lens = screen.getByTestId('bottom-nav-selection');
    const lensVisual = lens.querySelector('.bottom-nav-lens-visual') as HTMLElement;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(homeIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(24, 20, 24, 24),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    vi.spyOn(lensVisual, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(4.6, 8, 64, 48),
    );
    const restoreHitTest = installElementFromPoint(() => feedIcon);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      expect(cursorRefractionMock.setPosition).toHaveBeenLastCalledWith({
        x: 36.6,
        y: 32,
        width: 366,
        height: 64,
        strength: 1,
        lensWidth: 64,
        lensHeight: 48,
      });
      expect(homeIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(lens.style.transition).toContain('150ms');
      expect(surface).toHaveAttribute('data-cursor-reflection', 'true');
      expect(parseFloat(surface.style.getPropertyValue('--nav-cursor-specular-x'))).toBeCloseTo(10);
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(glassBase.style.backdropFilter).toBe(
        'url(#test-bottom-nav-cursor-refraction) blur(3px)',
      );
      expect(nav.style.getPropertyValue('pointer-events')).toBe('');
      expect(nav.style.getPropertyPriority('pointer-events')).toBe('');
      expect(home).toHaveAttribute('aria-current', 'page');
      expect(feed).not.toHaveAttribute('aria-current');
      expect(lens).toHaveAttribute('data-active-index', '0');
      expect(routerState.push).not.toHaveBeenCalled();
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('capsule coverage below one-third stays neutral and above one-third enables refraction', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feedIcon = screen.getByRole('link', { name: '피드' }).querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lensVisual = screen
      .getByTestId('bottom-nav-selection')
      .querySelector('.bottom-nav-lens-visual') as HTMLElement;
    let paintedLensRect = new DOMRect(40, 8, 64, 48);
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    vi.spyOn(lensVisual, 'getBoundingClientRect').mockImplementation(
      () => paintedLensRect,
    );
    const restoreHitTest = installElementFromPoint(() => feedIcon);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      const belowThreshold = cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0];
      expect(belowThreshold).toMatchObject({
        x: 72,
        y: 32,
        width: 366,
        height: 64,
        lensWidth: 64,
        lensHeight: 48,
        strength: 0,
      });
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');

      paintedLensRect = new DOMRect(42, 8, 64, 48);
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      const aboveThreshold = cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0];
      expect(aboveThreshold?.x).toBeCloseTo(74);
      expect(aboveThreshold?.lensWidth).toBe(64);
      expect(aboveThreshold?.lensHeight).toBe(48);
      expect(aboveThreshold?.strength).toBeGreaterThan(0);
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(surface).toHaveAttribute('data-cursor-reflection', 'true');
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('an unselected route shows a decorative hover lens without changing active or ARIA state', async () => {
    cursorRefractionMock.enabled = true;
    pathnameState.value = '/unknown';
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const homeIcon = screen.getByRole('link', { name: '홈' }).querySelector('svg')!;
    const lens = screen.getByTestId('bottom-nav-selection');
    const lensVisual = lens.querySelector('.bottom-nav-lens-visual') as HTMLElement;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(homeIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(24, 20, 24, 24),
    );
    vi.spyOn(lensVisual, 'getBoundingClientRect').mockImplementation(() => {
      const left = Number.parseFloat(lens.style.left || '50');
      const top = Number.parseFloat(lens.style.top || '50');
      return new DOMRect((left / 100) * 366 - 32, (top / 100) * 64 - 24, 64, 48);
    });
    let hitTarget: Element | null = homeIcon;
    const restoreHitTest = installElementFromPoint(() => hitTarget);

    try {
      expect(lens).not.toHaveAttribute('data-active-index');
      expect(lens).toHaveAttribute('data-idle-hidden', 'true');
      expect(lens).not.toHaveAttribute('data-cursor-hover', 'true');
      expect(lens).toHaveAttribute('aria-hidden', 'true');
      expect(nav.querySelector('[aria-current="page"]')).toBeNull();
      expect(getComputedStyle(lens).opacity).toBe('0');

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 36.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      expect(lens).not.toHaveAttribute('data-active-index');
      expect(lens).toHaveAttribute('data-idle-hidden', 'true');
      expect(lens).toHaveAttribute('data-cursor-hover', 'true');
      expect(lens).toHaveAttribute('aria-hidden', 'true');
      expect(lens.style.left).toBe('10%');
      expect(lens.style.top).toBe('50%');
      expect(lens.style.transition).toBe('none');
      const firstHoverRect = lensVisual.getBoundingClientRect();
      expect(firstHoverRect.left + firstHoverRect.width / 2).toBeCloseTo(36.6);
      expect(firstHoverRect.top + firstHoverRect.height / 2).toBe(32);
      expect(getComputedStyle(lens).opacity).toBe('1');
      expect(nav.querySelector('[aria-current="page"]')).toBeNull();
      expect(cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0]).toMatchObject({
        x: 36.6,
        y: 32,
        lensWidth: 64,
        lensHeight: 48,
        strength: 1,
      });

      hitTarget = document.body;
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 380,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      expect(lens).not.toHaveAttribute('data-active-index');
      expect(lens).toHaveAttribute('data-idle-hidden', 'true');
      expect(lens).toHaveAttribute('data-cursor-hover', 'false');
      expect(getComputedStyle(lens).opacity).toBe('0');
      expect(nav.querySelector('[aria-current="page"]')).toBeNull();
      expect(cursorRefractionMock.reset).toHaveBeenCalled();
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
      pathnameState.value = '/';
    }
  });

  it('samples the visible lens extent through its WAAPI shrink and stops after settling', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const frames = installAnimationFrameQueue();
    const originalRectDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'getBoundingClientRect',
    );
    const originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'animate',
    );
    const originalAnimationsDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'getAnimations',
    );
    let animationRunning = false;
    let paintedLensRect = new DOMRect(27, 24.8, 19.2, 14.4);
    const animation = {
      get playState() {
        return animationRunning ? 'running' : 'finished';
      },
      pending: false,
      currentTime: 0,
      cancel: vi.fn(),
    } as unknown as Animation;
    const animate = vi.fn(() => {
      animationRunning = true;
      return animation;
    });
    Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: function (this: Element) {
        if (
          this instanceof HTMLElement &&
          this.classList.contains('bottom-nav-lens-visual')
        ) {
          return paintedLensRect;
        }
        return originalRectDescriptor?.value.call(this) ?? new DOMRect();
      },
    });
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value: animate,
    });
    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      value: () => (animationRunning ? [animation] : []),
    });

    const { unmount, rerender } = render(<BottomNav />);
    const initialAnimationCalls = animate.mock.calls.length;
    animationRunning = false;
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const homeIcon = screen.getByRole('link', { name: '홈' }).querySelector('svg')!;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(homeIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(24, 20, 24, 24),
    );
    const restoreHitTest = installElementFromPoint(() => homeIcon);

    const flushUntilIdle = async (startTime: number) => {
      for (let index = 0; index < 8 && frames.pendingCount() > 0; index += 1) {
        await frames.flush(startTime + index * 16);
      }
    };

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 36.6,
        clientY: 32,
      });
      await flushUntilIdle(16);
      const initialSample = cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0];
      expect(initialSample?.lensWidth).toBeCloseTo(19.2);
      expect(initialSample?.lensHeight).toBeCloseTo(14.4);

      pathnameState.value = '/feed';
      rerender(<BottomNav />);
      expect(animate).toHaveBeenCalledTimes(initialAnimationCalls + 1);
      await frames.flush(160);
      expect(cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0]).toMatchObject({
        x: 36.6,
        y: 32,
        lensWidth: 19.2,
      });

      paintedLensRect = new DOMRect(4.6, 8, 64, 48);
      await frames.flush(176);
      expect(cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0]).toMatchObject({
        x: 36.6,
        y: 32,
        lensWidth: 64,
        lensHeight: 48,
      });

      animationRunning = false;
      await flushUntilIdle(192);
      expect(frames.pendingCount()).toBe(0);
      const settledCalls = cursorRefractionMock.setPosition.mock.calls.length;
      await frames.flush(400);
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(settledCalls);
      expect(frames.pendingCount()).toBe(0);
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
      frames.restore();
      if (originalRectDescriptor) {
        Object.defineProperty(Element.prototype, 'getBoundingClientRect', originalRectDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, 'getBoundingClientRect');
      }
      if (originalAnimateDescriptor) {
        Object.defineProperty(Element.prototype, 'animate', originalAnimateDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, 'animate');
      }
      if (originalAnimationsDescriptor) {
        Object.defineProperty(Element.prototype, 'getAnimations', originalAnimationsDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, 'getAnimations');
      }
      pathnameState.value = '/';
    }
  });

  it('fine mouse click은 native click을 유지하고 press release timer가 active hover를 지우지 않는다', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feed = screen.getByRole('link', { name: '피드' });
    const feedIcon = feed.querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    mockLensVisualRect(lens, new DOMRect(76.6, 8, 64, 48));
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    const restoreHitTest = installElementFromPoint(() => feedIcon);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');

      vi.useFakeTimers();
      dispatchPointer(feed, 'pointerdown', {
        pointerId: 55,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 108.6,
        clientY: 32,
      });
      expect(feedIcon.style.transform).toBe('');
      expect(feedIcon).not.toHaveAttribute('data-press-preview');
      dispatchPointer(window, 'pointerup', {
        pointerId: 55,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });

      let clickWasPreventedBeforeTarget = false;
      feed.addEventListener(
        'click',
        event => {
          clickWasPreventedBeforeTarget = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      feed.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
      );
      expect(clickWasPreventedBeforeTarget).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(180);
      });
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(surface).toHaveAttribute('data-cursor-reflection', 'true');
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(feedIcon.style.transform).toBe('');
    } finally {
      vi.useRealTimers();
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('modal occlusion resets cursor optics and More/Inquiry keep them disabled while stationary', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feedIcon = screen.getByRole('link', { name: '피드' }).querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    mockLensVisualRect(lens, new DOMRect(76.6, 8, 64, 48));
    const overlay = document.createElement('div');
    document.body.appendChild(overlay);
    let currentHitTarget: Element | null = feedIcon;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    const restoreHitTest = installElementFromPoint(() =>
      nav.style.getPropertyValue('pointer-events') === 'auto'
        ? currentHitTarget
        : document.body,
    );

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');

      currentHitTarget = overlay;
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');

      currentHitTarget = feedIcon;
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      dispatchPointer(window, 'pointercancel', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      expect(nav.style.filter).toBe('');
      expect(surface).not.toHaveAttribute('data-cursor-mode');

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      const more = screen.getByRole('button', { name: '더보기' });
      fireEvent.click(more);
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(nav.style.filter).toBe('');
      expect(surface).not.toHaveAttribute('data-cursor-mode');
      const callsWhenDisabled = cursorRefractionMock.setPosition.mock.calls.length;

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(callsWhenDisabled);

      fireEvent.click(screen.getByText('피드백'));
      expect(screen.getByTestId('inquiry-modal')).toBeInTheDocument();
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(callsWhenDisabled);
    } finally {
      unmount();
      overlay.remove();
      restoreHitTest();
      media.restore();
    }
  });

  it('hybrid touch rim target stays unchanged around the temporary pointer-events probe', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feedIcon = screen.getByRole('link', { name: '피드' }).querySelector('svg')!;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    nav.style.setProperty('pointer-events', 'none', 'important');
    const rimTarget = document.createElement('button');
    document.body.appendChild(rimTarget);
    const probePointerStates: string[] = [];
    const restoreHitTest = installElementFromPoint(() => {
      const value = nav.style.getPropertyValue('pointer-events');
      const priority = nav.style.getPropertyPriority('pointer-events');
      probePointerStates.push(`${value}:${priority}`);
      return value === 'auto' ? feedIcon : rimTarget;
    });
    const rimListener = vi.fn();
    rimTarget.addEventListener('pointerdown', rimListener);

    try {
      const beforeHit = document.elementFromPoint(1, 1);
      const beforeTouch = dispatchPointer(rimTarget, 'pointerdown', {
        pointerId: 61,
        pointerType: 'touch',
        buttons: 1,
        clientX: 1,
        clientY: 1,
      });
      expect(beforeHit).toBe(rimTarget);
      expect(beforeTouch.target).toBe(rimTarget);

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(probePointerStates).toContain('auto:important');
      expect(nav.style.getPropertyValue('pointer-events')).toBe('none');
      expect(nav.style.getPropertyPriority('pointer-events')).toBe('important');

      const afterHit = document.elementFromPoint(1, 1);
      const afterTouch = dispatchPointer(rimTarget, 'pointerdown', {
        pointerId: 62,
        pointerType: 'touch',
        buttons: 1,
        clientX: 1,
        clientY: 1,
      });
      expect(afterHit).toBe(beforeHit);
      expect(afterTouch.target).toBe(rimTarget);
      expect(afterTouch.defaultPrevented).toBe(false);
      expect(rimListener).toHaveBeenCalledTimes(2);
      expect(nav.style.getPropertyValue('pointer-events')).toBe('none');
      expect(nav.style.getPropertyPriority('pointer-events')).toBe('important');
    } finally {
      unmount();
      rimTarget.remove();
      restoreHitTest();
      media.restore();
    }
  });

  it('reduced-motion hover only colors the icon and keyboard input restores the existing press feedback', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries(true);
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feed = screen.getByRole('link', { name: '피드' });
    const feedIcon = feed.querySelector('svg')!;
    const homeIcon = screen.getByRole('link', { name: '홈' }).querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    vi.spyOn(homeIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(24, 20, 24, 24),
    );
    mockLensVisualRect(lens, new DOMRect(4.6, 8, 64, 48));
    const restoreHitTest = installElementFromPoint(() => feedIcon);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(homeIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');
      expect(nav.style.filter).toBe('');
      expect(cursorRefractionMock.setPosition).not.toHaveBeenCalled();

      act(() => media.setReducedMotion(false));
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(nav.style.filter).toBe('');

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalled();
      expect(homeIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');

      fireEvent.keyDown(feed, { key: 'Enter' });
      expect(nav.style.filter).toBe('');
      expect(homeIcon).not.toHaveAttribute('data-cursor-preview');
      expect(feedIcon).toHaveAttribute('data-press-preview', 'true');
      expect(feedIcon.style.transform).toBe('scale(1.18)');
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('global keyboard modality clears hover before external focus and keeps nav keyboard press feedback', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feed = screen.getByRole('link', { name: '피드' });
    const feedIcon = feed.querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    mockLensVisualRect(lens, new DOMRect(76.6, 8, 64, 48));
    const restoreHitTest = installElementFromPoint(() => feedIcon);
    const headerControl = document.createElement('button');
    headerControl.textContent = 'Header';
    document.body.appendChild(headerControl);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');
      expect(surface).toHaveAttribute('data-cursor-reflection', 'true');

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 109.6,
        clientY: 32,
      });
      const setPositionCalls = cursorRefractionMock.setPosition.mock.calls.length;
      headerControl.focus();
      const tabEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      headerControl.dispatchEvent(tabEvent);
      await act(async () => nextAnimationFrame());

      expect(document.activeElement).toBe(headerControl);
      expect(tabEvent.defaultPrevented).toBe(false);
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(setPositionCalls);
      expect(nav).not.toHaveAttribute('data-bottom-nav-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(nav.style.filter).toBe('');

      const enterEvent = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      feed.dispatchEvent(enterEvent);
      expect(enterEvent.defaultPrevented).toBe(false);
      expect(feedIcon).toHaveAttribute('data-press-preview', 'true');
      expect(feedIcon.style.transform).toBe('scale(1.18)');
    } finally {
      unmount();
      headerControl.remove();
      restoreHitTest();
      media.restore();
    }
  });

  it('viewport boundary leave cancels stale hover frames and stationary resize waits for real reentry', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const feedIcon = screen.getByRole('link', { name: '피드' }).querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(feedIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(96.6, 20, 24, 24),
    );
    mockLensVisualRect(lens, new DOMRect(76.6, 8, 64, 48));
    const restoreHitTest = installElementFromPoint(() => feedIcon);

    try {
      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      const activePositionCalls = cursorRefractionMock.setPosition.mock.calls.length;

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 109.6,
        clientY: 32,
      });
      dispatchPointer(window, 'pointerout', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 109.6,
        clientY: 32,
        relatedTarget: null,
      });
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(activePositionCalls);
      expect(nav).not.toHaveAttribute('data-bottom-nav-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      expect(nav.style.filter).toBe('');

      act(() => window.dispatchEvent(new Event('resize')));
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(activePositionCalls);
      expect(nav.style.filter).toBe('');

      dispatchPointer(window, 'pointermove', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(activePositionCalls + 1);
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(feedIcon).toHaveAttribute('data-cursor-preview', 'true');

      dispatchPointer(document, 'pointerleave', {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 108.6,
        clientY: 32,
        relatedTarget: null,
      });
      expect(nav).not.toHaveAttribute('data-bottom-nav-cursor-mode');
      expect(feedIcon).not.toHaveAttribute('data-cursor-preview');
      act(() => window.dispatchEvent(new Event('resize')));
      await act(async () => nextAnimationFrame());
      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(activePositionCalls + 1);
      expect(nav.style.filter).toBe('');
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('cursor filter definitions use an aria-hidden SVG namespace without layout size', () => {
    cursorRefractionMock.enabled = true;
    const { container } = render(<BottomNav />);
    const filter = container.querySelector('#test-bottom-nav-cursor-refraction');

    expect(filter).not.toBeNull();
    expect(filter?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(filter?.parentElement?.tagName.toLowerCase()).toBe('defs');
    const svg = filter?.parentElement?.parentElement;
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg?.tagName.toLowerCase()).toBe('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg).toHaveAttribute('width', '0');
    expect(svg).toHaveAttribute('height', '0');
    expect(svg).toHaveClass('pointer-events-none', 'absolute', 'h-0', 'w-0', 'overflow-hidden');
  });

  it('짧은 비선택 탭은 아이콘만 즉시 확대하고 native click은 지연하지 않는다', async () => {
    vi.useFakeTimers();
    try {
      render(<BottomNav />);
      const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
      const feed = screen.getByRole('link', { name: '피드' });
      const icon = feed.querySelector('svg')!;
      const lens = screen.getByTestId('bottom-nav-selection');
      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 0, 366, 64),
      );
      const pointer = (target: EventTarget, type: string) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        for (const [key, value] of Object.entries({
          pointerId: 21,
          isPrimary: true,
          button: 0,
          clientX: 110,
          clientY: 32,
        })) {
          Object.defineProperty(event, key, { value });
        }
        target.dispatchEvent(event);
      };

      act(() => pointer(feed, 'pointerdown'));
      expect(icon.style.transform).toBe('scale(1.18)');
      expect(icon).toHaveAttribute('data-press-preview', 'true');
      expect(icon).not.toHaveAttribute('data-ink-tone', 'brand');
      expect(feed).not.toHaveAttribute('aria-current');
      expect(feed.style.transform).toBe('');
      expect(lens).toHaveAttribute('data-active-index', '0');
      expect(lens.style.getPropertyValue('--lens-scale-x')).toBe('1');

      act(() => pointer(window, 'pointerup'));
      let wasAlreadyPrevented = false;
      const clickObserver = vi.fn((event: MouseEvent) => {
        wasAlreadyPrevented = event.defaultPrevented;
        event.preventDefault();
      });
      feed.addEventListener('click', clickObserver, { once: true });
      fireEvent.click(feed);
      expect(clickObserver).toHaveBeenCalledTimes(1);
      expect(wasAlreadyPrevented).toBe(false);
      expect(icon.style.transform).toBe('scale(1.18)');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(139);
      });
      expect(icon.style.transform).toBe('scale(1.18)');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(icon.style.transform).toBe('scale(1)');
      expect(icon).not.toHaveAttribute('data-press-preview');
    } finally {
      vi.useRealTimers();
    }
  });

  it('키보드 Enter도 control 아이콘에 press feedback을 주고 native click을 막지 않는다', async () => {
    vi.useFakeTimers();
    try {
      render(<BottomNav />);
      const search = screen.getByRole('link', { name: '검색' });
      const icon = search.querySelector('svg')!;
      const keyDown = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });

      search.dispatchEvent(keyDown);

      expect(keyDown.defaultPrevented).toBe(false);
      expect(icon.style.transform).toBe('scale(1.18)');
      expect(icon).toHaveAttribute('data-press-preview', 'true');
      let wasAlreadyPrevented = false;
      const clickObserver = vi.fn((event: MouseEvent) => {
        wasAlreadyPrevented = event.defaultPrevented;
        event.preventDefault();
      });
      search.addEventListener('click', clickObserver, { once: true });
      fireEvent.click(search);
      expect(clickObserver).toHaveBeenCalledTimes(1);
      expect(wasAlreadyPrevented).toBe(false);
      fireEvent.keyUp(search, { key: 'Enter' });
      expect(icon).toHaveAttribute('data-press-preview', 'true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(icon).not.toHaveAttribute('data-press-preview');
    } finally {
      vi.useRealTimers();
    }
  });

  it('threshold 미만 pointer 이동은 한 번의 frame으로 반사 위치만 갱신한다', async () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const home = screen.getByRole('link', { name: '홈' });
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(lens, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(4, 8, 64, 48),
    );
    const pointer = (
      target: EventTarget,
      type: string,
      x: number,
      y: number,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries({
        pointerId: 31,
        isPrimary: true,
        button: 0,
        clientX: x,
        clientY: y,
      })) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
      return event;
    };

    act(() => pointer(home, 'pointerdown', 20, 30));
    const initialX = surface.style.getPropertyValue('--nav-specular-x');
    const initialLensX = lens.style.getPropertyValue('--lens-specular-x');
    let move: Event;
    act(() => {
      move = pointer(window, 'pointermove', 23, 33);
    });
    expect(move!.defaultPrevented).toBe(false);
    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(surface.style.getPropertyValue('--nav-specular-x')).toBe(initialX);

    await act(
      () =>
        new Promise<void>(resolve => {
          window.requestAnimationFrame(() => resolve());
        }),
    );
    expect(surface.style.getPropertyValue('--nav-specular-x')).not.toBe(initialX);
    expect(lens.style.getPropertyValue('--lens-specular-x')).not.toBe(initialLensX);
    expect(routerState.push).not.toHaveBeenCalled();
    act(() => pointer(window, 'pointercancel', 23, 33));
  });

  it('비드래그 press를 네비 바깥에서 놓으면 최소 유지시간 없이 즉시 복원한다', () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const search = screen.getByRole('link', { name: '검색' });
    const icon = search.querySelector('svg')!;
    const surface = screen.getByTestId('bottom-nav-surface');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    const pointer = (target: EventTarget, type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries({
        pointerId: 23,
        isPrimary: true,
        button: 0,
        clientX: x,
        clientY: y,
      })) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
    };

    act(() => pointer(search, 'pointerdown', 256, 32));
    expect(icon.style.transform).toBe('scale(1.18)');
    expect(surface).toHaveAttribute('data-pressed', 'true');

    act(() => pointer(window, 'pointerup', 400, 80));
    expect(icon.style.transform).toBe('scale(1)');
    expect(surface).toHaveAttribute('data-pressed', 'false');
    expect(routerState.push).not.toHaveBeenCalled();
  });

  it('reduced motion 전환은 live drag를 취소하고 늦은 pointerup/click도 라우팅하지 않는다', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    let motionReduced = false;
    const media = {
      get matches() {
        return motionReduced;
      },
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === 'function') {
          listeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === 'function') {
          listeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
    } as unknown as MediaQueryList;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => media,
    });
    const { unmount } = render(<BottomNav />);
    try {
      const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
      const home = screen.getByRole('link', { name: '홈' });
      const feed = screen.getByRole('link', { name: '피드' });
      const search = screen.getByRole('link', { name: '검색' });
      const lens = screen.getByTestId('bottom-nav-selection');
      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, 0, 366, 64),
      );
      const pointer = (
        target: EventTarget,
        type: string,
        pointerId: number,
        x: number,
        y: number,
      ) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        for (const [key, value] of Object.entries({
          pointerId,
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: y,
        })) {
          Object.defineProperty(event, key, { value });
        }
        target.dispatchEvent(event);
        return event;
      };

      pointer(home, 'pointerdown', 24, 36, 32);
      pointer(window, 'pointermove', 24, 110, 32);
      await act(
        () =>
          new Promise<void>(resolve => {
            window.requestAnimationFrame(() => resolve());
          }),
      );
      expect(lens).toHaveAttribute('data-dragging', 'true');
      expect(home.querySelector('svg')).not.toHaveAttribute('data-press-preview');
      expect(feed.querySelector('svg')).toHaveAttribute('data-press-preview', 'true');
      expect(home.querySelector('svg')).toHaveAttribute('data-ink-tone', 'brand');
      expect(feed.querySelector('svg')).not.toHaveAttribute('data-ink-tone', 'brand');
      expect(feed).not.toHaveAttribute('aria-current');

      motionReduced = true;
      act(() => {
        const event = { matches: true } as MediaQueryListEvent;
        listeners.forEach(listener => listener(event));
      });
      expect(lens).toHaveAttribute('data-dragging', 'false');
      expect(lens.style.left).toBe('10%');
      expect(feed.querySelector('svg')).not.toHaveAttribute('data-press-preview');
      expect(home.querySelector('svg')).not.toHaveAttribute('data-press-preview');
      expect(routerState.push).not.toHaveBeenCalled();

      pointer(window, 'pointerup', 24, 110, 32);
      const canceledClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
      });
      Object.defineProperty(canceledClick, 'pointerId', { value: 24 });
      feed.dispatchEvent(canceledClick);
      expect(canceledClick.defaultPrevented).toBe(true);
      expect(routerState.push).not.toHaveBeenCalled();

      pointer(search, 'pointerdown', 25, 256, 32);
      pointer(window, 'pointerup', 25, 256, 32);
      const nextClick = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
      });
      let nextClickWasPrevented = false;
      search.addEventListener(
        'click',
        event => {
          nextClickWasPrevented = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      Object.defineProperty(nextClick, 'pointerId', { value: 25 });
      search.dispatchEvent(nextClick);
      expect(nextClickWasPrevented).toBe(false);
    } finally {
      unmount();
      if (originalDescriptor) {
        Object.defineProperty(window, 'matchMedia', originalDescriptor);
      } else {
        Reflect.deleteProperty(window, 'matchMedia');
      }
    }
  });

  it('선택된 슬롯에서 렌즈 drag는 release 시 한 번만 목적지를 고르고 뒤따르는 native click을 막는다', async () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const activeLink = screen.getByRole('link', { name: '홈' });
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );

    const pointer = (
      target: EventTarget,
      type: string,
      init: Record<string, number | boolean>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries(init)) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
      return event;
    };

    pointer(activeLink, 'pointerdown', {
      pointerId: 11,
      isPrimary: true,
      button: 0,
      clientX: 36,
      clientY: 32,
    });
    pointer(window, 'pointermove', {
      pointerId: 11,
      clientX: 110,
      clientY: 32,
    });
    await act(
      () =>
        new Promise<void>(resolve => {
          window.requestAnimationFrame(() => resolve());
        }),
    );

    expect(lens).toHaveAttribute('data-dragging', 'true');
    expect(Number.parseFloat(lens.style.left)).toBeGreaterThan(25);
    expect(Number.parseFloat(lens.style.left)).toBeLessThan(35);
    expect(Number.parseFloat(lens.style.getPropertyValue('--lens-scale-x'))).toBeGreaterThan(1.18);
    expect(screen.getByRole('link', { name: '피드' }).querySelector('svg')?.style.transform).toBe(
      'scale(1.18)',
    );
    expect(activeLink).toHaveAttribute('aria-current', 'page');

    pointer(window, 'pointerup', {
      pointerId: 11,
      clientX: 110,
      clientY: 32,
    });
    expect(routerState.push).toHaveBeenCalledTimes(1);
    expect(routerState.push).toHaveBeenCalledWith('/feed');
    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(lens.style.left).toBe('30%');

    const syntheticClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    });
    Object.defineProperty(syntheticClick, 'pointerId', { value: 11 });
    activeLink.dispatchEvent(syntheticClick);
    expect(routerState.push).toHaveBeenCalledTimes(1);
  });

  it('Escape cancels a live drag and vertical motion remains available to page scrolling', () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const activeLink = screen.getByRole('link', { name: '홈' });
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    const pointer = (
      target: EventTarget,
      type: string,
      init: Record<string, number | boolean>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries(init)) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
      return event;
    };

    pointer(activeLink, 'pointerdown', {
      pointerId: 12,
      isPrimary: true,
      button: 0,
      clientX: 36,
      clientY: 32,
    });
    pointer(window, 'pointermove', {
      pointerId: 12,
      clientX: 110,
      clientY: 32,
    });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(routerState.push).not.toHaveBeenCalled();
    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(lens.style.left).toBe('10%');

    pointer(activeLink, 'pointerdown', {
      pointerId: 13,
      isPrimary: true,
      button: 0,
      clientX: 36,
      clientY: 32,
    });
    const verticalMove = pointer(window, 'pointermove', {
      pointerId: 13,
      clientX: 38,
      clientY: 52,
    });
    expect(verticalMove.defaultPrevented).toBe(false);
    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(routerState.push).not.toHaveBeenCalled();
  });

  it('fine mouse selected drag moves the lens while cursor hover stays stationary and cancel restores selection', async () => {
    cursorRefractionMock.enabled = true;
    const media = installMediaQueries();
    const { unmount } = render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const home = screen.getByRole('link', { name: '홈' });
    const homeIcon = home.querySelector('svg')!;
    const feed = screen.getByRole('link', { name: '피드' });
    const surface = screen.getByTestId('bottom-nav-surface');
    const lens = screen.getByTestId('bottom-nav-selection');
    const lensVisual = lens.querySelector('.bottom-nav-lens-visual') as HTMLElement;
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    vi.spyOn(homeIcon, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(24, 20, 24, 24),
    );
    vi.spyOn(lensVisual, 'getBoundingClientRect').mockImplementation(() => {
      const left = Number.parseFloat(lens.style.left || '10');
      const top = Number.parseFloat(lens.style.top || '50');
      return new DOMRect((left / 100) * 366 - 32, (top / 100) * 64 - 24, 64, 48);
    });
    const restoreHitTest = installElementFromPoint(() => homeIcon);
    const pointer = (
      target: EventTarget,
      type: string,
      init: Record<string, number | boolean | string>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries(init)) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
      return event;
    };

    try {
      pointer(window, 'pointermove', {
        pointerId: 71,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 36,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav).toHaveAttribute('data-bottom-nav-cursor-mode', 'true');
      expect(Number.parseFloat(lens.style.left)).toBeCloseTo((36 / 366) * 100, 5);

      pointer(home, 'pointerdown', {
        pointerId: 71,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        clientX: 36,
        clientY: 32,
      });
      pointer(window, 'pointermove', {
        pointerId: 71,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 110,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(lens.style.left).toMatch(/^30\./);
      expect(lens).toHaveAttribute('data-dragging', 'false');
      const dragLensRect = lensVisual.getBoundingClientRect();
      const dragPosition = cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0];
      expect(dragPosition?.x).toBeCloseTo(
        dragLensRect.left + dragLensRect.width / 2,
      );
      expect(dragPosition?.y).toBeCloseTo(
        dragLensRect.top + dragLensRect.height / 2,
      );
      expect(dragPosition?.lensWidth).toBeCloseTo(dragLensRect.width);
      expect(dragPosition?.lensHeight).toBeCloseTo(dragLensRect.height);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(lens.style.left).toBe('10%');
      const restoredLensRect = lensVisual.getBoundingClientRect();
      expect(restoredLensRect.left).toBeCloseTo(4.6);
      expect(restoredLensRect.top).toBe(8);
      expect(restoredLensRect.width).toBe(64);
      expect(restoredLensRect.height).toBe(48);
      expect(cursorRefractionMock.reset).toHaveBeenCalled();
      expect(routerState.push).not.toHaveBeenCalled();
      expect(nav).not.toHaveAttribute('data-bottom-nav-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');
      expect(nav.style.filter).toBe('');
      const callsAtCancel = cursorRefractionMock.setPosition.mock.calls.length;
      pointer(window, 'pointerup', {
        pointerId: 71,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 110,
        clientY: 32,
      });
      pointer(feed, 'pointerover', {
        pointerId: 71,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 110,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());

      expect(cursorRefractionMock.setPosition).toHaveBeenCalledTimes(callsAtCancel);
      expect(nav).not.toHaveAttribute('data-bottom-nav-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-mode');
      expect(surface).not.toHaveAttribute('data-cursor-reflection');
      expect(nav.style.filter).toBe('');
      expect(lens.style.left).toBe('10%');
      expect(lens).toHaveAttribute('data-cursor-hover', 'false');

      pointer(window, 'pointermove', {
        pointerId: 71,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 36,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(nav).toHaveAttribute('data-bottom-nav-cursor-mode', 'true');
      expect(nav.style.filter).toBe('url("#test-bottom-nav-cursor-refraction")');
      expect(cursorRefractionMock.setPosition.mock.calls.at(-1)?.[0].strength).toBeGreaterThan(0);

      pointer(home, 'pointerdown', {
        pointerId: 72,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        clientX: 36,
        clientY: 32,
      });
      pointer(window, 'pointermove', {
        pointerId: 72,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 110,
        clientY: 32,
      });
      await act(async () => nextAnimationFrame());
      expect(lens.style.left).toMatch(/^30\./);
      pointer(window, 'pointerup', {
        pointerId: 72,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 110,
        clientY: 32,
      });

      expect(routerState.push).toHaveBeenCalledWith('/feed');
      expect(lens.style.left).toBe('30%');
    } finally {
      unmount();
      restoreHitTest();
      media.restore();
    }
  });

  it('취소 후 같은 pointerId를 재사용하는 새 탭은 stale click-suppression에 막히지 않는다', () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const home = screen.getByRole('link', { name: '홈' });
    const search = screen.getByRole('link', { name: '검색' });
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    const pointer = (
      target: EventTarget,
      type: string,
      init: Record<string, number | boolean>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries(init)) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
    };

    pointer(home, 'pointerdown', {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 36,
      clientY: 32,
    });
    pointer(window, 'pointermove', {
      pointerId: 1,
      clientX: 110,
      clientY: 32,
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    pointer(window, 'pointerup', {
      pointerId: 1,
      clientX: 200,
      clientY: 690,
    });

    pointer(search, 'pointerdown', {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 256,
      clientY: 32,
    });
    let clickWasAlreadyPrevented = false;
    const targetClickSpy = vi.fn((event: Event) => {
      clickWasAlreadyPrevented = event.defaultPrevented;
      event.preventDefault();
      event.stopImmediatePropagation();
    });
    search.addEventListener('click', targetClickSpy, { once: true });
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    });
    Object.defineProperty(click, 'pointerId', { value: 1 });
    search.dispatchEvent(click);

    expect(targetClickSpy).toHaveBeenCalledTimes(1);
    expect(clickWasAlreadyPrevented).toBe(false);
  });

  it('비활성 슬롯과 Ctrl 클릭은 drag preview를 시작하지 않는다', () => {
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const inactiveLink = screen.getByRole('link', { name: '피드' });
    const activeLink = screen.getByRole('link', { name: '홈' });
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    const pointer = (
      target: EventTarget,
      type: string,
      init: Record<string, number | boolean>,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries(init)) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
      return event;
    };

    pointer(inactiveLink, 'pointerdown', {
      pointerId: 14,
      isPrimary: true,
      button: 0,
      clientX: 110,
      clientY: 32,
    });
    pointer(window, 'pointermove', {
      pointerId: 14,
      clientX: 256,
      clientY: 32,
    });
    pointer(window, 'pointerup', {
      pointerId: 14,
      clientX: 256,
      clientY: 32,
    });

    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(lens.style.left).toBe('10%');
    expect(routerState.push).not.toHaveBeenCalled();

    pointer(activeLink, 'pointerdown', {
      pointerId: 15,
      isPrimary: true,
      button: 0,
      ctrlKey: true,
      clientX: 36,
      clientY: 32,
    });
    pointer(window, 'pointermove', {
      pointerId: 15,
      clientX: 110,
      clientY: 32,
    });
    expect(lens).toHaveAttribute('data-dragging', 'false');
    expect(routerState.push).not.toHaveBeenCalled();
  });

  it('더보기 active 슬롯에서 같은 슬롯에 drop하면 기존 메뉴 callback만 한 번 실행한다', async () => {
    pathnameState.value = '/settings';
    const pushStateSpy = vi.spyOn(window.history, 'pushState');
    render(<BottomNav />);
    const nav = screen.getByRole('navigation', { name: '모바일 하단 네비게이션' });
    const more = screen.getByRole('button', { name: '더보기' });
    const lens = screen.getByTestId('bottom-nav-selection');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 366, 64),
    );
    const pointer = (target: EventTarget, type: string, x: number, id: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      for (const [key, value] of Object.entries({
        pointerId: id,
        isPrimary: true,
        button: 0,
        clientX: x,
        clientY: 32,
      })) {
        Object.defineProperty(event, key, { value });
      }
      target.dispatchEvent(event);
    };

    pointer(more, 'pointerdown', 329, 16);
    pointer(window, 'pointermove', 318, 16);
    pointer(window, 'pointerup', 329, 16);

    await waitFor(() => expect(more).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(pushStateSpy).toHaveBeenCalledTimes(1));
    const syntheticClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    });
    Object.defineProperty(syntheticClick, 'pointerId', { value: 16 });
    more.dispatchEvent(syntheticClick);
    expect(pushStateSpy).toHaveBeenCalledTimes(1);
    expect(routerState.push).not.toHaveBeenCalled();
    expect(lens).toHaveAttribute('data-active-index', '4');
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
      const selection = screen.getByTestId('bottom-nav-selection');
      expect(selection).not.toHaveAttribute('data-active-index');
      expect(selection).toHaveAttribute('data-idle-hidden', 'true');
      expect(selection).toHaveAttribute('aria-hidden', 'true');
      expect(getComputedStyle(selection).opacity).toBe('0');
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
