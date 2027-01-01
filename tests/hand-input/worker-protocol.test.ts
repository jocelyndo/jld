// © 2026 JLD. Bảo lưu mọi quyền.
import type { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CpuFallbackRequiredError,
  createLandmarker,
  disposeAndTerminateWorker,
  probeWebGL2,
  resetModuleLandmarkerGuardForTests,
  type LandmarkerHandle,
  type TerminableWorker,
} from '../../apps/web/src/features/hand-input/landmarker';
import {
  createWorkerMessageHandler,
  type WorkerResponse,
} from '../../apps/web/src/features/hand-input/worker';

function makeMockBitmap(width = 256, height = 144): {
  readonly bitmap: ImageBitmap;
  readonly closeSpy: ReturnType<typeof vi.fn>;
} {
  const closeSpy = vi.fn();
  const bitmap = {
    width,
    height,
    close: closeSpy,
  } as unknown as ImageBitmap;
  return { bitmap, closeSpy };
}

function makeMockHandModel(handCount: number): {
  readonly model: HandLandmarker;
  readonly closeSpy: ReturnType<typeof vi.fn>;
} {
  const closeSpy = vi.fn();
  const landmarks = Array.from({ length: handCount }, () =>
    Array.from({ length: 21 }, (_, idx) => ({ x: 0.4 + idx * 0.005, y: 0.5, z: 0 })),
  );
  const handednesses = Array.from({ length: handCount }, (_, idx) => [
    { categoryName: idx === 0 ? 'Right' : 'Left', score: 0.99 },
  ]);
  const model = {
    detectForVideo: vi.fn(() => ({ landmarks, handednesses })),
    close: closeSpy,
  } as unknown as HandLandmarker;
  return { model, closeSpy };
}

describe('Giao thức Worker tinh gọn (khóa GPU, chỉ fallback khi lỗi thật, P0-1/P0-3/P1-3/P1-4)', () => {
  afterEach(() => {
    resetModuleLandmarkerGuardForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('10 khung GPU chậm liên tiếp (200ms) vẫn GIỮ GPU, KHÔNG phát request-cpu-fallback', async () => {
    const responses: WorkerResponse[] = [];
    const { model, closeSpy } = makeMockHandModel(1);
    const createLandmarkerSpy = vi.fn(
      async (): Promise<LandmarkerHandle> => ({
        model,
        delegate: 'GPU',
      }),
    );

    let clock = 0;
    const handler = createWorkerMessageHandler({
      createLandmarker: createLandmarkerSpy,
      postMessage: (msg) => responses.push(msg),
      now: () => {
        const current = clock;
        clock += 200;
        return current;
      },
    });

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 1,
      delegatePreference: 'GPU',
    });
    expect(responses[0]).toEqual({
      type: 'ready',
      delegate: 'GPU',
      fallbackReason: undefined,
      autoFallback: false,
    });

    for (let i = 0; i < 10; i += 1) {
      const { bitmap, closeSpy: frameClose } = makeMockBitmap();
      await handler({ type: 'frame', frame: bitmap, t: (i + 1) * 33 });
      expect(frameClose).toHaveBeenCalledTimes(1);
    }

    expect(createLandmarkerSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(responses.some((r) => r.type === 'request-cpu-fallback')).toBe(false);

    const results = responses.filter(
      (r): r is Extract<WorkerResponse, { readonly type: 'result' }> => r.type === 'result',
    );
    expect(results).toHaveLength(10);
    expect(results.every((r) => r.delegate === 'GPU')).toBe(true);
    expect(results[0]?.inputWidth).toBe(256);
    expect(results[0]?.inputHeight).toBe(144);
  });

  it('P0-1: lỗi init GPU trong ES Module Worker ném CpuFallbackRequiredError và KHÔNG gọi createFromOptions lần 2', async () => {
    const forVisionTasks = vi.fn(
      async (): Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> =>
        ({ wasmLoaderPath: '/wasm/vision_wasm_module_internal.js' }) as unknown as Awaited<
          ReturnType<typeof FilesetResolver.forVisionTasks>
        >,
    );
    const createFromOptions = vi.fn(async (): Promise<HandLandmarker> => {
      throw new Error('WebGL2 context creation failed');
    });

    await expect(
      createLandmarker(
        {
          origin: 'http://localhost',
          isModule: true,
          numHands: 1,
          delegatePreference: 'GPU',
        },
        {
          forVisionTasks,
          createFromOptions,
          probeWebGL2: () => true,
        },
      ),
    ).rejects.toBeInstanceOf(CpuFallbackRequiredError);

    expect(createFromOptions).toHaveBeenCalledTimes(1);

    await expect(
      createLandmarker(
        {
          origin: 'http://localhost',
          isModule: true,
          numHands: 1,
          delegatePreference: 'CPU',
        },
        {
          forVisionTasks,
          createFromOptions,
          probeWebGL2: () => true,
        },
      ),
    ).rejects.toThrow('Bất biến P0-1');
    expect(createFromOptions).toHaveBeenCalledTimes(1);

    const responses: WorkerResponse[] = [];
    const workerCreate = vi.fn(async () => {
      throw new CpuFallbackRequiredError('GPU init lỗi');
    });
    const handler = createWorkerMessageHandler({
      createLandmarker: workerCreate,
      postMessage: (msg) => responses.push(msg),
    });

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 1,
      delegatePreference: 'GPU',
    });
    expect(responses).toEqual([{ type: 'request-cpu-fallback', reason: 'GPU init lỗi' }]);

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 1,
      delegatePreference: 'CPU',
    });
    expect(workerCreate).toHaveBeenCalledTimes(1);
    expect(responses[1]?.type).toBe('error');
  });

  it('P0-3 & P1-3: drop frame khi chưa init/sau dispose luôn trả dropped; dispose phát ack disposed và chờ terminate an toàn', async () => {
    const responses: WorkerResponse[] = [];
    const { model, closeSpy } = makeMockHandModel(1);
    const handler = createWorkerMessageHandler({
      createLandmarker: async () => ({ model, delegate: 'CPU' }),
      postMessage: (msg) => responses.push(msg),
    });

    const { bitmap: earlyFrame, closeSpy: earlyClose } = makeMockBitmap();
    await handler({ type: 'frame', frame: earlyFrame, t: 123 });
    expect(earlyClose).toHaveBeenCalledTimes(1);
    expect(responses[0]).toEqual({ type: 'dropped', capturedAtMs: 123 });

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 1,
      delegatePreference: 'CPU',
    });
    await handler({ type: 'dispose' });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(responses[responses.length - 1]).toEqual({ type: 'disposed' });

    let terminated = false;
    const ackWorker: TerminableWorker = {
      onmessage: null,
      onerror: null,
      postMessage(message: unknown): void {
        expect(message).toEqual({ type: 'dispose' });
        expect(terminated).toBe(false);
        this.onmessage?.({ data: { type: 'disposed' } } as MessageEvent<unknown>);
      },
      terminate(): void {
        terminated = true;
      },
    };
    await disposeAndTerminateWorker(ackWorker, 150);
    expect(terminated).toBe(true);
    expect(ackWorker.onmessage).toBeNull();

    vi.useFakeTimers();
    let hungTerminated = false;
    const hungWorker: TerminableWorker = {
      onmessage: null,
      onerror: null,
      postMessage(): void {},
      terminate(): void {
        hungTerminated = true;
      },
    };
    const pending = disposeAndTerminateWorker(hungWorker, 120);
    expect(hungTerminated).toBe(false);
    vi.advanceTimersByTime(120);
    await pending;
    expect(hungTerminated).toBe(true);
  });

  it('P1-4: probeWebGL2 phát hiện đúng Worker vs DOM mà không tạo WebGL2 context thừa', () => {
    const getContextSpy = vi.fn();
    class FakeOffscreenCanvas {
      getContext(): unknown {
        return getContextSpy();
      }
    }
    vi.stubGlobal('WebGL2RenderingContext', function FakeWebGL2() {});
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    vi.stubGlobal('document', undefined);

    expect(probeWebGL2()).toBe(true);
    expect(getContextSpy).not.toHaveBeenCalled();

    vi.stubGlobal('OffscreenCanvas', undefined);
    expect(probeWebGL2()).toBe(false);

    vi.stubGlobal('document', { createElement: vi.fn() });
    expect(probeWebGL2()).toBe(true);

    vi.unstubAllGlobals();
  });
});
