// © 2026 JLD. Bảo lưu mọi quyền.
import {
  createGpuSlowGuardState,
  evaluateGpuSlowGuard,
  resetGpuSlowGuardState,
} from './delegate-guard';
import {
  CpuFallbackRequiredError,
  createLandmarker,
  extractErrorParts,
  formatErrorDetail,
  type CreateLandmarkerOptions,
  type DelegatePreference,
  type HandCountOption,
  type LandmarkerDelegate,
  type LandmarkerHandle,
} from './landmarker';

export interface WorkerPoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type WorkerRequest =
  | {
      readonly type: 'init';
      readonly origin: string;
      readonly numHands: HandCountOption;
      readonly delegatePreference: DelegatePreference;
      readonly autoFallback?: boolean;
    }
  | {
      readonly type: 'frame';
      readonly frame: ImageBitmap;
      readonly t: number;
    }
  | {
      readonly type: 'dispose';
    };

export type WorkerResponse =
  | {
      readonly type: 'ready';
      readonly delegate: LandmarkerDelegate;
      readonly fallbackReason?: string;
      readonly autoFallback?: boolean;
    }
  | {
      readonly type: 'request-cpu-fallback';
      readonly reason: string;
    }
  | {
      readonly type: 'dropped';
      readonly capturedAtMs: number;
    }
  | {
      readonly type: 'disposed';
    }
  | {
      readonly type: 'result';
      readonly landmarks: readonly (readonly WorkerPoint3D[])[];
      readonly handednesses: readonly ('Left' | 'Right')[];
      readonly capturedAtMs: number;
      readonly ms: number;
      readonly detectMs: number;
      readonly delegate: LandmarkerDelegate;
      readonly autoFallback: boolean;
      readonly inputWidth: number;
      readonly inputHeight: number;
    }
  | {
      readonly type: 'error';
      readonly errorName: string;
      readonly errorMessage: string;
    };

export interface WorkerHandlerDeps {
  readonly createLandmarker: (options: CreateLandmarkerOptions) => Promise<LandmarkerHandle>;
  readonly postMessage: (payload: WorkerResponse) => void;
  readonly now?: () => number;
}

export function createWorkerMessageHandler(
  deps: WorkerHandlerDeps,
): (msg: WorkerRequest) => Promise<void> {
  let handle: LandmarkerHandle | undefined;
  let lastTimestamp = -1;
  let sessionGeneration = 0;
  let initAttempted = false;
  let autoFallbackActive = false;
  const gpuGuard = createGpuSlowGuardState();
  const getNow = deps.now ?? (() => performance.now());

  return async (msg: WorkerRequest): Promise<void> => {
    if (msg.type === 'dispose') {
      sessionGeneration += 1;
      handle?.model.close();
      handle = undefined;
      lastTimestamp = -1;
      autoFallbackActive = false;
      resetGpuSlowGuardState(gpuGuard);
      deps.postMessage({ type: 'disposed' });
      return;
    }

    if (msg.type === 'init') {
      if (initAttempted) {
        deps.postMessage({
          type: 'error',
          errorName: 'DuplicateInitError',
          errorMessage: 'Bất biến P0-1: Không gọi createLandmarker lần 2 trong cùng Worker',
        });
        return;
      }
      initAttempted = true;
      sessionGeneration += 1;
      const gen = sessionGeneration;
      try {
        handle = undefined;
        lastTimestamp = -1;
        autoFallbackActive = false;
        resetGpuSlowGuardState(gpuGuard);
        const created = await deps.createLandmarker({
          origin: msg.origin,
          isModule: true,
          numHands: msg.numHands,
          delegatePreference: msg.delegatePreference,
        });
        if (gen !== sessionGeneration) {
          created.model.close();
          return;
        }
        handle = created;
        autoFallbackActive =
          Boolean(msg.autoFallback) ||
          (created.delegate === 'CPU' && Boolean(created.fallbackReason));
        deps.postMessage({
          type: 'ready',
          delegate: created.delegate,
          fallbackReason: created.fallbackReason,
          autoFallback: autoFallbackActive,
        });
      } catch (err: unknown) {
        if (gen !== sessionGeneration) {
          return;
        }
        if (err instanceof CpuFallbackRequiredError || msg.delegatePreference !== 'CPU') {
          const reason =
            err instanceof CpuFallbackRequiredError ? err.reason : formatErrorDetail(err);
          deps.postMessage({
            type: 'request-cpu-fallback',
            reason,
          });
          return;
        }
        const parts = extractErrorParts(err);
        deps.postMessage({
          type: 'error',
          errorName: parts.name,
          errorMessage: parts.message,
        });
      }
      return;
    }

    const { frame, t } = msg;
    let frameClosed = false;
    const closeFrame = (): void => {
      if (!frameClosed) {
        frameClosed = true;
        frame.close();
      }
    };
    try {
      if (!handle) {
        deps.postMessage({ type: 'dropped', capturedAtMs: t });
        return;
      }
      const gen = sessionGeneration;
      const safeTimestamp = t > lastTimestamp ? t : lastTimestamp + 1;
      lastTimestamp = safeTimestamp;
      const inputWidth = frame.width;
      const inputHeight = frame.height;
      const startedAt = getNow();
      const detection = handle.model.detectForVideo(frame, safeTimestamp);
      closeFrame();
      const detectMs = getNow() - startedAt;

      if (gen !== sessionGeneration || !handle) {
        deps.postMessage({ type: 'dropped', capturedAtMs: t });
        return;
      }

      const landmarks: readonly (readonly WorkerPoint3D[])[] = detection.landmarks.map((hand) =>
        hand.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z })),
      );
      const handednesses: readonly ('Left' | 'Right')[] = detection.landmarks.map((_, idx) => {
        const category = detection.handednesses[idx]?.[0]?.categoryName;
        return category === 'Left' ? 'Left' : 'Right';
      });

      const resultDelegate = handle.delegate;
      const resultAutoFallback = autoFallbackActive;
      const decision = evaluateGpuSlowGuard(gpuGuard, {
        delegate: handle.delegate,
        detectMs,
        handCount: landmarks.length,
      });

      deps.postMessage({
        type: 'result',
        landmarks,
        handednesses,
        capturedAtMs: t,
        ms: detectMs,
        detectMs,
        delegate: resultDelegate,
        autoFallback: resultAutoFallback,
        inputWidth,
        inputHeight,
      });

      if (decision.shouldFallbackToCpu) {
        const oldHandle = handle;
        handle = undefined;
        oldHandle.model.close();
        deps.postMessage({
          type: 'request-cpu-fallback',
          reason: decision.reason ?? 'GPU chậm liên tiếp khi có tay',
        });
      }
    } catch (err: unknown) {
      const parts = extractErrorParts(err);
      deps.postMessage({
        type: 'error',
        errorName: parts.name,
        errorMessage: parts.message,
      });
    } finally {
      closeFrame();
    }
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const defaultHandler = createWorkerMessageHandler({
    createLandmarker,
    postMessage: (payload) => self.postMessage(payload),
  });
  self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
    void defaultHandler(event.data);
  };
}
