import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { inflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getBottomNavCursorRefractionDisplacement,
  useBottomNavCursorRefraction,
} from '../BottomNavCursorRefraction';
import type {
  BottomNavCursorRefractionController,
} from '../BottomNavCursorRefraction';

type ControllerRef = { current: BottomNavCursorRefractionController | null };

function RefractionHarness({
  disabled,
  controller,
}: {
  disabled: boolean;
  controller: ControllerRef;
}) {
  const api = useBottomNavCursorRefraction({ disabled });
  controller.current = api;
  return createElement('svg', { 'data-testid': 'filter-defs' }, api.defs);
}

const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  'userAgent',
);
const originalUserAgentDataDescriptor = Object.getOwnPropertyDescriptor(
  window.navigator,
  'userAgentData',
);

const restoreNavigatorProperty = (
  property: 'userAgent' | 'userAgentData',
  descriptor: PropertyDescriptor | undefined,
) => {
  if (descriptor) {
    Object.defineProperty(window.navigator, property, descriptor);
  } else {
    delete (window.navigator as Navigator & { userAgentData?: unknown })[property];
  }
};

const setNavigator = (
  userAgent: string,
  brands: Array<{ brand: string; version: string }> | undefined,
) => {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: userAgent,
  });
  Object.defineProperty(window.navigator, 'userAgentData', {
    configurable: true,
    value: brands ? { brands } : undefined,
  });
};

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const decodePng = (dataUrl: string) => {
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  let offset = 8;
  let width = 0;
  let height = 0;
  const compressedParts: Buffer[] = [];

  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const payload = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
    } else if (type === 'IDAT') {
      compressedParts.push(payload);
    } else if (type === 'IEND') {
      break;
    }
    offset += length + 12;
  }

  const pixels = inflateSync(Buffer.concat(compressedParts));
  const rowLength = width * 4 + 1;
  return {
    width,
    height,
    pixel: (x: number, y: number) => {
      const start = y * rowLength + 1 + x * 4;
      return Array.from(pixels.subarray(start, start + 4));
    },
  };
};

const createControllerRef = (): ControllerRef => ({ current: null });

describe('useBottomNavCursorRefraction', () => {
  beforeEach(() => {
    setNavigator(CHROME_USER_AGENT, [
      { brand: 'Google Chrome', version: '126' },
    ]);
    vi.stubGlobal('CSS', { supports: vi.fn(() => true) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreNavigatorProperty('userAgent', originalUserAgentDescriptor);
    restoreNavigatorProperty('userAgentData', originalUserAgentDataDescriptor);
  });

  it('moves source samples toward the focus for magnification and stays identity outside the ellipse', () => {
    const rightOfFocus = getBottomNavCursorRefractionDisplacement(10, 0);
    expect(rightOfFocus.x).toBeLessThan(0);
    expect(10 + rightOfFocus.x).toBeGreaterThan(0);
    expect(10 + rightOfFocus.x).toBeLessThan(10);

    expect(getBottomNavCursorRefractionDisplacement(0, 0)).toEqual({
      x: 0,
      y: 0,
    });
    expect(getBottomNavCursorRefractionDisplacement(40, 0)).toEqual({
      x: 0,
      y: 0,
    });
    expect(getBottomNavCursorRefractionDisplacement(0, 28)).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('mounts stable filter definitions after the known Chromium paint-support gate', () => {
    const controller = createControllerRef();
    const { container, rerender } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );

    const filter = container.querySelector('filter')!;
    expect(controller.current?.enabled).toBe(true);
    expect(filter).not.toBeNull();
    expect(filter?.id).toBe(controller.current?.filterId);
    expect(filter).toHaveAttribute('filterUnits', 'userSpaceOnUse');
    expect(filter).toHaveAttribute('primitiveUnits', 'userSpaceOnUse');
    expect(filter).toHaveAttribute('color-interpolation-filters', 'sRGB');
    const finalComposite = filter.querySelectorAll('feComposite')[2];
    expect(finalComposite).toHaveAttribute('operator', 'arithmetic');
    expect(finalComposite).toHaveAttribute('k2', '1');
    expect(finalComposite).toHaveAttribute('k3', '1');

    const initialId = controller.current?.filterId;
    rerender(createElement(RefractionHarness, { disabled: false, controller }));
    expect(controller.current?.filterId).toBe(initialId);
  });

  it('keeps disabled and unsupported browsers free of definitions', () => {
    const disabledController = createControllerRef();
    const disabledRender = render(
      createElement(RefractionHarness, { disabled: true, controller: disabledController }),
    );
    expect(disabledController.current?.enabled).toBe(false);
    expect(disabledRender.container.querySelector('filter')).toBeNull();
    disabledRender.unmount();

    vi.stubGlobal('CSS', { supports: vi.fn(() => false) });
    const unsupportedController = createControllerRef();
    const unsupportedRender = render(
      createElement(RefractionHarness, { disabled: false, controller: unsupportedController }),
    );
    expect(unsupportedController.current?.enabled).toBe(false);
    expect(unsupportedRender.container.querySelector('filter')).toBeNull();
  });

  it('skips WebKit even if CSS reports backdrop-filter URL syntax support', () => {
    setNavigator(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      undefined,
    );
    const controller = createControllerRef();
    const { container } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );

    expect(controller.current?.enabled).toBe(false);
    expect(container.querySelector('filter')).toBeNull();
  });

  it('keeps the vector map opaque and neutral outside its separate alpha mask', () => {
    const controller = createControllerRef();
    const { container } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );
    const images = Array.from(container.querySelectorAll('feImage'));
    const displacementMap = decodePng(images[0].getAttribute('href')!);
    const cursorMask = decodePng(images[1].getAttribute('href')!);

    expect(displacementMap.width).toBe(80);
    expect(displacementMap.height).toBe(56);
    expect(displacementMap.pixel(0, 0)).toEqual([128, 128, 128, 255]);
    expect(cursorMask.pixel(0, 0)[3]).toBe(0);
    expect(cursorMask.pixel(40, 28)).toEqual([255, 255, 255, 255]);
  });

  it('updates the local focal point and filter dimensions without replacing either map', () => {
    const controller = createControllerRef();
    const { container } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );
    const filter = container.querySelector('filter')!;
    const images = Array.from(filter.querySelectorAll('feImage'));
    const originalHrefs = images.map(image => image.getAttribute('href'));

    controller.current?.setPosition({
      x: 130.5,
      y: 32,
      width: 366,
      height: 64,
    });

    expect(filter).toHaveAttribute('width', '366');
    expect(filter).toHaveAttribute('height', '64');
    expect(images[0]).toHaveAttribute('x', '90.5');
    expect(images[0]).toHaveAttribute('y', '4');
    expect(images[1]).toHaveAttribute('x', '90.5');
    expect(images[1]).toHaveAttribute('y', '4');
    expect(filter.querySelector('feDisplacementMap')).toHaveAttribute('scale', '16');
    expect(images.map(image => image.getAttribute('href'))).toEqual(
      originalHrefs,
    );

    controller.current?.setPosition({
      x: 100,
      y: 36,
      width: 330,
      height: 72,
      strength: 0.5,
    });
    expect(filter).toHaveAttribute('width', '330');
    expect(filter).toHaveAttribute('height', '72');
    expect(images[0]).toHaveAttribute('x', '60');
    expect(images[0]).toHaveAttribute('y', '8');
    expect(filter.querySelector('feDisplacementMap')).toHaveAttribute('scale', '8');

    controller.current?.setPosition({
      x: 100,
      y: 36,
      width: 330,
      height: 72,
      strength: 2,
    });
    expect(filter.querySelector('feDisplacementMap')).toHaveAttribute('scale', '16');

    controller.current?.setPosition({
      x: 100,
      y: 36,
      width: 330,
      height: 72,
      strength: -0.5,
    });
    expect(filter.querySelector('feDisplacementMap')).toHaveAttribute('scale', '0');

    controller.current?.setPosition({
      x: 100,
      y: 36,
      width: 330,
      height: 72,
      strength: 0,
    });
    expect(filter.querySelector('feDisplacementMap')).toHaveAttribute('scale', '0');
    expect(images[0]).toHaveAttribute('x', '60');
  });

  it('matches the visible lens extent, neutralizes each axis, and restores the base extent', () => {
    const controller = createControllerRef();
    const { container } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );
    const filter = container.querySelector('filter')!;
    const images = Array.from(filter.querySelectorAll('feImage'));
    const originalHrefs = images.map(image => image.getAttribute('href'));
    const redFunction = filter.querySelector('feFuncR')!;
    const greenFunction = filter.querySelector('feFuncG')!;
    const displacement = filter.querySelector('feDisplacementMap')!;
    const expectNeutralTransfer = (
      fn: Element,
      lensExtent: number,
      baseExtent: number,
    ) => {
      const slope = Number(fn.getAttribute('slope'));
      const intercept = Number(fn.getAttribute('intercept'));
      expect(slope).toBeCloseTo(lensExtent / baseExtent, 12);
      expect((128 / 255) * slope + intercept).toBeCloseTo(0.5, 12);
    };

    controller.current?.setPosition({
      x: 150,
      y: 32,
      width: 366,
      height: 64,
      strength: 0.5,
      lensWidth: 64,
      lensHeight: 48,
    });

    expect(images[0]).toHaveAttribute('x', '118');
    expect(images[0]).toHaveAttribute('y', '8');
    expect(images[0]).toHaveAttribute('width', '64');
    expect(images[0]).toHaveAttribute('height', '48');
    expect(images[1]).toHaveAttribute('x', '118');
    expect(images[1]).toHaveAttribute('y', '8');
    expect(images[1]).toHaveAttribute('width', '64');
    expect(images[1]).toHaveAttribute('height', '48');
    expectNeutralTransfer(redFunction, 64, 80);
    expectNeutralTransfer(greenFunction, 48, 56);
    expect(displacement).toHaveAttribute('scale', '8');

    const shrunkWidth = 64 * 0.3;
    const shrunkHeight = 48 * 0.3;
    controller.current?.setPosition({
      x: 150,
      y: 32,
      width: 366,
      height: 64,
      strength: 0.75,
      lensWidth: shrunkWidth,
      lensHeight: shrunkHeight,
    });
    expect(images[0]).toHaveAttribute('x', String(150 - shrunkWidth / 2));
    expect(images[0]).toHaveAttribute('y', String(32 - shrunkHeight / 2));
    expect(images[1]).toHaveAttribute('x', String(150 - shrunkWidth / 2));
    expect(images[1]).toHaveAttribute('y', String(32 - shrunkHeight / 2));
    expect(Number(images[0].getAttribute('width'))).toBeCloseTo(shrunkWidth, 12);
    expect(Number(images[0].getAttribute('height'))).toBeCloseTo(shrunkHeight, 12);
    expect(Number(images[1].getAttribute('width'))).toBeCloseTo(shrunkWidth, 12);
    expect(Number(images[1].getAttribute('height'))).toBeCloseTo(shrunkHeight, 12);
    expectNeutralTransfer(redFunction, shrunkWidth, 80);
    expectNeutralTransfer(greenFunction, shrunkHeight, 56);
    expect(displacement).toHaveAttribute('scale', '12');

    controller.current?.setPosition({
      x: 150,
      y: 32,
      width: 366,
      height: 64,
    });
    expect(images[0]).toHaveAttribute('x', '110');
    expect(images[0]).toHaveAttribute('y', '4');
    expect(images[0]).toHaveAttribute('width', '80');
    expect(images[0]).toHaveAttribute('height', '56');
    expect(images[1]).toHaveAttribute('width', '80');
    expect(images[1]).toHaveAttribute('height', '56');
    expectNeutralTransfer(redFunction, 80, 80);
    expectNeutralTransfer(greenFunction, 56, 56);
    expect(displacement).toHaveAttribute('scale', '16');
    expect(images.map(image => image.getAttribute('href'))).toEqual(originalHrefs);

    controller.current?.setPosition({
      x: 150,
      y: 32,
      width: 366,
      height: 64,
      lensWidth: Number.NaN,
      lensHeight: 48,
    });
    expect(images[0]).toHaveAttribute('x', '367');
    expect(images[1]).toHaveAttribute('x', '367');
    expect(displacement).toHaveAttribute('scale', '0');
    expect(images.map(image => image.getAttribute('href'))).toEqual(originalHrefs);
  });

  it('resets invalid or out-of-bounds coordinates safely and repeatedly', () => {
    const controller = createControllerRef();
    const { container } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );
    const filter = container.querySelector('filter')!;
    const images = Array.from(filter.querySelectorAll('feImage'));

    controller.current?.setPosition({
      x: 120,
      y: 30,
      width: 360,
      height: 64,
    });
    controller.current?.setPosition({
      x: Number.NaN,
      y: 30,
      width: 400,
      height: 70,
    });
    controller.current?.setPosition({
      x: 120,
      y: 30,
      width: 400,
      height: 70,
      strength: Number.NaN,
    });

    expect(filter).toHaveAttribute('width', '400');
    expect(filter).toHaveAttribute('height', '70');
    expect(images[0]).toHaveAttribute('x', '401');
    expect(images[1]).toHaveAttribute('x', '401');

    controller.current?.setPosition({
      x: 401,
      y: 30,
      width: 400,
      height: 70,
    });
    expect(images[0]).toHaveAttribute('x', '401');

    controller.current?.setPosition({
      x: 20,
      y: 20,
      width: 0,
      height: 70,
    });
    expect(filter).toHaveAttribute('width', '400');
    expect(images[0]).toHaveAttribute('x', '401');

    expect(() => controller.current?.reset()).not.toThrow();
    expect(() => controller.current?.reset()).not.toThrow();
    expect(images[0]).toHaveAttribute('x', '401');
    expect(images[1]).toHaveAttribute('x', '401');
  });

  it('does not retain filter definitions when the consumer disables an enabled instance', () => {
    const controller = createControllerRef();
    const { container, rerender } = render(
      createElement(RefractionHarness, { disabled: false, controller }),
    );
    expect(container.querySelector('filter')).not.toBeNull();

    rerender(createElement(RefractionHarness, { disabled: true, controller }));
    expect(controller.current?.enabled).toBe(false);
    expect(controller.current?.defs).toBeNull();
    expect(container.querySelector('filter')).toBeNull();
    expect(screen.getByTestId('filter-defs')).toBeInTheDocument();
  });
});
