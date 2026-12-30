// © 2026 JLD. Bảo lưu mọi quyền.
import type { Vec3 } from '@jld/geo-kernel';
import { sanitizeAspectRatio } from './pose';

export const HAND_LANDMARK_COUNT = 21;
export const LEAD_MAX_AGE_MS = 35;
export const LEAD_TIME_GAIN = 0.7;
export const LEAD_MAX_OFFSET = 0.06;
export const LEAD_RESET_GAP_MS = 220;
export const LEAD_STALE_START_MS = 120;
export const LEAD_STALE_FADE_MS = 80;

const MIN_DT_SEC = 0.002;
const MAX_DT_SEC = 0.22;
const TELEPORT_DISP_THRESHOLD = 0.28;
const STATIONARY_DISP_EPS = 0.0012;
const MIN_PREDICT_SPEED = 0.025;
const FULL_PREDICT_SPEED = 0.08;
const REVERSAL_SPEED_EPS = 0.03;
const DECEL_SPEED_EPS = 0.05;
const VEL_EMA_ALPHA = 0.65;
const MAX_SAMPLE_COUNT = 1000;

const PALM_SPEED_INDICES: readonly number[] = [0, 5, 9, 13, 17, 8];

export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface HandLeadConfig {
  readonly maxAgeMs: number;
  readonly timeGain: number;
  readonly maxLead: number;
  readonly resetGapMs: number;
  readonly aspectRatio?: number;
}

export interface HandLeadState {
  readonly posX: Float64Array;
  readonly posY: Float64Array;
  readonly posZ: Float64Array;
  readonly velX: Float64Array;
  readonly velY: Float64Array;
  readonly prevInstVelX: Float64Array;
  readonly prevInstVelY: Float64Array;
  readonly leadGain: Float64Array;
  captureTs: number;
  sampleCount: number;
  hasSample: boolean;
  handSpeed: number;
  aspectRatio: number;
}

export function createHandLeadState(): HandLeadState {
  return {
    posX: new Float64Array(HAND_LANDMARK_COUNT),
    posY: new Float64Array(HAND_LANDMARK_COUNT),
    posZ: new Float64Array(HAND_LANDMARK_COUNT),
    velX: new Float64Array(HAND_LANDMARK_COUNT),
    velY: new Float64Array(HAND_LANDMARK_COUNT),
    prevInstVelX: new Float64Array(HAND_LANDMARK_COUNT),
    prevInstVelY: new Float64Array(HAND_LANDMARK_COUNT),
    leadGain: new Float64Array(HAND_LANDMARK_COUNT),
    captureTs: 0,
    sampleCount: 0,
    hasSample: false,
    handSpeed: 0,
    aspectRatio: 1,
  };
}

export function resetHandLeadState(state: HandLeadState): void {
  state.posX.fill(0);
  state.posY.fill(0);
  state.posZ.fill(0);
  state.velX.fill(0);
  state.velY.fill(0);
  state.prevInstVelX.fill(0);
  state.prevInstVelY.fill(0);
  state.leadGain.fill(0);
  state.captureTs = 0;
  state.sampleCount = 0;
  state.hasSample = false;
  state.handSpeed = 0;
  state.aspectRatio = 1;
}

export function computeLeadMs(
  nowMs: number,
  captureTs: number,
  maxAgeMs = LEAD_MAX_AGE_MS,
  timeGain = LEAD_TIME_GAIN,
): number {
  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(captureTs) ||
    !Number.isFinite(maxAgeMs) ||
    !Number.isFinite(timeGain)
  ) {
    return 0;
  }
  const rawAge = nowMs - captureTs;
  if (rawAge <= 0) {
    return 0;
  }
  const safeMaxAge = Math.max(0, maxAgeMs);
  const safeGain = Math.min(1, Math.max(0, timeGain));
  const baseLead = Math.min(safeMaxAge, rawAge) * safeGain;
  if (rawAge > LEAD_STALE_START_MS) {
    const staleFactor = Math.max(0, 1 - (rawAge - LEAD_STALE_START_MS) / LEAD_STALE_FADE_MS);
    return baseLead * staleFactor;
  }
  return baseLead;
}

function storeFreshSample(
  state: HandLeadState,
  landmarks: readonly Vec3[],
  captureTimestampMs: number,
): void {
  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    const pt = landmarks[i];
    if (!pt) {
      continue;
    }
    state.posX[i] = pt.x;
    state.posY[i] = pt.y;
    state.posZ[i] = pt.z;
    state.velX[i] = 0;
    state.velY[i] = 0;
    state.prevInstVelX[i] = 0;
    state.prevInstVelY[i] = 0;
    state.leadGain[i] = 0;
  }
  state.captureTs = captureTimestampMs;
  state.sampleCount = 1;
  state.hasSample = true;
  state.handSpeed = 0;
}

export function updateHandLeadState(
  state: HandLeadState,
  landmarks: readonly Vec3[],
  captureTimestampMs: number,
  config?: Partial<HandLeadConfig>,
): boolean {
  if (!Number.isFinite(captureTimestampMs) || landmarks.length < HAND_LANDMARK_COUNT) {
    return false;
  }
  if (state.hasSample && captureTimestampMs <= state.captureTs) {
    return false;
  }

  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) {
      return false;
    }
  }

  const safeAspect = sanitizeAspectRatio(config?.aspectRatio);
  state.aspectRatio = safeAspect;

  const resetGapMs =
    config?.resetGapMs !== undefined &&
    Number.isFinite(config.resetGapMs) &&
    config.resetGapMs > 0
      ? config.resetGapMs
      : LEAD_RESET_GAP_MS;

  if (!state.hasSample || captureTimestampMs - state.captureTs > resetGapMs) {
    storeFreshSample(state, landmarks, captureTimestampMs);
    return true;
  }

  const wrist = landmarks[0];
  const middleMcp = landmarks[9];
  if (wrist && middleMcp) {
    const prevPalmX = ((state.posX[0] ?? 0) + (state.posX[9] ?? 0)) * 0.5;
    const prevPalmY = ((state.posY[0] ?? 0) + (state.posY[9] ?? 0)) * 0.5;
    const currPalmX = (wrist.x + middleMcp.x) * 0.5;
    const currPalmY = (wrist.y + middleMcp.y) * 0.5;
    if (
      Math.hypot(currPalmX - prevPalmX, (currPalmY - prevPalmY) / safeAspect) >
      TELEPORT_DISP_THRESHOLD
    ) {
      storeFreshSample(state, landmarks, captureTimestampMs);
      return true;
    }
  }

  const dtSec = (captureTimestampMs - state.captureTs) / 1000;
  if (!Number.isFinite(dtSec) || dtSec < MIN_DT_SEC || dtSec > MAX_DT_SEC) {
    storeFreshSample(state, landmarks, captureTimestampMs);
    return true;
  }

  state.sampleCount = Math.min(MAX_SAMPLE_COUNT, state.sampleCount + 1);
  const warmupFactor = state.sampleCount <= 1 ? 0 : state.sampleCount === 2 ? 0.5 : 1;

  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    const pt = landmarks[i];
    if (!pt) {
      continue;
    }
    const prevX = state.posX[i] ?? pt.x;
    const prevY = state.posY[i] ?? pt.y;
    const dx = pt.x - prevX;
    const dy = pt.y - prevY;
    const disp = Math.hypot(dx, dy / safeAspect);

    let instVx = 0;
    let instVy = 0;
    if (disp >= STATIONARY_DISP_EPS) {
      instVx = dx / dtSec;
      instVy = dy / dtSec;
    }
    const instIsoVy = instVy / safeAspect;
    const instSpeed = Math.hypot(instVx, instIsoVy);

    const pvx = state.prevInstVelX[i] ?? 0;
    const pvy = (state.prevInstVelY[i] ?? 0) / safeAspect;
    const prevSpeed = Math.hypot(pvx, pvy);

    let dirFactor = 1;
    if (prevSpeed > REVERSAL_SPEED_EPS && instSpeed > REVERSAL_SPEED_EPS) {
      const cosAngle = (pvx * instVx + pvy * instIsoVy) / (prevSpeed * instSpeed);
      if (cosAngle <= 0.1) {
        dirFactor = 0;
      } else if (cosAngle < 0.7) {
        dirFactor = (cosAngle - 0.1) / 0.6;
      }
    }

    let decelFactor = 1;
    if (prevSpeed > DECEL_SPEED_EPS) {
      const ratio = instSpeed / prevSpeed;
      if (ratio <= 0.35) {
        decelFactor = 0;
      } else if (ratio < 0.75) {
        decelFactor = (ratio - 0.35) / 0.4;
      }
    }

    let speedFactor = 1;
    if (instSpeed <= MIN_PREDICT_SPEED) {
      speedFactor = 0;
    } else if (instSpeed < FULL_PREDICT_SPEED) {
      speedFactor = (instSpeed - MIN_PREDICT_SPEED) / (FULL_PREDICT_SPEED - MIN_PREDICT_SPEED);
    }

    const gain = warmupFactor * dirFactor * decelFactor * speedFactor;

    if (dirFactor === 0 || instSpeed <= MIN_PREDICT_SPEED) {
      state.velX[i] = 0;
      state.velY[i] = 0;
    } else {
      let vx = (state.velX[i] ?? 0) * (1 - VEL_EMA_ALPHA) + instVx * VEL_EMA_ALPHA;
      let vy = (state.velY[i] ?? 0) * (1 - VEL_EMA_ALPHA) + instVy * VEL_EMA_ALPHA;
      if (instSpeed < prevSpeed) {
        const blendedSpeed = Math.hypot(vx, vy / safeAspect);
        if (blendedSpeed > instSpeed && blendedSpeed > 0) {
          const cap = instSpeed / blendedSpeed;
          vx *= cap;
          vy *= cap;
        }
      }
      state.velX[i] = vx;
      state.velY[i] = vy;
    }

    state.prevInstVelX[i] = instVx;
    state.prevInstVelY[i] = instVy;
    state.leadGain[i] = gain;
    state.posX[i] = pt.x;
    state.posY[i] = pt.y;
    state.posZ[i] = pt.z;
  }

  let speedSum = 0;
  for (let k = 0; k < PALM_SPEED_INDICES.length; k += 1) {
    const idx = PALM_SPEED_INDICES[k] ?? 0;
    speedSum += Math.hypot(
      state.prevInstVelX[idx] ?? 0,
      (state.prevInstVelY[idx] ?? 0) / safeAspect,
    );
  }
  state.handSpeed = speedSum / PALM_SPEED_INDICES.length;
  state.captureTs = captureTimestampMs;
  return true;
}

export function predictHandLandmarks(
  state: HandLeadState,
  nowMs: number,
  out: readonly MutableVec3[],
  config?: Partial<HandLeadConfig>,
): number {
  if (!state.hasSample || out.length < HAND_LANDMARK_COUNT) {
    return 0;
  }
  const safeAspect = sanitizeAspectRatio(config?.aspectRatio ?? state.aspectRatio);
  const leadSec = computeLeadMs(nowMs, state.captureTs, config?.maxAgeMs, config?.timeGain) / 1000;
  const maxLead =
    config?.maxLead !== undefined && Number.isFinite(config.maxLead) && config.maxLead >= 0
      ? Math.min(LEAD_MAX_OFFSET, config.maxLead)
      : LEAD_MAX_OFFSET;

  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    const target = out[i];
    if (!target) {
      continue;
    }
    const g = state.leadGain[i] ?? 0;
    let ox = (state.velX[i] ?? 0) * leadSec * g;
    let oy = (state.velY[i] ?? 0) * leadSec * g;
    const mag = Math.hypot(ox, oy / safeAspect);
    if (mag > maxLead && mag > 0) {
      const scale = maxLead / mag;
      ox *= scale;
      oy *= scale;
    }
    target.x = (state.posX[i] ?? 0) + ox;
    target.y = (state.posY[i] ?? 0) + oy;
    target.z = state.posZ[i] ?? 0;
  }
  return HAND_LANDMARK_COUNT;
}
