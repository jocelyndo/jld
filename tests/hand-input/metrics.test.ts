// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  createEmptyMetrics,
  formatMetrics,
  formatMetricsReport,
  formatTwoHandSummary,
} from '../../apps/web/src/features/metrics/index';

describe('Metrics tách chặng detectMs vs tổng vòng lặp loopMs', () => {
  it('createEmptyMetrics khởi tạo đầy đủ các trường bitmapMs và vòng lặp bằng 0', () => {
    const empty = createEmptyMetrics('Web Worker', 2);
    expect(empty.bitmapCurrentMs).toBe(0);
    expect(empty.bitmapP50Ms).toBe(0);
    expect(empty.bitmapP95Ms).toBe(0);
    expect(empty.loopCurrentMs).toBe(0);
    expect(empty.loopP50Ms).toBe(0);
    expect(empty.loopP95Ms).toBe(0);
    expect(empty.twoHandLoopP50Ms).toBe(0);
    expect(empty.twoHandLoopP95Ms).toBe(0);
    expect(formatTwoHandSummary(empty)).toBe('Chưa có mẫu 2 tay');
  });

  it('formatMetrics, formatTwoHandSummary và formatMetricsReport hiển thị tách bạch detectMs và loopMs', () => {
    const sample = {
      ...createEmptyMetrics('Web Worker', 2),
      rafFps: 122,
      handHz: 28.5,
      currentMs: 16.2,
      p50Ms: 15.0,
      p95Ms: 22.5,
      bitmapCurrentMs: 3.4,
      bitmapP50Ms: 3.1,
      bitmapP95Ms: 5.2,
      loopCurrentMs: 21.8,
      loopP50Ms: 20.5,
      loopP95Ms: 29.0,
      twoHandHz: 27.4,
      twoHandP50Ms: 17.2,
      twoHandP95Ms: 24.8,
      twoHandLoopP50Ms: 22.9,
      twoHandLoopP95Ms: 31.4,
      twoHandSamples: 45,
      delegate: 'CPU (tự chuyển)',
      inputWidth: 192,
      inputHeight: 144,
      detectedHands: 2,
    };

    const twoHand = formatTwoHandSummary(sample);
    expect(twoHand).toContain('detect p50 17.2 / p95 24.8 ms');
    expect(twoHand).toContain('vòng p50 22.9 / p95 31.4 ms');
    expect(twoHand).toContain('45 mẫu');

    const summary = formatMetrics(sample);
    expect(summary).toContain('bitmapMs: 3.4 / p50 3.1 / p95 5.2 ms');
    expect(summary).toContain('detectMs: 16.2 / p50 15.0 / p95 22.5 ms');
    expect(summary).toContain('Tổng vòng lặp: 21.8 / p50 20.5 / p95 29.0 ms');

    const report = formatMetricsReport(sample, 'TestAgent', 'GPU > 90 ms liên tiếp 5 khung');
    expect(report).toContain('Tạo khung bitmap/scale bitmapMs (ms): hiện tại 3.4 | p50 3.1 | p95 5.2');
    expect(report).toContain('Suy luận detectMs (ms): hiện tại 16.2 | p50 15.0 | p95 22.5');
    expect(report).toContain(
      'Tổng vòng lặp end-to-end (ms): hiện tại 21.8 | p50 20.5 | p95 29.0 (overhead 5.5 ms)',
    );
    expect(report).toContain('192×144');
    expect(report).toContain('CPU (tự chuyển)');
  });
});
