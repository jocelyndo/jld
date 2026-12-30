// © 2026 JLD. Bảo lưu mọi quyền.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BRAKE_HOLD_MS,
  CORNER_DRAG_ENTER_RADIUS,
  createGestureState,
  IDLE_CORNER_DELETE_HINT,
  POINT_DWELL_MS,
  step,
  type ActionLock,
  type Command,
  type CornerDeleteHint,
  type DeleteCorner,
  type GestureMachineState,
  type HandFrame,
  type HoloGestureKind,
  type InteractionMode,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  computeScaledSize,
  createGpuSlowGuardState,
  createLandmarker,
  decideMainRuntimeFailure,
  evaluateGpuSlowGuard,
  extractErrorParts,
  formatDelegateLabel,
  HAND_CONNECTIONS,
  hasHudMetricsChanged,
  WORKER_INPUT_WIDTH_PX,
  type DelegatePreference,
  type LandmarkerHandle,
} from '../features/hand-input/landmarker';
import { Spike } from '../features/hand-input/Spike';
import type { WorkerPoint3D } from '../features/hand-input/worker';
import {
  createWorkerSupervisor,
  type WorkerSupervisor,
} from '../features/hand-input/worker-supervisor';
import { bindPointerInput } from '../features/pointer-input';
import {
  createHoloScene,
  DELETE_ANIM_DURATION_MS,
  type DeletedShapeSnapshot,
  type HandSampleInput,
  type HoloSceneViewport,
  type SceneSnapshot,
  type ShapeKind,
} from '../features/viewport-3d';
import {
  COLOR_HAND_BRAKE_RED,
  COLOR_HAND_DELETE_ORANGE,
  COLOR_HAND_PINCH_PURPLE,
  COLOR_HAND_POINT_CYAN,
  COLOR_HAND_ZOOM_EMERALD,
  resolveHand2DStyle,
  resolveLegendKey,
  type LegendColorKey,
} from '../features/viewport-3d/hand-layout';

type AppTab = 'stage' | 'spike';
type ArVisualMode = 'off' | 'camera' | 'cutout';
type TrackerRuntime = 'main' | 'worker';
type BannerTone = 'idle' | 'loading' | 'active' | 'error';
type TactileCue = 'grab' | 'release' | 'flick' | 'brake' | 'delete';

interface RippleRing {
  readonly x: number;
  readonly y: number;
  readonly bornMs: number;
  readonly color: string;
}

interface DeletePulse {
  readonly corner: DeleteCorner;
  readonly bornMs: number;
}

interface OverlayTelemetry {
  pointer: ScreenPoint | null;
  gestureKind: HoloGestureKind;
  activeColorKey: LegendColorKey;
  activeTargetId: string | null;
  hoveredId: string | null;
  lockout: boolean;
  dwellProgress: number;
  dwellTargetId: string | null;
  dwellSinceMs: number | null;
  stillSinceMs: number | null;
  brakeLatched: boolean;
  cornerDeleteHint: CornerDeleteHint;
  deletePulse: DeletePulse | null;
  ripples: RippleRing[];
}

interface HudMetrics {
  readonly renderFps: number;
  readonly handHz: number;
  readonly detectMs: number;
  readonly loopMs: number;
  readonly delegate: string;
}

const CAMERA_IDEAL_WIDTH = 640;
const CAMERA_IDEAL_HEIGHT = 480;
const HUD_REFRESH_MS = 400;
const HUD_MAX_DPR = 1.5;
const VIEW_SNAP_BADGE_MS = 1200;
const UNDO_DELETE_TOAST_MS = 4000;
const RIPPLE_DURATION_MS = 340;
const HUD_SLOW_SPEED_THRESHOLD = 0.25;
const CORNER_HUD_BOTTOM_CLEARANCE_PX = 58;
const ZOOM_IN_STEP = 1.18;
const ZOOM_OUT_STEP = 0.85;
const RUNTIME_SWITCH_RELEASE_SPEED_RAD_S = 100;
const LINE_DASH_EMPTY: number[] = [];
const LINE_DASH_CARRY: number[] = [5, 4];
const LINE_DASH_FOCUS: number[] = [4, 5];
const LINE_DASH_CORNER_ARC: number[] = [9, 6];
const PALM_RING_INDICES: readonly number[] = [0, 5, 9, 13, 17];
const THUMB_TIP_IDX = 4;
const INDEX_TIP_IDX = 8;

// Bảng màu cử chỉ khớp tuyệt đối giữa khung xương tay 2D và thanh chú thích
const COLOR_POINT_CYAN = COLOR_HAND_POINT_CYAN;
const COLOR_PINCH_PURPLE = COLOR_HAND_PINCH_PURPLE;
const COLOR_ZOOM_EMERALD = COLOR_HAND_ZOOM_EMERALD;
const COLOR_BRAKE_RED = COLOR_HAND_BRAKE_RED;
const COLOR_DELETE_ORANGE = COLOR_HAND_DELETE_ORANGE;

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
  readonly key: LegendColorKey;
  readonly dot: string;
  readonly icon: string;
  readonly label: string;
}[] = [
  { key: 'point', dot: COLOR_POINT_CYAN, icon: '🔵', label: '1 ngón: Giữ 0,6s chọn & dời' },
  { key: 'pinch', dot: COLOR_PINCH_PURPLE, icon: '🟣', label: '1 tay chụm: Xoay 360°' },
  { key: 'zoom', dot: COLOR_ZOOM_EMERALD, icon: '🟢', label: '2 tay chụm: Zoom' },
  { key: 'brake', dot: COLOR_BRAKE_RED, icon: '🔴', label: '5 ngón: Phanh' },
  { key: 'delete', dot: COLOR_DELETE_ORANGE, icon: '🟠', label: 'Gạt 2 góc dưới: Xóa' },
];

const LOCK_OPTIONS: readonly { readonly id: ActionLock; readonly label: string }[] = [
  { id: 'auto', label: '✨ 4 màu tự động' },
  { id: 'move', label: '🔵 Chỉ Giữ & Dời' },
  { id: 'rotate', label: '🟣 Chỉ Xoay 360°' },
  { id: 'zoom', label: '🟢 Chỉ Zoom' },
];

const DELEGATE_OPTIONS: readonly { readonly id: DelegatePreference; readonly label: string }[] = [
  { id: 'AUTO', label: 'Tự động' },
  { id: 'CPU', label: 'CPU (WASM)' },
  { id: 'GPU', label: 'GPU' },
];

function computeCoverRect(
  videoWidth: number,
  videoHeight: number,
  stageWidth: number,
  stageHeight: number,
): {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly drawWidth: number;
  readonly drawHeight: number;
} {
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { offsetX: 0, offsetY: 0, drawWidth: stageWidth, drawHeight: stageHeight };
  }
  const scale = Math.max(stageWidth / videoWidth, stageHeight / videoHeight);
  const drawWidth = videoWidth * scale;
  const drawHeight = videoHeight * scale;
  return {
    offsetX: (stageWidth - drawWidth) / 2,
    offsetY: (stageHeight - drawHeight) / 2,
    drawWidth,
    drawHeight,
  };
}

function HoloStage({ dark }: { readonly dark: boolean }) {
  const stageRootRef = useRef<HTMLDivElement>(null);
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HoloSceneViewport | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scaleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const supportsResizeBitmapRef = useRef<boolean>(true);
  const autoCpuSessionRef = useRef<boolean>(false);
  const overlayRef = useRef<OverlayTelemetry>({
    pointer: null,
    gestureKind: 'idle',
    activeColorKey: 'none',
    activeTargetId: null,
    hoveredId: null,
    lockout: false,
    dwellProgress: 0,
    dwellTargetId: null,
    dwellSinceMs: null,
    stillSinceMs: null,
    brakeLatched: false,
    cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
    deletePulse: null,
    ripples: [],
  });
  const snapTimerRef = useRef<number | null>(null);
  const lastSnapKeyRef = useRef<string | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const darkRef = useRef(dark);
  darkRef.current = dark;

  const [arMode, setArMode] = useState<ArVisualMode>('off');
  const [runtime, setRuntime] = useState<TrackerRuntime>('worker');
  const [delegatePref, setDelegatePref] = useState<DelegatePreference>('AUTO');
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('direct');
  const [actionLock, setActionLock] = useState<ActionLock>('auto');
  const [snapBadge, setSnapBadge] = useState<string | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<DeletedShapeSnapshot | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [vertexLabelsOn, setVertexLabelsOn] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [activeLegend, setActiveLegend] = useState<LegendColorKey>('none');
  const [banner, setBanner] = useState<{
    readonly tone: BannerTone;
    readonly icon: string;
    readonly text: string;
  }>({
    tone: 'idle',
    icon: '⏸',
    text: 'Chọn 📷 AR Camera hoặc ✨ AR Tách nền · Mỗi cử chỉ có 1 màu tay cố định, không xung đột',
  });
  const [sceneSnapshot, setSceneSnapshot] = useState<SceneSnapshot>({
    shapes: [],
    activeId: null,
    hoveredId: null,
  });
  const [metrics, setMetrics] = useState<HudMetrics>({
    renderFps: 0,
    handHz: 0,
    detectMs: 0,
    loopMs: 0,
    delegate: '—',
  });

  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  const actionLockRef = useRef<ActionLock>(actionLock);
  actionLockRef.current = actionLock;
  const interactionModeRef = useRef<InteractionMode>(interactionMode);
  interactionModeRef.current = interactionMode;
  const lastLegendRef = useRef<LegendColorKey>('none');

  const cameraActive = arMode !== 'off';
  const showCameraFeed = arMode === 'camera';
  const cameraActiveRef = useRef(cameraActive);
  cameraActiveRef.current = cameraActive;

  const playTactileSound = useCallback((cue: TactileCue): void => {
    if (!soundOnRef.current || typeof AudioContext === 'undefined') {
      return;
    }
    try {
      let ctx = audioCtxRef.current;
      if (!ctx) {
        ctx = new AudioContext();
        audioCtxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';

      if (cue === 'grab') {
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.036);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      } else if (cue === 'flick') {
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.045);
        gain.gain.setValueAtTime(0.07, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      } else if (cue === 'brake') {
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.055);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      } else if (cue === 'delete') {
        osc.frequency.setValueAtTime(480, now);
        osc.frequency.exponentialRampToValueAtTime(130, now + 0.085);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      } else {
        osc.frequency.setValueAtTime(360, now);
        osc.frequency.exponentialRampToValueAtTime(250, now + 0.03);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      }

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.1);
    } catch (err: unknown) {
      void err;
    }
  }, []);

  const spawnRipple = useCallback((pt: ScreenPoint | null, color: string): void => {
    if (!pt) {
      return;
    }
    overlayRef.current.ripples.push({
      x: pt.x,
      y: pt.y,
      bornMs: performance.now(),
      color,
    });
  }, []);

  const clearOverlayCanvas = useCallback((): void => {
    overlayRef.current = {
      pointer: null,
      gestureKind: 'idle',
      activeColorKey: 'none',
      activeTargetId: null,
      hoveredId: null,
      lockout: false,
      dwellProgress: 0,
      dwellTargetId: null,
      dwellSinceMs: null,
      stillSinceMs: null,
      brakeLatched: false,
      cornerDeleteHint: IDLE_CORNER_DELETE_HINT,
      deletePulse: null,
      ripples: [],
    };
    sceneRef.current?.setHandFrame(null);
    sceneRef.current?.setPointerHint(null);
    sceneRef.current?.setRotationSession(null);
    const canvas = hudCanvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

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

  const dispatchCommand = useCallback(
    (cmd: Command): void => {
      sceneRef.current?.applyCommand(cmd);
      if (cmd.kind === 'grab') {
        playTactileSound('grab');
        spawnRipple(
          cmd.points[0] ?? null,
          cmd.points.length >= 2 ? COLOR_ZOOM_EMERALD : COLOR_POINT_CYAN,
        );
      } else if (cmd.kind === 'flick') {
        playTactileSound('flick');
      } else if (cmd.kind === 'delete') {
        playTactileSound('delete');
        overlayRef.current.deletePulse = {
          corner: cmd.corner,
          bornMs: performance.now(),
        };
        spawnRipple(
          { x: cmd.corner === 'bottom_left' ? 0.05 : 0.95, y: 0.88 },
          COLOR_DELETE_ORANGE,
        );
      } else if (cmd.kind === 'brake') {
        playTactileSound('brake');
        spawnRipple(overlayRef.current.pointer, COLOR_BRAKE_RED);
      } else if (cmd.kind === 'release') {
        playTactileSound('release');
      }
    },
    [playTactileSound, spawnRipple],
  );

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
        setSceneSnapshot(snap);
      },
      (snapEvent) => {
        if (!snapEvent) {
          if (lastSnapKeyRef.current !== null) {
            lastSnapKeyRef.current = null;
            if (snapTimerRef.current !== null) {
              window.clearTimeout(snapTimerRef.current);
              snapTimerRef.current = null;
            }
            setSnapBadge(null);
          }
          return;
        }
        const nextKey = snapEvent.shapeId + ':' + snapEvent.presetId;
        if (nextKey === lastSnapKeyRef.current) {
          return;
        }
        lastSnapKeyRef.current = nextKey;
        setSnapBadge(snapEvent.presetLabel);
        if (snapTimerRef.current !== null) {
          window.clearTimeout(snapTimerRef.current);
        }
        snapTimerRef.current = window.setTimeout(() => {
          snapTimerRef.current = null;
          setSnapBadge(null);
        }, VIEW_SNAP_BADGE_MS);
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
    setSceneSnapshot(holoScene.getSnapshot());

    const unbindPointer = bindPointerInput(host, {
      onCommand: (cmd) => holoScene.applyCommand(cmd),
      onPick: (x, y) => holoScene.pickAtClientPoint(x, y),
    });

    const fpsTimer = window.setInterval(() => {
      if (cameraActiveRef.current) {
        return;
      }
      const m = holoScene.getMetrics();
      setMetrics((prev) => {
        const next: HudMetrics = { ...prev, renderFps: m.fps };
        return hasHudMetricsChanged(prev, next) ? next : prev;
      });
    }, HUD_REFRESH_MS);

    return () => {
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
        snapTimerRef.current = null;
      }
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      window.clearInterval(fpsTimer);
      unbindPointer();
      holoScene.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.setTheme(dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    sceneRef.current?.setStudioFloorVisible(arMode !== 'camera');
    sceneRef.current?.setArCameraMode(arMode === 'camera');
  }, [arMode]);

  useEffect(() => {
    sceneRef.current?.setVertexLabelsVisible(vertexLabelsOn);
  }, [vertexLabelsOn]);

  useEffect(() => {
    return () => {
      stopCameraTracks();
      void audioCtxRef.current?.close();
    };
  }, [stopCameraTracks]);

  // Luồng nhận tay Real-Time chạy trong CÙNG 1 vòng rAF của Three.js (hỗ trợ ⚡ Siêu nhạy GPU & ⚙ Worker)
  useEffect(() => {
    if (!cameraActive) {
      sceneRef.current?.setFrameHook(null);
      stopCameraTracks();
      return;
    }

    let dead = false;
    let recovering = false;
    let vfcId: number | null = null;
    let videoFrameSeq = 0;
    let lastProcessedSeq = -1;
    let lastVideoTime = -1;
    let lastDetectTimestamp = -1;
    let lastProcessedTimestamp = -1;
    let detectCount = 0;
    let lastDetectMs = 0;
    let lastLoopMs = 0;
    let lastDelegate = 'Đang khởi tạo…';
    let lastHudTick = performance.now();
    let hudDirty = false;
    let hudCtx: CanvasRenderingContext2D | null = null;
    let hudCtxCanvas: HTMLCanvasElement | null = null;
    let hudWidth = Math.max(1, hudCanvasRef.current?.clientWidth ?? 1);
    let hudHeight = Math.max(1, hudCanvasRef.current?.clientHeight ?? 1);
    let supervisor: WorkerSupervisor | undefined;
    let mainHandle: LandmarkerHandle | undefined;
    let mainCpuFallbackUsed = false;
    const mainGpuGuard = createGpuSlowGuardState();
    let gestureState: GestureMachineState = createGestureState('explore', true);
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
      sceneRef.current?.applyCommand({
        kind: 'release',
        releaseSpeed: RUNTIME_SWITCH_RELEASE_SPEED_RAD_S,
      });
      lastLegendRef.current = 'none';
      setActiveLegend('none');
    }
    setBanner({
      tone: 'loading',
      icon: '⏳',
      text: alreadyLive
        ? 'Đang chuyển chế độ xử lý tay…'
        : 'Đang mở camera & khởi tạo nhận diện tay Real-Time…',
    });

    const cancelVfc = (): void => {
      const video = videoRef.current;
      if (vfcId !== null && video && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(vfcId);
      }
      vfcId = null;
    };

    const scheduleVfc = (): void => {
      const video = videoRef.current;
      if (dead || !video || typeof video.requestVideoFrameCallback !== 'function') {
        return;
      }
      vfcId = video.requestVideoFrameCallback(() => {
        videoFrameSeq += 1;
        scheduleVfc();
      });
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

    const processDetectedHands = (
      rawLandmarks: readonly (readonly WorkerPoint3D[])[],
      rawHandednesses: readonly ('Left' | 'Right')[],
      elapsedMs: number,
      loopMs: number,
      delegate: string,
      nowMs: number,
    ): void => {
      detectCount += 1;
      lastDetectMs = elapsedMs;
      lastLoopMs = loopMs;
      lastDelegate = delegate;

      const videoEl = videoRef.current;
      const stageW = hudWidth;
      const stageH = hudHeight;
      const cover = computeCoverRect(
        videoEl?.videoWidth ?? 640,
        videoEl?.videoHeight ?? 480,
        stageW,
        stageH,
      );

      const zScale = cover.drawWidth / stageW;
      const aspectRatio = stageW / stageH;
      const viewportHands = rawLandmarks.map((hand, idx) => {
        const rawHanded = rawHandednesses[idx] ?? 'Right';
        const handedness: 'Left' | 'Right' = rawHanded === 'Left' ? 'Right' : 'Left';
        return {
          handedness,
          landmarks: hand.map((pt) => {
            const mirroredX = 1 - pt.x;
            return {
              x: (cover.offsetX + mirroredX * cover.drawWidth) / stageW,
              y: (cover.offsetY + pt.y * cover.drawHeight) / stageH,
              z: pt.z * zScale,
            };
          }),
        };
      });

      const currentScene = sceneRef.current;
      const targets = currentScene?.getProjectedTargets() ?? [];
      const snapshot = currentScene?.getSnapshot();
      const activeObjectId = snapshot?.activeId ?? null;
      const lock = actionLockRef.current;

      const safeStepMs =
        nowMs > lastProcessedTimestamp ? nowMs : lastProcessedTimestamp + 0.01;
      lastProcessedTimestamp = safeStepMs;

      const frame: HandFrame = {
        timestampMs: safeStepMs,
        hands: viewportHands,
        aspectRatio,
        targets,
        activeObjectId,
        actionLock: lock,
        interactionMode: interactionModeRef.current,
      };

      const out = step(gestureState, frame);
      gestureState = out.state;

      for (const cmd of out.commands) {
        dispatchCommand(cmd);
      }

      const hoveredId = gestureState.internal?.hoveredId ?? null;
      const gestureKind: HoloGestureKind = gestureState.internal?.gestureKind ?? 'idle';
      const activeTargetId = gestureState.activeTargetId ?? gestureState.internal?.targetId ?? null;

      currentScene?.setRotationSession(gestureKind === 'pinch_rotate' ? activeTargetId : null);

      const pointerFilter = gestureState.internal?.pointer ?? null;
      const pointerPt: ScreenPoint | null =
        viewportHands.length > 0 && pointerFilter
          ? { x: pointerFilter.x.x, y: pointerFilter.y.x }
          : null;
      currentScene?.setPointerHint(pointerPt);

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
              captureTimestampMs: nowMs,
              isTwoHandZoom: gestureKind === 'two_hand_zoom',
              actionLock: lock,
              gestureKind,
              aspectRatio,
              lockout: pinchLockout,
            }
          : null,
      );

      const primaryPose: PoseKind = handSamples[0]?.pose ?? 'none';
      const brakeLatched = gestureState.internal?.brakeLatched ?? false;
      const cornerDeleteHint =
        gestureState.cornerDeleteHint ??
        gestureState.internal?.cornerDeleteHint ??
        IDLE_CORNER_DELETE_HINT;
      const legendKey = resolveLegendKey(
        gestureKind,
        primaryPose,
        lock,
        pinchLockout,
        brakeLatched,
      );
      const dwellProgress =
        gestureState.dwellProgress ?? gestureState.internal?.dwellProgress ?? 0;
      const dwellTargetId =
        gestureState.dwellTargetId ?? gestureState.internal?.dwellTargetId ?? null;

      const ov = overlayRef.current;
      ov.pointer = pointerPt;
      ov.gestureKind = gestureKind;
      ov.activeColorKey = legendKey;
      ov.activeTargetId = activeTargetId;
      ov.hoveredId = hoveredId;
      ov.lockout = pinchLockout;
      ov.dwellProgress = dwellProgress;
      ov.dwellTargetId = dwellTargetId;
      ov.dwellSinceMs = gestureState.internal?.dwellSinceMs ?? null;
      ov.stillSinceMs = gestureState.internal?.stillSinceMs ?? null;
      ov.brakeLatched = brakeLatched;
      ov.cornerDeleteHint = cornerDeleteHint;

      if (legendKey !== lastLegendRef.current) {
        lastLegendRef.current = legendKey;
        setActiveLegend(legendKey);
      }
    };

    const drawHoloOverlay = (nowMs: number): void => {
      const canvas = hudCanvasRef.current;
      if (!canvas) {
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, HUD_MAX_DPR);
      const stageW = hudWidth;
      const stageH = hudHeight;
      const targetW = Math.round(stageW * dpr);
      const targetH = Math.round(stageH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        hudDirty = true;
      }

      const ov = overlayRef.current;
      const {
        pointer,
        gestureKind,
        activeTargetId,
        hoveredId,
        lockout,
        dwellProgress,
        dwellTargetId,
        dwellSinceMs,
        stillSinceMs,
        brakeLatched,
        cornerDeleteHint,
        ripples,
      } = ov;

      if (ov.deletePulse !== null && nowMs - ov.deletePulse.bornMs >= DELETE_ANIM_DURATION_MS) {
        ov.deletePulse = null;
      }

      // Nén mảng ripples tại chỗ (Zero-GC trong rAF).
      if (ripples.length > 0) {
        let writeIdx = 0;
        for (let i = 0; i < ripples.length; i += 1) {
          const r = ripples[i];
          if (r && !reducedMotion && nowMs - r.bornMs < RIPPLE_DURATION_MS) {
            ripples[writeIdx] = r;
            writeIdx += 1;
          }
        }
        ripples.length = writeIdx;
      }

      const telemetry = sceneRef.current?.getHandTelemetry();
      const renderedHands = telemetry?.hands ?? [];
      const handCount = renderedHands.length;
      const pinchCenters = telemetry?.pinchCenters ?? [];
      const leftPinch = pinchCenters[0];
      const rightPinch = pinchCenters[1];
      const primaryAnchor = telemetry?.primaryPointer ?? pointer;

      const hasTwoHandLine =
        gestureKind === 'two_hand_zoom' && leftPinch !== undefined && rightPinch !== undefined;
      const hasCarryLine =
        (gestureKind === 'point_carry' || gestureKind === 'corner_delete') &&
        primaryAnchor !== null &&
        activeTargetId !== null;
      const hasFocusLine =
        interactionModeRef.current === 'focus' &&
        gestureKind === 'pinch_rotate' &&
        activeTargetId !== null &&
        handCount > 0;
      const isSlow = (telemetry?.primarySpeed ?? 0) <= HUD_SLOW_SPEED_THRESHOLD;
      const hasDwellRing =
        isSlow &&
        primaryAnchor !== null &&
        dwellTargetId !== null &&
        (gestureKind === 'dwell' || dwellProgress > 0.02);
      const hasBrakeCandidate =
        isSlow && primaryAnchor !== null && !hasDwellRing && telemetry?.primaryPose === 'open';
      const activeMoving = sceneRef.current?.getMetrics().activeMoving ?? false;
      const hasValidBrakeTarget = hoveredId !== null || activeMoving;
      const liveBrake =
        brakeLatched || gestureKind === 'brake'
          ? 1
          : hasBrakeCandidate && hasValidBrakeTarget && stillSinceMs !== null
            ? Math.min(1, Math.max(0, (nowMs - stillSinceMs) / BRAKE_HOLD_MS))
            : 0;
      const brakeActive = liveBrake > 0.05;
      const showCornerArcs = cornerDeleteHint.active || ov.deletePulse !== null;

      const needDraw =
        handCount > 0 ||
        showCornerArcs ||
        ripples.length > 0 ||
        hasTwoHandLine ||
        hasCarryLine ||
        hasFocusLine ||
        hasDwellRing ||
        brakeActive;

      if (!needDraw) {
        if (hudDirty) {
          const clearCtx = getHudCtx(canvas);
          if (clearCtx) {
            clearCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, stageW, stageH);

      const activeCenter = sceneRef.current?.getActiveScreenCenter() ?? null;

      // 1. Hai vòng cung năng lượng Sci-Fi ở góc Dưới-Trái / Dưới-Phải (chỉ hiện khi đang nắm/gạt hình; cắt né thanh đáy 58px).
      if (showCornerArcs) {
        const minSide = Math.min(stageW, stageH);
        const arcRadius = Math.max(76, CORNER_DRAG_ENTER_RADIUS * minSide);
        const pulse = ov.deletePulse;
        const pulseFade =
          pulse !== null ? Math.max(0, 1 - (nowMs - pulse.bornMs) / DELETE_ANIM_DURATION_MS) : 0;
        const leftIntensity =
          pulse?.corner === 'bottom_left'
            ? Math.max(cornerDeleteHint.leftIntensity, pulseFade)
            : cornerDeleteHint.leftIntensity;
        const rightIntensity =
          pulse?.corner === 'bottom_right'
            ? Math.max(cornerDeleteHint.rightIntensity, pulseFade)
            : cornerDeleteHint.rightIntensity;
        const leftTargeted =
          cornerDeleteHint.targetCorner === 'bottom_left' || pulse?.corner === 'bottom_left';
        const rightTargeted =
          cornerDeleteHint.targetCorner === 'bottom_right' || pulse?.corner === 'bottom_right';
        const safeBottomY = Math.max(0, stageH - CORNER_HUD_BOTTOM_CLEARANCE_PX);

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, stageW, safeBottomY);
        ctx.clip();

        const drawCornerArc = (
          cx: number,
          cy: number,
          startAngle: number,
          endAngle: number,
          intensity: number,
          targeted: boolean,
        ): void => {
          if (intensity <= 0.02) {
            return;
          }
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.arc(cx, cy, arcRadius, startAngle, endAngle);
          ctx.closePath();
          ctx.fillStyle = targeted
            ? 'rgba(255, 87, 34, 0.22)'
            : 'rgba(249, 115, 22, ' + (0.04 + intensity * 0.09).toFixed(3) + ')';
          ctx.fill();

          ctx.beginPath();
          ctx.arc(cx, cy, arcRadius, startAngle, endAngle);
          ctx.strokeStyle = targeted
            ? COLOR_DELETE_ORANGE
            : 'rgba(249, 115, 22, ' + (0.24 + intensity * 0.56).toFixed(3) + ')';
          ctx.lineWidth = targeted ? 3.4 : 2.0;
          ctx.setLineDash(targeted ? LINE_DASH_EMPTY : LINE_DASH_CORNER_ARC);
          ctx.stroke();
          ctx.setLineDash(LINE_DASH_EMPTY);

          ctx.beginPath();
          ctx.arc(cx, cy, arcRadius * 0.72, startAngle, endAngle);
          ctx.strokeStyle = targeted ? '#FDBA74' : 'rgba(251, 146, 60, 0.24)';
          ctx.lineWidth = targeted ? 2.0 : 1.2;
          ctx.stroke();
        };

        drawCornerArc(0, stageH, -Math.PI / 2, 0, leftIntensity, leftTargeted);
        drawCornerArc(stageW, stageH, -Math.PI, -Math.PI / 2, rightIntensity, rightTargeted);
        ctx.restore();

        if (cornerDeleteHint.targetCorner !== null && activeCenter !== null) {
          const tx = cornerDeleteHint.targetCorner === 'bottom_left' ? 28 : stageW - 28;
          const ty = Math.max(24, safeBottomY - 18);
          ctx.beginPath();
          ctx.moveTo(activeCenter.x * stageW, activeCenter.y * stageH);
          ctx.lineTo(tx, ty);
          ctx.strokeStyle = 'rgba(255, 87, 34, 0.72)';
          ctx.lineWidth = 2.0;
          ctx.setLineDash(LINE_DASH_CARRY);
          ctx.stroke();
          ctx.setLineDash(LINE_DASH_EMPTY);
        }
      }

      // 2. Vẽ khung xương bàn tay 2D sắc nét trên cả AR Tách nền & AR Camera (Zero-ShadowBlur, 1 nguồn tọa độ lọc).
      const themeMode = darkRef.current ? 'dark' : 'light';
      const isTwoHandZoom = gestureKind === 'two_hand_zoom';
      const cornerArmed = cornerDeleteHint.targetCorner !== null;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let hIdx = 0; hIdx < handCount; hIdx += 1) {
        const hand = renderedHands[hIdx];
        if (!hand) {
          continue;
        }
        const pts = hand.landmarks;
        const style = resolveHand2DStyle({
          pose: hand.pose,
          gestureKind,
          isPrimaryHand: hand.isPrimary,
          isTwoHandZoom,
          actionLock: actionLockRef.current,
          lockout,
          brakeActive,
          cornerDeleteArmed: cornerArmed,
          theme: themeMode,
        });

        // Đa giác lòng bàn tay mờ nhẹ
        ctx.beginPath();
        let palmStarted = false;
        for (let k = 0; k < PALM_RING_INDICES.length; k += 1) {
          const pt = pts[PALM_RING_INDICES[k] ?? 0];
          if (!pt) {
            continue;
          }
          const sx = pt.x * stageW;
          const sy = pt.y * stageH;
          if (!palmStarted) {
            ctx.moveTo(sx, sy);
            palmStarted = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        }
        if (palmStarted) {
          ctx.closePath();
          ctx.fillStyle = style.palmFillRgba;
          ctx.fill();
        }

        // Gộp 21 đoạn xương vào 1 path duy nhất với 3 pass (glow -> viền tương phản tối -> lõi sắc nét)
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
        ctx.strokeStyle = style.glowRgba;
        ctx.lineWidth = 7.2;
        ctx.stroke();

        ctx.strokeStyle = style.casingRgba;
        ctx.lineWidth = 4.6;
        ctx.stroke();

        ctx.strokeStyle = style.strokeHex;
        ctx.lineWidth = 2.4;
        ctx.stroke();

        // 21 khớp tay sắc nét
        for (let j = 0; j < pts.length; j += 1) {
          const pt = pts[j];
          if (!pt) {
            continue;
          }
          const isTip = j === THUMB_TIP_IDX || j === INDEX_TIP_IDX;
          const radius = isTip ? 4.2 : 2.6;
          const px = pt.x * stageW;
          const py = pt.y * stageH;
          ctx.beginPath();
          ctx.arc(px, py, radius + 1.1, 0, Math.PI * 2);
          ctx.fillStyle = style.casingRgba;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(px, py, radius, 0, Math.PI * 2);
          ctx.fillStyle = isTip ? style.jointFillHex : style.strokeHex;
          ctx.fill();
        }

        // Điểm chụm nổi rõ khi đang xoay / zoom
        if (hand.pinchCenter && style.active && (style.state === 'pinch' || style.state === 'zoom')) {
          const px = hand.pinchCenter.x * stageW;
          const py = hand.pinchCenter.y * stageH;
          ctx.beginPath();
          ctx.arc(px, py, 10, 0, Math.PI * 2);
          ctx.strokeStyle = style.strokeHex;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
      }

      for (let i = 0; i < ripples.length; i += 1) {
        const r = ripples[i];
        if (!r) {
          continue;
        }
        const t = (nowMs - r.bornMs) / RIPPLE_DURATION_MS;
        ctx.beginPath();
        ctx.arc(r.x * stageW, r.y * stageH, 14 + t * 38, 0, Math.PI * 2);
        ctx.strokeStyle = r.color;
        ctx.globalAlpha = 1 - t;
        ctx.lineWidth = 2.6 * (1 - t * 0.5);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      if (hasTwoHandLine && leftPinch && rightPinch) {
        const lx = leftPinch.x * stageW;
        const ly = leftPinch.y * stageH;
        const rx = rightPinch.x * stageW;
        const ry = rightPinch.y * stageH;
        const cx = (activeCenter?.x ?? 0.5) * stageW;
        const cy = (activeCenter?.y ?? 0.5) * stageH;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.quadraticCurveTo(cx, cy, rx, ry);
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.28)';
        ctx.lineWidth = 5;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.quadraticCurveTo(cx, cy, rx, ry);
        ctx.strokeStyle = COLOR_ZOOM_EMERALD;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (hasCarryLine && primaryAnchor && activeCenter) {
        ctx.beginPath();
        ctx.moveTo(primaryAnchor.x * stageW, primaryAnchor.y * stageH);
        ctx.lineTo(activeCenter.x * stageW, activeCenter.y * stageH);
        ctx.strokeStyle = cornerArmed ? 'rgba(255, 87, 34, 0.72)' : 'rgba(56, 189, 248, 0.65)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash(LINE_DASH_CARRY);
        ctx.stroke();
        ctx.setLineDash(LINE_DASH_EMPTY);
      } else if (hasFocusLine) {
        const focusCenter = sceneRef.current?.getScreenCenter(activeTargetId) ?? activeCenter;
        const handAnchor = leftPinch ?? primaryAnchor;
        if (focusCenter && handAnchor) {
          const hx = handAnchor.x * stageW;
          const hy = handAnchor.y * stageH;
          const tx = focusCenter.x * stageW;
          const ty = focusCenter.y * stageH;
          if (Math.hypot(tx - hx, ty - hy) > 8) {
            ctx.beginPath();
            ctx.moveTo(hx, hy);
            ctx.lineTo(tx, ty);
            ctx.strokeStyle = 'rgba(168, 85, 247, 0.24)';
            ctx.lineWidth = 1;
            ctx.setLineDash(LINE_DASH_FOCUS);
            ctx.stroke();
            ctx.setLineDash(LINE_DASH_EMPTY);
          }
        }
      }

      // Velocity-Gated HUD: chỉ hiện tiến trình dwell / phanh khi tay giữ chậm trên mục tiêu hợp lệ.
      if (isSlow && primaryAnchor) {
        const ax = primaryAnchor.x * stageW;
        const ay = primaryAnchor.y * stageH;

        if (hasDwellRing) {
          const liveDwell =
            dwellSinceMs !== null
              ? Math.min(1, Math.max(dwellProgress, (nowMs - dwellSinceMs) / POINT_DWELL_MS))
              : Math.min(1, Math.max(0, dwellProgress));
          if (liveDwell > 0.02) {
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.arc(ax, ay, 16, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
            ctx.lineWidth = 3;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(ax, ay, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * liveDwell);
            ctx.strokeStyle = COLOR_POINT_CYAN;
            ctx.lineWidth = 3;
            ctx.stroke();
          }
        } else if (brakeActive) {
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(ax, ay, 18, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(251, 113, 133, 0.22)';
          ctx.lineWidth = 3;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(ax, ay, 18, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * liveBrake);
          ctx.strokeStyle = COLOR_BRAKE_RED;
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
      mainHandle?.model.close();
      mainHandle = undefined;
      stopCameraTracks();
      setActiveLegend('none');
      lastLegendRef.current = 'none';
      setBanner({ tone, icon, text });
      setArMode('off');
    };

    const onCaptureTick = (now: number): void => {
      if (dead) {
        return;
      }

      if (now - lastHudTick >= HUD_REFRESH_MS) {
        const elapsedSec = (now - lastHudTick) / 1000;
        const hz = elapsedSec > 0 ? detectCount / elapsedSec : 0;
        const renderFps = sceneRef.current?.getMetrics().fps ?? 0;
        const nextMetrics: HudMetrics = {
          renderFps,
          handHz: hz,
          detectMs: lastDetectMs,
          loopMs: lastLoopMs,
          delegate: lastDelegate,
        };
        setMetrics((prev) => (hasHudMetricsChanged(prev, nextMetrics) ? nextMetrics : prev));
        detectCount = 0;
        lastHudTick = now;
      }

      const video = videoRef.current;
      const detectorReady =
        mainHandle !== undefined || (supervisor !== undefined && supervisor.canAcceptFrame());
      const canProcessVideo =
        !document.hidden &&
        !recovering &&
        detectorReady &&
        video !== null &&
        !video.paused &&
        !video.ended &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 &&
        video.videoHeight > 0;

      let hasNewVideoFrame = false;
      if (canProcessVideo && video) {
        if (typeof video.requestVideoFrameCallback === 'function') {
          if (videoFrameSeq !== lastProcessedSeq) {
            lastProcessedSeq = videoFrameSeq;
            hasNewVideoFrame = true;
          }
        } else if (video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          hasNewVideoFrame = true;
        }
      }

      if (hasNewVideoFrame && video) {
        const scaled = computeScaledSize(
          video.videoWidth,
          video.videoHeight,
          WORKER_INPUT_WIDTH_PX,
        );
        if (mainHandle) {
          const captureStartedAt = performance.now();
          const surface = ensureScaleCanvas(scaled.width, scaled.height);
          const source: HTMLCanvasElement | HTMLVideoElement = surface ? surface.canvas : video;
          if (surface) {
            surface.ctx.imageSmoothingQuality = 'low';
            surface.ctx.drawImage(video, 0, 0, scaled.width, scaled.height);
          }
          try {
            const safeTs = now > lastDetectTimestamp ? now : lastDetectTimestamp + 1;
            lastDetectTimestamp = safeTs;
            const t0 = performance.now();
            const detection = mainHandle.model.detectForVideo(source, safeTs);
            const ms = performance.now() - t0;
            const loopMs = Math.max(ms, performance.now() - captureStartedAt);
            const landmarks: readonly (readonly WorkerPoint3D[])[] = detection.landmarks.map(
              (hand) => hand.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z })),
            );
            const handednesses: readonly ('Left' | 'Right')[] = detection.landmarks.map((_, idx) => {
              const cat = detection.handednesses[idx]?.[0]?.categoryName;
              return cat === 'Left' ? 'Left' : 'Right';
            });
            processDetectedHands(
              landmarks,
              handednesses,
              ms,
              loopMs,
              formatDelegateLabel(
                mainHandle.delegate,
                Boolean(mainHandle.fallbackReason) ||
                  (delegatePref === 'AUTO' && autoCpuSessionRef.current),
              ),
              Math.min(now, captureStartedAt),
            );
            const decision = evaluateGpuSlowGuard(mainGpuGuard, {
              delegate: mainHandle.delegate,
              detectMs: ms,
              handCount: landmarks.length,
            });
            if (decision.shouldFallbackToCpu) {
              autoCpuSessionRef.current = true;
              recovering = true;
              mainHandle.model.close();
              mainHandle = undefined;
              clearOverlayCanvas();
              sceneRef.current?.applyCommand({
                kind: 'release',
                releaseSpeed: RUNTIME_SWITCH_RELEASE_SPEED_RAD_S,
              });
              setBanner({
                tone: 'loading',
                icon: '⏳',
                text: 'GPU luồng chính bị nghẽn · Đang chuyển sang Worker CPU (WASM SIMD)…',
              });
              setRuntime('worker');
              return;
            }
          } catch (err: unknown) {
            const failureAction = mainHandle
              ? decideMainRuntimeFailure({
                  currentDelegate: mainHandle.delegate,
                  alreadyRecoveredToCpu: mainCpuFallbackUsed,
                })
              : 'shutdown-camera';
            if (failureAction === 'fallback-to-cpu' && mainHandle) {
              mainCpuFallbackUsed = true;
              autoCpuSessionRef.current = true;
              recovering = true;
              const brokenHandle = mainHandle;
              mainHandle = undefined;
              try {
                brokenHandle.model.close();
              } catch {
                // Bỏ qua lỗi khi đóng model GPU đã hỏng để giữ luồng camera sống.
              }
              clearOverlayCanvas();
              sceneRef.current?.applyCommand({
                kind: 'release',
                releaseSpeed: RUNTIME_SWITCH_RELEASE_SPEED_RAD_S,
              });
              setBanner({
                tone: 'loading',
                icon: '⏳',
                text: 'Lỗi GPU luồng chính · Đang chuyển sang Worker CPU (WASM SIMD)…',
              });
              setRuntime('worker');
              return;
            }
            const parts = extractErrorParts(err);
            shutdownCamera(
              'error',
              '⚠️',
              'Lỗi nhận diện tay (' + parts.name + ': ' + parts.message + ') · Chuyển chuột/cảm ứng',
            );
            return;
          }
        } else if (supervisor) {
          const captureToken = supervisor.beginFrameCapture();
          if (captureToken !== null) {
            const activeSupervisor = supervisor;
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
                    'Lỗi khung hình (' +
                      parts.name +
                      ': ' +
                      parts.message +
                      ') · Chuyển chuột/cảm ứng',
                  );
                }
              });
          }
        }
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

      const activateLoop = (delegate: string, customBannerText?: string): void => {
        if (dead) {
          return;
        }
        recovering = false;
        lastDelegate = delegate;
        setMetrics((prev) => {
          const next: HudMetrics = { ...prev, delegate };
          return hasHudMetricsChanged(prev, next) ? next : prev;
        });
        const rtLabel = runtime === 'main' ? 'Siêu nhạy' : 'Worker 144 FPS';
        setBanner({
          tone: 'active',
          icon: '●',
          text:
            customBannerText ??
            rtLabel +
              ' (' +
              delegate +
              ') · 🔵 1 ngón: Giữ 0,6s chọn & dời · 🟣 1 tay chụm: Xoay 360° · 🟢 2 tay chụm: Zoom · 🔴 5 ngón: Phanh',
        });
        lastHudTick = performance.now();
        if (vfcId === null) {
          scheduleVfc();
        }
        sceneRef.current?.setFrameHook(onCaptureTick, drawHoloOverlay);
      };

      const initialAutoFallback = delegatePref !== 'CPU' && autoCpuSessionRef.current;
      const initialPref: DelegatePreference = initialAutoFallback ? 'CPU' : delegatePref;

      if (runtime === 'main') {
        const created = await createLandmarker({
          origin: location.origin,
          isModule: false,
          numHands: 2,
          delegatePreference: initialPref,
        });
        if (dead) {
          created.model.close();
          return;
        }
        mainHandle = created;
        mainCpuFallbackUsed = initialAutoFallback || created.delegate === 'CPU';
        activateLoop(
          formatDelegateLabel(
            created.delegate,
            Boolean(created.fallbackReason) || initialAutoFallback,
          ),
        );
      } else {
        const nextSupervisor = createWorkerSupervisor({
          origin: location.origin,
          numHands: 2,
          initialPreference: initialPref,
          initialAutoFallback,
          spawnWorker: () =>
            new Worker(new URL('../features/hand-input/worker.ts', import.meta.url), {
              type: 'module',
            }),
          onRecovering: () => {
            if (dead) {
              return;
            }
            recovering = true;
            autoCpuSessionRef.current = true;
            clearOverlayCanvas();
            sceneRef.current?.applyCommand({
              kind: 'release',
              releaseSpeed: RUNTIME_SWITCH_RELEASE_SPEED_RAD_S,
            });
            lastLegendRef.current = 'none';
            setActiveLegend('none');
            setBanner({
              tone: 'loading',
              icon: '⏳',
              text: 'Đang tối ưu sang CPU (WASM SIMD)…',
            });
          },
          onReady: (info) => {
            const label = formatDelegateLabel(info.delegate, info.autoFallback);
            activateLoop(
              label,
              info.isCpuRespawn
                ? 'Đã tự động chuyển sang ' + label + ' (WASM SIMD) để tránh nghẽn GPU'
                : undefined,
            );
          },
          onResult: (data) => {
            const loopMs = Math.max(data.detectMs, performance.now() - data.capturedAtMs);
            processDetectedHands(
              data.landmarks,
              data.handednesses,
              data.detectMs,
              loopMs,
              formatDelegateLabel(data.delegate, data.effectiveAutoFallback),
              data.capturedAtMs,
            );
          },
          onFatal: (err) => {
            shutdownCamera(
              'error',
              '⚠️',
              'Lỗi Web Worker (' +
                err.errorName +
                ': ' +
                err.errorMessage +
                ') · Chuyển chuột/cảm ứng',
            );
          },
        });
        supervisor = nextSupervisor;
        nextSupervisor.start();
      }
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
      sceneRef.current?.applyCommand({
        kind: 'release',
        releaseSpeed: RUNTIME_SWITCH_RELEASE_SPEED_RAD_S,
      });
      clearOverlayCanvas();
      cancelVfc();
      const oldSupervisor = supervisor;
      supervisor = undefined;
      void oldSupervisor?.dispose();
      mainHandle?.model.close();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [cameraActive, clearOverlayCanvas, delegatePref, dispatchCommand, runtime, stopCameraTracks]);

  const handleSelectArMode = (nextMode: ArVisualMode): void => {
    if (nextMode === 'off') {
      sceneRef.current?.setFrameHook(null);
      stopCameraTracks();
      setActiveLegend('none');
      lastLegendRef.current = 'none';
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
            ? '✨ AR Tách nền · Khung tay 2D vàng mặc định & đổi màu theo cử chỉ · Gạt 2 góc dưới để xóa'
            : '📷 AR Camera · Khung tay 2D sắc nét bám tay thật trên nền camera · Gạt 2 góc dưới để xóa',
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
          aria-label="Không gian 3D đa vật thể (click chọn, kéo xoay, chuột phải hoặc Shift+kéo di chuyển, cuộn zoom)"
        />
        <canvas ref={hudCanvasRef} className="hand-hud-canvas" aria-hidden="true" />

        {/* Thanh nổi phía trên: Thông số + 3 chế độ AR + Siêu nhạy/Worker + Toàn màn hình */}
        <div className="floating-top-bar">
          <div className="stage-hud-chip" aria-label="Thông số hiệu năng">
            <span>3D: {metrics.renderFps.toFixed(0)} FPS</span>
            {cameraActive ? (
              <span>
                · Tay: {metrics.handHz.toFixed(0)} Hz ({metrics.detectMs.toFixed(1)} ms ·{' '}
                {metrics.delegate})
              </span>
            ) : null}
            <span>· {sceneSnapshot.shapes.length} hình</span>
          </div>

          <div className="floating-actions" role="group" aria-label="Chế độ AR và tốc độ xử lý">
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
              aria-pressed={runtime === 'main'}
              onClick={() => setRuntime((prev) => (prev === 'main' ? 'worker' : 'main'))}
            >
              <span aria-hidden="true">{runtime === 'main' ? '⚡ ' : '⚙ '}</span>
              {runtime === 'main' ? 'Siêu nhạy' : 'Worker 144'}
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={interactionMode === 'focus'}
              onClick={() =>
                setInteractionMode((prev) => (prev === 'direct' ? 'focus' : 'direct'))
              }
              title={
                interactionMode === 'direct'
                  ? 'Chạm trực tiếp: Tay ở nền trống không xoay nhầm hình cũ'
                  : 'Xoay rảnh tay: Đặt tay ở nền trống và chụm để xoay khối tâm điểm'
              }
            >
              <span aria-hidden="true">{interactionMode === 'direct' ? '👆 ' : '🎯 '}</span>
              {interactionMode === 'direct' ? 'Chạm trực tiếp' : 'Xoay rảnh tay'}
            </button>
            <button
              type="button"
              className="btn-glass"
              aria-pressed={soundOn}
              onClick={() => setSoundOn((prev) => !prev)}
            >
              <span aria-hidden="true">{soundOn ? '🔊 ' : '🔇 '}</span>
              {soundOn ? 'Tiếng' : 'Im'}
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
              Khóa & Hình
            </button>
          </div>
        </div>

        {/* Nhãn góc nhìn chuẩn SGK vừa hút (±6°, tự ẩn sau ~1,2s) */}
        {snapBadge !== null ? (
          <div className="view-snap-pill" role="status" aria-live="polite">
            <span aria-hidden="true">🧲 </span>
            <span>{snapBadge}</span>
          </div>
        ) : null}

        {/* Thanh Undo nhỏ trong 4 giây khi vừa gạt xóa hình (né thanh đáy & không chắn chuột) */}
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
                  playTactileSound('grab');
                }}
              >
                <span aria-hidden="true">↶ </span>
                Hoàn tác
              </button>
            </div>
          </div>
        ) : null}

        {/* Thanh màu cử chỉ trực tiếp: sáng đèn đúng màu cử chỉ đang hoạt động */}
        <div
          className="color-legend-bar"
          role="status"
          aria-live="polite"
          aria-label="Bản đồ màu cử chỉ"
        >
          {COLOR_LEGEND.map((item) => {
            const isActive = activeLegend === item.key;
            return (
              <span
                key={item.key}
                className={isActive ? 'legend-pill legend-pill-active' : 'legend-pill'}
                style={
                  isActive
                    ? { borderColor: item.dot, boxShadow: '0 0 0 1px ' + item.dot }
                    : undefined
                }
              >
                <span className="legend-dot" style={{ background: item.dot }} aria-hidden="true" />
                <span>
                  {item.icon} {item.label}
                </span>
              </span>
            );
          })}
        </div>

        {/* Thanh nổi phía dưới: Thêm hình nhanh + Phanh / Zoom / Xóa / Reset */}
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
            onClick={() => dispatchCommand({ kind: 'brake' })}
          >
            <span aria-hidden="true">🛑 </span>
            Phanh
          </button>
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

        {/* Ngăn kéo phải: Khóa riêng 1 thao tác (0% nhầm) + Danh sách hình */}
        {drawerOpen ? (
          <aside className="floating-drawer" aria-label="Khóa cử chỉ và danh sách hình">
            <div className="drawer-header">
              <strong>Khóa 1 thao tác (tùy chọn)</strong>
              <button type="button" className="btn-glass" onClick={() => setDrawerOpen(false)}>
                ✕ Đóng
              </button>
            </div>
            <div className="shape-chips" role="group" aria-label="Khóa chế độ tay">
              {LOCK_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="shape-chip-btn"
                  aria-pressed={actionLock === opt.id}
                  onClick={() => setActionLock(opt.id)}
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
            <strong>Bộ xử lý nhận tay (Delegate)</strong>
            <div className="shape-chips" role="group" aria-label="Chọn bộ xử lý nhận tay">
              {DELEGATE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="shape-chip-btn"
                  aria-pressed={delegatePref === opt.id}
                  onClick={() => {
                    if (opt.id !== 'CPU') {
                      autoCpuSessionRef.current = false;
                    }
                    setDelegatePref(opt.id);
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <hr className="drawer-divider" />
            <p className="privacy-note">
              🔒 Video xử lý 100% cục bộ trên máy. Mặc định ⚙ Worker 144 giữ 3D mượt; cần phản
              hồi tay tức thì hơn có thể bấm ⚡ Siêu nhạy. Chuột luôn dùng song song bình thường.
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
