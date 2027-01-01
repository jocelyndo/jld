// © 2026 JLD. Bảo lưu mọi quyền.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CORNER_DRAG_ENTER_RADIUS,
  createGestureState,
  IDLE_CORNER_DELETE_HINT,
  POINT_DWELL_MS,
  step,
  type Command,
  type CornerDeleteHint,
  type DeleteCorner,
  type GestureMachineState,
  type HandFrame,
  type HoloGestureKind,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  computeScaledSize,
  DEFAULT_DELEGATE_PREFERENCE,
  DEFAULT_NUM_HANDS,
  extractErrorParts,
  formatDelegateLabel,
  HAND_CONNECTIONS,
  WORKER_INPUT_MAX_SIDE_PX,
  type DelegatePreference,
  type HandCountOption,
} from '../features/hand-input/landmarker';
import { Spike } from '../features/hand-input/Spike';
import type { WorkerPoint3D } from '../features/hand-input/worker';
import {
  createWorkerSupervisor,
  type WorkerSupervisor,
} from '../features/hand-input/worker-supervisor';
import {
  computePercentile,
  METRICS_WINDOW_SIZE,
  P50_QUANTILE,
  P95_QUANTILE,
  type JldPerfTelemetry,
} from '../features/metrics';
import { bindPointerInput } from '../features/pointer-input';
import {
  createHoloScene,
  DELETE_ANIM_DURATION_MS,
  STAGE_CAMERA_CONFIG,
  type DeletedShapeSnapshot,
  type HandSampleInput,
  type HoloSceneViewport,
  type SceneSnapshot,
  type ShapeKind,
} from '../features/viewport-3d';
import {
  COLOR_HAND_DELETE_ORANGE,
  COLOR_HAND_PINCH_PURPLE,
  COLOR_HAND_POINT_CYAN,
  COLOR_HAND_ZOOM_EMERALD,
  computeContainRect,
  resolveHand2DStyle,
  resolveLegendKey,
  type LegendColorKey,
} from '../features/viewport-3d/hand-layout';

declare global {
  interface Window {
    __JLD_PERF__?: JldPerfTelemetry;
  }
}

type AppTab = 'stage' | 'spike';
type ArVisualMode = 'off' | 'camera' | 'cutout';
type BannerTone = 'idle' | 'loading' | 'active' | 'error';

interface DeletePulse {
  readonly corner: DeleteCorner;
  readonly bornMs: number;
}

interface OverlayTelemetry {
  pointer: ScreenPoint | null;
  gestureKind: HoloGestureKind;
  activeTargetId: string | null;
  lockout: boolean;
  dwellProgress: number;
  dwellTargetId: string | null;
  dwellSinceMs: number | null;
  cornerDeleteHint: CornerDeleteHint;
  deletePulse: DeletePulse | null;
}

interface ZoomCapabilities extends MediaTrackCapabilities {
  readonly zoom?: { readonly min?: number; readonly max?: number };
}

interface ZoomConstraintSet extends MediaTrackConstraintSet {
  zoom?: number;
}

const CAMERA_IDEAL_WIDTH = 640;
const CAMERA_IDEAL_HEIGHT = 360;
const CAMERA_IDEAL_FPS = 30;
const HUD_REFRESH_MS = 500;
const UNDO_DELETE_TOAST_MS = 4000;
const CORNER_HUD_BOTTOM_CLEARANCE_PX = 58;
const ZOOM_IN_STEP = 1.18;
const ZOOM_OUT_STEP = 0.85;
const LINE_DASH_EMPTY: number[] = [];
const LINE_DASH_CARRY: number[] = [5, 4];
const LINE_DASH_CORNER_ARC: number[] = [9, 6];
const THUMB_TIP_IDX = 4;
const INDEX_TIP_IDX = 8;

const SHAPE_BUTTONS: readonly {
  readonly kind: ShapeKind;
  readonly icon: string;
  readonly label: string;
}[] = [
  { kind: 'pyramid', icon: '▲', label: 'Chóp' },
  { kind: 'cube', icon: '◼', label: 'Lập phương' },
  { kind: 'prism', icon: '△', label: 'Lăng trụ' },
  { kind: 'sphere', icon: '●', label: 'Cầu' },
  { kind: 'octahedron', icon: '◆', label: 'Bát diện' },
];

const COLOR_LEGEND: readonly {
  readonly key: Exclude<LegendColorKey, 'none'>;
  readonly dot: string;
  readonly icon: string;
  readonly label: string;
}[] = [
  { key: 'point', dot: COLOR_HAND_POINT_CYAN, icon: '🔵', label: '1 ngón: Giữ 0,6s chọn & dời' },
  { key: 'pinch', dot: COLOR_HAND_PINCH_PURPLE, icon: '🟣', label: '1 tay chụm: Xoay nhẹ' },
  { key: 'zoom', dot: COLOR_HAND_ZOOM_EMERALD, icon: '🟢', label: '2 tay chụm: Zoom' },
  { key: 'delete', dot: COLOR_HAND_DELETE_ORANGE, icon: '🟠', label: 'Gạt 2 góc dưới: Xóa' },
];

const DELEGATE_OPTIONS: readonly { readonly id: DelegatePreference; readonly label: string }[] = [
  { id: 'GPU', label: 'GPU (Mặc định)' },
  { id: 'CPU', label: 'CPU (WASM)' },
];

function createInitialPerf(): JldPerfTelemetry {
  return {
    arMode: 'off',
    delegate: 'unknown',
    numHands: DEFAULT_NUM_HANDS,
    inputWidth: 0,
    inputHeight: 0,
    videoWidth: 0,
    videoHeight: 0,
    pixelRatio: 1,
    fov: STAGE_CAMERA_CONFIG.fov,
    cameraZ: STAGE_CAMERA_CONFIG.cameraZ,
    cameraY: STAGE_CAMERA_CONFIG.cameraY,
    cameraFar: STAGE_CAMERA_CONFIG.far,
    renderFps: 0,
    overlayFps: 0,
    handHz: 0,
    detectMs: 0,
    detectP50Ms: 0,
    detectP95Ms: 0,
    loopMs: 0,
    reactRenderCount: 0,
    detectedHands: 0,
  };
}

function HoloStage({ dark }: { readonly dark: boolean }) {
  const stageRootRef = useRef<HTMLDivElement>(null);
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement>(null);
  const hudTextRef = useRef<HTMLSpanElement>(null);
  const legendItemRefs = useRef<Partial<Record<Exclude<LegendColorKey, 'none'>, HTMLSpanElement | null>>>({});
  const sceneRef = useRef<HoloSceneViewport | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scaleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const supportsResizeBitmapRef = useRef<boolean>(true);
  const undoTimerRef = useRef<number | null>(null);
  const lastLegendKeyRef = useRef<LegendColorKey>('none');
  const shapeCountRef = useRef<number>(2);
  const reactRenderCountRef = useRef<number>(0);
  const perfRef = useRef<JldPerfTelemetry>(createInitialPerf());
  const overlayRef = useRef<OverlayTelemetry>({
    pointer: null,
    gestureKind: 'idle',
    activeTargetId: null,
    lockout: false,
    dwellProgress: 0,
    dwellTargetId: null,
    dwellSinceMs: null,
    cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
    deletePulse: null,
  });

  reactRenderCountRef.current += 1;
  perfRef.current.reactRenderCount = reactRenderCountRef.current;

  const [arMode, setArMode] = useState<ArVisualMode>('off');
  const [numHands, setNumHands] = useState<HandCountOption>(DEFAULT_NUM_HANDS);
  const [delegatePref, setDelegatePref] = useState<DelegatePreference>(DEFAULT_DELEGATE_PREFERENCE);
  const [enableRotate, setEnableRotate] = useState<boolean>(true);
  const [vertexLabelsOn, setVertexLabelsOn] = useState<boolean>(true);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [cssFullscreen, setCssFullscreen] = useState<boolean>(false);
  const [undoSnapshot, setUndoSnapshot] = useState<DeletedShapeSnapshot | null>(null);
  const [banner, setBanner] = useState<{
    readonly tone: BannerTone;
    readonly icon: string;
    readonly text: string;
  }>({
    tone: 'idle',
    icon: '⏸',
    text: 'Chọn 📷 AR Camera hoặc ✨ AR Tách nền · Mặc định 1 tay GPU siêu mượt, gạt 2 góc dưới để xóa',
  });
  const [sceneSnapshot, setSceneSnapshot] = useState<SceneSnapshot>({
    shapes: [],
    activeId: null,
    hoveredId: null,
  });

  const enableRotateRef = useRef<boolean>(enableRotate);
  enableRotateRef.current = enableRotate;
  const arModeRef = useRef<ArVisualMode>(arMode);
  arModeRef.current = arMode;
  const numHandsRef = useRef<HandCountOption>(numHands);
  numHandsRef.current = numHands;
  const cameraActive = arMode !== 'off';
  const showCameraFeed = arMode === 'camera';

  // Đồng bộ object telemetry ra window.__JLD_PERF__ tại chỗ (Zero-GC).
  const publishPerf = useCallback((): void => {
    const perf = perfRef.current;
    perf.arMode = arModeRef.current;
    perf.numHands = numHandsRef.current;
    perf.reactRenderCount = reactRenderCountRef.current;
    window.__JLD_PERF__ = perf;
  }, []);

  const applyLegendHighlightDom = useCallback((nextKey: LegendColorKey): void => {
    if (nextKey === lastLegendKeyRef.current) {
      return;
    }
    lastLegendKeyRef.current = nextKey;
    for (const item of COLOR_LEGEND) {
      const el = legendItemRefs.current[item.key];
      if (!el) {
        continue;
      }
      const isActive = item.key === nextKey;
      el.classList.toggle('legend-pill-active', isActive);
      el.style.borderColor = isActive ? item.dot : '';
      el.style.boxShadow = isActive ? '0 0 0 1px ' + item.dot : '';
    }
  }, []);

  const clearOverlayCanvas = useCallback((): void => {
    const ov = overlayRef.current;
    ov.pointer = null;
    ov.gestureKind = 'idle';
    ov.activeTargetId = null;
    ov.lockout = false;
    ov.dwellProgress = 0;
    ov.dwellTargetId = null;
    ov.dwellSinceMs = null;
    ov.cornerDeleteHint = IDLE_CORNER_DELETE_HINT;
    ov.deletePulse = null;
    applyLegendHighlightDom('none');
    sceneRef.current?.setHandFrame(null);
    sceneRef.current?.setRotationSession(null);
    const canvas = hudCanvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [applyLegendHighlightDom]);

  const stopCameraTracks = useCallback((): void => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    clearOverlayCanvas();
  }, [clearOverlayCanvas]);

  const dispatchCommand = useCallback((cmd: Command): void => {
    sceneRef.current?.applyCommand(cmd);
    if (cmd.kind === 'delete') {
      overlayRef.current.deletePulse = {
        corner: cmd.corner,
        bornMs: performance.now(),
      };
    }
  }, []);

  useEffect(() => {
    const onFsChange = (): void => {
      setIsFullscreen(document.fullscreenElement !== null);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  const handleToggleFullscreen = async (): Promise<void> => {
    const target = stageRootRef.current;
    if (!target) {
      return;
    }
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch (err: unknown) {
        void err;
        setCssFullscreen(false);
      }
      return;
    }
    if (cssFullscreen) {
      setCssFullscreen(false);
      return;
    }
    if (typeof target.requestFullscreen === 'function') {
      try {
        await target.requestFullscreen();
        return;
      } catch (err: unknown) {
        void err;
      }
    }
    setCssFullscreen(true);
  };

  useEffect(() => {
    const host = viewportHostRef.current;
    if (!host) {
      return;
    }
    const holoScene = createHoloScene(
      host,
      dark ? 'dark' : 'light',
      (snap) => {
        shapeCountRef.current = snap.shapes.length;
        setSceneSnapshot(snap);
      },
      (deleted) => {
        if (undoTimerRef.current !== null) {
          window.clearTimeout(undoTimerRef.current);
        }
        setUndoSnapshot(deleted);
        undoTimerRef.current = window.setTimeout(() => {
          undoTimerRef.current = null;
          setUndoSnapshot(null);
        }, UNDO_DELETE_TOAST_MS);
      },
    );
    sceneRef.current = holoScene;
    const initSnap = holoScene.getSnapshot();
    shapeCountRef.current = initSnap.shapes.length;
    setSceneSnapshot(initSnap);
    publishPerf();

    const unbindPointer = bindPointerInput(host, {
      onCommand: (cmd) => holoScene.applyCommand(cmd),
      onPick: (x, y) => holoScene.pickAtClientPoint(x, y),
    });

    const idleHudTimer = window.setInterval(() => {
      if (arModeRef.current !== 'off') {
        return;
      }
      const m = holoScene.getMetrics();
      const perf = perfRef.current;
      perf.renderFps = m.fps;
      perf.overlayFps = m.overlayFps;
      perf.pixelRatio = m.pixelRatio;
      perf.fov = m.fov;
      perf.cameraZ = m.cameraZ;
      perf.cameraY = m.cameraY;
      perf.cameraFar = m.cameraFar;
      publishPerf();
      if (hudTextRef.current) {
        hudTextRef.current.textContent =
          '3D: ' + m.fps.toFixed(0) + ' FPS · ' + String(shapeCountRef.current) + ' hình';
      }
    }, HUD_REFRESH_MS);

    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      window.clearInterval(idleHudTimer);
      unbindPointer();
      holoScene.dispose();
      sceneRef.current = null;
    };
  }, [publishPerf]);

  useEffect(() => {
    sceneRef.current?.setTheme(dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const active = arMode !== 'off';
    sceneRef.current?.setArActive(active);
    sceneRef.current?.setStudioFloorVisible(arMode !== 'camera');
    publishPerf();
  }, [arMode, publishPerf]);

  useEffect(() => {
    sceneRef.current?.setVertexLabelsVisible(vertexLabelsOn);
  }, [vertexLabelsOn]);

  useEffect(() => {
    return () => {
      stopCameraTracks();
    };
  }, [stopCameraTracks]);

  // Pipeline duy nhất: 1 ES Module Worker (GPU mặc định, kích hoạt trực tiếp qua rVFC, 0 React re-render)
  useEffect(() => {
    if (!cameraActive) {
      sceneRef.current?.setFrameHook(null);
      stopCameraTracks();
      return;
    }

    let dead = false;
    let recovering = false;
    let vfcId: number | null = null;
    let lastVideoTime = -1;
    let lastProcessedTimestamp = -1;
    let detectCount = 0;
    let lastDetectMs = 0;
    let lastLoopMs = 0;
    let lastDelegate = 'unknown';
    let lastInputWidth = 0;
    let lastInputHeight = 0;
    let lastDetectedHands = 0;
    let lastHudTick = performance.now();
    let hudDirty = false;
    let hudCtx: CanvasRenderingContext2D | null = null;
    let hudCtxCanvas: HTMLCanvasElement | null = null;
    let hudWidth = Math.max(1, hudCanvasRef.current?.clientWidth ?? 1);
    let hudHeight = Math.max(1, hudCanvasRef.current?.clientHeight ?? 1);
    let supervisor: WorkerSupervisor | undefined;
    let gestureState: GestureMachineState = createGestureState('explore', true);
    const detectMsWindow: number[] = [];
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const hudResizeObserver = new ResizeObserver(() => {
      const canvas = hudCanvasRef.current;
      if (canvas) {
        hudWidth = Math.max(1, canvas.clientWidth);
        hudHeight = Math.max(1, canvas.clientHeight);
      }
    });
    if (hudCanvasRef.current) {
      hudResizeObserver.observe(hudCanvasRef.current);
    }

    const getHudCtx = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
      if (hudCtxCanvas !== canvas) {
        hudCtxCanvas = canvas;
        hudCtx = canvas.getContext('2d');
      }
      return hudCtx;
    };

    const alreadyLive =
      streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live') ?? false;
    if (alreadyLive) {
      clearOverlayCanvas();
      sceneRef.current?.applyCommand({ kind: 'release' });
    }
    setBanner({
      tone: 'loading',
      icon: '⏳',
      text: alreadyLive
        ? 'Đang khởi tạo lại Worker nhận diện tay…'
        : 'Đang mở camera 16:9 góc rộng & khởi tạo Worker GPU…',
    });

    const cancelVfc = (): void => {
      const video = videoRef.current;
      if (vfcId !== null && video && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(vfcId);
      }
      vfcId = null;
    };

    const ensureScaleCanvas = (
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
      return ctx ? { canvas, ctx } : null;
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
      const surface = ensureScaleCanvas(width, height);
      if (surface) {
        surface.ctx.imageSmoothingQuality = 'low';
        surface.ctx.drawImage(video, 0, 0, width, height);
        return createImageBitmap(surface.canvas);
      }
      return createImageBitmap(video);
    };

    const dispatchVideoFrame = (video: HTMLVideoElement): void => {
      if (
        dead ||
        recovering ||
        document.hidden ||
        !supervisor ||
        !supervisor.canAcceptFrame() ||
        video.paused ||
        video.ended ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }
      const captureToken = supervisor.beginFrameCapture();
      if (captureToken === null) {
        return;
      }
      const activeSupervisor = supervisor;
      const scaled = computeScaledSize(
        video.videoWidth,
        video.videoHeight,
        WORKER_INPUT_MAX_SIDE_PX,
      );
      const captureStartedAt = performance.now();
      createScaledBitmap(video, scaled.width, scaled.height)
        .then((frame) => {
          if (dead || activeSupervisor !== supervisor) {
            activeSupervisor.abortFrameCapture(captureToken);
            frame.close();
            return;
          }
          activeSupervisor.sendCapturedFrame(captureToken, frame, captureStartedAt);
        })
        .catch((err: unknown) => {
          activeSupervisor.abortFrameCapture(captureToken);
          if (!dead) {
            const parts = extractErrorParts(err);
            shutdownCamera(
              'error',
              '⚠️',
              'Lỗi khung hình (' + parts.name + ': ' + parts.message + ') · Chuyển chuột/cảm ứng',
            );
          }
        });
    };

    const scheduleVfc = (): void => {
      const video = videoRef.current;
      if (dead || !video || typeof video.requestVideoFrameCallback !== 'function') {
        return;
      }
      vfcId = video.requestVideoFrameCallback(() => {
        if (dead) {
          return;
        }
        dispatchVideoFrame(video);
        scheduleVfc();
      });
    };

    const processDetectedHands = (
      rawLandmarks: readonly (readonly WorkerPoint3D[])[],
      rawHandednesses: readonly ('Left' | 'Right')[],
      elapsedMs: number,
      loopMs: number,
      delegate: string,
      inputWidth: number,
      inputHeight: number,
      capturedAtMs: number,
    ): void => {
      detectCount += 1;
      lastDetectMs = elapsedMs;
      lastLoopMs = loopMs;
      lastDelegate = delegate;
      lastInputWidth = inputWidth;
      lastInputHeight = inputHeight;
      lastDetectedHands = rawLandmarks.length;
      detectMsWindow.push(elapsedMs);
      if (detectMsWindow.length > METRICS_WINDOW_SIZE) {
        detectMsWindow.shift();
      }

      const videoEl = videoRef.current;
      const stageW = hudWidth;
      const stageH = hudHeight;
      const contain = computeContainRect(
        videoEl?.videoWidth ?? CAMERA_IDEAL_WIDTH,
        videoEl?.videoHeight ?? CAMERA_IDEAL_HEIGHT,
        stageW,
        stageH,
      );

      const zScale = contain.drawWidth / stageW;
      const aspectRatio = stageW / stageH;
      const viewportHands = rawLandmarks.map((hand, idx) => {
        const rawHanded = rawHandednesses[idx] ?? 'Right';
        const handedness: 'Left' | 'Right' = rawHanded === 'Left' ? 'Right' : 'Left';
        return {
          handedness,
          landmarks: hand.map((pt) => ({
            x: (contain.offsetX + (1 - pt.x) * contain.drawWidth) / stageW,
            y: (contain.offsetY + pt.y * contain.drawHeight) / stageH,
            z: pt.z * zScale,
          })),
        };
      });

      const currentScene = sceneRef.current;
      const targets = currentScene?.getProjectedTargets() ?? [];
      const activeObjectId = currentScene?.getSnapshot().activeId ?? null;
      const safeStepMs =
        capturedAtMs > lastProcessedTimestamp ? capturedAtMs : lastProcessedTimestamp + 0.01;
      lastProcessedTimestamp = safeStepMs;

      const frame: HandFrame = {
        timestampMs: safeStepMs,
        hands: viewportHands,
        aspectRatio,
        targets,
        activeObjectId,
        enableRotate: enableRotateRef.current,
      };

      const out = step(gestureState, frame);
      gestureState = out.state;

      for (const cmd of out.commands) {
        dispatchCommand(cmd);
      }

      const gestureKind: HoloGestureKind = gestureState.internal?.gestureKind ?? 'idle';
      const activeTargetId = gestureState.activeTargetId ?? gestureState.internal?.targetId ?? null;
      currentScene?.setRotationSession(gestureKind === 'pinch_rotate' ? activeTargetId : null);

      const pointerFilter = gestureState.internal?.pointer ?? null;
      const pointerPt: ScreenPoint | null =
        viewportHands.length > 0 && pointerFilter
          ? { x: pointerFilter.x.x, y: pointerFilter.y.x }
          : null;

      const tracks = gestureState.internal?.tracks;
      const primaryKey = gestureState.internal?.primaryHandedness ?? null;
      const handSamples: HandSampleInput[] = viewportHands.map((h) => {
        const directPose = tracks?.[h.handedness]?.confirmed;
        const fallbackPose =
          viewportHands.length === 1 && primaryKey ? tracks?.[primaryKey]?.confirmed : undefined;
        const wrist = h.landmarks[0];
        const middleMcp = h.landmarks[9];
        const palmScale =
          wrist && middleMcp
            ? Math.max(
                0.04,
                Math.hypot(middleMcp.x - wrist.x, (middleMcp.y - wrist.y) / aspectRatio),
              )
            : 0.12;
        return {
          handedness: h.handedness,
          landmarks: h.landmarks,
          pose: directPose ?? fallbackPose ?? 'none',
          palmScale,
        };
      });

      const pinchLockout = gestureState.lockout ?? gestureState.internal?.lockout ?? false;
      currentScene?.setHandFrame(
        handSamples.length > 0
          ? {
              hands: handSamples,
              captureTimestampMs: capturedAtMs,
              isTwoHandZoom: gestureKind === 'two_hand_zoom',
              gestureKind,
              aspectRatio,
              lockout: pinchLockout,
            }
          : null,
        reducedMotion,
      );

      const primaryPose: PoseKind = handSamples[0]?.pose ?? 'none';
      const ov = overlayRef.current;
      ov.pointer = pointerPt;
      ov.gestureKind = gestureKind;
      ov.activeTargetId = activeTargetId;
      ov.lockout = pinchLockout;
      ov.dwellProgress = gestureState.dwellProgress ?? gestureState.internal?.dwellProgress ?? 0;
      ov.dwellTargetId = gestureState.dwellTargetId ?? gestureState.internal?.dwellTargetId ?? null;
      ov.dwellSinceMs = gestureState.internal?.dwellSinceMs ?? null;
      ov.cornerDeleteHint =
        gestureState.cornerDeleteHint ??
        gestureState.internal?.cornerDeleteHint ??
        IDLE_CORNER_DELETE_HINT;

      applyLegendHighlightDom(
        resolveLegendKey(gestureKind, primaryPose, enableRotateRef.current, pinchLockout),
      );
    };

    // Vẽ tay 2D kiểu 1-pass siêu nhẹ: DPR=1, 0 shadowBlur, 0 gradient, Zero-GC.
    const drawHoloOverlay = (nowMs: number): void => {
      const canvas = hudCanvasRef.current;
      if (!canvas) {
        return;
      }
      const stageW = hudWidth;
      const stageH = hudHeight;
      if (canvas.width !== stageW || canvas.height !== stageH) {
        canvas.width = stageW;
        canvas.height = stageH;
        hudDirty = true;
      }

      const ov = overlayRef.current;
      if (ov.deletePulse !== null && nowMs - ov.deletePulse.bornMs >= DELETE_ANIM_DURATION_MS) {
        ov.deletePulse = null;
      }

      const telemetry = sceneRef.current?.getHandTelemetry();
      const renderedHands = telemetry?.hands ?? [];
      const handCount = renderedHands.length;
      const showCornerArcs = ov.cornerDeleteHint.active || ov.deletePulse !== null;
      const primaryAnchor = telemetry?.primaryPointer ?? ov.pointer;
      const hasDwellRing =
        primaryAnchor !== null &&
        ov.dwellTargetId !== null &&
        (ov.gestureKind === 'dwell' || ov.dwellProgress > 0.02);

      if (handCount === 0 && !showCornerArcs && !hasDwellRing) {
        if (hudDirty) {
          const clearCtx = getHudCtx(canvas);
          if (clearCtx) {
            clearCtx.clearRect(0, 0, stageW, stageH);
          }
          hudDirty = false;
        }
        return;
      }

      const ctx = getHudCtx(canvas);
      if (!ctx) {
        return;
      }
      hudDirty = true;
      ctx.clearRect(0, 0, stageW, stageH);

      // 1. Vòng cung góc xóa Dưới-Trái / Dưới-Phải (chỉ hiện khi đang giữ/kéo hình, né thanh đáy 58px)
      if (showCornerArcs) {
        const minSide = Math.min(stageW, stageH);
        const arcRadius = Math.max(76, CORNER_DRAG_ENTER_RADIUS * minSide);
        const pulse = ov.deletePulse;
        const pulseFade =
          pulse !== null ? Math.max(0, 1 - (nowMs - pulse.bornMs) / DELETE_ANIM_DURATION_MS) : 0;
        const leftIntensity =
          pulse?.corner === 'bottom_left'
            ? Math.max(ov.cornerDeleteHint.leftIntensity, pulseFade)
            : ov.cornerDeleteHint.leftIntensity;
        const rightIntensity =
          pulse?.corner === 'bottom_right'
            ? Math.max(ov.cornerDeleteHint.rightIntensity, pulseFade)
            : ov.cornerDeleteHint.rightIntensity;
        const leftTargeted =
          ov.cornerDeleteHint.targetCorner === 'bottom_left' || pulse?.corner === 'bottom_left';
        const rightTargeted =
          ov.cornerDeleteHint.targetCorner === 'bottom_right' || pulse?.corner === 'bottom_right';
        const safeBottomY = Math.max(0, stageH - CORNER_HUD_BOTTOM_CLEARANCE_PX);

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, stageW, safeBottomY);
        ctx.clip();

        if (leftIntensity > 0.02) {
          ctx.beginPath();
          ctx.arc(0, stageH, arcRadius, -Math.PI / 2, 0);
          ctx.strokeStyle = leftTargeted ? COLOR_HAND_DELETE_ORANGE : 'rgba(249, 115, 22, 0.52)';
          ctx.lineWidth = leftTargeted ? 3.2 : 2.0;
          ctx.setLineDash(leftTargeted ? LINE_DASH_EMPTY : LINE_DASH_CORNER_ARC);
          ctx.stroke();
          ctx.setLineDash(LINE_DASH_EMPTY);
        }
        if (rightIntensity > 0.02) {
          ctx.beginPath();
          ctx.arc(stageW, stageH, arcRadius, -Math.PI, -Math.PI / 2);
          ctx.strokeStyle = rightTargeted ? COLOR_HAND_DELETE_ORANGE : 'rgba(249, 115, 22, 0.52)';
          ctx.lineWidth = rightTargeted ? 3.2 : 2.0;
          ctx.setLineDash(rightTargeted ? LINE_DASH_EMPTY : LINE_DASH_CORNER_ARC);
          ctx.stroke();
          ctx.setLineDash(LINE_DASH_EMPTY);
        }
        ctx.restore();
      }

      // 2. Khung xương tay 2D kiểu 1-pass (1 stroke xương + 1 fill khớp, vàng #FACC15 mặc định)
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const isTwoHandZoom = ov.gestureKind === 'two_hand_zoom';
      const cornerArmed = ov.cornerDeleteHint.targetCorner !== null;

      for (let hIdx = 0; hIdx < handCount; hIdx += 1) {
        const hand = renderedHands[hIdx];
        if (!hand) {
          continue;
        }
        const pts = hand.landmarks;
        const style = resolveHand2DStyle({
          pose: hand.pose,
          gestureKind: ov.gestureKind,
          isPrimaryHand: hand.isPrimary,
          isTwoHandZoom,
          enableRotate: enableRotateRef.current,
          lockout: ov.lockout,
          cornerDeleteArmed: cornerArmed,
        });

        ctx.beginPath();
        for (let cIdx = 0; cIdx < HAND_CONNECTIONS.length; cIdx += 1) {
          const pair = HAND_CONNECTIONS[cIdx];
          if (!pair) {
            continue;
          }
          const a = pts[pair[0]];
          const b = pts[pair[1]];
          if (!a || !b) {
            continue;
          }
          ctx.moveTo(a.x * stageW, a.y * stageH);
          ctx.lineTo(b.x * stageW, b.y * stageH);
        }
        ctx.strokeStyle = style.strokeHex;
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.beginPath();
        for (let j = 0; j < pts.length; j += 1) {
          const pt = pts[j];
          if (!pt) {
            continue;
          }
          const r = j === THUMB_TIP_IDX || j === INDEX_TIP_IDX ? 4.2 : 2.6;
          const px = pt.x * stageW;
          const py = pt.y * stageH;
          ctx.moveTo(px + r, py);
          ctx.arc(px, py, r, 0, Math.PI * 2);
        }
        ctx.fillStyle = style.jointFillHex;
        ctx.fill();
      }

      // 3. Dây nối kéo thả gọn nhẹ & vòng tiến trình dwell
      if (
        (ov.gestureKind === 'point_carry' || ov.gestureKind === 'corner_delete') &&
        primaryAnchor &&
        ov.activeTargetId
      ) {
        const activeCenter = sceneRef.current?.getActiveScreenCenter();
        if (activeCenter) {
          ctx.beginPath();
          ctx.moveTo(primaryAnchor.x * stageW, primaryAnchor.y * stageH);
          ctx.lineTo(activeCenter.x * stageW, activeCenter.y * stageH);
          ctx.strokeStyle = cornerArmed ? COLOR_HAND_DELETE_ORANGE : COLOR_HAND_POINT_CYAN;
          ctx.lineWidth = 1.6;
          ctx.setLineDash(LINE_DASH_CARRY);
          ctx.stroke();
          ctx.setLineDash(LINE_DASH_EMPTY);
        }
      }

      if (hasDwellRing && primaryAnchor) {
        const liveDwell =
          ov.dwellSinceMs !== null
            ? Math.min(1, Math.max(ov.dwellProgress, (nowMs - ov.dwellSinceMs) / POINT_DWELL_MS))
            : Math.min(1, Math.max(0, ov.dwellProgress));
        if (liveDwell > 0.02) {
          const ax = primaryAnchor.x * stageW;
          const ay = primaryAnchor.y * stageH;
          ctx.beginPath();
          ctx.arc(ax, ay, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * liveDwell);
          ctx.strokeStyle = COLOR_HAND_POINT_CYAN;
          ctx.lineWidth = 3;
          ctx.stroke();
        }
      }
    };

    const shutdownCamera = (tone: BannerTone, icon: string, text: string): void => {
      if (dead) {
        return;
      }
      dead = true;
      hudResizeObserver.disconnect();
      sceneRef.current?.setFrameHook(null);
      sceneRef.current?.setRotationSession(null);
      cancelVfc();
      const oldSupervisor = supervisor;
      supervisor = undefined;
      void oldSupervisor?.dispose();
      stopCameraTracks();
      setBanner({ tone, icon, text });
      setArMode('off');
    };

    // Cập nhật HUD & window.__JLD_PERF__ trực tiếp qua ref (≤ 2 Hz, 0 React re-render).
    const onBeforeHook = (now: number): void => {
      if (dead) {
        return;
      }
      const video = videoRef.current;
      if (video && typeof video.requestVideoFrameCallback !== 'function') {
        if (video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          dispatchVideoFrame(video);
        }
      }

      if (now - lastHudTick >= HUD_REFRESH_MS) {
        const elapsedSec = (now - lastHudTick) / 1000;
        const hz = elapsedSec > 0 ? detectCount / elapsedSec : 0;
        const m = sceneRef.current?.getMetrics();
        const perf = perfRef.current;
        perf.delegate = lastDelegate;
        perf.inputWidth = lastInputWidth;
        perf.inputHeight = lastInputHeight;
        perf.videoWidth = video?.videoWidth ?? 0;
        perf.videoHeight = video?.videoHeight ?? 0;
        perf.pixelRatio = m?.pixelRatio ?? 1;
        perf.fov = m?.fov ?? STAGE_CAMERA_CONFIG.fov;
        perf.cameraZ = m?.cameraZ ?? STAGE_CAMERA_CONFIG.cameraZ;
        perf.cameraY = m?.cameraY ?? STAGE_CAMERA_CONFIG.cameraY;
        perf.cameraFar = m?.cameraFar ?? STAGE_CAMERA_CONFIG.far;
        perf.renderFps = m?.fps ?? 0;
        perf.overlayFps = m?.overlayFps ?? 0;
        perf.handHz = hz;
        perf.detectMs = lastDetectMs;
        perf.detectP50Ms = computePercentile(detectMsWindow, P50_QUANTILE);
        perf.detectP95Ms = computePercentile(detectMsWindow, P95_QUANTILE);
        perf.loopMs = lastLoopMs;
        perf.detectedHands = lastDetectedHands;
        publishPerf();

        if (hudTextRef.current) {
          hudTextRef.current.textContent =
            '3D: ' +
            perf.renderFps.toFixed(0) +
            ' FPS · Tay: ' +
            hz.toFixed(0) +
            ' Hz (' +
            lastDetectMs.toFixed(1) +
            ' ms · ' +
            lastDelegate +
            ') · ' +
            String(shapeCountRef.current) +
            ' hình';
        }
        detectCount = 0;
        lastHudTick = now;
      }
    };

    const start = async (): Promise<void> => {
      if (!alreadyLive) {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
          const err = new Error('Trình duyệt không hỗ trợ camera hoặc chưa mở qua HTTPS');
          err.name = 'NotSupportedError';
          throw err;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: CAMERA_IDEAL_WIDTH },
            height: { ideal: CAMERA_IDEAL_HEIGHT },
            aspectRatio: { ideal: 16 / 9 },
            frameRate: { ideal: CAMERA_IDEAL_FPS, max: CAMERA_IDEAL_FPS },
          },
          audio: false,
        });
        if (dead) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        // Đặt zoom về mức rộng nhất nếu driver webcam hỗ trợ.
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() as ZoomCapabilities;
            const minZoom = caps.zoom?.min;
            if (minZoom !== undefined && Number.isFinite(minZoom)) {
              const advancedZoom: ZoomConstraintSet = { zoom: minZoom };
              await videoTrack.applyConstraints({ advanced: [advancedZoom] });
            }
          } catch (zoomErr: unknown) {
            void zoomErr;
          }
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

      const nextSupervisor = createWorkerSupervisor({
        origin: location.origin,
        numHands,
        initialPreference: delegatePref,
        spawnWorker: () =>
          new Worker(new URL('../features/hand-input/worker.ts', import.meta.url), {
            type: 'module',
          }),
        onRecovering: () => {
          if (dead) {
            return;
          }
          recovering = true;
          clearOverlayCanvas();
          sceneRef.current?.applyCommand({ kind: 'release' });
          setBanner({
            tone: 'loading',
            icon: '⏳',
            text: 'Lỗi WebGL/GPU · Đang chuyển dự phòng sang CPU (WASM)…',
          });
        },
        onReady: (info) => {
          if (dead) {
            return;
          }
          recovering = false;
          lastDelegate = formatDelegateLabel(info.delegate, info.autoFallback);
          perfRef.current.delegate = lastDelegate;
          publishPerf();
          setBanner({
            tone: 'active',
            icon: '●',
            text: info.isCpuRespawn
              ? 'Đang chạy dự phòng ' + lastDelegate + ' do lỗi GPU'
              : 'Worker ' +
                lastDelegate +
                ' (' +
                String(numHands) +
                ' tay · 256×144) · 🔵 Giữ 0,6s kéo 1:1 · 🟠 Gạt 2 góc dưới xóa',
          });
          lastHudTick = performance.now();
          if (vfcId === null) {
            scheduleVfc();
          }
          sceneRef.current?.setFrameHook(onBeforeHook, drawHoloOverlay);
        },
        onResult: (data) => {
          const loopMs = Math.max(data.detectMs, performance.now() - data.capturedAtMs);
          processDetectedHands(
            data.landmarks,
            data.handednesses,
            data.detectMs,
            loopMs,
            formatDelegateLabel(data.delegate, data.effectiveAutoFallback),
            data.inputWidth,
            data.inputHeight,
            data.capturedAtMs,
          );
        },
        onFatal: (err) => {
          shutdownCamera(
            'error',
            '⚠️',
            'Lỗi Web Worker (' + err.errorName + ': ' + err.errorMessage + ') · Chuyển chuột/cảm ứng',
          );
        },
      });
      supervisor = nextSupervisor;
      nextSupervisor.start();
    };

    start().catch((err: unknown) => {
      if (!dead) {
        const parts = extractErrorParts(err);
        shutdownCamera(
          'error',
          '⚠️',
          'Không mở được camera (' + parts.name + ': ' + parts.message + ') · Dùng chuột/cảm ứng',
        );
      }
    });

    const onVisibility = (): void => {
      if (document.hidden) {
        shutdownCamera('idle', '⏸', 'Đã tắt camera khi ẩn tab · Chuột/cảm ứng vẫn hoạt động');
      }
    };
    const onPageHide = (): void => {
      shutdownCamera('idle', '⏸', 'Đã tắt camera khi đóng trang');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      dead = true;
      hudResizeObserver.disconnect();
      sceneRef.current?.setFrameHook(null);
      sceneRef.current?.setRotationSession(null);
      sceneRef.current?.applyCommand({ kind: 'release' });
      clearOverlayCanvas();
      cancelVfc();
      const oldSupervisor = supervisor;
      supervisor = undefined;
      void oldSupervisor?.dispose();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [
    applyLegendHighlightDom,
    cameraActive,
    clearOverlayCanvas,
    delegatePref,
    dispatchCommand,
    numHands,
    publishPerf,
    stopCameraTracks,
  ]);

  const handleSelectArMode = (nextMode: ArVisualMode): void => {
    if (nextMode === 'off') {
      sceneRef.current?.setFrameHook(null);
      stopCameraTracks();
      setBanner({
        tone: 'idle',
        icon: '⏸',
        text: 'Đã tắt tay AR · Đang dùng chuột/cảm ứng dự phòng',
      });
    } else if (cameraActive) {
      setBanner({
        tone: 'active',
        icon: '●',
        text:
          nextMode === 'cutout'
            ? '✨ AR Tách nền · Tay 2D 1-pass vàng mặc định · Gạt 2 góc dưới để xóa'
            : '📷 AR Camera 16:9 góc rộng · Tay 2D 1-pass bám sát tay thật · Gạt 2 góc dưới để xóa',
      });
    }
    setArMode(nextMode);
  };

  const fullModeActive = isFullscreen || cssFullscreen;

  return (
    <div
      ref={stageRootRef}
      className={fullModeActive ? 'holo-root holo-fullscreen' : 'holo-root'}
      aria-label="Không gian 3D Holo-UI toàn màn hình"
    >
      <div className="stage-3d-immersive">
        <video
          ref={videoRef}
          muted
          playsInline
          className={showCameraFeed ? 'ar-video ar-video-visible' : 'ar-video'}
        />
        <div
          ref={viewportHostRef}
          className="three-host"
          aria-label="Không gian 3D đa vật thể (click chọn, kéo xoay, Shift+kéo di chuyển, cuộn zoom)"
        />
        <canvas ref={hudCanvasRef} className="hand-hud-canvas" aria-hidden="true" />

        <div className="floating-top-bar">
          <div className="stage-hud-chip" aria-label="Thông số hiệu năng">
            <span ref={hudTextRef}>3D: 0 FPS · {sceneSnapshot.shapes.length} hình</span>
          </div>

          <div className="floating-actions" role="group" aria-label="Chế độ AR">
            <button
              type="button"
              className="btn-glass"
              aria-pressed={arMode === 'camera'}
              onClick={() => handleSelectArMode('camera')}
            >
              <span aria-hidden="true">📷 </span>
              AR Camera
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={arMode === 'cutout'}
              onClick={() => handleSelectArMode('cutout')}
            >
              <span aria-hidden="true">✨ </span>
              AR Tách nền
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={arMode === 'off'}
              onClick={() => handleSelectArMode('off')}
            >
              <span aria-hidden="true">⏹ </span>
              Tắt tay
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={vertexLabelsOn}
              onClick={() => setVertexLabelsOn((prev) => !prev)}
            >
              <span aria-hidden="true">🏷️ </span>
              Nhãn đỉnh
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={fullModeActive}
              onClick={() => void handleToggleFullscreen()}
            >
              <span aria-hidden="true">{fullModeActive ? '✕ ' : '⛶ '}</span>
              {fullModeActive ? 'Thu gọn' : 'Toàn màn hình'}
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={drawerOpen}
              onClick={() => setDrawerOpen((prev) => !prev)}
            >
              <span aria-hidden="true">☰ </span>
              Cài đặt & Hình
            </button>
          </div>
        </div>

        {undoSnapshot !== null ? (
          <div className="undo-delete-wrap" role="status" aria-live="polite">
            <div className="undo-delete-toast">
              <span className="undo-delete-text">Đã xóa {undoSnapshot.label}</span>
              <button
                type="button"
                className="btn-glass undo-delete-btn"
                onClick={() => {
                  if (undoTimerRef.current !== null) {
                    window.clearTimeout(undoTimerRef.current);
                    undoTimerRef.current = null;
                  }
                  sceneRef.current?.restoreShape(undoSnapshot);
                  setUndoSnapshot(null);
                }}
              >
                <span aria-hidden="true">↶ </span>
                Hoàn tác
              </button>
            </div>
          </div>
        ) : null}

        <div
          className="color-legend-bar"
          role="status"
          aria-live="polite"
          aria-label="Bản đồ màu cử chỉ"
        >
          {COLOR_LEGEND.map((item) => (
            <span
              key={item.key}
              ref={(el) => {
                legendItemRefs.current[item.key] = el;
              }}
              className="legend-pill"
            >
              <span className="legend-dot" style={{ background: item.dot }} aria-hidden="true" />
              <span>
                {item.icon} {item.label}
              </span>
            </span>
          ))}
        </div>

        <div
          className="floating-bottom-dock"
          role="group"
          aria-label="Thanh thêm hình và điều khiển"
        >
          {SHAPE_BUTTONS.map((btn) => (
            <button
              key={btn.kind}
              type="button"
              className="btn-glass"
              onClick={() => sceneRef.current?.addShape(btn.kind)}
            >
              <span aria-hidden="true">+ {btn.icon} </span>
              {btn.label}
            </button>
          ))}
          <button
            type="button"
            className="btn-glass"
            onClick={() => dispatchCommand({ kind: 'zoom', factor: ZOOM_IN_STEP })}
          >
            <span aria-hidden="true">➕</span>
          </button>
          <button
            type="button"
            className="btn-glass"
            onClick={() => dispatchCommand({ kind: 'zoom', factor: ZOOM_OUT_STEP })}
          >
            <span aria-hidden="true">➖</span>
          </button>
          <button
            type="button"
            className="btn-glass btn-danger"
            disabled={sceneSnapshot.shapes.length === 0}
            onClick={() => sceneRef.current?.removeSelected()}
          >
            <span aria-hidden="true">🗑 </span>
            Xóa
          </button>
          <button
            type="button"
            className="btn-glass"
            onClick={() => sceneRef.current?.resetScene()}
          >
            <span aria-hidden="true">↺ </span>
            Xếp lại
          </button>
        </div>

        {drawerOpen ? (
          <aside className="floating-drawer" aria-label="Cài đặt nhận tay và danh sách hình">
            <div className="drawer-header">
              <strong>Cài đặt hiệu năng</strong>
              <button type="button" className="btn-glass" onClick={() => setDrawerOpen(false)}>
                ✕ Đóng
              </button>
            </div>
            <strong>Số tay nhận diện</strong>
            <div className="shape-chips" role="group" aria-label="Chọn số tay">
              <button
                type="button"
                className="shape-chip-btn"
                aria-pressed={numHands === 1}
                onClick={() => setNumHands(1)}
              >
                ✋ 1 tay (Mặc định)
              </button>
              <button
                type="button"
                className="shape-chip-btn"
                aria-pressed={numHands === 2}
                onClick={() => setNumHands(2)}
              >
                🙌 2 tay (Zoom)
              </button>
            </div>
            <button
              type="button"
              className="shape-chip-btn"
              aria-pressed={enableRotate}
              onClick={() => setEnableRotate((prev) => !prev)}
            >
              {enableRotate ? '✓ ' : ''}Xoay 1 tay (Chụm)
            </button>
            <hr className="drawer-divider" />
            <strong>Bộ xử lý nhận tay (Delegate)</strong>
            <div className="shape-chips" role="group" aria-label="Chọn bộ xử lý nhận tay">
              {DELEGATE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="shape-chip-btn"
                  aria-pressed={delegatePref === opt.id}
                  onClick={() => setDelegatePref(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <hr className="drawer-divider" />
            <strong>Hình trong cảnh ({sceneSnapshot.shapes.length})</strong>
            <div className="shape-chips" role="group" aria-label="Chọn hình đang thao tác">
              {sceneSnapshot.shapes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="shape-chip-btn"
                  aria-pressed={item.id === sceneSnapshot.activeId}
                  onClick={() => sceneRef.current?.selectShape(item.id)}
                >
                  <span aria-hidden="true">{item.id === sceneSnapshot.activeId ? '● ' : '○ '}</span>
                  {item.label}
                </button>
              ))}
            </div>
            <hr className="drawer-divider" />
            <p className="privacy-note">
              🔒 Video xử lý 100% cục bộ trên máy. Mặc định 1 tay · GPU · 256×144 và camera 16:9 góc
              rộng (FOV 58°, z = 9).
            </p>
          </aside>
        ) : null}
      </div>

      {!fullModeActive ? (
        <div
          className={'status-banner status-' + (banner.tone === 'active' ? 'ok' : banner.tone)}
          role="status"
          aria-live="polite"
        >
          <span className="status-icon" aria-hidden="true">
            {banner.icon}
          </span>
          <span className="status-text">{banner.text}</span>
        </div>
      ) : null}
    </div>
  );
}

export function App() {
  const [dark, setDark] = useState(
    () => !window.matchMedia('(prefers-color-scheme: light)').matches,
  );
  const [tab, setTab] = useState<AppTab>('stage');

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1 className="app-title">JLD · Không gian 3D Holo-UI</h1>
        <div className="header-actions" role="group" aria-label="Chuyển màn hình và giao diện">
          <button type="button" aria-pressed={tab === 'stage'} onClick={() => setTab('stage')}>
            <span aria-hidden="true">🧊 </span>
            Không gian 3D
          </button>
          <button type="button" aria-pressed={tab === 'spike'} onClick={() => setTab('spike')}>
            <span aria-hidden="true">📊 </span>
            Đo Mốc 0
          </button>
          <button type="button" aria-pressed={dark} onClick={() => setDark((prev) => !prev)}>
            <span aria-hidden="true">{dark ? '☀️ ' : '🌙 '}</span>
            {dark ? 'Sáng' : 'Tối'}
          </button>
        </div>
      </header>
      {tab === 'stage' ? <HoloStage dark={dark} /> : <Spike />}
    </main>
  );
}
