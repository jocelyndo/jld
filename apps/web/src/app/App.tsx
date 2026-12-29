// © 2026 JLD. Bảo lưu mọi quyền.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createGestureState,
  step,
  type ActionLock,
  type Command,
  type GestureMachineState,
  type HandFrame,
  type HoloGestureKind,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  computeScaledSize,
  createLandmarker,
  extractErrorParts,
  HAND_CONNECTIONS,
  INPUT_SIZE_FAST_PX,
  type LandmarkerHandle,
} from '../features/hand-input/landmarker';
import { Spike } from '../features/hand-input/Spike';
import type { WorkerPoint3D, WorkerResponse } from '../features/hand-input/worker';
import { bindPointerInput } from '../features/pointer-input';
import {
  createHoloScene,
  type HoloSceneViewport,
  type SceneSnapshot,
  type ShapeKind,
} from '../features/viewport-3d';

type AppTab = 'stage' | 'spike';
type ArVisualMode = 'off' | 'camera' | 'cutout';
type TrackerRuntime = 'main' | 'worker';
type BannerTone = 'idle' | 'loading' | 'active' | 'error';
type TactileCue = 'grab' | 'release' | 'flick' | 'brake';
type LegendColorKey = 'point' | 'pinch' | 'zoom' | 'brake' | 'none';

interface DrawnHand {
  readonly landmarks: readonly WorkerPoint3D[];
  readonly pose: PoseKind;
}

interface HandMotionBuffer {
  prev: readonly DrawnHand[];
  curr: readonly DrawnHand[];
  prevMs: number;
  currMs: number;
}

interface RippleRing {
  readonly x: number;
  readonly y: number;
  readonly bornMs: number;
  readonly color: string;
}

interface OverlayTelemetry {
  motion: HandMotionBuffer;
  pointer: ScreenPoint | null;
  gestureKind: HoloGestureKind;
  activeColorKey: LegendColorKey;
  hoveredLabel: string | null;
  dwellProgress: number;
  dwellTargetId: string | null;
  ripples: RippleRing[];
}

interface HudMetrics {
  readonly renderFps: number;
  readonly handHz: number;
  readonly detectMs: number;
  readonly delegate: string;
}

const CAMERA_IDEAL_WIDTH = 640;
const CAMERA_IDEAL_HEIGHT = 480;
const HUD_REFRESH_MS = 400;
const RIPPLE_DURATION_MS = 340;
const MAX_LEAD_SEC = 0.012;
const LEAD_GAIN = 0.45;
const MIN_LEAD_DELTA = 0.004;
const ZOOM_IN_STEP = 1.18;
const ZOOM_OUT_STEP = 0.85;

const PALM_RING_INDICES: readonly number[] = [0, 5, 9, 13, 17];
const THUMB_TIP_IDX = 4;
const INDEX_TIP_IDX = 8;

// Bảng 4 màu cố định khớp tuyệt đối giữa bàn tay Holo và thanh chú thích trên màn hình
const COLOR_POINT_CYAN = '#38BDF8';
const COLOR_PINCH_PURPLE = '#A855F7';
const COLOR_ZOOM_EMERALD = '#34D399';
const COLOR_BRAKE_RED = '#FB7185';
const COLOR_NEUTRAL = '#94A3B8';
const COLOR_HALO = 'rgba(14, 19, 32, 0.78)';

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
];

const LOCK_OPTIONS: readonly { readonly id: ActionLock; readonly label: string }[] = [
  { id: 'auto', label: '✨ 4 màu tự động' },
  { id: 'move', label: '🔵 Chỉ Giữ & Dời' },
  { id: 'rotate', label: '🟣 Chỉ Xoay 360°' },
  { id: 'zoom', label: '🟢 Chỉ Zoom' },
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

function resolveHandColor(pose: PoseKind, isTwoHandZoom: boolean, actionLock: ActionLock): string {
  if (isTwoHandZoom) {
    return COLOR_ZOOM_EMERALD;
  }
  if (pose === 'point') {
    return COLOR_POINT_CYAN;
  }
  if (pose === 'pinch') {
    return actionLock === 'auto' || actionLock === 'rotate' ? COLOR_PINCH_PURPLE : COLOR_NEUTRAL;
  }
  if (pose === 'open') {
    return COLOR_BRAKE_RED;
  }
  return COLOR_NEUTRAL;
}

function resolveLegendKey(
  gestureKind: HoloGestureKind,
  primaryPose: PoseKind,
  actionLock: ActionLock,
): LegendColorKey {
  if (gestureKind === 'two_hand_zoom') {
    return 'zoom';
  }
  if (
    gestureKind === 'hover' ||
    gestureKind === 'dwell' ||
    gestureKind === 'point_carry' ||
    gestureKind === 'flick'
  ) {
    return 'point';
  }
  if (gestureKind === 'pinch_rotate') {
    return 'pinch';
  }
  if (gestureKind === 'brake' || primaryPose === 'open') {
    return 'brake';
  }
  if (primaryPose === 'point') {
    return 'point';
  }
  if (primaryPose === 'pinch') {
    return actionLock === 'auto' || actionLock === 'rotate' ? 'pinch' : 'none';
  }
  return 'none';
}

function extrapolateHands(
  motion: HandMotionBuffer,
  nowMs: number,
  reducedMotion: boolean,
): readonly DrawnHand[] {
  const { prev, curr, prevMs, currMs } = motion;
  if (
    reducedMotion ||
    curr.length === 0 ||
    prev.length !== curr.length ||
    currMs <= prevMs ||
    nowMs <= currMs
  ) {
    return curr;
  }
  const dt = (currMs - prevMs) / 1000;
  if (dt <= 0.005 || dt > 0.2) {
    return curr;
  }
  const lead = Math.min(MAX_LEAD_SEC, (nowMs - currMs) / 1000) * LEAD_GAIN;
  if (lead <= 0) {
    return curr;
  }
  const factor = lead / dt;
  return curr.map((hand, hIdx) => {
    const oldHand = prev[hIdx];
    if (!oldHand || oldHand.landmarks.length !== hand.landmarks.length) {
      return hand;
    }
    return {
      pose: hand.pose,
      landmarks: hand.landmarks.map((pt, pIdx) => {
        const oldPt = oldHand.landmarks[pIdx];
        if (!oldPt) {
          return pt;
        }
        const dx = pt.x - oldPt.x;
        const dy = pt.y - oldPt.y;
        if (Math.hypot(dx, dy) < MIN_LEAD_DELTA) {
          return pt;
        }
        return { x: pt.x + dx * factor, y: pt.y + dy * factor, z: pt.z };
      }),
    };
  });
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
  const isRequestingCameraRef = useRef<boolean>(false);
  const overlayRef = useRef<OverlayTelemetry>({
    motion: { prev: [], curr: [], prevMs: 0, currMs: 0 },
    pointer: null,
    gestureKind: 'idle',
    activeColorKey: 'none',
    hoveredLabel: null,
    dwellProgress: 0,
    dwellTargetId: null,
    ripples: [],
  });

  const [arMode, setArMode] = useState<ArVisualMode>('off');
  const [runtime, setRuntime] = useState<TrackerRuntime>('worker');
  const [actionLock, setActionLock] = useState<ActionLock>('auto');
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
    delegate: '—',
  });

  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  const actionLockRef = useRef<ActionLock>(actionLock);
  actionLockRef.current = actionLock;
  const lastLegendRef = useRef<LegendColorKey>('none');

  const cameraActive = arMode !== 'off';
  const showCameraFeed = arMode === 'camera';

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
      } else {
        osc.frequency.setValueAtTime(360, now);
        osc.frequency.exponentialRampToValueAtTime(250, now + 0.03);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      }

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.075);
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
      motion: { prev: [], curr: [], prevMs: 0, currMs: 0 },
      pointer: null,
      gestureKind: 'idle',
      activeColorKey: 'none',
      hoveredLabel: null,
      dwellProgress: 0,
      dwellTargetId: null,
      ripples: [],
    };
    sceneRef.current?.setPointerHint(null);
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
    const holoScene = createHoloScene(host, dark ? 'dark' : 'light', (snap) => {
      setSceneSnapshot(snap);
    });
    sceneRef.current = holoScene;
    setSceneSnapshot(holoScene.getSnapshot());

    const unbindPointer = bindPointerInput(host, {
      onCommand: (cmd) => holoScene.applyCommand(cmd),
      onPick: (x, y) => holoScene.pickAtClientPoint(x, y),
    });

    const fpsTimer = window.setInterval(() => {
      const m = holoScene.getMetrics();
      setMetrics((prev) => ({ ...prev, renderFps: m.fps }));
    }, HUD_REFRESH_MS);

    return () => {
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
    let busy = false;
    let vfcId: number | null = null;
    let videoFrameSeq = 0;
    let lastProcessedSeq = -1;
    let lastVideoTime = -1;
    let lastDetectTimestamp = -1;
    let lastProcessedTimestamp = -1;
    let detectCount = 0;
    let lastDetectMs = 0;
    let lastDelegate = 'Đang khởi tạo…';
    let lastHudTick = performance.now();
    let worker: Worker | undefined;
    let mainHandle: LandmarkerHandle | undefined;
    let gestureState: GestureMachineState = createGestureState('explore', true);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const alreadyLive =
      streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live') ?? false;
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
        surface.ctx.drawImage(video, 0, 0, width, height);
        return createImageBitmap(surface.canvas);
      }
      return createImageBitmap(video);
    };

    const processDetectedHands = (
      rawLandmarks: readonly (readonly WorkerPoint3D[])[],
      rawHandednesses: readonly ('Left' | 'Right')[],
      elapsedMs: number,
      delegate: string,
      nowMs: number,
    ): void => {
      detectCount += 1;
      lastDetectMs = elapsedMs;
      lastDelegate = delegate;

      const videoEl = videoRef.current;
      const stageEl = viewportHostRef.current;
      const stageW = Math.max(1, stageEl?.clientWidth ?? 1);
      const stageH = Math.max(1, stageEl?.clientHeight ?? 1);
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
      };

      const out = step(gestureState, frame);
      gestureState = out.state;

      for (const cmd of out.commands) {
        dispatchCommand(cmd);
      }

      const updatedSnap = currentScene?.getSnapshot();
      const hoveredId = gestureState.internal?.hoveredId ?? null;
      const hoveredLabel = updatedSnap?.shapes.find((s) => s.id === hoveredId)?.label ?? null;
      const gestureKind: HoloGestureKind = gestureState.internal?.gestureKind ?? 'idle';

      const pointerFilter = gestureState.internal?.pointer ?? null;
      const pointerPt: ScreenPoint | null =
        viewportHands.length > 0 && pointerFilter
          ? { x: pointerFilter.x.x, y: pointerFilter.y.x }
          : null;
      currentScene?.setPointerHint(pointerPt);

      const tracks = gestureState.internal?.tracks;
      const primaryKey = gestureState.internal?.primaryHandedness ?? null;
      const drawnHands: DrawnHand[] = viewportHands.map((h) => {
        const directPose = tracks?.[h.handedness]?.confirmed;
        const fallbackPose =
          viewportHands.length === 1 && primaryKey ? tracks?.[primaryKey]?.confirmed : undefined;
        return {
          landmarks: h.landmarks,
          pose: directPose ?? fallbackPose ?? 'none',
        };
      });

      const primaryPose: PoseKind = drawnHands[0]?.pose ?? 'none';
      const legendKey = resolveLegendKey(gestureKind, primaryPose, lock);
      const dwellProgress =
        gestureState.dwellProgress ?? gestureState.internal?.dwellProgress ?? 0;
      const dwellTargetId =
        gestureState.dwellTargetId ?? gestureState.internal?.dwellTargetId ?? null;

      overlayRef.current = {
        ...overlayRef.current,
        motion: {
          prev: overlayRef.current.motion.curr,
          curr: drawnHands,
          prevMs: overlayRef.current.motion.currMs,
          currMs: performance.now(),
        },
        pointer: pointerPt,
        gestureKind,
        activeColorKey: legendKey,
        hoveredLabel,
        dwellProgress,
        dwellTargetId,
      };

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
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const stageW = Math.max(1, canvas.clientWidth);
      const stageH = Math.max(1, canvas.clientHeight);
      const targetW = Math.round(stageW * dpr);
      const targetH = Math.round(stageH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, stageW, stageH);

      const { motion, pointer, gestureKind, hoveredLabel, dwellProgress, dwellTargetId, ripples } =
        overlayRef.current;
      const hands = extrapolateHands(motion, nowMs, reducedMotion);
      const isTwoHandZoom = gestureKind === 'two_hand_zoom';
      const lock = actionLockRef.current;
      const pinchCenters: ScreenPoint[] = [];
      const activeCenter = sceneRef.current?.getActiveScreenCenter() ?? null;

      const aliveRipples: RippleRing[] = [];
      for (const r of ripples) {
        const age = nowMs - r.bornMs;
        if (age >= RIPPLE_DURATION_MS || reducedMotion) {
          continue;
        }
        aliveRipples.push(r);
        const t = age / RIPPLE_DURATION_MS;
        ctx.beginPath();
        ctx.arc(r.x * stageW, r.y * stageH, 14 + t * 38, 0, Math.PI * 2);
        ctx.strokeStyle = r.color;
        ctx.globalAlpha = 1 - t;
        ctx.lineWidth = 2.6 * (1 - t * 0.5);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      overlayRef.current.ripples = aliveRipples;

      for (let hIdx = 0; hIdx < hands.length; hIdx += 1) {
        const hand = hands[hIdx];
        if (!hand) {
          continue;
        }
        const pts = hand.landmarks;
        const strokeColor = resolveHandColor(hand.pose, isTwoHandZoom, lock);

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        let started = false;
        let palmX = 0;
        let palmY = 0;
        let palmCount = 0;
        for (const idx of PALM_RING_INDICES) {
          const pt = pts[idx];
          if (!pt) {
            continue;
          }
          const sx = pt.x * stageW;
          const sy = pt.y * stageH;
          palmX += sx;
          palmY += sy;
          palmCount += 1;
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        }
        if (started) {
          ctx.closePath();
          ctx.fillStyle = strokeColor;
          ctx.globalAlpha = 0.16;
          ctx.fill();
          ctx.globalAlpha = 1;
        }

        for (const pair of HAND_CONNECTIONS) {
          const a = pts[pair[0]];
          const b = pts[pair[1]];
          if (!a || !b) {
            continue;
          }
          const x1 = a.x * stageW;
          const y1 = a.y * stageH;
          const x2 = b.x * stageW;
          const y2 = b.y * stageH;

          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = COLOR_HALO;
          ctx.lineWidth = 4.2;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }

        // Vòng nhận diện trực quan ngay trên lòng bàn tay theo đúng màu cử chỉ
        if (palmCount > 0) {
          const cx = palmX / palmCount;
          const cy = palmY / palmCount;
          if (hand.pose === 'pinch' && !isTwoHandZoom) {
            const angle = reducedMotion ? 0 : (nowMs / 1000) * 4.2;
            ctx.beginPath();
            ctx.arc(cx, cy, 22, angle, angle + Math.PI * 1.45);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 3.2;
            ctx.stroke();
          } else if (hand.pose === 'open') {
            ctx.beginPath();
            ctx.arc(cx, cy, 18, 0, Math.PI * 2);
            ctx.strokeStyle = COLOR_BRAKE_RED;
            ctx.lineWidth = 3;
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(cx, cy, 9, 0, Math.PI * 2);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }

        const thumb = pts[THUMB_TIP_IDX];
        const index = pts[INDEX_TIP_IDX];
        if (hand.pose === 'pinch' && thumb && index) {
          const px = ((thumb.x + index.x) / 2) * stageW;
          const py = ((thumb.y + index.y) / 2) * stageH;
          pinchCenters.push({ x: px, y: py });
          ctx.beginPath();
          ctx.arc(px, py, 14, 0, Math.PI * 2);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 2.8;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
        }
      }

      const leftPinch = pinchCenters[0];
      const rightPinch = pinchCenters[1];
      if (leftPinch && rightPinch) {
        const cx = (activeCenter?.x ?? 0.5) * stageW;
        const cy = (activeCenter?.y ?? 0.5) * stageH;
        ctx.beginPath();
        ctx.moveTo(leftPinch.x, leftPinch.y);
        ctx.quadraticCurveTo(cx, cy, rightPinch.x, rightPinch.y);
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.35)';
        ctx.lineWidth = 7;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(leftPinch.x, leftPinch.y);
        ctx.quadraticCurveTo(cx, cy, rightPinch.x, rightPinch.y);
        ctx.strokeStyle = COLOR_ZOOM_EMERALD;
        ctx.lineWidth = 2.4;
        ctx.stroke();
      } else if (gestureKind === 'point_carry' && pointer && activeCenter) {
        ctx.beginPath();
        ctx.moveTo(pointer.x * stageW, pointer.y * stageH);
        ctx.lineTo(activeCenter.x * stageW, activeCenter.y * stageH);
        ctx.strokeStyle = COLOR_POINT_CYAN;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Con trỏ Spatial Reticle 0 độ trễ (vẽ trực tiếp không qua lớp lọc đuổi phụ)
      if (pointer) {
        const rx = pointer.x * stageW;
        const ry = pointer.y * stageH;
        const reticleColor =
          gestureKind === 'two_hand_zoom'
            ? COLOR_ZOOM_EMERALD
            : gestureKind === 'point_carry' ||
                gestureKind === 'dwell' ||
                gestureKind === 'hover' ||
                gestureKind === 'flick'
              ? COLOR_POINT_CYAN
              : gestureKind === 'pinch_rotate'
                ? COLOR_PINCH_PURPLE
                : gestureKind === 'brake'
                  ? COLOR_BRAKE_RED
                  : COLOR_POINT_CYAN;
        const radius = hoveredLabel ? 16 : 11;

        ctx.beginPath();
        ctx.arc(rx, ry, radius, 0, Math.PI * 2);
        ctx.strokeStyle = reticleColor;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Vòng tròn tiến độ dwell 0,6s quanh đầu ngón trỏ khi giữ chọn vật thể
        const clampedDwell = Math.min(1, Math.max(0, dwellProgress));
        if ((gestureKind === 'dwell' || dwellTargetId !== null) && clampedDwell > 0) {
          const dwellRadius = radius + 7;
          ctx.beginPath();
          ctx.arc(rx, ry, dwellRadius, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
          ctx.lineWidth = 3.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(rx, ry, dwellRadius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clampedDwell);
          ctx.strokeStyle = COLOR_POINT_CYAN;
          ctx.lineWidth = 3.5;
          ctx.stroke();
        } else if (gestureKind === 'point_carry') {
          ctx.beginPath();
          ctx.arc(rx, ry, radius + 6, 0, Math.PI * 2);
          ctx.strokeStyle = COLOR_POINT_CYAN;
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }

        const tickInner = radius + 3;
        const tickOuter = radius + 8;
        ctx.beginPath();
        ctx.moveTo(rx - tickOuter, ry);
        ctx.lineTo(rx - tickInner, ry);
        ctx.moveTo(rx + tickInner, ry);
        ctx.lineTo(rx + tickOuter, ry);
        ctx.moveTo(rx, ry - tickOuter);
        ctx.lineTo(rx, ry - tickInner);
        ctx.moveTo(rx, ry + tickInner);
        ctx.lineTo(rx, ry + tickOuter);
        ctx.strokeStyle = reticleColor;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    };

    const shutdownCamera = (tone: BannerTone, icon: string, text: string): void => {
      if (dead) {
        return;
      }
      dead = true;
      sceneRef.current?.setFrameHook(null);
      cancelVfc();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
        worker = undefined;
      }
      mainHandle?.model.close();
      mainHandle = undefined;
      stopCameraTracks();
      setActiveLegend('none');
      lastLegendRef.current = 'none';
      setBanner({ tone, icon, text });
      setArMode('off');
    };

    const onFrameTick = (now: number): void => {
      if (dead) {
        return;
      }

      if (now - lastHudTick >= HUD_REFRESH_MS) {
        const elapsedSec = (now - lastHudTick) / 1000;
        const hz = elapsedSec > 0 ? detectCount / elapsedSec : 0;
        const renderFps = sceneRef.current?.getMetrics().fps ?? 0;
        setMetrics({
          renderFps,
          handHz: hz,
          detectMs: lastDetectMs,
          delegate: lastDelegate,
        });
        detectCount = 0;
        lastHudTick = now;
      }

      const video = videoRef.current;
      const canProcessVideo =
        !busy &&
        video !== null &&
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
        const scaled = computeScaledSize(video.videoWidth, video.videoHeight, INPUT_SIZE_FAST_PX);

        if (mainHandle) {
          const surface = ensureScaleCanvas(scaled.width, scaled.height);
          const source: HTMLCanvasElement | HTMLVideoElement = surface ? surface.canvas : video;
          if (surface) {
            surface.ctx.drawImage(video, 0, 0, scaled.width, scaled.height);
          }
          try {
            const safeTs = now > lastDetectTimestamp ? now : lastDetectTimestamp + 1;
            lastDetectTimestamp = safeTs;
            const t0 = performance.now();
            const detection = mainHandle.model.detectForVideo(source, safeTs);
            const ms = performance.now() - t0;
            const landmarks: readonly (readonly WorkerPoint3D[])[] = detection.landmarks.map(
              (hand) => hand.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z })),
            );
            const handednesses: readonly ('Left' | 'Right')[] = detection.landmarks.map((_, idx) => {
              const cat = detection.handednesses[idx]?.[0]?.categoryName;
              return cat === 'Left' ? 'Left' : 'Right';
            });
            processDetectedHands(landmarks, handednesses, ms, mainHandle.delegate, safeTs);
          } catch (err: unknown) {
            const parts = extractErrorParts(err);
            shutdownCamera(
              'error',
              '⚠️',
              'Lỗi nhận diện tay (' + parts.name + ': ' + parts.message + ') · Chuyển chuột/cảm ứng',
            );
            return;
          }
        } else if (worker) {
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

      if (!dead) {
        drawHoloOverlay(performance.now());
      }
    };

    const start = async (): Promise<void> => {
      if (!alreadyLive) {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
          const err = new Error('Trình duyệt không hỗ trợ camera hoặc chưa mở qua HTTPS');
          err.name = 'NotSupportedError';
          throw err;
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

      const activateLoop = (delegate: string): void => {
        if (dead) {
          return;
        }
        lastDelegate = delegate;
        const rtLabel = runtime === 'main' ? 'Siêu nhạy GPU' : 'Worker 144 FPS';
        setBanner({
          tone: 'active',
          icon: '●',
          text:
            rtLabel +
            ' (' +
            delegate +
            ') · 🔵 1 ngón: Giữ 0,6s chọn & dời · 🟣 1 tay chụm: Xoay 360° · 🟢 2 tay chụm: Zoom · 🔴 5 ngón: Phanh',
        });
        lastHudTick = performance.now();
        scheduleVfc();
        sceneRef.current?.setFrameHook(onFrameTick);
      };

      if (runtime === 'main') {
        const created = await createLandmarker({
          origin: location.origin,
          isModule: false,
          numHands: 2,
          delegatePreference: 'AUTO',
        });
        if (dead) {
          created.model.close();
          return;
        }
        mainHandle = created;
        activateLoop(created.delegate);
      } else {
        worker = new Worker(new URL('../features/hand-input/worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          if (dead) {
            return;
          }
          const data = event.data;
          if (data.type === 'error') {
            busy = false;
            shutdownCamera(
              'error',
              '⚠️',
              'Lỗi Web Worker (' +
                data.errorName +
                ': ' +
                data.errorMessage +
                ') · Chuyển chuột/cảm ứng',
            );
            return;
          }
          if (data.type === 'ready') {
            activateLoop(data.delegate);
            return;
          }
          busy = false;
          processDetectedHands(
            data.landmarks,
            data.handednesses,
            data.ms,
            data.delegate,
            data.capturedAtMs,
          );
        };
        worker.onerror = (event: ErrorEvent) => {
          busy = false;
          shutdownCamera(
            'error',
            '⚠️',
            'Worker lỗi (' +
              (event.message || 'Không chạy được Worker') +
              ') · Chuyển chuột/cảm ứng',
          );
        };
        worker.postMessage({
          type: 'init',
          origin: location.origin,
          numHands: 2,
          delegatePreference: 'AUTO',
        });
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
    const onBlur = (): void => {
      if (!isRequestingCameraRef.current) {
        shutdownCamera('idle', '⏸', 'Đã tắt camera khi rời cửa sổ · Chuột/cảm ứng vẫn hoạt động');
      }
    };
    const onPageHide = (): void => {
      shutdownCamera('idle', '⏸', 'Đã tắt camera khi đóng trang');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      dead = true;
      sceneRef.current?.setFrameHook(null);
      cancelVfc();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
      }
      mainHandle?.model.close();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [cameraActive, dispatchCommand, runtime, stopCameraTracks]);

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
            ? '✨ AR Tách nền · Ẩn nền camera, chỉ hiện bàn tay 4 màu & hình 3D real-time'
            : '📷 AR Camera · Hình 3D chồng trực tiếp lên camera thật',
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

        {/* Thanh 4 màu cử chỉ trực tiếp: sáng đèn đúng màu bàn tay đang phát hiện */}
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
