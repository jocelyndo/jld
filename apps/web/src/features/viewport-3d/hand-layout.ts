// © 2026 JLD. Bảo lưu mọi quyền.
import type { HoloGestureKind, PoseKind } from '@jld/gesture-engine';

export type LegendColorKey = 'point' | 'pinch' | 'zoom' | 'delete' | 'none';
export type Hand2DStateKey = 'idle' | 'point' | 'pinch' | 'zoom' | 'delete';
export type HandOverlayTheme = 'dark' | 'light';

export interface Hand2DColorInput {
  readonly pose: PoseKind;
  readonly gestureKind: HoloGestureKind;
  readonly isPrimaryHand: boolean;
  readonly isTwoHandZoom: boolean;
  readonly enableRotate?: boolean;
  readonly lockout?: boolean;
  readonly cornerDeleteArmed?: boolean;
  readonly theme?: HandOverlayTheme;
}

export interface Hand2DVisualStyle {
  readonly state: Hand2DStateKey;
  readonly active: boolean;
  readonly strokeHex: string;
  readonly jointFillHex: string;
}

export interface ContainRect {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly drawWidth: number;
  readonly drawHeight: number;
}

export interface SlotPalmSnapshot {
  readonly active: boolean;
  readonly palmX: number;
  readonly palmY: number;
}

export interface HandPalmInput {
  readonly handedness: 'Left' | 'Right';
  readonly palmX: number;
  readonly palmY: number;
}

export const SLOT_MATCH_MAX_DIST = 0.25;

// Bảng màu tay 2D tường minh:
// - Mặc định (Idle / hover chưa kích hoạt cử chỉ): Vàng sáng #FACC15
// - Khi sử dụng cử chỉ: đổi màu đúng trạng thái
export const COLOR_HAND_IDLE_YELLOW = '#FACC15';
export const COLOR_HAND_POINT_CYAN = '#38BDF8';
export const COLOR_HAND_PINCH_PURPLE = '#A855F7';
export const COLOR_HAND_ZOOM_EMERALD = '#34D399';
export const COLOR_HAND_DELETE_ORANGE = '#FF5722';

const STATE_COLOR_SPEC: Readonly<
  Record<Hand2DStateKey, { readonly strokeHex: string; readonly jointFillHex: string }>
> = {
  idle: { strokeHex: COLOR_HAND_IDLE_YELLOW, jointFillHex: '#FEF08A' },
  point: { strokeHex: COLOR_HAND_POINT_CYAN, jointFillHex: '#FFFFFF' },
  pinch: { strokeHex: COLOR_HAND_PINCH_PURPLE, jointFillHex: '#FFFFFF' },
  zoom: { strokeHex: COLOR_HAND_ZOOM_EMERALD, jointFillHex: '#FFFFFF' },
  delete: { strokeHex: COLOR_HAND_DELETE_ORANGE, jointFillHex: '#FFEDD5' },
};

function buildHand2DStyle(state: Hand2DStateKey): Hand2DVisualStyle {
  const spec = STATE_COLOR_SPEC[state];
  return {
    state,
    active: state !== 'idle',
    strokeHex: spec.strokeHex,
    jointFillHex: spec.jointFillHex,
  };
}

/** Tính khung hiển thị object-fit: contain giữ trọn 100% cảm biến webcam (không crop mép/góc). */
export function computeContainRect(
  videoWidth: number,
  videoHeight: number,
  stageWidth: number,
  stageHeight: number,
): ContainRect {
  if (videoWidth <= 0 || videoHeight <= 0 || stageWidth <= 0 || stageHeight <= 0) {
    return { offsetX: 0, offsetY: 0, drawWidth: stageWidth, drawHeight: stageHeight };
  }
  const scale = Math.min(stageWidth / videoWidth, stageHeight / videoHeight);
  const drawWidth = videoWidth * scale;
  const drawHeight = videoHeight * scale;
  return {
    offsetX: (stageWidth - drawWidth) * 0.5,
    offsetY: (stageHeight - drawHeight) * 0.5,
    drawWidth,
    drawHeight,
  };
}

/**
 * Bảng màu trạng thái khung xương tay 2D (1-pass siêu nhẹ):
 * - Idle / hover chưa kích hoạt / tay phụ nghỉ / lockout → Vàng sáng (#FACC15)
 * - Active → Đúng màu cử chỉ (zoom 2 tay, gạt góc xóa, chụm xoay, kéo/chọn)
 */
export function resolveHand2DStyle(input: Hand2DColorInput): Hand2DVisualStyle {
  const allowRotate = input.enableRotate !== false;

  if (input.isTwoHandZoom || input.gestureKind === 'two_hand_zoom') {
    return buildHand2DStyle('zoom');
  }
  if (!input.isPrimaryHand) {
    return buildHand2DStyle('idle');
  }
  if (
    input.gestureKind === 'corner_delete' ||
    (input.gestureKind === 'point_carry' && Boolean(input.cornerDeleteArmed))
  ) {
    return buildHand2DStyle('delete');
  }
  if (
    input.gestureKind === 'pinch_rotate' ||
    (input.pose === 'pinch' && !input.lockout && allowRotate)
  ) {
    return buildHand2DStyle('pinch');
  }
  if (input.gestureKind === 'dwell' || input.gestureKind === 'point_carry') {
    return buildHand2DStyle('point');
  }
  return buildHand2DStyle('idle');
}

/** Ánh xạ trạng thái cử chỉ sang khóa thanh chú thích màu dưới màn hình. */
export function resolveLegendKey(
  gestureKind: HoloGestureKind,
  primaryPose: PoseKind,
  enableRotate = true,
  lockout = false,
): LegendColorKey {
  if (gestureKind === 'corner_delete') {
    return 'delete';
  }
  if (gestureKind === 'two_hand_zoom') {
    return 'zoom';
  }
  if (gestureKind === 'pinch_rotate') {
    return 'pinch';
  }
  if (gestureKind === 'dwell' || gestureKind === 'point_carry') {
    return 'point';
  }
  if (primaryPose === 'pinch' && !lockout && enableRotate) {
    return 'pinch';
  }
  return 'none';
}

function isotropicPalmDist(
  hand: HandPalmInput,
  slot: SlotPalmSnapshot,
  safeAspect: number,
): number {
  return Math.hypot(hand.palmX - slot.palmX, (hand.palmY - slot.palmY) / safeAspect);
}

export function assignHandSlots(
  hands: readonly HandPalmInput[],
  slots: readonly [SlotPalmSnapshot, SlotPalmSnapshot],
  aspectRatio = 1,
): readonly [number, number] {
  if (hands.length === 0) {
    return [-1, -1];
  }
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio >= 0.1 && aspectRatio <= 10 ? aspectRatio : 1;
  const s0 = slots[0];
  const s1 = slots[1];

  if (hands.length === 1) {
    const h0 = hands[0];
    if (!h0) {
      return [-1, -1];
    }
    let targetSlotIdx = h0.handedness === 'Left' ? 0 : 1;
    if (s0.active && !s1.active && isotropicPalmDist(h0, s0, safeAspect) < SLOT_MATCH_MAX_DIST) {
      targetSlotIdx = 0;
    } else if (
      s1.active &&
      !s0.active &&
      isotropicPalmDist(h0, s1, safeAspect) < SLOT_MATCH_MAX_DIST
    ) {
      targetSlotIdx = 1;
    }
    return [targetSlotIdx, -1];
  }

  const h0 = hands[0];
  const h1 = hands[1];
  if (!h0 || !h1) {
    return [-1, -1];
  }

  if (s0.active && s1.active) {
    const keepDist = isotropicPalmDist(h0, s0, safeAspect) + isotropicPalmDist(h1, s1, safeAspect);
    const swapDist = isotropicPalmDist(h0, s1, safeAspect) + isotropicPalmDist(h1, s0, safeAspect);
    return swapDist < keepDist ? [1, 0] : [0, 1];
  }

  if (s0.active !== s1.active) {
    const activeIdx = s0.active ? 0 : 1;
    const inactiveIdx = activeIdx === 0 ? 1 : 0;
    const activeSlot = activeIdx === 0 ? s0 : s1;
    const d0 = isotropicPalmDist(h0, activeSlot, safeAspect);
    const d1 = isotropicPalmDist(h1, activeSlot, safeAspect);
    if (Math.min(d0, d1) < SLOT_MATCH_MAX_DIST) {
      return d0 <= d1 ? [activeIdx, inactiveIdx] : [inactiveIdx, activeIdx];
    }
  }

  const idx0 = h0.handedness === 'Left' ? 0 : 1;
  return [idx0, idx0 === 0 ? 1 : 0];
}
