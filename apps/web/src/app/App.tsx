// © 2026 JLD. Bảo lưu mọi quyền.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createGestureState,
  measureHand,
  step,
  type Command,
  type GestureMachineState,
  type HandFrame,
  type HoloGestureKind,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  computeScaledSize,
  extractErrorParts,
  HAND_CONNECTIONS,
  INPUT_SIZE_FAST_PX,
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
type BannerTone = 'idle' | 'loading' | 'active' | 'error';
type TactileCue = 'grab' | 'release' | 'flick' | 'brake';

interface DrawnHand {
  readonly landmarks: readonly WorkerPoint3D[];
  readonly pose: PoseKind;
}

interface RippleRing {
  readonly x: number;
  readonly y: number;
  readonly bornMs: number;
  readonly color: string;
}

interface OverlayTelemetry {
  hands: readonly DrawnHand[];
  pointer: ScreenPoint | null;
  gestureKind: HoloGestureKind;
  hoveredLabel: string | null;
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
const HUD_REFRESH_MS = 450;
const RIPPLE_DURATION_MS = 380;
const ZOOM_IN_STEP = 1.18;
const ZOOM_OUT_STEP = 0.85;

const PALM_RING_INDICES: readonly number[] = [0, 5, 9, 13, 17];
const THUMB_TIP_IDX = 4;
const INDEX_TIP_IDX = 8;

const COLOR_OPEN = '#4CC9F0';
const COLOR_HOVER = '#5BD68A';
const COLOR_PINCH = '#FFC857';
const COLOR_FIST = '#A78BFA';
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

function buildPillText(
  kind: HoloGestureKind,
  activeLabel: string | null,
  hoveredLabel: string | null,
): {
  readonly icon: string;
  readonly label: string;
  readonly tone: 'idle' | 'hover' | 'pinch' | 'fist' | 'zoom' | 'brake';
} {
  const targetName = activeLabel ?? hoveredLabel ?? 'Hình 3D';
  if (kind === 'two_hand_zoom') {
    return { icon: '🔍', label: 'Zoom 2 tay: ' + targetName, tone: 'zoom' };
  }
  if (kind === 'grab_move') {
    return { icon: '✋', label: 'Đang cầm 1:1: ' + targetName, tone: 'pinch' };
  }
  if (kind === 'flick') {
    return { icon: '🚀', label: 'Gạt hình: ' + targetName, tone: 'pinch' };
  }
  if (kind === 'fist_rotate' || kind === 'pinch_rotate') {
    return { icon: '🔄', label: 'Đang xoay 360°: ' + targetName, tone: 'fist' };
  }
  if (kind === 'brake') {
    return { icon: '🛑', label: 'Đã phanh dừng', tone: 'brake' };
  }
  if (hoveredLabel) {
    return { icon: '🎯', label: 'Rà trúng: ' + hoveredLabel, tone: 'hover' };
  }
  return { icon: '🎯', label: 'Rà ngắm', tone: 'idle' };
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
    hands: [],
    pointer: null,
    gestureKind: 'idle',
    hoveredLabel: null,
    ripples: [],
  });

  const [arMode, setArMode] = useState<ArVisualMode>('off');
  const [soundOn, setSoundOn] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [banner, setBanner] = useState<{
    readonly tone: BannerTone;
    readonly icon: string;
    readonly text: string;
  }>({
    tone: 'idle',
    icon: '⏸',
    text: 'Chọn 📷 AR Camera hoặc ✨ AR Tách nền để cầm hình bằng tay · Chuột/cảm ứng luôn sẵn sàng',
  });
  const [sceneSnapshot, setSceneSnapshot] = useState<SceneSnapshot>({
    shapes: [],
    activeId: null,
    hoveredId: null,
  });
  const [pillState, setPillState] = useState<{
    readonly icon: string;
    readonly label: string;
    readonly tone: 'idle' | 'hover' | 'pinch' | 'fist' | 'zoom' | 'brake';
  }>({ icon: '🎯', label: 'Rà ngắm', tone: 'idle' });
  const [metrics, setMetrics] = useState<HudMetrics>({
    renderFps: 0,
    handHz: 0,
    detectMs: 0,
    delegate: '—',
  });

  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;
  const lastPillKeyRef = useRef<string>('');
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
        osc.frequency.exponentialRampToValueAtTime(760, now + 0.04);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      } else if (cue === 'flick') {
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.05);
        gain.gain.setValueAtTime(0.07, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      } else if (cue === 'brake') {
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(140, now + 0.06);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      } else {
        osc.frequency.setValueAtTime(360, now);
        osc.frequency.exponentialRampToValueAtTime(250, now + 0.035);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      }

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.08);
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
      hands: [],
      pointer: null,
      gestureKind: 'idle',
      hoveredLabel: null,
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
        spawnRipple(cmd.points[0] ?? null, COLOR_PINCH);
      } else if (cmd.kind === 'flick') {
        playTactileSound('flick');
      } else if (cmd.kind === 'brake') {
        playTactileSound('brake');
        spawnRipple(overlayRef.current.pointer, '#FF8A8A');
      } else if (cmd.kind === 'release') {
        playTactileSound('release');
      }
    },
    [playTactileSound, spawnRipple],
  );

  // Theo dõi trạng thái Fullscreen thật của trình duyệt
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
    // Đường lui CSS 100dvh cho iPhone Safari / Zalo WebView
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

  // Ở chế độ AR Tách nền hoặc Tắt camera: hiện lưới sàn studio cho chiều sâu 3D cực rõ
  useEffect(() => {
    sceneRef.current?.setStudioFloorVisible(arMode !== 'camera');
  }, [arMode]);

  useEffect(() => {
    return () => {
      stopCameraTracks();
      void audioCtxRef.current?.close();
    };
  }, [stopCameraTracks]);

  // Luồng camera + Worker dùng chung cho cả 📷 AR Camera và ✨ AR Tách nền (chuyển qua lại KHÔNG chớp, KHÔNG tắt stream!)
  useEffect(() => {
    if (!cameraActive) {
      stopCameraTracks();
      return;
    }

    let dead = false;
    let busy = false;
    let rafId = 0;
    let vfcId: number | null = null;
    let videoFrameSeq = 0;
    let lastProcessedSeq = -1;
    let lastVideoTime = -1;
    let detectCount = 0;
    let lastDetectMs = 0;
    let lastDelegate = 'Đang khởi tạo…';
    let lastHudTick = performance.now();
    let worker: Worker | undefined;
    let gestureState: GestureMachineState = createGestureState('explore', true);
    let smoothedReticle: ScreenPoint | null = null;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    setBanner({ tone: 'loading', icon: '⏳', text: 'Đang mở camera & Web Worker Holo-UI…' });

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
      if (ctx) {
        ctx.drawImage(video, 0, 0, width, height);
        return createImageBitmap(canvas);
      }
      return createImageBitmap(video);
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

      const { hands, pointer, gestureKind, hoveredLabel, ripples } = overlayRef.current;
      const pinchCenters: ScreenPoint[] = [];
      const activeCenter = sceneRef.current?.getActiveScreenCenter() ?? null;

      // Sóng chạm lan tỏa tại điểm chạm vật lý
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
        const strokeColor =
          hand.pose === 'pinch'
            ? COLOR_PINCH
            : hand.pose === 'fist'
              ? COLOR_FIST
              : hoveredLabel
                ? COLOR_HOVER
                : COLOR_OPEN;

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
          ctx.fillStyle =
            hand.pose === 'pinch'
              ? 'rgba(255, 200, 87, 0.18)'
              : hand.pose === 'fist'
                ? 'rgba(167, 139, 250, 0.2)'
                : 'rgba(76, 201, 240, 0.12)';
          ctx.fill();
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
          ctx.lineWidth = 4;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }

        if (palmCount > 0) {
          const cx = palmX / palmCount;
          const cy = palmY / palmCount;
          if (hand.pose === 'fist') {
            const angle = reducedMotion ? 0 : (nowMs / 1000) * 3.6;
            ctx.beginPath();
            ctx.arc(cx, cy, 22, angle, angle + Math.PI * 1.45);
            ctx.strokeStyle = COLOR_FIST;
            ctx.lineWidth = 3.2;
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(cx, cy, 8, 0, Math.PI * 2);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 1.8;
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
          ctx.strokeStyle = COLOR_PINCH;
          ctx.lineWidth = 2.6;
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
        ctx.strokeStyle = 'rgba(76, 201, 240, 0.35)';
        ctx.lineWidth = 7;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(leftPinch.x, leftPinch.y);
        ctx.quadraticCurveTo(cx, cy, rightPinch.x, rightPinch.y);
        ctx.strokeStyle = '#EEF6FF';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else if (leftPinch && gestureKind === 'grab_move' && activeCenter) {
        ctx.beginPath();
        ctx.moveTo(leftPinch.x, leftPinch.y);
        ctx.lineTo(activeCenter.x * stageW, activeCenter.y * stageH);
        ctx.strokeStyle = 'rgba(255, 200, 87, 0.72)';
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (pointer) {
        const alpha = reducedMotion ? 1 : 0.48;
        smoothedReticle = smoothedReticle
          ? {
              x: smoothedReticle.x + (pointer.x - smoothedReticle.x) * alpha,
              y: smoothedReticle.y + (pointer.y - smoothedReticle.y) * alpha,
            }
          : pointer;
        const rx = smoothedReticle.x * stageW;
        const ry = smoothedReticle.y * stageH;
        const reticleColor =
          gestureKind === 'grab_move'
            ? COLOR_PINCH
            : gestureKind === 'fist_rotate' || gestureKind === 'pinch_rotate'
              ? COLOR_FIST
              : gestureKind === 'two_hand_zoom'
                ? COLOR_OPEN
                : hoveredLabel
                  ? COLOR_HOVER
                  : COLOR_OPEN;
        const radius = hoveredLabel ? 16 : 12;

        ctx.beginPath();
        ctx.arc(rx, ry, radius, 0, Math.PI * 2);
        ctx.strokeStyle = reticleColor;
        ctx.lineWidth = 2.2;
        ctx.stroke();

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
      } else {
        smoothedReticle = null;
      }
    };

    const shutdownCamera = (tone: BannerTone, icon: string, text: string): void => {
      if (dead) {
        return;
      }
      dead = true;
      cancelAnimationFrame(rafId);
      cancelVfc();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
        worker = undefined;
      }
      stopCameraTracks();
      setBanner({ tone, icon, text });
      setArMode('off');
    };

    const loop = (): void => {
      if (dead) {
        return;
      }
      rafId = requestAnimationFrame(loop);
      const now = performance.now();
      drawHoloOverlay(now);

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
      if (
        !worker ||
        busy ||
        !video ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }

      if (typeof video.requestVideoFrameCallback === 'function') {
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

      const scaled = computeScaledSize(video.videoWidth, video.videoHeight, INPUT_SIZE_FAST_PX);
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
              'Lỗi khung hình (' + parts.name + ': ' + parts.message + ') · Chuyển chuột/cảm ứng',
            );
          }
        });
    };

    const start = async (): Promise<void> => {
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
      if (dead) {
        return;
      }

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
          lastDelegate = data.delegate;
          setBanner({
            tone: 'active',
            icon: '●',
            text:
              'Holo-UI tay đã bật (' +
              data.delegate +
              ') · Chụm trúng hình: cầm 1:1 & gạt · Nắm đấm hoặc chụm ngoài: xoay 360° · 2 tay chụm: zoom',
          });
          lastHudTick = performance.now();
          scheduleVfc();
          loop();
          return;
        }

        busy = false;
        detectCount += 1;
        lastDetectMs = data.ms;
        lastDelegate = data.delegate;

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

        const viewportHands = data.landmarks.map((hand, idx) => {
          const rawHanded = data.handednesses[idx] ?? 'Right';
          const handedness: 'Left' | 'Right' = rawHanded === 'Left' ? 'Right' : 'Left';
          return {
            handedness,
            landmarks: hand.map((pt) => {
              const mirroredX = 1 - pt.x;
              return {
                x: (cover.offsetX + mirroredX * cover.drawWidth) / stageW,
                y: (cover.offsetY + pt.y * cover.drawHeight) / stageH,
                z: pt.z,
              };
            }),
          };
        });

        const currentScene = sceneRef.current;
        const targets = currentScene?.getProjectedTargets() ?? [];
        const snapshot = currentScene?.getSnapshot();
        const activeObjectId = snapshot?.activeId ?? null;

        const frame: HandFrame = {
          timestampMs: performance.now(),
          hands: viewportHands,
          targets,
          activeObjectId,
        };

        const out = step(gestureState, frame);
        gestureState = out.state;

        for (const cmd of out.commands) {
          dispatchCommand(cmd);
        }

        const updatedSnap = currentScene?.getSnapshot();
        const activeLabel =
          updatedSnap?.shapes.find((s) => s.id === updatedSnap.activeId)?.label ?? null;
        const hoveredId = gestureState.internal?.hoveredId ?? null;
        const hoveredLabel = updatedSnap?.shapes.find((s) => s.id === hoveredId)?.label ?? null;
        const gestureKind: HoloGestureKind = gestureState.internal?.gestureKind ?? 'idle';

        const pointerFilter = gestureState.internal?.pointer ?? null;
        const pointerPt: ScreenPoint | null =
          viewportHands.length > 0 && pointerFilter
            ? { x: pointerFilter.x.x, y: pointerFilter.y.x }
            : null;
        currentScene?.setPointerHint(pointerPt);

        const drawnHands: DrawnHand[] = viewportHands.map((h) => {
          const confirmedPose = gestureState.internal?.tracks[h.handedness]?.confirmed ?? 'none';
          const measured = measureHand(h, confirmedPose);
          return {
            landmarks: h.landmarks,
            pose: measured?.pose ?? confirmedPose,
          };
        });

        overlayRef.current = {
          ...overlayRef.current,
          hands: drawnHands,
          pointer: pointerPt,
          gestureKind,
          hoveredLabel,
        };

        const nextPill = buildPillText(gestureKind, activeLabel, hoveredLabel);
        const pillKey = nextPill.tone + ':' + nextPill.label;
        if (pillKey !== lastPillKeyRef.current) {
          lastPillKeyRef.current = pillKey;
          setPillState(nextPill);
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        busy = false;
        shutdownCamera(
          'error',
          '⚠️',
          'Worker lỗi (' + (event.message || 'Không chạy được Worker') + ') · Chuyển chuột/cảm ứng',
        );
      };

      worker.postMessage({
        type: 'init',
        origin: location.origin,
        numHands: 2,
        delegatePreference: 'AUTO',
      });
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
      cancelAnimationFrame(rafId);
      cancelVfc();
      if (worker) {
        worker.postMessage({ type: 'dispose' });
        worker.terminate();
      }
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [cameraActive, dispatchCommand, stopCameraTracks]);

  const handleSelectArMode = (nextMode: ArVisualMode): void => {
    if (nextMode === 'off') {
      stopCameraTracks();
      setBanner({
        tone: 'idle',
        icon: '⏸',
        text: 'Đã tắt tay AR · Đang dùng chuột/cảm ứng dự phòng',
      });
      setPillState({ icon: '🎯', label: 'Rà ngắm', tone: 'idle' });
      lastPillKeyRef.current = '';
    } else if (cameraActive) {
      setBanner({
        tone: 'active',
        icon: '●',
        text:
          nextMode === 'cutout'
            ? '✨ AR Tách nền đang bật · Đã ẩn nền camera, chỉ hiển thị bàn tay Holo & hình 3D'
            : '📷 AR Camera đang bật · Hiển thị hình 3D chồng trực tiếp lên camera thật',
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

        {/* Thanh nổi phía trên: Thông số + 3 chế độ AR (Camera / Tách nền / Tắt) + Toàn màn hình */}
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

          <div className="floating-actions" role="group" aria-label="Chế độ AR và Toàn màn hình">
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
              aria-pressed={soundOn}
              onClick={() => setSoundOn((prev) => !prev)}
            >
              <span aria-hidden="true">{soundOn ? '🔊 ' : '🔇 '}</span>
              {soundOn ? 'Tiếng' : 'Im'}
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
              Hướng dẫn
            </button>
          </div>
        </div>

        {/* Pill trạng thái cử chỉ gọn ngay phía trên dock */}
        <div className={'holo-pill holo-pill-' + pillState.tone} role="status" aria-live="polite">
          <span aria-hidden="true">{pillState.icon} </span>
          <span>{pillState.label}</span>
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

        {/* Ngăn kéo phải thu gọn: Danh sách hình & 4 cử chỉ Holo-UI */}
        {drawerOpen ? (
          <aside className="floating-drawer" aria-label="Danh sách hình và hướng dẫn cử chỉ">
            <div className="drawer-header">
              <strong>Danh sách hình ({sceneSnapshot.shapes.length})</strong>
              <button type="button" className="btn-glass" onClick={() => setDrawerOpen(false)}>
                ✕ Đóng
              </button>
            </div>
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
            <ul className="gesture-guide">
              <li>
                <strong>🙌 2 tay cùng chụm (P1):</strong> Phóng to/nhỏ + xoay 3D trục 2 tay.
              </li>
              <li>
                <strong>🤏 Chụm trúng hình (P2):</strong> Cầm dính 1:1 vào ngón tay; vung nhanh rồi
                nhả để <strong>gạt hình</strong> trượt êm.
              </li>
              <li>
                <strong>✊ Nắm đấm (hoặc chụm ngoài khoảng trống) (P3):</strong> Xoay 360° mọi hướng
                siêu nhạy, không rớt khi nghiêng cổ tay.
              </li>
              <li>
                <strong>✋ Xòe 5 ngón (P4):</strong> Rà ngắm chọn hình; giữ yên 150 ms để{' '}
                <strong>phanh dừng</strong>.
              </li>
            </ul>
            <p className="privacy-note">
              🔒 Video chỉ xử lý trên máy. Chuột: click chọn, kéo trái xoay, Shift/chuột phải di
              chuyển & gạt, cuộn zoom.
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
