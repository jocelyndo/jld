// © 2026 JLD. Bảo lưu mọi quyền.
export type LandmarkerDelegate = 'GPU' | 'CPU';
export type DelegatePreference = 'AUTO' | 'GPU' | 'CPU';
export type InputSizeOption = 192 | 256 | 384;

export interface ScaledDimensions {
  readonly width: number;
  readonly height: number;
}

export interface GpuSlowGuardState {
  slowStreak: number;
  triggered: boolean;
}

export interface GpuSlowGuardInput {
  readonly delegate: LandmarkerDelegate;
  readonly detectMs: number;
  readonly handCount: number;
  readonly thresholdMs?: number;
  readonly consecutiveLimit?: number;
}

export interface GpuSlowGuardDecision {
  readonly shouldFallbackToCpu: boolean;
  readonly slowStreak: number;
  readonly reason?: string;
}

export interface HudMetricsSnapshot {
  readonly renderFps: number;
  readonly handHz: number;
  readonly detectMs: number;
  readonly loopMs?: number;
  readonly delegate: string;
}

export const WORKER_INPUT_WIDTH_PX = 192;
export const WORKER_INPUT_HEIGHT_PX = 144;
export const WORKER_DISPOSE_TIMEOUT_MS = 150;
export const INPUT_SIZE_COMPACT_PX: InputSizeOption = 192;
export const INPUT_SIZE_FAST_PX: InputSizeOption = 256;
export const INPUT_SIZE_BALANCED_PX: InputSizeOption = 384;
export const GPU_SLOW_THRESHOLD_MS = 90;
export const GPU_SLOW_CONSECUTIVE_LIMIT = 5;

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

export function createGpuSlowGuardState(): GpuSlowGuardState {
  return { slowStreak: 0, triggered: false };
}

export function resetGpuSlowGuardState(state: GpuSlowGuardState): void {
  state.slowStreak = 0;
  state.triggered = false;
}

export function evaluateGpuSlowGuard(
  state: GpuSlowGuardState,
  input: GpuSlowGuardInput,
): GpuSlowGuardDecision {
  if (state.triggered || input.delegate !== 'GPU') {
    return { shouldFallbackToCpu: false, slowStreak: 0 };
  }
  if (
    !Number.isFinite(input.detectMs) ||
    input.detectMs < 0 ||
    !Number.isFinite(input.handCount) ||
    input.handCount <= 0
  ) {
    state.slowStreak = 0;
    return { shouldFallbackToCpu: false, slowStreak: 0 };
  }

  const threshold =
    input.thresholdMs !== undefined && Number.isFinite(input.thresholdMs) && input.thresholdMs > 0
      ? input.thresholdMs
      : GPU_SLOW_THRESHOLD_MS;
  const limit =
    input.consecutiveLimit !== undefined &&
    Number.isFinite(input.consecutiveLimit) &&
    input.consecutiveLimit >= 1
      ? Math.floor(input.consecutiveLimit)
      : GPU_SLOW_CONSECUTIVE_LIMIT;

  if (input.detectMs > threshold) {
    state.slowStreak += 1;
    if (state.slowStreak >= limit) {
      state.triggered = true;
      return {
        shouldFallbackToCpu: true,
        slowStreak: state.slowStreak,
        reason: 'GPU > ' + String(threshold) + ' ms liên tiếp ' + String(limit) + ' khung khi có tay',
      };
    }
    return { shouldFallbackToCpu: false, slowStreak: state.slowStreak };
  }

  state.slowStreak = 0;
  return { shouldFallbackToCpu: false, slowStreak: 0 };
}

export function formatDelegateLabel(delegate: LandmarkerDelegate, autoFallback: boolean): string {
  if (delegate === 'GPU') {
    return 'GPU';
  }
  return autoFallback ? 'CPU (tự chuyển)' : 'CPU (WASM)';
}

export function hasHudMetricsChanged(
  prev: HudMetricsSnapshot,
  next: HudMetricsSnapshot,
): boolean {
  return (
    Math.round(prev.renderFps) !== Math.round(next.renderFps) ||
    Math.round(prev.handHz) !== Math.round(next.handHz) ||
    prev.detectMs.toFixed(1) !== next.detectMs.toFixed(1) ||
    prev.delegate !== next.delegate
  );
}

export interface MainRuntimeFailureInput {
  readonly currentDelegate: LandmarkerDelegate;
  readonly alreadyRecoveredToCpu: boolean;
}

export type MainRuntimeFailureAction = 'fallback-to-cpu' | 'shutdown-camera';

export function decideMainRuntimeFailure(
  input: MainRuntimeFailureInput,
): MainRuntimeFailureAction {
  if (input.currentDelegate === 'GPU' && !input.alreadyRecoveredToCpu) {
    return 'fallback-to-cpu';
  }
  return 'shutdown-camera';
}
