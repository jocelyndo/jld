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

export const GAIN_MIN = 0.7;
export const GAIN_MAX = 3.2;
const GAIN_SPEED_LOW = 1;
const GAIN_SPEED_HIGH = 7;

export const LIFT_WINDOW_MS = 220;
const LIFT_MIN_AGE_MS = 120;
const LIFT_MIN_INTERVALS = 2;
const LIFT_MIN_TRAVEL_PALMS = 0.9;
const LIFT_MIN_SPEED_PALMS_S = 4;
const LIFT_VERTICAL_DOMINANCE = 1.8;

const ANTIPARALLEL_EPSILON = 1e-6;
export const IDENTITY_QUAT: Quat = { x: 0, y: 0, z: 0, w: 1 };

/** Độ khuếch đại góc phi tuyến theo tốc độ tay (đơn vị: cỡ lòng bàn tay mỗi giây). */
export function angularGain(speedPalmsPerSec: number): number {
  const raw = (speedPalmsPerSec - GAIN_SPEED_LOW) / (GAIN_SPEED_HIGH - GAIN_SPEED_LOW);
  const t = Math.min(1, Math.max(0, raw));
  return GAIN_MIN + (GAIN_MAX - GAIN_MIN) * t * t * (3 - 2 * t);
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
