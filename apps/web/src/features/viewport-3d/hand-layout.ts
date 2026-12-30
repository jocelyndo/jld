// © 2026 JLD. Bảo lưu mọi quyền.
import type { ActionLock, HoloGestureKind, PoseKind } from '@jld/gesture-engine';

export type TipAccentKind = 'none' | 'point' | 'pinch' | 'zoom' | 'brake';
export type LegendColorKey = 'point' | 'pinch' | 'zoom' | 'brake' | 'none';

export interface TipAccentVisual {
  readonly kind: TipAccentKind;
  readonly colorHex: number | null;
  readonly active: boolean;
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

export interface ArCursorVisual {
  readonly showHandMesh: boolean;
  readonly showArCursor: boolean;
  readonly isEngaged: boolean;
  readonly ringScale: number;
  readonly coreScale: number;
  readonly colorHex: number;
}

export const HAND_VISUAL_SCALE = 0.46;
export const MIN_VISUAL_PALM_SPAN = 0.22;
export const MAX_VISUAL_PALM_SPAN = 0.52;
export const DEFAULT_VISUAL_PALM_SPAN = 0.34;
export const PALM_HALF_THICKNESS_RATIO = 0.044;
export const BONE_TOP_RADIUS_RATIO = 0.86;

export const AR_CURSOR_IDLE_SCALE = 1.0;
export const AR_CURSOR_ACTIVE_SCALE = 0.64;
export const AR_CURSOR_CORE_IDLE_SCALE = 0.42;
export const AR_CURSOR_CORE_ACTIVE_SCALE = 1.0;

// Bán kính khớp thon mảnh theo giải phẫu, cặp khớp liền kề ngón có tỷ lệ rB/rA ∈ [0.85, 0.87]
// khớp với BONE_TOP_RADIUS_RATIO = 0.86 để liền khối mượt mà không lộ vết chồng khớp.
export const JOINT_RADIUS_FACTOR: readonly number[] = [
  0.068, // 0: cổ tay
  0.06, 0.052, 0.045, 0.039, // 1..4: ngón cái
  0.056, 0.048, 0.041, 0.035, // 5..8: ngón trỏ
  0.058, 0.05, 0.043, 0.037, // 9..12: ngón giữa
  0.053, 0.046, 0.04, 0.034, // 13..16: ngón áp út
  0.048, 0.041, 0.035, 0.03, // 17..20: ngón út
];

// 15 đoạn xương ngón tay (bỏ các thanh rỗng chữ V trong lòng bàn tay).
export const FINGER_BONE_CONNECTIONS: readonly (readonly [number, number])[] = [
  [1, 2],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [7, 8],
  [9, 10],
  [10, 11],
  [11, 12],
  [13, 14],
  [14, 15],
  [15, 16],
  [17, 18],
  [18, 19],
  [19, 20],
];

// Chu vi lòng bàn tay liền mạch nối cổ tay (0), gốc ngón cái (1, 2) và 4 gốc MCP (5, 9, 13, 17).
export const PALM_PERIMETER_INDICES: readonly number[] = [0, 1, 2, 5, 9, 13, 17];
export const PALM_PERIMETER_COUNT = 7;
export const PALM_VERTS_PER_HAND = PALM_PERIMETER_COUNT * 2 + 2; // 16 đỉnh: 7 trước + 7 sau + 2 tâm
export const PALM_INDICES_PER_HAND = PALM_PERIMETER_COUNT * 12; // 28 tam giác * 3 = 84 chỉ số

// Bảng màu Hologram XR tinh tế: thân trắng băng / cyan nhạt đồng nhất, chỉ nhấn màu nhẹ ở đầu ngón.
export const COLOR_HOLO_BODY_DARK = 0xdcf4ff;
export const COLOR_HOLO_BODY_LIGHT = 0xc5e1f7;
export const COLOR_HOLO_PALM_DARK = 0xcbeafa;
export const COLOR_HOLO_PALM_LIGHT = 0xb5d6f2;
export const COLOR_ACCENT_POINT = 0x38bdf8;
export const COLOR_ACCENT_PINCH = 0xc084fc;
export const COLOR_ACCENT_ZOOM = 0x34d399;
export const COLOR_ACCENT_BRAKE = 0xfb7185;
export const COLOR_CURSOR_IDLE = 0xe0f2fe;

export function buildPalmIndices(maxHands: number): Uint16Array {
  const safeHands = Math.max(0, Math.floor(maxHands));
  const indices = new Uint16Array(safeHands * PALM_INDICES_PER_HAND);
  let cursor = 0;

  for (let h = 0; h < safeHands; h += 1) {
    const base = h * PALM_VERTS_PER_HAND;
    const frontCenter = base + PALM_PERIMETER_COUNT * 2;
    const backCenter = frontCenter + 1;

    for (let i = 0; i < PALM_PERIMETER_COUNT; i += 1) {
      const next = (i + 1) % PALM_PERIMETER_COUNT;
      const fi = base + i;
      const fn = base + next;
      const bi = base + PALM_PERIMETER_COUNT + i;
      const bn = base + PALM_PERIMETER_COUNT + next;

      // Mặt trước (+normal): CCW nhìn từ phía +palmNormal
      indices[cursor] = frontCenter;
      indices[cursor + 1] = fi;
      indices[cursor + 2] = fn;
      cursor += 3;

      // Mặt sau (-normal): CCW nhìn từ phía -palmNormal
      indices[cursor] = backCenter;
      indices[cursor + 1] = bn;
      indices[cursor + 2] = bi;
      cursor += 3;

      // Viền cạnh nối mặt trước và mặt sau (pháp tuyến hướng tâm ra ngoài)
      indices[cursor] = fi;
      indices[cursor + 1] = bi;
      indices[cursor + 2] = bn;
      cursor += 3;

      indices[cursor] = fi;
      indices[cursor + 1] = bn;
      indices[cursor + 2] = fn;
      cursor += 3;
    }
  }

  return indices;
}

export function computeVisualPalmSpan(rawWorldPalmSpan: number): number {
  if (!Number.isFinite(rawWorldPalmSpan) || rawWorldPalmSpan <= 0) {
    return DEFAULT_VISUAL_PALM_SPAN;
  }
  const scaled = rawWorldPalmSpan * HAND_VISUAL_SCALE;
  return Math.min(MAX_VISUAL_PALM_SPAN, Math.max(MIN_VISUAL_PALM_SPAN, scaled));
}

export function resolveLegendKey(
  gestureKind: HoloGestureKind,
  primaryPose: PoseKind,
  actionLock: ActionLock,
  lockout = false,
): LegendColorKey {
  if (gestureKind === 'two_hand_zoom') {
    return 'zoom';
  }
  if (
    gestureKind === 'hover' ||
    gestureKind === 'dwell' ||
    gestureKind === 'point_carry' ||
    gestureKind === 'flick'
  ) {
    return 'point';
  }
  if (gestureKind === 'pinch_rotate') {
    return 'pinch';
  }
  if (gestureKind === 'brake' || primaryPose === 'open') {
    return 'brake';
  }
  if (primaryPose === 'point') {
    return 'point';
  }
  if (primaryPose === 'pinch') {
    if (lockout) {
      return 'none';
    }
    return actionLock === 'auto' || actionLock === 'rotate' ? 'pinch' : 'none';
  }
  return 'none';
}

export function resolveTipAccent(
  pose: PoseKind,
  gestureKind: HoloGestureKind,
  isTwoHandZoom: boolean,
  actionLock: ActionLock,
  lockout = false,
): TipAccentVisual {
  if (isTwoHandZoom || gestureKind === 'two_hand_zoom') {
    return { kind: 'zoom', colorHex: COLOR_ACCENT_ZOOM, active: true };
  }
  if (pose === 'pinch' || gestureKind === 'pinch_rotate') {
    if (gestureKind !== 'pinch_rotate' && lockout) {
      return { kind: 'none', colorHex: null, active: false };
    }
    if (actionLock === 'auto' || actionLock === 'rotate') {
      return { kind: 'pinch', colorHex: COLOR_ACCENT_PINCH, active: true };
    }
    return { kind: 'none', colorHex: null, active: false };
  }
  if (
    pose === 'point' ||
    gestureKind === 'dwell' ||
    gestureKind === 'point_carry' ||
    gestureKind === 'flick'
  ) {
    return { kind: 'point', colorHex: COLOR_ACCENT_POINT, active: true };
  }
  if (pose === 'open' || gestureKind === 'brake') {
    return { kind: 'brake', colorHex: COLOR_ACCENT_BRAKE, active: true };
  }
  return { kind: 'none', colorHex: null, active: false };
}

export function resolveArCursorVisual(
  arCameraActive: boolean,
  pose: PoseKind,
  gestureKind: HoloGestureKind,
  isTwoHandZoom: boolean,
  actionLock: ActionLock,
  lockout = false,
): ArCursorVisual {
  const accent = resolveTipAccent(pose, gestureKind, isTwoHandZoom, actionLock, lockout);
  const isEngaged =
    isTwoHandZoom ||
    gestureKind === 'two_hand_zoom' ||
    gestureKind === 'pinch_rotate' ||
    gestureKind === 'dwell' ||
    gestureKind === 'point_carry' ||
    (pose === 'pinch' && accent.active);

  return {
    showHandMesh: !arCameraActive,
    showArCursor: arCameraActive,
    isEngaged,
    ringScale: isEngaged ? AR_CURSOR_ACTIVE_SCALE : AR_CURSOR_IDLE_SCALE,
    coreScale: isEngaged ? AR_CURSOR_CORE_ACTIVE_SCALE : AR_CURSOR_CORE_IDLE_SCALE,
    colorHex: accent.colorHex ?? COLOR_CURSOR_IDLE,
  };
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
