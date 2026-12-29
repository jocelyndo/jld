// © 2026 JLD. Bảo lưu mọi quyền.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

export type LandmarkerDelegate = 'GPU' | 'CPU';
export type DelegatePreference = 'AUTO' | 'GPU' | 'CPU';
export type HandCountOption = 1 | 2;
export type InputSizeOption = 256 | 384;

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface ScaledDimensions {
  readonly width: number;
  readonly height: number;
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

export const INPUT_SIZE_FAST_PX: InputSizeOption = 256;
export const INPUT_SIZE_BALANCED_PX: InputSizeOption = 384;
const MIN_EVEN_DIMENSION_PX = 2;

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

function probeWebGL2(inWorker: boolean): boolean {
  try {
    if (inWorker) {
      if (typeof OffscreenCanvas === 'undefined') {
        return false;
      }
      const canvas = new OffscreenCanvas(1, 1);
      const gl = canvas.getContext('webgl2');
      if (!gl) {
        return false;
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return true;
    }
    if (typeof document === 'undefined') {
      return false;
    }
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) {
      return false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch (err: unknown) {
    void err;
    return false;
  }
}

export async function createLandmarker(
  options: CreateLandmarkerOptions,
): Promise<LandmarkerHandle> {
  const files = await FilesetResolver.forVisionTasks(options.origin + '/wasm', options.isModule);
  const modelAssetPath = options.origin + '/models/hand_landmarker.task';

  if (options.delegatePreference === 'CPU') {
    const cpuModel = await HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numHands: options.numHands,
    });
    return { model: cpuModel, delegate: 'CPU' };
  }

  let fallbackReason: string | undefined;
  const shouldTryGpu = options.delegatePreference === 'GPU' || probeWebGL2(options.isModule);

  if (shouldTryGpu) {
    try {
      const gpuModel = await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: options.numHands,
      });
      return { model: gpuModel, delegate: 'GPU' };
    } catch (err: unknown) {
      fallbackReason = formatErrorDetail(err);
    }
  } else {
    fallbackReason = 'WebGL2 không khả dụng trong ngữ cảnh hiện tại';
  }

  const cpuModel = await HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: options.numHands,
  });
  return { model: cpuModel, delegate: 'CPU', fallbackReason };
}
