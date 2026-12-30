// © 2026 JLD. Bảo lưu mọi quyền.
import {
  extractErrorParts,
  formatErrorDetail,
  WORKER_DISPOSE_TIMEOUT_MS,
  type DelegatePreference,
  type HandCountOption,
  type LandmarkerDelegate,
  type TerminableWorker,
} from './landmarker';
import type { WorkerRequest, WorkerResponse } from './worker';

export type WorkerSupervisorPhase =
  | 'idle'
  | 'initializing'
  | 'ready'
  | 'recovering'
  | 'fatal'
  | 'disposed';

export type TimerHandle = ReturnType<typeof globalThis.setTimeout>;
export type SetTimeoutFn = (handler: () => void, timeoutMs: number) => TimerHandle;
export type ClearTimeoutFn = (handle: TimerHandle) => void;

export interface SupervisorWorker extends TerminableWorker {
  postMessage(message: WorkerRequest): void;
  postMessage(message: WorkerRequest, transfer: Transferable[]): void;
}

export interface WorkerReadyInfo {
  readonly delegate: LandmarkerDelegate;
  readonly autoFallback: boolean;
  readonly isCpuRespawn: boolean;
  readonly fallbackReason?: string;
}

export type WorkerResultPayload = Extract<WorkerResponse, { readonly type: 'result' }>;

export interface WorkerResultInfo extends WorkerResultPayload {
  readonly effectiveAutoFallback: boolean;
}

export interface WorkerFatalInfo {
  readonly errorName: string;
  readonly errorMessage: string;
}

export interface WorkerSupervisorOptions {
  readonly origin: string;
  readonly numHands: HandCountOption;
  readonly initialPreference: DelegatePreference;
  readonly initialAutoFallback?: boolean;
  readonly disposeTimeoutMs?: number;
  readonly spawnWorker: () => SupervisorWorker;
  readonly setTimeout?: SetTimeoutFn;
  readonly clearTimeout?: ClearTimeoutFn;
  readonly onReady: (info: WorkerReadyInfo) => void;
  readonly onResult: (result: WorkerResultInfo) => void;
  readonly onRecovering?: (info: { readonly reason: string }) => void;
  readonly onDropped?: (info: { readonly capturedAtMs: number }) => void;
  readonly onFatal: (info: WorkerFatalInfo) => void;
}

export interface WorkerSupervisor {
  start(): void;
  getPhase(): WorkerSupervisorPhase;
  isInFlight(): boolean;
  canAcceptFrame(): boolean;
  beginFrameCapture(): number | null;
  abortFrameCapture(token: number): void;
  sendCapturedFrame(token: number, frame: ImageBitmap, capturedAtMs: number): boolean;
  sendFrame(frame: ImageBitmap, capturedAtMs: number): boolean;
  dispose(): Promise<void>;
}

function isDisposedMessage(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    (data as { readonly type?: unknown }).type === 'disposed'
  );
}

function disposeWorkerWithTimer(
  worker: SupervisorWorker | undefined,
  timeoutMs: number,
  scheduleTimeout: SetTimeoutFn,
  cancelTimeout: ClearTimeoutFn,
): Promise<void> {
  if (!worker) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const safeTimeout =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : WORKER_DISPOSE_TIMEOUT_MS;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cancelTimeout(timerHandle);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      resolve();
    };
    const timerHandle = scheduleTimeout(finish, safeTimeout);
    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (isDisposedMessage(event.data)) {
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

export function createWorkerSupervisor(options: WorkerSupervisorOptions): WorkerSupervisor {
  const scheduleTimeout: SetTimeoutFn =
    options.setTimeout ?? ((handler, ms) => globalThis.setTimeout(handler, ms));
  const cancelTimeout: ClearTimeoutFn =
    options.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle));
  const disposeTimeoutMs =
    options.disposeTimeoutMs !== undefined &&
    Number.isFinite(options.disposeTimeoutMs) &&
    options.disposeTimeoutMs > 0
      ? options.disposeTimeoutMs
      : WORKER_DISPOSE_TIMEOUT_MS;

  let phase: WorkerSupervisorPhase = 'idle';
  let activeWorker: SupervisorWorker | undefined;
  let currentPref: DelegatePreference = options.initialPreference;
  let isCurrentAutoFallback = Boolean(options.initialAutoFallback);
  let isCpuRespawn = false;
  let hasRespawnedCpu = false;
  let lastFallbackReason: string | undefined;
  let inFlight = false;
  let workerEpoch = 0;
  let fatalEmitted = false;
  let pendingDisposePromise: Promise<void> | null = null;

  const trackDispose = (workerToDispose: SupervisorWorker | undefined): Promise<void> => {
    const task = disposeWorkerWithTimer(
      workerToDispose,
      disposeTimeoutMs,
      scheduleTimeout,
      cancelTimeout,
    );
    const prev = pendingDisposePromise;
    const combined = prev ? prev.then(() => task) : task;
    pendingDisposePromise = combined;
    void combined.finally(() => {
      if (pendingDisposePromise === combined) {
        pendingDisposePromise = null;
      }
    });
    return task;
  };

  const emitFatal = (errorName: string, errorMessage: string): void => {
    if (fatalEmitted || phase === 'disposed') {
      return;
    }
    fatalEmitted = true;
    phase = 'fatal';
    inFlight = false;
    workerEpoch += 1;
    const oldWorker = activeWorker;
    activeWorker = undefined;
    void trackDispose(oldWorker);
    options.onFatal({ errorName, errorMessage });
  };

  const respawnToCpu = (reason: string): void => {
    if (phase === 'disposed' || phase === 'fatal' || phase === 'recovering') {
      return;
    }
    if (currentPref === 'CPU' || hasRespawnedCpu) {
      emitFatal('CpuFallbackExhaustedError', reason);
      return;
    }
    hasRespawnedCpu = true;
    lastFallbackReason = reason;
    phase = 'recovering';
    inFlight = false;
    workerEpoch += 1;
    const oldWorker = activeWorker;
    activeWorker = undefined;

    options.onRecovering?.({ reason });

    void trackDispose(oldWorker).then(() => {
      if (phase !== 'recovering') {
        return;
      }
      spawnAndInit('CPU', true, true);
    });
  };

  const spawnAndInit = (
    pref: DelegatePreference,
    autoFallback: boolean,
    cpuRespawn: boolean,
  ): void => {
    if (phase === 'disposed' || phase === 'fatal') {
      return;
    }
    currentPref = pref;
    isCurrentAutoFallback = autoFallback;
    isCpuRespawn = cpuRespawn;
    phase = 'initializing';
    inFlight = false;
    workerEpoch += 1;

    let nextWorker: SupervisorWorker;
    try {
      nextWorker = options.spawnWorker();
    } catch (err: unknown) {
      if (pref !== 'CPU' && !hasRespawnedCpu) {
        respawnToCpu(formatErrorDetail(err));
      } else {
        const parts = extractErrorParts(err);
        emitFatal(parts.name, parts.message);
      }
      return;
    }

    activeWorker = nextWorker;

    nextWorker.onmessage = (event: MessageEvent<unknown>) => {
      if (phase === 'disposed' || phase === 'fatal' || activeWorker !== nextWorker) {
        return;
      }
      const data = event.data as WorkerResponse;
      if (data.type === 'disposed') {
        return;
      }
      if (data.type === 'dropped') {
        inFlight = false;
        options.onDropped?.({ capturedAtMs: data.capturedAtMs });
        return;
      }
      if (data.type === 'request-cpu-fallback') {
        inFlight = false;
        if (currentPref !== 'CPU' && !hasRespawnedCpu) {
          respawnToCpu(data.reason);
        } else {
          emitFatal('CpuFallbackExhaustedError', data.reason);
        }
        return;
      }
      if (data.type === 'error') {
        inFlight = false;
        if (currentPref !== 'CPU' && !hasRespawnedCpu) {
          respawnToCpu(`${data.errorName}: ${data.errorMessage}`);
        } else {
          emitFatal(data.errorName, data.errorMessage);
        }
        return;
      }
      if (data.type === 'ready') {
        phase = 'ready';
        inFlight = false;
        const effectiveAuto = Boolean(
          data.autoFallback || isCurrentAutoFallback || data.fallbackReason,
        );
        options.onReady({
          delegate: data.delegate,
          autoFallback: effectiveAuto,
          isCpuRespawn,
          fallbackReason: lastFallbackReason ?? data.fallbackReason,
        });
        return;
      }
      if (data.type === 'result') {
        inFlight = false;
        options.onResult({
          ...data,
          effectiveAutoFallback: Boolean(data.autoFallback || isCurrentAutoFallback),
        });
      }
    };

    nextWorker.onerror = (event: ErrorEvent) => {
      if (phase === 'disposed' || phase === 'fatal' || activeWorker !== nextWorker) {
        return;
      }
      inFlight = false;
      const message = event.message || 'Không khởi chạy được Web Worker';
      if (currentPref !== 'CPU' && !hasRespawnedCpu) {
        respawnToCpu(message);
      } else {
        emitFatal('WorkerError', message);
      }
    };

    try {
      nextWorker.postMessage({
        type: 'init',
        origin: options.origin,
        numHands: options.numHands,
        delegatePreference: pref,
        autoFallback,
      });
    } catch (err: unknown) {
      if (pref !== 'CPU' && !hasRespawnedCpu) {
        respawnToCpu(formatErrorDetail(err));
      } else {
        const parts = extractErrorParts(err);
        emitFatal(parts.name, parts.message);
      }
    }
  };

  const canAcceptFrame = (): boolean =>
    phase === 'ready' && !inFlight && activeWorker !== undefined;

  const beginFrameCapture = (): number | null => {
    if (!canAcceptFrame()) {
      return null;
    }
    inFlight = true;
    return workerEpoch;
  };

  const abortFrameCapture = (token: number): void => {
    if (token === workerEpoch) {
      inFlight = false;
    }
  };

  const sendCapturedFrame = (token: number, frame: ImageBitmap, capturedAtMs: number): boolean => {
    let transferred = false;
    try {
      if (token !== workerEpoch || phase !== 'ready' || !activeWorker) {
        if (token === workerEpoch) {
          inFlight = false;
        }
        return false;
      }
      activeWorker.postMessage({ type: 'frame', frame, t: capturedAtMs }, [frame]);
      transferred = true;
      return true;
    } catch (err: unknown) {
      inFlight = false;
      if (currentPref !== 'CPU' && !hasRespawnedCpu) {
        respawnToCpu(formatErrorDetail(err));
      } else {
        const parts = extractErrorParts(err);
        emitFatal(parts.name, parts.message);
      }
      return false;
    } finally {
      if (!transferred) {
        frame.close();
      }
    }
  };

  return {
    start(): void {
      if (phase !== 'idle') {
        return;
      }
      spawnAndInit(options.initialPreference, Boolean(options.initialAutoFallback), false);
    },

    getPhase(): WorkerSupervisorPhase {
      return phase;
    },

    isInFlight(): boolean {
      return inFlight;
    },

    canAcceptFrame,
    beginFrameCapture,
    abortFrameCapture,
    sendCapturedFrame,

    sendFrame(frame: ImageBitmap, capturedAtMs: number): boolean {
      const token = beginFrameCapture();
      if (token === null) {
        frame.close();
        return false;
      }
      return sendCapturedFrame(token, frame, capturedAtMs);
    },

    async dispose(): Promise<void> {
      if (phase === 'disposed') {
        if (pendingDisposePromise) {
          await pendingDisposePromise;
        }
        return;
      }
      phase = 'disposed';
      inFlight = false;
      workerEpoch += 1;
      const oldWorker = activeWorker;
      activeWorker = undefined;
      const currentTask = oldWorker ? trackDispose(oldWorker) : Promise.resolve();
      const pending = pendingDisposePromise;
      await Promise.all([currentTask, pending ?? Promise.resolve()]);
    },
  };
}
