// © 2026 JLD. Bảo lưu mọi quyền.
import {
  HAND_LANDMARK_COUNT,
  type HoloGestureKind,
  type MutableVec3,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  assignHandSlots,
  SLOT_MATCH_MAX_DIST,
  type HandPalmInput,
  type SlotPalmSnapshot,
} from './hand-layout';

export interface HandSampleInput {
  readonly handedness: 'Left' | 'Right';
  readonly landmarks: readonly {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  readonly pose: PoseKind;
  readonly palmScale: number;
}

export interface HandFrameBufferInput {
  readonly hands: readonly HandSampleInput[];
  readonly captureTimestampMs: number;
  readonly isTwoHandZoom: boolean;
  readonly gestureKind?: HoloGestureKind;
  readonly aspectRatio?: number;
  readonly lockout?: boolean;
}

export interface RenderedHand2D {
  readonly slotIndex: number;
  readonly handedness: 'Left' | 'Right';
  readonly isPrimary: boolean;
  readonly pose: PoseKind;
  readonly landmarks: readonly ScreenPoint[];
  readonly pinchCenter: ScreenPoint | null;
  readonly pointer: ScreenPoint;
}

export interface RenderedHandTelemetry {
  readonly count: number;
  readonly primarySpeed: number;
  readonly primaryPose: PoseKind;
  readonly pinchCenters: readonly ScreenPoint[];
  readonly primaryPointer: ScreenPoint | null;
  readonly hands: readonly RenderedHand2D[];
}

export interface Hand2DTracker {
  readonly setHandFrame: (input: HandFrameBufferInput | null, reducedMotion?: boolean) => void;
  readonly getTelemetry: () => RenderedHandTelemetry;
  readonly dispose: () => void;
}

// One-Euro phản hồi tức thì + Direct-Snap: khử rung nhẹ lúc đứng yên, 0 kéo đuôi khi vẩy nhanh.
export const HAND_2D_MIN_CUTOFF_HZ = 3.5;
export const HAND_2D_BETA = 35.0;
export const HAND_2D_D_CUTOFF_HZ = 2.0;
export const HAND_2D_FAST_SNAP_DIST = 0.015;
export const HAND_2D_FAST_SNAP_SPEED = 0.35;
export const HAND_2D_RESET_GAP_MS = 220;

const MAX_HANDS = 2;
const MIN_PALM_SCALE = 0.04;
const WRIST_IDX = 0;
const THUMB_TIP_IDX = 4;
const INDEX_TIP_IDX = 8;
const MIDDLE_MCP_IDX = 9;

interface MutableRenderedHand2D {
  slotIndex: number;
  handedness: 'Left' | 'Right';
  isPrimary: boolean;
  pose: PoseKind;
  readonly landmarks: readonly ScreenPoint[];
  pinchCenter: ScreenPoint | null;
  readonly pointer: { x: number; y: number };
}

interface HandSlot {
  active: boolean;
  hasSample: boolean;
  lastTs: number;
  handedness: 'Left' | 'Right';
  pose: PoseKind;
  palmScale: number;
  palmSpeed: number;
  readonly filtX: Float64Array;
  readonly filtY: Float64Array;
  readonly dxX: Float64Array;
  readonly dxY: Float64Array;
  readonly displayPts: MutableVec3[];
  readonly pinchBuf: { x: number; y: number };
  readonly outputView: MutableRenderedHand2D;
}

function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  return 1 / (1 + 1 / (2 * Math.PI * cutoffHz * dtSec));
}

function createMutablePts(): MutableVec3[] {
  const arr: MutableVec3[] = [];
  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    arr.push({ x: 0, y: 0, z: 0 });
  }
  return arr;
}

function createHandSlot(slotIndex: number, defaultHandedness: 'Left' | 'Right'): HandSlot {
  const displayPts = createMutablePts();
  const pointer = { x: 0, y: 0 };
  return {
    active: false,
    hasSample: false,
    lastTs: 0,
    handedness: defaultHandedness,
    pose: 'none',
    palmScale: 0.12,
    palmSpeed: 0,
    filtX: new Float64Array(HAND_LANDMARK_COUNT),
    filtY: new Float64Array(HAND_LANDMARK_COUNT),
    dxX: new Float64Array(HAND_LANDMARK_COUNT),
    dxY: new Float64Array(HAND_LANDMARK_COUNT),
    displayPts,
    pinchBuf: { x: 0, y: 0 },
    outputView: {
      slotIndex,
      handedness: defaultHandedness,
      isPrimary: slotIndex === 0,
      pose: 'none',
      landmarks: displayPts,
      pinchCenter: null,
      pointer,
    },
  };
}

function palmDistance(hand: HandSampleInput, slot: HandSlot, aspectRatio: number): number {
  const wrist = hand.landmarks[WRIST_IDX];
  const middle = hand.landmarks[MIDDLE_MCP_IDX];
  if (!wrist || !middle) {
    return Number.POSITIVE_INFINITY;
  }
  const hx = (wrist.x + middle.x) * 0.5;
  const hy = (wrist.y + middle.y) * 0.5;
  const sx = ((slot.filtX[WRIST_IDX] ?? 0) + (slot.filtX[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  const sy = ((slot.filtY[WRIST_IDX] ?? 0) + (slot.filtY[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  return Math.hypot(hx - sx, (hy - sy) / aspectRatio);
}

function getSlotPalmSnapshot(slot: HandSlot): SlotPalmSnapshot {
  return {
    active: slot.active,
    palmX: ((slot.filtX[WRIST_IDX] ?? 0) + (slot.filtX[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
    palmY: ((slot.filtY[WRIST_IDX] ?? 0) + (slot.filtY[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
  };
}

function getHandPalmInput(hand: HandSampleInput): HandPalmInput {
  const wrist = hand.landmarks[WRIST_IDX];
  const middle = hand.landmarks[MIDDLE_MCP_IDX];
  return {
    handedness: hand.handedness,
    palmX: wrist && middle ? (wrist.x + middle.x) * 0.5 : 0.5,
    palmY: wrist && middle ? (wrist.y + middle.y) * 0.5 : 0.5,
  };
}

/**
 * Bộ theo dõi tay 2D Zero-Tail & Zero-GC (0 Three.js, 0 Lead Predictor):
 * - Giữ yên tay: One-Euro lọc rung micro-jitter mượt.
 * - Di chuyển nhanh (`>= 0.015` hoặc `>= 0.35 minSide/s`): bám trực tiếp 100% tọa độ mới nhất (0 đuôi trễ).
 */
export function createHand2DTracker(): Hand2DTracker {
  const slots: readonly [HandSlot, HandSlot] = [
    createHandSlot(0, 'Left'),
    createHandSlot(1, 'Right'),
  ];
  const palmInputs: HandPalmInput[] = [];
  const pinchList: ScreenPoint[] = [];
  const handList: RenderedHand2D[] = [];
  const primaryPointerBuf = { x: 0, y: 0 };

  const telemetry = {
    count: 0,
    primarySpeed: 0,
    primaryPose: 'none' as PoseKind,
    pinchCenters: pinchList as readonly ScreenPoint[],
    primaryPointer: null as ScreenPoint | null,
    hands: handList as readonly RenderedHand2D[],
  };

  const resetSlot = (slot: HandSlot): void => {
    slot.active = false;
    slot.hasSample = false;
    slot.lastTs = 0;
    slot.pose = 'none';
    slot.palmSpeed = 0;
    slot.filtX.fill(0);
    slot.filtY.fill(0);
    slot.dxX.fill(0);
    slot.dxY.fill(0);
    slot.outputView.pinchCenter = null;
  };

  const clearAll = (): void => {
    resetSlot(slots[0]);
    resetSlot(slots[1]);
    pinchList.length = 0;
    handList.length = 0;
    telemetry.count = 0;
    telemetry.primarySpeed = 0;
    telemetry.primaryPose = 'none';
    telemetry.primaryPointer = null;
  };

  return {
    setHandFrame(input: HandFrameBufferInput | null, reducedMotion = false): void {
      if (!input || input.hands.length === 0) {
        clearAll();
        return;
      }

      const safeAspect =
        input.aspectRatio !== undefined &&
        Number.isFinite(input.aspectRatio) &&
        input.aspectRatio >= 0.1 &&
        input.aspectRatio <= 10
          ? input.aspectRatio
          : 1;

      const count = Math.min(MAX_HANDS, input.hands.length);
      palmInputs.length = 0;
      for (let i = 0; i < count; i += 1) {
        const hand = input.hands[i];
        if (hand) {
          palmInputs.push(getHandPalmInput(hand));
        }
      }
      const assigned = assignHandSlots(
        palmInputs,
        [getSlotPalmSnapshot(slots[0]), getSlotPalmSnapshot(slots[1])],
        safeAspect,
      );

      const used0 = assigned[0] === 0 || assigned[1] === 0;
      const used1 = assigned[0] === 1 || assigned[1] === 1;
      if (!used0) {
        resetSlot(slots[0]);
      }
      if (!used1) {
        resetSlot(slots[1]);
      }

      const primarySlotIndex = assigned[0] >= 0 ? assigned[0] : 0;
      const nowMs = input.captureTimestampMs;

      for (let i = 0; i < count; i += 1) {
        const hand = input.hands[i];
        const slotIdx = assigned[i];
        if (!hand || slotIdx === undefined || slotIdx < 0) {
          continue;
        }
        const slot = slots[slotIdx];
        if (!slot) {
          continue;
        }
        if (hand.landmarks.length < HAND_LANDMARK_COUNT) {
          continue;
        }
        if (slot.active && palmDistance(hand, slot, safeAspect) >= SLOT_MATCH_MAX_DIST) {
          resetSlot(slot);
        }

        const dtMs = slot.hasSample ? nowMs - slot.lastTs : 0;
        const resetFilter =
          reducedMotion || !slot.hasSample || dtMs <= 0 || dtMs > HAND_2D_RESET_GAP_MS;
        const dtSec = dtMs > 0 ? dtMs / 1000 : 0;

        let maxSpeed = 0;
        for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
          const pt = hand.landmarks[j];
          const disp = slot.displayPts[j];
          if (!pt || !disp) {
            continue;
          }
          if (resetFilter) {
            slot.filtX[j] = pt.x;
            slot.filtY[j] = pt.y;
            slot.dxX[j] = 0;
            slot.dxY[j] = 0;
            disp.x = pt.x;
            disp.y = pt.y;
            disp.z = pt.z;
            continue;
          }
          const prevX = slot.filtX[j] ?? pt.x;
          const prevY = slot.filtY[j] ?? pt.y;
          const dx = pt.x - prevX;
          const dy = pt.y - prevY;
          const dispIso = Math.hypot(dx, dy / safeAspect);
          const speed = dtSec > 0 ? dispIso / dtSec : 0;
          if (speed > maxSpeed) {
            maxSpeed = speed;
          }

          if (dispIso >= HAND_2D_FAST_SNAP_DIST || speed >= HAND_2D_FAST_SNAP_SPEED) {
            slot.filtX[j] = pt.x;
            slot.filtY[j] = pt.y;
            slot.dxX[j] = 0;
            slot.dxY[j] = 0;
            disp.x = pt.x;
            disp.y = pt.y;
            disp.z = pt.z;
          } else {
            const dAlpha = smoothingAlpha(HAND_2D_D_CUTOFF_HZ, dtSec);
            const rawVx = dx / dtSec;
            const rawVy = dy / dtSec;
            const vx = (slot.dxX[j] ?? 0) + dAlpha * (rawVx - (slot.dxX[j] ?? 0));
            const vy = (slot.dxY[j] ?? 0) + dAlpha * (rawVy - (slot.dxY[j] ?? 0));
            const ax = smoothingAlpha(HAND_2D_MIN_CUTOFF_HZ + HAND_2D_BETA * Math.abs(vx), dtSec);
            const ay = smoothingAlpha(
              HAND_2D_MIN_CUTOFF_HZ + (HAND_2D_BETA / safeAspect) * Math.abs(vy),
              dtSec,
            );
            const fx = prevX + ax * dx;
            const fy = prevY + ay * dy;
            slot.filtX[j] = fx;
            slot.filtY[j] = fy;
            slot.dxX[j] = vx;
            slot.dxY[j] = vy;
            disp.x = fx;
            disp.y = fy;
            disp.z = pt.z;
          }
        }

        slot.active = true;
        slot.hasSample = true;
        slot.lastTs = nowMs;
        slot.handedness = hand.handedness;
        slot.pose = hand.pose;
        slot.palmScale = Math.max(MIN_PALM_SCALE, hand.palmScale);
        slot.palmSpeed = maxSpeed;
      }

      pinchList.length = 0;
      handList.length = 0;
      telemetry.primaryPointer = null;
      telemetry.primarySpeed = 0;
      telemetry.primaryPose = 'none';
      let activeCount = 0;

      for (let sIdx = 0; sIdx < MAX_HANDS; sIdx += 1) {
        const slot = slots[sIdx];
        if (!slot || !slot.active) {
          continue;
        }
        activeCount += 1;
        const wristDisp = slot.displayPts[WRIST_IDX];
        const thumbDisp = slot.displayPts[THUMB_TIP_IDX];
        const indexDisp = slot.displayPts[INDEX_TIP_IDX];
        if (!wristDisp) {
          continue;
        }
        const isPinching = slot.pose === 'pinch' || input.isTwoHandZoom;
        if (slot.pose === 'pinch' && thumbDisp && indexDisp) {
          slot.pinchBuf.x = (thumbDisp.x + indexDisp.x) * 0.5;
          slot.pinchBuf.y = (thumbDisp.y + indexDisp.y) * 0.5;
          slot.outputView.pinchCenter = slot.pinchBuf;
          pinchList.push(slot.pinchBuf);
        } else {
          slot.outputView.pinchCenter = null;
        }

        let ptrX = indexDisp?.x ?? wristDisp.x;
        let ptrY = indexDisp?.y ?? wristDisp.y;
        if (isPinching && thumbDisp && indexDisp) {
          ptrX = (thumbDisp.x + indexDisp.x) * 0.5;
          ptrY = (thumbDisp.y + indexDisp.y) * 0.5;
        }

        const isPrimary = sIdx === primarySlotIndex;
        slot.outputView.handedness = slot.handedness;
        slot.outputView.isPrimary = isPrimary;
        slot.outputView.pose = slot.pose;
        slot.outputView.pointer.x = ptrX;
        slot.outputView.pointer.y = ptrY;
        handList.push(slot.outputView);

        if (isPrimary) {
          telemetry.primarySpeed = slot.palmSpeed;
          telemetry.primaryPose = slot.pose;
          primaryPointerBuf.x = ptrX;
          primaryPointerBuf.y = ptrY;
          telemetry.primaryPointer = primaryPointerBuf;
        }
      }

      telemetry.count = activeCount;
    },

    getTelemetry(): RenderedHandTelemetry {
      return telemetry;
    },

    dispose(): void {
      clearAll();
    },
  };
}
