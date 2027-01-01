// © 2026 JLD. Bảo lưu mọi quyền.
import type { Command, ObjectId } from '@jld/gesture-engine';

interface PointerPoint {
  readonly x: number;
  readonly y: number;
}

export interface PointerBindingOptions {
  readonly onCommand: (cmd: Command) => void;
  readonly onPick?: (clientX: number, clientY: number) => ObjectId | null;
}

const WHEEL_ZOOM_SENSITIVITY = 0.0014;
const MIN_ZOOM_STEP = 0.5;
const MAX_ZOOM_STEP = 2.0;

/** Gắn điều khiển chuột & cảm ứng dự phòng (click chọn hình, kéo xoay, Shift/chuột phải di chuyển, cuộn zoom). */
export function bindPointerInput(element: HTMLElement, options: PointerBindingOptions): () => void {
  const { onCommand, onPick } = options;
  const previousTouchAction = element.style.touchAction;
  element.style.touchAction = 'none';

  const pointers = new Map<number, PointerPoint>();
  let lastPinchDist = 0;
  let wasTwoFinger = false;
  let dragMode: 'rotate' | 'move' = 'rotate';
  let activeDragId: ObjectId | null = null;
  let didDrag = false;

  const getScaleDimension = (): number =>
    Math.max(200, Math.min(element.clientWidth || 400, element.clientHeight || 400));

  const computeTwoPointerDistance = (): number => {
    const list = [...pointers.values()];
    const p0 = list[0];
    const p1 = list[1];
    if (!p0 || !p1) {
      return 0;
    }
    return Math.hypot(p1.x - p0.x, p1.y - p0.y);
  };

  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  const onPointerDown = (event: PointerEvent): void => {
    element.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.size === 1) {
      wasTwoFinger = false;
      didDrag = false;
      activeDragId = onPick?.(event.clientX, event.clientY) ?? null;
      dragMode = event.button === 2 || event.shiftKey ? 'move' : 'rotate';
    } else if (pointers.size === 2) {
      wasTwoFinger = true;
      lastPinchDist = computeTwoPointerDistance();
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    const prev = pointers.get(event.pointerId);
    if (!prev) {
      return;
    }
    const next: PointerPoint = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, next);

    if (pointers.size >= 2) {
      const dist = computeTwoPointerDistance();
      if (lastPinchDist > 1 && dist > 1) {
        const factor = Math.min(MAX_ZOOM_STEP, Math.max(MIN_ZOOM_STEP, dist / lastPinchDist));
        onCommand({ kind: 'zoom', factor });
      }
      lastPinchDist = dist;
      return;
    }

    const width = Math.max(1, element.clientWidth);
    const height = Math.max(1, element.clientHeight);

    if (dragMode === 'move' && activeDragId !== null) {
      const dx = (next.x - prev.x) / width;
      const dy = (next.y - prev.y) / height;
      if (dx === 0 && dy === 0) {
        return;
      }
      didDrag = true;
      onCommand({ kind: 'move', id: activeDragId, dx, dy });
      return;
    }

    const dim = getScaleDimension();
    const dx = (next.x - prev.x) / dim;
    const dy = (next.y - prev.y) / dim;
    if (dx === 0 && dy === 0) {
      return;
    }
    didDrag = true;
    onCommand(
      activeDragId !== null
        ? { kind: 'rotate', id: activeDragId, dx, dy }
        : { kind: 'rotate', dx, dy },
    );
  };

  const endPointer = (event: PointerEvent): void => {
    if (!pointers.has(event.pointerId)) {
      return;
    }
    pointers.delete(event.pointerId);
    if (element.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId);
    }

    if (pointers.size === 0) {
      if (!wasTwoFinger && didDrag) {
        onCommand(
          activeDragId !== null ? { kind: 'release', id: activeDragId } : { kind: 'release' },
        );
      }
      lastPinchDist = 0;
      wasTwoFinger = false;
      didDrag = false;
      activeDragId = null;
    } else if (pointers.size === 1) {
      lastPinchDist = 0;
    }
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const rawFactor = Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY);
    const factor = Math.min(MAX_ZOOM_STEP, Math.max(MIN_ZOOM_STEP, rawFactor));
    onCommand({ kind: 'zoom', factor });
  };

  element.addEventListener('contextmenu', onContextMenu);
  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', endPointer);
  element.addEventListener('pointercancel', endPointer);
  element.addEventListener('wheel', onWheel, { passive: false });

  return () => {
    element.style.touchAction = previousTouchAction;
    element.removeEventListener('contextmenu', onContextMenu);
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', endPointer);
    element.removeEventListener('pointercancel', endPointer);
    element.removeEventListener('wheel', onWheel);
  };
}
