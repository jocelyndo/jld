// © 2026 JLD. Bảo lưu mọi quyền.
import { IDENTITY_QUAT } from './motion';
import type { Quat } from './types';

export const VIEW_SNAP_THRESHOLD_DEG = 6;
export const VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S = 0.65;
export const ROTATE_DRAG_RAD_PER_UNIT = 5.6;
export const SPIN_GAIN_RAD_S = 3.5;
export const SGK_DEFAULT_ROT_X = 0.34;
export const SGK_DEFAULT_ROT_Y = -0.58;

const MIN_QUAT_NORM = 1e-9;
const ANGLE_BOUNDARY_EPSILON_DEG = 1e-9;
const RAD_TO_DEG = 180 / Math.PI;

export interface ViewSnapPreset {
  readonly id: string;
  readonly label: string;
  readonly quaternion: Quat;
}

export interface ViewSnapMatch {
  readonly preset: ViewSnapPreset;
  readonly quaternion: Quat;
  readonly angleDeg: number;
}

/** Chuẩn hóa quaternion về độ dài đơn vị; trả null nếu chứa NaN/Infinity hoặc độ dài gần 0. */
export function normalizeQuat(q: Quat): Quat | null {
  if (
    !Number.isFinite(q.x) ||
    !Number.isFinite(q.y) ||
    !Number.isFinite(q.z) ||
    !Number.isFinite(q.w)
  ) {
    return null;
  }
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!(len > MIN_QUAT_NORM) || !Number.isFinite(len)) {
    return null;
  }
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len };
}

/** Chuyển góc Euler thứ tự intrinsic 'YXZ' sang quaternion đơn vị (khớp THREE.Euler 'YXZ'). */
export function quatFromEulerYXZ(rxRad: number, ryRad: number, rzRad = 0): Quat {
  if (!Number.isFinite(rxRad) || !Number.isFinite(ryRad) || !Number.isFinite(rzRad)) {
    return IDENTITY_QUAT;
  }
  const c1 = Math.cos(rxRad / 2);
  const s1 = Math.sin(rxRad / 2);
  const c2 = Math.cos(ryRad / 2);
  const s2 = Math.sin(ryRad / 2);
  const c3 = Math.cos(rzRad / 2);
  const s3 = Math.sin(rzRad / 2);
  return (
    normalizeQuat({
      x: s1 * c2 * c3 + c1 * s2 * s3,
      y: c1 * s2 * c3 - s1 * c2 * s3,
      z: c1 * c2 * s3 - s1 * s2 * c3,
      w: c1 * c2 * c3 + s1 * s2 * s3,
    }) ?? IDENTITY_QUAT
  );
}

function alignHemisphere(reference: Quat, candidate: Quat): Quat {
  const dot =
    reference.x * candidate.x +
    reference.y * candidate.y +
    reference.z * candidate.z +
    reference.w * candidate.w;
  if (dot < 0) {
    return { x: -candidate.x, y: -candidate.y, z: -candidate.z, w: -candidate.w };
  }
  return candidate;
}

function unitQuatAngleDeg(a: Quat, alignedB: Quat): number {
  const diffNorm = Math.hypot(
    a.x - alignedB.x,
    a.y - alignedB.y,
    a.z - alignedB.z,
    a.w - alignedB.w,
  );
  const sumNorm = Math.hypot(
    a.x + alignedB.x,
    a.y + alignedB.y,
    a.z + alignedB.z,
    a.w + alignedB.w,
  );
  return 4 * Math.atan2(diffNorm, sumNorm) * RAD_TO_DEG;
}

/** Khoảng cách góc trắc địa (độ, trong [0, 180]) giữa 2 quaternion trên SO(3), bất biến dấu q ≡ -q. */
export function quatAngularDistanceDeg(a: Quat, b: Quat): number | null {
  const na = normalizeQuat(a);
  const nb = normalizeQuat(b);
  if (!na || !nb) {
    return null;
  }
  return unitQuatAngleDeg(na, alignHemisphere(na, nb));
}

export const SGK_VIEW_PRESETS: readonly ViewSnapPreset[] = [
  {
    id: 'sgk-34',
    label: 'Góc chuẩn SGK',
    quaternion: quatFromEulerYXZ(SGK_DEFAULT_ROT_X, SGK_DEFAULT_ROT_Y, 0),
  },
  {
    id: 'sgk-34-right',
    label: 'Phối cảnh 3/4 phải',
    quaternion: quatFromEulerYXZ(SGK_DEFAULT_ROT_X, -SGK_DEFAULT_ROT_Y, 0),
  },
  {
    id: 'front',
    label: 'Chính diện',
    quaternion: quatFromEulerYXZ(0, 0, 0),
  },
  {
    id: 'top',
    label: 'Từ trên xuống',
    quaternion: quatFromEulerYXZ(Math.PI / 2, 0, 0),
  },
  {
    id: 'bottom',
    label: 'Mặt đáy',
    quaternion: quatFromEulerYXZ(-Math.PI / 2, 0, 0),
  },
  {
    id: 'side-right',
    label: 'Mặt bên phải',
    quaternion: quatFromEulerYXZ(0, -Math.PI / 2, 0),
  },
  {
    id: 'side-left',
    label: 'Mặt bên trái',
    quaternion: quatFromEulerYXZ(0, Math.PI / 2, 0),
  },
  {
    id: 'back',
    label: 'Mặt sau',
    quaternion: quatFromEulerYXZ(0, Math.PI, 0),
  },
];

/** Chỉ cho phép hút góc chuẩn SGK khi tốc độ xoay lúc thả tay nhỏ (ý định căn chỉnh). */
export function shouldAllowMagneticViewSnap(
  releaseAngularSpeedRadPerSec: number,
  maxReleaseSpeedRadPerSec = VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S,
): boolean {
  if (
    !Number.isFinite(releaseAngularSpeedRadPerSec) ||
    !Number.isFinite(maxReleaseSpeedRadPerSec) ||
    releaseAngularSpeedRadPerSec < 0 ||
    maxReleaseSpeedRadPerSec < 0
  ) {
    return false;
  }
  return releaseAngularSpeedRadPerSec <= maxReleaseSpeedRadPerSec;
}

/** Tìm góc nhìn chuẩn gần nhất trong ngưỡng ±thresholdDeg; trả quaternion đích cùng bán cầu để slerp ngắn nhất. */
export function findMagneticViewSnap(
  current: Quat,
  presets: readonly ViewSnapPreset[] = SGK_VIEW_PRESETS,
  thresholdDeg = VIEW_SNAP_THRESHOLD_DEG,
): ViewSnapMatch | null {
  if (!Number.isFinite(thresholdDeg) || thresholdDeg < 0 || presets.length === 0) {
    return null;
  }
  const normCurrent = normalizeQuat(current);
  if (!normCurrent) {
    return null;
  }

  let best: ViewSnapMatch | null = null;
  for (const preset of presets) {
    const normPreset = normalizeQuat(preset.quaternion);
    if (!normPreset) {
      continue;
    }
    const aligned = alignHemisphere(normCurrent, normPreset);
    const angleDeg = unitQuatAngleDeg(normCurrent, aligned);
    if (
      Number.isFinite(angleDeg) &&
      angleDeg <= thresholdDeg + ANGLE_BOUNDARY_EPSILON_DEG &&
      (best === null || angleDeg < best.angleDeg)
    ) {
      best = {
        preset,
        quaternion: aligned,
        angleDeg,
      };
    }
  }
  return best;
}
