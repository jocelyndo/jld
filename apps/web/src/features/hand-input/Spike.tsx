// © 2026 JLD. Bảo lưu mọi quyền.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computePercentile,
  createEmptyMetrics,
  formatInputDimensions,
  formatMetricsReport,
  formatTwoHandSummary,
  METRICS_WINDOW_SIZE,
  P50_QUANTILE,
  P95_QUANTILE,
  type MetricsSnapshot,
  type RunModeLabel,
} from '../metrics';
import {
  computeScaledSize,
  createLandmarker,
  extractErrorParts,
  HAND_CONNECTIONS,
  INPUT_SIZE_BALANCED_PX,
  INPUT_SIZE_FAST_PX,
  type DelegatePreference,
  type HandCountOption,
  type InputSizeOption,
  type LandmarkerHandle,
  type Point2D,
} from './landmarker';
import type { WorkerResponse } from './worker';

type RunMode = 'off' | 'worker' | 'main';
type StatusTone = 'idle' | 'loading' | 'ok' | 'error';

interface StatusInfo {
  readonly tone: StatusTone;
  readonly icon: string;
  readonly text: string;
}

const CAMERA_IDEAL_WIDTH = 640;
const CAMERA_IDEAL_HEIGHT = 480;
const METRICS_REFRESH_MS = 500;
const COPY_NOTICE_DURATION_MS = 2500;
const MAX_TWO_HAND_INTERVAL_MS = 1000;
const OVERLAY_SMOOTH_RATE = 45;
const LANDMARK_RADIUS_PX = 3.5;
const BONE_HALO_WIDTH_PX = 4.5;
const BONE_LINE_WIDTH_PX = 2.5;
const JOINT_STROKE_WIDTH_PX = 1.5;

const HAND_PRIMARY_COLOR = '#5BD68A';
const HAND_SECONDARY_COLOR = '#4CC9F0';
const JOINT_FILL_COLOR = '#FFC857';
const OVERLAY_HALO_COLOR = 'rgba(14, 19, 32, 0.78)';
const FALLBACK_SUFFIX = ' · Đang dùng chế độ cảm ứng dự phòng';

function getModeLabel(mode: RunMode): RunModeLabel {
  if (mode === 'worker') {
    return 'Web Worker';
  }
  if (mode === 'main') {
    return 'Luồng chính';
  }
  return 'Tắt';
}

function describeRuntimeError(contextLabel: string, err: unknown): string {
  const { name, message } = extractErrorParts(err);
  if (name === 'NotAllowedError') {
    return 'Từ chối quyền camera (' + name + ': ' + message + ')';
  }
  if (name === 'NotFoundError') {
    return 'Không tìm thấy camera (' + name + ': ' + message + ')';
  }
  if (name === 'NotReadableError') {
    return 'Camera đang bận ở ứng dụng khác (' + name + ': ' + message + ')';
  }
  if (name === 'NotSupportedError') {
    return 'Thiết bị/HTTPS không hỗ trợ camera (' + name + ': ' + message + ')';
  }
  return contextLabel + ' (' + name + ': ' + message + ')';
}

function isStreamLive(stream: MediaStream | null): boolean {
  if (!stream) {
    return false;
  }
  return stream.getVideoTracks().some((track) => track.readyState === 'live');
}

function blendHands(
  prev: readonly (readonly Point2D[])[],
  target: readonly (readonly Point2D[])[],
  alpha: number,
): readonly (readonly Point2D[])[] {
  if (target.length === 0 || alpha >= 1 || prev.length !== target.length) {
    return target;
  }
  return target.map((hand, handIdx) => {
    const prevHand = prev[handIdx];
    if (!prevHand || prevHand.length !== hand.length) {
      return hand;
    }
    return hand.map((pt, ptIdx) => {
      const prevPt = prevHand[ptIdx];
      if (!prevPt) {
        return pt;
      }
      return {
        x: prevPt.x + (pt.x - prevPt.x) * alpha,
        y: prevPt.y + (pt.y - prevPt.y) * alpha,
      };
    });
  });
}

export function Spike() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scaleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetHandsRef = useRef<readonly (readonly Point2D[])[]>([]);
  const displayHandsRef = useRef<readonly (readonly Point2D[])[]>([]);
  const lastDrawTimeRef = useRef<number>(0);
  const isRequestingCameraRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const supportsResizeBitmapRef = useRef<boolean>(true);
  const resetMetricsFlagRef = useRef<boolean>(false);

  const [mode, setMode] = useState<RunMode>('off');
  const [maxHands, setMaxHands] = useState<HandCountOption>(2);
  const [delegatePref, setDelegatePref] = useState<DelegatePreference>('AUTO');
  const [inputMaxSide, setInputMaxSide] = useState<InputSizeOption>(INPUT_SIZE_FAST_PX);
  const [isSwitching, setIsSwitching] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<string | undefined>(undefined);
  const [copyNotice, setCopyNotice] = useState('');
  const [metrics, setMetrics] = useState<MetricsSnapshot>(() => createEmptyMetrics('Tắt', 2));
  const [status, setStatus] = useState<StatusInfo>({
    tone: 'idle',
    icon: '⏸',
    text: 'Chưa bật camera' + FALLBACK_SUFFIX,
  });

  const metricsRef = useRef<MetricsSnapshot>(metrics);

  const clearOverlay = useCallback((): void => {
    targetHandsRef.current = [];
    displayHandsRef.current = [];
    lastDrawTimeRef.current = 0;
    const canvas = overlayRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const stopCameraStream = useCallback((): void => {
    const currentStream = streamRef.current;
    if (currentStream) {
      currentStream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.srcObject = null;
    }
    clearOverlay();
  }, [clearOverlay]);

  const drawOverlay = useCallback((nowMs: number, reducedMotion: boolean): void => {
    const video = videoRef.current;
    const canvas = overlayRef.current;
    if (!video || !canvas) {
      return;
    }
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }
    ctx.clearRect(0, 0, width, height);

    const targetHands = targetHandsRef.current;
    if (targetHands.length === 0) {
      displayHandsRef.current = [];
      lastDrawTimeRef.current = nowMs;
      return;
    }

    const prevTime = lastDrawTimeRef.current;
    const dtSec = prevTime > 0 ? Math.min(0.1, Math.max(0, (nowMs - prevTime) / 1000)) : 1;
    lastDrawTimeRef.current = nowMs;
    const alpha = reducedMotion ? 1 : 1 - Math.exp(-OVERLAY_SMOOTH_RATE * dtSec);
    const hands = blendHands(displayHandsRef.current, targetHands, alpha);
    displayHandsRef.current = hands;

    for (let handIndex = 0; handIndex < hands.length; handIndex += 1) {
      const hand = hands[handIndex];
      if (!hand) {
        continue;
      }
      const boneColor = handIndex === 0 ? HAND_PRIMARY_COLOR : HAND_SECONDARY_COLOR;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const pair of HAND_CONNECTIONS) {
        const startPt = hand[pair[0]];
        const endPt = hand[pair[1]];
        if (!startPt || !endPt) {
          continue;
        }
        const x1 = startPt.x * width;
        const y1 = startPt.y * height;
        const x2 = endPt.x * width;
        const y2 = endPt.y * height;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = OVERLAY_HALO_COLOR;
        ctx.lineWidth = BONE_HALO_WIDTH_PX;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = boneColor;
        ctx.lineWidth = BONE_LINE_WIDTH_PX;
        ctx.stroke();
      }

      for (const pt of hand) {
        const x = pt.x * width;
        const y = pt.y * height;
        ctx.beginPath();
        ctx.arc(x, y, LANDMARK_RADIUS_PX, 0, Math.PI * 2);
        ctx.fillStyle = JOINT_FILL_COLOR;
        ctx.fill();
        ctx.strokeStyle = OVERLAY_HALO_COLOR;
        ctx.lineWidth = JOINT_STROKE_WIDTH_PX;
        ctx.stroke();
      }
    }
  }, []);

  const getScaleCanvas = useCallback(
    (
      width: number,
      height: number,
    ): { readonly canvas: HTMLCanvasElement; readonly ctx: CanvasRenderingContext2D } | null => {
      let canvas = scaleCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement('canvas');
        scaleCanvasRef.current = canvas;
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return null;
      }
      return { canvas, ctx };
    },
    [],
  );

  useEffect(() => {
    return () => {
      stopCameraStream();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [stopCameraStream]);

  useEffect(() => {
    if (mode === 'off') {
      stopCameraStream();
      setIsSwitching(false);
      return;
    }

    let dead = false;
    let busy = false;
    let rafId = 0;
    let vfcId: number | null = null;
    let videoFrameSeq = 0;
    let lastProcessedSeq = -1;
    let lastVideoTime = -1;
    let rafFrames = 0;
    let detectHits = 0;
    let lastMs = 0;
    let lastHandsCount = 0;
    let lastInputWidth = 0;
    let lastInputHeight = 0;
    let lastDelegate = 'Đang khởi tạo…';
    let lastDetectTimestamp = -1;
    let lastTwoHandAtMs = -1;
    let lastMetricsTick = performance.now();
    const msWindow: number[] = [];
    const twoHandMsWindow: number[] = [];
    const twoHandDeltaWindow: number[] = [];
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let worker: Worker | undefined;
    let mainHandle: LandmarkerHandle | undefined;

    const alreadyStreaming = isStreamLive(streamRef.current);
    clearOverlay();
    setFallbackReason(undefined);
    if (alreadyStreaming) {
      setIsSwitching(true);
      setStatus({
        tone: 'loading',
        icon: '⏳',
        text:
          'Đang chuyển chế độ: ' +
          getModeLabel(mode) +
          ' · ' +
          delegatePref +
          ' · ' +
          String(inputMaxSide) +
          'px…',
      });
    } else {
      setIsSwitching(false);
      setStatus({ tone: 'loading', icon: '⏳', text: 'Đang xin quyền camera…' });
    }

    const cancelVideoCallback = (): void => {
      const video = videoRef.current;
      if (vfcId !== null && video && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(vfcId);
      }
      vfcId = null;
    };

    const scheduleVideoCallback = (): void => {
      const video = videoRef.current;
      if (dead || !video || typeof video.requestVideoFrameCallback !== 'function') {
        return;
      }
      vfcId = video.requestVideoFrameCallback(() => {
        videoFrameSeq += 1;
        scheduleVideoCallback();
      });
    };

    const stopImmediately = (tone: StatusTone, icon: string, reasonText: string): void => {
      if (dead) {
        return;
      }
      dead = true;
      cancelAnimationFrame(rafId);
      cancelVideoCallback();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
        worker = undefined;
      }
      mainHandle?.model.close();
      mainHandle = undefined;
      stopCameraStream();
      setIsSwitching(false);
      setStatus({ tone, icon, text: reasonText + FALLBACK_SUFFIX });
      setMode('off');
    };

    const failWithError = (contextLabel: string, err: unknown): void => {
      stopImmediately('error', '⚠️', describeRuntimeError(contextLabel, err));
    };

    const recordDetection = (
      elapsedMs: number,
      hands: readonly (readonly Point2D[])[],
      delegate: string,
      inputWidth: number,
      inputHeight: number,
    ): void => {
      const now = performance.now();
      busy = false;
      detectHits += 1;
      lastMs = elapsedMs;
      lastHandsCount = hands.length;
      lastDelegate = delegate;
      lastInputWidth = inputWidth;
      lastInputHeight = inputHeight;
      msWindow.push(elapsedMs);
      if (msWindow.length > METRICS_WINDOW_SIZE) {
        msWindow.shift();
      }
      if (hands.length === 2) {
        twoHandMsWindow.push(elapsedMs);
        if (twoHandMsWindow.length > METRICS_WINDOW_SIZE) {
          twoHandMsWindow.shift();
        }
        if (lastTwoHandAtMs > 0) {
          const deltaMs = now - lastTwoHandAtMs;
          if (deltaMs > 0 && deltaMs < MAX_TWO_HAND_INTERVAL_MS) {
            twoHandDeltaWindow.push(deltaMs);
            if (twoHandDeltaWindow.length > METRICS_WINDOW_SIZE) {
              twoHandDeltaWindow.shift();
            }
          }
        }
        lastTwoHandAtMs = now;
      } else {
        lastTwoHandAtMs = -1;
      }
      targetHandsRef.current = hands;
    };

    const createScaledBitmap = async (
      video: HTMLVideoElement,
      width: number,
      height: number,
    ): Promise<ImageBitmap> => {
      if (supportsResizeBitmapRef.current) {
        try {
          return await createImageBitmap(video, {
            resizeWidth: width,
            resizeHeight: height,
            resizeQuality: 'low',
          });
        } catch (err: unknown) {
          void err;
          supportsResizeBitmapRef.current = false;
        }
      }
      const surface = getScaleCanvas(width, height);
      if (surface) {
        surface.ctx.drawImage(video, 0, 0, width, height);
        return createImageBitmap(surface.canvas);
      }
      return createImageBitmap(video);
    };

    const loop = (): void => {
      if (dead) {
        return;
      }
      rafId = requestAnimationFrame(loop);
      const now = performance.now();
      rafFrames += 1;
      drawOverlay(now, reducedMotion);

      if (resetMetricsFlagRef.current) {
        resetMetricsFlagRef.current = false;
        msWindow.length = 0;
        twoHandMsWindow.length = 0;
        twoHandDeltaWindow.length = 0;
        lastTwoHandAtMs = -1;
      }

      if (now - lastMetricsTick >= METRICS_REFRESH_MS) {
        const elapsedSec = (now - lastMetricsTick) / 1000;
        const medianTwoHandDelta = computePercentile(twoHandDeltaWindow, P50_QUANTILE);
        const twoHandHz = medianTwoHandDelta > 0 ? 1000 / medianTwoHandDelta : 0;
        const snapshot: MetricsSnapshot = {
          modeLabel: getModeLabel(mode),
          rafFps: elapsedSec > 0 ? rafFrames / elapsedSec : 0,
          handHz: elapsedSec > 0 ? detectHits / elapsedSec : 0,
          currentMs: lastMs,
          p50Ms: computePercentile(msWindow, P50_QUANTILE),
          p95Ms: computePercentile(msWindow, P95_QUANTILE),
          twoHandHz,
          twoHandP50Ms: computePercentile(twoHandMsWindow, P50_QUANTILE),
          twoHandP95Ms: computePercentile(twoHandMsWindow, P95_QUANTILE),
          twoHandSamples: twoHandMsWindow.length,
          delegate: lastDelegate,
          inputWidth: lastInputWidth,
          inputHeight: lastInputHeight,
          maxHands,
          detectedHands: lastHandsCount,
        };
        metricsRef.current = snapshot;
        setMetrics(snapshot);
        rafFrames = 0;
        detectHits = 0;
        lastMetricsTick = now;
      }

      const video = videoRef.current;
      if (
        !video ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.videoWidth === 0 ||
        video.videoHeight === 0 ||
        busy
      ) {
        return;
      }

      const hasVfc = typeof video.requestVideoFrameCallback === 'function';
      if (hasVfc) {
        if (videoFrameSeq === lastProcessedSeq) {
          return;
        }
        lastProcessedSeq = videoFrameSeq;
      } else {
        if (video.currentTime === lastVideoTime) {
          return;
        }
        lastVideoTime = video.currentTime;
      }

      const scaled = computeScaledSize(video.videoWidth, video.videoHeight, inputMaxSide);

      if (mainHandle) {
        const surface = getScaleCanvas(scaled.width, scaled.height);
        const source: HTMLCanvasElement | HTMLVideoElement = surface ? surface.canvas : video;
        const actualWidth = surface ? scaled.width : video.videoWidth;
        const actualHeight = surface ? scaled.height : video.videoHeight;
        if (surface) {
          surface.ctx.drawImage(video, 0, 0, scaled.width, scaled.height);
        }
        try {
          const safeTimestamp = now > lastDetectTimestamp ? now : lastDetectTimestamp + 1;
          lastDetectTimestamp = safeTimestamp;
          const startedAt = performance.now();
          const detection = mainHandle.model.detectForVideo(source, safeTimestamp);
          const elapsedMs = performance.now() - startedAt;
          const hands: readonly (readonly Point2D[])[] = detection.landmarks.map((hand) =>
            hand.map((pt) => ({ x: pt.x, y: pt.y })),
          );
          recordDetection(elapsedMs, hands, mainHandle.delegate, actualWidth, actualHeight);
        } catch (err: unknown) {
          failWithError('Lỗi suy luận luồng chính', err);
        }
        return;
      }

      if (worker) {
        busy = true;
        const activeWorker = worker;
        createScaledBitmap(video, scaled.width, scaled.height)
          .then((frame) => {
            if (dead || activeWorker !== worker) {
              frame.close();
              busy = false;
              return;
            }
            activeWorker.postMessage({ type: 'frame', frame, t: now }, [frame]);
          })
          .catch((err: unknown) => {
            busy = false;
            if (!dead) {
              failWithError('Lỗi tạo khung ảnh ImageBitmap', err);
            }
          });
      }
    };

    const onDetectorReady = (delegate: string, reason?: string): void => {
      if (dead) {
        return;
      }
      lastDelegate = delegate;
      setFallbackReason(reason);
      setIsSwitching(false);
      const fallbackNote = reason ? ' (rơi từ GPU về CPU)' : '';
      setStatus({
        tone: 'ok',
        icon: '●',
        text:
          'Đang chạy: ' +
          getModeLabel(mode) +
          ' · ' +
          delegate +
          fallbackNote +
          ' · ' +
          String(inputMaxSide) +
          'px · ' +
          String(maxHands) +
          ' tay',
      });
      lastMetricsTick = performance.now();
      scheduleVideoCallback();
      loop();
    };

    const start = async (): Promise<void> => {
      if (!isStreamLive(streamRef.current)) {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
          const unsupported = new Error(
            'Trình duyệt không cung cấp mediaDevices (kiểm tra HTTPS hoặc mở ngoài Zalo)',
          );
          unsupported.name = 'NotSupportedError';
          throw unsupported;
        }
        isRequestingCameraRef.current = true;
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: 'user',
              width: { ideal: CAMERA_IDEAL_WIDTH },
              height: { ideal: CAMERA_IDEAL_HEIGHT },
            },
            audio: false,
          });
        } finally {
          isRequestingCameraRef.current = false;
        }
        if (dead) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stream.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
          return;
        }
        video.srcObject = stream;
        await video.play();
      }

      if (dead) {
        return;
      }
      if (!alreadyStreaming) {
        setStatus({ tone: 'loading', icon: '⏳', text: 'Đang tải mô hình MediaPipe…' });
      }

      if (mode === 'worker') {
        worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          if (dead) {
            return;
          }
          const data = event.data;
          if (data.type === 'error') {
            busy = false;
            failWithError('Lỗi Web Worker', {
              name: data.errorName,
              message: data.errorMessage,
            });
            return;
          }
          if (data.type === 'ready') {
            onDetectorReady(data.delegate, data.fallbackReason);
            return;
          }
          recordDetection(
            data.ms,
            data.landmarks,
            data.delegate,
            data.inputWidth,
            data.inputHeight,
          );
        };
        worker.onerror = (event: ErrorEvent) => {
          busy = false;
          failWithError('Lỗi Web Worker', {
            name: 'WorkerError',
            message: event.message || 'Không khởi chạy được Web Worker',
          });
        };
        worker.postMessage({
          type: 'init',
          origin: location.origin,
          numHands: maxHands,
          delegatePreference: delegatePref,
        });
      } else {
        const created = await createLandmarker({
          origin: location.origin,
          isModule: false,
          numHands: maxHands,
          delegatePreference: delegatePref,
        });
        if (dead) {
          created.model.close();
          return;
        }
        mainHandle = created;
        onDetectorReady(created.delegate, created.fallbackReason);
      }
    };

    start().catch((err: unknown) => {
      if (!dead) {
        failWithError('Lỗi khởi tạo camera/mô hình', err);
      }
    });

    const handleVisibilityChange = (): void => {
      if (document.hidden) {
        stopImmediately('idle', '⏸', 'Đã tắt camera khi ẩn tab');
      }
    };
    const handleWindowBlur = (): void => {
      if (!isRequestingCameraRef.current) {
        stopImmediately('idle', '⏸', 'Đã tắt camera khi rời cửa sổ');
      }
    };
    const handlePageHide = (): void => {
      stopImmediately('idle', '⏸', 'Đã tắt camera khi đóng trang');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      dead = true;
      cancelAnimationFrame(rafId);
      cancelVideoCallback();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
      }
      mainHandle?.model.close();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [
    clearOverlay,
    delegatePref,
    drawOverlay,
    getScaleCanvas,
    inputMaxSide,
    maxHands,
    mode,
    stopCameraStream,
  ]);

  const handleStopCamera = (): void => {
    stopCameraStream();
    setIsSwitching(false);
    setStatus({ tone: 'idle', icon: '⏸', text: 'Đã tắt camera' + FALLBACK_SUFFIX });
    setMode('off');
  };

  const handleResetMetrics = (): void => {
    resetMetricsFlagRef.current = true;
    const empty = createEmptyMetrics(getModeLabel(mode), maxHands);
    metricsRef.current = empty;
    setMetrics(empty);
  };

  const handleCopyReport = async (): Promise<void> => {
    const report = formatMetricsReport(metricsRef.current, navigator.userAgent, fallbackReason);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API không khả dụng trên trình duyệt này');
      }
      await navigator.clipboard.writeText(report);
      setCopyNotice('✓ Đã sao chép báo cáo test (kèm số đo riêng 2 tay)');
    } catch (err: unknown) {
      setCopyNotice('⚠️ Không thể sao chép (' + describeRuntimeError('Clipboard', err) + ')');
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyNotice('');
      copyTimerRef.current = null;
    }, COPY_NOTICE_DURATION_MS);
  };

  const inputLabel = formatInputDimensions(metrics.inputWidth, metrics.inputHeight);
  const twoHandLabel = formatTwoHandSummary(metrics);

  return (
    <section className="spike-section" aria-label="Thử nghiệm nhận diện tay Mốc 0">
      <div className={'status-banner status-' + status.tone} role="status" aria-live="polite">
        <span className="status-icon" aria-hidden="true">
          {status.icon}
        </span>
        <span className="status-text">{status.text}</span>
      </div>

      {fallbackReason ? (
        <p className="fallback-note">
          ℹ️ Lý do chuyển về CPU: <span>{fallbackReason}</span>
        </p>
      ) : null}

      <div className="toolbar" role="group" aria-label="Chế độ chạy nhận diện tay">
        <button type="button" aria-pressed={mode === 'worker'} onClick={() => setMode('worker')}>
          <span aria-hidden="true">{mode === 'worker' ? '● ' : '⚙ '}</span>
          Web Worker
        </button>
        <button type="button" aria-pressed={mode === 'main'} onClick={() => setMode('main')}>
          <span aria-hidden="true">{mode === 'main' ? '● ' : '🖥 '}</span>
          Luồng chính
        </button>
        <button
          type="button"
          className="btn-danger"
          aria-pressed={mode === 'off'}
          onClick={handleStopCamera}
        >
          <span aria-hidden="true">⏹ </span>
          Tắt camera
        </button>
      </div>

      <div
        className="toolbar"
        role="group"
        aria-label="Tùy chọn benchmark delegate và độ phân giải"
      >
        <button
          type="button"
          aria-pressed={delegatePref === 'AUTO'}
          onClick={() => setDelegatePref('AUTO')}
        >
          <span aria-hidden="true">{delegatePref === 'AUTO' ? '✓ ' : ''}</span>
          Tự động (GPU)
        </button>
        <button
          type="button"
          aria-pressed={delegatePref === 'CPU'}
          onClick={() => setDelegatePref('CPU')}
        >
          <span aria-hidden="true">{delegatePref === 'CPU' ? '✓ ' : ''}</span>
          Ép CPU
        </button>
        <button
          type="button"
          aria-pressed={inputMaxSide === INPUT_SIZE_FAST_PX}
          onClick={() => setInputMaxSide(INPUT_SIZE_FAST_PX)}
        >
          <span aria-hidden="true">{inputMaxSide === INPUT_SIZE_FAST_PX ? '✓ ' : ''}</span>
          256px (Nhanh)
        </button>
        <button
          type="button"
          aria-pressed={inputMaxSide === INPUT_SIZE_BALANCED_PX}
          onClick={() => setInputMaxSide(INPUT_SIZE_BALANCED_PX)}
        >
          <span aria-hidden="true">{inputMaxSide === INPUT_SIZE_BALANCED_PX ? '✓ ' : ''}</span>
          384px (Nét)
        </button>
      </div>

      <div className="toolbar" role="group" aria-label="Tùy chọn số tay và báo cáo">
        <button type="button" aria-pressed={maxHands === 1} onClick={() => setMaxHands(1)}>
          <span aria-hidden="true">{maxHands === 1 ? '✓ ' : '✋ '}</span>1 tay
        </button>
        <button type="button" aria-pressed={maxHands === 2} onClick={() => setMaxHands(2)}>
          <span aria-hidden="true">{maxHands === 2 ? '✓ ' : '🙌 '}</span>2 tay
        </button>
        <button type="button" onClick={handleResetMetrics}>
          <span aria-hidden="true">↺ </span>
          Đặt lại số đo
        </button>
        <button type="button" onClick={() => void handleCopyReport()}>
          <span aria-hidden="true">📋 </span>
          Copy báo cáo test
        </button>
      </div>

      {copyNotice ? (
        <p className="copy-notice" role="status">
          {copyNotice}
        </p>
      ) : null}

      <div className="metrics-grid" aria-label="Bảng thông số đo Mốc 0">
        <div className="metric-card">
          <span className="metric-label">Vẽ màn hình (rAF FPS)</span>
          <strong className="metric-value">{metrics.rafFps.toFixed(0)} FPS</strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Nhận tay hiện tại</span>
          <strong className="metric-value">{metrics.handHz.toFixed(1)} Hz</strong>
        </div>
        <div className="metric-card metric-wide">
          <span className="metric-label">Xử lý (hiện tại / p50 / p95)</span>
          <strong className="metric-value">
            {metrics.currentMs.toFixed(1)} / {metrics.p50Ms.toFixed(1)} / {metrics.p95Ms.toFixed(1)}{' '}
            ms
          </strong>
        </div>
        <div className="metric-card metric-wide">
          <span className="metric-label">Số đo riêng 2 tay (giữ khi hạ tay)</span>
          <strong className="metric-value">{twoHandLabel}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Delegate</span>
          <strong className="metric-value">{metrics.delegate}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Input (W×H)</span>
          <strong className="metric-value">{inputLabel}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Tối đa / Thấy</span>
          <strong className="metric-value">
            {maxHands} tay / {metrics.detectedHands} thấy
          </strong>
        </div>
      </div>

      <div className="video-stage">
        <video ref={videoRef} muted playsInline className="video-feed" />
        <canvas ref={overlayRef} className="hand-overlay" aria-hidden="true" />
        {isSwitching ? (
          <div className="switching-overlay" role="status">
            ⏳ Đang chuyển chế độ…
          </div>
        ) : null}
        {mode === 'off' ? (
          <div className="video-placeholder">
            📷 Camera đang tắt · Chọn Web Worker hoặc Luồng chính để đo
          </div>
        ) : null}
      </div>

      <p className="privacy-note">
        🔒 Video chỉ xử lý trên máy, không gửi đi. Luôn có chế độ cảm ứng/chuột dự phòng.
      </p>
      <details className="ua-box">
        <summary>Thông tin thiết bị (User-Agent)</summary>
        <code>{navigator.userAgent}</code>
      </details>
    </section>
  );
}
