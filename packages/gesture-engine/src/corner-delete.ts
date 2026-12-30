// © 2026 JLD. Bảo lưu mọi quyền.
import { sanitizeAspectRatio } from './pose';
import type { CornerDeleteHint, CornerDeleteMode, DeleteCorner, ScreenPoint } from './types';

export const CORNER_DRAG_ENTER_RADIUS = 0.24;
export const CORNER_DRAG_EXIT_RADIUS = 0.275;
export const CORNER_PROXIMITY_RAMP_RADIUS = 0.42;
export const CORNER_FLICK_MIN_SPEED = 0.92;
export const CORNER_FLICK_MIN_TRAVEL = 0.095;
export const CORNER_FLICK_MIN_AXIS_SPEED = 0.22;
export const CORNER_FLICK_MAX_ANGLE_DEG = 26;
export const DELETE_COOLDOWN_MS = 1200;

const CORNER_FLICK_MIN_COS = Math.cos((CORNER_FLICK_MAX_ANGLE_DEG * Math.PI) / 180);
const MIN_VECTOR_EPSILON = 1e-5;
const STANDBY_CORNER_INTENSITY = 0.22;
const COOLDOWN_CORNER_INTENSITY = 0.12;

export const IDLE_CORNER_DELETE_HINT: CornerDeleteHint = {
  active: false,
  targetCorner: null,
  mode: null,
  leftIntensity: 0,
  rightIntensity: 0,
};

export interface CornerFlickInput {
  readonly origin: ScreenPoint;
  readonly vx: number;
  readonly vy: number;
  readonly travelX: number;
  readonly travelY: number;
  readonly aspectRatio?: number;
}

export interface CornerFlickMatch {
  readonly corner: DeleteCorner;
  readonly alignment: number;
  readonly speedMinSide: number;
}

export interface CornerDeleteHintInput {
  readonly active: boolean;
  readonly point: ScreenPoint | null;
  readonly armedCorner: DeleteCorner | null;
  readonly flickCorner: DeleteCorner | null;
  readonly inCooldown: boolean;
  readonly aspectRatio?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/** Tỷ lệ quy đổi hệ tọa độ chuẩn hóa [0..1] sang đơn vị cạnh ngắn màn hình (minSide). */
export function toMinSideScale(aspectRatio?: number): { readonly sx: number; readonly sy: number } {
  const safeAspect = sanitizeAspectRatio(aspectRatio);
  return safeAspect >= 1 ? { sx: safeAspect, sy: 1 } : { sx: 1, sy: 1 / safeAspect };
}

/** Khoảng cách Euclid trong hệ minSide từ điểm tới góc Dưới-Trái (0, 1) hoặc Dưới-Phải (1, 1). */
export function cornerDistanceMinSide(
  point: ScreenPoint,
  corner: DeleteCorner,
  aspectRatio = 1,
): number {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return Number.POSITIVE_INFINITY;
  }
  const { sx, sy } = toMinSideScale(aspectRatio);
  const cx = corner === 'bottom_left' ? 0 : sx;
  const cy = sy;
  return Math.hypot(point.x * sx - cx, point.y * sy - cy);
}

/** Trễ Schmitt (Hysteresis) xác định góc hủy đang được giữ bởi thao tác kéo vào góc. */
export function updateDragCornerArm(
  point: ScreenPoint,
  prevArmed: DeleteCorner | null,
  aspectRatio = 1,
): DeleteCorner | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return null;
  }
  if (
    prevArmed !== null &&
    cornerDistanceMinSide(point, prevArmed, aspectRatio) <= CORNER_DRAG_EXIT_RADIUS
  ) {
    return prevArmed;
  }
  const dLeft = cornerDistanceMinSide(point, 'bottom_left', aspectRatio);
  const dRight = cornerDistanceMinSide(point, 'bottom_right', aspectRatio);
  const inLeft = dLeft <= CORNER_DRAG_ENTER_RADIUS;
  const inRight = dRight <= CORNER_DRAG_ENTER_RADIUS;
  if (inLeft && inRight) {
    return dLeft <= dRight ? 'bottom_left' : 'bottom_right';
  }
  if (inLeft) {
    return 'bottom_left';
  }
  if (inRight) {
    return 'bottom_right';
  }
  return null;
}

/** Nhận diện cú gạt nhanh theo vector hướng thẳng về 1 trong 2 góc dưới mà không cần chạm mép. */
export function detectCornerVelocityFlick(input: CornerFlickInput): CornerFlickMatch | null {
  const { origin, vx, vy, travelX, travelY, aspectRatio } = input;
  if (
    !Number.isFinite(origin.x) ||
    !Number.isFinite(origin.y) ||
    !Number.isFinite(vx) ||
    !Number.isFinite(vy) ||
    !Number.isFinite(travelX) ||
    !Number.isFinite(travelY)
  ) {
    return null;
  }

  const { sx, sy } = toMinSideScale(aspectRatio);
  const vxIso = vx * sx;
  const vyIso = vy * sy;
  const speedMinSide = Math.hypot(vxIso, vyIso);
  if (speedMinSide < CORNER_FLICK_MIN_SPEED) {
    return null;
  }

  const travelMinSide = Math.hypot(travelX * sx, travelY * sy);
  if (travelMinSide < CORNER_FLICK_MIN_TRAVEL) {
    return null;
  }

  if (vyIso <= CORNER_FLICK_MIN_AXIS_SPEED || Math.abs(vxIso) <= CORNER_FLICK_MIN_AXIS_SPEED) {
    return null;
  }

  const corner: DeleteCorner = vxIso < 0 ? 'bottom_left' : 'bottom_right';
  const targetX = corner === 'bottom_left' ? 0 : sx;
  const targetY = sy;
  const dirX = targetX - origin.x * sx;
  const dirY = targetY - origin.y * sy;
  const dist = Math.hypot(dirX, dirY);
  if (dist < MIN_VECTOR_EPSILON) {
    return { corner, alignment: 1, speedMinSide };
  }

  const alignment = (vxIso * dirX + vyIso * dirY) / (speedMinSide * dist);
  if (alignment < CORNER_FLICK_MIN_COS) {
    return null;
  }

  return { corner, alignment, speedMinSide };
}

/** Kiểm tra cửa sổ hồi chiêu chống xóa kép liên tiếp 2 hình. */
export function isInDeleteCooldown(
  lastDeleteMs: number | null,
  nowMs: number,
  cooldownMs = DELETE_COOLDOWN_MS,
): boolean {
  if (
    lastDeleteMs === null ||
    !Number.isFinite(lastDeleteMs) ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(cooldownMs) ||
    cooldownMs <= 0
  ) {
    return false;
  }
  const elapsed = nowMs - lastDeleteMs;
  return elapsed >= 0 && elapsed < cooldownMs;
}

/** Tính gợi ý hiển thị vòng cung năng lượng góc hủy cho HUD Overlay (thuần xác định). */
export function computeCornerDeleteHint(input: CornerDeleteHintInput): CornerDeleteHint {
  if (!input.active || input.point === null) {
    return IDLE_CORNER_DELETE_HINT;
  }
  if (input.inCooldown) {
    return {
      active: true,
      targetCorner: null,
      mode: null,
      leftIntensity: COOLDOWN_CORNER_INTENSITY,
      rightIntensity: COOLDOWN_CORNER_INTENSITY,
    };
  }

  const rampSpan = Math.max(1e-4, CORNER_PROXIMITY_RAMP_RADIUS - CORNER_DRAG_ENTER_RADIUS);
  const dLeft = cornerDistanceMinSide(input.point, 'bottom_left', input.aspectRatio);
  const dRight = cornerDistanceMinSide(input.point, 'bottom_right', input.aspectRatio);

  let leftIntensity =
    STANDBY_CORNER_INTENSITY +
    0.58 * clamp01((CORNER_PROXIMITY_RAMP_RADIUS - dLeft) / rampSpan);
  let rightIntensity =
    STANDBY_CORNER_INTENSITY +
    0.58 * clamp01((CORNER_PROXIMITY_RAMP_RADIUS - dRight) / rampSpan);

  let targetCorner: DeleteCorner | null = null;
  let mode: CornerDeleteMode | null = null;

  if (input.armedCorner !== null) {
    targetCorner = input.armedCorner;
    mode = 'drag';
  } else if (input.flickCorner !== null) {
    targetCorner = input.flickCorner;
    mode = 'flick';
  }

  if (targetCorner === 'bottom_left') {
    leftIntensity = 1;
  } else if (targetCorner === 'bottom_right') {
    rightIntensity = 1;
  }

  return {
    active: true,
    targetCorner,
    mode,
    leftIntensity,
    rightIntensity,
  };
}
