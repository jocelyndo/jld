// © 2026 JLD. Bảo lưu mọi quyền.
import type { Quat, ScreenPoint } from './types';

export interface TimedPoint extends ScreenPoint {
  readonly t: number;
}

export interface Direction3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const MS_PER_SECOND = 1000;

export const GAIN_MIN = 0.85;
export const GAIN_MAX = 2.8;
const GAIN_SPEED_LOW = 1;
const GAIN_SPEED_HIGH = 7;

export const AXIS_ASSIST_DEG = 12;
export const AXIS_ASSIST_FULL_DEG = 8;
export const AXIS_MINOR_FACTOR = 0.18;

export const EDGE_ZONE_MARGIN = 0.12;
export const EDGE_ORBIT_COMFORT_RADIUS = 0.25;
export const EDGE_ORBIT_COMFORT_RAMP = 0.15;
export const EDGE_ORBIT_MAX_SPEED = 0.75;
export const EDGE_ORBIT_MAX_DT_MS = 50;

export const LIFT_WINDOW_MS = 220;
const LIFT_MIN_AGE_MS = 120;
const LIFT_MIN_INTERVALS = 2;
const LIFT_MIN_TRAVEL_PALMS = 0.9;
const LIFT_MIN_SPEED_PALMS_S = 4;
const LIFT_VERTICAL_DOMINANCE = 1.8;

const ANTIPARALLEL_EPSILON = 1e-6;
const ZERO_POINT: ScreenPoint = { x: 0, y: 0 };
const RAD_TO_DEG = 180 / Math.PI;
export const IDENTITY_QUAT: Quat = { x: 0, y: 0, z: 0, w: 1 };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge1 <= edge0) {
    return value >= edge1 ? 1 : 0;
  }
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Độ khuếch đại góc phi tuyến theo tốc độ tay (đơn vị: cỡ lòng bàn tay mỗi giây). */
export function angularGain(speedPalmsPerSec: number): number {
  if (!Number.isFinite(speedPalmsPerSec) || speedPalmsPerSec <= 0) {
    return GAIN_MIN;
  }
  const t = smoothstep(GAIN_SPEED_LOW, GAIN_SPEED_HIGH, speedPalmsPerSec);
  return GAIN_MIN + (GAIN_MAX - GAIN_MIN) * t;
}

/** Gain góc theo tốc độ tay đẳng hướng; chặn dt<=0, NaN, Infinity. */
export function velocityGain(isoDist: number, dtMs: number, palmScale: number): number {
  if (
    !(dtMs > 0) ||
    !(palmScale > 0) ||
    !Number.isFinite(isoDist) ||
    !Number.isFinite(dtMs) ||
    !Number.isFinite(palmScale)
  ) {
    return GAIN_MIN;
  }
  return angularGain((Math.abs(isoDist) * MS_PER_SECOND) / dtMs / palmScale);
}

/** Trợ lực thẳng trục: lệch <= 8° nén trục phụ 18%, mượt dần tới 12°, >= 12° mở tự do 360°. */
export function axisAssist(dx: number, dy: number): ScreenPoint {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
    return ZERO_POINT;
  }
  const theta = Math.atan2(Math.abs(dy), Math.abs(dx)) * RAD_TO_DEG;
  const devH = theta;
  const devV = 90 - theta;
  if (devH <= devV) {
    const factor =
      AXIS_MINOR_FACTOR +
      (1 - AXIS_MINOR_FACTOR) * smoothstep(AXIS_ASSIST_FULL_DEG, AXIS_ASSIST_DEG, devH);
    return { x: dx, y: dy * factor };
  }
  const factor =
    AXIS_MINOR_FACTOR +
    (1 - AXIS_MINOR_FACTOR) * smoothstep(AXIS_ASSIST_FULL_DEG, AXIS_ASSIST_DEG, devV);
  return { x: dx * factor, y: dy };
}

/** Vận tốc góc tự xoay liên tục khi điểm chụm vào vùng biên hoặc vượt bán kính thoải mái. */
export function edgeOrbitVelocity(
  point: ScreenPoint,
  anchor: ScreenPoint,
  aspectRatio: number,
): ScreenPoint {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(anchor.x) ||
    !Number.isFinite(anchor.y) ||
    !(aspectRatio > 0) ||
    !Number.isFinite(aspectRatio)
  ) {
    return ZERO_POINT;
  }
  const dl = clamp01((EDGE_ZONE_MARGIN - point.x) / EDGE_ZONE_MARGIN);
  const dr = clamp01((point.x - (1 - EDGE_ZONE_MARGIN)) / EDGE_ZONE_MARGIN);
  const dt = clamp01((EDGE_ZONE_MARGIN - point.y) / EDGE_ZONE_MARGIN);
  const db = clamp01((point.y - (1 - EDGE_ZONE_MARGIN)) / EDGE_ZONE_MARGIN);
  const dEdge = Math.max(dl, dr, dt, db);
  const edgeX = dr - dl;
  const edgeY = db - dt;

  const ox = point.x - anchor.x;
  const oy = (point.y - anchor.y) / aspectRatio;
  const r = Math.hypot(ox, oy);
  const dComfort = clamp01((r - EDGE_ORBIT_COMFORT_RADIUS) / EDGE_ORBIT_COMFORT_RAMP);
  const comfortX = r > ANTIPARALLEL_EPSILON ? (ox / r) * dComfort : 0;
  const comfortY = r > ANTIPARALLEL_EPSILON ? (oy / r) * dComfort : 0;

  const depth = Math.min(1, Math.max(dEdge, dComfort));
  if (depth <= 0) {
    return ZERO_POINT;
  }
  const vx = edgeX + comfortX;
  const vy = edgeY + comfortY;
  const len = Math.hypot(vx, vy);
  if (len < 1e-9 || !Number.isFinite(len)) {
    return ZERO_POINT;
  }
  const speed = EDGE_ORBIT_MAX_SPEED * depth;
  const outX = (vx / len) * speed;
  const outY = (vy / len) * speed;
  if (!Number.isFinite(outX) || !Number.isFinite(outY)) {
    return ZERO_POINT;
  }
  return { x: outX, y: outY };
}

/** Quaternion quay hướng `from` sang hướng `to` theo cung ngắn nhất. */
export function quatBetween(from: Direction3, to: Direction3): Quat {
  const lenFrom = Math.hypot(from.x, from.y, from.z);
  const lenTo = Math.hypot(to.x, to.y, to.z);
  const scale = lenFrom * lenTo;
  if (scale <= 0) {
    return IDENTITY_QUAT;
  }
  const x = (from.y * to.z - from.z * to.y) / scale;
  const y = (from.z * to.x - from.x * to.z) / scale;
  const z = (from.x * to.y - from.y * to.x) / scale;
  const w = 1 + (from.x * to.x + from.y * to.y + from.z * to.z) / scale;
  const norm = Math.hypot(x, y, z, w);
  if (norm < ANTIPARALLEL_EPSILON) {
    return IDENTITY_QUAT;
  }
  return { x: x / norm, y: y / norm, z: z / norm, w: w / norm };
}

/** Tốc độ nâng (đơn vị màn hình/giây) nếu cửa sổ mẫu là một cú vẫy lên, ngược lại null. */
export function detectLift(samples: readonly TimedPoint[], palmScale: number): number | null {
  const last = samples[samples.length - 1];
  if (!last || palmScale <= 0) {
    return null;
  }
  for (let i = 0; i < samples.length - LIFT_MIN_INTERVALS; i += 1) {
    const start = samples[i];
    if (!start) {
      continue;
    }
    const ageMs = last.t - start.t;
    if (ageMs < LIFT_MIN_AGE_MS || ageMs > LIFT_WINDOW_MS) {
      continue;
    }
    const rise = start.y - last.y;
    const drift = Math.abs(last.x - start.x);
    const speed = (rise * MS_PER_SECOND) / ageMs;
    if (
      rise / palmScale >= LIFT_MIN_TRAVEL_PALMS &&
      rise > LIFT_VERTICAL_DOMINANCE * drift &&
      speed / palmScale >= LIFT_MIN_SPEED_PALMS_S
    ) {
      return speed;
    }
  }
  return null;
}
