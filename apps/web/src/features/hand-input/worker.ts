// © 2026 JLD. Bảo lưu mọi quyền.
import {
  createLandmarker,
  extractErrorParts,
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
    }
  | {
      readonly type: 'result';
      readonly landmarks: readonly (readonly WorkerPoint3D[])[];
      readonly handednesses: readonly ('Left' | 'Right')[];
      readonly capturedAtMs: number;
      readonly ms: number;
      readonly delegate: LandmarkerDelegate;
      readonly inputWidth: number;
      readonly inputHeight: number;
    }
  | {
      readonly type: 'error';
      readonly errorName: string;
      readonly errorMessage: string;
    };

let handle: LandmarkerHandle | undefined;
let lastTimestamp = -1;

function postWorkerMessage(payload: WorkerResponse): void {
  self.postMessage(payload);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>): Promise<void> => {
  const msg = event.data;

  if (msg.type === 'dispose') {
    handle?.model.close();
    handle = undefined;
    lastTimestamp = -1;
    return;
  }

  if (msg.type === 'init') {
    try {
      handle?.model.close();
      handle = undefined;
      lastTimestamp = -1;
      handle = await createLandmarker({
        origin: msg.origin,
        isModule: true,
        numHands: msg.numHands,
        delegatePreference: msg.delegatePreference,
      });
      postWorkerMessage({
        type: 'ready',
        delegate: handle.delegate,
        fallbackReason: handle.fallbackReason,
      });
    } catch (err: unknown) {
      const parts = extractErrorParts(err);
      postWorkerMessage({
        type: 'error',
        errorName: parts.name,
        errorMessage: parts.message,
      });
    }
    return;
  }

  const { frame, t } = msg;
  try {
    if (!handle) {
      return;
    }
    const safeTimestamp = t > lastTimestamp ? t : lastTimestamp + 1;
    lastTimestamp = safeTimestamp;
    const inputWidth = frame.width;
    const inputHeight = frame.height;
    const startedAt = performance.now();
    const detection = handle.model.detectForVideo(frame, safeTimestamp);
    const elapsedMs = performance.now() - startedAt;
    const landmarks: readonly (readonly WorkerPoint3D[])[] = detection.landmarks.map((hand) =>
      hand.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z })),
    );
    const handednesses: readonly ('Left' | 'Right')[] = detection.landmarks.map((_, idx) => {
      const category = detection.handednesses[idx]?.[0]?.categoryName;
      return category === 'Left' ? 'Left' : 'Right';
    });
    postWorkerMessage({
      type: 'result',
      landmarks,
      handednesses,
      capturedAtMs: t,
      ms: elapsedMs,
      delegate: handle.delegate,
      inputWidth,
      inputHeight,
    });
  } catch (err: unknown) {
    const parts = extractErrorParts(err);
    postWorkerMessage({
      type: 'error',
      errorName: parts.name,
      errorMessage: parts.message,
    });
  } finally {
    frame.close();
  }
};
