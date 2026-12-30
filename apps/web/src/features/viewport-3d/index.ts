// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';
import {
  findMagneticViewSnap,
  ROTATE_DRAG_RAD_PER_UNIT,
  SGK_DEFAULT_ROT_X,
  SGK_DEFAULT_ROT_Y,
  SGK_VIEW_PRESETS,
  shouldAllowMagneticViewSnap,
  SPIN_GAIN_RAD_S,
  VIEW_SNAP_THRESHOLD_DEG,
  type Command,
  type ObjectId,
  type SceneTarget,
  type ScreenPoint,
} from '@jld/gesture-engine';

import {
  createHand3DRenderer,
  type HandFrameBufferInput,
  type HandSampleInput,
  type RenderedHand2D,
  type RenderedHandTelemetry,
} from './hand-renderer';
import { createSphereWireframeGeometry } from './wire-geometry';

export type { HandFrameBufferInput, HandSampleInput, RenderedHand2D, RenderedHandTelemetry };

export const DELETE_ANIM_DURATION_MS = 240;

export interface DeletedShapeSnapshot {
  readonly id: ObjectId;
  readonly kind: ShapeKind;
  readonly label: string;
  readonly position: readonly [number, number, number];
  readonly quaternion: readonly [number, number, number, number];
  readonly scale: number;
}

export type ViewportTheme = 'dark' | 'light';
export type ShapeKind = 'pyramid' | 'cube' | 'prism' | 'sphere' | 'octahedron';

export interface ShapeSummary {
  readonly id: ObjectId;
  readonly kind: ShapeKind;
  readonly label: string;
}

export interface SceneSnapshot {
  readonly shapes: readonly ShapeSummary[];
  readonly activeId: ObjectId | null;
  readonly hoveredId: ObjectId | null;
}

export interface ViewportMetrics {
  readonly fps: number;
  readonly activeMoving: boolean;
}

export interface ViewSnapEvent {
  readonly shapeId: ObjectId;
  readonly shapeLabel: string;
  readonly presetId: string;
  readonly presetLabel: string;
  readonly angleDeg: number;
}

export interface HoloSceneViewport {
  readonly addShape: (kind: ShapeKind) => ShapeSummary;
  readonly restoreShape: (snapshot: DeletedShapeSnapshot) => ShapeSummary;
  readonly removeSelected: () => void;
  readonly resetScene: () => void;
  readonly selectShape: (id: ObjectId) => void;
  readonly pickAtClientPoint: (clientX: number, clientY: number) => ObjectId | null;
  readonly setPointerHint: (point: ScreenPoint | null) => void;
  readonly setRotationSession: (targetId: ObjectId | null) => void;
  readonly setHandFrame: (input: HandFrameBufferInput | null) => void;
  readonly setArCameraMode: (active: boolean) => void;
  readonly getHandTelemetry: () => RenderedHandTelemetry;
  readonly setStudioFloorVisible: (visible: boolean) => void;
  readonly setVertexLabelsVisible: (visible: boolean) => void;
  readonly setFrameHook: (
    beforeHandHook: ((nowMs: number) => void) | null,
    afterHandHook?: ((nowMs: number) => void) | null,
  ) => void;
  readonly getProjectedTargets: () => readonly SceneTarget[];
  readonly getSnapshot: () => SceneSnapshot;
  readonly getActiveScreenCenter: () => ScreenPoint | null;
  readonly getScreenCenter: (id: ObjectId | null | undefined) => ScreenPoint | null;
  readonly applyCommand: (cmd: Command) => void;
  readonly setTheme: (theme: ViewportTheme) => void;
  readonly getMetrics: () => ViewportMetrics;
  readonly dispose: () => void;
}

const MAX_PIXEL_RATIO = 1.5;
const CAMERA_FOV_DEG = 44;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 60;
const CAMERA_Z = 6.2;
const CAMERA_Y = 0.2;
const FLOOR_Y = -1.78;

const DEFAULT_ROT_X = SGK_DEFAULT_ROT_X;
const DEFAULT_ROT_Y = SGK_DEFAULT_ROT_Y;
const ROTATE_GAIN_RAD = ROTATE_DRAG_RAD_PER_UNIT;
const MAX_SPIN_RAD_S = 9.5;
const SPIN_DAMPING = 1.1;
const SPIN_STOP_EPSILON = 0.015;
const SNAP_SLERP_DAMPING = 14;
const ROTATE_SPEED_DECAY_MS = 240;
const ROTATE_SPEED_MIN_DT_SEC = 0.008;
const ROTATE_SPEED_EMA_ALPHA = 0.4;
const POINTER_ROTATE_HOLD_MS = 140;

// Nội suy mũ phía render: dữ liệu tay ~20 Hz vẫn hiển thị mượt trên màn hình 60–144 Hz.
const POS_DAMPING = 24;
const ROT_DAMPING = 24;
const SCALE_DAMPING = 22;
const PULSE_DECAY_RATE = 12;
const GRAB_SCALE_BOOST = 0.06;
const PROXIMITY_RADIUS = 0.32;
const VERTEX_LABEL_DIRTY_PX = 0.5;
const INACTIVE_VERTEX_LABEL_OPACITY = 0.45;

const SLIDE_DAMPING = 2.4;
const SLIDE_STOP_EPSILON = 0.02;
const FLICK_WORLD_GAIN = 1.05;
const MAX_SLIDE_SPEED = 11.5;
const BOUNDARY_BOUNCE = 0.45;
const BOUNDARY_MARGIN = 0.62;

const MIN_SCALE = 0.42;
const MAX_SCALE = 2.5;
const MAGNETIC_BASE_RADIUS = 0.15;
const MAX_DT_SEC = 0.05;
const FPS_WINDOW_MS = 400;
const DELETE_VORTEX_SPIN_RAD_S = 14;

const SPAWN_SLOTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [-1.95, 0.15],
  [1.95, 0.15],
  [-1.15, 1.15],
  [1.15, 1.15],
  [-2.05, -0.85],
  [2.05, -0.85],
  [0, -0.95],
];

const SHAPE_LABELS: Readonly<Record<ShapeKind, string>> = {
  pyramid: 'Hình chóp S.ABCD',
  cube: "Lập phương ABCD.A'B'C'D'",
  prism: "Lăng trụ ABC.A'B'C'",
  sphere: 'Hình cầu (O)',
  octahedron: 'Bát diện P.ABCD.Q',
};

const THEME_PALETTE = {
  dark: {
    edgeIdle: 0x94a3b8,
    edgeHover: 0x7dd3fc,
    edgeActive: 0x38bdf8,
    edgeGrab: 0xfde047,
    faceIdle: 0x3b82f6,
    faceActive: 0x38bdf8,
    faceGrab: 0x38bdf8,
    vertexDot: 0xf8fafc,
    rightAngle: 0xffc857,
    gridMain: 0x2a3f63,
    gridSub: 0x18253d,
    badgeText: '#EEF2FF',
    badgeBg: 'rgba(14, 19, 32, 0.86)',
  },
  light: {
    edgeIdle: 0x475569,
    edgeHover: 0x0284c7,
    edgeActive: 0x0369a1,
    edgeGrab: 0xb45309,
    faceIdle: 0x0284c7,
    faceActive: 0x0b6e99,
    faceGrab: 0x0b6e99,
    vertexDot: 0x0f172a,
    rightAngle: 0xb45309,
    gridMain: 0x94a3b8,
    gridSub: 0xdbe4ef,
    badgeText: '#17202E',
    badgeBg: 'rgba(255, 255, 255, 0.94)',
  },
} as const;

interface VertexSpec {
  readonly name: string;
  readonly pos: THREE.Vector3;
  readonly labelOffset?: THREE.Vector3;
}

interface VertexLabelEntry {
  readonly localPos: THREE.Vector3;
  readonly el: HTMLSpanElement;
  lastX: number;
  lastY: number;
  lastOpacity: number;
  visible: boolean;
}

interface ShapeEntity {
  readonly id: ObjectId;
  readonly kind: ShapeKind;
  readonly label: string;
  readonly root: THREE.Group;
  readonly body: THREE.Group;
  readonly hitMesh: THREE.Mesh;
  readonly faceMaterial: THREE.MeshPhongMaterial;
  readonly edgeMaterial: THREE.LineBasicMaterial;
  readonly vertexDotMaterial: THREE.MeshBasicMaterial;
  readonly rightAngleMaterial: THREE.LineBasicMaterial | null;
  readonly vertexLabels: readonly VertexLabelEntry[];
  readonly contactOrb: THREE.Mesh;
  readonly contactOrbMaterial: THREE.MeshBasicMaterial;
  readonly shadowMesh: THREE.Mesh;
  readonly shadowMaterial: THREE.MeshBasicMaterial;
  readonly badgeSprite: THREE.Sprite;
  readonly badgeMaterial: THREE.SpriteMaterial;
  readonly geometries: THREE.BufferGeometry[];
  readonly materials: THREE.Material[];
  readonly position: THREE.Vector3;
  readonly targetPosition: THREE.Vector3;
  readonly grabOriginPosition: THREE.Vector3;
  readonly grabOffset: THREE.Vector3;
  readonly deleteStartPos: THREE.Vector3;
  readonly deleteGoalPos: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly targetQuaternion: THREE.Quaternion;
  readonly snapTargetQuat: THREE.Quaternion;
  readonly angularVelocity: THREE.Vector2;
  pointerRotateUntilMs: number;
  lastRotateSpeedRadS: number;
  lastRotateAtMs: number;
  accumRotateRad: number;
  snapArmed: boolean;
  snapping: boolean;
  snappedPresetId: string | null;
  hasGrabAnchor: boolean;
  hasGrabOrigin: boolean;
  deleteStartMs: number;
  deleteStartScale: number;
  deleteSpinDir: number;
  grabPulse: number;
  proximity: number;
  scale: number;
  targetScale: number;
  hovered: boolean;
  selected: boolean;
  grabbed: boolean;
}

function createShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
    grad.addColorStop(0, 'rgba(6, 12, 26, 0.55)');
    grad.addColorStop(0.55, 'rgba(6, 12, 26, 0.22)');
    grad.addColorStop(1, 'rgba(6, 12, 26, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createBadgeTexture(
  label: string,
  textColor: string,
  bgColor: string,
  borderColor: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = bgColor;
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(12, 12, canvas.width - 24, canvas.height - 24, 18);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.font = '600 32px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

const PYRAMID_SIDE = 1.05;
const PYRAMID_HEIGHT = PYRAMID_SIDE * Math.SQRT2;
const PYRAMID_Y0 = -PYRAMID_HEIGHT * 0.42;
const PYRAMID_Y1 = PYRAMID_Y0 + PYRAMID_HEIGHT;
const PYRAMID_HALF = PYRAMID_SIDE / 2;

function buildPyramidGeometry(): THREE.BufferGeometry {
  const a = new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y0, -PYRAMID_HALF);
  const b = new THREE.Vector3(PYRAMID_HALF, PYRAMID_Y0, -PYRAMID_HALF);
  const c = new THREE.Vector3(PYRAMID_HALF, PYRAMID_Y0, PYRAMID_HALF);
  const d = new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y0, PYRAMID_HALF);
  const apex = new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y1, -PYRAMID_HALF);

  const verts = [a, b, c, a, c, d, apex, a, b, apex, b, c, apex, c, d, apex, d, a];
  const positions: number[] = [];
  for (const v of verts) {
    positions.push(v.x, v.y, v.z);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

function buildPyramidRightAngleGeometry(): THREE.BufferGeometry {
  const r = 0.16;
  const ax = -PYRAMID_HALF;
  const ay = PYRAMID_Y0;
  const az = -PYRAMID_HALF;
  // Hai ký hiệu góc vuông chuẩn SGK tại A: SA ⊥ AB và SA ⊥ AD
  const pts = [
    ax, ay + r, az, ax + r, ay + r, az,
    ax + r, ay + r, az, ax + r, ay, az,
    ax, ay + r, az, ax, ay + r, az + r,
    ax, ay + r, az + r, ax, ay, az + r,
  ];
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geom;
}

function buildShapeVertices(kind: ShapeKind): readonly VertexSpec[] {
  if (kind === 'pyramid') {
    return [
      { name: 'S', pos: new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y1, -PYRAMID_HALF) },
      { name: 'A', pos: new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y0, -PYRAMID_HALF) },
      { name: 'B', pos: new THREE.Vector3(PYRAMID_HALF, PYRAMID_Y0, -PYRAMID_HALF) },
      { name: 'C', pos: new THREE.Vector3(PYRAMID_HALF, PYRAMID_Y0, PYRAMID_HALF) },
      { name: 'D', pos: new THREE.Vector3(-PYRAMID_HALF, PYRAMID_Y0, PYRAMID_HALF) },
    ];
  }
  if (kind === 'cube') {
    const h = 0.56;
    return [
      { name: 'A', pos: new THREE.Vector3(-h, -h, -h) },
      { name: 'B', pos: new THREE.Vector3(h, -h, -h) },
      { name: 'C', pos: new THREE.Vector3(h, -h, h) },
      { name: 'D', pos: new THREE.Vector3(-h, -h, h) },
      { name: "A'", pos: new THREE.Vector3(-h, h, -h) },
      { name: "B'", pos: new THREE.Vector3(h, h, -h) },
      { name: "C'", pos: new THREE.Vector3(h, h, h) },
      { name: "D'", pos: new THREE.Vector3(-h, h, h) },
    ];
  }
  if (kind === 'prism') {
    const r = 0.72;
    const hy = 0.625;
    const sx = r * Math.sin((Math.PI * 2) / 3);
    const cz = r * Math.cos((Math.PI * 2) / 3);
    return [
      { name: 'A', pos: new THREE.Vector3(-sx, -hy, cz) },
      { name: 'B', pos: new THREE.Vector3(0, -hy, r) },
      { name: 'C', pos: new THREE.Vector3(sx, -hy, cz) },
      { name: "A'", pos: new THREE.Vector3(-sx, hy, cz) },
      { name: "B'", pos: new THREE.Vector3(0, hy, r) },
      { name: "C'", pos: new THREE.Vector3(sx, hy, cz) },
    ];
  }
  if (kind === 'sphere') {
    return [
      {
        name: 'O',
        pos: new THREE.Vector3(0, 0, 0),
        labelOffset: new THREE.Vector3(0.16, 0.16, 0),
      },
    ];
  }
  const r = 0.82;
  return [
    { name: 'P', pos: new THREE.Vector3(0, r, 0) },
    { name: 'A', pos: new THREE.Vector3(-r, 0, 0) },
    { name: 'B', pos: new THREE.Vector3(0, 0, r) },
    { name: 'C', pos: new THREE.Vector3(r, 0, 0) },
    { name: 'D', pos: new THREE.Vector3(0, 0, -r) },
    { name: 'Q', pos: new THREE.Vector3(0, -r, 0) },
  ];
}

function buildShapeGeometry(kind: ShapeKind): THREE.BufferGeometry {
  if (kind === 'pyramid') {
    return buildPyramidGeometry();
  }
  if (kind === 'cube') {
    return new THREE.BoxGeometry(1.12, 1.12, 1.12);
  }
  if (kind === 'prism') {
    return new THREE.CylinderGeometry(0.72, 0.72, 1.25, 3);
  }
  if (kind === 'sphere') {
    return new THREE.SphereGeometry(0.72, 24, 16);
  }
  return new THREE.OctahedronGeometry(0.82, 0);
}

/** Không gian đa vật thể 3D Hologram có 1 vòng rAF duy nhất (frameHook đồng bộ overlay 0 lệch pha). */
export function createHoloScene(
  container: HTMLElement,
  initialTheme: ViewportTheme,
  onSceneChange?: (snapshot: SceneSnapshot) => void,
  onViewSnap?: (event: ViewSnapEvent | null) => void,
  onShapeDeleted?: (snapshot: DeletedShapeSnapshot) => void,
): HoloSceneViewport {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, CAMERA_NEAR, CAMERA_FAR);
  camera.position.set(0, CAMERA_Y, CAMERA_Z);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';

  const vertexLabelLayer = document.createElement('div');
  vertexLabelLayer.className = 'vertex-labels-layer';
  vertexLabelLayer.setAttribute('aria-hidden', 'true');
  container.replaceChildren(renderer.domElement, vertexLabelLayer);

  const ambientLight = new THREE.AmbientLight(0xffffff, 0.94);
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.84);
  keyLight.position.set(4, 6.5, 5);
  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.48);
  rimLight.position.set(-4, -2, -3);
  scene.add(ambientLight, keyLight, rimLight);

  let theme: ViewportTheme = initialTheme;
  let floorVisible = true;
  let vertexLabelsVisible = true;
  let frameHook: ((nowMs: number) => void) | null = null;
  let afterHandHook: ((nowMs: number) => void) | null = null;
  let floorGrid = new THREE.GridHelper(
    14,
    24,
    THEME_PALETTE[theme].gridMain,
    THEME_PALETTE[theme].gridSub,
  );
  floorGrid.position.y = FLOOR_Y - 0.01;
  scene.add(floorGrid);

  const sharedShadowTexture = createShadowTexture();
  const sharedShadowGeom = new THREE.PlaneGeometry(2.1, 2.1);
  const sharedVertexDotGeom = new THREE.SphereGeometry(0.036, 12, 12);
  const handRenderer = createHand3DRenderer(scene, initialTheme);

  let nextSeq = 1;
  let activeId: ObjectId | null = null;
  let hoveredId: ObjectId | null = null;
  let pointerHint: ScreenPoint | null = null;
  let gestureRotatingId: ObjectId | null = null;
  let viewportWidth = 1;
  let viewportHeight = 1;
  let visibleHalfW = 1;
  let visibleHalfH = 1;
  const entities: ShapeEntity[] = [];
  const deletingEntities: ShapeEntity[] = [];

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const raycaster = new THREE.Raycaster();
  const ndcVec = new THREE.Vector2();
  const projVec = new THREE.Vector3();
  const vertexWorldVec = new THREE.Vector3();
  const tempWorldVec = new THREE.Vector3();
  const deltaQuat = new THREE.Quaternion();
  const trackAxis = new THREE.Vector3();
  const probeQuat = { x: 0, y: 0, z: 0, w: 1 };
  const activeCenterBuf = { x: 0, y: 0 };
  const screenCenterBuf = { x: 0, y: 0 };
  const metricsBuf = { fps: 0, activeMoving: false };
  const defaultQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(DEFAULT_ROT_X, DEFAULT_ROT_Y, 0, 'YXZ'),
  );

  let dead = false;
  let rafId = 0;
  let lastFrameMs = performance.now();
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;
  let measuredFps = 0;

  const screenToWorldAtZ0 = (pt: ScreenPoint, out: THREE.Vector3): THREE.Vector3 => {
    return out.set((pt.x * 2 - 1) * visibleHalfW, (1 - pt.y * 2) * visibleHalfH, 0);
  };

  const screenDeltaToWorldX = (dx: number): number => dx * (visibleHalfW * 2);
  const screenDeltaToWorldY = (dy: number): number => -dy * (visibleHalfH * 2);

  const getSnapshot = (): SceneSnapshot => ({
    shapes: entities.map((e) => ({ id: e.id, kind: e.kind, label: e.label })),
    activeId,
    hoveredId,
  });

  const emitSnapshot = (): void => {
    onSceneChange?.(getSnapshot());
  };

  const findEntity = (id: ObjectId | null | undefined): ShapeEntity | undefined => {
    const resolvedId = id ?? activeId;
    if (!resolvedId) {
      return entities[0];
    }
    return entities.find((e) => e.id === resolvedId) ?? entities[0];
  };

  const pickSpawnSlot = (): readonly [number, number] => {
    for (const slot of SPAWN_SLOTS) {
      const occupied = entities.some(
        (e) => Math.hypot(e.targetPosition.x - slot[0], e.targetPosition.y - slot[1]) < 0.75,
      );
      if (!occupied) {
        return slot;
      }
    }
    const offset = ((entities.length % 5) - 2) * 0.55;
    return [offset, 0.35];
  };

  const updateEntityVisuals = (entity: ShapeEntity, isManipulated: boolean): void => {
    const pal = THEME_PALETTE[theme];
    const proxBoost = entity.proximity * 0.06;

    if (isManipulated) {
      entity.edgeMaterial.color.setHex(pal.edgeGrab);
      entity.faceMaterial.color.setHex(pal.faceGrab);
      entity.faceMaterial.opacity = 0.19;
      entity.badgeSprite.visible = true;
    } else if (entity.selected) {
      entity.edgeMaterial.color.setHex(pal.edgeActive);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = (entity.hovered ? 0.16 : 0.13) + proxBoost * 0.5;
      entity.badgeSprite.visible = true;
    } else if (entity.hovered || entity.proximity > 0.35) {
      entity.edgeMaterial.color.setHex(pal.edgeHover);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = 0.12 + proxBoost * 0.4;
      entity.badgeSprite.visible = entity.hovered;
    } else {
      entity.edgeMaterial.color.setHex(pal.edgeIdle);
      entity.faceMaterial.color.setHex(pal.faceIdle);
      entity.faceMaterial.opacity = 0.09;
      entity.badgeSprite.visible = false;
    }

    const heightAboveFloor = Math.max(0.1, entity.position.y - FLOOR_Y);
    const shadowScale = Math.max(0.45, (1.35 - heightAboveFloor * 0.22) * entity.scale);
    const shadowOpacity = Math.max(0.12, Math.min(0.68, 0.72 - heightAboveFloor * 0.18));
    entity.shadowMesh.position.set(entity.position.x, FLOOR_Y, entity.position.z);
    entity.shadowMesh.scale.set(shadowScale, shadowScale, 1);
    entity.shadowMaterial.opacity = shadowOpacity;
  };

  const setActive = (id: ObjectId | null): void => {
    if (activeId === id) {
      return;
    }
    activeId = id;
    for (const e of entities) {
      e.selected = e.id === id;
    }
    emitSnapshot();
  };

  const setHovered = (id: ObjectId | null): void => {
    if (hoveredId === id) {
      return;
    }
    hoveredId = id;
    for (const e of entities) {
      e.hovered = e.id === id;
    }
  };

  const spawnShapeEntity = (
    kind: ShapeKind,
    custom?: {
      readonly id: ObjectId;
      readonly label: string;
      readonly position: readonly [number, number, number];
      readonly quaternion: readonly [number, number, number, number];
      readonly scale: number;
    },
  ): ShapeSummary => {
    const id = custom ? custom.id : kind + '-' + String(nextSeq);
    const sameCount = entities.filter((e) => e.kind === kind).length;
    const baseLabel = SHAPE_LABELS[kind];
    const label = custom
      ? custom.label
      : sameCount === 0
        ? baseLabel
        : baseLabel + ' #' + String(sameCount + 1);
    if (!custom) {
      nextSeq += 1;
    }

    const pal = THEME_PALETTE[theme];
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const meshGeom = buildShapeGeometry(kind);
    geometries.push(meshGeom);
    const faceMaterial = new THREE.MeshPhongMaterial({
      color: pal.faceActive,
      transparent: true,
      opacity: 0.13,
      side: THREE.DoubleSide,
      depthWrite: false,
      shininess: 60,
    });
    materials.push(faceMaterial);
    const hitMesh = new THREE.Mesh(meshGeom, faceMaterial);
    hitMesh.userData.shapeId = id;
    body.add(hitMesh);

    let edgeGeom: THREE.BufferGeometry;
    if (kind === 'sphere') {
      edgeGeom = createSphereWireframeGeometry();
    } else {
      edgeGeom = new THREE.EdgesGeometry(meshGeom, 12);
    }
    geometries.push(edgeGeom);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: pal.edgeActive,
      transparent: true,
      opacity: 1,
    });
    materials.push(edgeMaterial);
    body.add(new THREE.LineSegments(edgeGeom, edgeMaterial));

    const vertexDotMaterial = new THREE.MeshBasicMaterial({
      color: pal.vertexDot,
      transparent: true,
      opacity: 1,
    });
    materials.push(vertexDotMaterial);

    const vertexLabels: VertexLabelEntry[] = [];
    for (const v of buildShapeVertices(kind)) {
      const dotMesh = new THREE.Mesh(sharedVertexDotGeom, vertexDotMaterial);
      dotMesh.position.copy(v.pos);
      body.add(dotMesh);

      const localPos = v.labelOffset
        ? v.pos.clone().add(v.labelOffset)
        : v.pos.clone().addScaledVector(v.pos.clone().normalize(), 0.17);
      const el = document.createElement('span');
      el.className = 'vertex-label';
      el.textContent = v.name;
      el.style.transform = 'translate3d(-999px, -999px, 0) translate(-50%, -50%)';
      vertexLabelLayer.appendChild(el);
      vertexLabels.push({
        localPos,
        el,
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastOpacity: 1,
        visible: true,
      });
    }

    let rightAngleMaterial: THREE.LineBasicMaterial | null = null;
    if (kind === 'pyramid') {
      const raGeom = buildPyramidRightAngleGeometry();
      geometries.push(raGeom);
      rightAngleMaterial = new THREE.LineBasicMaterial({
        color: pal.rightAngle,
        transparent: true,
        opacity: 1,
      });
      materials.push(rightAngleMaterial);
      body.add(new THREE.LineSegments(raGeom, rightAngleMaterial));
    }

    const orbGeom = new THREE.SphereGeometry(0.085, 16, 16);
    geometries.push(orbGeom);
    const contactOrbMaterial = new THREE.MeshBasicMaterial({
      color: pal.edgeGrab,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    materials.push(contactOrbMaterial);
    const contactOrb = new THREE.Mesh(orbGeom, contactOrbMaterial);
    contactOrb.visible = false;
    body.add(contactOrb);

    const shadowMaterial = new THREE.MeshBasicMaterial({
      map: sharedShadowTexture,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    materials.push(shadowMaterial);
    const shadowMesh = new THREE.Mesh(sharedShadowGeom, shadowMaterial);
    shadowMesh.rotation.x = -Math.PI / 2;
    scene.add(shadowMesh);

    const badgeTexture = createBadgeTexture(label, pal.badgeText, pal.badgeBg, '#38BDF8');
    const badgeMaterial = new THREE.SpriteMaterial({
      map: badgeTexture,
      depthTest: false,
      transparent: true,
      opacity: 1,
    });
    materials.push(badgeMaterial);
    const badgeSprite = new THREE.Sprite(badgeMaterial);
    badgeSprite.position.set(0, 1.18, 0);
    badgeSprite.scale.set(1.55, 0.29, 1);
    root.add(badgeSprite);

    const [sx, sy] = pickSpawnSlot();
    const startPos = custom
      ? new THREE.Vector3(custom.position[0], custom.position[1], custom.position[2])
      : new THREE.Vector3(sx, sy, 0);
    const startQuat = custom
      ? new THREE.Quaternion(
          custom.quaternion[0],
          custom.quaternion[1],
          custom.quaternion[2],
          custom.quaternion[3],
        ).normalize()
      : defaultQuat.clone();
    const startScale = custom
      ? Math.min(MAX_SCALE, Math.max(MIN_SCALE, custom.scale))
      : 1;

    root.position.copy(startPos);
    root.scale.setScalar(startScale);
    body.quaternion.copy(startQuat);
    scene.add(root);

    const entity: ShapeEntity = {
      id,
      kind,
      label,
      root,
      body,
      hitMesh,
      faceMaterial,
      edgeMaterial,
      vertexDotMaterial,
      rightAngleMaterial,
      vertexLabels,
      contactOrb,
      contactOrbMaterial,
      shadowMesh,
      shadowMaterial,
      badgeSprite,
      badgeMaterial,
      geometries,
      materials,
      position: startPos.clone(),
      targetPosition: startPos.clone(),
      grabOriginPosition: startPos.clone(),
      grabOffset: new THREE.Vector3(),
      deleteStartPos: startPos.clone(),
      deleteGoalPos: startPos.clone(),
      velocity: new THREE.Vector3(),
      quaternion: startQuat.clone(),
      targetQuaternion: startQuat.clone(),
      snapTargetQuat: startQuat.clone(),
      angularVelocity: new THREE.Vector2(),
      pointerRotateUntilMs: 0,
      lastRotateSpeedRadS: 0,
      lastRotateAtMs: 0,
      accumRotateRad: 0,
      snapArmed: false,
      snapping: false,
      snappedPresetId: null,
      hasGrabAnchor: false,
      hasGrabOrigin: false,
      deleteStartMs: 0,
      deleteStartScale: startScale,
      deleteSpinDir: 1,
      grabPulse: 0,
      proximity: 0,
      scale: startScale,
      targetScale: startScale,
      hovered: false,
      selected: false,
      grabbed: false,
    };
    entities.push(entity);
    setActive(id);
    return { id, kind, label };
  };

  const addShape = (kind: ShapeKind): ShapeSummary => spawnShapeEntity(kind);

  const restoreShape = (snapshot: DeletedShapeSnapshot): ShapeSummary => {
    const existing = entities.find((e) => e.id === snapshot.id);
    if (existing) {
      setActive(existing.id);
      return { id: existing.id, kind: existing.kind, label: existing.label };
    }
    return spawnShapeEntity(snapshot.kind, {
      id: snapshot.id,
      label: snapshot.label,
      position: snapshot.position,
      quaternion: snapshot.quaternion,
      scale: snapshot.scale,
    });
  };

  const disposeEntity = (entity: ShapeEntity): void => {
    scene.remove(entity.root);
    scene.remove(entity.shadowMesh);
    entity.badgeMaterial.map?.dispose();
    for (const v of entity.vertexLabels) {
      v.el.remove();
    }
    for (const g of entity.geometries) {
      g.dispose();
    }
    for (const m of entity.materials) {
      m.dispose();
    }
  };

  const removeSelected = (): void => {
    if (!activeId) {
      return;
    }
    const idx = entities.findIndex((e) => e.id === activeId);
    if (idx === -1) {
      return;
    }
    const removed = entities.splice(idx, 1)[0];
    if (removed) {
      if (gestureRotatingId === removed.id) {
        gestureRotatingId = null;
      }
      disposeEntity(removed);
    }
    if (hoveredId === activeId) {
      hoveredId = null;
    }
    const fallback = entities[Math.max(0, idx - 1)] ?? entities[0] ?? null;
    activeId = fallback ? fallback.id : null;
    for (const e of entities) {
      e.selected = e.id === activeId;
    }
    emitSnapshot();
  };

  const resetScene = (): void => {
    entities.forEach((entity, idx) => {
      const slot = SPAWN_SLOTS[idx % SPAWN_SLOTS.length] ?? [0, 0];
      entity.targetPosition.set(slot[0], slot[1], 0);
      entity.velocity.set(0, 0, 0);
      entity.targetQuaternion.copy(defaultQuat);
      entity.snapTargetQuat.copy(defaultQuat);
      entity.angularVelocity.set(0, 0);
      entity.pointerRotateUntilMs = 0;
      entity.lastRotateSpeedRadS = 0;
      entity.lastRotateAtMs = 0;
      entity.accumRotateRad = 0;
      entity.snapArmed = false;
      entity.snapping = false;
      entity.snappedPresetId = null;
      entity.targetScale = 1;
      entity.grabbed = false;
      entity.hasGrabAnchor = false;
      entity.contactOrb.visible = false;
    });
    onViewSnap?.(null);
  };

  const rotateEntityByDrag = (
    entity: ShapeEntity,
    dx: number,
    dy: number,
    radPerUnit: number,
  ): number => {
    const len = Math.hypot(dx, dy);
    if (len <= 0) {
      return 0;
    }
    const angleRad = len * radPerUnit;
    trackAxis.set(dy / len, dx / len, 0);
    deltaQuat.setFromAxisAngle(trackAxis, angleRad);
    entity.targetQuaternion.premultiply(deltaQuat).normalize();
    return angleRad;
  };

  const recordEntityRotateStep = (entity: ShapeEntity, stepRad: number, sampleNowMs: number): void => {
    if (entity.lastRotateAtMs <= 0 || sampleNowMs - entity.lastRotateAtMs > ROTATE_SPEED_DECAY_MS) {
      entity.lastRotateSpeedRadS = 0;
      entity.accumRotateRad = 0;
      entity.lastRotateAtMs = sampleNowMs;
      return;
    }
    entity.accumRotateRad += stepRad;
    const dtSec = (sampleNowMs - entity.lastRotateAtMs) / 1000;
    if (dtSec < ROTATE_SPEED_MIN_DT_SEC) {
      return;
    }
    const instSpeed = entity.accumRotateRad / dtSec;
    entity.lastRotateSpeedRadS =
      entity.lastRotateSpeedRadS > 0
        ? entity.lastRotateSpeedRadS * (1 - ROTATE_SPEED_EMA_ALPHA) +
          instSpeed * ROTATE_SPEED_EMA_ALPHA
        : instSpeed;
    entity.accumRotateRad = 0;
    entity.lastRotateAtMs = sampleNowMs;
  };

  const rebuildFloorGrid = (): void => {
    scene.remove(floorGrid);
    floorGrid.geometry.dispose();
    if (Array.isArray(floorGrid.material)) {
      floorGrid.material.forEach((m) => m.dispose());
    } else {
      floorGrid.material.dispose();
    }
    floorGrid = new THREE.GridHelper(
      14,
      24,
      THEME_PALETTE[theme].gridMain,
      THEME_PALETTE[theme].gridSub,
    );
    floorGrid.position.y = FLOOR_Y - 0.01;
    floorGrid.visible = floorVisible;
    scene.add(floorGrid);
  };

  const resize = (): void => {
    viewportWidth = Math.max(1, container.clientWidth);
    viewportHeight = Math.max(1, container.clientHeight);
    camera.aspect = viewportWidth / viewportHeight;
    camera.updateProjectionMatrix();
    const vFovRad = (CAMERA_FOV_DEG * Math.PI) / 180;
    visibleHalfH = Math.tan(vFovRad / 2) * CAMERA_Z;
    visibleHalfW = visibleHalfH * Math.max(0.5, camera.aspect);
    renderer.setSize(viewportWidth, viewportHeight, false);
  };
  resize();

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container);

  const tick = (nowMs: number): void => {
    if (dead) {
      return;
    }
    rafId = requestAnimationFrame(tick);

    const dt = Math.min(MAX_DT_SEC, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    const reduceMotion = reducedMotionQuery.matches;

    // Pha 1: Chạy hook nhận diện tay / đẩy frame trước khi dựng tay 3D.
    frameHook?.(nowMs);

    // Pha 2: Cập nhật bàn tay 3D đúng 1 lần duy nhất mỗi frame rAF cho cả Worker và Main.
    handRenderer.update(nowMs, dt, camera, reduceMotion);

    fpsFrames += 1;
    if (nowMs - fpsWindowStart >= FPS_WINDOW_MS) {
      measuredFps = (fpsFrames * 1000) / (nowMs - fpsWindowStart);
      fpsFrames = 0;
      fpsWindowStart = nowMs;
    }

    const posAlpha = reduceMotion ? 1 : 1 - Math.exp(-POS_DAMPING * dt);
    const rotAlpha = reduceMotion ? 1 : 1 - Math.exp(-ROT_DAMPING * dt);
    const scaleAlpha = reduceMotion ? 1 : 1 - Math.exp(-SCALE_DAMPING * dt);
    const limitX = Math.max(0.8, visibleHalfW - BOUNDARY_MARGIN);
    const limitY = Math.max(0.7, visibleHalfH - BOUNDARY_MARGIN);

    let manipulatedId: ObjectId | null = gestureRotatingId;
    if (manipulatedId === null) {
      for (const entity of entities) {
        if (entity.grabbed || nowMs < entity.pointerRotateUntilMs) {
          manipulatedId = entity.id;
          break;
        }
      }
    }
    const shouldDimOtherLabels = entities.length > 1 && manipulatedId !== null;

    for (const entity of entities) {
      if (!reduceMotion && entity.velocity.lengthSq() > SLIDE_STOP_EPSILON * SLIDE_STOP_EPSILON) {
        entity.targetPosition.addScaledVector(entity.velocity, dt);
        entity.velocity.multiplyScalar(Math.exp(-SLIDE_DAMPING * dt));

        if (entity.targetPosition.x > limitX) {
          entity.targetPosition.x = limitX;
          entity.velocity.x = -Math.abs(entity.velocity.x) * BOUNDARY_BOUNCE;
        } else if (entity.targetPosition.x < -limitX) {
          entity.targetPosition.x = -limitX;
          entity.velocity.x = Math.abs(entity.velocity.x) * BOUNDARY_BOUNCE;
        }
        if (entity.targetPosition.y > limitY) {
          entity.targetPosition.y = limitY;
          entity.velocity.y = -Math.abs(entity.velocity.y) * BOUNDARY_BOUNCE;
        } else if (entity.targetPosition.y < -limitY) {
          entity.targetPosition.y = -limitY;
          entity.velocity.y = Math.abs(entity.velocity.y) * BOUNDARY_BOUNCE;
        }
      } else {
        entity.velocity.set(0, 0, 0);
        entity.targetPosition.x = Math.min(limitX, Math.max(-limitX, entity.targetPosition.x));
        entity.targetPosition.y = Math.min(limitY, Math.max(-limitY, entity.targetPosition.y));
      }

      if (!reduceMotion && entity.angularVelocity.length() > SPIN_STOP_EPSILON) {
        rotateEntityByDrag(entity, entity.angularVelocity.x * dt, entity.angularVelocity.y * dt, 1);
        entity.angularVelocity.multiplyScalar(Math.exp(-SPIN_DAMPING * dt));
      } else {
        entity.angularVelocity.set(0, 0);
      }

      const isActivelyRotated =
        gestureRotatingId === entity.id || nowMs < entity.pointerRotateUntilMs || entity.grabbed;
      if (!isActivelyRotated && entity.snapArmed) {
        const spinSpeed = entity.angularVelocity.length();
        if (spinSpeed <= SPIN_STOP_EPSILON) {
          const checkNowMs = performance.now();
          const releaseSpeed =
            checkNowMs - entity.lastRotateAtMs > ROTATE_SPEED_DECAY_MS
              ? 0
              : entity.lastRotateSpeedRadS;
          if (!shouldAllowMagneticViewSnap(releaseSpeed)) {
            entity.snapArmed = false;
          } else {
            probeQuat.x = entity.targetQuaternion.x;
            probeQuat.y = entity.targetQuaternion.y;
            probeQuat.z = entity.targetQuaternion.z;
            probeQuat.w = entity.targetQuaternion.w;
            const match = findMagneticViewSnap(
              probeQuat,
              SGK_VIEW_PRESETS,
              VIEW_SNAP_THRESHOLD_DEG,
            );
            if (match !== null) {
              entity.angularVelocity.set(0, 0);
              entity.snapTargetQuat.set(
                match.quaternion.x,
                match.quaternion.y,
                match.quaternion.z,
                match.quaternion.w,
              );
              entity.snapping = true;
              entity.snapArmed = false;
              if (entity.snappedPresetId !== match.preset.id) {
                entity.snappedPresetId = match.preset.id;
                onViewSnap?.({
                  shapeId: entity.id,
                  shapeLabel: entity.label,
                  presetId: match.preset.id,
                  presetLabel: match.preset.label,
                  angleDeg: match.angleDeg,
                });
              }
            } else {
              entity.snapArmed = false;
            }
          }
        }
      }

      entity.position.lerp(entity.targetPosition, posAlpha);
      entity.root.position.copy(entity.position);

      if (entity.snapping) {
        const snapAlpha = reduceMotion ? 1 : 1 - Math.exp(-SNAP_SLERP_DAMPING * dt);
        entity.targetQuaternion.slerp(entity.snapTargetQuat, snapAlpha);
        entity.quaternion.slerp(entity.snapTargetQuat, snapAlpha);
        if (1 - Math.abs(entity.quaternion.dot(entity.snapTargetQuat)) < 1e-6) {
          entity.quaternion.copy(entity.snapTargetQuat);
          entity.targetQuaternion.copy(entity.snapTargetQuat);
          entity.snapping = false;
        }
      } else {
        entity.quaternion.slerp(entity.targetQuaternion, rotAlpha);
      }
      entity.body.quaternion.copy(entity.quaternion);

      if (entity.grabPulse > 0.005) {
        entity.grabPulse *= Math.exp(-PULSE_DECAY_RATE * dt);
      } else {
        entity.grabPulse = 0;
      }

      if (Math.abs(entity.targetScale - entity.scale) > 1e-4) {
        entity.scale += (entity.targetScale - entity.scale) * scaleAlpha;
      }
      const visualScale =
        entity.scale * (1 + (reduceMotion ? 0 : entity.grabPulse * GRAB_SCALE_BOOST));
      entity.root.scale.setScalar(visualScale);

      if (pointerHint) {
        projVec.copy(entity.position).project(camera);
        const sx = (projVec.x + 1) / 2;
        const sy = (1 - projVec.y) / 2;
        const dist = Math.hypot(pointerHint.x - sx, pointerHint.y - sy);
        entity.proximity = Math.max(0, 1 - dist / PROXIMITY_RADIUS);
      } else {
        entity.proximity = 0;
      }

      const isManipulated = isActivelyRotated;
      updateEntityVisuals(entity, isManipulated);

      if (vertexLabelsVisible && viewportWidth > 0 && viewportHeight > 0) {
        const targetOpacity =
          shouldDimOtherLabels && entity.id !== manipulatedId ? INACTIVE_VERTEX_LABEL_OPACITY : 1;
        for (const lbl of entity.vertexLabels) {
          vertexWorldVec
            .copy(lbl.localPos)
            .applyQuaternion(entity.quaternion)
            .multiplyScalar(visualScale)
            .add(entity.position)
            .project(camera);
          if (vertexWorldVec.z < -1 || vertexWorldVec.z > 1) {
            if (lbl.visible) {
              lbl.el.style.display = 'none';
              lbl.visible = false;
            }
            continue;
          }
          if (!lbl.visible) {
            lbl.el.style.display = '';
            lbl.visible = true;
          }
          const px = (vertexWorldVec.x * 0.5 + 0.5) * viewportWidth;
          const py = (-vertexWorldVec.y * 0.5 + 0.5) * viewportHeight;
          if (
            !Number.isFinite(lbl.lastX) ||
            Math.abs(px - lbl.lastX) >= VERTEX_LABEL_DIRTY_PX ||
            Math.abs(py - lbl.lastY) >= VERTEX_LABEL_DIRTY_PX
          ) {
            lbl.el.style.transform =
              'translate3d(' +
              px.toFixed(1) +
              'px, ' +
              py.toFixed(1) +
              'px, 0) translate(-50%, -50%)';
            lbl.lastX = px;
            lbl.lastY = py;
          }
          if (Math.abs(targetOpacity - lbl.lastOpacity) > 0.01) {
            lbl.el.style.opacity = String(targetOpacity);
            lbl.lastOpacity = targetOpacity;
          }
        }
      }
    }

    // Pha 3b: Cập nhật hiệu ứng hút xoáy xóa góc (240 ms, Zero-GC) và giải phóng GPU khi kết thúc.
    if (deletingEntities.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < deletingEntities.length; i += 1) {
        const entity = deletingEntities[i];
        if (!entity) {
          continue;
        }
        const rawU = (nowMs - entity.deleteStartMs) / DELETE_ANIM_DURATION_MS;
        if (reduceMotion || rawU >= 1) {
          disposeEntity(entity);
          continue;
        }
        const u = Math.max(0, rawU);
        const ease = u * u * (3 - 2 * u);
        const fade = Math.max(0, 1 - ease);

        entity.position.lerpVectors(entity.deleteStartPos, entity.deleteGoalPos, ease);
        entity.root.position.copy(entity.position);

        trackAxis.set(0, 0, 1);
        deltaQuat.setFromAxisAngle(trackAxis, entity.deleteSpinDir * DELETE_VORTEX_SPIN_RAD_S * dt);
        entity.quaternion.premultiply(deltaQuat).normalize();
        entity.body.quaternion.copy(entity.quaternion);

        entity.root.scale.setScalar(Math.max(0.001, entity.deleteStartScale * fade));
        entity.faceMaterial.opacity = 0.18 * fade;
        entity.edgeMaterial.opacity = fade;
        entity.vertexDotMaterial.opacity = fade;
        if (entity.rightAngleMaterial) {
          entity.rightAngleMaterial.opacity = fade;
        }
        entity.badgeMaterial.opacity = fade;
        entity.shadowMaterial.opacity = 0.45 * fade;

        deletingEntities[writeIdx] = entity;
        writeIdx += 1;
      }
      deletingEntities.length = writeIdx;
    }

    // Pha 4: Vẽ HUD 2D sau khi cả tay 2D lẫn vị trí hình 3D đã cập nhật trong cùng frame.
    afterHandHook?.(nowMs);

    renderer.render(scene, camera);
  };

  addShape('pyramid');
  addShape('cube');
  setActive(entities[0]?.id ?? null);
  handRenderer.warmUp(renderer, camera);

  rafId = requestAnimationFrame(tick);

  return {
    addShape,
    restoreShape,
    removeSelected,
    resetScene,

    selectShape(id: ObjectId): void {
      if (entities.some((e) => e.id === id)) {
        setActive(id);
      }
    },

    setPointerHint(point: ScreenPoint | null): void {
      pointerHint = point;
    },

    setRotationSession(targetId: ObjectId | null): void {
      gestureRotatingId = targetId;
      if (targetId !== null) {
        const entity = entities.find((e) => e.id === targetId);
        if (entity) {
          entity.snapping = false;
        }
      }
    },

    setHandFrame(input: HandFrameBufferInput | null): void {
      handRenderer.setHandFrame(input);
    },

    setArCameraMode(active: boolean): void {
      handRenderer.setArCameraMode(active);
    },

    getHandTelemetry(): RenderedHandTelemetry {
      return handRenderer.getTelemetry();
    },

    setStudioFloorVisible(visible: boolean): void {
      floorVisible = visible;
      floorGrid.visible = visible;
    },

    setVertexLabelsVisible(visible: boolean): void {
      vertexLabelsVisible = visible;
      vertexLabelLayer.style.display = visible ? '' : 'none';
    },

    setFrameHook(
      beforeHandHook: ((nowMs: number) => void) | null,
      nextAfterHandHook?: ((nowMs: number) => void) | null,
    ): void {
      frameHook = beforeHandHook;
      afterHandHook = nextAfterHandHook ?? null;
    },

    pickAtClientPoint(clientX: number, clientY: number): ObjectId | null {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const nx = (clientX - rect.left) / rect.width;
      const ny = (clientY - rect.top) / rect.height;
      ndcVec.set(nx * 2 - 1, 1 - ny * 2);
      raycaster.setFromCamera(ndcVec, camera);
      const meshes = entities.map((e) => e.hitMesh);
      const hit = raycaster.intersectObjects(meshes, false)[0];
      const hitId = hit?.object.userData.shapeId;
      if (typeof hitId === 'string') {
        setActive(hitId);
        return hitId;
      }
      return null;
    },

    getProjectedTargets(): readonly SceneTarget[] {
      camera.updateMatrixWorld();
      return entities.map((entity) => {
        projVec.copy(entity.position).project(camera);
        return {
          id: entity.id,
          x: (projVec.x + 1) / 2,
          y: (1 - projVec.y) / 2,
          radius: Math.min(0.24, Math.max(0.11, MAGNETIC_BASE_RADIUS * entity.scale)),
        };
      });
    },

    getSnapshot,

    getActiveScreenCenter(): ScreenPoint | null {
      const entity = findEntity(activeId);
      if (!entity) {
        return null;
      }
      projVec.copy(entity.position).project(camera);
      activeCenterBuf.x = (projVec.x + 1) / 2;
      activeCenterBuf.y = (1 - projVec.y) / 2;
      return activeCenterBuf;
    },

    getScreenCenter(id: ObjectId | null | undefined): ScreenPoint | null {
      const entity = findEntity(id);
      if (!entity) {
        return null;
      }
      projVec.copy(entity.position).project(camera);
      screenCenterBuf.x = (projVec.x + 1) / 2;
      screenCenterBuf.y = (1 - projVec.y) / 2;
      return screenCenterBuf;
    },

    applyCommand(cmd: Command): void {
      switch (cmd.kind) {
        case 'hover':
          setHovered(cmd.id);
          return;
        case 'select':
          setActive(cmd.id);
          return;
        case 'grab': {
          const entity = findEntity(cmd.id);
          if (entity) {
            setActive(entity.id);
            entity.grabbed = true;
            entity.grabPulse = 1;
            entity.velocity.set(0, 0, 0);
            entity.angularVelocity.set(0, 0);
            const limitX = Math.max(0.8, visibleHalfW - BOUNDARY_MARGIN);
            const limitY = Math.max(0.7, visibleHalfH - BOUNDARY_MARGIN);
            entity.grabOriginPosition.set(
              Math.min(limitX, Math.max(-limitX, entity.position.x)),
              Math.min(limitY, Math.max(-limitY, entity.position.y)),
              entity.position.z,
            );
            entity.hasGrabOrigin = true;
            const firstPt = cmd.points[0];
            if (firstPt) {
              const worldPt = screenToWorldAtZ0(firstPt, tempWorldVec);
              entity.grabOffset.copy(entity.position).sub(worldPt);
              entity.hasGrabAnchor = true;

              ndcVec.set(firstPt.x * 2 - 1, 1 - firstPt.y * 2);
              raycaster.setFromCamera(ndcVec, camera);
              const hit = raycaster.intersectObject(entity.hitMesh, false)[0];
              if (hit) {
                tempWorldVec.copy(hit.point);
                entity.contactOrb.position.copy(entity.body.worldToLocal(tempWorldVec));
                entity.contactOrb.visible = true;
              }
            }
          }
          return;
        }
        case 'release': {
          const releaseNowMs = performance.now();
          for (const e of entities) {
            if (!cmd.id || e.id === cmd.id) {
              e.grabbed = false;
              e.hasGrabAnchor = false;
              e.contactOrb.visible = false;
              e.pointerRotateUntilMs = 0;
              e.accumRotateRad = 0;
              if (cmd.releaseSpeed !== undefined) {
                if (!shouldAllowMagneticViewSnap(cmd.releaseSpeed)) {
                  e.snapArmed = false;
                  e.snapping = false;
                }
              } else if (
                e.angularVelocity.length() > SPIN_STOP_EPSILON ||
                (releaseNowMs - e.lastRotateAtMs <= ROTATE_SPEED_DECAY_MS &&
                  !shouldAllowMagneticViewSnap(e.lastRotateSpeedRadS))
              ) {
                e.snapArmed = false;
                e.snapping = false;
              }
            }
          }
          return;
        }
        case 'move': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.velocity.set(0, 0, 0);
            if (cmd.to && entity.hasGrabAnchor) {
              const worldTo = screenToWorldAtZ0(cmd.to, tempWorldVec);
              entity.targetPosition.set(
                worldTo.x + entity.grabOffset.x,
                worldTo.y + entity.grabOffset.y,
                0,
              );
            } else {
              entity.targetPosition.x += screenDeltaToWorldX(cmd.dx);
              entity.targetPosition.y += screenDeltaToWorldY(cmd.dy);
            }
          }
          return;
        }
        case 'flick': {
          const entity = findEntity(cmd.id);
          if (entity && !reducedMotionQuery.matches) {
            entity.grabbed = false;
            entity.hasGrabAnchor = false;
            entity.contactOrb.visible = false;
            entity.velocity
              .set(
                screenDeltaToWorldX(cmd.vx) * FLICK_WORLD_GAIN,
                screenDeltaToWorldY(cmd.vy) * FLICK_WORLD_GAIN,
                0,
              )
              .clampLength(0, MAX_SLIDE_SPEED);
          }
          return;
        }
        case 'rotate': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.angularVelocity.set(0, 0);
            entity.snapArmed = true;
            entity.snapping = false;
            if (entity.snappedPresetId !== null) {
              entity.snappedPresetId = null;
              onViewSnap?.(null);
            }
            const sampleNowMs = performance.now();
            if (gestureRotatingId === null) {
              entity.pointerRotateUntilMs = lastFrameMs + POINTER_ROTATE_HOLD_MS;
            }
            const stepRad = rotateEntityByDrag(entity, cmd.dx, cmd.dy, ROTATE_GAIN_RAD);
            recordEntityRotateStep(entity, stepRad, sampleNowMs);
          }
          return;
        }
        case 'spin': {
          const entity = findEntity(cmd.id);
          if (entity && !reducedMotionQuery.matches) {
            entity.snapArmed = false;
            entity.snapping = false;
            entity.angularVelocity
              .set(cmd.velocity, cmd.velocityY ?? 0)
              .multiplyScalar(SPIN_GAIN_RAD_S)
              .clampLength(0, MAX_SPIN_RAD_S);
          }
          return;
        }
        case 'transform': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.velocity.set(0, 0, 0);
            entity.angularVelocity.set(0, 0);
            entity.snapArmed = true;
            entity.snapping = false;
            if (entity.snappedPresetId !== null) {
              entity.snappedPresetId = null;
              onViewSnap?.(null);
            }
            const { x, y, z, w } = cmd.rotation;
            const stepRad = 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w));
            recordEntityRotateStep(entity, stepRad, performance.now());
            entity.targetQuaternion.premultiply(deltaQuat.set(x, y, z, w)).normalize();
            entity.targetScale = Math.min(
              MAX_SCALE,
              Math.max(MIN_SCALE, entity.targetScale * cmd.factor),
            );
            entity.targetPosition.x += screenDeltaToWorldX(cmd.panX);
            entity.targetPosition.y += screenDeltaToWorldY(cmd.panY);
          }
          return;
        }
        case 'zoom': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.targetScale = Math.min(
              MAX_SCALE,
              Math.max(MIN_SCALE, entity.targetScale * cmd.factor),
            );
          }
          return;
        }
        case 'delete': {
          const idx = entities.findIndex((e) => e.id === cmd.id);
          if (idx === -1) {
            return;
          }
          const removed = entities.splice(idx, 1)[0];
          if (!removed) {
            return;
          }
          const restorePos = removed.hasGrabOrigin ? removed.grabOriginPosition : removed.position;
          const snapshot: DeletedShapeSnapshot = {
            id: removed.id,
            kind: removed.kind,
            label: removed.label,
            position: [restorePos.x, restorePos.y, restorePos.z],
            quaternion: [
              removed.targetQuaternion.x,
              removed.targetQuaternion.y,
              removed.targetQuaternion.z,
              removed.targetQuaternion.w,
            ],
            scale: removed.targetScale,
          };

          if (gestureRotatingId === removed.id) {
            gestureRotatingId = null;
          }
          if (hoveredId === removed.id) {
            hoveredId = null;
          }
          if (activeId === removed.id) {
            const fallback = entities[Math.max(0, idx - 1)] ?? entities[0] ?? null;
            activeId = fallback ? fallback.id : null;
            for (const e of entities) {
              e.selected = e.id === activeId;
            }
          }

          removed.grabbed = false;
          removed.hasGrabAnchor = false;
          removed.contactOrb.visible = false;
          for (const v of removed.vertexLabels) {
            v.el.style.display = 'none';
            v.visible = false;
          }

          if (reducedMotionQuery.matches) {
            disposeEntity(removed);
          } else {
            removed.deleteStartPos.copy(removed.position);
            screenToWorldAtZ0(
              { x: cmd.corner === 'bottom_left' ? 0.06 : 0.94, y: 0.88 },
              removed.deleteGoalPos,
            );
            removed.deleteStartMs = lastFrameMs;
            removed.deleteStartScale = Math.max(0.1, removed.scale);
            removed.deleteSpinDir = cmd.corner === 'bottom_left' ? 1 : -1;
            deletingEntities.push(removed);
          }

          emitSnapshot();
          onShapeDeleted?.(snapshot);
          return;
        }
        case 'brake': {
          for (const e of entities) {
            if (!cmd.id || e.id === cmd.id) {
              e.velocity.set(0, 0, 0);
              e.angularVelocity.set(0, 0);
              e.snapArmed = false;
              e.snapping = false;
              e.targetPosition.copy(e.position);
              e.targetQuaternion.copy(e.quaternion);
            }
          }
          return;
        }
        default:
          return;
      }
    },

    setTheme(nextTheme: ViewportTheme): void {
      theme = nextTheme;
      handRenderer.setTheme(nextTheme);
      rebuildFloorGrid();
      const pal = THEME_PALETTE[theme];
      for (const entity of entities) {
        entity.vertexDotMaterial.color.setHex(pal.vertexDot);
        entity.rightAngleMaterial?.color.setHex(pal.rightAngle);
        entity.badgeMaterial.map?.dispose();
        entity.badgeMaterial.map = createBadgeTexture(
          entity.label,
          pal.badgeText,
          pal.badgeBg,
          theme === 'dark' ? '#38BDF8' : '#0B6E99',
        );
        entity.badgeMaterial.needsUpdate = true;
      }
    },

    getMetrics(): ViewportMetrics {
      const activeMoving = entities.some(
        (e) =>
          e.velocity.lengthSq() > SLIDE_STOP_EPSILON * SLIDE_STOP_EPSILON ||
          e.angularVelocity.length() > SPIN_STOP_EPSILON,
      );
      metricsBuf.fps = measuredFps;
      metricsBuf.activeMoving = activeMoving;
      return metricsBuf;
    },

    dispose(): void {
      dead = true;
      frameHook = null;
      afterHandHook = null;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      for (const entity of entities) {
        disposeEntity(entity);
      }
      entities.length = 0;
      for (const entity of deletingEntities) {
        disposeEntity(entity);
      }
      deletingEntities.length = 0;
      scene.remove(floorGrid);
      floorGrid.geometry.dispose();
      if (Array.isArray(floorGrid.material)) {
        floorGrid.material.forEach((m) => m.dispose());
      } else {
        floorGrid.material.dispose();
      }
      sharedShadowGeom.dispose();
      sharedShadowTexture.dispose();
      sharedVertexDotGeom.dispose();
      handRenderer.dispose();
      renderer.dispose();
      container.replaceChildren();
    },
  };
}
