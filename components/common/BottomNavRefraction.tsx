'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

const REST_SCALE = 7;
const MAX_SCALE = 18;
const FILTER_EXPANSION = 0.12;
const MAP_CHANNEL_AMPLITUDE = 0.85;

export interface BottomNavRefractionOptions {
  width: number;
  height: number;
  disabled?: boolean;
}

export interface BottomNavRefractionController {
  enabled: boolean;
  filterId: string;
  defs: ReactNode;
  setStrength: (strength: number) => void;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

const safeMapDimension = (value: number) =>
  Number.isFinite(value) ? Math.max(1, Math.round(value)) : 1;

const normalizedCoordinate = (index: number, size: number) => {
  if (size <= 1) return 0;
  const value = (index / (size - 1)) * 2 - 1;
  return Math.abs(value) < 0.025 ? 0 : value;
};

const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Builds a neutral-centered, symmetric displacement field for the selection lens.
 * The center stays neutral while the channel offsets increase smoothly toward
 * the rounded edge. No page pixels or user content are read to make this map.
 */
export const createBottomNavDisplacementPixels = (
  inputWidth: number,
  inputHeight: number,
) => {
  const width = safeMapDimension(inputWidth);
  const height = safeMapDimension(inputHeight);
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    const normalizedY = normalizedCoordinate(y, height);

    for (let x = 0; x < width; x += 1) {
      const normalizedX = normalizedCoordinate(x, width);
      const radius = Math.min(
        1,
        Math.hypot(normalizedX, normalizedY) / Math.SQRT2,
      );
      const edge = smoothstep(0.14, 0.82, radius);
      const fieldOffsetX = normalizedX * edge * MAP_CHANNEL_AMPLITUDE;
      const fieldOffsetY = normalizedY * edge * MAP_CHANNEL_AMPLITUDE;
      const pixelIndex = (y * width + x) * 4;

      pixels[pixelIndex] = Math.round(128 + fieldOffsetX * 90);
      pixels[pixelIndex + 1] = Math.round(128 + fieldOffsetY * 90);
      pixels[pixelIndex + 2] = 128;
      pixels[pixelIndex + 3] = 255;
    }
  }

  return { width, height, pixels };
};

const createDisplacementMapDataUrl = (width: number, height: number) => {
  if (typeof document === 'undefined') return null;

  try {
    const map = createBottomNavDisplacementPixels(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = map.width;
    canvas.height = map.height;
    const context = canvas.getContext('2d', { willReadFrequently: false });
    if (!context) return null;

    const imageData = context.createImageData(map.width, map.height);
    imageData.data.set(map.pixels);
    context.putImageData(imageData, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
};

type ChromiumNavigator = Navigator & {
  userAgentData?: { brands: Array<{ brand: string; version: string }> };
};

const supportsMeasuredChromiumBackdropFilters = (filterId: string) => {
  if (typeof navigator === 'undefined' || typeof CSS === 'undefined') return false;

  const userAgent = navigator.userAgent;
  const unsupportedProducts = /(?:Edg|OPR|SamsungBrowser|YaBrowser|Vivaldi)\//i;
  if (unsupportedProducts.test(userAgent) || 'brave' in navigator) return false;

  const brands = (navigator as ChromiumNavigator).userAgentData?.brands ?? [];
  const hasKnownBrand = brands.some(
    ({ brand }) => brand === 'Google Chrome' || brand === 'Chromium',
  );
  const hasChromiumUserAgent = /(?:Chrome|Chromium|HeadlessChrome)\//i.test(userAgent);
  if (!hasKnownBrand && !hasChromiumUserAgent) return false;

  return CSS.supports('backdrop-filter', `url(#${filterId})`);
};

const createFilterId = (reactId: string) =>
  `bottom-nav-refraction-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

/**
 * Owns the SVG filter definitions and small pointer-driven displacement-scale
 * control for a BottomNav lens. Place the consuming optical element as a sibling
 * of any existing backdrop-blur surface so its backdrop stays available.
 */
export const useBottomNavRefraction = ({
  width,
  height,
  disabled = false,
}: BottomNavRefractionOptions): BottomNavRefractionController => {
  const reactId = useId();
  const filterId = createFilterId(reactId);
  const displacementRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const [mapDataUrl, setMapDataUrl] = useState<string | null>(null);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    if (disabled || !supportsMeasuredChromiumBackdropFilters(filterId)) {
      setSupported(false);
      setMapDataUrl(null);
      return;
    }

    const dataUrl = createDisplacementMapDataUrl(width, height);
    setMapDataUrl(dataUrl);
    setSupported(dataUrl !== null);
  }, [disabled, filterId, height, width]);

  const setStrength = useCallback((strength: number) => {
    const normalizedStrength = Number.isFinite(strength)
      ? clamp(strength, 0, 1)
      : 0;
    const scale = REST_SCALE + (MAX_SCALE - REST_SCALE) * normalizedStrength;
    displacementRef.current?.setAttribute('scale', String(scale));
  }, []);

  const defs = useMemo(() => {
    if (!supported || disabled || !mapDataUrl) return null;

    return (
      <svg
        aria-hidden="true"
        focusable="false"
        width="0"
        height="0"
        style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
      >
        <filter
          id={filterId}
          x={`${-FILTER_EXPANSION * 100}%`}
          y={`${-FILTER_EXPANSION * 100}%`}
          width={`${(1 + FILTER_EXPANSION * 2) * 100}%`}
          height={`${(1 + FILTER_EXPANSION * 2) * 100}%`}
          colorInterpolationFilters="sRGB"
        >
          <feImage
            href={mapDataUrl}
            x="0%"
            y="0%"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="bottomNavDisplacementMap"
          />
          <feDisplacementMap
            ref={displacementRef}
            in="SourceGraphic"
            in2="bottomNavDisplacementMap"
            scale={REST_SCALE}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </svg>
    );
  }, [disabled, filterId, mapDataUrl, supported]);

  return {
    enabled: supported && !disabled && mapDataUrl !== null,
    filterId,
    defs,
    setStrength,
  };
};

export default useBottomNavRefraction;
