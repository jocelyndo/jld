// © 2026 JLD. Bảo lưu mọi quyền.
import {
  computeCornerDeleteHint,
  detectCornerVelocityFlick,
  IDLE_CORNER_DELETE_HINT,
  isInDeleteCooldown,
  updateDragCornerArm,
} from './corner-delete';
import {
  axisAssist,
  EDGE_ORBIT_MAX_DT_MS,
  edgeOrbitVelocity,
  quatBetween,
  velocityGain,
} from './motion';
import { oneEuro, type FilterState } from './one-euro';
import {
  distance2d,
  measureHand,
  sanitizeAspectRatio,
  type HandMetrics,
  type PoseKind,
} from './pose';
import { ROTATE_DRAG_RAD_PER_UNIT } from './view-snap';
import type {
  ActionLock,
  Command,
  CornerDeleteHint,
  DeleteCorner,
  GestureMode,
  GestureState,
  HandFrame,
  HoloGestureKind,
  InteractionMode,
  ObjectId,
  SceneTarget,
  ScreenPoint,
} from './types';

type Handedness = 'Left' | 'Right';

export type Engagement = 'idle' | 'two_hand' | 'point_carry' | 'pinch_rotate';

interface PoseTrack {
  readonly confirmed: PoseKind;
  readonly candidate: PoseKind;
  readonly sinceMs: number;
}

interface FilteredPoint {
  readonly x: FilterState;
  readonly y: FilterState;
}

interface TwoHandRef {
  readonly mid: FilteredPoint;
  readonly spanX: FilterState;
  readonly spanY: FilterState;
  readonly depth: FilterState;
  readonly anchorA: ScreenPoint;
  readonly anchorB: ScreenPoint;
}

interface VelocitySample {
  readonly t: number;
  readonly dx: number;
  readonly dy: number;
  readonly dtMs: number;
  readonly x0: number;
  readonly y0: number;
}

export interface GestureInternalState {
  readonly lastTimestampMs: number | null;
  readonly lastSeenMs: number | null;
  readonly lastHandCount: number;
  readonly aspectRatio: number;
  readonly primaryHandedness: Handedness | null;
  readonly lastPrimaryPalm: ScreenPoint | null;
  readonly lastSecondaryPalm: ScreenPoint | null;
  readonly holdSinceMs: number | null;
  readonly holdLostAtMs: number | null;
  readonly tracks: Readonly<Partial<Record<Handedness, PoseTrack>>>;
  readonly confirmedPose: PoseKind;
  readonly engagement: Engagement;
  readonly gestureKind: HoloGestureKind;
  readonly lockout: boolean;
  readonly pinching: boolean;
  readonly dragAnchored: boolean;
  readonly targetId: ObjectId | null;
  readonly hoveredId: ObjectId | null;
  readonly dwellTargetId: ObjectId | null;
  readonly dwellAnchor: ScreenPoint | null;
  readonly dwellSinceMs: number | null;
  readonly dwellProgress: number;
  readonly pointer: FilteredPoint | null;
  readonly dragPoint: FilteredPoint | null;
  readonly rotatePoint: FilteredPoint | null;
  readonly rotateAnchor: ScreenPoint | null;
  readonly edgeOrbitActive: boolean;
  readonly two: TwoHandRef | null;
  readonly pairSeenMs: number | null;
  readonly dragTrail: readonly VelocitySample[];
  readonly rotateTrail: readonly VelocitySample[];
  readonly lastReleaseMs: number | null;
  readonly lastDeleteMs: number | null;
  readonly armedDeleteCorner: DeleteCorner | null;
  readonly cornerDeleteHint: CornerDeleteHint;
  readonly brakeAnchor: ScreenPoint | null;
  readonly stillSinceMs: number | null;
  readonly brakeLatched: boolean;
}

export interface GestureMachineState extends GestureState {
  readonly confirmedPose?: PoseKind;
  readonly internal?: GestureInternalState;
}

export const ENABLE_HOLD_MS = 500;
export const HOLD_FLICKER_GRACE_MS = 120;
export const LOST_HAND_GRACE_MS = 250;
export const PINCH_CONFIRM_MS = 20;
export const POINT_CONFIRM_MS = 20;
export const OPEN_CONFIRM_MS = 45;
export const NEUTRAL_CONFIRM_MS = 40;
export const POINT_DWELL_MS = 600;
export const POINT_DWELL_RADIUS = 0.035;
export const BRAKE_HOLD_MS = 150;
export const POST_RELEASE_BRAKE_GUARD_MS = 320;
export const FLICK_WINDOW_MS = 150;
export const SPIN_WINDOW_MS = 150;
export const FLICK_MIN_SPEED = 0.44;

const MS_PER_SECOND = 1000;
// Thông số One Euro khử rung mịn khi giữ chậm và bám tức thì khi vẩy nhanh.
const POINTER_CUTOFF_HZ = 1.6;
const POINTER_BETA = 12.0;
const DRAG_CUTOFF_HZ = 1.6;
const DRAG_BETA = 12.0;
const ROTATE_CUTOFF_HZ = 1.4;
const ROTATE_BETA = 14.0;
const FILTER_DERIVATIVE_CUTOFF_HZ = 2.0;
const DEPTH_CUTOFF_HZ = 1.5;
const DEPTH_BETA = 2.0;

const MOVE_DEADZONE_SCREEN = 0.0008;
const MAX_STEP_SCREEN = 0.38;
const FLICK_MAX_IDLE_MS = 160;

const ROTATE_DEADZONE_PALMS = 0.01;
const COMFORT_ROTATE_MULTIPLIER = 1.35;
const SPIN_MIN_SPEED = 0.48;
const SPIN_MAX_IDLE_MS = 160;
const SINGLE_HAND_FLIP_MAX_DIST = 0.25;

const BRAKE_MAX_DRIFT_PALMS = 0.22;
const HOVER_STICKY_FACTOR = 1.25;

const TWO_HAND_MIN_SCALE_RATIO = 0.42;
const TWO_HAND_ACQUIRE_MAX_DIST = 0.98;
const TWO_HAND_TRACK_MAX_DIST = 1.7;
const TWO_HAND_MIN_SPAN = 0.04;
const MIN_ZOOM_FACTOR = 0.78;
const MAX_ZOOM_FACTOR = 1.28;
const DEPTH_GAIN = 1.05;
const PAN_DEADZONE = 0.0018;

const EMPTY_INTERNAL: GestureInternalState = {
  lastTimestampMs: null,
  lastSeenMs: null,
  lastHandCount: 0,
  aspectRatio: 1,
  primaryHandedness: null,
  lastPrimaryPalm: null,
  lastSecondaryPalm: null,
  holdSinceMs: null,
  holdLostAtMs: null,
  tracks: {},
  confirmedPose: 'none',
  engagement: 'idle',
  gestureKind: 'idle',
  lockout: false,
  pinching: false,
  dragAnchored: false,
  targetId: null,
  hoveredId: null,
  dwellTargetId: null,
  dwellAnchor: null,
  dwellSinceMs: null,
  dwellProgress: 0,
  pointer: null,
  dragPoint: null,
  rotatePoint: null,
  rotateAnchor: null,
  edgeOrbitActive: false,
  two: null,
  pairSeenMs: null,
  dragTrail: [],
  rotateTrail: [],
  lastReleaseMs: null,
  lastDeleteMs: null,
  armedDeleteCorner: null,
  cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
  brakeAnchor: null,
  stillSinceMs: null,
  brakeLatched: false,
};

function withInternal(
  state: GestureMachineState,
  internal: GestureInternalState,
  overrides?: { readonly active?: boolean; readonly sinceMs?: number | null },
): GestureMachineState {
  return {
    ...state,
    ...(overrides ?? {}),
    dwellProgress: internal.dwellProgress,
    dwellTargetId: internal.dwellTargetId,
    edgeOrbitActive: internal.edgeOrbitActive,
    activeTargetId: internal.targetId,
    lockout: internal.lockout,
    cornerDeleteHint: internal.cornerDeleteHint,
    confirmedPose: internal.confirmedPose,
    internal,
  };
}

export function createGestureState(
  mode: GestureMode = 'explore',
  startActive = false,
): GestureMachineState {
  return {
    mode,
    active: startActive,
    sinceMs: startActive ? 0 : null,
    dwellProgress: 0,
    dwellTargetId: null,
    edgeOrbitActive: false,
    activeTargetId: null,
    lockout: false,
    cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
    confirmedPose: 'none',
    internal: EMPTY_INTERNAL,
  };
}

interface ObservedHand {
  readonly key: Handedness;
  readonly info: HandMetrics;
  readonly track: PoseTrack;
}

interface StepOutput {
  state: GestureMachineState;
  commands: Command[];
}

function confirmDelay(pose: PoseKind): number {
  if (pose === 'pinch') {
    return PINCH_CONFIRM_MS;
  }
  if (pose === 'point') {
    return POINT_CONFIRM_MS;
  }
  if (pose === 'open') {
    return OPEN_CONFIRM_MS;
  }
  return NEUTRAL_CONFIRM_MS;
}

function advanceTrack(prev: PoseTrack | undefined, pose: PoseKind, nowMs: number): PoseTrack {
  if (!prev) {
    return { confirmed: pose, candidate: pose, sinceMs: nowMs };
  }
  if (prev.confirmed === pose) {
    return { confirmed: pose, candidate: pose, sinceMs: nowMs };
  }
  const sinceMs = prev.candidate === pose ? prev.sinceMs : nowMs;
  const confirmed = nowMs - sinceMs >= confirmDelay(pose) ? pose : prev.confirmed;
  return { confirmed, candidate: pose, sinceMs };
}

function observeHands(
  frame: HandFrame,
  prev: GestureInternalState,
  preferred: Handedness | null,
  nowMs: number,
  aspectRatio: number,
): readonly ObservedHand[] {
  const rawHands = frame.hands.slice(0, 2);
  const list: ObservedHand[] = [];
  for (const hand of rawHands) {
    let key: Handedness;
    if (rawHands.length === 1 && preferred !== null && prev.lastPrimaryPalm !== null) {
      const otherPreferred: Handedness = preferred === 'Left' ? 'Right' : 'Left';
      const probePose =
        prev.lastHandCount >= 2
          ? (prev.tracks[hand.handedness]?.confirmed ?? prev.tracks[preferred]?.confirmed ?? 'none')
          : (prev.tracks[preferred]?.confirmed ?? 'none');
      const probe = measureHand(hand, probePose, aspectRatio);
      if (probe !== null) {
        const distPrimary = Math.hypot(
          probe.palmCenter.x - prev.lastPrimaryPalm.x,
          (probe.palmCenter.y - prev.lastPrimaryPalm.y) / aspectRatio,
        );
        if (prev.lastHandCount >= 2 && prev.lastSecondaryPalm !== null) {
          const distSecondary = Math.hypot(
            probe.palmCenter.x - prev.lastSecondaryPalm.x,
            (probe.palmCenter.y - prev.lastSecondaryPalm.y) / aspectRatio,
          );
          if (distSecondary < distPrimary) {
            key = otherPreferred;
          } else {
            key = distPrimary <= SINGLE_HAND_FLIP_MAX_DIST ? preferred : hand.handedness;
          }
        } else {
          key = distPrimary <= SINGLE_HAND_FLIP_MAX_DIST ? preferred : hand.handedness;
        }
      } else {
        key = hand.handedness;
      }
    } else {
      const taken = list.some((item) => item.key === hand.handedness);
      const other: Handedness = hand.handedness === 'Left' ? 'Right' : 'Left';
      key = taken ? other : hand.handedness;
    }
    const prevTrack = prev.tracks[key];
    const info = measureHand(hand, prevTrack?.confirmed ?? 'none', aspectRatio);
    if (info) {
      list.push({ key, info, track: advanceTrack(prevTrack, info.pose, nowMs) });
    }
  }
  if (preferred === null || list.length <= 1) {
    return list;
  }
  const primary = list.find((item) => item.key === preferred);
  return primary ? [primary, ...list.filter((item) => item !== primary)] : list;
}

function orderTwoHands(
  a: ObservedHand,
  b: ObservedHand,
  prev: TwoHandRef | null,
  aspectRatio: number,
): readonly [ObservedHand, ObservedHand] {
  if (prev) {
    const keepDist =
      Math.hypot(
        a.info.pinchPoint.x - prev.anchorA.x,
        (a.info.pinchPoint.y - prev.anchorA.y) / aspectRatio,
      ) +
      Math.hypot(
        b.info.pinchPoint.x - prev.anchorB.x,
        (b.info.pinchPoint.y - prev.anchorB.y) / aspectRatio,
      );
    const swapDist =
      Math.hypot(
        a.info.pinchPoint.x - prev.anchorB.x,
        (a.info.pinchPoint.y - prev.anchorB.y) / aspectRatio,
      ) +
      Math.hypot(
        b.info.pinchPoint.x - prev.anchorA.x,
        (b.info.pinchPoint.y - prev.anchorA.y) / aspectRatio,
      );
    return swapDist < keepDist ? [b, a] : [a, b];
  }
  if (a.info.pinchPoint.x !== b.info.pinchPoint.x) {
    return a.info.pinchPoint.x <= b.info.pinchPoint.x ? [a, b] : [b, a];
  }
  return a.key === 'Left' ? [a, b] : [b, a];
}

function filterPoint(
  prev: FilteredPoint | null,
  pt: ScreenPoint,
  nowMs: number,
  cutoffHz: number,
  beta: number,
  aspectRatio = 1,
): FilteredPoint {
  const safeAspect = sanitizeAspectRatio(aspectRatio);
  return {
    x: oneEuro(prev?.x ?? null, pt.x, nowMs, cutoffHz, beta, FILTER_DERIVATIVE_CUTOFF_HZ),
    y: oneEuro(
      prev?.y ?? null,
      pt.y,
      nowMs,
      cutoffHz,
      beta / safeAspect,
      FILTER_DERIVATIVE_CUTOFF_HZ,
    ),
  };
}

function pickMagneticTarget(
  point: ScreenPoint,
  targets: readonly SceneTarget[] | undefined,
  currentHovered: ObjectId | null,
  aspectRatio: number,
): ObjectId | null {
  if (!targets || targets.length === 0) {
    return null;
  }
  let bestId: ObjectId | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const target of targets) {
    const dist = Math.hypot(point.x - target.x, (point.y - target.y) / aspectRatio);
    const effectiveRadius =
      target.id === currentHovered ? target.radius * HOVER_STICKY_FACTOR : target.radius;
    if (dist <= effectiveRadius && dist < bestDist) {
      bestDist = dist;
      bestId = target.id;
    }
  }
  return bestId;
}

function resolvePinchTargetId(
  pinchPoint: ScreenPoint,
  targets: readonly SceneTarget[] | undefined,
  hoveredId: ObjectId | null,
  activeObjectId: ObjectId | null | undefined,
  interactionMode: InteractionMode,
  aspectRatio: number,
): ObjectId | null {
  if (targets === undefined) {
    return activeObjectId ?? null;
  }
  const directHit = pickMagneticTarget(pinchPoint, targets, hoveredId, aspectRatio);
  if (directHit !== null) {
    return directHit;
  }
  if (interactionMode !== 'focus') {
    return null;
  }
  if (activeObjectId && targets.some((t) => t.id === activeObjectId)) {
    return activeObjectId;
  }
  if (targets.length === 1) {
    return targets[0]?.id ?? null;
  }
  return null;
}

interface WindowMotion {
  readonly vx: number;
  readonly vy: number;
  readonly travelX: number;
  readonly travelY: number;
  readonly origin: ScreenPoint;
}

function computeWindowMotion(
  samples: readonly VelocitySample[],
  nowMs: number,
  windowMs: number,
  maxIdleMs: number,
): WindowMotion | null {
  const lastSample = samples[samples.length - 1];
  if (!lastSample || nowMs - lastSample.t > maxIdleMs) {
    return null;
  }
  const recent = samples.filter((s) => lastSample.t - s.t <= windowMs);
  const firstSample = recent[0];
  if (!firstSample) {
    return null;
  }
  let sumDx = 0;
  let sumDy = 0;
  let totalMs = 0;
  for (const s of recent) {
    sumDx += s.dx;
    sumDy += s.dy;
    totalMs += s.dtMs;
  }
  if (totalMs <= 0) {
    return null;
  }
  return {
    vx: (sumDx * MS_PER_SECOND) / totalMs,
    vy: (sumDy * MS_PER_SECOND) / totalMs,
    travelX: sumDx,
    travelY: sumDy,
    origin: { x: firstSample.x0, y: firstSample.y0 },
  };
}

function computeWindowVelocity(
  samples: readonly VelocitySample[],
  nowMs: number,
  windowMs: number,
  maxIdleMs: number,
): { readonly vx: number; readonly vy: number } | null {
  const motion = computeWindowMotion(samples, nowMs, windowMs, maxIdleMs);
  return motion ? { vx: motion.vx, vy: motion.vy } : null;
}

function isValidTwoHandPair(
  a: HandMetrics,
  b: HandMetrics,
  alreadyTracking: boolean,
  aspectRatio: number,
): boolean {
  const minScale = Math.min(a.palmScale, b.palmScale);
  const maxScale = Math.max(a.palmScale, b.palmScale);
  if (maxScale <= 0 || minScale / maxScale < TWO_HAND_MIN_SCALE_RATIO) {
    return false;
  }
  const dist = distance2d(a.palmCenter, b.palmCenter, aspectRatio);
  return dist <= (alreadyTracking ? TWO_HAND_TRACK_MAX_DIST : TWO_HAND_ACQUIRE_MAX_DIST);
}

function clearDwell(s: GestureInternalState): GestureInternalState {
  if (s.dwellTargetId === null && s.dwellAnchor === null && s.dwellSinceMs === null && s.dwellProgress === 0) {
    return s;
  }
  return {
    ...s,
    dwellTargetId: null,
    dwellAnchor: null,
    dwellSinceMs: null,
    dwellProgress: 0,
  };
}

function releaseCurrent(
  s: GestureInternalState,
  nowMs: number,
  commands: Command[],
  emitInertia: boolean,
  lockout: boolean,
): GestureInternalState {
  if (s.engagement === 'idle') {
    return {
      ...s,
      lockout,
      armedDeleteCorner: null,
      cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
    };
  }
  const targetId = s.targetId;
  let nextKind: HoloGestureKind = 'idle';
  let nextLockout = lockout;
  let nextLastDeleteMs = s.lastDeleteMs;
  let releaseSpeed: number | undefined;

  if (emitInertia && s.engagement === 'point_carry' && targetId !== null) {
    const inCooldown = isInDeleteCooldown(s.lastDeleteMs, nowMs);
    const motion = computeWindowMotion(s.dragTrail, nowMs, FLICK_WINDOW_MS, FLICK_MAX_IDLE_MS);
    const flickMatch = motion
      ? detectCornerVelocityFlick({
          origin: motion.origin,
          vx: motion.vx,
          vy: motion.vy,
          travelX: motion.travelX,
          travelY: motion.travelY,
          aspectRatio: s.aspectRatio,
        })
      : null;

    if (!inCooldown && s.armedDeleteCorner !== null) {
      commands.push({
        kind: 'delete',
        id: targetId,
        corner: s.armedDeleteCorner,
        mode: 'drag',
      });
      nextKind = 'corner_delete';
      nextLockout = true;
      nextLastDeleteMs = nowMs;
    } else if (!inCooldown && flickMatch !== null && motion !== null) {
      commands.push({
        kind: 'delete',
        id: targetId,
        corner: flickMatch.corner,
        mode: 'flick',
        vx: motion.vx,
        vy: motion.vy,
      });
      nextKind = 'corner_delete';
      nextLockout = true;
      nextLastDeleteMs = nowMs;
    } else if (
      s.armedDeleteCorner === null &&
      flickMatch === null &&
      motion &&
      Math.hypot(motion.vx, motion.vy) >= FLICK_MIN_SPEED
    ) {
      commands.push({ kind: 'flick', id: targetId, vx: motion.vx, vy: motion.vy });
      nextKind = 'flick';
      nextLockout = true;
    }
  } else if (s.engagement === 'pinch_rotate') {
    const vel = computeWindowVelocity(s.rotateTrail, nowMs, SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
    const speed = vel ? Math.hypot(vel.vx, vel.vy) : 0;
    releaseSpeed = speed * ROTATE_DRAG_RAD_PER_UNIT;
    if (emitInertia && vel && speed >= SPIN_MIN_SPEED) {
      commands.push(
        targetId !== null
          ? { kind: 'spin', id: targetId, velocity: vel.vx, velocityY: vel.vy }
          : { kind: 'spin', velocity: vel.vx, velocityY: vel.vy },
      );
    }
  } else if (s.engagement === 'two_hand') {
    const vel = computeWindowVelocity(s.rotateTrail, nowMs, SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
    const speed = vel ? Math.hypot(vel.vx, vel.vy) : 0;
    releaseSpeed = speed * ROTATE_DRAG_RAD_PER_UNIT;
  }

  if (releaseSpeed !== undefined) {
    commands.push(
      targetId !== null
        ? { kind: 'release', id: targetId, releaseSpeed }
        : { kind: 'release', releaseSpeed },
    );
  } else {
    commands.push(targetId !== null ? { kind: 'release', id: targetId } : { kind: 'release' });
  }

  return {
    ...s,
    engagement: 'idle',
    gestureKind: nextKind,
    lockout: nextLockout,
    pinching: false,
    dragAnchored: false,
    targetId: null,
    dragPoint: null,
    rotatePoint: null,
    rotateAnchor: null,
    edgeOrbitActive: false,
    two: null,
    pairSeenMs: null,
    dragTrail: [],
    rotateTrail: [],
    lastReleaseMs: nowMs,
    lastDeleteMs: nextLastDeleteMs,
    armedDeleteCorner: null,
    cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
  };
}

function updateTwoHandTransform(
  s: GestureInternalState,
  first: HandMetrics,
  second: HandMetrics,
  targetId: ObjectId | null,
  nowMs: number,
  aspectRatio: number,
  commands: Command[],
): GestureInternalState {
  const a = first.pinchPoint;
  const b = second.pinchPoint;
  const prev = s.two;
  const meanScale = (first.palmScale + second.palmScale) / 2;
  const nextRef: TwoHandRef = {
    mid: filterPoint(
      prev?.mid ?? null,
      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      nowMs,
      DRAG_CUTOFF_HZ,
      DRAG_BETA,
      aspectRatio,
    ),
    spanX: oneEuro(
      prev?.spanX ?? null,
      b.x - a.x,
      nowMs,
      DRAG_CUTOFF_HZ,
      DRAG_BETA,
      FILTER_DERIVATIVE_CUTOFF_HZ,
    ),
    spanY: oneEuro(
      prev?.spanY ?? null,
      (b.y - a.y) / aspectRatio,
      nowMs,
      DRAG_CUTOFF_HZ,
      DRAG_BETA,
      FILTER_DERIVATIVE_CUTOFF_HZ,
    ),
    depth: oneEuro(
      prev?.depth ?? null,
      (second.palmScale - first.palmScale) / meanScale,
      nowMs,
      DEPTH_CUTOFF_HZ,
      DEPTH_BETA,
      FILTER_DERIVATIVE_CUTOFF_HZ,
    ),
    anchorA: { x: a.x, y: a.y },
    anchorB: { x: b.x, y: b.y },
  };
  const keepMs = Math.max(SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
  let nextRotateTrail = s.rotateTrail.filter((item) => nowMs - item.t <= keepMs);
  if (prev) {
    const prevSpan = Math.hypot(prev.spanX.x, prev.spanY.x);
    const span = Math.hypot(nextRef.spanX.x, nextRef.spanY.x);
    if (prevSpan >= TWO_HAND_MIN_SPAN && span >= TWO_HAND_MIN_SPAN) {
      const rotation = quatBetween(
        { x: prev.spanX.x, y: -prev.spanY.x, z: DEPTH_GAIN * prev.depth.x * prevSpan },
        { x: nextRef.spanX.x, y: -nextRef.spanY.x, z: DEPTH_GAIN * nextRef.depth.x * span },
      );
      const stepRad =
        2 * Math.atan2(Math.hypot(rotation.x, rotation.y, rotation.z), Math.abs(rotation.w));
      const rawDtMs = Math.max(1, nowMs - prev.mid.x.t);
      nextRotateTrail = [
        ...nextRotateTrail,
        { t: nowMs, dx: stepRad / ROTATE_DRAG_RAD_PER_UNIT, dy: 0, dtMs: rawDtMs, x0: 0, y0: 0 },
      ];
      const factor = Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, span / prevSpan));
      const panX = nextRef.mid.x.x - prev.mid.x.x;
      const panY = nextRef.mid.y.x - prev.mid.y.x;
      const moved = Math.hypot(panX, panY) >= PAN_DEADZONE;
      commands.push(
        targetId !== null
          ? {
              kind: 'transform',
              id: targetId,
              panX: moved ? panX : 0,
              panY: moved ? panY : 0,
              rotation,
              factor,
            }
          : {
              kind: 'transform',
              panX: moved ? panX : 0,
              panY: moved ? panY : 0,
              rotation,
              factor,
            },
      );
    }
  }
  return {
    ...s,
    two: nextRef,
    pairSeenMs: nowMs,
    rotateTrail: nextRotateTrail,
    gestureKind: 'two_hand_zoom',
  };
}

function updatePointCarry(
  s: GestureInternalState,
  sourcePoint: ScreenPoint,
  targetId: ObjectId | null,
  nowMs: number,
  aspectRatio: number,
  commands: Command[],
  rawPoint: boolean,
): GestureInternalState {
  const keepMs = Math.max(FLICK_WINDOW_MS, FLICK_MAX_IDLE_MS);
  if (!rawPoint) {
    // Tay đang bung ra (chờ debounce đổi dáng): giữ nguyên dragPoint/armedDeleteCorner và không ghi nhiễu giật ngón vào dragTrail.
    return {
      ...clearDwell(s),
      dragTrail: s.dragTrail.filter((item) => nowMs - item.t <= keepMs),
    };
  }

  const prev = s.dragPoint;
  const next = filterPoint(prev, sourcePoint, nowMs, DRAG_CUTOFF_HZ, DRAG_BETA, aspectRatio);
  const curPt: ScreenPoint = { x: next.x.x, y: next.y.x };
  const inCooldown = isInDeleteCooldown(s.lastDeleteMs, nowMs);
  const armedCorner =
    targetId !== null ? updateDragCornerArm(curPt, s.armedDeleteCorner, aspectRatio) : null;

  const base: GestureInternalState = {
    ...clearDwell(s),
    dragPoint: next,
    hoveredId: targetId,
    armedDeleteCorner: armedCorner,
    gestureKind: 'point_carry',
  };

  if (!prev || targetId === null) {
    const hint = computeCornerDeleteHint({
      active: targetId !== null,
      point: curPt,
      armedCorner,
      flickCorner: null,
      inCooldown,
      aspectRatio,
    });
    return {
      ...base,
      cornerDeleteHint: hint,
      gestureKind: hint.targetCorner !== null ? 'corner_delete' : 'point_carry',
    };
  }

  const dx = next.x.x - prev.x.x;
  const dy = next.y.x - prev.y.x;
  const dtMs = Math.max(1, nowMs - prev.x.t);
  const dist = Math.hypot(dx, dy);
  let nextTrail = s.dragTrail.filter((item) => nowMs - item.t <= keepMs);

  if (dist >= MOVE_DEADZONE_SCREEN && dist <= MAX_STEP_SCREEN) {
    commands.push(
      s.dragAnchored
        ? {
            kind: 'move',
            id: targetId,
            dx,
            dy,
            to: curPt,
          }
        : {
            kind: 'move',
            id: targetId,
            dx,
            dy,
          },
    );
    const sample: VelocitySample = {
      t: nowMs,
      dx,
      dy,
      dtMs,
      x0: prev.x.x,
      y0: prev.y.x,
    };
    nextTrail = [...nextTrail, sample];
  }

  const motion = computeWindowMotion(nextTrail, nowMs, FLICK_WINDOW_MS, FLICK_MAX_IDLE_MS);
  const flickPreview = motion
    ? detectCornerVelocityFlick({
        origin: motion.origin,
        vx: motion.vx,
        vy: motion.vy,
        travelX: motion.travelX,
        travelY: motion.travelY,
        aspectRatio,
      })
    : null;
  const hint = computeCornerDeleteHint({
    active: true,
    point: curPt,
    armedCorner,
    flickCorner: flickPreview?.corner ?? null,
    inCooldown,
    aspectRatio,
  });

  return {
    ...base,
    dragTrail: nextTrail,
    cornerDeleteHint: hint,
    gestureKind: hint.targetCorner !== null ? 'corner_delete' : 'point_carry',
  };
}

function updatePinchRotate(
  s: GestureInternalState,
  sourcePoint: ScreenPoint,
  palmScale: number,
  targetId: ObjectId | null,
  nowMs: number,
  aspectRatio: number,
  commands: Command[],
  rawPinch: boolean,
): GestureInternalState {
  const keepMs = Math.max(SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
  if (!rawPinch) {
    // Tay đang bung ra (chờ debounce đổi dáng): không xoay, không orbit, không cập nhật điểm lọc, không ghi trail.
    return {
      ...clearDwell(s),
      gestureKind: 'pinch_rotate',
      edgeOrbitActive: false,
      rotateTrail: s.rotateTrail.filter((item) => nowMs - item.t <= keepMs),
    };
  }
  const prev = s.rotatePoint;
  const next = filterPoint(prev, sourcePoint, nowMs, ROTATE_CUTOFF_HZ, ROTATE_BETA, aspectRatio);
  const cur: ScreenPoint = { x: next.x.x, y: next.y.x };
  const anchor = s.rotateAnchor ?? cur;
  const base: GestureInternalState = {
    ...clearDwell(s),
    rotatePoint: next,
    rotateAnchor: anchor,
    gestureKind: 'pinch_rotate',
    edgeOrbitActive: false,
  };
  if (!prev) {
    return base;
  }

  const rawDtMs = nowMs - prev.x.t;
  const trail = s.rotateTrail.filter((item) => nowMs - item.t <= keepMs);

  const isoDx = next.x.x - prev.x.x;
  const isoDy = (next.y.x - prev.y.x) / aspectRatio;
  const isoDist = Math.hypot(isoDx, isoDy);
  const handValid =
    palmScale > 0 &&
    Number.isFinite(isoDist) &&
    isoDist / palmScale >= ROTATE_DEADZONE_PALMS &&
    isoDist <= MAX_STEP_SCREEN;

  let handDx = 0;
  let handDy = 0;
  if (handValid) {
    const gain = velocityGain(isoDist, rawDtMs, palmScale) * COMFORT_ROTATE_MULTIPLIER;
    const assisted = axisAssist(isoDx, isoDy);
    handDx = assisted.x * gain;
    handDy = assisted.y * gain;
  }

  const orbit = edgeOrbitVelocity(cur, anchor, aspectRatio);
  const orbitDtS = Math.min(EDGE_ORBIT_MAX_DT_MS, Math.max(0, rawDtMs)) / MS_PER_SECOND;
  const orbitDx = orbit.x * orbitDtS;
  const orbitDy = orbit.y * orbitDtS;
  const orbitActive = orbitDx !== 0 || orbitDy !== 0;

  if (!handValid && !orbitActive) {
    return {
      ...base,
      rotateTrail: trail,
    };
  }

  const outDx = handDx + orbitDx;
  const outDy = handDy + orbitDy;
  commands.push(
    targetId !== null
      ? { kind: 'rotate', id: targetId, dx: outDx, dy: outDy }
      : { kind: 'rotate', dx: outDx, dy: outDy },
  );
  // Phần tự xoay vùng biên không đưa vào rotateTrail để thả tay ở biên dừng ngay, không sinh spin.
  const nextTrail = handValid
    ? [...trail, { t: nowMs, dx: handDx, dy: handDy, dtMs: Math.max(1, rawDtMs), x0: 0, y0: 0 }]
    : trail;
  return {
    ...base,
    edgeOrbitActive: orbitActive,
    rotateTrail: nextTrail,
  };
}

/**
 * Hợp đồng 4 dáng tay tách bạch tuyệt đối (0% xung đột):
 * - 🟢 2 tay cùng chụm (P1): Zoom + xoay 3D trục 2 tay
 * - 🔵/🟡 1 ngón trỏ (P2): Rà giữ yên 600ms (rung <= 0.035 đẳng hướng) → khóa chọn & dời 1:1 + flick
 * - 🟣 1 tay chụm 2 ngón hoặc cụm 5 ngón (P3): Xoay 360° mọi hướng + spin
 * - 🔴 Xòe thẳng 5 ngón (P4): Thả hình & giữ yên 150ms phanh dừng (vùng bảo vệ 320ms sau gạt/xoay)
 */
export function step(state: GestureMachineState, frame: HandFrame): StepOutput {
  const nowMs = frame.timestampMs;
  const prev = state.internal ?? EMPTY_INTERNAL;
  if (!Number.isFinite(nowMs) || (prev.lastTimestampMs !== null && nowMs <= prev.lastTimestampMs)) {
    return { state, commands: [] };
  }

  const commands: Command[] = [];
  const aspectRatio = sanitizeAspectRatio(frame.aspectRatio);
  const hands = observeHands(
    frame,
    prev,
    state.active ? prev.primaryHandedness : null,
    nowMs,
    aspectRatio,
  );
  const primary = hands[0];
  const secondary = hands[1];
  const actionLock: ActionLock = frame.actionLock ?? 'auto';
  const interactionMode: InteractionMode = frame.interactionMode ?? 'direct';

  if (!primary) {
    const lostForMs = prev.lastSeenMs === null ? 0 : nowMs - prev.lastSeenMs;
    if (!state.active || lostForMs > LOST_HAND_GRACE_MS) {
      const released = clearDwell(releaseCurrent(prev, nowMs, commands, false, false));
      if (prev.hoveredId !== null) {
        commands.push({ kind: 'hover', id: null, point: null });
      }
      return {
        state: withInternal(
          state,
          {
            ...released,
            lastTimestampMs: nowMs,
            lastHandCount: 0,
            primaryHandedness: null,
            lastPrimaryPalm: null,
            lastSecondaryPalm: null,
            confirmedPose: 'none',
            hoveredId: null,
            pointer: null,
            brakeAnchor: null,
            stillSinceMs: null,
            brakeLatched: false,
            gestureKind: 'idle',
          },
          { sinceMs: state.active ? state.sinceMs : null },
        ),
        commands,
      };
    }
    return {
      state: withInternal(state, {
        ...prev,
        lastTimestampMs: nowMs,
        lastHandCount: 0,
        lastSecondaryPalm: null,
        dragAnchored: false,
        dragPoint: null,
        rotatePoint: null,
        rotateAnchor: null,
        edgeOrbitActive: false,
        two: null,
        brakeAnchor: null,
        stillSinceMs: null,
      }),
      commands,
    };
  }

  const tracks: Partial<Record<Handedness, PoseTrack>> = {};
  for (const h of hands) {
    tracks[h.key] = h.track;
  }

  let s: GestureInternalState = {
    ...prev,
    tracks,
    confirmedPose: primary.track.confirmed,
    lastTimestampMs: nowMs,
    lastSeenMs: nowMs,
    lastHandCount: hands.length,
    aspectRatio,
    lastPrimaryPalm: { x: primary.info.palmCenter.x, y: primary.info.palmCenter.y },
    lastSecondaryPalm: secondary
      ? { x: secondary.info.palmCenter.x, y: secondary.info.palmCenter.y }
      : null,
  };

  if (!state.active) {
    if (primary.info.pose === 'open') {
      const since = s.holdSinceMs ?? nowMs;
      if (nowMs - since >= ENABLE_HOLD_MS) {
        return {
          state: withInternal(
            state,
            {
              ...clearDwell(s),
              primaryHandedness: primary.key,
              holdSinceMs: null,
              holdLostAtMs: null,
              gestureKind: 'hover',
            },
            { active: true, sinceMs: nowMs },
          ),
          commands,
        };
      }
      return {
        state: withInternal(
          state,
          { ...clearDwell(s), holdSinceMs: since, holdLostAtMs: null },
          { sinceMs: since },
        ),
        commands,
      };
    }
    if (s.holdSinceMs !== null) {
      const lostAt = s.holdLostAtMs ?? nowMs;
      if (nowMs - lostAt <= HOLD_FLICKER_GRACE_MS) {
        return {
          state: withInternal(state, { ...clearDwell(s), holdLostAtMs: lostAt }),
          commands,
        };
      }
    }
    return {
      state: withInternal(
        state,
        { ...clearDwell(s), holdSinceMs: null, holdLostAtMs: null },
        { sinceMs: null },
      ),
      commands,
    };
  }

  if (
    prev.primaryHandedness !== null &&
    hands.length === 1 &&
    primary.key !== prev.primaryHandedness &&
    s.engagement !== 'two_hand'
  ) {
    s = clearDwell(releaseCurrent(s, nowMs, commands, false, false));
    s = {
      ...s,
      primaryHandedness: primary.key,
      pointer: null,
    };
  } else {
    s = {
      ...s,
      primaryHandedness: prev.primaryHandedness ?? primary.key,
    };
  }

  if (state.mode !== 'explore') {
    const released = clearDwell(releaseCurrent(s, nowMs, commands, false, false));
    return { state: withInternal(state, released), commands };
  }

  const activeFallbackId: ObjectId | null = frame.activeObjectId ?? frame.targets?.[0]?.id ?? null;

  const rawPointer =
    primary.track.confirmed === 'pinch' ? primary.info.pinchPoint : primary.info.indexTip;
  const nextPointer = filterPoint(
    s.pointer,
    rawPointer,
    nowMs,
    POINTER_CUTOFF_HZ,
    POINTER_BETA,
    aspectRatio,
  );
  const pointerPos: ScreenPoint = { x: nextPointer.x.x, y: nextPointer.y.x };
  s = { ...s, pointer: nextPointer };

  const allowZoom = actionLock === 'auto' || actionLock === 'zoom';
  const allowMove = actionLock === 'auto' || actionLock === 'move';
  const allowRotate = actionLock === 'auto' || actionLock === 'rotate';

  const bothPinch =
    allowZoom &&
    secondary !== undefined &&
    primary.track.confirmed === 'pinch' &&
    secondary.track.confirmed === 'pinch' &&
    isValidTwoHandPair(primary.info, secondary.info, s.engagement === 'two_hand', aspectRatio);

  // --- (P1) 🟢 2 TAY CÙNG CHỤM: Phóng to / Thu nhỏ + Xoay trục 2 tay ---
  if (bothPinch && secondary !== undefined) {
    s = clearDwell(s);
    const [first, second] = orderTwoHands(primary, secondary, s.two, aspectRatio);
    const midPt: ScreenPoint = {
      x: (first.info.pinchPoint.x + second.info.pinchPoint.x) / 2,
      y: (first.info.pinchPoint.y + second.info.pinchPoint.y) / 2,
    };
    const chosenId =
      s.engagement === 'two_hand'
        ? (s.targetId ?? activeFallbackId)
        : (activeFallbackId ??
          s.targetId ??
          pickMagneticTarget(midPt, frame.targets, s.hoveredId, aspectRatio));

    if (s.engagement !== 'two_hand') {
      s = releaseCurrent(s, nowMs, commands, false, false);
      if (chosenId !== null) {
        commands.push({ kind: 'select', id: chosenId });
        commands.push({
          kind: 'grab',
          id: chosenId,
          points: [first.info.pinchPoint, second.info.pinchPoint],
        });
      } else {
        commands.push({ kind: 'grab', points: [first.info.pinchPoint, second.info.pinchPoint] });
      }
      s = {
        ...s,
        engagement: 'two_hand',
        lockout: false,
        pinching: true,
        targetId: chosenId,
        two: null,
        brakeAnchor: null,
        stillSinceMs: null,
        brakeLatched: false,
      };
    }

    const updated = updateTwoHandTransform(
      s,
      first.info,
      second.info,
      s.targetId,
      nowMs,
      aspectRatio,
      commands,
    );
    return { state: withInternal(state, updated), commands };
  }

  if (s.engagement === 'two_hand') {
    const surviving =
      primary.track.confirmed === 'pinch'
        ? primary
        : secondary !== undefined && secondary.track.confirmed === 'pinch'
          ? secondary
          : null;
    if (surviving !== null && allowRotate) {
      const keptTargetId = s.targetId;
      commands.push(
        keptTargetId !== null
          ? { kind: 'release', id: keptTargetId, releaseSpeed: 0 }
          : { kind: 'release', releaseSpeed: 0 },
      );
      const anchoredRotate = filterPoint(
        null,
        surviving.info.pinchPoint,
        nowMs,
        ROTATE_CUTOFF_HZ,
        ROTATE_BETA,
        aspectRatio,
      );
      return {
        state: withInternal(state, {
          ...clearDwell(s),
          primaryHandedness: surviving.key,
          lastPrimaryPalm: {
            x: surviving.info.palmCenter.x,
            y: surviving.info.palmCenter.y,
          },
          engagement: 'pinch_rotate',
          gestureKind: 'pinch_rotate',
          lockout: false,
          pinching: true,
          dragAnchored: false,
          targetId: keptTargetId,
          rotatePoint: anchoredRotate,
          rotateAnchor: {
            x: anchoredRotate.x.x,
            y: anchoredRotate.y.x,
          },
          edgeOrbitActive: false,
          two: null,
          pairSeenMs: null,
          rotateTrail: [],
          brakeAnchor: null,
          stillSinceMs: null,
          brakeLatched: false,
        }),
        commands,
      };
    }
    s = releaseCurrent(s, nowMs, commands, false, !allowRotate);
  }

  if (s.lockout && primary.track.confirmed !== 'pinch') {
    s = { ...s, lockout: false };
  }

  const isPointPose = primary.track.confirmed === 'point';
  const wantsRotate = allowRotate && !s.lockout && primary.track.confirmed === 'pinch';

  // --- (P2a) 🟡 ĐANG MANG HÌNH BẰNG 1 NGÓN TRỎ (point_carry): dời tự do 1:1 & flick/xóa góc khi thả ---
  if (s.engagement === 'point_carry') {
    if (isPointPose && allowMove) {
      const updated = updatePointCarry(
        s,
        primary.info.indexTip,
        s.targetId,
        nowMs,
        aspectRatio,
        commands,
        primary.info.pose === 'point',
      );
      return { state: withInternal(state, updated), commands };
    }
    s = releaseCurrent(s, nowMs, commands, true, false);
  }

  if (s.engagement === 'pinch_rotate' && !wantsRotate) {
    s = releaseCurrent(s, nowMs, commands, true, false);
  }

  // --- (P3) 🟣 1 TAY CHỤM (2 ngón hoặc cụm 5 ngón): CHỈ Xoay 360° mọi hướng + spin ---
  if (wantsRotate && !s.lockout) {
    s = clearDwell(s);
    let canRotate = true;
    if (s.engagement !== 'pinch_rotate') {
      const rotateId = resolvePinchTargetId(
        pointerPos,
        frame.targets,
        s.hoveredId,
        frame.activeObjectId,
        interactionMode,
        aspectRatio,
      );
      if (frame.targets !== undefined && rotateId === null) {
        s = {
          ...s,
          lockout: true,
          pinching: false,
          targetId: null,
          edgeOrbitActive: false,
        };
        canRotate = false;
      } else {
        if (rotateId !== null && rotateId !== frame.activeObjectId) {
          commands.push({ kind: 'select', id: rotateId });
        }
        s = {
          ...s,
          engagement: 'pinch_rotate',
          pinching: true,
          dragAnchored: false,
          targetId: rotateId,
          rotatePoint: null,
          rotateAnchor: null,
          edgeOrbitActive: false,
          rotateTrail: [],
          brakeAnchor: null,
          stillSinceMs: null,
          brakeLatched: false,
        };
      }
    }

    if (canRotate) {
      const updated = updatePinchRotate(
        s,
        primary.info.pinchPoint,
        primary.info.palmScale,
        s.targetId,
        nowMs,
        aspectRatio,
        commands,
        primary.info.pose === 'pinch',
      );
      return { state: withInternal(state, updated), commands };
    }
  }

  // --- (P2b) 🔵 1 NGÓN TRỎ: Rà chọn + giữ yên 600ms (dung sai rung 0.035 đẳng hướng) → khóa point_carry ---
  if (isPointPose) {
    const hoveredId = pickMagneticTarget(pointerPos, frame.targets, s.hoveredId, aspectRatio);
    commands.push({ kind: 'hover', id: hoveredId, point: pointerPos });

    const basePoint: GestureInternalState = {
      ...s,
      hoveredId,
      brakeAnchor: null,
      stillSinceMs: null,
      brakeLatched: false,
    };

    if (hoveredId !== null && allowMove) {
      if (s.dwellTargetId === hoveredId && s.dwellAnchor !== null && s.dwellSinceMs !== null) {
        const drift = Math.hypot(
          pointerPos.x - s.dwellAnchor.x,
          (pointerPos.y - s.dwellAnchor.y) / aspectRatio,
        );
        if (drift <= POINT_DWELL_RADIUS) {
          const elapsed = nowMs - s.dwellSinceMs;
          if (elapsed >= POINT_DWELL_MS) {
            commands.push({ kind: 'select', id: hoveredId });
            commands.push({ kind: 'grab', id: hoveredId, points: [pointerPos] });
            const startArmed = updateDragCornerArm(pointerPos, null, aspectRatio);
            const startHint = computeCornerDeleteHint({
              active: true,
              point: pointerPos,
              armedCorner: startArmed,
              flickCorner: null,
              inCooldown: isInDeleteCooldown(basePoint.lastDeleteMs, nowMs),
              aspectRatio,
            });
            return {
              state: withInternal(state, {
                ...clearDwell(basePoint),
                engagement: 'point_carry',
                gestureKind: startHint.targetCorner !== null ? 'corner_delete' : 'point_carry',
                pinching: false,
                dragAnchored: true,
                targetId: hoveredId,
                hoveredId,
                armedDeleteCorner: startArmed,
                cornerDeleteHint: startHint,
                dragPoint: filterPoint(
                  null,
                  pointerPos,
                  nowMs,
                  DRAG_CUTOFF_HZ,
                  DRAG_BETA,
                  aspectRatio,
                ),
                dragTrail: [],
              }),
              commands,
            };
          }
          const dwellProgress = Math.min(1, Math.max(0, elapsed / POINT_DWELL_MS));
          return {
            state: withInternal(state, {
              ...basePoint,
              dwellTargetId: hoveredId,
              dwellAnchor: s.dwellAnchor,
              dwellSinceMs: s.dwellSinceMs,
              dwellProgress,
              gestureKind: 'dwell',
            }),
            commands,
          };
        }
      }

      return {
        state: withInternal(state, {
          ...basePoint,
          dwellTargetId: hoveredId,
          dwellAnchor: pointerPos,
          dwellSinceMs: nowMs,
          dwellProgress: 0,
          gestureKind: 'dwell',
        }),
        commands,
      };
    }

    return {
      state: withInternal(state, {
        ...clearDwell(basePoint),
        gestureKind: 'hover',
      }),
      commands,
    };
  }

  // --- (P4) 🔴 XÒE THẲNG ĐỦ 5 NGÓN: Thả & Phanh dừng tức thì sau 150ms (bảo vệ 320ms sau gạt/xoay) ---
  s = clearDwell(s);
  const hoveredId = pickMagneticTarget(pointerPos, frame.targets, s.hoveredId, aspectRatio);
  commands.push({ kind: 'hover', id: hoveredId, point: pointerPos });

  let stillSinceMs = s.stillSinceMs;
  let brakeAnchor = s.brakeAnchor;
  let brakeLatched = s.brakeLatched;
  let gestureKind: HoloGestureKind = s.gestureKind === 'flick' ? 'flick' : 'idle';

  const pastReleaseGuard =
    s.lastReleaseMs === null || nowMs - s.lastReleaseMs >= POST_RELEASE_BRAKE_GUARD_MS;

  if (primary.track.confirmed === 'open' && primary.info.spread && pastReleaseGuard) {
    const palmPt: ScreenPoint = { x: primary.info.palmCenter.x, y: primary.info.palmCenter.y };
    if (brakeAnchor === null) {
      brakeAnchor = palmPt;
      stillSinceMs = nowMs;
    } else {
      const driftPalms =
        Math.hypot(palmPt.x - brakeAnchor.x, (palmPt.y - brakeAnchor.y) / aspectRatio) /
        primary.info.palmScale;
      if (driftPalms > BRAKE_MAX_DRIFT_PALMS) {
        brakeAnchor = palmPt;
        stillSinceMs = nowMs;
        brakeLatched = false;
      } else if (!brakeLatched && stillSinceMs !== null && nowMs - stillSinceMs >= BRAKE_HOLD_MS) {
        commands.push(
          activeFallbackId !== null ? { kind: 'brake', id: activeFallbackId } : { kind: 'brake' },
        );
        brakeLatched = true;
        gestureKind = 'brake';
      }
    }
  } else {
    brakeAnchor = null;
    stillSinceMs = null;
    brakeLatched = false;
  }

  return {
    state: withInternal(state, {
      ...s,
      hoveredId,
      brakeAnchor,
      stillSinceMs,
      brakeLatched,
      gestureKind,
    }),
    commands,
  };
}
