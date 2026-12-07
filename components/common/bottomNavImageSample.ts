export const BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT =
  'bottom-nav-image-sample-ready';

const MAX_THUMBNAIL_EDGE = 64;
const MAX_CACHE_ENTRIES = 16;
const MAX_PENDING_REQUESTS = 8;

type Pixel = [red: number, green: number, blue: number, alpha: number];

interface ImageThumbnail {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

type CacheEntry = { status: 'ready'; thumbnail: ImageThumbnail } | { status: 'failed' };

const thumbnailCache = new Map<string, CacheEntry>();
const pendingSources = new Set<string>();

const getCacheEntry = (source: string) => {
  const entry = thumbnailCache.get(source);
  if (!entry) return undefined;

  thumbnailCache.delete(source);
  thumbnailCache.set(source, entry);
  return entry;
};

const setCacheEntry = (source: string, entry: CacheEntry) => {
  thumbnailCache.delete(source);
  thumbnailCache.set(source, entry);

  while (thumbnailCache.size > MAX_CACHE_ENTRIES) {
    const oldestSource = thumbnailCache.keys().next().value;
    if (oldestSource === undefined) return;
    thumbnailCache.delete(oldestSource);
  }
};

const createThumbnail = (image: HTMLImageElement): ImageThumbnail | null => {
  const naturalWidth = image.naturalWidth;
  const naturalHeight = image.naturalHeight;
  if (naturalWidth <= 0 || naturalHeight <= 0 || typeof document === 'undefined') {
    return null;
  }

  const scale = Math.min(
    1,
    MAX_THUMBNAIL_EDGE / naturalWidth,
    MAX_THUMBNAIL_EDGE / naturalHeight,
  );
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;

    context.drawImage(image, 0, 0, naturalWidth, naturalHeight, 0, 0, width, height);
    const imageData = context.getImageData(0, 0, width, height);
    return {
      width,
      height,
      pixels: new Uint8ClampedArray(imageData.data),
    };
  } catch {
    // A CORS or canvas read failure keeps the existing surrounding-surface fallback.
    return null;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

const getPixel = (
  thumbnail: ImageThumbnail,
  normalizedX: number,
  normalizedY: number,
): Pixel | null => {
  if (!Number.isFinite(normalizedX) || !Number.isFinite(normalizedY)) return null;

  const x = Math.round(Math.max(0, Math.min(1, normalizedX)) * (thumbnail.width - 1));
  const y = Math.round(Math.max(0, Math.min(1, normalizedY)) * (thumbnail.height - 1));
  const offset = (y * thumbnail.width + x) * 4;

  return [
    thumbnail.pixels[offset],
    thumbnail.pixels[offset + 1],
    thumbnail.pixels[offset + 2],
    thumbnail.pixels[offset + 3] / 255,
  ];
};

const emitSampleReady = () => {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new Event(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT));
};

/**
 * Returns a cached pixel when available. Otherwise, starts at most one anonymous
 * CORS request for the displayed image's current source and returns null.
 */
export const getBottomNavCrossOriginPixel = (
  image: HTMLImageElement,
  normalizedX: number,
  normalizedY: number,
): Pixel | null => {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;

  const source = image.currentSrc || image.src;
  if (!source) return null;

  const cached = getCacheEntry(source);
  if (cached) {
    return cached.status === 'ready'
      ? getPixel(cached.thumbnail, normalizedX, normalizedY)
      : null;
  }

  if (pendingSources.has(source) || pendingSources.size >= MAX_PENDING_REQUESTS) {
    return null;
  }

  let sampleImage: HTMLImageElement;
  try {
    sampleImage = new Image();
    sampleImage.crossOrigin = 'anonymous';
  } catch {
    setCacheEntry(source, { status: 'failed' });
    return null;
  }

  const finish = (entry: CacheEntry, emitReady: boolean) => {
    pendingSources.delete(source);
    sampleImage.onload = null;
    sampleImage.onerror = null;
    sampleImage.onabort = null;
    setCacheEntry(source, entry);
    if (emitReady) emitSampleReady();
  };

  sampleImage.onload = () => {
    const thumbnail = createThumbnail(sampleImage);
    finish(
      thumbnail ? { status: 'ready', thumbnail } : { status: 'failed' },
      thumbnail !== null,
    );
  };
  sampleImage.onerror = () => finish({ status: 'failed' }, false);
  sampleImage.onabort = () => finish({ status: 'failed' }, false);

  pendingSources.add(source);
  try {
    // Set the anonymous CORS mode before assigning the source URL.
    sampleImage.src = source;
  } catch {
    finish({ status: 'failed' }, false);
  }

  return null;
};
