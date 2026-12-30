// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it, vi } from 'vitest';
import type { WorkerRequest, WorkerResponse } from '../../apps/web/src/features/hand-input/worker';
import {
  createWorkerSupervisor,
  type SupervisorWorker,
  type TimerHandle,
  type WorkerFatalInfo,
  type WorkerReadyInfo,
  type WorkerResultInfo,
} from '../../apps/web/src/features/hand-input/worker-supervisor';

interface MockWorkerHarness {
  readonly id: number;
  readonly worker: SupervisorWorker;
  readonly posted: WorkerRequest[];
  readonly terminateSpy: ReturnType<typeof vi.fn>;
  readonly emitMessage: (payload: WorkerResponse) => void;
  readonly emitError: (message?: string) => void;
}

interface ManualTimerHarness {
  readonly setTimeout: (handler: () => void, ms: number) => TimerHandle;
  readonly clearTimeout: (handle: TimerHandle) => void;
  readonly advanceBy: (ms: number) => void;
  readonly activeCount: () => number;
}

function createManualTimer(): ManualTimerHarness {
  let now = 0;
  let nextId = 1;
  const tasks = new Map<number, { readonly due: number; readonly handler: () => void }>();

  return {
    setTimeout(handler: () => void, ms: number): TimerHandle {
      const id = nextId;
      nextId += 1;
      tasks.set(id, { due: now + ms, handler });
      return id as unknown as TimerHandle;
    },
    clearTimeout(handle: TimerHandle): void {
      tasks.delete(handle as unknown as number);
    },
    advanceBy(ms: number): void {
      now += ms;
      for (const [id, task] of Array.from(tasks.entries())) {
        if (task.due <= now) {
          tasks.delete(id);
          task.handler();
        }
      }
    },
    activeCount(): number {
      return tasks.size;
    },
  };
}

function createMockBitmap(): {
  readonly bitmap: ImageBitmap;
  readonly closeSpy: ReturnType<typeof vi.fn>;
} {
  const closeSpy = vi.fn();
  const bitmap = {
    width: 192,
    height: 108,
    close: closeSpy,
  } as unknown as ImageBitmap;
  return { bitmap, closeSpy };
}

function createMockWorker(id: number, events: string[]): MockWorkerHarness {
  const posted: WorkerRequest[] = [];
  const terminateSpy = vi.fn(() => {
    events.push(`w${id}:terminate`);
  });

  const worker: SupervisorWorker = {
    onmessage: null,
    onerror: null,
    postMessage(message: WorkerRequest): void {
      posted.push(message);
      events.push(`w${id}:post:${message.type}`);
    },
    terminate: terminateSpy,
  };

  return {
    id,
    worker,
    posted,
    terminateSpy,
    emitMessage(payload: WorkerResponse): void {
      worker.onmessage?.({ data: payload } as MessageEvent<unknown>);
    },
    emitError(message = 'Worker crashed'): void {
      worker.onerror?.({ message } as ErrorEvent);
    },
  };
}

function makeSampleResult(capturedAtMs: number): Extract<WorkerResponse, { type: 'result' }> {
  return {
    type: 'result',
    landmarks: [],
    handednesses: [],
    capturedAtMs,
    ms: 12,
    detectMs: 12,
    delegate: 'GPU',
    autoFallback: false,
    inputWidth: 192,
    inputHeight: 108,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('WorkerSupervisor thuần FSM (S2a — khóa vòng đời Worker phía Main Thread)', () => {
  it('request-cpu-fallback: dispose -> đợi ack disposed -> terminate -> spawn CPU đúng thứ tự, không gọi onFatal', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const readyList: WorkerReadyInfo[] = [];
    const recoveringReasons: string[] = [];
    const fatalList: WorkerFatalInfo[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        events.push(`spawn:w${harness.id}`);
        return harness.worker;
      },
      onReady: (info) => readyList.push(info),
      onResult: () => {},
      onRecovering: ({ reason }) => recoveringReasons.push(reason),
      onFatal: (info) => fatalList.push(info),
    });

    expect(supervisor.getPhase()).toBe('idle');
    supervisor.start();
    expect(supervisor.getPhase()).toBe('initializing');
    expect(workers.length).toBe(1);
    expect(workers[0]?.posted[0]).toEqual({
      type: 'init',
      origin: 'http://localhost',
      numHands: 2,
      delegatePreference: 'AUTO',
      autoFallback: false,
    });

    workers[0]?.emitMessage({ type: 'ready', delegate: 'GPU', autoFallback: false });
    expect(supervisor.getPhase()).toBe('ready');
    expect(readyList[0]).toEqual({
      delegate: 'GPU',
      autoFallback: false,
      isCpuRespawn: false,
      fallbackReason: undefined,
    });

    // GPU chậm 5 frame -> Worker gửi request-cpu-fallback
    workers[0]?.emitMessage({
      type: 'request-cpu-fallback',
      reason: 'GPU > 90 ms liên tiếp 5 khung khi có tay',
    });
    expect(supervisor.getPhase()).toBe('recovering');
    expect(recoveringReasons).toEqual(['GPU > 90 ms liên tiếp 5 khung khi có tay']);
    // Trước khi ack disposed: chưa terminate và chưa spawn Worker CPU.
    expect(workers[0]?.terminateSpy).not.toHaveBeenCalled();
    expect(workers.length).toBe(1);

    // Worker cũ gửi ack disposed -> terminate rồi mới spawn Worker CPU.
    workers[0]?.emitMessage({ type: 'disposed' });
    await flushMicrotasks();

    expect(workers[0]?.terminateSpy).toHaveBeenCalledTimes(1);
    expect(workers.length).toBe(2);
    expect(supervisor.getPhase()).toBe('initializing');
    expect(workers[1]?.posted[0]).toEqual({
      type: 'init',
      origin: 'http://localhost',
      numHands: 2,
      delegatePreference: 'CPU',
      autoFallback: true,
    });

    // Khẳng định đúng thứ tự nhân quả: dispose -> terminate -> spawn:w2 -> init
    const disposeIdx = events.indexOf('w1:post:dispose');
    const terminateIdx = events.indexOf('w1:terminate');
    const spawnW2Idx = events.indexOf('spawn:w2');
    expect(disposeIdx).toBeGreaterThan(-1);
    expect(terminateIdx).toBeGreaterThan(disposeIdx);
    expect(spawnW2Idx).toBeGreaterThan(terminateIdx);

    workers[1]?.emitMessage({ type: 'ready', delegate: 'CPU', autoFallback: true });
    expect(supervisor.getPhase()).toBe('ready');
    expect(readyList[1]).toEqual({
      delegate: 'CPU',
      autoFallback: true,
      isCpuRespawn: true,
      fallbackReason: 'GPU > 90 ms liên tiếp 5 khung khi có tay',
    });
    expect(fatalList).toEqual([]);
  });

  it('Worker cũ treo không gửi ack disposed: đợi đủ 150ms mới terminate và spawn Worker CPU', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      disposeTimeoutMs: 150,
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        return harness.worker;
      },
      onReady: () => {},
      onResult: () => {},
      onFatal: () => {},
    });

    supervisor.start();
    workers[0]?.emitMessage({ type: 'ready', delegate: 'GPU' });
    workers[0]?.emitMessage({ type: 'request-cpu-fallback', reason: 'GPU chậm' });

    timer.advanceBy(149);
    await flushMicrotasks();
    expect(workers[0]?.terminateSpy).not.toHaveBeenCalled();
    expect(workers.length).toBe(1);

    timer.advanceBy(1);
    await flushMicrotasks();
    expect(workers[0]?.terminateSpy).toHaveBeenCalledTimes(1);
    expect(workers.length).toBe(2);
    expect(workers[1]?.posted[0]).toMatchObject({ type: 'init', delegatePreference: 'CPU' });
  });

  it('Mở khóa inFlight ở cả result, dropped, error và đóng ImageBitmap an toàn khi từ chối hoặc lệch epoch', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const results: WorkerResultInfo[] = [];
    const droppedTimestamps: number[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        return harness.worker;
      },
      onReady: () => {},
      onResult: (res) => results.push(res),
      onDropped: ({ capturedAtMs }) => droppedTimestamps.push(capturedAtMs),
      onFatal: () => {},
    });

    supervisor.start();
    workers[0]?.emitMessage({ type: 'ready', delegate: 'GPU' });

    // Frame 1 được chấp nhận -> inFlight = true
    const f1 = createMockBitmap();
    expect(supervisor.sendFrame(f1.bitmap, 100)).toBe(true);
    expect(supervisor.isInFlight()).toBe(true);
    expect(supervisor.canAcceptFrame()).toBe(false);

    // Frame 2 khi đang inFlight -> bị từ chối và phải đóng bitmap ngay
    const f2 = createMockBitmap();
    expect(supervisor.sendFrame(f2.bitmap, 116)).toBe(false);
    expect(f2.closeSpy).toHaveBeenCalledTimes(1);

    // Nhận result -> mở khóa inFlight
    workers[0]?.emitMessage(makeSampleResult(100));
    expect(supervisor.isInFlight()).toBe(false);
    expect(results.length).toBe(1);

    // Frame 3 -> nhận dropped -> mở khóa inFlight
    const f3 = createMockBitmap();
    expect(supervisor.sendFrame(f3.bitmap, 133)).toBe(true);
    expect(supervisor.isInFlight()).toBe(true);
    workers[0]?.emitMessage({ type: 'dropped', capturedAtMs: 133 });
    expect(supervisor.isInFlight()).toBe(false);
    expect(droppedTimestamps).toEqual([133]);

    // Kịch bản async: beginFrameCapture -> giữa chừng có error kích hoạt recovery -> sendCapturedFrame với token cũ phải đóng bitmap
    const token = supervisor.beginFrameCapture();
    expect(token).not.toBeNull();
    expect(supervisor.isInFlight()).toBe(true);

    workers[0]?.emitMessage({
      type: 'error',
      errorName: 'WebGLContextLost',
      errorMessage: 'GPU error',
    });
    expect(supervisor.getPhase()).toBe('recovering');
    expect(supervisor.isInFlight()).toBe(false);

    const fStale = createMockBitmap();
    expect(supervisor.sendCapturedFrame(token ?? -1, fStale.bitmap, 166)).toBe(false);
    expect(fStale.closeSpy).toHaveBeenCalledTimes(1);
  });

  it('Giới hạn tối đa 1 lần respawn CPU: Worker CPU lỗi gọi onFatal đúng 1 lần và không lặp respawn', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const fatalList: WorkerFatalInfo[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        return harness.worker;
      },
      onReady: () => {},
      onResult: () => {},
      onFatal: (info) => fatalList.push(info),
    });

    supervisor.start();
    // Worker GPU gặp onerror -> tự respawn sang CPU
    workers[0]?.emitError('GPU worker failed');
    workers[0]?.emitMessage({ type: 'disposed' });
    await flushMicrotasks();

    expect(workers.length).toBe(2);
    expect(workers[1]?.posted[0]).toMatchObject({ type: 'init', delegatePreference: 'CPU' });

    // Worker CPU báo lỗi -> gọi onFatal đúng 1 lần, không respawn lần 3
    workers[1]?.emitMessage({
      type: 'error',
      errorName: 'WasmLoadError',
      errorMessage: 'Không tải được WASM',
    });
    workers[1]?.emitMessage({ type: 'request-cpu-fallback', reason: 'Lặp vô hạn' });
    workers[1]?.emitError('Duplicate error');
    await flushMicrotasks();

    expect(supervisor.getPhase()).toBe('fatal');
    expect(workers.length).toBe(2);
    expect(fatalList).toEqual([
      { errorName: 'WasmLoadError', errorMessage: 'Không tải được WASM' },
    ]);
  });

  it('Cô lập Worker cũ: mọi message/onerror đến trễ từ Worker cũ sau khi vào recovering bị bỏ qua', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const readyList: WorkerReadyInfo[] = [];
    const results: WorkerResultInfo[] = [];
    const fatalList: WorkerFatalInfo[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        return harness.worker;
      },
      onReady: (info) => readyList.push(info),
      onResult: (res) => results.push(res),
      onFatal: (info) => fatalList.push(info),
    });

    supervisor.start();
    const w1 = workers[0];
    w1?.emitMessage({ type: 'ready', delegate: 'GPU' });
    w1?.emitMessage({ type: 'request-cpu-fallback', reason: 'GPU chậm' });

    // Message đến trễ từ w1 trong khi đang chờ dispose
    w1?.emitMessage(makeSampleResult(200));
    w1?.emitMessage({ type: 'error', errorName: 'LateError', errorMessage: 'stale' });
    w1?.emitMessage({ type: 'ready', delegate: 'GPU' });
    w1?.emitMessage({ type: 'disposed' });
    await flushMicrotasks();

    // Sau khi w2 đã khởi chạy, bắn tiếp event giả từ w1 (nếu còn giữ ref cũ)
    w1?.emitMessage(makeSampleResult(300));
    w1?.emitError('Late w1 error');

    expect(readyList.length).toBe(1);
    expect(results.length).toBe(0);
    expect(fatalList.length).toBe(0);
    expect(workers.length).toBe(2);
    expect(supervisor.getPhase()).toBe('initializing');
  });

  it('Gọi dispose() giữa lúc đang recovering: chờ Worker cũ terminate xong và KHÔNG spawn Worker CPU', async () => {
    const events: string[] = [];
    const workers: MockWorkerHarness[] = [];
    const timer = createManualTimer();

    const supervisor = createWorkerSupervisor({
      origin: 'http://localhost',
      numHands: 2,
      initialPreference: 'AUTO',
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
      spawnWorker: () => {
        const harness = createMockWorker(workers.length + 1, events);
        workers.push(harness);
        return harness.worker;
      },
      onReady: () => {},
      onResult: () => {},
      onFatal: () => {},
    });

    supervisor.start();
    workers[0]?.emitMessage({ type: 'ready', delegate: 'GPU' });
    workers[0]?.emitMessage({ type: 'request-cpu-fallback', reason: 'GPU chậm' });
    expect(supervisor.getPhase()).toBe('recovering');

    // Người dùng tắt camera giữa lúc đang recovering -> gọi dispose()
    let disposeResolved = false;
    const disposePromise = supervisor.dispose().then(() => {
      disposeResolved = true;
    });
    expect(supervisor.getPhase()).toBe('disposed');
    await flushMicrotasks();
    expect(disposeResolved).toBe(false);

    // Worker cũ hoàn tất disposed -> terminate xong, dispose() resolve, KHÔNG spawn w2
    workers[0]?.emitMessage({ type: 'disposed' });
    await disposePromise;
    await flushMicrotasks();

    expect(disposeResolved).toBe(true);
    expect(workers[0]?.terminateSpy).toHaveBeenCalledTimes(1);
    expect(workers.length).toBe(1);
    expect(supervisor.getPhase()).toBe('disposed');
    expect(timer.activeCount()).toBe(0);
  });
});
