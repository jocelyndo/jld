// © 2026 JLD. Bảo lưu mọi quyền.
import type { Vec3 } from '@jld/geo-kernel';
import type { HandFrame } from './types';

export type PoseKind = 'point' | 'pinch' | 'open' | 'none';
export type DetectedHand = HandFrame['hands'][number];

export interface HandMetrics {
  readonly handedness: 'Left' | 'Right';
  readonly palmCenter: Vec3;
  readonly pinchPoint: Vec3;
  readonly indexTip: Vec3;
  readonly palmScale: number;
  readonly pinchRatio: number;
  readonly clusterSpreadRatio: number;
  readonly meanTipToPalmRatio: number;
  readonly extendedFingerCount: number;
  readonly curledFingerCount: number;
  readonly thumbExtended: boolean;
  readonly pose: PoseKind;
  readonly spread: boolean;
}

const MIN_LANDMARK_COUNT = 21;
const MIN_PALM_SCALE = 1e-4;
const MIN_BONE_LEN = 1e-5;

const WRIST_IDX = 0;
const THUMB_TIP_IDX = 4;
const INDEX_MCP_IDX = 5;
const INDEX_PIP_IDX = 6;
const INDEX_TIP_IDX = 8;
const MIDDLE_MCP_IDX = 9;
const MIDDLE_PIP_IDX = 10;
const MIDDLE_TIP_IDX = 12;
const RING_MCP_IDX = 13;
const RING_PIP_IDX = 14;
const RING_TIP_IDX = 16;
const PINKY_MCP_IDX = 17;
const PINKY_PIP_IDX = 18;
const PINKY_TIP_IDX = 20;

const PALM_LANDMARK_INDICES: readonly number[] = [
  WRIST_IDX,
  INDEX_MCP_IDX,
  MIDDLE_MCP_IDX,
  RING_MCP_IDX,
  PINKY_MCP_IDX,
];

const FIVE_TIP_INDICES: readonly number[] = [
  THUMB_TIP_IDX,
  INDEX_TIP_IDX,
  MIDDLE_TIP_IDX,
  RING_TIP_IDX,
  PINKY_TIP_IDX,
];

const FINGER_CHAINS: readonly (readonly [number, number, number])[] = [
  [INDEX_MCP_IDX, INDEX_PIP_IDX, INDEX_TIP_IDX],
  [MIDDLE_MCP_IDX, MIDDLE_PIP_IDX, MIDDLE_TIP_IDX],
  [RING_MCP_IDX, RING_PIP_IDX, RING_TIP_IDX],
  [PINKY_MCP_IDX, PINKY_PIP_IDX, PINKY_TIP_IDX],
];

const OPEN_ENTER_FINGERS = 4;
const OPEN_EXIT_FINGERS = 3;
const POINT_MIN_OTHER_CURLED = 2;
const POINT_MAX_EXTENDED = 2;

const PINCH_ENTER_RATIO = 0.42;
const PINCH_EXIT_RATIO = 0.56;
const CLUSTER_PINCH_ENTER_RATIO = 0.42;
const CLUSTER_PINCH_EXIT_RATIO = 0.54;
const CLUSTER_THUMB_ENTER_RATIO = 0.52;
const CLUSTER_THUMB_EXIT_RATIO = 0.65;
const FINGER_EXTENDED_COS = 0.48;
const FINGER_CURLED_COS = 0.34;
const FINGER_EXTENDED_WRIST_RATIO = 1.03;
const FINGER_CURLED_WRIST_RATIO = 1.04;
const THUMB_EXTENDED_RATIO = 0.62;
const MIN_ASPECT_RATIO = 0.1;
const MAX_ASPECT_RATIO = 10;

export function sanitizeAspectRatio(aspectRatio: number | undefined): number {
  if (
    aspectRatio !== undefined &&
    Number.isFinite(aspectRatio) &&
    aspectRatio >= MIN_ASPECT_RATIO &&
    aspectRatio <= MAX_ASPECT_RATIO
  ) {
    return aspectRatio;
  }
  return 1;
}

export function distance3d(a: Vec3, b: Vec3, aspectRatio = 1): number {
  const invAspect = 1 / sanitizeAspectRatio(aspectRatio);
  return Math.hypot(a.x - b.x, (a.y - b.y) * invAspect, a.z - b.z);
}

export function distance2d(a: Vec3, b: Vec3, aspectRatio = 1): number {
  const invAspect = 1 / sanitizeAspectRatio(aspectRatio);
  return Math.hypot(a.x - b.x, (a.y - b.y) * invAspect);
}

function isFiniteVec3(v: Vec3 | undefined): v is Vec3 {
  return v !== undefined && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function computeJointCos(mcp: Vec3, pip: Vec3, tip: Vec3, invAspect: number): number {
  const ax = pip.x - mcp.x;
  const ay = (pip.y - mcp.y) * invAspect;
  const az = pip.z - mcp.z;
  const bx = tip.x - pip.x;
  const by = (tip.y - pip.y) * invAspect;
  const bz = tip.z - pip.z;
  const lenA = Math.hypot(ax, ay, az);
  const lenB = Math.hypot(bx, by, bz);
  if (lenA < MIN_BONE_LEN || lenB < MIN_BONE_LEN) {
    return 0;
  }
  return (ax * bx + ay * by + az * bz) / (lenA * lenB);
}

function computeAverage(landmarks: readonly Vec3[], indices: readonly number[]): Vec3 | null {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const idx of indices) {
    const pt = landmarks[idx];
    if (!isFiniteVec3(pt)) {
      return null;
    }
    sx += pt.x;
    sy += pt.y;
    sz += pt.z;
  }
  const count = indices.length;
  return { x: sx / count, y: sy / count, z: sz / count };
}

/**
 * Phân loại 4 dáng tay tách bạch theo tỷ lệ cỡ tay trong không gian đẳng hướng + hysteresis:
 * - pinch: chụm 2 ngón (Cái–Trỏ) HOẶC chụm cụm 5 đầu ngón 1 tay
 * - point: chỉ thẳng 1 ngón trỏ (2–3 ngón còn lại gập)
 * - open: xòe thẳng đủ 5 ngón
 * - none: trạng thái trung gian nghỉ
 */
export function measureHand(
  hand: DetectedHand,
  prevPose: PoseKind = 'none',
  aspectRatio = 1,
): HandMetrics | null {
  const { landmarks } = hand;
  if (landmarks.length < MIN_LANDMARK_COUNT) {
    return null;
  }
  const wrist = landmarks[WRIST_IDX];
  const thumbTip = landmarks[THUMB_TIP_IDX];
  const indexTip = landmarks[INDEX_TIP_IDX];
  const middleMcp = landmarks[MIDDLE_MCP_IDX];
  const pinkyMcp = landmarks[PINKY_MCP_IDX];
  if (
    !isFiniteVec3(wrist) ||
    !isFiniteVec3(thumbTip) ||
    !isFiniteVec3(indexTip) ||
    !isFiniteVec3(middleMcp) ||
    !isFiniteVec3(pinkyMcp)
  ) {
    return null;
  }

  const safeAspect = sanitizeAspectRatio(aspectRatio);
  const invAspect = 1 / safeAspect;
  const palmScale = distance3d(wrist, middleMcp, safeAspect);
  if (palmScale < MIN_PALM_SCALE) {
    return null;
  }

  const palmCenter = computeAverage(landmarks, PALM_LANDMARK_INDICES);
  const clusterCenter = computeAverage(landmarks, FIVE_TIP_INDICES);
  if (!palmCenter || !clusterCenter) {
    return null;
  }

  let extendedFingerCount = 0;
  let curledFingerCount = 0;
  let indexExtended = false;
  let otherCurledCount = 0;
  let sumTipToPalm = 0;

  for (let i = 0; i < FINGER_CHAINS.length; i += 1) {
    const chain = FINGER_CHAINS[i];
    if (!chain) {
      continue;
    }
    const mcp = landmarks[chain[0]];
    const pip = landmarks[chain[1]];
    const tip = landmarks[chain[2]];
    if (!isFiniteVec3(mcp) || !isFiniteVec3(pip) || !isFiniteVec3(tip)) {
      return null;
    }
    const pipDist = distance3d(wrist, pip, safeAspect);
    const tipDist = distance3d(wrist, tip, safeAspect);
    const jointCos = computeJointCos(mcp, pip, tip, invAspect);
    sumTipToPalm += distance3d(tip, palmCenter, safeAspect);

    const isExt =
      jointCos >= FINGER_EXTENDED_COS && tipDist > pipDist * FINGER_EXTENDED_WRIST_RATIO;
    const isCurl = jointCos <= FINGER_CURLED_COS || tipDist <= pipDist * FINGER_CURLED_WRIST_RATIO;

    if (isExt) {
      extendedFingerCount += 1;
      if (i === 0) {
        indexExtended = true;
      }
    }
    if (isCurl) {
      curledFingerCount += 1;
      if (i > 0) {
        otherCurledCount += 1;
      }
    }
  }

  let sumClusterDist = 0;
  for (const idx of FIVE_TIP_INDICES) {
    const pt = landmarks[idx];
    if (!isFiniteVec3(pt)) {
      return null;
    }
    sumClusterDist += distance3d(pt, clusterCenter, safeAspect);
  }
  const clusterSpreadRatio = sumClusterDist / FIVE_TIP_INDICES.length / palmScale;
  const thumbToClusterRatio = distance3d(thumbTip, clusterCenter, safeAspect) / palmScale;

  const meanTipToPalmRatio = sumTipToPalm / FINGER_CHAINS.length / palmScale;
  const thumbExtended =
    distance3d(thumbTip, pinkyMcp, safeAspect) / palmScale >= THUMB_EXTENDED_RATIO;
  const pinchRatio = distance3d(thumbTip, indexTip, safeAspect) / palmScale;

  const wasPinch = prevPose === 'pinch';
  const wasOpen = prevPose === 'open';

  const pinchLimit = wasPinch ? PINCH_EXIT_RATIO : PINCH_ENTER_RATIO;
  const clusterSpreadLimit = wasPinch ? CLUSTER_PINCH_EXIT_RATIO : CLUSTER_PINCH_ENTER_RATIO;
  const clusterThumbLimit = wasPinch ? CLUSTER_THUMB_EXIT_RATIO : CLUSTER_THUMB_ENTER_RATIO;
  const openFingerLimit = wasOpen ? OPEN_EXIT_FINGERS : OPEN_ENTER_FINGERS;

  const isTwoFingerPinch = pinchRatio <= pinchLimit;
  const isClusterPinch =
    clusterSpreadRatio <= clusterSpreadLimit && thumbToClusterRatio <= clusterThumbLimit;
  const isPinch = isTwoFingerPinch || isClusterPinch;

  const isPoint =
    !isPinch &&
    indexExtended &&
    otherCurledCount >= POINT_MIN_OTHER_CURLED &&
    extendedFingerCount <= POINT_MAX_EXTENDED;

  const isOpen =
    !isPinch &&
    !isPoint &&
    extendedFingerCount >= openFingerLimit &&
    thumbExtended &&
    pinchRatio > PINCH_ENTER_RATIO;

  let pose: PoseKind = 'none';
  if (isPinch) {
    pose = 'pinch';
  } else if (isPoint) {
    pose = 'point';
  } else if (isOpen) {
    pose = 'open';
  }

  const pinchPoint: Vec3 =
    isClusterPinch && !isTwoFingerPinch
      ? clusterCenter
      : {
          x: (thumbTip.x + indexTip.x) / 2,
          y: (thumbTip.y + indexTip.y) / 2,
          z: (thumbTip.z + indexTip.z) / 2,
        };

  return {
    handedness: hand.handedness,
    palmCenter,
    pinchPoint,
    indexTip,
    palmScale,
    pinchRatio,
    clusterSpreadRatio,
    meanTipToPalmRatio,
    extendedFingerCount,
    curledFingerCount,
    thumbExtended,
    pose,
    spread: pose === 'open' && extendedFingerCount >= openFingerLimit,
  };
}

export function classifyHand(
  hand: DetectedHand,
  prevPose: PoseKind = 'none',
  aspectRatio = 1,
): PoseKind {
  return measureHand(hand, prevPose, aspectRatio)?.pose ?? 'none';
}

export function classifyPose(frame: HandFrame): PoseKind {
  const firstHand = frame.hands[0];
  if (!firstHand) {
    return 'none';
  }
  return classifyHand(firstHand, 'none', frame.aspectRatio);
}
