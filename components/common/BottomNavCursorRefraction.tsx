'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

const CURSOR_RADIUS_X = 40;
const CURSOR_RADIUS_Y = 28;
const CURSOR_ZOOM = 1.25;
const DISPLACEMENT_SCALE = 16;
const MAP_WIDTH = CURSOR_RADIUS_X * 2;
const MAP_HEIGHT = CURSOR_RADIUS_Y * 2;
const FILTER_NEUTRAL_HALF_LSB = 0.5 / 255;

export interface BottomNavCursorRefractionPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  strength?: number;
  lensWidth?: number;
  lensHeight?: number;
}

export interface UseBottomNavCursorRefractionOptions {
  disabled: boolean;
}

export interface BottomNavCursorRefractionController {
  enabled: boolean;
  filterId: string;
  defs: ReactNode;
  setPosition: (position: BottomNavCursorRefractionPosition) => void;
  reset: () => void;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

const smoothFalloff = (radius: number) => {
  if (radius >= 1) return 0;
  return 1 - 3 * radius * radius + 2 * radius * radius * radius;
};

/**
 * Returns the inverse-map offset for a point relative to the cursor focus.
 * A negative x offset for a point to the right of focus makes the sampled
 * source point move toward focus, which produces local magnification.
 */
export const getBottomNavCursorRefractionDisplacement = (
  offsetX: number,
  offsetY: number,
) => {
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
    return { x: 0, y: 0 };
  }

  const radius = Math.hypot(
    offsetX / CURSOR_RADIUS_X,
    offsetY / CURSOR_RADIUS_Y,
  );
  const falloff = smoothFalloff(radius);
  if (falloff === 0 || radius === 0) return { x: 0, y: 0 };

  const strength = 1 - 1 / CURSOR_ZOOM;
  return {
    x: offsetX === 0 ? 0 : -offsetX * strength * falloff,
    y: offsetY === 0 ? 0 : -offsetY * strength * falloff,
  };
};

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < table.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

const writeUint32 = (target: Uint8Array, offset: number, value: number) => {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
};

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const adler32 = (bytes: Uint8Array) => {
  let first = 1;
  let second = 0;
  for (const byte of bytes) {
    first = (first + byte) % 65521;
    second = (second + first) % 65521;
  }
  return ((second << 16) | first) >>> 0;
};

const encodeStoredZlib = (bytes: Uint8Array) => {
  const blockCount = Math.ceil(bytes.length / 0xffff);
  const output = new Uint8Array(2 + bytes.length + blockCount * 5 + 4);
  output[0] = 0x78;
  output[1] = 0x01;

  let inputOffset = 0;
  let outputOffset = 2;
  for (let block = 0; block < blockCount; block += 1) {
    const length = Math.min(0xffff, bytes.length - inputOffset);
    output[outputOffset] = block === blockCount - 1 ? 1 : 0;
    output[outputOffset + 1] = length & 0xff;
    output[outputOffset + 2] = (length >>> 8) & 0xff;
    output[outputOffset + 3] = (~length) & 0xff;
    output[outputOffset + 4] = ((~length) >>> 8) & 0xff;
    output.set(bytes.subarray(inputOffset, inputOffset + length), outputOffset + 5);
    inputOffset += length;
    outputOffset += length + 5;
  }

  writeUint32(output, outputOffset, adler32(bytes));
  return output;
};

const pngChunk = (type: string, payload: Uint8Array) => {
  const chunk = new Uint8Array(12 + payload.length);
  writeUint32(chunk, 0, payload.length);
  for (let index = 0; index < type.length; index += 1) {
    chunk[4 + index] = type.charCodeAt(index);
  }
  chunk.set(payload, 8);
  writeUint32(chunk, 8 + payload.length, crc32(chunk.subarray(4, 8 + payload.length)));
  return chunk;
};

const concatenate = (parts: Uint8Array[]) => {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
};

const encodeBase64 = (bytes: Uint8Array) => {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let encoded = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const packed = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    encoded += alphabet[(packed >>> 18) & 0x3f];
    encoded += alphabet[(packed >>> 12) & 0x3f];
    encoded += second === undefined ? '=' : alphabet[(packed >>> 6) & 0x3f];
    encoded += third === undefined ? '=' : alphabet[packed & 0x3f];
  }

  return encoded;
};

const createPngDataUrl = (pixels: Uint8Array) => {
  const rowLength = MAP_WIDTH * 4 + 1;
  const scanlines = new Uint8Array(rowLength * MAP_HEIGHT);
  for (let row = 0; row < MAP_HEIGHT; row += 1) {
    const targetOffset = row * rowLength;
    scanlines[targetOffset] = 0;
    scanlines.set(
      pixels.subarray(row * MAP_WIDTH * 4, (row + 1) * MAP_WIDTH * 4),
      targetOffset + 1,
    );
  }

  const header = new Uint8Array(13);
  writeUint32(header, 0, MAP_WIDTH);
  writeUint32(header, 4, MAP_HEIGHT);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const png = concatenate([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', encodeStoredZlib(scanlines)),
    pngChunk('IEND', new Uint8Array()),
  ]);
  return 'data:image/png;base64,' + encodeBase64(png);
};

const createDisplacementMapData = () => {
  const pixels = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  for (let y = 0; y < MAP_HEIGHT; y += 1) {
    for (let x = 0; x < MAP_WIDTH; x += 1) {
      const offsetX = x + 0.5 - CURSOR_RADIUS_X;
      const offsetY = y + 0.5 - CURSOR_RADIUS_Y;
      const displacement = getBottomNavCursorRefractionDisplacement(
        offsetX,
        offsetY,
      );
      const index = (y * MAP_WIDTH + x) * 4;

      // 128 is corrected by half an 8-bit sRGB step in the filter so that
      // the neutral displacement value is exactly 0.5.
      pixels[index] = clamp(
        Math.round(128 + (displacement.x / DISPLACEMENT_SCALE) * 255),
        0,
        255,
      );
      pixels[index + 1] = clamp(
        Math.round(128 + (displacement.y / DISPLACEMENT_SCALE) * 255),
        0,
        255,
      );
      pixels[index + 2] = 128;
      pixels[index + 3] = 255;
    }
  }
  return pixels;
};

const createCursorMaskData = () => {
  const pixels = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  for (let y = 0; y < MAP_HEIGHT; y += 1) {
    for (let x = 0; x < MAP_WIDTH; x += 1) {
      const offsetX = x + 0.5 - CURSOR_RADIUS_X;
      const offsetY = y + 0.5 - CURSOR_RADIUS_Y;
      const radius = Math.hypot(
        offsetX / CURSOR_RADIUS_X,
        offsetY / CURSOR_RADIUS_Y,
      );
      const coverage = clamp(
        (1 - radius) * Math.min(CURSOR_RADIUS_X, CURSOR_RADIUS_Y) + 0.5,
        0,
        1,
      );
      const index = (y * MAP_WIDTH + x) * 4;
      pixels[index] = 255;
      pixels[index + 1] = 255;
      pixels[index + 2] = 255;
      pixels[index + 3] = Math.round(coverage * 255);
    }
  }
  return pixels;
};

// Generated once in memory; pointer movement only changes the SVG image origin.
const DISPLACEMENT_MAP_HREF = createPngDataUrl(createDisplacementMapData());
const CURSOR_MASK_HREF = createPngDataUrl(createCursorMaskData());

type NavigatorWithBrands = Navigator & {
  userAgentData?: { brands: Array<{ brand: string; version: string }> };
};

const supportsMeasuredChromiumBackdropFilters = (filterId: string) => {
  if (typeof navigator === 'undefined' || typeof CSS === 'undefined') {
    return false;
  }

  const userAgent = navigator.userAgent;
  const unsupportedProducts = /(?:Edg|OPR|SamsungBrowser|YaBrowser|Vivaldi)\//i;
  if (unsupportedProducts.test(userAgent) || 'brave' in navigator) return false;

  const brands = (navigator as NavigatorWithBrands).userAgentData?.brands ?? [];
  const hasKnownBrand = brands.some(
    ({ brand }) => brand === 'Google Chrome' || brand === 'Chromium',
  );
  const hasChromiumUserAgent =
    /(?:Chrome|Chromium|HeadlessChrome)\//i.test(userAgent);
  if (!hasKnownBrand && !hasChromiumUserAgent) return false;

  return CSS.supports('backdrop-filter', 'url(#' + filterId + ')');
};

const createFilterId = (reactId: string) =>
  'bottom-nav-cursor-refraction-' +
  reactId.replace(/[^a-zA-Z0-9_-]/g, '');

const setAttribute = (
  element: SVGElement | null,
  name: string,
  value: number,
) => {
  if (element) element.setAttribute(name, String(value));
};

export const useBottomNavCursorRefraction = ({
  disabled,
}: UseBottomNavCursorRefractionOptions): BottomNavCursorRefractionController => {
  const filterId = createFilterId(useId());
  const [supported, setSupported] = useState(false);
  const filterRef = useRef<SVGFilterElement | null>(null);
  const displacementImageRef = useRef<SVGFEImageElement | null>(null);
  const maskImageRef = useRef<SVGFEImageElement | null>(null);
  const redFunctionRef = useRef<SVGFEFuncRElement | null>(null);
  const greenFunctionRef = useRef<SVGFEFuncGElement | null>(null);
  const displacementRef = useRef<SVGFEDisplacementMapElement | null>(null);
  const geometryRef = useRef({ width: 0, height: 0 });
  const enabled = !disabled && supported;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const reset = useCallback(() => {
    const { width } = geometryRef.current;
    const outsideX = width + 1;
    setAttribute(displacementImageRef.current, 'x', outsideX);
    setAttribute(displacementImageRef.current, 'y', 0);
    setAttribute(displacementRef.current, 'scale', 0);
    setAttribute(maskImageRef.current, 'x', outsideX);
    setAttribute(maskImageRef.current, 'y', 0);
  }, []);

  const setPosition = useCallback(
    (position: BottomNavCursorRefractionPosition) => {
      if (!enabledRef.current || !position || typeof position !== 'object') {
        reset();
        return;
      }

      const { x, y, width, height } = position;
      const lensWidth =
        position.lensWidth === undefined ? MAP_WIDTH : position.lensWidth;
      const lensHeight =
        position.lensHeight === undefined ? MAP_HEIGHT : position.lensHeight;
      const requestedStrength =
        position.strength === undefined ? 1 : position.strength;
      if (!Number.isFinite(requestedStrength)) {
        reset();
        return;
      }
      const strength = clamp(requestedStrength, 0, 1);

      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        !Number.isFinite(lensWidth) ||
        !Number.isFinite(lensHeight) ||
        width <= 0 ||
        height <= 0 ||
        lensWidth <= 0 ||
        lensHeight <= 0
      ) {
        reset();
        return;
      }

      geometryRef.current = { width, height };
      setAttribute(filterRef.current, 'x', 0);
      setAttribute(filterRef.current, 'y', 0);
      setAttribute(filterRef.current, 'width', width);
      setAttribute(filterRef.current, 'height', height);

      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < 0 ||
        y < 0 ||
        x > width ||
        y > height
      ) {
        reset();
        return;
      }

      const redSlope = lensWidth / MAP_WIDTH;
      const greenSlope = lensHeight / MAP_HEIGHT;
      const neutralInput = 128 / 255;

      setAttribute(displacementImageRef.current, 'x', x - lensWidth / 2);
      setAttribute(displacementImageRef.current, 'y', y - lensHeight / 2);
      setAttribute(displacementImageRef.current, 'width', lensWidth);
      setAttribute(displacementImageRef.current, 'height', lensHeight);
      setAttribute(maskImageRef.current, 'x', x - lensWidth / 2);
      setAttribute(maskImageRef.current, 'y', y - lensHeight / 2);
      setAttribute(maskImageRef.current, 'width', lensWidth);
      setAttribute(maskImageRef.current, 'height', lensHeight);
      setAttribute(redFunctionRef.current, 'slope', redSlope);
      setAttribute(
        redFunctionRef.current,
        'intercept',
        0.5 - redSlope * neutralInput,
      );
      setAttribute(greenFunctionRef.current, 'slope', greenSlope);
      setAttribute(
        greenFunctionRef.current,
        'intercept',
        0.5 - greenSlope * neutralInput,
      );
      setAttribute(displacementRef.current, 'scale', DISPLACEMENT_SCALE * strength);
    },
    [reset],
  );

  useEffect(() => {
    if (!disabled) {
      setSupported(supportsMeasuredChromiumBackdropFilters(filterId));
    }
  }, [disabled, filterId]);

  const defs = useMemo<ReactNode>(() => {
    if (!enabled) return null;

    return (
      <filter
        ref={filterRef}
        id={filterId}
        x={0}
        y={0}
        width={0}
        height={0}
        filterUnits="userSpaceOnUse"
        primitiveUnits="userSpaceOnUse"
        colorInterpolationFilters="sRGB"
      >
        <feFlood
          floodColor="rgb(50%, 50%, 50%)"
          floodOpacity={1}
          result="neutral-map"
        />
        <feImage
          ref={displacementImageRef}
          href={DISPLACEMENT_MAP_HREF}
          x={MAP_WIDTH}
          y={0}
          width={MAP_WIDTH}
          height={MAP_HEIGHT}
          preserveAspectRatio="none"
          result="raw-vector-map"
        />
        <feComponentTransfer in="raw-vector-map" result="corrected-vector-map">
          <feFuncR
            ref={redFunctionRef}
            type="linear"
            slope={1}
            intercept={-FILTER_NEUTRAL_HALF_LSB}
          />
          <feFuncG
            ref={greenFunctionRef}
            type="linear"
            slope={1}
            intercept={-FILTER_NEUTRAL_HALF_LSB}
          />
        </feComponentTransfer>
        <feMerge result="displacement-map">
          <feMergeNode in="neutral-map" />
          <feMergeNode in="corrected-vector-map" />
        </feMerge>
        <feDisplacementMap
          in="SourceGraphic"
          in2="displacement-map"
          ref={displacementRef}
          scale={0}
          xChannelSelector="R"
          yChannelSelector="G"
          result="warped-source"
        />
        <feImage
          ref={maskImageRef}
          href={CURSOR_MASK_HREF}
          x={MAP_WIDTH}
          y={0}
          width={MAP_WIDTH}
          height={MAP_HEIGHT}
          preserveAspectRatio="none"
          result="cursor-mask"
        />
        <feComposite
          in="warped-source"
          in2="cursor-mask"
          operator="in"
          result="warped-inside"
        />
        <feComposite
          in="SourceGraphic"
          in2="cursor-mask"
          operator="out"
          result="original-outside"
        />
        <feComposite
          in="warped-inside"
          in2="original-outside"
          operator="arithmetic"
          k2={1}
          k3={1}
        />
      </filter>
    );
  }, [enabled, filterId]);

  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  return { enabled, filterId, defs, setPosition, reset };
};
