// © 2026 JLD. Bảo lưu mọi quyền.
import type { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CpuFallbackRequiredError,
  createLandmarker,
  disposeAndTerminateWorker,
  GPU_SLOW_CONSECUTIVE_LIMIT,
  GPU_SLOW_THRESHOLD_MS,
  probeWebGL2,
  resetModuleLandmarkerGuardForTests,
  type LandmarkerHandle,
  type TerminableWorker,
} from '../../apps/web/src/features/hand-input/landmarker';
import {
  createWorkerMessageHandler,
  type WorkerResponse,
} from '../../apps/web/src/features/hand-input/worker';

function makeMockBitmap(width = 192, height = 108): {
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

describe('Giao thức Worker P0-1, P0-3, P1-3 & probeWebGL2 P1-4', () => {
  afterEach(() => {
    resetModuleLandmarkerGuardForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('P0-1: sau 5 khung GPU chậm > 90ms khi có tay chỉ phát request-cpu-fallback, KHÔNG gọi createLandmarker lần 2', async () => {
    const responses: WorkerResponse[] = [];
    const { model, closeSpy } = makeMockHandModel(2);
    const createLandmarkerSpy = vi.fn(
      async (): Promise<LandmarkerHandle> => ({
        model,
        delegate: 'GPU',
      }),
    );

    let clock = 0;
    const stepMs = GPU_SLOW_THRESHOLD_MS + 40;
    const handler = createWorkerMessageHandler({
      createLandmarker: createLandmarkerSpy,
      postMessage: (msg) => responses.push(msg),
      now: () => {
        const current = clock;
        clock += stepMs;
        return current;
      },
    });

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 2,
      delegatePreference: 'AUTO',
    });
    expect(responses[0]).toEqual({
      type: 'ready',
      delegate: 'GPU',
      fallbackReason: undefined,
      autoFallback: false,
    });

    for (let i = 0; i < GPU_SLOW_CONSECUTIVE_LIMIT; i += 1) {
      const { bitmap, closeSpy: frameClose } = makeMockBitmap();
      await handler({ type: 'frame', frame: bitmap, t: (i + 1) * 33 });
      expect(frameClose).toHaveBeenCalledTimes(1);
    }

    expect(createLandmarkerSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    const fallbackMsg = responses.find((r) => r.type === 'request-cpu-fallback');
    expect(fallbackMsg).toBeDefined();
    expect(fallbackMsg?.type === 'request-cpu-fallback' ? fallbackMsg.reason : '').toContain('90');

    // Khung hình gửi tới sau khi GPU handle đã đóng phải trả về dropped để mở khóa inFlight (P0-3).
    const { bitmap: trailingBitmap, closeSpy: trailingClose } = makeMockBitmap();
    await handler({ type: 'frame', frame: trailingBitmap, t: 999 });
    expect(trailingClose).toHaveBeenCalledTimes(1);
    expect(responses[responses.length - 1]).toEqual({ type: 'dropped', capturedAtMs: 999 });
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
          numHands: 2,
          delegatePreference: 'AUTO',
        },
        {
          forVisionTasks,
          createFromOptions,
          probeWebGL2: () => true,
        },
      ),
    ).rejects.toBeInstanceOf(CpuFallbackRequiredError);

    expect(createFromOptions).toHaveBeenCalledTimes(1);

    // Gọi createLandmarker lần 2 trong cùng ES Module Worker bị chặn ngay lập tức.
    await expect(
      createLandmarker(
        {
          origin: 'http://localhost',
          isModule: true,
          numHands: 2,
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

    // Worker chuyển CpuFallbackRequiredError thành request-cpu-fallback và chặn init lần 2.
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
      numHands: 2,
      delegatePreference: 'AUTO',
    });
    expect(responses).toEqual([{ type: 'request-cpu-fallback', reason: 'GPU init lỗi' }]);

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 2,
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

    // Chưa init -> gửi frame phải đóng bitmap & phát dropped.
    const { bitmap: earlyFrame, closeSpy: earlyClose } = makeMockBitmap();
    await handler({ type: 'frame', frame: earlyFrame, t: 123 });
    expect(earlyClose).toHaveBeenCalledTimes(1);
    expect(responses[0]).toEqual({ type: 'dropped', capturedAtMs: 123 });

    await handler({
      type: 'init',
      origin: 'http://localhost',
      numHands: 2,
      delegatePreference: 'CPU',
    });
    await handler({ type: 'dispose' });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(responses[responses.length - 1]).toEqual({ type: 'disposed' });

    // Kiểm tra disposeAndTerminateWorker: đợi ack disposed trước khi terminate.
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

    // Kiểm tra fallback timeout khi Worker treo không trả disposed.
    vi.useFakeTimers();
    let hungTerminated = false;
    const hungWorker: TerminableWorker = {
      onmessage: null,
      onerror: null,
      postMessage(): void {
        // Không gửi lại disposed để kiểm chứng nhánh timeout.
      },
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

  it('P1-4: probeWebGL2 phát hiện đúng Worker vs DOM mà không cần cờ isModule và không tạo WebGL2 context thừa', () => {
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
