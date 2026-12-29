// © 2026 JLD. Bảo lưu mọi quyền.
export const METRICS_WINDOW_SIZE = 120;
export const P50_QUANTILE = 0.5;
export const P95_QUANTILE = 0.95;

export type RunModeLabel = 'Tắt' | 'Web Worker' | 'Luồng chính';

export interface MetricsSnapshot {
  readonly modeLabel: RunModeLabel;
  readonly rafFps: number;
  readonly handHz: number;
  readonly currentMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly twoHandHz: number;
  readonly twoHandP50Ms: number;
  readonly twoHandP95Ms: number;
  readonly twoHandSamples: number;
  readonly delegate: string;
  readonly inputWidth: number;
  readonly inputHeight: number;
  readonly maxHands: 1 | 2;
  readonly detectedHands: number;
}

export function createEmptyMetrics(modeLabel: RunModeLabel, maxHands: 1 | 2): MetricsSnapshot {
  return {
    modeLabel,
    rafFps: 0,
    handHz: 0,
    currentMs: 0,
    p50Ms: 0,
    p95Ms: 0,
    twoHandHz: 0,
    twoHandP50Ms: 0,
    twoHandP95Ms: 0,
    twoHandSamples: 0,
    delegate: '—',
    inputWidth: 0,
    inputHeight: 0,
    maxHands,
    detectedHands: 0,
  };
}

export function computePercentile(samples: readonly number[], quantile: number): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, quantile));
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function formatInputDimensions(width: number, height: number): string {
  return width > 0 && height > 0 ? String(width) + '×' + String(height) : '—';
}

export function formatTwoHandSummary(snapshot: MetricsSnapshot): string {
  if (snapshot.twoHandSamples === 0) {
    return 'Chưa có mẫu 2 tay';
  }
  return (
    snapshot.twoHandHz.toFixed(1) +
    ' Hz · p50 ' +
    snapshot.twoHandP50Ms.toFixed(1) +
    ' / p95 ' +
    snapshot.twoHandP95Ms.toFixed(1) +
    ' ms (' +
    String(snapshot.twoHandSamples) +
    ' mẫu)'
  );
}

export function formatMetrics(snapshot: MetricsSnapshot): string {
  const size = formatInputDimensions(snapshot.inputWidth, snapshot.inputHeight);
  return [
    'Vẽ màn hình: ' + snapshot.rafFps.toFixed(0) + ' rAF FPS',
    'Nhận tay: ' + snapshot.handHz.toFixed(1) + ' Hz',
    'Xử lý: ' +
      snapshot.currentMs.toFixed(1) +
      ' / p50 ' +
      snapshot.p50Ms.toFixed(1) +
      ' / p95 ' +
      snapshot.p95Ms.toFixed(1) +
      ' ms',
    '2 tay: ' + formatTwoHandSummary(snapshot),
    'Delegate: ' + snapshot.delegate,
    'Input: ' + size,
    'Tối đa: ' + String(snapshot.maxHands) + ' tay',
    'Thấy: ' + String(snapshot.detectedHands),
  ].join(' · ');
}

export function formatMetricsReport(
  snapshot: MetricsSnapshot,
  userAgent: string,
  fallbackReason?: string,
): string {
  const lines = [
    '=== BÁO CÁO ĐO MỐC 0 · JLD ===',
    'Chế độ chạy: ' + snapshot.modeLabel,
    'Delegate: ' +
      snapshot.delegate +
      (fallbackReason ? ' (rơi từ GPU: ' + fallbackReason + ')' : ''),
    'Tùy chọn nhận tay: tối đa ' + String(snapshot.maxHands) + ' tay',
    'Đầu vào MediaPipe: ' + formatInputDimensions(snapshot.inputWidth, snapshot.inputHeight),
    'Vẽ màn hình (rAF FPS): ' + snapshot.rafFps.toFixed(0),
    'Nhận tay hiện tại (Hz): ' + snapshot.handHz.toFixed(1),
    'Xử lý hiện tại (ms): ' +
      snapshot.currentMs.toFixed(1) +
      ' | p50 ' +
      snapshot.p50Ms.toFixed(1) +
      ' | p95 ' +
      snapshot.p95Ms.toFixed(1),
    'Số đo riêng lúc thấy 2 tay: ' + formatTwoHandSummary(snapshot),
    'Số tay thấy lúc copy: ' + String(snapshot.detectedHands),
    'User-Agent: ' + userAgent,
  ];
  return lines.join('\n');
}
