// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';
import type { Command, ObjectId, SceneTarget, ScreenPoint } from '@jld/gesture-engine';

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

export interface HoloSceneViewport {
  readonly addShape: (kind: ShapeKind) => ShapeSummary;
  readonly removeSelected: () => void;
  readonly resetScene: () => void;
  readonly selectShape: (id: ObjectId) => void;
  readonly pickAtClientPoint: (clientX: number, clientY: number) => ObjectId | null;
  readonly setPointerHint: (point: ScreenPoint | null) => void;
  readonly setStudioFloorVisible: (visible: boolean) => void;
  readonly setVertexLabelsVisible: (visible: boolean) => void;
  readonly setFrameHook: (hook: ((nowMs: number) => void) | null) => void;
  readonly getProjectedTargets: () => readonly SceneTarget[];
  readonly getSnapshot: () => SceneSnapshot;
  readonly getActiveScreenCenter: () => ScreenPoint | null;
  readonly applyCommand: (cmd: Command) => void;
  readonly setTheme: (theme: ViewportTheme) => void;
  readonly getMetrics: () => ViewportMetrics;
  readonly dispose: () => void;
}

const MAX_PIXEL_RATIO = 2;
const CAMERA_FOV_DEG = 44;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 60;
const CAMERA_Z = 6.2;
const CAMERA_Y = 0.2;
const FLOOR_Y = -1.78;

const DEFAULT_ROT_X = 0.34;
const DEFAULT_ROT_Y = -0.58;
const ROTATE_GAIN_RAD = 5.6;
const SPIN_GAIN_RAD_S = 3.5;
const MAX_SPIN_RAD_S = 9.5;
const SPIN_DAMPING = 1.1;
const SPIN_STOP_EPSILON = 0.015;

// Độ bám cực nhạy theo thời gian thực (đạt ~95% trong < 50ms ở 60–144 FPS, không trễ tay).
const POS_DAMPING = 55;
const ROT_DAMPING = 55;
const SCALE_DAMPING = 34;
const PULSE_DECAY_RATE = 12;
const GRAB_SCALE_BOOST = 0.06;
const PROXIMITY_RADIUS = 0.32;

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
    edgeIdle: 0xcbd8f5,
    edgeHover: 0x38bdf8,
    edgeActive: 0x34d399,
    edgeGrab: 0xffc857,
    faceIdle: 0x3b82f6,
    faceActive: 0x38bdf8,
    faceGrab: 0xffc857,
    ringActive: 0x34d399,
    ringHover: 0x38bdf8,
    ringGrab: 0xffc857,
    vertexDot: 0xf8fafc,
    rightAngle: 0xffc857,
    vertexText: '#F8FAFC',
    vertexHalo: 'rgba(14, 19, 32, 0.88)',
    vertexRing: '#38BDF8',
    gridMain: 0x2a3f63,
    gridSub: 0x18253d,
    badgeText: '#EEF2FF',
    badgeBg: 'rgba(14, 19, 32, 0.86)',
  },
  light: {
    edgeIdle: 0x1e293b,
    edgeHover: 0x0284c7,
    edgeActive: 0x146c3a,
    edgeGrab: 0xb45309,
    faceIdle: 0x0284c7,
    faceActive: 0x0b6e99,
    faceGrab: 0xd97706,
    ringActive: 0x146c3a,
    ringHover: 0x0284c7,
    ringGrab: 0xb45309,
    vertexDot: 0x0f172a,
    rightAngle: 0xb45309,
    vertexText: '#0F172A',
    vertexHalo: 'rgba(255, 255, 255, 0.94)',
    vertexRing: '#0284C7',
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
  readonly name: string;
  readonly material: THREE.SpriteMaterial;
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
  readonly vertexLabelsGroup: THREE.Group;
  readonly vertexLabels: readonly VertexLabelEntry[];
  readonly ringMesh: THREE.Mesh;
  readonly ringMaterial: THREE.MeshBasicMaterial;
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
  readonly grabOffset: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly targetQuaternion: THREE.Quaternion;
  readonly angularVelocity: THREE.Vector2;
  hasGrabAnchor: boolean;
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

function createVertexLabelTexture(
  name: string,
  textColor: string,
  haloColor: string,
  ringColor: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    ctx.beginPath();
    ctx.arc(64, 64, 48, 0, Math.PI * 2);
    ctx.fillStyle = haloColor;
    ctx.fill();
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.font =
      name.length > 1
        ? '700 54px "Be Vietnam Pro", system-ui, sans-serif'
        : '700 62px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, 64, 66);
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
  container.replaceChildren(renderer.domElement);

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

  let nextSeq = 1;
  let activeId: ObjectId | null = null;
  let hoveredId: ObjectId | null = null;
  let pointerHint: ScreenPoint | null = null;
  const entities: ShapeEntity[] = [];

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const raycaster = new THREE.Raycaster();
  const ndcVec = new THREE.Vector2();
  const projVec = new THREE.Vector3();
  const deltaQuat = new THREE.Quaternion();
  const trackAxis = new THREE.Vector3();
  const defaultQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(DEFAULT_ROT_X, DEFAULT_ROT_Y, 0, 'YXZ'),
  );

  let dead = false;
  let rafId = 0;
  let lastFrameMs = performance.now();
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;
  let measuredFps = 0;

  const getVisibleHalfExtents = (): { readonly halfW: number; readonly halfH: number } => {
    const vFovRad = (CAMERA_FOV_DEG * Math.PI) / 180;
    const halfH = Math.tan(vFovRad / 2) * CAMERA_Z;
    const halfW = halfH * Math.max(0.5, camera.aspect);
    return { halfW, halfH };
  };

  const screenToWorldAtZ0 = (pt: ScreenPoint): THREE.Vector3 => {
    const { halfW, halfH } = getVisibleHalfExtents();
    return new THREE.Vector3((pt.x * 2 - 1) * halfW, (1 - pt.y * 2) * halfH, 0);
  };

  const screenDeltaToWorld = (dx: number, dy: number): { readonly wx: number; readonly wy: number } => {
    const { halfW, halfH } = getVisibleHalfExtents();
    return { wx: dx * (halfW * 2), wy: -dy * (halfH * 2) };
  };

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

  const updateEntityVisuals = (entity: ShapeEntity, timeSec: number): void => {
    const pal = THEME_PALETTE[theme];
    const pulse = reducedMotionQuery.matches ? 1 : 0.88 + 0.12 * Math.sin(timeSec * 4.5);
    const proxBoost = entity.proximity * 0.1;

    if (entity.grabbed) {
      entity.edgeMaterial.color.setHex(pal.edgeGrab);
      entity.faceMaterial.color.setHex(pal.faceGrab);
      entity.faceMaterial.opacity = 0.3;
      entity.ringMaterial.color.setHex(pal.ringGrab);
      entity.ringMaterial.opacity = 0.92 * pulse;
      entity.ringMesh.visible = true;
      entity.badgeSprite.visible = true;
    } else if (entity.selected) {
      entity.edgeMaterial.color.setHex(pal.edgeActive);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = (entity.hovered ? 0.24 : 0.17) + proxBoost;
      entity.ringMaterial.color.setHex(pal.ringActive);
      entity.ringMaterial.opacity = Math.min(0.95, (0.7 + entity.proximity * 0.25) * pulse);
      entity.ringMesh.visible = true;
      entity.badgeSprite.visible = true;
    } else if (entity.hovered || entity.proximity > 0.35) {
      entity.edgeMaterial.color.setHex(pal.edgeHover);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = 0.14 + proxBoost;
      entity.ringMaterial.color.setHex(pal.ringHover);
      entity.ringMaterial.opacity = Math.min(0.75, (0.35 + entity.proximity * 0.4) * pulse);
      entity.ringMesh.visible = true;
      entity.badgeSprite.visible = entity.hovered;
    } else {
      entity.edgeMaterial.color.setHex(pal.edgeIdle);
      entity.faceMaterial.color.setHex(pal.faceIdle);
      entity.faceMaterial.opacity = 0.11;
      entity.ringMesh.visible = false;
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

  const addShape = (kind: ShapeKind): ShapeSummary => {
    const id = kind + '-' + String(nextSeq);
    const sameCount = entities.filter((e) => e.kind === kind).length;
    const baseLabel = SHAPE_LABELS[kind];
    const label = sameCount === 0 ? baseLabel : baseLabel + ' #' + String(sameCount + 1);
    nextSeq += 1;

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
      opacity: 0.17,
      side: THREE.DoubleSide,
      depthWrite: false,
      shininess: 60,
    });
    materials.push(faceMaterial);
    const hitMesh = new THREE.Mesh(meshGeom, faceMaterial);
    hitMesh.userData.shapeId = id;
    body.add(hitMesh);

    const edgeGeom =
      kind === 'sphere'
        ? new THREE.WireframeGeometry(new THREE.SphereGeometry(0.725, 12, 8))
        : new THREE.EdgesGeometry(meshGeom, 12);
    geometries.push(edgeGeom);
    const edgeMaterial = new THREE.LineBasicMaterial({ color: pal.edgeActive });
    materials.push(edgeMaterial);
    body.add(new THREE.LineSegments(edgeGeom, edgeMaterial));

    const vertexDotMaterial = new THREE.MeshBasicMaterial({ color: pal.vertexDot });
    materials.push(vertexDotMaterial);
    const vertexLabelsGroup = new THREE.Group();
    vertexLabelsGroup.visible = vertexLabelsVisible;
    body.add(vertexLabelsGroup);

    const vertexLabels: VertexLabelEntry[] = [];
    for (const v of buildShapeVertices(kind)) {
      const dotMesh = new THREE.Mesh(sharedVertexDotGeom, vertexDotMaterial);
      dotMesh.position.copy(v.pos);
      body.add(dotMesh);

      const tex = createVertexLabelTexture(v.name, pal.vertexText, pal.vertexHalo, pal.vertexRing);
      const labelMat = new THREE.SpriteMaterial({
        map: tex,
        depthTest: false,
        transparent: true,
      });
      materials.push(labelMat);
      const sprite = new THREE.Sprite(labelMat);
      sprite.renderOrder = 10;
      if (v.labelOffset) {
        sprite.position.copy(v.pos).add(v.labelOffset);
      } else {
        const dir = v.pos.clone().normalize();
        sprite.position.copy(v.pos).addScaledVector(dir, 0.17);
      }
      sprite.scale.set(0.32, 0.32, 1);
      vertexLabelsGroup.add(sprite);
      vertexLabels.push({ name: v.name, material: labelMat });
    }

    let rightAngleMaterial: THREE.LineBasicMaterial | null = null;
    if (kind === 'pyramid') {
      const raGeom = buildPyramidRightAngleGeometry();
      geometries.push(raGeom);
      rightAngleMaterial = new THREE.LineBasicMaterial({ color: pal.rightAngle });
      materials.push(rightAngleMaterial);
      body.add(new THREE.LineSegments(raGeom, rightAngleMaterial));
    }

    const ringGeom = new THREE.RingGeometry(0.78, 0.9, 48);
    geometries.push(ringGeom);
    const ringMaterial = new THREE.MeshBasicMaterial({
      color: pal.ringActive,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    materials.push(ringMaterial);
    const ringMesh = new THREE.Mesh(ringGeom, ringMaterial);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.position.y = -0.92;
    root.add(ringMesh);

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
    });
    materials.push(badgeMaterial);
    const badgeSprite = new THREE.Sprite(badgeMaterial);
    badgeSprite.position.set(0, 1.18, 0);
    badgeSprite.scale.set(1.55, 0.29, 1);
    root.add(badgeSprite);

    const [sx, sy] = pickSpawnSlot();
    const startPos = new THREE.Vector3(sx, sy, 0);
    root.position.copy(startPos);
    body.quaternion.copy(defaultQuat);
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
      vertexLabelsGroup,
      vertexLabels,
      ringMesh,
      ringMaterial,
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
      grabOffset: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      quaternion: defaultQuat.clone(),
      targetQuaternion: defaultQuat.clone(),
      angularVelocity: new THREE.Vector2(),
      hasGrabAnchor: false,
      grabPulse: 0,
      proximity: 0,
      scale: 1,
      targetScale: 1,
      hovered: false,
      selected: false,
      grabbed: false,
    };
    entities.push(entity);
    setActive(id);
    emitSnapshot();
    return { id, kind, label };
  };

  const disposeEntity = (entity: ShapeEntity): void => {
    scene.remove(entity.root);
    scene.remove(entity.shadowMesh);
    entity.badgeMaterial.map?.dispose();
    for (const v of entity.vertexLabels) {
      v.material.map?.dispose();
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
      entity.angularVelocity.set(0, 0);
      entity.targetScale = 1;
      entity.grabbed = false;
      entity.hasGrabAnchor = false;
      entity.contactOrb.visible = false;
    });
  };

  const rotateEntityByDrag = (
    entity: ShapeEntity,
    dx: number,
    dy: number,
    radPerUnit: number,
  ): void => {
    const len = Math.hypot(dx, dy);
    if (len <= 0) {
      return;
    }
    trackAxis.set(dy / len, dx / len, 0);
    deltaQuat.setFromAxisAngle(trackAxis, len * radPerUnit);
    entity.targetQuaternion.premultiply(deltaQuat).normalize();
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
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  resize();

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container);

  const tick = (nowMs: number): void => {
    if (dead) {
      return;
    }
    rafId = requestAnimationFrame(tick);

    // Chạy hook nhận tay & vẽ khung tay trong CÙNG 1 vòng rAF duy nhất để đồng bộ 0 độ trễ pha.
    frameHook?.(nowMs);

    const dt = Math.min(MAX_DT_SEC, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    fpsFrames += 1;
    if (nowMs - fpsWindowStart >= FPS_WINDOW_MS) {
      measuredFps = (fpsFrames * 1000) / (nowMs - fpsWindowStart);
      fpsFrames = 0;
      fpsWindowStart = nowMs;
    }

    const reduceMotion = reducedMotionQuery.matches;
    const posAlpha = reduceMotion ? 1 : 1 - Math.exp(-POS_DAMPING * dt);
    const rotAlpha = reduceMotion ? 1 : 1 - Math.exp(-ROT_DAMPING * dt);
    const scaleAlpha = reduceMotion ? 1 : 1 - Math.exp(-SCALE_DAMPING * dt);
    const { halfW, halfH } = getVisibleHalfExtents();
    const limitX = Math.max(0.8, halfW - BOUNDARY_MARGIN);
    const limitY = Math.max(0.7, halfH - BOUNDARY_MARGIN);
    const timeSec = nowMs / 1000;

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

      entity.position.lerp(entity.targetPosition, posAlpha);
      entity.root.position.copy(entity.position);

      entity.quaternion.slerp(entity.targetQuaternion, rotAlpha);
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

      updateEntityVisuals(entity, timeSec);
    }

    renderer.render(scene, camera);
  };

  addShape('pyramid');
  addShape('cube');
  setActive(entities[0]?.id ?? null);

  rafId = requestAnimationFrame(tick);

  return {
    addShape,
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

    setStudioFloorVisible(visible: boolean): void {
      floorVisible = visible;
      floorGrid.visible = visible;
    },

    setVertexLabelsVisible(visible: boolean): void {
      vertexLabelsVisible = visible;
      for (const entity of entities) {
        entity.vertexLabelsGroup.visible = visible;
      }
    },

    setFrameHook(hook: ((nowMs: number) => void) | null): void {
      frameHook = hook;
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
      return { x: (projVec.x + 1) / 2, y: (1 - projVec.y) / 2 };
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
            const firstPt = cmd.points[0];
            if (firstPt) {
              const worldPt = screenToWorldAtZ0(firstPt);
              entity.grabOffset.copy(entity.position).sub(worldPt);
              entity.hasGrabAnchor = true;

              ndcVec.set(firstPt.x * 2 - 1, 1 - firstPt.y * 2);
              raycaster.setFromCamera(ndcVec, camera);
              const hit = raycaster.intersectObject(entity.hitMesh, false)[0];
              if (hit) {
                entity.contactOrb.position.copy(entity.body.worldToLocal(hit.point.clone()));
                entity.contactOrb.visible = true;
              }
            }
          }
          return;
        }
        case 'release': {
          for (const e of entities) {
            if (!cmd.id || e.id === cmd.id) {
              e.grabbed = false;
              e.hasGrabAnchor = false;
              e.contactOrb.visible = false;
            }
          }
          return;
        }
        case 'move': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.velocity.set(0, 0, 0);
            if (cmd.to && entity.hasGrabAnchor) {
              const worldTo = screenToWorldAtZ0(cmd.to);
              entity.targetPosition.set(
                worldTo.x + entity.grabOffset.x,
                worldTo.y + entity.grabOffset.y,
                0,
              );
            } else {
              const { wx, wy } = screenDeltaToWorld(cmd.dx, cmd.dy);
              entity.targetPosition.x += wx;
              entity.targetPosition.y += wy;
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
            const { wx, wy } = screenDeltaToWorld(cmd.vx, cmd.vy);
            entity.velocity
              .set(wx * FLICK_WORLD_GAIN, wy * FLICK_WORLD_GAIN, 0)
              .clampLength(0, MAX_SLIDE_SPEED);
          }
          return;
        }
        case 'rotate': {
          const entity = findEntity(cmd.id);
          if (entity) {
            entity.angularVelocity.set(0, 0);
            rotateEntityByDrag(entity, cmd.dx, cmd.dy, ROTATE_GAIN_RAD);
          }
          return;
        }
        case 'spin': {
          const entity = findEntity(cmd.id);
          if (entity && !reducedMotionQuery.matches) {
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
            const { x, y, z, w } = cmd.rotation;
            entity.targetQuaternion.premultiply(deltaQuat.set(x, y, z, w)).normalize();
            entity.targetScale = Math.min(
              MAX_SCALE,
              Math.max(MIN_SCALE, entity.targetScale * cmd.factor),
            );
            const { wx, wy } = screenDeltaToWorld(cmd.panX, cmd.panY);
            entity.targetPosition.x += wx;
            entity.targetPosition.y += wy;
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
        case 'brake': {
          for (const e of entities) {
            if (!cmd.id || e.id === cmd.id) {
              e.velocity.set(0, 0, 0);
              e.angularVelocity.set(0, 0);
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
      rebuildFloorGrid();
      const pal = THEME_PALETTE[theme];
      for (const entity of entities) {
        entity.vertexDotMaterial.color.setHex(pal.vertexDot);
        entity.rightAngleMaterial?.color.setHex(pal.rightAngle);
        for (const v of entity.vertexLabels) {
          v.material.map?.dispose();
          v.material.map = createVertexLabelTexture(
            v.name,
            pal.vertexText,
            pal.vertexHalo,
            pal.vertexRing,
          );
          v.material.needsUpdate = true;
        }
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
      return { fps: measuredFps, activeMoving };
    },

    dispose(): void {
      dead = true;
      frameHook = null;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      for (const entity of entities) {
        disposeEntity(entity);
      }
      entities.length = 0;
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
      renderer.dispose();
      container.replaceChildren();
    },
  };
}
