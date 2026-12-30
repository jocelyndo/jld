// © 2026 JLD. Bảo lưu mọi quyền.
import {
  LEAD_TIME_GAIN,
  type ActionLock,
  type HoloGestureKind,
  type PoseKind,
} from '@jld/gesture-engine';

export type TipAccentKind = 'none' | 'point' | 'pinch' | 'zoom' | 'brake';
export type LegendColorKey = 'point' | 'pinch' | 'zoom' | 'brake' | 'delete' | 'none';
export type Hand2DStateKey = 'idle' | 'point' | 'pinch' | 'zoom' | 'brake' | 'delete';
export type HandOverlayTheme = 'dark' | 'light';

export interface Hand2DColorInput {
  readonly pose: PoseKind;
  readonly gestureKind: HoloGestureKind;
  readonly isPrimaryHand: boolean;
  readonly isTwoHandZoom: boolean;
  readonly actionLock: ActionLock;
  readonly lockout?: boolean;
  readonly brakeActive?: boolean;
  readonly cornerDeleteArmed?: boolean;
  readonly theme?: HandOverlayTheme;
}

export interface Hand2DVisualStyle {
  readonly state: Hand2DStateKey;
  readonly active: boolean;
  readonly strokeHex: string;
  readonly casingRgba: string;
  readonly glowRgba: string;
  readonly palmFillRgba: string;
  readonly jointFillHex: string;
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

// Bảng màu trạng thái tay 2D tường minh:
// - Mặc định (Idle / hover chưa kích hoạt cử chỉ): Vàng sáng #FACC15
// - Khi sử dụng cử chỉ: tự chuyển đúng màu của từng cử chỉ
export const COLOR_HAND_IDLE_YELLOW = '#FACC15';
export const COLOR_HAND_POINT_CYAN = '#38BDF8';
export const COLOR_HAND_PINCH_PURPLE = '#A855F7';
export const COLOR_HAND_ZOOM_EMERALD = '#34D399';
export const COLOR_HAND_BRAKE_RED = '#FB7185';
export const COLOR_HAND_DELETE_ORANGE = '#FF5722';

// Ngưỡng tự giảm/tắt ngoại suy Kinematic Lead khi khoảng cách 2 frame nhận tay thực > 60 ms.
export const LEAD_GAP_ATTENUATE_START_MS = 60;
export const LEAD_GAP_HARD_OFF_MS = 90;

const CASING_DARK = 'rgba(10, 15, 28, 0.84)';
const CASING_LIGHT = 'rgba(15, 23, 42, 0.88)';

const STATE_COLOR_SPEC: Readonly<
  Record<
    Hand2DStateKey,
    {
      readonly strokeHex: string;
      readonly glowRgba: string;
      readonly palmFillRgba: string;
      readonly jointFillHex: string;
    }
  >
> = {
  idle: {
    strokeHex: COLOR_HAND_IDLE_YELLOW,
    glowRgba: 'rgba(250, 204, 21, 0.28)',
    palmFillRgba: 'rgba(250, 204, 21, 0.12)',
    jointFillHex: '#FEF08A',
  },
  point: {
    strokeHex: COLOR_HAND_POINT_CYAN,
    glowRgba: 'rgba(56, 189, 248, 0.28)',
    palmFillRgba: 'rgba(56, 189, 248, 0.13)',
    jointFillHex: '#FFFFFF',
  },
  pinch: {
    strokeHex: COLOR_HAND_PINCH_PURPLE,
    glowRgba: 'rgba(168, 85, 247, 0.3)',
    palmFillRgba: 'rgba(168, 85, 247, 0.13)',
    jointFillHex: '#FFFFFF',
  },
  zoom: {
    strokeHex: COLOR_HAND_ZOOM_EMERALD,
    glowRgba: 'rgba(52, 211, 153, 0.28)',
    palmFillRgba: 'rgba(52, 211, 153, 0.13)',
    jointFillHex: '#FFFFFF',
  },
  brake: {
    strokeHex: COLOR_HAND_BRAKE_RED,
    glowRgba: 'rgba(251, 113, 133, 0.3)',
    palmFillRgba: 'rgba(251, 113, 133, 0.14)',
    jointFillHex: '#FFFFFF',
  },
  delete: {
    strokeHex: COLOR_HAND_DELETE_ORANGE,
    glowRgba: 'rgba(255, 87, 34, 0.34)',
    palmFillRgba: 'rgba(255, 87, 34, 0.16)',
    jointFillHex: '#FFEDD5',
  },
};

function buildHand2DStyle(state: Hand2DStateKey, theme: HandOverlayTheme): Hand2DVisualStyle {
  const spec = STATE_COLOR_SPEC[state];
  return {
    state,
    active: state !== 'idle',
    strokeHex: spec.strokeHex,
    casingRgba: theme === 'light' ? CASING_LIGHT : CASING_DARK,
    glowRgba: spec.glowRgba,
    palmFillRgba: spec.palmFillRgba,
    jointFillHex: spec.jointFillHex,
  };
}

/**
 * Bảng màu trạng thái khung xương tay 2D:
 * - Idle / hover chưa kích hoạt cử chỉ / tay phụ nghỉ / pinch lockout → Vàng sáng (#FACC15)
 * - Active → Đúng màu từng cử chỉ (zoom 2 tay, ném xóa góc, chụm xoay, kéo/chọn giữ, phanh 5 ngón)
 */
export function resolveHand2DStyle(input: Hand2DColorInput): Hand2DVisualStyle {
  const theme: HandOverlayTheme = input.theme ?? 'dark';

  if (input.isTwoHandZoom || input.gestureKind === 'two_hand_zoom') {
    return buildHand2DStyle('zoom', theme);
  }

  if (!input.isPrimaryHand) {
    return buildHand2DStyle('idle', theme);
  }

  if (
    input.gestureKind === 'corner_delete' ||
    (input.gestureKind === 'point_carry' && Boolean(input.cornerDeleteArmed))
  ) {
    return buildHand2DStyle('delete', theme);
  }

  if (
    input.gestureKind === 'pinch_rotate' ||
    (input.pose === 'pinch' &&
      !input.lockout &&
      (input.actionLock === 'auto' || input.actionLock === 'rotate'))
  ) {
    return buildHand2DStyle('pinch', theme);
  }

  if (
    input.gestureKind === 'dwell' ||
    input.gestureKind === 'point_carry' ||
    input.gestureKind === 'flick'
  ) {
    return buildHand2DStyle('point', theme);
  }

  if (input.gestureKind === 'brake' || Boolean(input.brakeActive)) {
    return buildHand2DStyle('brake', theme);
  }

  return buildHand2DStyle('idle', theme);
}

/** Ánh xạ trạng thái cử chỉ sang khóa thanh chú thích màu dưới màn hình. */
export function resolveLegendKey(
  gestureKind: HoloGestureKind,
  primaryPose: PoseKind,
  actionLock: ActionLock,
  lockout = false,
  brakeActive = false,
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
  if (gestureKind === 'dwell' || gestureKind === 'point_carry' || gestureKind === 'flick') {
    return 'point';
  }
  if (gestureKind === 'brake' || brakeActive) {
    return 'brake';
  }
  if (primaryPose === 'pinch' && !lockout) {
    return actionLock === 'auto' || actionLock === 'rotate' ? 'pinch' : 'none';
  }
  return 'none';
}

/**
 * Tự giảm dần và tắt ngoại suy lead khi khoảng cách giữa 2 frame nhận tay thực > 60 ms
 * (hoặc tuổi mẫu vượt 60 ms) để khung tay 2D luôn bám sát tay thật, không bị vọt lố.
 */
export function computeAdaptiveLeadTimeGain(
  interFrameGapMs: number,
  sampleAgeMs: number,
  baseTimeGain = LEAD_TIME_GAIN,
): number {
  if (!Number.isFinite(baseTimeGain) || baseTimeGain <= 0) {
    return 0;
  }
  const safeGap =
    Number.isFinite(interFrameGapMs) && interFrameGapMs > 0 ? interFrameGapMs : 0;
  const safeAge = Number.isFinite(sampleAgeMs) && sampleAgeMs > 0 ? sampleAgeMs : 0;
  const worstSpanMs = Math.max(safeGap, safeAge);

  if (worstSpanMs <= LEAD_GAP_ATTENUATE_START_MS) {
    return baseTimeGain;
  }
  if (worstSpanMs >= LEAD_GAP_HARD_OFF_MS) {
    return 0;
  }
  const t =
    (worstSpanMs - LEAD_GAP_ATTENUATE_START_MS) /
    (LEAD_GAP_HARD_OFF_MS - LEAD_GAP_ATTENUATE_START_MS);
  return baseTimeGain * (1 - t);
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
