// © 2026 JLD. Bảo lưu mọi quyền.
import { angularGain, quatBetween } from './motion';
import { oneEuro, type FilterState } from './one-euro';
import {
  distance2d,
  measureHand,
  sanitizeAspectRatio,
  type HandMetrics,
  type PoseKind,
} from './pose';
import type {
  ActionLock,
  Command,
  GestureMode,
  GestureState,
  HandFrame,
  HoloGestureKind,
  ObjectId,
  SceneTarget,
  ScreenPoint,
} from './types';

type Handedness = 'Left' | 'Right';

export type Engagement = 'idle' | 'two_hand' | 'pinch_move' | 'fist_rotate';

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
}

export interface GestureInternalState {
  readonly lastTimestampMs: number | null;
  readonly lastSeenMs: number | null;
  readonly primaryHandedness: Handedness | null;
  readonly lastPrimaryPalm: ScreenPoint | null;
  readonly holdSinceMs: number | null;
  readonly holdLostAtMs: number | null;
  readonly tracks: Readonly<Partial<Record<Handedness, PoseTrack>>>;
  readonly engagement: Engagement;
  readonly gestureKind: HoloGestureKind;
  readonly lockout: boolean;
  readonly pinching: boolean;
  readonly dragAnchored: boolean;
  readonly targetId: ObjectId | null;
  readonly hoveredId: ObjectId | null;
  readonly pointer: FilteredPoint | null;
  readonly dragPoint: FilteredPoint | null;
  readonly rotatePoint: FilteredPoint | null;
  readonly pinchRatio: number;
  readonly two: TwoHandRef | null;
  readonly pairSeenMs: number | null;
  readonly dragTrail: readonly VelocitySample[];
  readonly rotateTrail: readonly VelocitySample[];
  readonly lastReleaseMs: number | null;
  readonly brakeAnchor: ScreenPoint | null;
  readonly stillSinceMs: number | null;
  readonly brakeLatched: boolean;
}

export interface GestureMachineState extends GestureState {
  readonly internal?: GestureInternalState;
}

export const ENABLE_HOLD_MS = 500;
export const HOLD_FLICKER_GRACE_MS = 120;
export const LOST_HAND_GRACE_MS = 250;
export const PINCH_CONFIRM_MS = 20;
export const FIST_CONFIRM_MS = 25;
export const POINT_CONFIRM_MS = 20;
export const OPEN_CONFIRM_MS = 45;
export const NEUTRAL_CONFIRM_MS = 40;
export const BRAKE_HOLD_MS = 150;
export const POST_RELEASE_BRAKE_GUARD_MS = 320;
export const FLICK_WINDOW_MS = 150;
export const SPIN_WINDOW_MS = 150;

const MS_PER_SECOND = 1000;
// Thông số One Euro phản hồi siêu nhanh (chống rung khi đứng yên, đi thẳng 1:1 không trễ khi chuyển động).
const POINTER_CUTOFF_HZ = 6.0;
const POINTER_BETA = 0.4;
const DRAG_CUTOFF_HZ = 5.5;
const DRAG_BETA = 0.35;
const ROTATE_CUTOFF_HZ = 5.0;
const ROTATE_BETA = 0.35;
const DEPTH_CUTOFF_HZ = 2.0;
const DEPTH_BETA = 0.08;

const MOVE_DEADZONE_SCREEN = 0.0008;
const MAX_STEP_SCREEN = 0.38;
const OPENING_RATIO_DELTA = 0.045;
const PINCH_OPENING_GUARD_RATIO = 0.44;
const FLICK_MIN_SPEED = 0.44;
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
  primaryHandedness: null,
  lastPrimaryPalm: null,
  holdSinceMs: null,
  holdLostAtMs: null,
  tracks: {},
  engagement: 'idle',
  gestureKind: 'idle',
  lockout: false,
  pinching: false,
  dragAnchored: false,
  targetId: null,
  hoveredId: null,
  pointer: null,
  dragPoint: null,
  rotatePoint: null,
  pinchRatio: 0,
  two: null,
  pairSeenMs: null,
  dragTrail: [],
  rotateTrail: [],
  lastReleaseMs: null,
  brakeAnchor: null,
  stillSinceMs: null,
  brakeLatched: false,
};

export function createGestureState(
  mode: GestureMode = 'explore',
  startActive = false,
): GestureMachineState {
  return {
    mode,
    active: startActive,
    sinceMs: startActive ? 0 : null,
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
  if (pose === 'fist') {
    return FIST_CONFIRM_MS;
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
      const probe = measureHand(hand, prev.tracks[preferred]?.confirmed ?? 'none', aspectRatio);
      const samePhysicalHand =
        probe !== null &&
        Math.hypot(
          probe.palmCenter.x - prev.lastPrimaryPalm.x,
          (probe.palmCenter.y - prev.lastPrimaryPalm.y) / aspectRatio,
        ) <= SINGLE_HAND_FLIP_MAX_DIST;
      key = samePhysicalHand ? preferred : hand.handedness;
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
): FilteredPoint {
  return {
    x: oneEuro(prev?.x ?? null, pt.x, nowMs, cutoffHz, beta),
    y: oneEuro(prev?.y ?? null, pt.y, nowMs, cutoffHz, beta),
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

function computeWindowVelocity(
  samples: readonly VelocitySample[],
  nowMs: number,
  windowMs: number,
  maxIdleMs: number,
): { readonly vx: number; readonly vy: number } | null {
  const lastSample = samples[samples.length - 1];
  if (!lastSample || nowMs - lastSample.t > maxIdleMs) {
    return null;
  }
  const recent = samples.filter((s) => lastSample.t - s.t <= windowMs);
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
  };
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

function releaseCurrent(
  s: GestureInternalState,
  nowMs: number,
  commands: Command[],
  emitInertia: boolean,
  lockout: boolean,
): GestureInternalState {
  if (s.engagement === 'idle') {
    return { ...s, lockout };
  }
  const targetId = s.targetId;
  let nextKind: HoloGestureKind = 'idle';

  if (emitInertia && s.engagement === 'pinch_move' && targetId !== null) {
    const vel = computeWindowVelocity(s.dragTrail, nowMs, FLICK_WINDOW_MS, FLICK_MAX_IDLE_MS);
    if (vel && Math.hypot(vel.vx, vel.vy) >= FLICK_MIN_SPEED) {
      commands.push({ kind: 'flick', id: targetId, vx: vel.vx, vy: vel.vy });
      nextKind = 'flick';
    }
  } else if (emitInertia && s.engagement === 'fist_rotate') {
    const vel = computeWindowVelocity(s.rotateTrail, nowMs, SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
    if (vel && Math.hypot(vel.vx, vel.vy) >= SPIN_MIN_SPEED) {
      commands.push(
        targetId !== null
          ? { kind: 'spin', id: targetId, velocity: vel.vx, velocityY: vel.vy }
          : { kind: 'spin', velocity: vel.vx, velocityY: vel.vy },
      );
    }
  }

  commands.push(targetId !== null ? { kind: 'release', id: targetId } : { kind: 'release' });

  return {
    ...s,
    engagement: 'idle',
    gestureKind: nextKind,
    lockout,
    pinching: false,
    dragAnchored: false,
    targetId: null,
    dragPoint: null,
    rotatePoint: null,
    two: null,
    pairSeenMs: null,
    dragTrail: [],
    rotateTrail: [],
    lastReleaseMs: nowMs,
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
    ),
    spanX: oneEuro(prev?.spanX ?? null, b.x - a.x, nowMs, DRAG_CUTOFF_HZ, DRAG_BETA),
    spanY: oneEuro(
      prev?.spanY ?? null,
      (b.y - a.y) / aspectRatio,
      nowMs,
      DRAG_CUTOFF_HZ,
      DRAG_BETA,
    ),
    depth: oneEuro(
      prev?.depth ?? null,
      (second.palmScale - first.palmScale) / meanScale,
      nowMs,
      DEPTH_CUTOFF_HZ,
      DEPTH_BETA,
    ),
    anchorA: { x: a.x, y: a.y },
    anchorB: { x: b.x, y: b.y },
  };
  if (prev) {
    const prevSpan = Math.hypot(prev.spanX.x, prev.spanY.x);
    const span = Math.hypot(nextRef.spanX.x, nextRef.spanY.x);
    if (prevSpan >= TWO_HAND_MIN_SPAN && span >= TWO_HAND_MIN_SPAN) {
      const rotation = quatBetween(
        { x: prev.spanX.x, y: -prev.spanY.x, z: DEPTH_GAIN * prev.depth.x * prevSpan },
        { x: nextRef.spanX.x, y: -nextRef.spanY.x, z: DEPTH_GAIN * nextRef.depth.x * span },
      );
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
    gestureKind: 'two_hand_zoom',
  };
}

function updatePinchMove(
  s: GestureInternalState,
  sourcePoint: ScreenPoint,
  pinchRatio: number,
  targetId: ObjectId | null,
  nowMs: number,
  commands: Command[],
): GestureInternalState {
  const prev = s.dragPoint;
  const next = filterPoint(prev, sourcePoint, nowMs, DRAG_CUTOFF_HZ, DRAG_BETA);
  const opening =
    pinchRatio > PINCH_OPENING_GUARD_RATIO && pinchRatio > s.pinchRatio + OPENING_RATIO_DELTA;

  const base: GestureInternalState = {
    ...s,
    dragPoint: next,
    pinchRatio,
    gestureKind: 'grab_move',
  };

  if (!prev || opening || targetId === null) {
    return base;
  }

  const dx = next.x.x - prev.x.x;
  const dy = next.y.x - prev.y.x;
  const dtMs = Math.max(1, nowMs - prev.x.t);
  const dist = Math.hypot(dx, dy);
  const keepMs = Math.max(FLICK_WINDOW_MS, FLICK_MAX_IDLE_MS);
  if (dist < MOVE_DEADZONE_SCREEN || dist > MAX_STEP_SCREEN) {
    return {
      ...base,
      dragTrail: s.dragTrail.filter((item) => nowMs - item.t <= keepMs),
    };
  }

  commands.push(
    s.dragAnchored
      ? {
          kind: 'move',
          id: targetId,
          dx,
          dy,
          to: { x: next.x.x, y: next.y.x },
        }
      : {
          kind: 'move',
          id: targetId,
          dx,
          dy,
        },
  );
  const sample: VelocitySample = { t: nowMs, dx, dy, dtMs };
  return {
    ...base,
    dragTrail: [...s.dragTrail.filter((item) => nowMs - item.t <= keepMs), sample],
  };
}

function updateFistRotate(
  s: GestureInternalState,
  sourcePoint: ScreenPoint,
  palmScale: number,
  targetId: ObjectId | null,
  nowMs: number,
  aspectRatio: number,
  commands: Command[],
): GestureInternalState {
  const prev = s.rotatePoint;
  const next = filterPoint(prev, sourcePoint, nowMs, ROTATE_CUTOFF_HZ, ROTATE_BETA);
  const base: GestureInternalState = {
    ...s,
    rotatePoint: next,
    gestureKind: 'fist_rotate',
  };
  if (!prev) {
    return base;
  }

  const dx = next.x.x - prev.x.x;
  const dy = next.y.x - prev.y.x;
  const isoDx = dx;
  const isoDy = dy / aspectRatio;
  const dtMs = Math.max(1, nowMs - prev.x.t);
  const isoDist = Math.hypot(isoDx, isoDy);
  const keepMs = Math.max(SPIN_WINDOW_MS, SPIN_MAX_IDLE_MS);
  if (isoDist / palmScale < ROTATE_DEADZONE_PALMS || isoDist > MAX_STEP_SCREEN) {
    return {
      ...base,
      rotateTrail: s.rotateTrail.filter((item) => nowMs - item.t <= keepMs),
    };
  }

  const speedPalmsPerSec = (isoDist * MS_PER_SECOND) / dtMs / palmScale;
  const gain = angularGain(speedPalmsPerSec) * COMFORT_ROTATE_MULTIPLIER;
  const scaledDx = isoDx * gain;
  const scaledDy = isoDy * gain;
  commands.push(
    targetId !== null
      ? { kind: 'rotate', id: targetId, dx: scaledDx, dy: scaledDy }
      : { kind: 'rotate', dx: scaledDx, dy: scaledDy },
  );
  const sample: VelocitySample = { t: nowMs, dx: scaledDx, dy: scaledDy, dtMs };
  return {
    ...base,
    rotateTrail: [...s.rotateTrail.filter((item) => nowMs - item.t <= keepMs), sample],
  };
}

/**
 * Hợp đồng 5 dáng tay tách bạch tuyệt đối (0% xung đột):
 * - 🟢 2 tay cùng chụm (P1): Zoom + xoay 3D trục 2 tay
 * - 🟡 1 tay chụm (P2): Cầm dính 1:1 & Gạt hình
 * - 🟣 1 tay nắm đấm (P3): Xoay 360° mọi hướng
 * - 🔵 1 ngón trỏ chỉ thẳng (P4): Rà ngắm & chọn hình
 * - 🔴 Xòe đủ 5 ngón giữ yên 150ms (P5): Phanh dừng (có vùng bảo vệ 320ms sau gạt/xoay)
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

  if (!primary) {
    const lostForMs = prev.lastSeenMs === null ? 0 : nowMs - prev.lastSeenMs;
    if (!state.active || lostForMs > LOST_HAND_GRACE_MS) {
      const released = releaseCurrent(prev, nowMs, commands, false, false);
      if (prev.hoveredId !== null) {
        commands.push({ kind: 'hover', id: null, point: null });
      }
      return {
        state: {
          ...state,
          sinceMs: state.active ? state.sinceMs : null,
          internal: {
            ...released,
            lastTimestampMs: nowMs,
            primaryHandedness: null,
            lastPrimaryPalm: null,
            hoveredId: null,
            pointer: null,
            brakeAnchor: null,
            stillSinceMs: null,
            brakeLatched: false,
            gestureKind: 'idle',
          },
        },
        commands,
      };
    }
    return {
      state: {
        ...state,
        internal: {
          ...prev,
          lastTimestampMs: nowMs,
          dragAnchored: false,
          dragPoint: null,
          rotatePoint: null,
          two: null,
          brakeAnchor: null,
          stillSinceMs: null,
        },
      },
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
    lastTimestampMs: nowMs,
    lastSeenMs: nowMs,
    lastPrimaryPalm: { x: primary.info.palmCenter.x, y: primary.info.palmCenter.y },
  };

  if (!state.active) {
    if (primary.info.pose === 'open') {
      const since = s.holdSinceMs ?? nowMs;
      if (nowMs - since >= ENABLE_HOLD_MS) {
        return {
          state: {
            ...state,
            active: true,
            sinceMs: nowMs,
            internal: {
              ...s,
              primaryHandedness: primary.key,
              holdSinceMs: null,
              holdLostAtMs: null,
              gestureKind: 'hover',
            },
          },
          commands,
        };
      }
      return {
        state: {
          ...state,
          sinceMs: since,
          internal: { ...s, holdSinceMs: since, holdLostAtMs: null },
        },
        commands,
      };
    }
    if (s.holdSinceMs !== null) {
      const lostAt = s.holdLostAtMs ?? nowMs;
      if (nowMs - lostAt <= HOLD_FLICKER_GRACE_MS) {
        return {
          state: { ...state, internal: { ...s, holdLostAtMs: lostAt } },
          commands,
        };
      }
    }
    return {
      state: {
        ...state,
        sinceMs: null,
        internal: { ...s, holdSinceMs: null, holdLostAtMs: null },
      },
      commands,
    };
  }

  s = {
    ...s,
    primaryHandedness: prev.primaryHandedness ?? primary.key,
  };

  if (state.mode !== 'explore') {
    const released = releaseCurrent(s, nowMs, commands, false, false);
    return { state: { ...state, internal: released }, commands };
  }

  const activeFallbackId: ObjectId | null = frame.activeObjectId ?? frame.targets?.[0]?.id ?? null;

  const rawPointer =
    primary.track.confirmed === 'pinch' ? primary.info.pinchPoint : primary.info.indexTip;
  const nextPointer = filterPoint(s.pointer, rawPointer, nowMs, POINTER_CUTOFF_HZ, POINTER_BETA);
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
    const [first, second] = orderTwoHands(primary, secondary, s.two, aspectRatio);
    const midPt: ScreenPoint = {
      x: (first.info.pinchPoint.x + second.info.pinchPoint.x) / 2,
      y: (first.info.pinchPoint.y + second.info.pinchPoint.y) / 2,
    };
    const chosenId =
      s.engagement === 'two_hand'
        ? (s.targetId ?? activeFallbackId)
        : (activeFallbackId ?? pickMagneticTarget(midPt, frame.targets, s.hoveredId, aspectRatio));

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
    return { state: { ...state, internal: updated }, commands };
  }

  if (s.engagement === 'two_hand') {
    if (secondary === undefined && nowMs - (s.pairSeenMs ?? nowMs) <= LOST_HAND_GRACE_MS) {
      return { state: { ...state, internal: { ...s, two: null } }, commands };
    }
    s = releaseCurrent(s, nowMs, commands, false, true);
  }

  if (s.lockout && primary.track.confirmed !== 'pinch') {
    s = { ...s, lockout: false };
  }

  const wantsMove =
    allowMove &&
    !s.lockout &&
    (primary.track.confirmed === 'pinch' ||
      (actionLock === 'move' && primary.track.confirmed === 'fist'));

  const wantsRotate =
    allowRotate &&
    !s.lockout &&
    (primary.track.confirmed === 'fist' ||
      (actionLock === 'rotate' && primary.track.confirmed === 'pinch'));

  if (s.engagement === 'fist_rotate' && !wantsRotate) {
    const slippedToPinch = actionLock === 'auto' && primary.track.confirmed === 'pinch';
    s = releaseCurrent(s, nowMs, commands, true, slippedToPinch);
  }

  // --- (P2) 🟡 1 TAY CHỤM: CHỈ Cầm dính 1:1 & Gạt hình (100% không xoay nhầm) ---
  if (wantsMove && !s.lockout) {
    const moveSource =
      primary.track.confirmed === 'fist' ? primary.info.palmCenter : primary.info.pinchPoint;
    const moveRatio = primary.track.confirmed === 'fist' ? 0 : primary.info.pinchRatio;

    if (s.engagement !== 'pinch_move') {
      s = releaseCurrent(s, nowMs, commands, false, false);
      const picked =
        pickMagneticTarget(moveSource, frame.targets, s.hoveredId, aspectRatio) ??
        s.hoveredId ??
        activeFallbackId;
      if (picked !== null) {
        commands.push({ kind: 'select', id: picked });
        commands.push({ kind: 'grab', id: picked, points: [moveSource] });
      } else {
        commands.push({ kind: 'grab', points: [moveSource] });
      }
      s = {
        ...s,
        engagement: 'pinch_move',
        pinching: true,
        dragAnchored: true,
        targetId: picked,
        hoveredId: picked,
        dragPoint: null,
        dragTrail: [],
        pinchRatio: moveRatio,
        brakeAnchor: null,
        stillSinceMs: null,
        brakeLatched: false,
      };
    }

    const updated = updatePinchMove(s, moveSource, moveRatio, s.targetId, nowMs, commands);
    return { state: { ...state, internal: updated }, commands };
  }

  if (s.engagement === 'pinch_move') {
    s = releaseCurrent(s, nowMs, commands, true, false);
  }

  // --- (P3) 🟣 1 TAY NẮM ĐẤM: CHỈ Xoay 360° mọi hướng (100% không cầm/gạt nhầm) ---
  if (wantsRotate && !s.lockout) {
    const rotateSource =
      primary.track.confirmed === 'pinch' ? primary.info.pinchPoint : primary.info.palmCenter;

    if (s.engagement !== 'fist_rotate') {
      s = releaseCurrent(s, nowMs, commands, false, false);
      const rotateId = s.hoveredId ?? activeFallbackId;
      if (rotateId !== null) {
        commands.push({ kind: 'select', id: rotateId });
      }
      s = {
        ...s,
        engagement: 'fist_rotate',
        pinching: false,
        dragAnchored: false,
        targetId: rotateId,
        rotatePoint: null,
        rotateTrail: [],
        brakeAnchor: null,
        stillSinceMs: null,
        brakeLatched: false,
      };
    }

    const updated = updateFistRotate(
      s,
      rotateSource,
      primary.info.palmScale,
      s.targetId,
      nowMs,
      aspectRatio,
      commands,
    );
    return { state: { ...state, internal: updated }, commands };
  }

  // --- (P4) 🔵 1 NGÓN TRỎ CHỈ THẲNG: Rà ngắm & chọn hình từ tính (không kích phanh) ---
  if (primary.track.confirmed === 'point') {
    const hoveredId = pickMagneticTarget(pointerPos, frame.targets, s.hoveredId, aspectRatio);
    commands.push({ kind: 'hover', id: hoveredId, point: pointerPos });
    return {
      state: {
        ...state,
        internal: {
          ...s,
          hoveredId,
          brakeAnchor: null,
          stillSinceMs: null,
          brakeLatched: false,
          gestureKind: 'hover',
        },
      },
      commands,
    };
  }

  // --- (P5) 🔴 XÒE THẲNG ĐỦ 5 NGÓN: Phanh dừng tức thì (có bảo vệ 320ms sau khi vừa gạt/xoay) ---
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
    state: {
      ...state,
      internal: {
        ...s,
        hoveredId,
        brakeAnchor,
        stillSinceMs,
        brakeLatched,
        gestureKind,
      },
    },
    commands,
  };
}
