// © 2026 JLD. Bảo lưu mọi quyền.
export type LandmarkerDelegate = 'GPU' | 'CPU';
export type DelegatePreference = 'GPU' | 'CPU';
export type InputSizeOption = 192 | 256;

export interface ScaledDimensions {
  readonly width: number;
  readonly height: number;
}

export const DEFAULT_NUM_HANDS = 1 as const;
export const DEFAULT_DELEGATE_PREFERENCE: DelegatePreference = 'GPU';
export const WORKER_INPUT_MAX_SIDE_PX: InputSizeOption = 256;
export const WORKER_INPUT_WIDTH_PX = 256;
export const WORKER_INPUT_HEIGHT_PX = 144;
export const WORKER_DISPOSE_TIMEOUT_MS = 150;
export const INPUT_SIZE_COMPACT_PX: InputSizeOption = 192;
export const INPUT_SIZE_FAST_PX: InputSizeOption = 256;

const MIN_EVEN_DIMENSION_PX = 2;

export function computeScaledSize(
  srcWidth: number,
  srcHeight: number,
  maxSide: number,
): ScaledDimensions {
  if (srcWidth <= 0 || srcHeight <= 0) {
    return { width: maxSide, height: maxSide };
  }
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxSide) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const ratio = maxSide / longest;
  const width = Math.max(MIN_EVEN_DIMENSION_PX, Math.round((srcWidth * ratio) / 2) * 2);
  const height = Math.max(MIN_EVEN_DIMENSION_PX, Math.round((srcHeight * ratio) / 2) * 2);
  return { width, height };
}

export function formatDelegateLabel(delegate: LandmarkerDelegate, autoFallback: boolean): string {
  if (delegate === 'GPU') {
    return 'GPU';
  }
  return autoFallback ? 'CPU (dự phòng)' : 'CPU (WASM)';
}
