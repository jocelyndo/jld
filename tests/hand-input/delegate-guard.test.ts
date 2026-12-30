// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  computeScaledSize,
  createGpuSlowGuardState,
  decideMainRuntimeFailure,
  evaluateGpuSlowGuard,
  formatDelegateLabel,
  GPU_SLOW_CONSECUTIVE_LIMIT,
  GPU_SLOW_THRESHOLD_MS,
  hasHudMetricsChanged,
  resetGpuSlowGuardState,
  WORKER_INPUT_HEIGHT_PX,
  WORKER_INPUT_WIDTH_PX,
} from '../../apps/web/src/features/hand-input/delegate-guard';

describe('Smart Delegate Fallback (GPU -> CPU WASM SIMD)', () => {
  it('không kích hoạt khi độ trễ <= 90ms hoặc chưa đủ 5 frame chậm liên tiếp', () => {
    const state = createGpuSlowGuardState();
    for (let i = 0; i < GPU_SLOW_CONSECUTIVE_LIMIT - 1; i += 1) {
      const res = evaluateGpuSlowGuard(state, {
        delegate: 'GPU',
        detectMs: GPU_SLOW_THRESHOLD_MS + 35,
        handCount: 2,
      });
      expect(res.shouldFallbackToCpu).toBe(false);
      expect(res.slowStreak).toBe(i + 1);
    }
    const okFrame = evaluateGpuSlowGuard(state, {
      delegate: 'GPU',
      detectMs: GPU_SLOW_THRESHOLD_MS,
      handCount: 2,
    });
    expect(okFrame.shouldFallbackToCpu).toBe(false);
    expect(okFrame.slowStreak).toBe(0);
  });

  it('kích hoạt fallback đúng ở frame thứ 5 vượt 90ms khi có tay và giữ idempotent', () => {
    const state = createGpuSlowGuardState();
    for (let i = 1; i < GPU_SLOW_CONSECUTIVE_LIMIT; i += 1) {
      expect(
        evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: 140, handCount: 1 })
          .shouldFallbackToCpu,
      ).toBe(false);
    }

    const trigger = evaluateGpuSlowGuard(state, {
      delegate: 'GPU',
      detectMs: 210,
      handCount: 2,
    });
    expect(trigger.shouldFallbackToCpu).toBe(true);
    expect(trigger.slowStreak).toBe(GPU_SLOW_CONSECUTIVE_LIMIT);
    expect(trigger.reason).toContain('90');

    // Các lần gọi sau khi đã triggered không phát lại lệnh fallback.
    const repeat = evaluateGpuSlowGuard(state, {
      delegate: 'GPU',
      detectMs: 300,
      handCount: 2,
    });
    expect(repeat.shouldFallbackToCpu).toBe(false);

    resetGpuSlowGuardState(state);
    expect(state.slowStreak).toBe(0);
    expect(state.triggered).toBe(false);
  });

  it('không tính frame không có tay, đã ở CPU hoặc dữ liệu xấu NaN/âm', () => {
    const state = createGpuSlowGuardState();
    evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: 180, handCount: 2 });
    evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: 180, handCount: 2 });

    // Hạ tay xuống -> reset chuỗi.
    expect(
      evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: 250, handCount: 0 }),
    ).toEqual({ shouldFallbackToCpu: false, slowStreak: 0 });

    // Dữ liệu lỗi -> reset an toàn.
    evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: 180, handCount: 1 });
    expect(
      evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: Number.NaN, handCount: 1 }),
    ).toEqual({ shouldFallbackToCpu: false, slowStreak: 0 });
    expect(
      evaluateGpuSlowGuard(state, { delegate: 'GPU', detectMs: -5, handCount: 1 }),
    ).toEqual({ shouldFallbackToCpu: false, slowStreak: 0 });

    // Đang ở CPU -> không bao giờ kích hoạt.
    expect(
      evaluateGpuSlowGuard(state, { delegate: 'CPU', detectMs: 500, handCount: 2 }),
    ).toEqual({ shouldFallbackToCpu: false, slowStreak: 0 });
  });

  it('tính kích thước giữ tỷ lệ khung hình (4:3, 16:9, 9:16), định dạng nhãn delegate và change-gate HUD không re-render do loopMs', () => {
    expect(computeScaledSize(640, 480, WORKER_INPUT_WIDTH_PX)).toEqual({
      width: WORKER_INPUT_WIDTH_PX,
      height: WORKER_INPUT_HEIGHT_PX,
    });
    expect(computeScaledSize(1280, 720, WORKER_INPUT_WIDTH_PX)).toEqual({
      width: 192,
      height: 108,
    });
    expect(computeScaledSize(720, 1280, WORKER_INPUT_WIDTH_PX)).toEqual({
      width: 108,
      height: 192,
    });
    expect(formatDelegateLabel('GPU', false)).toBe('GPU');
    expect(formatDelegateLabel('CPU', true)).toBe('CPU (tự chuyển)');
    expect(formatDelegateLabel('CPU', false)).toBe('CPU (WASM)');

    const base = {
      renderFps: 120.1,
      handHz: 28.2,
      detectMs: 18.11,
      loopMs: 22.41,
      delegate: 'CPU (tự chuyển)',
    };
    // Sai số dưới mức làm tròn hiển thị -> không kích hoạt re-render.
    expect(
      hasHudMetricsChanged(base, {
        renderFps: 120.4,
        handHz: 28.4,
        detectMs: 18.14,
        loopMs: 22.44,
        delegate: 'CPU (tự chuyển)',
      }),
    ).toBe(false);
    // Dao động riêng loopMs không hiển thị trên Stage HUD -> không kích hoạt re-render thừa (P1-10).
    expect(hasHudMetricsChanged(base, { ...base, loopMs: 39.8 })).toBe(false);
    // Đổi delegate hoặc FPS làm tròn -> có cập nhật.
    expect(hasHudMetricsChanged(base, { ...base, renderFps: 119 })).toBe(true);
    expect(hasHudMetricsChanged(base, { ...base, delegate: 'GPU' })).toBe(true);
  });

  it('P0-2: decideMainRuntimeFailure giữ camera và fallback CPU khi GPU lỗi lần đầu, chỉ tắt camera khi đã ở CPU hoặc đã fallback', () => {
    expect(
      decideMainRuntimeFailure({
        currentDelegate: 'GPU',
        alreadyRecoveredToCpu: false,
      }),
    ).toBe('fallback-to-cpu');

    expect(
      decideMainRuntimeFailure({
        currentDelegate: 'GPU',
        alreadyRecoveredToCpu: true,
      }),
    ).toBe('shutdown-camera');

    expect(
      decideMainRuntimeFailure({
        currentDelegate: 'CPU',
        alreadyRecoveredToCpu: false,
      }),
    ).toBe('shutdown-camera');
  });
});
