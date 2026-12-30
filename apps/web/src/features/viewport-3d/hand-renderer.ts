// © 2026 JLD. Bảo lưu mọi quyền.
import type * as THREE from 'three';
import {
  createHandLeadState,
  HAND_LANDMARK_COUNT,
  predictHandLandmarks,
  resetHandLeadState,
  updateHandLeadState,
  type ActionLock,
  type HandLeadState,
  type HoloGestureKind,
  type MutableVec3,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  assignHandSlots,
  computeAdaptiveLeadTimeGain,
  SLOT_MATCH_MAX_DIST,
  type HandPalmInput,
  type SlotPalmSnapshot,
} from './hand-layout';

type HandTheme = 'dark' | 'light';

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
  readonly actionLock: ActionLock;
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

export interface Hand3DRenderer {
  readonly setHandFrame: (input: HandFrameBufferInput | null) => void;
  readonly setArCameraMode: (active: boolean) => void;
  readonly setTheme: (theme: HandTheme) => void;
  readonly hasPendingSample: () => boolean;
  readonly warmUp: (renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) => void;
  readonly update: (
    nowMs: number,
    dtSec: number,
    camera?: THREE.PerspectiveCamera,
    reducedMotion?: boolean,
  ) => void;
  readonly getTelemetry: () => RenderedHandTelemetry;
  readonly dispose: () => void;
}

const MAX_HANDS = 2;
const MIN_PALM_SCALE = 0.04;

// Nội suy mũ 144Hz trên mặt phẳng màn hình [0..1]: bám tay thật mượt, Zero-GC trong rAF.
const XY_DAMPING = 44;
const MAX_DT_SEC = 0.05;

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
  hasDisplay: boolean;
  handedness: 'Left' | 'Right';
  pose: PoseKind;
  palmScale: number;
  interFrameGapMs: number;
  readonly leadState: HandLeadState;
  readonly predictedPts: MutableVec3[];
  readonly displayPts: MutableVec3[];
  readonly pinchBuf: { x: number; y: number };
  readonly outputView: MutableRenderedHand2D;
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
    hasDisplay: false,
    handedness: defaultHandedness,
    pose: 'none',
    palmScale: 0.12,
    interFrameGapMs: 0,
    leadState: createHandLeadState(),
    predictedPts: createMutablePts(),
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
  const sx =
    ((slot.leadState.posX[WRIST_IDX] ?? 0) + (slot.leadState.posX[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  const sy =
    ((slot.leadState.posY[WRIST_IDX] ?? 0) + (slot.leadState.posY[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio >= 0.1 && aspectRatio <= 10 ? aspectRatio : 1;
  return Math.hypot(hx - sx, (hy - sy) / safeAspect);
}

function getSlotPalmSnapshot(slot: HandSlot): SlotPalmSnapshot {
  return {
    active: slot.active,
    palmX:
      ((slot.leadState.posX[WRIST_IDX] ?? 0) + (slot.leadState.posX[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
    palmY:
      ((slot.leadState.posY[WRIST_IDX] ?? 0) + (slot.leadState.posY[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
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
 * Bộ lọc & nội suy 144Hz thống nhất (Single Source of Truth) cho khung xương bàn tay 2D và HUD Overlay.
 * Đã tắt hoàn toàn đường vẽ lưới bàn tay 3D WebGL để triệt tiêu méo trục Z, lệch pha và 0 draw-call thừa;
 * tự giảm/tắt ngoại suy lead khi khoảng cách giữa 2 frame nhận tay thực > 60 ms.
 */
export function createHand3DRenderer(
  _scene: THREE.Scene,
  _initialTheme: HandTheme,
): Hand3DRenderer {
  const slots: readonly [HandSlot, HandSlot] = [
    createHandSlot(0, 'Left'),
    createHandSlot(1, 'Right'),
  ];

  const pinchList: ScreenPoint[] = [];
  const handList: RenderedHand2D[] = [];
  const primaryPointerBuf = { x: 0, y: 0 };

  let isTwoHandZoom = false;
  let currentAspectRatio = 1;
  let primarySlotIndex = 0;
  let pendingSample = false;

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
    slot.hasDisplay = false;
    slot.pose = 'none';
    slot.interFrameGapMs = 0;
    slot.outputView.pinchCenter = null;
    resetHandLeadState(slot.leadState);
  };

  const clearSlots = (): void => {
    resetSlot(slots[0]);
    resetSlot(slots[1]);
    isTwoHandZoom = false;
    pendingSample = false;
    pinchList.length = 0;
    handList.length = 0;
    telemetry.count = 0;
    telemetry.primarySpeed = 0;
    telemetry.primaryPose = 'none';
    telemetry.primaryPointer = null;
  };

  return {
    setHandFrame(input: HandFrameBufferInput | null): void {
      if (!input || input.hands.length === 0) {
        clearSlots();
        return;
      }

      isTwoHandZoom = input.isTwoHandZoom;
      currentAspectRatio =
        input.aspectRatio !== undefined &&
        Number.isFinite(input.aspectRatio) &&
        input.aspectRatio >= 0.1 &&
        input.aspectRatio <= 10
          ? input.aspectRatio
          : 1;

      const count = Math.min(MAX_HANDS, input.hands.length);
      const handPalms: HandPalmInput[] = [];
      for (let i = 0; i < count; i += 1) {
        const hand = input.hands[i];
        if (hand) {
          handPalms.push(getHandPalmInput(hand));
        }
      }
      const assigned = assignHandSlots(
        handPalms,
        [getSlotPalmSnapshot(slots[0]), getSlotPalmSnapshot(slots[1])],
        currentAspectRatio,
      );

      const used0 = assigned[0] === 0 || assigned[1] === 0;
      const used1 = assigned[0] === 1 || assigned[1] === 1;
      if (!used0) {
        resetSlot(slots[0]);
      }
      if (!used1) {
        resetSlot(slots[1]);
      }

      primarySlotIndex = assigned[0] >= 0 ? assigned[0] : 0;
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
        if (slot.active && palmDistance(hand, slot, currentAspectRatio) >= SLOT_MATCH_MAX_DIST) {
          slot.hasDisplay = false;
          slot.interFrameGapMs = 0;
          resetHandLeadState(slot.leadState);
        }
        const prevHasSample = slot.leadState.hasSample;
        const prevCaptureTs = slot.leadState.captureTs;
        slot.active = true;
        slot.handedness = hand.handedness;
        slot.pose = hand.pose;
        slot.palmScale = Math.max(MIN_PALM_SCALE, hand.palmScale);
        const accepted = updateHandLeadState(
          slot.leadState,
          hand.landmarks,
          input.captureTimestampMs,
          { aspectRatio: currentAspectRatio },
        );
        if (accepted && prevHasSample && input.captureTimestampMs > prevCaptureTs) {
          slot.interFrameGapMs = input.captureTimestampMs - prevCaptureTs;
        } else if (!prevHasSample) {
          slot.interFrameGapMs = 0;
        }
      }
      pendingSample = true;
    },

    setArCameraMode(_active: boolean): void {
      // Khung xương 2D hiển thị đồng nhất trên cả AR Tách nền và AR Camera.
    },

    setTheme(_nextTheme: HandTheme): void {
      // Màu tương phản Sáng/Tối được xử lý trực tiếp trên lớp 2D Canvas Overlay.
    },

    hasPendingSample(): boolean {
      return pendingSample;
    },

    warmUp(_renderer: THREE.WebGLRenderer, _camera: THREE.PerspectiveCamera): void {
      // Không khởi tạo mesh tay 3D WebGL nên không cần pre-warm shader bàn tay.
    },

    update(
      nowMs: number,
      dtSec: number,
      _camera?: THREE.PerspectiveCamera,
      reducedMotion = false,
    ): void {
      pendingSample = false;

      if (!slots[0].active && !slots[1].active) {
        pinchList.length = 0;
        handList.length = 0;
        telemetry.count = 0;
        telemetry.primarySpeed = 0;
        telemetry.primaryPose = 'none';
        telemetry.primaryPointer = null;
        return;
      }

      const safeDt = Math.min(MAX_DT_SEC, Math.max(0.001, dtSec));
      const xyAlpha = reducedMotion ? 1 : 1 - Math.exp(-XY_DAMPING * safeDt);

      let activeCount = 0;
      pinchList.length = 0;
      handList.length = 0;
      telemetry.primaryPointer = null;
      telemetry.primarySpeed = 0;
      telemetry.primaryPose = 'none';

      for (let sIdx = 0; sIdx < MAX_HANDS; sIdx += 1) {
        const slot = slots[sIdx];
        if (!slot || !slot.active) {
          continue;
        }
        const sampleAgeMs = Math.max(0, nowMs - slot.leadState.captureTs);
        const effectiveTimeGain = reducedMotion
          ? 0
          : computeAdaptiveLeadTimeGain(slot.interFrameGapMs, sampleAgeMs);

        const predictedCount = predictHandLandmarks(slot.leadState, nowMs, slot.predictedPts, {
          aspectRatio: currentAspectRatio,
          timeGain: effectiveTimeGain,
        });
        if (predictedCount < HAND_LANDMARK_COUNT) {
          continue;
        }

        activeCount += 1;

        for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
          const pred = slot.predictedPts[j];
          const disp = slot.displayPts[j];
          if (!pred || !disp) {
            continue;
          }
          if (!slot.hasDisplay || reducedMotion) {
            disp.x = pred.x;
            disp.y = pred.y;
            disp.z = pred.z;
          } else {
            disp.x += (pred.x - disp.x) * xyAlpha;
            disp.y += (pred.y - disp.y) * xyAlpha;
            disp.z = pred.z;
          }
        }
        slot.hasDisplay = true;

        const wristDisp = slot.displayPts[WRIST_IDX];
        const thumbDisp = slot.displayPts[THUMB_TIP_IDX];
        const indexDisp = slot.displayPts[INDEX_TIP_IDX];
        if (!wristDisp) {
          continue;
        }

        const isPinching = slot.pose === 'pinch' || isTwoHandZoom;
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
          telemetry.primarySpeed = slot.leadState.handSpeed;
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
      clearSlots();
    },
  };
}
