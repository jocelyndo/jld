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
  createGpuSlowGuardState,
  createLandmarker,
  disposeAndTerminateWorker,
  evaluateGpuSlowGuard,
  extractErrorParts,
  formatDelegateLabel,
  HAND_CONNECTIONS,
  INPUT_SIZE_BALANCED_PX,
  INPUT_SIZE_COMPACT_PX,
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

interface MutablePoint2D {
  x: number;
  y: number;
}

function blendHandsInPlace(
  buffer: MutablePoint2D[][],
  target: readonly (readonly Point2D[])[],
  alpha: number,
  resetFromPrev: boolean,
): number {
  const handCount = target.length;
  for (let h = 0; h < handCount; h += 1) {
    const srcHand = target[h];
    if (!srcHand) {
      continue;
    }
    let dstHand = buffer[h];
    if (!dstHand) {
      dstHand = [];
      buffer[h] = dstHand;
    }
    const len = srcHand.length;
    const snapAll = resetFromPrev || alpha >= 1 || dstHand.length !== len;
    if (dstHand.length < len) {
      for (let i = dstHand.length; i < len; i += 1) {
        dstHand.push({ x: 0, y: 0 });
      }
    } else if (dstHand.length > len) {
      dstHand.length = len;
    }
    for (let i = 0; i < len; i += 1) {
      const pt = srcHand[i];
      const dst = dstHand[i];
      if (!pt || !dst) {
        continue;
      }
      if (snapAll) {
        dst.x = pt.x;
        dst.y = pt.y;
      } else {
        dst.x += (pt.x - dst.x) * alpha;
        dst.y += (pt.y - dst.y) * alpha;
      }
    }
  }
  return handCount;
}

export function Spike() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const overlayCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const overlayCtxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayDirtyRef = useRef<boolean>(false);
  const streamRef = useRef<MediaStream | null>(null);
  const scaleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetHandsRef = useRef<readonly (readonly Point2D[])[]>([]);
  const displayHandsBufRef = useRef<MutablePoint2D[][]>([]);
  const displayHandCountRef = useRef<number>(0);
  const lastDrawTimeRef = useRef<number>(0);
  const autoCpuSessionRef = useRef<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);
  const supportsResizeBitmapRef = useRef<boolean>(true);
  const resetMetricsFlagRef = useRef<boolean>(false);

  const [mode, setMode] = useState<RunMode>('off');
  const [maxHands, setMaxHands] = useState<HandCountOption>(2);
  const [delegatePref, setDelegatePref] = useState<DelegatePreference>('AUTO');
  const [inputMaxSide, setInputMaxSide] = useState<InputSizeOption>(INPUT_SIZE_COMPACT_PX);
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
    displayHandCountRef.current = 0;
    lastDrawTimeRef.current = 0;
    overlayDirtyRef.current = false;
    const canvas = overlayRef.current;
    if (!canvas) {
      return;
    }
    if (overlayCtxCanvasRef.current !== canvas) {
      overlayCtxCanvasRef.current = canvas;
      overlayCtxRef.current = canvas.getContext('2d');
    }
    const ctx = overlayCtxRef.current;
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
      overlayDirtyRef.current = true;
    }
    if (overlayCtxCanvasRef.current !== canvas) {
      overlayCtxCanvasRef.current = canvas;
      overlayCtxRef.current = canvas.getContext('2d');
    }
    const ctx = overlayCtxRef.current;
    if (!ctx) {
      return;
    }

    const targetHands = targetHandsRef.current;
    if (targetHands.length === 0) {
      displayHandCountRef.current = 0;
      lastDrawTimeRef.current = nowMs;
      if (overlayDirtyRef.current) {
        ctx.clearRect(0, 0, width, height);
        overlayDirtyRef.current = false;
      }
      return;
    }

    ctx.clearRect(0, 0, width, height);
    overlayDirtyRef.current = true;

    const prevTime = lastDrawTimeRef.current;
    const dtSec = prevTime > 0 ? Math.min(0.1, Math.max(0, (nowMs - prevTime) / 1000)) : 1;
    lastDrawTimeRef.current = nowMs;
    const alpha = reducedMotion ? 1 : 1 - Math.exp(-OVERLAY_SMOOTH_RATE * dtSec);
    const resetFromPrev = displayHandCountRef.current !== targetHands.length;
    const handCount = blendHandsInPlace(displayHandsBufRef.current, targetHands, alpha, resetFromPrev);
    displayHandCountRef.current = handCount;
    const hands = displayHandsBufRef.current;

    for (let handIndex = 0; handIndex < handCount; handIndex += 1) {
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
    let recovering = false;
    let rafId = 0;
    let vfcId: number | null = null;
    let videoFrameSeq = 0;
    let lastProcessedSeq = -1;
    let lastVideoTime = -1;
    let rafFrames = 0;
    let detectHits = 0;
    let lastMs = 0;
    let lastBitmapMs = 0;
    let pendingBitmapMs = 0;
    let lastLoopMs = 0;
    let lastHandsCount = 0;
    let lastInputWidth = 0;
    let lastInputHeight = 0;
    let lastDelegate = 'Đang khởi tạo…';
    let lastDetectTimestamp = -1;
    let lastTwoHandAtMs = -1;
    let lastMetricsTick = performance.now();
    const msWindow: number[] = [];
    const bitmapMsWindow: number[] = [];
    const loopMsWindow: number[] = [];
    const twoHandMsWindow: number[] = [];
    const twoHandLoopMsWindow: number[] = [];
    const twoHandDeltaWindow: number[] = [];
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let worker: Worker | undefined;
    let mainHandle: LandmarkerHandle | undefined;
    const mainGpuGuard = createGpuSlowGuardState();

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
      const oldWorker = worker;
      worker = undefined;
      void disposeAndTerminateWorker(oldWorker);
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
      bitmapMs: number,
      capturedAtMs: number,
      hands: readonly (readonly Point2D[])[],
      delegate: string,
      inputWidth: number,
      inputHeight: number,
    ): void => {
      const now = performance.now();
      const loopMs = Math.max(elapsedMs, now - capturedAtMs);
      busy = false;
      detectHits += 1;
      lastMs = elapsedMs;
      lastBitmapMs = bitmapMs;
      lastLoopMs = loopMs;
      lastHandsCount = hands.length;
      lastDelegate = delegate;
      lastInputWidth = inputWidth;
      lastInputHeight = inputHeight;
      msWindow.push(elapsedMs);
      if (msWindow.length > METRICS_WINDOW_SIZE) {
        msWindow.shift();
      }
      bitmapMsWindow.push(bitmapMs);
      if (bitmapMsWindow.length > METRICS_WINDOW_SIZE) {
        bitmapMsWindow.shift();
      }
      loopMsWindow.push(loopMs);
      if (loopMsWindow.length > METRICS_WINDOW_SIZE) {
        loopMsWindow.shift();
      }
      if (hands.length === 2) {
        twoHandMsWindow.push(elapsedMs);
        if (twoHandMsWindow.length > METRICS_WINDOW_SIZE) {
          twoHandMsWindow.shift();
        }
        twoHandLoopMsWindow.push(loopMs);
        if (twoHandLoopMsWindow.length > METRICS_WINDOW_SIZE) {
          twoHandLoopMsWindow.shift();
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
        surface.ctx.imageSmoothingQuality = 'low';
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
        bitmapMsWindow.length = 0;
        loopMsWindow.length = 0;
        twoHandMsWindow.length = 0;
        twoHandLoopMsWindow.length = 0;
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
          bitmapCurrentMs: lastBitmapMs,
          bitmapP50Ms: computePercentile(bitmapMsWindow, P50_QUANTILE),
          bitmapP95Ms: computePercentile(bitmapMsWindow, P95_QUANTILE),
          loopCurrentMs: lastLoopMs,
          loopP50Ms: computePercentile(loopMsWindow, P50_QUANTILE),
          loopP95Ms: computePercentile(loopMsWindow, P95_QUANTILE),
          twoHandHz,
          twoHandP50Ms: computePercentile(twoHandMsWindow, P50_QUANTILE),
          twoHandP95Ms: computePercentile(twoHandMsWindow, P95_QUANTILE),
          twoHandLoopP50Ms: computePercentile(twoHandLoopMsWindow, P50_QUANTILE),
          twoHandLoopP95Ms: computePercentile(twoHandLoopMsWindow, P95_QUANTILE),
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
        document.hidden ||
        recovering ||
        !video ||
        video.paused ||
        video.ended ||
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
        const captureStartedAt = performance.now();
        const surface = getScaleCanvas(scaled.width, scaled.height);
        const source: HTMLCanvasElement | HTMLVideoElement = surface ? surface.canvas : video;
        const actualWidth = surface ? scaled.width : video.videoWidth;
        const actualHeight = surface ? scaled.height : video.videoHeight;
        if (surface) {
          surface.ctx.imageSmoothingQuality = 'low';
          surface.ctx.drawImage(video, 0, 0, scaled.width, scaled.height);
        }
        const bitmapMs = performance.now() - captureStartedAt;
        try {
          const safeTimestamp = now > lastDetectTimestamp ? now : lastDetectTimestamp + 1;
          lastDetectTimestamp = safeTimestamp;
          const startedAt = performance.now();
          const detection = mainHandle.model.detectForVideo(source, safeTimestamp);
          const elapsedMs = performance.now() - startedAt;
          const hands: readonly (readonly Point2D[])[] = detection.landmarks.map((hand) =>
            hand.map((pt) => ({ x: pt.x, y: pt.y })),
          );
          recordDetection(
            elapsedMs,
            bitmapMs,
            captureStartedAt,
            hands,
            formatDelegateLabel(
              mainHandle.delegate,
              Boolean(mainHandle.fallbackReason) ||
                (delegatePref === 'AUTO' && autoCpuSessionRef.current),
            ),
            actualWidth,
            actualHeight,
          );
          const decision = evaluateGpuSlowGuard(mainGpuGuard, {
            delegate: mainHandle.delegate,
            detectMs: elapsedMs,
            handCount: hands.length,
          });
          if (decision.shouldFallbackToCpu) {
            const oldHandle = mainHandle;
            mainHandle = undefined;
            recovering = true;
            busy = true;
            autoCpuSessionRef.current = true;
            oldHandle.model.close();
            setFallbackReason(decision.reason);
            setStatus({
              tone: 'loading',
              icon: '⏳',
              text: 'Đang tối ưu sang CPU (WASM SIMD)…',
            });
            void createLandmarker({
              origin: location.origin,
              isModule: false,
              numHands: maxHands,
              delegatePreference: 'CPU',
            })
              .then((cpuHandle) => {
                if (dead) {
                  cpuHandle.model.close();
                  return;
                }
                mainHandle = cpuHandle;
                recovering = false;
                busy = false;
                const label = formatDelegateLabel('CPU', true);
                lastDelegate = label;
                setStatus({
                  tone: 'ok',
                  icon: '●',
                  text:
                    'Đang chạy: ' +
                    getModeLabel(mode) +
                    ' · ' +
                    label +
                    ' · ' +
                    String(inputMaxSide) +
                    'px · ' +
                    String(maxHands) +
                    ' tay',
                });
              })
              .catch((err: unknown) => {
                if (!dead) {
                  failWithError('Lỗi chuyển dự phòng CPU luồng chính', err);
                }
              });
          }
        } catch (err: unknown) {
          failWithError('Lỗi suy luận luồng chính', err);
        }
        return;
      }

      if (worker) {
        busy = true;
        const activeWorker = worker;
        const captureStartedAt = performance.now();
        createScaledBitmap(video, scaled.width, scaled.height)
          .then((frame) => {
            pendingBitmapMs = performance.now() - captureStartedAt;
            let transferred = false;
            try {
              if (dead || recovering || activeWorker !== worker) {
                busy = false;
                return;
              }
              activeWorker.postMessage({ type: 'frame', frame, t: captureStartedAt }, [frame]);
              transferred = true;
            } catch (err: unknown) {
              busy = false;
              if (!dead) {
                failWithError('Lỗi gửi khung ảnh sang Web Worker', err);
              }
            } finally {
              if (!transferred) {
                frame.close();
              }
            }
          })
          .catch((err: unknown) => {
            busy = false;
            if (!dead) {
              failWithError('Lỗi tạo khung ảnh ImageBitmap', err);
            }
          });
      }
    };

    let loopStarted = false;
    const onDetectorReady = (delegate: string, reason?: string): void => {
      if (dead) {
        return;
      }
      recovering = false;
      busy = false;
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
      if (!loopStarted) {
        loopStarted = true;
        scheduleVideoCallback();
        loop();
      }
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
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: CAMERA_IDEAL_WIDTH },
            height: { ideal: CAMERA_IDEAL_HEIGHT },
          },
          audio: false,
        });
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

      const initialPref: DelegatePreference =
        delegatePref === 'AUTO' && autoCpuSessionRef.current ? 'CPU' : delegatePref;
      const initialAutoFallback = delegatePref === 'AUTO' && autoCpuSessionRef.current;

      if (mode === 'worker') {
        const launchWorker = (
          pref: DelegatePreference,
          isAutoFallback: boolean,
          fallbackInfo?: string,
        ): void => {
          if (dead) {
            return;
          }
          const nextWorker = new Worker(new URL('./worker.ts', import.meta.url), {
            type: 'module',
          });
          worker = nextWorker;

          const respawnCpuWorker = async (reason: string): Promise<void> => {
            if (dead || worker !== nextWorker) {
              return;
            }
            recovering = true;
            busy = false;
            autoCpuSessionRef.current = true;
            worker = undefined;
            setFallbackReason(reason);
            setStatus({
              tone: 'loading',
              icon: '⏳',
              text: 'Đang tối ưu sang CPU (WASM SIMD)…',
            });
            await disposeAndTerminateWorker(nextWorker);
            if (dead) {
              return;
            }
            launchWorker('CPU', true, reason);
          };

          nextWorker.onmessage = (event: MessageEvent<WorkerResponse>) => {
            if (dead || worker !== nextWorker) {
              return;
            }
            const data = event.data;
            if (data.type === 'disposed') {
              return;
            }
            if (data.type === 'dropped') {
              busy = false;
              return;
            }
            if (data.type === 'request-cpu-fallback') {
              void respawnCpuWorker(data.reason);
              return;
            }
            if (data.type === 'error') {
              busy = false;
              if (pref !== 'CPU') {
                void respawnCpuWorker(data.errorName + ': ' + data.errorMessage);
                return;
              }
              failWithError('Lỗi Web Worker', {
                name: data.errorName,
                message: data.errorMessage,
              });
              return;
            }
            if (data.type === 'ready') {
              const autoFlag = Boolean(data.autoFallback || isAutoFallback || data.fallbackReason);
              onDetectorReady(
                formatDelegateLabel(data.delegate, autoFlag),
                fallbackInfo ?? data.fallbackReason,
              );
              return;
            }
            recordDetection(
              data.detectMs,
              pendingBitmapMs,
              data.capturedAtMs,
              data.landmarks,
              formatDelegateLabel(data.delegate, data.autoFallback || isAutoFallback),
              data.inputWidth,
              data.inputHeight,
            );
          };
          nextWorker.onerror = (event: ErrorEvent) => {
            if (dead || worker !== nextWorker) {
              return;
            }
            busy = false;
            if (pref !== 'CPU') {
              void respawnCpuWorker(event.message || 'Không khởi chạy được Web Worker');
              return;
            }
            failWithError('Lỗi Web Worker', {
              name: 'WorkerError',
              message: event.message || 'Không khởi chạy được Web Worker',
            });
          };
          nextWorker.postMessage({
            type: 'init',
            origin: location.origin,
            numHands: maxHands,
            delegatePreference: pref,
            autoFallback: isAutoFallback,
          });
        };

        launchWorker(initialPref, initialAutoFallback);
      } else {
        const created = await createLandmarker({
          origin: location.origin,
          isModule: false,
          numHands: maxHands,
          delegatePreference: initialPref,
        });
        if (dead) {
          created.model.close();
          return;
        }
        mainHandle = created;
        onDetectorReady(
          formatDelegateLabel(
            created.delegate,
            Boolean(created.fallbackReason) || initialAutoFallback,
          ),
          created.fallbackReason,
        );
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
    const handlePageHide = (): void => {
      stopImmediately('idle', '⏸', 'Đã tắt camera khi đóng trang');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      dead = true;
      cancelAnimationFrame(rafId);
      cancelVideoCallback();
      const oldWorker = worker;
      worker = undefined;
      void disposeAndTerminateWorker(oldWorker);
      mainHandle?.model.close();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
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
          onClick={() => {
            autoCpuSessionRef.current = false;
            setDelegatePref('AUTO');
          }}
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
          aria-pressed={delegatePref === 'GPU'}
          onClick={() => {
            autoCpuSessionRef.current = false;
            setDelegatePref('GPU');
          }}
        >
          <span aria-hidden="true">{delegatePref === 'GPU' ? '✓ ' : ''}</span>
          Ép GPU
        </button>
        <button
          type="button"
          aria-pressed={inputMaxSide === INPUT_SIZE_COMPACT_PX}
          onClick={() => setInputMaxSide(INPUT_SIZE_COMPACT_PX)}
        >
          <span aria-hidden="true">{inputMaxSide === INPUT_SIZE_COMPACT_PX ? '✓ ' : ''}</span>
          192px (Tối ưu)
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
          <span className="metric-label">Tạo bitmap/scale bitmapMs (hiện tại / p50 / p95)</span>
          <strong className="metric-value">
            {metrics.bitmapCurrentMs.toFixed(1)} / {metrics.bitmapP50Ms.toFixed(1)} /{' '}
            {metrics.bitmapP95Ms.toFixed(1)} ms
          </strong>
        </div>
        <div className="metric-card metric-wide">
          <span className="metric-label">Suy luận detectMs (hiện tại / p50 / p95)</span>
          <strong className="metric-value">
            {metrics.currentMs.toFixed(1)} / {metrics.p50Ms.toFixed(1)} / {metrics.p95Ms.toFixed(1)}{' '}
            ms
          </strong>
        </div>
        <div className="metric-card metric-wide">
          <span className="metric-label">Tổng vòng lặp (hiện tại / p50 / p95)</span>
          <strong className="metric-value">
            {metrics.loopCurrentMs.toFixed(1)} / {metrics.loopP50Ms.toFixed(1)} /{' '}
            {metrics.loopP95Ms.toFixed(1)} ms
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
