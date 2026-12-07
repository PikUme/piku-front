import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT,
  getBottomNavCrossOriginPixel,
} from '../bottomNavImageSample';

interface FakeImageRequest {
  crossOrigin: string | null;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  onload: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onabort: ((event: Event) => void) | null;
  finishLoad: () => void;
  finishError: () => void;
}

const requestedImages: FakeImageRequest[] = [];
const imageAssignments: string[] = [];
let sourceSequence = 0;

class FakeImage implements FakeImageRequest {
  private crossOriginValue: string | null = null;
  private sourceValue = '';
  naturalWidth = 320;
  naturalHeight = 160;
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onabort: ((event: Event) => void) | null = null;

  constructor() {
    requestedImages.push(this);
  }

  get crossOrigin() {
    return this.crossOriginValue;
  }

  set crossOrigin(value: string | null) {
    imageAssignments.push(`crossOrigin:${value}`);
    this.crossOriginValue = value;
  }

  get src() {
    return this.sourceValue;
  }

  set src(value: string) {
    imageAssignments.push(`src:${value}`);
    this.sourceValue = value;
  }

  finishLoad() {
    this.onload?.(new Event('load'));
  }

  finishError() {
    this.onerror?.(new Event('error'));
  }
}

const canvasContext = {
  drawImage: vi.fn(),
  getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = x;
        pixels[offset + 1] = y;
        pixels[offset + 2] = 200;
        pixels[offset + 3] = 128;
      }
    }
    return { data: pixels };
  }),
};

beforeEach(() => {
  requestedImages.length = 0;
  imageAssignments.length = 0;
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    canvasContext as unknown as CanvasRenderingContext2D,
  );
  canvasContext.drawImage.mockClear();
  canvasContext.getImageData.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('getBottomNavCrossOriginPixel', () => {
  it('loads an anonymous thumbnail, signals readiness, and samples normalized coordinates', () => {
    const image = createSourceImage();
    const originalSource = image.src;
    const originalCrossOrigin = image.crossOrigin;
    const onReady = vi.fn();
    document.addEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, onReady);

    expect(getBottomNavCrossOriginPixel(image, 1, 1)).toBeNull();
    expect(getBottomNavCrossOriginPixel(image, 0.5, 0.5)).toBeNull();
    expect(requestedImages).toHaveLength(1);
    expect(imageAssignments).toEqual([
      'crossOrigin:anonymous',
      `src:${originalSource}`,
    ]);
    expect(image.src).toBe(originalSource);
    expect(image.crossOrigin).toBe(originalCrossOrigin);

    requestedImages[0].finishLoad();

    expect(canvasContext.getImageData).toHaveBeenCalledWith(0, 0, 64, 32);
    expect(canvasContext.drawImage.mock.calls[0].slice(-2)).toEqual([64, 32]);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady.mock.calls[0][0]).toBeInstanceOf(Event);
    expect(getBottomNavCrossOriginPixel(image, 1, 1)).toEqual([
      63,
      31,
      200,
      128 / 255,
    ]);
    expect(requestedImages).toHaveLength(1);

    document.removeEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, onReady);
  });

  it('coalesces pending requests and remembers a CORS/read failure', () => {
    const image = createSourceImage();
    const onReady = vi.fn();
    document.addEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, onReady);

    expect(getBottomNavCrossOriginPixel(image, 0.5, 0.5)).toBeNull();
    expect(getBottomNavCrossOriginPixel(image, 0.5, 0.5)).toBeNull();
    expect(requestedImages).toHaveLength(1);

    requestedImages[0].finishError();

    expect(getBottomNavCrossOriginPixel(image, 0.5, 0.5)).toBeNull();
    expect(requestedImages).toHaveLength(1);
    expect(onReady).not.toHaveBeenCalled();

    document.removeEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, onReady);
  });

  it('evicts the oldest thumbnail after the bounded cache fills', () => {
    const firstSource = nextSource();
    const firstImage = createSourceImage(firstSource);
    expect(getBottomNavCrossOriginPixel(firstImage, 0, 0)).toBeNull();
    requestedImages[0].finishLoad();

    for (let index = 0; index < 16; index += 1) {
      const image = createSourceImage(nextSource());
      expect(getBottomNavCrossOriginPixel(image, 0, 0)).toBeNull();
      requestedImages[index + 1].finishLoad();
    }

    const evictedImage = createSourceImage(firstSource);
    expect(getBottomNavCrossOriginPixel(evictedImage, 0, 0)).toBeNull();
    expect(requestedImages).toHaveLength(18);

    requestedImages[17].finishLoad();
    expect(getBottomNavCrossOriginPixel(evictedImage, 0, 0)).toEqual([
      0,
      0,
      200,
      128 / 255,
    ]);
  });
});

const createSourceImage = (source = nextSource()) => {
  const image = document.createElement('img');
  image.src = source;
  return image;
};

const nextSource = () =>
  `https://images.example.test/bottom-nav-${++sourceSequence}.jpg`;
