// © 2026 JLD. Bảo lưu mọi quyền.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import {
  computeScaledSize,
  createGpuSlowGuardState,
  decideMainRuntimeFailure,
  evaluateGpuSlowGuard,
  formatDelegateLabel,
  GPU_SLOW_CONSECUTIVE_LIMIT,
  GPU_SLOW_THRESHOLD_MS,
  hasHudMetricsChanged,
  INPUT_SIZE_BALANCED_PX,
  INPUT_SIZE_COMPACT_PX,
  INPUT_SIZE_FAST_PX,
  resetGpuSlowGuardState,
  WORKER_DISPOSE_TIMEOUT_MS,
  WORKER_INPUT_HEIGHT_PX,
  WORKER_INPUT_WIDTH_PX,
  type DelegatePreference,
  type GpuSlowGuardState,
  type InputSizeOption,
  type LandmarkerDelegate,
  type MainRuntimeFailureAction,
  type MainRuntimeFailureInput,
  type ScaledDimensions,
} from './delegate-guard';

export {
  computeScaledSize,
  createGpuSlowGuardState,
  decideMainRuntimeFailure,
  evaluateGpuSlowGuard,
  formatDelegateLabel,
  GPU_SLOW_CONSECUTIVE_LIMIT,
  GPU_SLOW_THRESHOLD_MS,
  hasHudMetricsChanged,
  INPUT_SIZE_BALANCED_PX,
  INPUT_SIZE_COMPACT_PX,
  INPUT_SIZE_FAST_PX,
  resetGpuSlowGuardState,
  WORKER_DISPOSE_TIMEOUT_MS,
  WORKER_INPUT_HEIGHT_PX,
  WORKER_INPUT_WIDTH_PX,
  type DelegatePreference,
  type GpuSlowGuardState,
  type InputSizeOption,
  type LandmarkerDelegate,
  type MainRuntimeFailureAction,
  type MainRuntimeFailureInput,
  type ScaledDimensions,
};

export type HandCountOption = 1 | 2;

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface ErrorParts {
  readonly name: string;
  readonly message: string;
}

export interface CreateLandmarkerOptions {
  readonly origin: string;
  readonly isModule: boolean;
  readonly numHands: HandCountOption;
  readonly delegatePreference: DelegatePreference;
}

export interface LandmarkerHandle {
  readonly model: HandLandmarker;
  readonly delegate: LandmarkerDelegate;
  readonly fallbackReason?: string;
}

export const HAND_CONNECTIONS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
];

export function extractErrorParts(err: unknown): ErrorParts {
  if (err instanceof Error) {
    return {
      name: err.name || 'Error',
      message: err.message || 'Không có chi tiết lỗi',
    };
  }
  if (typeof err === 'object' && err !== null) {
    const maybeName = 'name' in err ? String(err.name) : 'Error';
    const maybeMessage = 'message' in err ? String(err.message) : String(err);
    return {
      name: maybeName || 'Error',
      message: maybeMessage || 'Không có chi tiết lỗi',
    };
  }
  return { name: 'Error', message: String(err) };
}

export function formatErrorDetail(err: unknown): string {
  const parts = extractErrorParts(err);
  return parts.name + ': ' + parts.message;
}

export class CpuFallbackRequiredError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = 'CpuFallbackRequiredError';
    this.reason = reason;
  }
}

export interface LandmarkerRuntimeDeps {
  readonly forVisionTasks: typeof FilesetResolver.forVisionTasks;
  readonly createFromOptions: typeof HandLandmarker.createFromOptions;
  readonly probeWebGL2?: () => boolean;
}

export interface TerminableWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

let moduleCreateAttempted = false;

export function resetModuleLandmarkerGuardForTests(): void {
  moduleCreateAttempted = false;
}

export function probeWebGL2(): boolean {
  try {
    if (typeof WebGL2RenderingContext === 'undefined') {
      return false;
    }
    if (typeof document === 'undefined') {
      return (
        typeof OffscreenCanvas !== 'undefined' &&
        typeof OffscreenCanvas.prototype.getContext === 'function'
      );
    }
    return typeof document.createElement === 'function';
  } catch (err: unknown) {
    void err;
    return false;
  }
}

export function disposeAndTerminateWorker(
  worker: TerminableWorker | undefined,
  timeoutMs = WORKER_DISPOSE_TIMEOUT_MS,
): Promise<void> {
  if (!worker) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      globalThis.clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      resolve();
    };
    const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : WORKER_DISPOSE_TIMEOUT_MS;
    const timer = globalThis.setTimeout(finish, safeTimeout);
    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (
        typeof event.data === 'object' &&
        event.data !== null &&
        'type' in event.data &&
        (event.data as { readonly type?: unknown }).type === 'disposed'
      ) {
        finish();
      }
    };
    worker.onerror = () => {
      finish();
    };
    try {
      worker.postMessage({ type: 'dispose' });
    } catch {
      finish();
    }
  });
}

export async function createLandmarker(
  options: CreateLandmarkerOptions,
  deps?: LandmarkerRuntimeDeps,
): Promise<LandmarkerHandle> {
  if (options.isModule) {
    if (moduleCreateAttempted) {
      throw new Error('Bất biến P0-1: Mỗi ES Module Worker chỉ được gọi createLandmarker tối đa 1 lần');
    }
    moduleCreateAttempted = true;
  }

  const resolveFiles = deps?.forVisionTasks ?? FilesetResolver.forVisionTasks;
  const createModel = deps?.createFromOptions ?? HandLandmarker.createFromOptions;
  const checkWebGL2 = deps?.probeWebGL2 ?? probeWebGL2;

  const files = await resolveFiles(options.origin + '/wasm', options.isModule);
  const modelAssetPath = options.origin + '/models/hand_landmarker.task';

  if (options.delegatePreference === 'CPU') {
    const cpuModel = await createModel(files, {
      baseOptions: { modelAssetPath, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numHands: options.numHands,
    });
    return { model: cpuModel, delegate: 'CPU' };
  }

  let fallbackReason: string | undefined;
  const shouldTryGpu = options.delegatePreference === 'GPU' || checkWebGL2();

  if (shouldTryGpu) {
    try {
      const gpuModel = await createModel(files, {
        baseOptions: { modelAssetPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: options.numHands,
      });
      return { model: gpuModel, delegate: 'GPU' };
    } catch (err: unknown) {
      fallbackReason = formatErrorDetail(err);
      if (options.isModule) {
        throw new CpuFallbackRequiredError(fallbackReason);
      }
    }
  } else {
    fallbackReason = 'WebGL2 không khả dụng trong ngữ cảnh hiện tại';
  }

  const cpuModel = await createModel(files, {
    baseOptions: { modelAssetPath, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: options.numHands,
  });
  return { model: cpuModel, delegate: 'CPU', fallbackReason };
}
