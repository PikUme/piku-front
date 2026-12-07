import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { useBottomNavRefraction } from './BottomNavRefraction';
import { useBottomNavCursorRefraction } from './BottomNavCursorRefraction';
import {
  BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT,
  getBottomNavCrossOriginPixel,
} from './bottomNavImageSample';

export interface BottomNavCursorRefractionRuntime {
  enabled: boolean;
  filterId: string;
  fineMouse: boolean;
  isHovering: boolean;
  isDragging: boolean;
  setPosition: (position: {
    x: number;
    y: number;
    width: number;
    height: number;
    strength?: number;
    lensWidth?: number;
    lensHeight?: number;
  }) => void;
  sampleLensNow: () => void;
  requestLensSample: () => void;
  suspendHoverUntilFreshInput: () => void;
  reset: () => void;
}

interface BottomNavSurfaceProps {
  navRef: RefObject<HTMLElement | null>;
  cursorDisabled: boolean;
  cursorRefractionRef: MutableRefObject<BottomNavCursorRefractionRuntime | null>;
  testIdPrefix: 'bottom-nav' | 'guest-bottom-nav';
  itemCount: number;
  activeIndex: number | null;
  isActionPressed: boolean;
  surfaceRef: RefObject<HTMLDivElement | null>;
  selectionRef: RefObject<HTMLSpanElement | null>;
  skipTravelIndexRef: MutableRefObject<number | null>;
  refractionStrengthRef: MutableRefObject<((strength: number) => void) | null>;
}

interface BottomNavLensDragOptions {
  navRef: RefObject<HTMLElement | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  selectionRef: RefObject<HTMLSpanElement | null>;
  refractionStrengthRef: MutableRefObject<((strength: number) => void) | null>;
  cursorRefractionRef: MutableRefObject<BottomNavCursorRefractionRuntime | null>;
  activeIndex: number | null;
  itemCount: number;
  onSelect: (index: number) => void;
}

interface LensGesture {
  pointerId: number;
  sourceIndex: number;
  canDrag: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastAt: number;
  captureTarget: HTMLElement | null;
  dragging: boolean;
  captured: boolean;
  cursorMode: boolean;
}

interface ControlFeedback {
  index: number;
  startedAt: number;
}

const getLensLeft = (index: number, itemCount: number) =>
  `${((index + 0.5) / itemCount) * 100}%`;

const getLensIndexAtX = (x: number, nav: HTMLElement, itemCount: number) => {
  const rect = nav.getBoundingClientRect();
  if (!rect.width) return null;
  return Math.max(
    0,
    Math.min(itemCount - 1, Math.round(((x - rect.left) / rect.width) * itemCount - 0.5)),
  );
};

/** Temporarily exposes the nav to a synchronous hit test, then restores its exact inline value. */
export const getBottomNavHitTargetAtPoint = (
  nav: HTMLElement,
  clientX: number,
  clientY: number,
): Element | null => {
  const pointerEvents = nav.style.getPropertyValue('pointer-events');
  const priority = nav.style.getPropertyPriority('pointer-events');
  try {
    nav.style.setProperty('pointer-events', 'auto', 'important');
    const target = document.elementFromPoint(clientX, clientY);
    return target && (target === nav || nav.contains(target)) ? target : null;
  } catch {
    return null;
  } finally {
    if (pointerEvents) nav.style.setProperty('pointer-events', pointerEvents, priority);
    else nav.style.removeProperty('pointer-events');
  }
};

export const isBottomNavHitAtPoint = (nav: HTMLElement, clientX: number, clientY: number) =>
  getBottomNavHitTargetAtPoint(nav, clientX, clientY) !== null;

const smoothstep = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

const getRoundedCapsuleIntersectionRatio = (capsule: DOMRect, target: DOMRect) => {
  const capsuleWidth = capsule.width;
  const capsuleHeight = capsule.height;
  const targetArea = target.width * target.height;
  if (
    !Number.isFinite(capsuleWidth) ||
    !Number.isFinite(capsuleHeight) ||
    !Number.isFinite(targetArea) ||
    capsuleWidth <= 0 ||
    capsuleHeight <= 0 ||
    targetArea <= 0
  ) {
    return 0;
  }

  const radius = Math.min(capsuleWidth / 2, capsuleHeight / 2);
  const centerY = capsule.top + capsuleHeight / 2;
  const sliceWidth = capsuleWidth / 24;
  let intersectionArea = 0;
  for (let slice = 0; slice < 24; slice += 1) {
    const localX = (slice + 0.5) * sliceWidth;
    const edgeDistance = Math.max(
      0,
      radius - localX,
      localX - (capsuleWidth - radius),
    );
    const circleHeight = Math.sqrt(Math.max(0, radius * radius - edgeDistance * edgeDistance));
    const halfHeight = capsuleHeight / 2 - radius + circleHeight;
    const sampleX = capsule.left + localX;
    if (sampleX < target.left || sampleX > target.right) continue;
    const overlapTop = Math.max(centerY - halfHeight, target.top);
    const overlapBottom = Math.min(centerY + halfHeight, target.bottom);
    if (overlapBottom > overlapTop) {
      intersectionArea += (overlapBottom - overlapTop) * sliceWidth;
    }
  }

  return Math.max(0, Math.min(1, intersectionArea / targetArea));
};

const getCoverageGain = (coverage: number) =>
  coverage <= 1 / 3 ? 0 : smoothstep((coverage - 1 / 3) / (2 / 3));

/** Tracks one active tab pointer without rendering React state on pointermove. */
export const useBottomNavLensDrag = ({
  navRef,
  surfaceRef,
  selectionRef,
  refractionStrengthRef,
  cursorRefractionRef,
  activeIndex,
  itemCount,
  onSelect,
}: BottomNavLensDragOptions) => {
  const activeIndexRef = useRef(activeIndex);
  const onSelectRef = useRef(onSelect);
  const gestureRef = useRef<LensGesture | null>(null);
  const controlFeedbackRef = useRef<ControlFeedback | null>(null);
  const feedbackReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const feedbackGenerationRef = useRef(0);
  const keyboardPressRef = useRef<string | null>(null);
  const suppressClickRef = useRef<{
    pointerId: number;
    sourceIndex: number;
    releasedAt: number;
    suppressNextClick?: boolean;
  } | null>(null);
  const skipTravelIndexRef = useRef<number | null>(null);
  const clickSuppressionTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    activeIndexRef.current = activeIndex;
    const lens = selectionRef.current;
    if (
      lens &&
      !gestureRef.current &&
      !cursorRefractionRef.current?.isHovering
    ) {
      lens.style.left =
        activeIndex === null ? '50%' : getLensLeft(activeIndex, itemCount);
      lens.style.top = '50%';
    }
  }, [activeIndex, cursorRefractionRef, itemCount, selectionRef]);

  useLayoutEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const navElement = nav;
    let movementFrame: number | undefined;
    let pendingPosition: { clientX: number; clientY: number; at: number } | null = null;
    let pressSpecularFrame: number | undefined;
    let pendingPressSpecularPoint: { clientX: number; clientY: number } | null = null;
    let awaitingCanceledPointerId: number | null = null;

    const prefersReducedMotion = () =>
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const getIcon = (index: number) =>
      navElement.querySelector<SVGElement>(
        `[data-bottom-nav-index="${index}"] svg`,
      );

    const setIconPressPreview = (index: number, active: boolean) => {
      const icon = getIcon(index);
      if (!icon) return;
      if (active) icon.dataset.pressPreview = 'true';
      else delete icon.dataset.pressPreview;
    };

    const setIconScale = (index: number, scale: number, immediate = false) => {
      const icon = getIcon(index);
      if (!icon) return;
      const reduced = prefersReducedMotion();
      icon.style.transformOrigin = 'center';
      icon.style.transition = reduced
        ? 'none'
        : immediate
          ? 'none'
          : `transform ${scale > 1 ? 90 : 100}ms cubic-bezier(.2,0,.2,1), color ${scale > 1 ? 90 : 100}ms cubic-bezier(.2,0,.2,1)`;
      icon.style.transform = `scale(${reduced ? 1 : scale})`;
    };

    const clearFeedbackTimer = () => {
      if (feedbackReleaseTimerRef.current) {
        clearTimeout(feedbackReleaseTimerRef.current);
        feedbackReleaseTimerRef.current = undefined;
      }
    };

    const cancelPressSpecularFrame = () => {
      if (pressSpecularFrame !== undefined) {
        window.cancelAnimationFrame(pressSpecularFrame);
        pressSpecularFrame = undefined;
      }
      pendingPressSpecularPoint = null;
    };

    const updatePressSpecular = (clientX: number, clientY: number) => {
      if (prefersReducedMotion()) return;
      const navRect = navElement.getBoundingClientRect();
      const surface = surfaceRef.current;
      if (surface) {
        surface.style.setProperty(
          '--nav-specular-x',
          `${navRect.width
            ? Math.max(0, Math.min(100, ((clientX - navRect.left) / navRect.width) * 100))
            : 50}%`,
        );
        surface.style.setProperty(
          '--nav-specular-y',
          `${navRect.height
            ? Math.max(0, Math.min(100, ((clientY - navRect.top) / navRect.height) * 100))
            : 20}%`,
        );
      }

      const feedback = controlFeedbackRef.current;
      const lens = selectionRef.current;
      if (!feedback || !lens || feedback.index !== activeIndexRef.current) return;
      const lensRect = lens.getBoundingClientRect();
      const x = lensRect.width
        ? ((clientX - lensRect.left) / lensRect.width) * 100
        : 50;
      const y = lensRect.height
        ? ((clientY - lensRect.top) / lensRect.height) * 100
        : 24;
      lens.style.setProperty('--lens-specular-x', `${Math.max(0, Math.min(100, x))}%`);
      lens.style.setProperty('--lens-specular-y', `${Math.max(0, Math.min(100, y))}%`);
    };

    const schedulePressSpecularUpdate = (clientX: number, clientY: number) => {
      pendingPressSpecularPoint = { clientX, clientY };
      if (pressSpecularFrame !== undefined) return;
      pressSpecularFrame = window.requestAnimationFrame(() => {
        pressSpecularFrame = undefined;
        const point = pendingPressSpecularPoint;
        pendingPressSpecularPoint = null;
        if (!point || gestureRef.current?.dragging) return;
        updatePressSpecular(point.clientX, point.clientY);
      });
    };

    const resetLensPress = (immediate: boolean, resetRefraction = true) => {
      const lens = selectionRef.current;
      if (lens) {
        lens.dataset.pressed = 'false';
        lens.dataset.dragging = 'false';
        lens.style.transition = immediate
          ? 'none'
          : 'left 300ms cubic-bezier(.2,0,.2,1), transform 100ms cubic-bezier(.2,0,.2,1)';
        lens.style.setProperty('--lens-scale-x', '1');
        lens.style.setProperty('--lens-scale-y', '1');
        lens.style.setProperty('--lens-specular-opacity', '0');
      }
      const surface = surfaceRef.current;
      if (surface) {
        surface.dataset.dragging = 'false';
        surface.dataset.pressed = 'false';
        surface.style.setProperty('--nav-specular-visible', '0');
      }
      if (resetRefraction) refractionStrengthRef.current?.(0);
    };

    const resetControlFeedback = (immediate: boolean, resetRefraction = true) => {
      clearFeedbackTimer();
      cancelPressSpecularFrame();
      feedbackGenerationRef.current += 1;
      const feedback = controlFeedbackRef.current;
      if (feedback) {
        setIconScale(feedback.index, 1, immediate);
        setIconPressPreview(feedback.index, false);
      }
      controlFeedbackRef.current = null;
      resetLensPress(immediate, resetRefraction);
    };

    const beginControlFeedback = (
      index: number,
      clientX: number,
      clientY: number,
      startedAt = performance.now(),
    ) => {
      resetControlFeedback(true);
      controlFeedbackRef.current = { index, startedAt };
      setIconPressPreview(index, true);
      setIconScale(index, 1.18);

      const control = navElement.querySelector<HTMLElement>(
        `[data-bottom-nav-index="${index}"]`,
      );
      const controlRect = control?.getBoundingClientRect();
      const icon = getIcon(index);
      const reduced = prefersReducedMotion();
      if (icon) {
        const iconRect = icon.getBoundingClientRect();
        const lens = selectionRef.current;
        if (lens && index === activeIndexRef.current) {
          const lensRect = lens.getBoundingClientRect();
          const x = lensRect.width
            ? ((clientX - lensRect.left) / lensRect.width) * 100
            : 50;
          const y = lensRect.height
            ? ((clientY - lensRect.top) / lensRect.height) * 100
            : 24;
          lens.dataset.pressed = 'true';
          lens.style.transition =
            'left 300ms cubic-bezier(.2,0,.2,1), transform 90ms cubic-bezier(.2,0,.2,1)';
          lens.style.setProperty('--lens-scale-x', reduced ? '1' : '1.18');
          lens.style.setProperty('--lens-scale-y', reduced ? '1' : '1.18');
          lens.style.setProperty('--lens-specular-x', `${Math.max(0, Math.min(100, x))}%`);
          lens.style.setProperty('--lens-specular-y', `${Math.max(0, Math.min(100, y))}%`);
          lens.style.setProperty('--lens-specular-opacity', reduced ? '0.035' : '0.12');
        }
        const navRect = navElement.getBoundingClientRect();
        const fallbackX = controlRect
          ? controlRect.left + controlRect.width / 2
          : iconRect.left + iconRect.width / 2;
        const fallbackY = controlRect
          ? controlRect.top + controlRect.height / 2
          : iconRect.top + iconRect.height / 2;
        const pointX = Number.isFinite(clientX) ? clientX : fallbackX;
        const pointY = Number.isFinite(clientY) ? clientY : fallbackY;
        const surface = surfaceRef.current;
        if (surface) {
          surface.dataset.pressed = 'true';
          surface.style.setProperty(
            '--nav-specular-x',
            `${navRect.width ? ((pointX - navRect.left) / navRect.width) * 100 : 50}%`,
          );
          surface.style.setProperty(
            '--nav-specular-y',
            `${navRect.height ? ((pointY - navRect.top) / navRect.height) * 100 : 20}%`,
          );
          surface.style.setProperty('--nav-specular-opacity', reduced ? '0.035' : '0.12');
          surface.style.setProperty('--nav-specular-visible', '1');
        }
        if (selectionRef.current && index === activeIndexRef.current) {
          refractionStrengthRef.current?.(reduced ? 0 : 0.55);
        }
      }
    };

    const updateFeedbackIcon = (index: number | null) => {
      const feedback = controlFeedbackRef.current;
      if (!feedback || index === null || feedback.index === index) return;
      setIconScale(feedback.index, 1);
      setIconPressPreview(feedback.index, false);
      setIconPressPreview(index, true);
      setIconScale(index, 1.18);
      controlFeedbackRef.current = { ...feedback, index };
    };

    const releaseControlFeedback = (cancelled: boolean, resetRefraction = true) => {
      const feedback = controlFeedbackRef.current;
      if (!feedback) {
        if (cancelled) resetLensPress(true, resetRefraction);
        return;
      }
      clearFeedbackTimer();
      const generation = ++feedbackGenerationRef.current;
      const finishRelease = () => {
        if (feedbackGenerationRef.current !== generation) return;
        resetControlFeedback(false, resetRefraction);
      };
      if (cancelled) {
        resetControlFeedback(true, resetRefraction);
        return;
      }
      const minimumHoldRemaining = Math.max(
        0,
        140 - (performance.now() - feedback.startedAt),
      );
      feedbackReleaseTimerRef.current = setTimeout(
        finishRelease,
        minimumHoldRemaining,
      );
    };

    const removePointerListeners = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };

    const removeAwaitedPointerListeners = () => {
      window.removeEventListener('pointerup', onAwaitedPointerUp, true);
      window.removeEventListener('pointercancel', onAwaitedPointerCancel, true);
      awaitingCanceledPointerId = null;
    };

    function onAwaitedPointerUp(event: PointerEvent) {
      if (event.pointerId !== awaitingCanceledPointerId) return;
      removeAwaitedPointerListeners();
      resetLensPress(true);
      const suppressed = suppressClickRef.current;
      if (!suppressed || suppressed.pointerId !== event.pointerId) return;
      suppressClickRef.current = {
        ...suppressed,
        releasedAt: performance.now(),
        suppressNextClick: true,
      };
      clickSuppressionTimerRef.current = setTimeout(() => {
        if (suppressClickRef.current?.pointerId === event.pointerId) {
          suppressClickRef.current = null;
        }
        clickSuppressionTimerRef.current = undefined;
      }, 0);
    }

    function onAwaitedPointerCancel(event: PointerEvent) {
      if (event.pointerId !== awaitingCanceledPointerId) return;
      removeAwaitedPointerListeners();
      resetLensPress(true);
      if (suppressClickRef.current?.pointerId === event.pointerId) {
        suppressClickRef.current = null;
      }
      if (clickSuppressionTimerRef.current) {
        clearTimeout(clickSuppressionTimerRef.current);
        clickSuppressionTimerRef.current = undefined;
      }
    }

    const waitForCanceledPointerRelease = (pointerId: number) => {
      removeAwaitedPointerListeners();
      awaitingCanceledPointerId = pointerId;
      window.addEventListener('pointerup', onAwaitedPointerUp, true);
      window.addEventListener('pointercancel', onAwaitedPointerCancel, true);
    };

    const cancelMovementFrame = () => {
      if (movementFrame !== undefined) {
        window.cancelAnimationFrame(movementFrame);
        movementFrame = undefined;
      }
      pendingPosition = null;
    };

    const finish = (
      commitIndex: number | null,
      cancelled = false,
      waitForPointerRelease = false,
    ) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      if (gesture.cursorMode && cursorRefractionRef.current) {
        cursorRefractionRef.current.isDragging = false;
        if (cancelled || !cursorRefractionRef.current.isHovering) {
          if (cancelled) cursorRefractionRef.current.suspendHoverUntilFreshInput();
          else cursorRefractionRef.current.reset();
        }
      }
      removePointerListeners();
      cancelMovementFrame();
      cancelPressSpecularFrame();

      const lens = selectionRef.current;
      if (gesture.dragging || waitForPointerRelease) {
        suppressClickRef.current = {
          pointerId: gesture.pointerId,
          sourceIndex: gesture.sourceIndex,
          releasedAt: performance.now(),
        };
        if (clickSuppressionTimerRef.current) {
          clearTimeout(clickSuppressionTimerRef.current);
          clickSuppressionTimerRef.current = undefined;
        }
        const routeWillChange =
          commitIndex !== null && commitIndex !== activeIndexRef.current;
        skipTravelIndexRef.current = routeWillChange ? commitIndex : null;
        if (waitForPointerRelease) {
          waitForCanceledPointerRelease(gesture.pointerId);
        } else {
          clickSuppressionTimerRef.current = setTimeout(() => {
            suppressClickRef.current = null;
            clickSuppressionTimerRef.current = undefined;
          }, 800);
        }
      }

      releaseControlFeedback(cancelled, !gesture.cursorMode);
      if (!cancelled) {
        if (lens) lens.dataset.dragging = 'false';
        const surface = surfaceRef.current;
        if (surface) surface.dataset.dragging = 'false';
      }
      if (lens) {
        const finalIndex =
          commitIndex ?? activeIndexRef.current ?? gesture.sourceIndex;
        lens.style.left = getLensLeft(finalIndex, itemCount);
        if (gesture.cursorMode) {
          lens.style.transition =
            'left 300ms cubic-bezier(.2,0,.2,1), transform 100ms cubic-bezier(.2,0,.2,1)';
        }
      }

      if (gesture.captured) {
        try {
          if (gesture.captureTarget?.hasPointerCapture(gesture.pointerId)) {
            gesture.captureTarget.releasePointerCapture(gesture.pointerId);
          }
        } catch {
          // The browser may already have released capture during cancellation.
        }
      }

      if (commitIndex !== null) onSelectRef.current(commitIndex);
    };

    function applyPendingPosition() {
      movementFrame = undefined;
      const position = pendingPosition;
      pendingPosition = null;
      const gesture = gestureRef.current;
      if (!position || !gesture?.dragging) return;
      const lens = selectionRef.current;
      const surface = surfaceRef.current;
      const rect = navElement.getBoundingClientRect();
      if (!lens || !rect.width) return;

      const slot = ((position.clientX - rect.left) / rect.width) * itemCount - 0.5;
      const lastSlot = itemCount - 1;
      const resistedSlot =
        slot < 0
          ? slot * 0.16
          : slot > lastSlot
            ? lastSlot + (slot - lastSlot) * 0.16
            : slot;
      const lensRect = lens.getBoundingClientRect();
      const lensWidth = lensRect.width || 64;
      const lensHeight = lensRect.height || 48;
      const lensLeft =
        rect.left + ((resistedSlot + 0.5) / itemCount) * rect.width - lensWidth / 2;
      const lensTop = rect.top + rect.height / 2 - lensHeight / 2;
      lens.style.left = `${((resistedSlot + 0.5) / itemCount) * 100}%`;

      if (gesture.cursorMode) {
        gesture.lastX = position.clientX;
        gesture.lastY = position.clientY;
        gesture.lastAt = position.at;
        cursorRefractionRef.current?.sampleLensNow();
        return;
      }

      const elapsed = Math.max(8, position.at - gesture.lastAt);
      const velocityX = (position.clientX - gesture.lastX) / elapsed;
      const velocityY = (position.clientY - gesture.lastY) / elapsed;
      const speed = Math.min(1, Math.hypot(velocityX, velocityY) / 1.8);
      const edgePressure = Math.min(1, Math.max(0, -slot, slot - lastSlot) * 1.8);
      const reduceMotion = prefersReducedMotion();
      const stretch = reduceMotion
        ? 0
        : Math.min(0.24, speed * 0.17 + edgePressure * 0.12);
      const baseScale = reduceMotion ? 1 : 1.18;
      lens.style.setProperty('--lens-scale-x', String(baseScale + stretch));
      lens.style.setProperty('--lens-scale-y', String(baseScale - stretch * 0.58));
      if (!reduceMotion) {
        lens.style.setProperty(
          '--lens-specular-x',
          `${Math.max(14, Math.min(86, ((position.clientX - lensLeft) / lensWidth) * 100))}%`,
        );
        lens.style.setProperty(
          '--lens-specular-y',
          `${Math.max(18, Math.min(82, ((position.clientY - lensTop) / lensHeight) * 100))}%`,
        );
        lens.style.setProperty('--lens-specular-opacity', String(0.12 + speed * 0.08));
        surface?.style.setProperty(
          '--nav-specular-x',
          `${((position.clientX - rect.left) / rect.width) * 100}%`,
        );
        surface?.style.setProperty(
          '--nav-specular-y',
          `${((position.clientY - rect.top) / rect.height) * 100}%`,
        );
        surface?.style.setProperty('--nav-specular-opacity', String(0.12 + speed * 0.08));
        refractionStrengthRef.current?.(0.55 + 0.45 * speed);
      }
      updateFeedbackIcon(getLensIndexAtX(position.clientX, navElement, itemCount));
      surface?.style.setProperty('--nav-specular-visible', '1');
      gesture.lastX = position.clientX;
      gesture.lastY = position.clientY;
      gesture.lastAt = position.at;
    }

    function onPointerMove(event: PointerEvent) {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const deltaX = event.clientX - gesture.startX;
      const deltaY = event.clientY - gesture.startY;
      const distanceX = Math.abs(deltaX);
      const distanceY = Math.abs(deltaY);

      if (!gesture.dragging) {
        if (!gesture.canDrag) {
          if (!gesture.cursorMode && distanceX < 8 && distanceY < 8) {
            schedulePressSpecularUpdate(event.clientX, event.clientY);
          }
          return;
        }
        if (distanceY >= 8 && distanceY > distanceX * 1.15) {
          finish(null, true);
          return;
        }
        if (distanceX < 8 || distanceX < distanceY * 1.15) {
          if (!gesture.cursorMode) {
            schedulePressSpecularUpdate(event.clientX, event.clientY);
          }
          return;
        }
        cancelPressSpecularFrame();
        gesture.dragging = true;
        if (gesture.cursorMode && cursorRefractionRef.current) {
          cursorRefractionRef.current.isDragging = true;
        }
        const lens = selectionRef.current;
        if (lens) lens.style.transition = 'none';
        if (!gesture.cursorMode) {
          const surface = surfaceRef.current;
          if (lens) {
            lens.dataset.dragging = 'true';
            lens.dataset.pressed = 'false';
            const visual = lens.firstElementChild;
            if (visual && typeof visual.getAnimations === 'function') {
              visual.getAnimations().forEach(animation => animation.cancel());
            }
          }
          if (surface) surface.dataset.dragging = 'true';
        }
        try {
          gesture.captureTarget = navElement;
          navElement.setPointerCapture(gesture.pointerId);
          gesture.captured = true;
        } catch {
          gesture.captureTarget = null;
          // Window listeners still track this pointer if capture is unavailable.
        }
      }

      event.preventDefault();
      pendingPosition = {
        clientX: event.clientX,
        clientY: event.clientY,
        at: performance.now(),
      };
      if (movementFrame === undefined) {
        movementFrame = window.requestAnimationFrame(applyPendingPosition);
      }
    }

    function onPointerUp(event: PointerEvent) {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      if (!gesture.dragging) {
        const rect = navElement.getBoundingClientRect();
        const insideNav =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        finish(null, !insideNav);
        return;
      }

      cancelMovementFrame();
      pendingPosition = {
        clientX: event.clientX,
        clientY: event.clientY,
        at: performance.now(),
      };
      applyPendingPosition();

      const rect = navElement.getBoundingClientRect();
      const insideDrop =
        event.clientX >= rect.left - 16 &&
        event.clientX <= rect.right + 16 &&
        event.clientY >= rect.top - 16 &&
        event.clientY <= rect.bottom + 16;
      const selectedIndex = insideDrop
        ? getLensIndexAtX(event.clientX, navElement, itemCount)
        : null;
      if (selectedIndex !== null && !gesture.cursorMode) {
        updateFeedbackIcon(selectedIndex);
      }
      finish(selectedIndex, selectedIndex === null);
    }

    function onPointerCancel(event: PointerEvent) {
      cursorRefractionRef.current?.reset();
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      finish(null, true);
    }

    function onKeyboardModalityKeyDown() {
      cursorRefractionRef.current?.suspendHoverUntilFreshInput();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (gestureRef.current) finish(null, true, true);
        else if (controlFeedbackRef.current) resetControlFeedback(true);
        keyboardPressRef.current = null;
        return;
      }
      if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const control = target.closest<HTMLElement>('[data-bottom-nav-index]');
      if (!control) return;
      const index = Number(control.dataset.bottomNavIndex);
      if (!Number.isInteger(index) || index < 0 || index >= itemCount) return;
      if (gestureRef.current) finish(null, true);
      const rect = control.getBoundingClientRect();
      keyboardPressRef.current = event.key;
      beginControlFeedback(
        index,
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
    }

    function onKeyUp(event: KeyboardEvent) {
      if (keyboardPressRef.current !== event.key) return;
      keyboardPressRef.current = null;
      releaseControlFeedback(false);
    }

    function onWindowBlur() {
      cursorRefractionRef.current?.reset();
      keyboardPressRef.current = null;
      if (gestureRef.current) finish(null, true, true);
      else resetControlFeedback(true);
    }

    function onVisibilityChange() {
      if (document.visibilityState !== 'hidden') return;
      cursorRefractionRef.current?.reset();
      keyboardPressRef.current = null;
      if (gestureRef.current) finish(null, true, true);
      else resetControlFeedback(true);
    }

    const motionPreference =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionPreferenceChange = (event: MediaQueryListEvent) => {
      cursorRefractionRef.current?.reset();
      if (!event.matches) {
        navElement
          .querySelectorAll<SVGElement>('[data-bottom-nav-index] svg')
          .forEach(icon => icon.style.removeProperty('transition'));
        return;
      }
      if (gestureRef.current) {
        finish(null, true, true);
        return;
      }
      const feedback = controlFeedbackRef.current;
      if (feedback) {
        keyboardPressRef.current = null;
        resetControlFeedback(true);
        return;
      }
      const lens = selectionRef.current;
      if (lens) {
        lens.style.transition = 'none';
        lens.style.setProperty('--lens-scale-x', '1');
        lens.style.setProperty('--lens-scale-y', '1');
        lens.style.setProperty('--lens-specular-opacity', '0.035');
      }
      const surface = surfaceRef.current;
      if (surface && feedback) {
        surface.style.setProperty('--nav-specular-opacity', '0.035');
        surface.style.setProperty('--nav-specular-visible', '1');
      }
      refractionStrengthRef.current?.(0);
    };

    function onPointerDown(event: PointerEvent) {
      const cursorRuntime = cursorRefractionRef.current;
      const cursorMode =
        event.pointerType === 'mouse' &&
        cursorRuntime?.fineMouse === true &&
        cursorRuntime.enabled &&
        !prefersReducedMotion();
      if (event.pointerType !== 'mouse') cursorRuntime?.suspendHoverUntilFreshInput();
      if (gestureRef.current) finish(null, true);
      else resetControlFeedback(true, !cursorMode);
      removeAwaitedPointerListeners();
      // A click from the prior gesture has already had its pointerup/cancel.
      // Do not let a stale pointerId suppress this new physical interaction.
      suppressClickRef.current = null;
      if (clickSuppressionTimerRef.current) {
        clearTimeout(clickSuppressionTimerRef.current);
        clickSuppressionTimerRef.current = undefined;
      }
      if (
        event.isPrimary &&
        event.button === 0 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.altKey
      ) {
        skipTravelIndexRef.current = null;
      }
      if (
        !event.isPrimary ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        if (!event.isPrimary && gestureRef.current) finish(null, true);
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const control = target.closest<HTMLElement>('[data-bottom-nav-index]');
      if (!control) return;
      const controlIndex = Number(control.dataset.bottomNavIndex);
      if (!Number.isInteger(controlIndex) || controlIndex < 0 || controlIndex >= itemCount) return;

      const now = performance.now();
      if (!cursorMode) {
        beginControlFeedback(controlIndex, event.clientX, event.clientY, now);
      }
      gestureRef.current = {
        pointerId: event.pointerId,
        sourceIndex: controlIndex,
        canDrag: controlIndex === activeIndexRef.current,
        cursorMode,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastAt: now,
        captureTarget: null,
        dragging: false,
        captured: false,
      };
      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    }

    const onLostPointerCapture = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (
        !gesture ||
        event.pointerId !== gesture.pointerId ||
        !gesture.dragging ||
        event.target !== gesture.captureTarget
      ) {
        return;
      }
      finish(null, true);
    };

    const onDragStart = (event: DragEvent) => event.preventDefault();

    nav.addEventListener('pointerdown', onPointerDown);
    nav.addEventListener('lostpointercapture', onLostPointerCapture);
    nav.addEventListener('dragstart', onDragStart);

    const onNativeClick = (event: MouseEvent) => {
      const suppressed = suppressClickRef.current;
      if (suppressed?.suppressNextClick) {
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressClickRef.current = null;
        if (clickSuppressionTimerRef.current) {
          clearTimeout(clickSuppressionTimerRef.current);
          clickSuppressionTimerRef.current = undefined;
        }
        return;
      }
      if (!suppressed || event.detail === 0) {
        skipTravelIndexRef.current = null;
        return;
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
        skipTravelIndexRef.current = null;
        return;
      }
      if (performance.now() - suppressed.releasedAt > 800) {
        suppressClickRef.current = null;
        return;
      }
      const hasPointerId =
        'pointerId' in event && typeof (event as PointerEvent).pointerId === 'number';
      const pointerId = hasPointerId ? (event as PointerEvent).pointerId : null;
      const matchesPointer = hasPointerId && pointerId === suppressed.pointerId;
      const nearRelease = performance.now() - suppressed.releasedAt < 120;
      const clickedSource =
        event.target instanceof Element &&
        Number(event.target.closest<HTMLElement>('[data-bottom-nav-index]')?.dataset.bottomNavIndex) ===
          suppressed.sourceIndex;
      if (!matchesPointer && !(nearRelease && !hasPointerId && clickedSource)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClickRef.current = null;
    };
    nav.addEventListener('click', onNativeClick, true);
    window.addEventListener('keydown', onKeyboardModalityKeyDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    motionPreference?.addEventListener('change', onMotionPreferenceChange);

    return () => {
      nav.removeEventListener('pointerdown', onPointerDown);
      nav.removeEventListener('lostpointercapture', onLostPointerCapture);
      nav.removeEventListener('dragstart', onDragStart);
      nav.removeEventListener('click', onNativeClick, true);
      window.removeEventListener('keydown', onKeyboardModalityKeyDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionPreference?.removeEventListener('change', onMotionPreferenceChange);
      removeAwaitedPointerListeners();
      cursorRefractionRef.current?.reset();
      if (gestureRef.current) finish(null, true);
      removePointerListeners();
      gestureRef.current = null;
      resetControlFeedback(true);
      if (clickSuppressionTimerRef.current) clearTimeout(clickSuppressionTimerRef.current);
    };
  }, [
    cursorRefractionRef,
    itemCount,
    navRef,
    refractionStrengthRef,
    selectionRef,
    surfaceRef,
  ]);

  return { skipTravelIndexRef };
};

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
    const crossOriginPixel = getBottomNavCrossOriginPixel(
      image,
      Math.max(0, Math.min(naturalWidth - 1, sourceX)) / naturalWidth,
      Math.max(0, Math.min(naturalHeight - 1, sourceY)) / naturalHeight,
    );
    pixelCanvas = document.createElement('canvas');
    pixelCanvas.width = 1;
    pixelCanvas.height = 1;
    pixelContext = pixelCanvas.getContext('2d', { willReadFrequently: true });
    if (!crossOriginPixel) return null;

    const opacity = Number.parseFloat(style.opacity);
    return [
      crossOriginPixel[0],
      crossOriginPixel[1],
      crossOriginPixel[2],
      crossOriginPixel[3] * (Number.isFinite(opacity) ? opacity : 1),
    ];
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
    document.addEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, scheduleSample);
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
      document.removeEventListener(BOTTOM_NAV_IMAGE_SAMPLE_READY_EVENT, scheduleSample);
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
  navRef,
  cursorDisabled,
  cursorRefractionRef,
  surfaceRef,
  selectionRef,
  skipTravelIndexRef,
  refractionStrengthRef,
}: BottomNavSurfaceProps) => {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const selectedIndexRef = useRef(activeIndex);
  const previousActiveIndexRef = useRef<number | null | undefined>(undefined);
  const travelAnimationRef = useRef<Animation | null>(null);
  const glassBaseRef = useRef<HTMLDivElement>(null);
  const refraction = useBottomNavRefraction({
    width: 64,
    height: 48,
    disabled: prefersReducedMotion,
  });
  const cursorRefraction = useBottomNavCursorRefraction({
    disabled: cursorDisabled || prefersReducedMotion,
  });

  useLayoutEffect(() => {
    selectedIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = () => setPrefersReducedMotion(media.matches);
    updatePreference();
    media.addEventListener('change', updatePreference);
    return () => media.removeEventListener('change', updatePreference);
  }, []);

  useLayoutEffect(() => {
    refractionStrengthRef.current = refraction.setStrength;
    return () => {
      if (refractionStrengthRef.current === refraction.setStrength) {
        refractionStrengthRef.current = null;
      }
    };
  }, [refraction.setStrength, refractionStrengthRef]);

  useEffect(() => {
    const nav = navRef.current;
    const surface = surfaceRef.current;
    const glassBase = glassBaseRef.current;
    if (!nav || !surface || !glassBase) return;

    const fineMouseMedia =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(any-hover: hover) and (any-pointer: fine)')
        : null;
    type CursorPoint = {
      clientX: number;
      clientY: number;
      pointerType: string;
      buttons: number;
    };
    type StyleSnapshot = {
      element: HTMLElement;
      property: string;
      value: string;
      priority: string;
    };

    let frame: number | undefined;
    let pendingPoint: CursorPoint | null = null;
    let lastPoint: CursorPoint | null = null;
    let suppressHoverUntilFreshInput = false;
    let suppressedPoint: Pick<CursorPoint, 'clientX' | 'clientY'> | null = null;
    let resumeHoverOnPointerUp = false;
    let cursorModeActive = false;
    let hoveredIcon: SVGElement | null = null;
    let navFilterSnapshot: StyleSnapshot | null = null;
    let baseBackdropSnapshot: StyleSnapshot | null = null;

    const snapshotStyle = (element: HTMLElement, property: string): StyleSnapshot => ({
      element,
      property,
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property),
    });

    const restoreStyle = (snapshot: StyleSnapshot | null) => {
      if (!snapshot) return;
      if (snapshot.value) {
        snapshot.element.style.setProperty(
          snapshot.property,
          snapshot.value,
          snapshot.priority,
        );
      } else {
        snapshot.element.style.removeProperty(snapshot.property);
      }
    };

    let runtime: BottomNavCursorRefractionRuntime | null = null;
    let sampleDeadline = 0;
    let stableFrames = 0;
    let previousGeometry: { x: number; y: number; width: number; height: number } | null = null;

    const clearPreview = () => {
      if (hoveredIcon) delete hoveredIcon.dataset.cursorPreview;
      hoveredIcon = null;
    };

    const clearReflection = () => {
      delete surface.dataset.cursorReflection;
      surface.style.removeProperty('--nav-cursor-specular-x');
      surface.style.removeProperty('--nav-cursor-specular-y');
      surface.style.removeProperty('--nav-cursor-specular-opacity');
    };

    const restoreLensPosition = () => {
      if (runtime?.isDragging) return;
      const lens = selectionRef.current;
      if (!lens) return;
      const selectedIndex = selectedIndexRef.current;
      lens.style.transition = prefersReducedMotion
        ? 'none'
        : 'left 150ms cubic-bezier(.2,0,.2,1), top 150ms cubic-bezier(.2,0,.2,1), transform 100ms cubic-bezier(.2,0,.2,1)';
      lens.style.left =
        selectedIndex === null ? '50%' : getLensLeft(selectedIndex, itemCount);
      lens.style.top = '50%';
      lens.dataset.cursorHover = 'false';
    };

    const resetCursorHover = (clearPointer = true) => {
      const hadCursorWork =
        frame !== undefined ||
        cursorModeActive ||
        hoveredIcon !== null ||
        surface.hasAttribute('data-cursor-reflection');
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
        frame = undefined;
      }
      pendingPoint = null;
      if (clearPointer) lastPoint = null;
      stableFrames = 0;
      previousGeometry = null;
      restoreLensPosition();
      clearPreview();
      clearReflection();
      delete surface.dataset.cursorMode;
      delete nav.dataset.bottomNavCursorMode;
      if (cursorModeActive) {
        restoreStyle(navFilterSnapshot);
        restoreStyle(baseBackdropSnapshot);
      }
      navFilterSnapshot = null;
      baseBackdropSnapshot = null;
      cursorModeActive = false;
      if (hadCursorWork) cursorRefraction.reset();
    };

    const suspendHoverUntilFreshInput = () => {
      if (!suppressHoverUntilFreshInput) {
        const point = pendingPoint ?? lastPoint;
        suppressedPoint = point
          ? { clientX: point.clientX, clientY: point.clientY }
          : null;
      }
      suppressHoverUntilFreshInput = true;
      resumeHoverOnPointerUp = false;
      resetCursorHover();
    };

    const setPreview = (icon: SVGElement | null, gain: number) => {
      const nextIcon = icon && gain > 0 ? icon : null;
      if (hoveredIcon !== nextIcon) {
        clearPreview();
        hoveredIcon = nextIcon;
      }
      if (hoveredIcon) hoveredIcon.dataset.cursorPreview = 'true';
    };

    const startCursorMode = () => {
      if (cursorModeActive) return;
      cursorModeActive = true;
      const lens = selectionRef.current;
      if (lens) lens.dataset.cursorHover = 'true';
      navFilterSnapshot = snapshotStyle(nav, 'filter');
      baseBackdropSnapshot = snapshotStyle(glassBase, 'backdrop-filter');
      if (cursorRefraction.enabled && !prefersReducedMotion) {
        nav.dataset.bottomNavCursorMode = 'true';
        surface.dataset.cursorMode = 'true';
      }
    };

    const updateReflection = (
      x: number,
      y: number,
      width: number,
      height: number,
      gain: number,
    ) => {
      if (prefersReducedMotion || gain <= 0 || !width || !height) {
        clearReflection();
        return;
      }
      surface.style.setProperty('--nav-cursor-specular-x', `${(x / width) * 100}%`);
      surface.style.setProperty('--nav-cursor-specular-y', `${(y / height) * 100}%`);
      surface.style.setProperty('--nav-cursor-specular-opacity', String(0.14 * gain));
      surface.dataset.cursorReflection = 'true';
    };

    const moveLensToPointer = (
      point: CursorPoint,
      navRect: DOMRect,
      immediate = false,
    ) => {
      if (point.buttons > 0 || runtime?.isDragging) return false;
      const lens = selectionRef.current;
      if (!lens) return false;
      const lensRect = lens.getBoundingClientRect();
      const lensWidth = lensRect.width || 64;
      const lensHeight = lensRect.height || 48;
      const x = Math.max(
        lensWidth / 2,
        Math.min(navRect.width - lensWidth / 2, point.clientX - navRect.left),
      );
      const y = Math.max(
        lensHeight / 2,
        Math.min(navRect.height - lensHeight / 2, point.clientY - navRect.top),
      );
      const nextLeft = `${(x / navRect.width) * 100}%`;
      const nextTop = `${(y / navRect.height) * 100}%`;
      const changed = lens.style.left !== nextLeft || lens.style.top !== nextTop;
      if (!changed) return false;
      lens.style.transition =
        immediate || prefersReducedMotion
          ? 'none'
          : 'left 150ms cubic-bezier(.2,0,.2,1), top 150ms cubic-bezier(.2,0,.2,1), transform 100ms cubic-bezier(.2,0,.2,1)';
      lens.style.left = nextLeft;
      lens.style.top = nextTop;
      return true;
    };

    const measureLens = () => {
      const navRect = nav.getBoundingClientRect();
      const visual = selectionRef.current?.firstElementChild as HTMLElement | null;
      if (!visual || !navRect.width || !navRect.height) return null;
      const rect = visual.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;

      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const localX = Math.max(0, Math.min(navRect.width, centerX - navRect.left));
      const localY = Math.max(0, Math.min(navRect.height, centerY - navRect.top));
      const coverageCandidates = Array.from(
        nav.querySelectorAll<SVGElement>('[data-bottom-nav-index] svg'),
      ).map(icon => ({
        icon,
        coverage: getRoundedCapsuleIntersectionRatio(rect, icon.getBoundingClientRect()),
      }));
      const maximumCoverage = coverageCandidates.reduce(
        (maximum, candidate) => Math.max(maximum, candidate.coverage),
        0,
      );
      const tiedCandidates = coverageCandidates.filter(
        candidate => maximumCoverage - candidate.coverage < 0.002,
      );
      const dominant =
        tiedCandidates.find(candidate => candidate.icon === hoveredIcon) ??
        tiedCandidates[0] ??
        null;
      const gain = dominant ? getCoverageGain(dominant.coverage) : 0;
      setPreview(dominant?.icon ?? null, gain);

      if (cursorRefraction.enabled && !prefersReducedMotion) {
        nav.style.setProperty('filter', `url(#${cursorRefraction.filterId})`);
        glassBase.style.setProperty(
          'backdrop-filter',
          `url(#${cursorRefraction.filterId}) blur(3px)`,
        );
        cursorRefraction.setPosition({
          x: localX,
          y: localY,
          width: navRect.width,
          height: navRect.height,
          lensWidth: rect.width,
          lensHeight: rect.height,
          strength: gain,
        });
      } else {
        cursorRefraction.reset();
      }
      updateReflection(localX, localY, navRect.width, navRect.height, gain);
      return { x: centerX, y: centerY, width: rect.width, height: rect.height };
    };

    const hasActiveLensAnimation = () => {
      const selection = selectionRef.current;
      const visual = selection?.firstElementChild;
      const selectionAnimations =
        selection && typeof selection.getAnimations === 'function'
          ? selection.getAnimations()
          : [];
      const visualAnimations =
        visual && typeof visual.getAnimations === 'function'
          ? visual.getAnimations()
          : [];
      return [
        ...selectionAnimations,
        ...visualAnimations,
        ...(travelAnimationRef.current ? [travelAnimationRef.current] : []),
      ].some(animation => animation.playState === 'running' || animation.pending);
    };

    const scheduleSampleFrame = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(runSampleFrame);
    };

    const requestLensSample = () => {
      if (!cursorModeActive) return;
      sampleDeadline = performance.now() + 600;
      stableFrames = 0;
      previousGeometry = null;
      scheduleSampleFrame();
    };

    const sampleLensNow = () => {
      if (!cursorModeActive) return;
      measureLens();
      requestLensSample();
    };

    function runSampleFrame() {
      frame = undefined;
      const point = pendingPoint;
      pendingPoint = null;
      if (point) applyPointerPoint(point);
      if (!cursorModeActive) return;

      const geometry = measureLens();
      if (!geometry) {
        resetCursorHover();
        return;
      }
      if (
        previousGeometry &&
        Math.abs(previousGeometry.x - geometry.x) < 0.1 &&
        Math.abs(previousGeometry.y - geometry.y) < 0.1 &&
        Math.abs(previousGeometry.width - geometry.width) < 0.1 &&
        Math.abs(previousGeometry.height - geometry.height) < 0.1
      ) {
        stableFrames += 1;
      } else {
        stableFrames = 0;
      }
      previousGeometry = geometry;

      const stillMoving = hasActiveLensAnimation();
      if (
        performance.now() < sampleDeadline &&
        (pendingPoint !== null || stillMoving || stableFrames < 2)
      ) {
        scheduleSampleFrame();
      }
    }

    runtime = {
      get enabled() {
        return cursorRefraction.enabled && !cursorDisabled && !prefersReducedMotion;
      },
      get filterId() {
        return cursorRefraction.filterId;
      },
      get fineMouse() {
        return fineMouseMedia?.matches === true;
      },
      get isHovering() {
        return cursorModeActive;
      },
      isDragging: false,
      setPosition: cursorRefraction.setPosition,
      sampleLensNow,
      requestLensSample,
      suspendHoverUntilFreshInput,
      reset: resetCursorHover,
    };
    cursorRefractionRef.current = runtime;

    const applyPointerPoint = (point: CursorPoint) => {
      if (
        cursorDisabled ||
        fineMouseMedia?.matches !== true ||
        point.pointerType !== 'mouse' ||
        (point.buttons > 0 && !cursorModeActive && !runtime?.isDragging)
      ) {
        resetCursorHover();
        return;
      }

      const rect = nav.getBoundingClientRect();
      const insideNav =
        rect.width > 0 &&
        rect.height > 0 &&
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom;
      if (!insideNav) {
        resetCursorHover();
        return;
      }

      const target = getBottomNavHitTargetAtPoint(nav, point.clientX, point.clientY);
      if (!target) {
        resetCursorHover();
        return;
      }

      const lens = selectionRef.current;
      const isInitiallyHiddenLens =
        lens?.dataset.idleHidden === 'true' && lens.dataset.cursorHover !== 'true';
      lastPoint = point;
      if (point.buttons === 0 && !prefersReducedMotion && isInitiallyHiddenLens) {
        const movedImmediately = moveLensToPointer(point, rect, true);
        startCursorMode();
        if (movedImmediately) requestLensSample();
        return;
      }

      startCursorMode();
      if (lens) lens.dataset.cursorHover = 'true';
      if (point.buttons === 0 && !prefersReducedMotion && moveLensToPointer(point, rect)) {
        requestLensSample();
      }
    };

    const schedulePointerPoint = (point: CursorPoint) => {
      if (fineMouseMedia?.matches !== true || point.pointerType !== 'mouse') {
        resetCursorHover();
        return;
      }
      if (point.buttons > 0 && !cursorModeActive && !runtime?.isDragging) {
        resetCursorHover();
        return;
      }
      pendingPoint = point;
      lastPoint = point;
      sampleDeadline = performance.now() + 600;
      stableFrames = 0;
      previousGeometry = null;
      scheduleSampleFrame();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (suppressHoverUntilFreshInput) {
        const movedSinceSuspend =
          !suppressedPoint ||
          event.clientX !== suppressedPoint.clientX ||
          event.clientY !== suppressedPoint.clientY;
        if (
          event.pointerType !== 'mouse' ||
          event.buttons !== 0 ||
          !movedSinceSuspend
        ) {
          return;
        }
        suppressHoverUntilFreshInput = false;
        suppressedPoint = null;
        resumeHoverOnPointerUp = false;
      }
      schedulePointerPoint({
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        buttons: event.buttons,
      });
    };
    const onPointerOver = (event: PointerEvent) => {
      if (suppressHoverUntilFreshInput) return;
      schedulePointerPoint({
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        buttons: event.buttons,
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') {
        suspendHoverUntilFreshInput();
        return;
      }
      if (
        !event.isPrimary ||
        event.button !== 0 ||
        fineMouseMedia?.matches !== true
      ) {
        return;
      }

      const rect = nav.getBoundingClientRect();
      const insideNav =
        rect.width > 0 &&
        rect.height > 0 &&
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (
        !insideNav ||
        !getBottomNavHitTargetAtPoint(nav, event.clientX, event.clientY)
      ) {
        return;
      }

      if (suppressHoverUntilFreshInput) {
        suppressHoverUntilFreshInput = false;
        suppressedPoint = null;
      }
      if (selectedIndexRef.current === null && !cursorModeActive) {
        resumeHoverOnPointerUp = true;
        return;
      }
      resumeHoverOnPointerUp = false;
      lastPoint = {
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        buttons: event.buttons,
      };
      startCursorMode();
      selectionRef.current && (selectionRef.current.dataset.cursorHover = 'true');
      requestLensSample();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (suppressHoverUntilFreshInput) return;
      if (
        event.pointerType === 'mouse' &&
        (cursorModeActive || resumeHoverOnPointerUp)
      ) {
        resumeHoverOnPointerUp = false;
        schedulePointerPoint({
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType: event.pointerType,
          buttons: 0,
        });
      }
    };
    const onPointerCancel = () => resetCursorHover();
    const onPointerBoundaryLeave = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.relatedTarget === null) {
        resetCursorHover();
      }
    };
    const onResize = () => {
      if (lastPoint && cursorModeActive) schedulePointerPoint(lastPoint);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') resetCursorHover();
    };
    const onBlur = () => resetCursorHover();
    const onFineMouseChange = (event: MediaQueryListEvent) => {
      if (!event.matches) resetCursorHover();
    };

    if (!cursorDisabled) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerover', onPointerOver, { passive: true });
      window.addEventListener('pointerdown', onPointerDown, { passive: true });
      window.addEventListener('pointerup', onPointerUp, { passive: true });
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('pointerout', onPointerBoundaryLeave);
      document.addEventListener('pointerleave', onPointerBoundaryLeave);
      window.addEventListener('resize', onResize, { passive: true });
      window.visualViewport?.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('blur', onBlur);
      document.addEventListener('visibilitychange', onVisibilityChange);
      fineMouseMedia?.addEventListener('change', onFineMouseChange);
    }
    const resizeObserver =
      !cursorDisabled && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(onResize)
        : null;
    resizeObserver?.observe(nav);

    return () => {
      resetCursorHover();
      if (cursorRefractionRef.current === runtime) cursorRefractionRef.current = null;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerover', onPointerOver);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('pointerout', onPointerBoundaryLeave);
      document.removeEventListener('pointerleave', onPointerBoundaryLeave);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      fineMouseMedia?.removeEventListener('change', onFineMouseChange);
      resizeObserver?.disconnect();
    };
  }, [
    cursorDisabled,
    cursorRefraction.enabled,
    cursorRefraction.filterId,
    cursorRefraction.reset,
    cursorRefraction.setPosition,
    cursorRefractionRef,
    itemCount,
    navRef,
    prefersReducedMotion,
    selectedIndexRef,
    selectionRef,
    surfaceRef,
  ]);

  useLayoutEffect(() => {
    const previousActiveIndex = previousActiveIndexRef.current;
    const activeIndexChanged = previousActiveIndex !== activeIndex;
    previousActiveIndexRef.current = activeIndex;
    if (activeIndexChanged) {
      const lens = selectionRef.current;
      if (lens) {
        lens.dataset.pressed = 'false';
        if (!cursorRefractionRef.current?.isHovering) {
          lens.style.transition =
            'left 300ms cubic-bezier(0.2, 0, 0.2, 1), transform 0ms';
        }
        lens.style.setProperty('--lens-scale-x', '1');
        lens.style.setProperty('--lens-scale-y', '1');
      }
      const surface = surfaceRef.current;
      if (surface) {
        surface.dataset.pressed = 'false';
        surface.style.setProperty('--nav-specular-visible', '0');
      }
    }
    const pendingTravel = skipTravelIndexRef.current;
    const skipTravel =
      activeIndexChanged && activeIndex !== null && pendingTravel === activeIndex;

    if (activeIndexChanged && pendingTravel !== null) {
      skipTravelIndexRef.current = null;
    }

    if (skipTravel) {
      travelAnimationRef.current?.cancel();
      travelAnimationRef.current = null;
      cursorRefractionRef.current?.requestLensSample();
      return;
    }

    if (
      activeIndex === null ||
      previousActiveIndex === activeIndex ||
      prefersReducedMotion
    ) {
      if (activeIndex === null || prefersReducedMotion) {
        travelAnimationRef.current?.cancel();
        travelAnimationRef.current = null;
        if (activeIndex === null) {
          cursorRefractionRef.current?.requestLensSample();
        }
      }
      return;
    }

    const visual = selectionRef.current?.firstElementChild;
    if (!visual || typeof visual.animate !== 'function') return;
    travelAnimationRef.current?.cancel();
    travelAnimationRef.current = visual.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(0.3)' }, { transform: 'scale(1)' }],
      { duration: 300, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' },
    );
    cursorRefractionRef.current?.requestLensSample();
  }, [
    activeIndex,
    cursorRefractionRef,
    prefersReducedMotion,
    selectionRef,
    skipTravelIndexRef,
    surfaceRef,
  ]);

  useEffect(
    () => () => {
      travelAnimationRef.current?.cancel();
    },
    [],
  );

  return (
    <>
      <style jsx global>{`
        .bottom-nav-action-surface {
          transform: scale(1);
        }
        [data-bottom-nav-index] svg {
          transition: color 100ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        [data-bottom-nav-index] svg[data-press-preview='true'],
        [data-bottom-nav-index] svg[data-cursor-preview='true'] {
          color: var(--color-orange-500);
          transition: color 90ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        .dark [data-bottom-nav-index] svg[data-press-preview='true'],
        .dark [data-bottom-nav-index] svg[data-cursor-preview='true'] {
          color: var(--color-orange-400);
        }
        .bottom-nav-glass-base {
          position: absolute;
          inset: 0;
          overflow: hidden;
          border-radius: inherit;
        }
        .bottom-nav-glass-base::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          pointer-events: none;
          background: radial-gradient(
            ellipse 40px 28px at var(--nav-cursor-specular-x, 50%) var(--nav-cursor-specular-y, 50%),
            rgba(255, 255, 255, var(--nav-cursor-specular-opacity, 0)),
            transparent 100%
          );
          opacity: 0;
          transition: opacity 100ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        .bottom-nav-action-surface[data-cursor-reflection='true'] .bottom-nav-glass-base::before {
          opacity: 1;
        }
        .bottom-nav-glass-base::after {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          pointer-events: none;
          background: radial-gradient(
            ellipse 54% 75% at var(--nav-specular-x, 50%) var(--nav-specular-y, 20%),
            rgba(255, 255, 255, var(--nav-specular-opacity, 0.08)),
            transparent 75%
          );
          opacity: var(--nav-specular-visible, 0);
          transition: opacity 100ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        .bottom-nav-action-surface[data-dragging='true'] .bottom-nav-glass-base::after {
          opacity: 1;
        }
        .bottom-nav-action-surface[data-cursor-mode='true'] .bottom-nav-selection {
          backdrop-filter: none !important;
        }
        .bottom-nav-selection {
          opacity: 1;
          transform: translate(-50%, -50%) scale(var(--lens-scale-x, 1), var(--lens-scale-y, 1));
          transition:
            left 300ms cubic-bezier(0.2, 0, 0.2, 1),
            top 300ms cubic-bezier(0.2, 0, 0.2, 1),
            opacity 120ms cubic-bezier(0.2, 0, 0.2, 1),
            transform 100ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        .bottom-nav-selection[data-idle-hidden='true']:not([data-cursor-hover='true']) {
          opacity: 0;
        }
        .bottom-nav-lens-visual {
          position: relative;
          display: block;
          height: 100%;
          width: 100%;
          overflow: hidden;
          border-radius: inherit;
        }
        .bottom-nav-lens-visual::after {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          pointer-events: none;
          background: radial-gradient(
            ellipse 52% 72% at var(--lens-specular-x, 50%) var(--lens-specular-y, 24%),
            rgba(255, 255, 255, var(--lens-specular-opacity, 0.08)),
            transparent 72%
          );
          opacity: 0;
          transition: opacity 100ms cubic-bezier(0.2, 0, 0.2, 1);
        }
        .bottom-nav-selection[data-pressed='true'] .bottom-nav-lens-visual::after,
        .bottom-nav-selection[data-dragging='true'] .bottom-nav-lens-visual::after {
          opacity: 1;
        }
        @media (prefers-reduced-motion: reduce) {
          [data-bottom-nav-index] svg,
          [data-bottom-nav-index] svg[data-press-preview='true'],
          [data-bottom-nav-index] svg[data-cursor-preview='true'] {
            transition: none;
          }
          .bottom-nav-action-surface[data-cursor-reflection='true'] .bottom-nav-glass-base::before {
            opacity: 0;
          }
          .bottom-nav-selection {
            transition: none;
            transform: translate(-50%, -50%) scale(1);
          }
          .bottom-nav-glass-base::after,
          .bottom-nav-lens-visual::after {
            transition: none;
          }
          .bottom-nav-action-surface[data-pressed='true'] .bottom-nav-glass-base::after,
          .bottom-nav-action-surface[data-dragging='true'] .bottom-nav-glass-base::after,
          .bottom-nav-selection[data-pressed='true'] .bottom-nav-lens-visual::after,
          .bottom-nav-selection[data-dragging='true'] .bottom-nav-lens-visual::after {
            opacity: 0.2;
          }
        }
      `}</style>
      <div
        ref={surfaceRef}
        data-testid={`${testIdPrefix}-surface`}
        data-action-pressed={isActionPressed}
        data-dragging="false"
        data-refraction-enabled={refraction.enabled}
        aria-hidden="true"
        className="bottom-nav-action-surface pointer-events-none absolute inset-0 overflow-visible rounded-full"
      >
        {refraction.defs}
        <svg
          aria-hidden="true"
          focusable="false"
          width="0"
          height="0"
          className="pointer-events-none absolute h-0 w-0 overflow-hidden"
        >
          <defs>{cursorRefraction.defs}</defs>
        </svg>
        <div
          ref={glassBaseRef}
          className="bottom-nav-glass-base border border-black/[0.08] bg-white/[0.025] shadow-[0_3px_14px_rgba(15,23,42,0.1),inset_0_1px_0_rgba(255,255,255,0.2)] backdrop-blur-[3px] dark:border-white/[0.12] dark:bg-white/[0.025] dark:shadow-[0_3px_14px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.09)]"
        />
        <span
          ref={selectionRef}
          data-testid={`${testIdPrefix}-selection`}
          data-active-index={activeIndex ?? undefined}
          data-idle-hidden={activeIndex === null ? 'true' : undefined}
          data-pressed="false"
          data-dragging="false"
          aria-hidden="true"
          className="bottom-nav-selection absolute left-1/2 top-1/2 h-12 rounded-full"
          style={{
            width: `calc(${100 / itemCount}% - 8px)`,
            maxWidth: '64px',
            backdropFilter: refraction.enabled
              ? `url(#${refraction.filterId}) blur(3px)`
              : undefined,
          }}
        >
          <span
            key={activeIndex ?? 'cursor-lens'}
            className="bottom-nav-lens-visual border border-black/[0.035] bg-black/[0.045] shadow-[inset_0_1px_1px_rgba(255,255,255,0.18)] dark:border-white/[0.045] dark:bg-white/[0.065] dark:shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]"
          />
        </span>
      </div>
    </>
  );
};

export default BottomNavSurface;
