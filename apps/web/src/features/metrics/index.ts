// © 2026 JLD. Bảo lưu mọi quyền.
export const METRICS_WINDOW_SIZE = 120;
export const P50_QUANTILE = 0.5;
export const P95_QUANTILE = 0.95;

export type RunModeLabel = 'Tắt' | 'Web Worker' | 'Luồng chính';

export interface JldPerfTelemetry {
  arMode: 'off' | 'camera' | 'cutout';
  delegate: string;
  numHands: 1 | 2;
  inputWidth: number;
  inputHeight: number;
  videoWidth: number;
  videoHeight: number;
  pixelRatio: number;
  fov: number;
  cameraZ: number;
  cameraY: number;
  cameraFar: number;
  renderFps: number;
  overlayFps: number;
  handHz: number;
  detectMs: number;
  detectP50Ms: number;
  detectP95Ms: number;
  loopMs: number;
  reactRenderCount: number;
  detectedHands: number;
}

export interface MetricsSnapshot {
  readonly modeLabel: RunModeLabel;
  readonly rafFps: number;
  readonly handHz: number;
  readonly currentMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly bitmapCurrentMs: number;
  readonly bitmapP50Ms: number;
  readonly bitmapP95Ms: number;
  readonly loopCurrentMs: number;
  readonly loopP50Ms: number;
  readonly loopP95Ms: number;
  readonly twoHandHz: number;
  readonly twoHandP50Ms: number;
  readonly twoHandP95Ms: number;
  readonly twoHandLoopP50Ms: number;
  readonly twoHandLoopP95Ms: number;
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
    bitmapCurrentMs: 0,
    bitmapP50Ms: 0,
    bitmapP95Ms: 0,
    loopCurrentMs: 0,
    loopP50Ms: 0,
    loopP95Ms: 0,
    twoHandHz: 0,
    twoHandP50Ms: 0,
    twoHandP95Ms: 0,
    twoHandLoopP50Ms: 0,
    twoHandLoopP95Ms: 0,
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
    ' Hz · detect p50 ' +
    snapshot.twoHandP50Ms.toFixed(1) +
    ' / p95 ' +
    snapshot.twoHandP95Ms.toFixed(1) +
    ' ms · vòng p50 ' +
    snapshot.twoHandLoopP50Ms.toFixed(1) +
    ' / p95 ' +
    snapshot.twoHandLoopP95Ms.toFixed(1) +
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
    'bitmapMs: ' +
      snapshot.bitmapCurrentMs.toFixed(1) +
      ' / p50 ' +
      snapshot.bitmapP50Ms.toFixed(1) +
      ' / p95 ' +
      snapshot.bitmapP95Ms.toFixed(1) +
      ' ms',
    'detectMs: ' +
      snapshot.currentMs.toFixed(1) +
      ' / p50 ' +
      snapshot.p50Ms.toFixed(1) +
      ' / p95 ' +
      snapshot.p95Ms.toFixed(1) +
      ' ms',
    'Tổng vòng lặp: ' +
      snapshot.loopCurrentMs.toFixed(1) +
      ' / p50 ' +
      snapshot.loopP50Ms.toFixed(1) +
      ' / p95 ' +
      snapshot.loopP95Ms.toFixed(1) +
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
  const overheadMs = Math.max(0, snapshot.loopP50Ms - snapshot.p50Ms);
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
    'Tạo khung bitmap/scale bitmapMs (ms): hiện tại ' +
      snapshot.bitmapCurrentMs.toFixed(1) +
      ' | p50 ' +
      snapshot.bitmapP50Ms.toFixed(1) +
      ' | p95 ' +
      snapshot.bitmapP95Ms.toFixed(1),
    'Suy luận detectMs (ms): hiện tại ' +
      snapshot.currentMs.toFixed(1) +
      ' | p50 ' +
      snapshot.p50Ms.toFixed(1) +
      ' | p95 ' +
      snapshot.p95Ms.toFixed(1),
    'Tổng vòng lặp end-to-end (ms): hiện tại ' +
      snapshot.loopCurrentMs.toFixed(1) +
      ' | p50 ' +
      snapshot.loopP50Ms.toFixed(1) +
      ' | p95 ' +
      snapshot.loopP95Ms.toFixed(1) +
      ' (overhead ' +
      overheadMs.toFixed(1) +
      ' ms)',
    'Số đo riêng lúc thấy 2 tay: ' + formatTwoHandSummary(snapshot),
    'Số tay thấy lúc copy: ' + String(snapshot.detectedHands),
    'User-Agent: ' + userAgent,
  ];
  return lines.join('\n');
}
