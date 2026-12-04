import { useEffect, useRef, useState } from 'react';

interface BottomNavSurfaceProps {
  testIdPrefix: 'bottom-nav' | 'guest-bottom-nav';
  itemCount: number;
  activeIndex: number | null;
  isActionPressed: boolean;
}

export const useBottomNavActionPress = () => {
  const [isActionPressed, setIsActionPressed] = useState(false);
  const pointerDownRef = useRef(false);
  const pressedKeysRef = useRef(new Set<string>());
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const clearReleaseTimer = () => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = undefined;
    }
  };

  const beginPress = () => {
    clearReleaseTimer();
    setIsActionPressed(true);
  };

  const scheduleRelease = () => {
    clearReleaseTimer();
    releaseTimerRef.current = setTimeout(() => {
      releaseTimerRef.current = undefined;
      setIsActionPressed(false);
    }, 180);
  };

  const cancelPress = () => {
    pointerDownRef.current = false;
    pressedKeysRef.current.clear();
    clearReleaseTimer();
    setIsActionPressed(false);
  };

  useEffect(
    () => () => {
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    },
    [],
  );

  return {
    isActionPressed,
    actionPressHandlers: {
      onPointerDown: () => {
        pointerDownRef.current = true;
        beginPress();
      },
      onPointerUp: () => {
        if (!pointerDownRef.current) return;
        pointerDownRef.current = false;
        scheduleRelease();
      },
      onPointerCancel: cancelPress,
      onPointerLeave: () => {
        if (pointerDownRef.current) cancelPress();
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat) return;
        pressedKeysRef.current.add(event.key);
        beginPress();
      },
      onKeyUp: (event: React.KeyboardEvent<HTMLElement>) => {
        if (!pressedKeysRef.current.delete(event.key)) return;
        scheduleRelease();
      },
      onBlur: () => {
        const wasPressed =
          pointerDownRef.current || pressedKeysRef.current.size > 0 || isActionPressed;
        pointerDownRef.current = false;
        pressedKeysRef.current.clear();
        if (wasPressed) scheduleRelease();
      },
    },
  };
};

type Rgba = [number, number, number, number];
export type BottomNavInkTone = 'dark' | 'light';

const parseRgbColor = (color: string): Rgba | null => {
  if (color === 'transparent') return [0, 0, 0, 0];
  const match = color.match(/rgba?\(([^)]+)\)/i);
  if (!match) return null;
  const parts = match[1].replace('/', ' ').trim().split(/[\s,]+/);
  if (parts.length < 3) return null;

  const channel = (value: string) => {
    const parsed = Number.parseFloat(value);
    return Math.max(0, Math.min(255, value.endsWith('%') ? parsed * 2.55 : parsed));
  };
  const alphaValue = parts[3] ?? '1';
  const alpha = alphaValue.endsWith('%')
    ? Number.parseFloat(alphaValue) / 100
    : Number.parseFloat(alphaValue);

  return [
    channel(parts[0]),
    channel(parts[1]),
    channel(parts[2]),
    Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1)),
  ];
};

let colorCanvas: HTMLCanvasElement | null = null;
let colorContext: CanvasRenderingContext2D | null = null;
const normalizedColorCache = new Map<string, Rgba | null>();
const cacheNormalizedColor = (key: string, value: Rgba | null) => {
  if (normalizedColorCache.size >= 64) {
    normalizedColorCache.clear();
  }
  normalizedColorCache.set(key, value);
};

const parseColor = (color: string): Rgba | null => {
  const rgbColor = parseRgbColor(color);
  if (rgbColor) return rgbColor;
  if (normalizedColorCache.has(color)) {
    return normalizedColorCache.get(color) ?? null;
  }
  if (typeof document === 'undefined') return null;

  if (!colorCanvas) {
    colorCanvas = document.createElement('canvas');
    colorCanvas.width = 1;
    colorCanvas.height = 1;
    colorContext = colorCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!colorContext) return null;

  try {
    colorContext.clearRect(0, 0, 1, 1);
    colorContext.fillStyle = 'rgba(1, 2, 3, 1)';
    const sentinelColor = colorContext.fillStyle;
    colorContext.fillStyle = color;
    if (colorContext.fillStyle === sentinelColor) {
      cacheNormalizedColor(color, null);
      return null;
    }
    colorContext.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = colorContext
      .getImageData(0, 0, 1, 1)
      .data;
    const normalized: Rgba = [red, green, blue, alpha / 255];
    cacheNormalizedColor(color, normalized);
    return normalized;
  } catch {
    cacheNormalizedColor(color, null);
    return null;
  }
};

const relativeLuminance = (color: Rgba) => {
  const linearize = (channel: number) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  };

  return (
    0.2126 * linearize(color[0]) +
    0.7152 * linearize(color[1]) +
    0.0722 * linearize(color[2])
  );
};

const composite = (foreground: Rgba, background: Rgba): Rgba => {
  const alpha = foreground[3] + background[3] * (1 - foreground[3]);
  if (alpha === 0) return [0, 0, 0, 0];

  return [
    (foreground[0] * foreground[3] +
      background[0] * background[3] * (1 - foreground[3])) /
      alpha,
    (foreground[1] * foreground[3] +
      background[1] * background[3] * (1 - foreground[3])) /
      alpha,
    (foreground[2] * foreground[3] +
      background[2] * background[3] * (1 - foreground[3])) /
      alpha,
    alpha,
  ];
};

export const getBottomNavInkToneFromRgb = (
  red: number,
  green: number,
  blue: number,
): BottomNavInkTone =>
  relativeLuminance([red, green, blue, 1]) > 0.18 ? 'dark' : 'light';

export const getBottomNavIconClassName = (
  active: boolean,
  tone: BottomNavInkTone,
) =>
  `h-6 w-6 ${
    active
      ? 'text-orange-500 dark:text-orange-400'
      : tone === 'dark'
        ? 'text-neutral-950'
        : 'text-neutral-50'
  }`;

let pixelCanvas: HTMLCanvasElement | null = null;
let pixelContext: CanvasRenderingContext2D | null = null;

const sampleImagePixel = (
  image: HTMLImageElement,
  x: number,
  y: number,
): Rgba | null => {
  if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0) {
    return null;
  }

  const rect = image.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
    return null;
  }

  const style = getComputedStyle(image);
  const fit = style.objectFit;
  const naturalWidth = image.naturalWidth;
  const naturalHeight = image.naturalHeight;
  let sourceX = ((x - rect.left) / rect.width) * naturalWidth;
  let sourceY = ((y - rect.top) / rect.height) * naturalHeight;

  if (fit === 'cover' || fit === 'contain') {
    const scale =
      fit === 'cover'
        ? Math.max(rect.width / naturalWidth, rect.height / naturalHeight)
        : Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
    const displayedWidth = naturalWidth * scale;
    const displayedHeight = naturalHeight * scale;
    const [positionX = '50%', positionY = '50%'] = style.objectPosition.split(' ');
    const percent = (value: string) =>
      value.endsWith('%') ? Number.parseFloat(value) / 100 : 0.5;
    const offsetX = (rect.width - displayedWidth) * percent(positionX);
    const offsetY = (rect.height - displayedHeight) * percent(positionY);
    const localX = x - rect.left;
    const localY = y - rect.top;

    if (
      fit === 'contain' &&
      (localX < offsetX || localY < offsetY ||
        localX > offsetX + displayedWidth ||
        localY > offsetY + displayedHeight)
    ) {
      return null;
    }

    sourceX = (localX - offsetX) / scale;
    sourceY = (localY - offsetY) / scale;
  }

  if (!pixelCanvas) {
    pixelCanvas = document.createElement('canvas');
    pixelCanvas.width = 1;
    pixelCanvas.height = 1;
    pixelContext = pixelCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!pixelContext) {
    return null;
  }

  try {
    pixelContext.clearRect(0, 0, 1, 1);
    pixelContext.drawImage(
      image,
      Math.max(0, Math.min(naturalWidth - 1, sourceX)),
      Math.max(0, Math.min(naturalHeight - 1, sourceY)),
      1,
      1,
      0,
      0,
      1,
      1,
    );
    const [red, green, blue, alpha] = pixelContext.getImageData(0, 0, 1, 1).data;
    const opacity = Number.parseFloat(style.opacity);
    return [red, green, blue, (alpha / 255) * (Number.isFinite(opacity) ? opacity : 1)];
  } catch {
    // Cross-origin images without CORS access fall back to their surrounding surface.
    pixelCanvas = document.createElement('canvas');
    pixelCanvas.width = 1;
    pixelCanvas.height = 1;
    pixelContext = pixelCanvas.getContext('2d', { willReadFrequently: true });
    return null;
  }
};

const getFallbackTone = (): BottomNavInkTone => {
  if (typeof document === 'undefined') {
    return 'dark';
  }

  return document.documentElement.classList.contains('dark') ? 'light' : 'dark';
};

const sampleBackgroundTone = (
  x: number,
  y: number,
  nav: HTMLElement,
): BottomNavInkTone => {
  const footer = nav.closest('footer');
  const stack = document
    .elementsFromPoint(x, y)
    .filter(element => !footer?.contains(element));
  const layers: Rgba[] = [];
  const visited = new Set<Element>();

  const collectElementLayer = (element: Element) => {
    if (visited.has(element)) return;
    visited.add(element);

    if (element instanceof HTMLImageElement) {
      const imagePixel = sampleImagePixel(element, x, y);
      if (imagePixel?.[3]) layers.push(imagePixel);
    }

    const background = parseColor(getComputedStyle(element).backgroundColor);
    if (background?.[3]) layers.push(background);
  };

  for (const element of stack) {
    collectElementLayer(element);
  }
  collectElementLayer(document.body);
  collectElementLayer(document.documentElement);

  const rootColor = parseColor(
    getComputedStyle(document.documentElement).backgroundColor,
  );
  let color: Rgba =
    rootColor?.[3] === 1
      ? rootColor
      : getFallbackTone() === 'light'
        ? [10, 10, 10, 1]
        : [250, 250, 250, 1];

  for (let index = layers.length - 1; index >= 0; index -= 1) {
    color = composite(layers[index], color);
  }

  return getBottomNavInkToneFromRgb(color[0], color[1], color[2]);
};

export const useAdaptiveBottomNavInk = <T extends HTMLElement>(
  itemCount: number,
  pathKey: string,
) => {
  const navRef = useRef<T>(null);
  const [tones, setTones] = useState<BottomNavInkTone[]>(() =>
    Array.from({ length: itemCount }, () => getFallbackTone()),
  );

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) {
      return;
    }

    let lastSampleAt = 0;
    let scheduledSample: ReturnType<typeof setTimeout> | undefined;
    let sampleFrame: number | undefined;

    const sample = () => {
      const icons = Array.from(nav.querySelectorAll('svg'));
      const nextTones = icons.map(icon => {
        const rect = icon.getBoundingClientRect();
        return rect.width && rect.height
          ? sampleBackgroundTone(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
              nav,
            )
          : getFallbackTone();
      });

      setTones(previous =>
        previous.length === nextTones.length &&
        previous.every((tone, index) => tone === nextTones[index])
          ? previous
          : nextTones,
      );
    };

    const scheduleSample = () => {
      const queueSample = () => {
        if (typeof window.requestAnimationFrame !== 'function') {
          sample();
          return;
        }
        if (sampleFrame !== undefined) {
          return;
        }

        sampleFrame = window.requestAnimationFrame(() => {
          sampleFrame = undefined;
          sample();
        });
      };
      const elapsed = Date.now() - lastSampleAt;
      if (elapsed >= 120) {
        lastSampleAt = Date.now();
        queueSample();
        return;
      }

      if (scheduledSample) {
        clearTimeout(scheduledSample);
      }
      scheduledSample = setTimeout(() => {
        lastSampleAt = Date.now();
        queueSample();
      }, 120 - elapsed);
    };

    sample();
    document.addEventListener('scroll', scheduleSample, true);
    document.addEventListener('load', scheduleSample, true);
    window.addEventListener('resize', scheduleSample);
    const main = document.querySelector('main') ?? document.body;
    const mutationObserver = new MutationObserver(scheduleSample);
    mutationObserver.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'src', 'srcset', 'style'],
    });
    mutationObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(scheduleSample);
    resizeObserver?.observe(main);

    return () => {
      document.removeEventListener('scroll', scheduleSample, true);
      document.removeEventListener('load', scheduleSample, true);
      window.removeEventListener('resize', scheduleSample);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      if (
        sampleFrame !== undefined &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(sampleFrame);
      }
      if (scheduledSample) {
        clearTimeout(scheduledSample);
      }
    };
  }, [itemCount, pathKey]);

  return { navRef, tones };
};

const BottomNavSurface = ({
  testIdPrefix,
  itemCount,
  activeIndex,
  isActionPressed,
}: BottomNavSurfaceProps) => (
  <>
    <style jsx global>{`
      .bottom-nav-action-surface {
        transform: scale(1);
        transition: transform 110ms cubic-bezier(0.2, 0, 0.2, 1);
      }
      .bottom-nav-action-surface[data-action-pressed='true'] {
        transform: scale(1.02, 1.055);
      }
      @keyframes bottom-nav-lens-travel {
        0%,
        100% {
          transform: scale(1);
        }
        50% {
          transform: scale(0.3);
        }
      }
      .bottom-nav-lens-travel {
        animation: bottom-nav-lens-travel 300ms cubic-bezier(0.2, 0, 0.2, 1);
      }
      @media (prefers-reduced-motion: reduce) {
        .bottom-nav-action-surface {
          transition: none;
        }
        .bottom-nav-action-surface[data-action-pressed='true'] {
          transform: none;
          border-color: rgba(15, 23, 42, 0.2);
          background-color: rgba(255, 255, 255, 0.045);
        }
        .dark .bottom-nav-action-surface[data-action-pressed='true'] {
          border-color: rgba(255, 255, 255, 0.24);
          background-color: rgba(255, 255, 255, 0.055);
        }
        .bottom-nav-lens-travel {
          animation: none;
        }
      }
    `}</style>
    <div
      data-testid={`${testIdPrefix}-surface`}
      data-action-pressed={isActionPressed}
      aria-hidden="true"
      className="bottom-nav-action-surface pointer-events-none absolute inset-0 overflow-hidden rounded-full border border-black/[0.08] bg-white/[0.025] shadow-[0_3px_14px_rgba(15,23,42,0.1),inset_0_1px_0_rgba(255,255,255,0.2)] backdrop-blur-[3px] dark:border-white/[0.12] dark:bg-white/[0.025] dark:shadow-[0_3px_14px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.09)]"
    >
      {activeIndex !== null && (
        <span
          data-testid={`${testIdPrefix}-selection`}
          data-active-index={activeIndex}
          className="absolute top-1/2 h-12 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[left] duration-[300ms] [transition-timing-function:cubic-bezier(.2,0,.2,1)] motion-reduce:transition-none"
          style={{
            left: `${((activeIndex + 0.5) / itemCount) * 100}%`,
            width: `calc(${100 / itemCount}% - 8px)`,
            maxWidth: '64px',
          }}
        >
          <span
            key={activeIndex}
            className="bottom-nav-lens-travel block h-full w-full rounded-full border border-black/[0.035] bg-black/[0.045] shadow-[inset_0_1px_1px_rgba(255,255,255,0.18)] dark:border-white/[0.045] dark:bg-white/[0.065] dark:shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]"
          />
        </span>
      )}
    </div>
  </>
);

export default BottomNavSurface;
