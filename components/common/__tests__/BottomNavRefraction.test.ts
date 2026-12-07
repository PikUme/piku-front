import { createElement, Fragment } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBottomNavDisplacementPixels,
  useBottomNavRefraction,
  type BottomNavRefractionController,
} from '../BottomNavRefraction';

const getChannel = (
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  channel: number,
) => pixels[(y * width + x) * 4 + channel];

describe('createBottomNavDisplacementPixels', () => {
  it('keeps the lens center neutral and the displacement field symmetric', () => {
    const { width, pixels } = createBottomNavDisplacementPixels(9, 9);

    expect(getChannel(pixels, width, 4, 4, 0)).toBe(128);
    expect(getChannel(pixels, width, 4, 4, 1)).toBe(128);
    expect(
      Math.abs(
        getChannel(pixels, width, 1, 4, 0) +
          getChannel(pixels, width, 7, 4, 0) -
          256,
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        getChannel(pixels, width, 4, 1, 1) +
          getChannel(pixels, width, 4, 7, 1) -
          256,
      ),
    ).toBeLessThanOrEqual(1);
    expect(getChannel(pixels, width, 0, 4, 0)).not.toBe(128);
    expect(getChannel(pixels, width, 4, 0, 1)).not.toBe(128);
    expect(getChannel(pixels, width, 4, 4, 3)).toBe(255);
  });

  it('normalizes invalid and fractional dimensions to positive integers', () => {
    const result = createBottomNavDisplacementPixels(Number.NaN, 2.6);

    expect(result.width).toBe(1);
    expect(result.height).toBe(3);
    expect(result.pixels).toHaveLength(12);
  });
});

describe('useBottomNavRefraction', () => {
  let originalUserAgentDescriptor: PropertyDescriptor | undefined;
  let originalUserAgentDataDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    probeController = null;
    originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      'userAgent',
    );
    originalUserAgentDataDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      'userAgentData',
    );
  });

  afterEach(() => {
    restoreNavigatorProperty('userAgent', originalUserAgentDescriptor);
    restoreNavigatorProperty('userAgentData', originalUserAgentDataDescriptor);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('skips WebKit even when CSS reports SVG URL support', async () => {
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    );
    setUserAgentData(undefined);
    const supports = vi.fn().mockReturnValue(true);
    vi.stubGlobal('CSS', { supports });
    const documentCreateElement = vi.spyOn(document, 'createElement');

    const { rerender } = render(createElement(RefractionProbe, { disabled: false }));
    await waitFor(() => expect(probeController?.enabled).toBe(false));

    expect(probeController?.defs).toBeNull();
    expect(supports).not.toHaveBeenCalled();
    expect(
      documentCreateElement.mock.calls.some(([tagName]) => tagName === 'canvas'),
    ).toBe(false);

    rerender(createElement(RefractionProbe, { disabled: true }));
    expect(probeController?.enabled).toBe(false);
  });

  it('does not generate a map when Chromium rejects backdrop-filter URL syntax', async () => {
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    );
    setUserAgentData({ brands: [{ brand: 'Google Chrome', version: '126' }] });
    const supports = vi.fn().mockReturnValue(false);
    vi.stubGlobal('CSS', { supports });
    const documentCreateElement = vi.spyOn(document, 'createElement');

    render(createElement(RefractionProbe, { disabled: false }));
    await waitFor(() => expect(probeController?.enabled).toBe(false));

    expect(probeController?.defs).toBeNull();
    expect(supports).toHaveBeenCalledTimes(1);
    expect(
      documentCreateElement.mock.calls.some(([tagName]) => tagName === 'canvas'),
    ).toBe(false);
  });

  it('enables measured Chromium and updates only the filter scale imperatively', async () => {
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    );
    setUserAgentData({ brands: [{ brand: 'Google Chrome', version: '126' }] });
    const supports = vi.fn().mockReturnValue(true);
    vi.stubGlobal('CSS', { supports });

    const canvasContext = {
      createImageData: vi.fn((width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      })),
      putImageData: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(canvasContext);
    const toDataURL = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,procedural-map');

    const { container, rerender } = render(
      createElement(RefractionProbe, { disabled: false }),
    );
    await waitFor(() => expect(probeController?.enabled).toBe(true));

    expect(probeController?.defs).not.toBeNull();
    expect(supports).toHaveBeenCalledWith(
      'backdrop-filter',
      expect.stringMatching(/^url\(#bottom-nav-refraction-/),
    );
    expect(getContext).toHaveBeenCalledTimes(1);
    expect(toDataURL).toHaveBeenCalledTimes(1);

    const filter = container.querySelector('filter');
    const displacement = filter?.lastElementChild;
    expect(displacement?.getAttribute('scale')).toBe('7');

    act(() => probeController?.setStrength(1));
    expect(displacement?.getAttribute('scale')).toBe('18');
    expect(toDataURL).toHaveBeenCalledTimes(1);

    rerender(createElement(RefractionProbe, { disabled: true }));
    await waitFor(() => expect(probeController?.enabled).toBe(false));
    expect(probeController?.defs).toBeNull();
    expect(container.querySelector('filter')).toBeNull();
    expect(toDataURL).toHaveBeenCalledTimes(1);
  });
});

let probeController: BottomNavRefractionController | null = null;

const RefractionProbe = ({ disabled }: { disabled: boolean }) => {
  probeController = useBottomNavRefraction({ width: 64, height: 48, disabled });
  return createElement(Fragment, null, probeController.defs);
};

const setUserAgent = (userAgent: string) => {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: userAgent,
  });
};

const setUserAgentData = (userAgentData: unknown) => {
  Object.defineProperty(window.navigator, 'userAgentData', {
    configurable: true,
    value: userAgentData,
  });
};

const restoreNavigatorProperty = (
  property: 'userAgent' | 'userAgentData',
  descriptor: PropertyDescriptor | undefined,
) => {
  if (descriptor) {
    Object.defineProperty(window.navigator, property, descriptor);
  } else {
    delete (window.navigator as unknown as Record<string, unknown>)[property];
  }
};
