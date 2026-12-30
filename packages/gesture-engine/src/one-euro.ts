// © 2026 JLD. Bảo lưu mọi quyền.
export interface FilterState {
  readonly t: number;
  readonly x: number;
  readonly dx: number;
}

export const DEFAULT_MIN_CUTOFF_HZ = 1;
export const DEFAULT_BETA = 0.007;
export const DEFAULT_DERIVATIVE_CUTOFF_HZ = 1;
export const FILTER_RESET_GAP_MS = 300;

const MS_PER_SECOND = 1000;
const MIN_SAFE_CUTOFF_HZ = 1e-4;

const smoothingAlpha = (cutoffHz: number, dtSec: number): number =>
  1 / (1 + 1 / (2 * Math.PI * cutoffHz * dtSec));

/** Bộ lọc One Euro thuần; thời gian tính bằng mili giây, tự đặt lại sau khoảng mất dấu dài. */
export function oneEuro(
  prev: FilterState | null,
  x: number,
  t: number,
  minCutoff = DEFAULT_MIN_CUTOFF_HZ,
  beta = DEFAULT_BETA,
  dCutoff = DEFAULT_DERIVATIVE_CUTOFF_HZ,
): FilterState {
  if (!Number.isFinite(x) || !Number.isFinite(t)) {
    return prev ?? { t: 0, x: 0, dx: 0 };
  }
  if (!prev) {
    return { t, x, dx: 0 };
  }
  const dtMs = t - prev.t;
  if (dtMs <= 0) {
    return prev;
  }
  if (dtMs > FILTER_RESET_GAP_MS) {
    return { t, x, dx: 0 };
  }
  const safeMinCutoff = Number.isFinite(minCutoff)
    ? Math.max(MIN_SAFE_CUTOFF_HZ, minCutoff)
    : DEFAULT_MIN_CUTOFF_HZ;
  const safeBeta = Number.isFinite(beta) && beta >= 0 ? beta : DEFAULT_BETA;
  const safeDCutoff = Number.isFinite(dCutoff)
    ? Math.max(MIN_SAFE_CUTOFF_HZ, dCutoff)
    : DEFAULT_DERIVATIVE_CUTOFF_HZ;
  const dtSec = dtMs / MS_PER_SECOND;
  const rawDx = (x - prev.x) / dtSec;
  const dx = prev.dx + smoothingAlpha(safeDCutoff, dtSec) * (rawDx - prev.dx);
  const cutoff = Math.max(MIN_SAFE_CUTOFF_HZ, safeMinCutoff + safeBeta * Math.abs(dx));
  const filteredX = prev.x + smoothingAlpha(cutoff, dtSec) * (x - prev.x);
  return { t, x: filteredX, dx };
}
