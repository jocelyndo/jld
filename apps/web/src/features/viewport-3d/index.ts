// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';
import {
  ROTATE_DRAG_RAD_PER_UNIT,
  SGK_DEFAULT_ROT_X,
  SGK_DEFAULT_ROT_Y,
  type Command,
  type ObjectId,
  type SceneTarget,
  type ScreenPoint,
} from '@jld/gesture-engine';

import {
  createHand2DTracker,
  type HandFrameBufferInput,
  type HandSampleInput,
  type RenderedHand2D,
  type RenderedHandTelemetry,
} from './hand-renderer';
import { createSphereWireframeGeometry } from './wire-geometry';

export type { HandFrameBufferInput, HandSampleInput, RenderedHand2D, RenderedHandTelemetry };

export const DELETE_ANIM_DURATION_MS = 240;
export const STAGE_CAMERA_CONFIG = {
  fov: 58,
  near: 0.1,
  far: 100,
  cameraZ: 9.0,
  cameraY: 0.35,
  floorY: -3.4,
} as const;
export const AR_3D_MAX_FPS = 60;
export const AR_3D_FRAME_INTERVAL_MS = 1000 / AR_3D_MAX_FPS;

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
  readonly overlayFps: number;
  readonly pixelRatio: number;
  readonly fov: number;
  readonly cameraZ: number;
  readonly cameraY: number;
  readonly cameraFar: number;
}

export interface HoloSceneViewport {
  readonly addShape: (kind: ShapeKind) => ShapeSummary;
  readonly restoreShape: (snapshot: DeletedShapeSnapshot) => ShapeSummary;
  readonly removeSelected: () => void;
  readonly resetScene: () => void;
  readonly selectShape: (id: ObjectId) => void;
  readonly pickAtClientPoint: (clientX: number, clientY: number) => ObjectId | null;
  readonly setRotationSession: (targetId: ObjectId | null) => void;
  readonly setHandFrame: (input: HandFrameBufferInput | null, reducedMotion?: boolean) => void;
  readonly setArActive: (active: boolean) => void;
  readonly getHandTelemetry: () => RenderedHandTelemetry;
  readonly setStudioFloorVisible: (visible: boolean) => void;
  readonly setVertexLabelsVisible: (visible: boolean) => void;
  readonly setFrameHook: (
    beforeHook: ((nowMs: number) => void) | null,
    afterHook?: ((nowMs: number) => void) | null,
  ) => void;
  readonly getProjectedTargets: () => readonly SceneTarget[];
  readonly getSnapshot: () => SceneSnapshot;
  readonly getActiveScreenCenter: () => ScreenPoint | null;
  readonly applyCommand: (cmd: Command) => void;
  readonly setTheme: (theme: ViewportTheme) => void;
  readonly getMetrics: () => ViewportMetrics;
  readonly dispose: () => void;
}

const MAX_IDLE_PIXEL_RATIO = 1.5;
const ROTATE_GAIN_RAD = ROTATE_DRAG_RAD_PER_UNIT;
const MIN_SCALE = 0.42;
const MAX_SCALE = 2.5;
const MAGNETIC_BASE_RADIUS = 0.11;
const BOUNDARY_MARGIN = 0.75;
const MAX_DT_SEC = 0.05;
const FPS_WINDOW_MS = 500;
const VERTEX_LABEL_DIRTY_PX = 0.5;
const INACTIVE_VERTEX_LABEL_OPACITY = 0.45;
const DELETE_VORTEX_SPIN_RAD_S = 14;

const SPAWN_SLOTS: readonly (readonly [number, number])[] = [
  [-2.4, 0.2],
  [2.4, 0.2],
  [0, 0.2],
  [-3.4, 1.75],
  [3.4, 1.75],
  [-3.4, -1.45],
  [3.4, -1.45],
  [0, -1.6],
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
  readonly faceMaterial: THREE.MeshBasicMaterial;
  readonly edgeMaterial: THREE.LineBasicMaterial;
  readonly vertexDotMaterial: THREE.MeshBasicMaterial;
  readonly rightAngleMaterial: THREE.LineBasicMaterial | null;
  readonly vertexLabels: readonly VertexLabelEntry[];
  readonly geometries: THREE.BufferGeometry[];
  readonly materials: THREE.Material[];
  readonly position: THREE.Vector3;
  readonly targetPosition: THREE.Vector3;
  readonly grabOriginPosition: THREE.Vector3;
  readonly grabOffset: THREE.Vector3;
  readonly deleteStartPos: THREE.Vector3;
  readonly deleteGoalPos: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly targetQuaternion: THREE.Quaternion;
  hasGrabAnchor: boolean;
  hasGrabOrigin: boolean;
  deleteStartMs: number;
  deleteStartScale: number;
  deleteSpinDir: number;
  scale: number;
  targetScale: number;
  hovered: boolean;
  selected: boolean;
  grabbed: boolean;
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
  return geom;
}

function buildPyramidRightAngleGeometry(): THREE.BufferGeometry {
  const r = 0.16;
  const ax = -PYRAMID_HALF;
  const ay = PYRAMID_Y0;
  const az = -PYRAMID_HALF;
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
    return new THREE.SphereGeometry(0.72, 14, 10);
  }
  return new THREE.OctahedronGeometry(0.82, 0);
}

/**
 * Không gian 3D tối giản (Wide & Far Stage, 0 đèn động, MeshBasicMaterial + LineSegments):
 * - Khi AR bật: ép pixelRatio = 1, giới hạn render 3D ở 60 FPS để nhường GPU cho MediaPipe.
 * - Raycaster giao mặt phẳng z = 0 bảo đảm ánh xạ 1:1 chính xác ở mọi FOV và tỷ lệ màn hình.
 */
export function createHoloScene(
  container: HTMLElement,
  initialTheme: ViewportTheme,
  onSceneChange?: (snapshot: SceneSnapshot) => void,
  onShapeDeleted?: (snapshot: DeletedShapeSnapshot) => void,
): HoloSceneViewport {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    STAGE_CAMERA_CONFIG.fov,
    1,
    STAGE_CAMERA_CONFIG.near,
    STAGE_CAMERA_CONFIG.far,
  );
  camera.position.set(0, STAGE_CAMERA_CONFIG.cameraY, STAGE_CAMERA_CONFIG.cameraZ);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.shadowMap.enabled = false;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_IDLE_PIXEL_RATIO));
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';

  const vertexLabelLayer = document.createElement('div');
  vertexLabelLayer.className = 'vertex-labels-layer';
  vertexLabelLayer.setAttribute('aria-hidden', 'true');
  container.replaceChildren(renderer.domElement, vertexLabelLayer);

  let theme: ViewportTheme = initialTheme;
  let floorVisible = true;
  let vertexLabelsVisible = true;
  let arActive = false;
  let currentPixelRatio = renderer.getPixelRatio();
  let beforeHook: ((nowMs: number) => void) | null = null;
  let afterHook: ((nowMs: number) => void) | null = null;

  let floorGrid = new THREE.GridHelper(
    24,
    24,
    THEME_PALETTE[theme].gridMain,
    THEME_PALETTE[theme].gridSub,
  );
  floorGrid.position.y = STAGE_CAMERA_CONFIG.floorY - 0.01;
  scene.add(floorGrid);

  const sharedVertexDotGeom = new THREE.SphereGeometry(0.036, 6, 6);
  const handTracker = createHand2DTracker();

  let nextSeq = 1;
  let activeId: ObjectId | null = null;
  let hoveredId: ObjectId | null = null;
  let gestureRotatingId: ObjectId | null = null;
  let viewportWidth = 1;
  let viewportHeight = 1;
  let boundMinX = -4;
  let boundMaxX = 4;
  let boundMinY = -3;
  let boundMaxY = 3;
  let worldSpanX = 8;
  let worldSpanY = 6;
  const entities: ShapeEntity[] = [];
  const deletingEntities: ShapeEntity[] = [];

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const raycaster = new THREE.Raycaster();
  const worldPlaneZ0 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const ndcVec = new THREE.Vector2();
  const projVec = new THREE.Vector3();
  const vertexWorldVec = new THREE.Vector3();
  const tempWorldVec = new THREE.Vector3();
  const cornerVecA = new THREE.Vector3();
  const cornerVecB = new THREE.Vector3();
  const deltaQuat = new THREE.Quaternion();
  const trackAxis = new THREE.Vector3();
  const activeCenterBuf = { x: 0, y: 0 };
  const metricsBuf = {
    fps: 0,
    overlayFps: 0,
    pixelRatio: currentPixelRatio,
    fov: STAGE_CAMERA_CONFIG.fov,
    cameraZ: STAGE_CAMERA_CONFIG.cameraZ,
    cameraY: STAGE_CAMERA_CONFIG.cameraY,
    cameraFar: STAGE_CAMERA_CONFIG.far,
  };
  const defaultQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(SGK_DEFAULT_ROT_X, SGK_DEFAULT_ROT_Y, 0, 'YXZ'),
  );

  let dead = false;
  let rafId = 0;
  let last3dRenderMs = 0;
  let renderFrames = 0;
  let overlayFrames = 0;
  let fpsWindowStart = performance.now();
  let measuredRenderFps = 0;
  let measuredOverlayFps = 0;

  const screenToWorldAtZ0 = (pt: ScreenPoint, out: THREE.Vector3): THREE.Vector3 => {
    ndcVec.set(pt.x * 2 - 1, 1 - pt.y * 2);
    raycaster.setFromCamera(ndcVec, camera);
    const hit = raycaster.ray.intersectPlane(worldPlaneZ0, out);
    return hit ?? out.set(0, 0, 0);
  };

  const applyPixelRatio = (): void => {
    const nextPr = arActive ? 1 : Math.min(window.devicePixelRatio || 1, MAX_IDLE_PIXEL_RATIO);
    if (nextPr !== currentPixelRatio) {
      currentPixelRatio = nextPr;
      renderer.setPixelRatio(nextPr);
      renderer.setSize(viewportWidth, viewportHeight, false);
    }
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
        (e) => Math.hypot(e.targetPosition.x - slot[0], e.targetPosition.y - slot[1]) < 0.9,
      );
      if (!occupied) {
        return slot;
      }
    }
    return [((entities.length % 5) - 2) * 0.75, 0.35];
  };

  const updateEntityVisuals = (entity: ShapeEntity, isManipulated: boolean): void => {
    const pal = THEME_PALETTE[theme];
    if (isManipulated) {
      entity.edgeMaterial.color.setHex(pal.edgeGrab);
      entity.faceMaterial.color.setHex(pal.faceGrab);
      entity.faceMaterial.opacity = 0.18;
    } else if (entity.selected) {
      entity.edgeMaterial.color.setHex(pal.edgeActive);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = entity.hovered ? 0.15 : 0.12;
    } else if (entity.hovered) {
      entity.edgeMaterial.color.setHex(pal.edgeHover);
      entity.faceMaterial.color.setHex(pal.faceActive);
      entity.faceMaterial.opacity = 0.12;
    } else {
      entity.edgeMaterial.color.setHex(pal.edgeIdle);
      entity.faceMaterial.color.setHex(pal.faceIdle);
      entity.faceMaterial.opacity = 0.08;
    }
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
    const faceMaterial = new THREE.MeshBasicMaterial({
      color: pal.faceActive,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    materials.push(faceMaterial);
    const hitMesh = new THREE.Mesh(meshGeom, faceMaterial);
    hitMesh.userData.shapeId = id;
    body.add(hitMesh);

    const edgeGeom: THREE.BufferGeometry =
      kind === 'sphere' ? createSphereWireframeGeometry() : new THREE.EdgesGeometry(meshGeom, 12);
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
    const startScale = custom ? Math.min(MAX_SCALE, Math.max(MIN_SCALE, custom.scale)) : 1;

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
      geometries,
      materials,
      position: startPos.clone(),
      targetPosition: startPos.clone(),
      grabOriginPosition: startPos.clone(),
      grabOffset: new THREE.Vector3(),
      deleteStartPos: startPos.clone(),
      deleteGoalPos: startPos.clone(),
      quaternion: startQuat.clone(),
      targetQuaternion: startQuat.clone(),
      hasGrabAnchor: false,
      hasGrabOrigin: false,
      deleteStartMs: 0,
      deleteStartScale: startScale,
      deleteSpinDir: 1,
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
      entity.targetQuaternion.copy(defaultQuat);
      entity.targetScale = 1;
      entity.grabbed = false;
      entity.hasGrabAnchor = false;
    });
  };

  const rotateEntityByDrag = (entity: ShapeEntity, dx: number, dy: number): void => {
    const len = Math.hypot(dx, dy);
    if (len <= 0) {
      return;
    }
    trackAxis.set(dy / len, dx / len, 0);
    deltaQuat.setFromAxisAngle(trackAxis, len * ROTATE_GAIN_RAD);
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
      24,
      24,
      THEME_PALETTE[theme].gridMain,
      THEME_PALETTE[theme].gridSub,
    );
    floorGrid.position.y = STAGE_CAMERA_CONFIG.floorY - 0.01;
    floorGrid.visible = floorVisible;
    scene.add(floorGrid);
  };

  const resize = (): void => {
    viewportWidth = Math.max(1, container.clientWidth);
    viewportHeight = Math.max(1, container.clientHeight);
    camera.aspect = viewportWidth / viewportHeight;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    renderer.setSize(viewportWidth, viewportHeight, false);

    // Tính chính xác biên thế giới z = 0 qua Raycaster (khớp 1:1 với góc camera rộng 58°).
    screenToWorldAtZ0({ x: 0, y: 1 }, cornerVecA);
    screenToWorldAtZ0({ x: 1, y: 0 }, cornerVecB);
    worldSpanX = Math.max(2, Math.abs(cornerVecB.x - cornerVecA.x));
    worldSpanY = Math.max(2, Math.abs(cornerVecB.y - cornerVecA.y));
    boundMinX = Math.min(cornerVecA.x, cornerVecB.x) + BOUNDARY_MARGIN;
    boundMaxX = Math.max(cornerVecA.x, cornerVecB.x) - BOUNDARY_MARGIN;
    boundMinY = Math.min(cornerVecA.y, cornerVecB.y) + BOUNDARY_MARGIN;
    boundMaxY = Math.max(cornerVecA.y, cornerVecB.y) - BOUNDARY_MARGIN;
  };
  resize();

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(container);

  const tick = (nowMs: number): void => {
    if (dead) {
      return;
    }
    rafId = requestAnimationFrame(tick);

    overlayFrames += 1;
    beforeHook?.(nowMs);
    afterHook?.(nowMs);

    if (nowMs - fpsWindowStart >= FPS_WINDOW_MS) {
      const elapsedSec = (nowMs - fpsWindowStart) / 1000;
      measuredOverlayFps = elapsedSec > 0 ? overlayFrames / elapsedSec : 0;
      measuredRenderFps = elapsedSec > 0 ? renderFrames / elapsedSec : 0;
      overlayFrames = 0;
      renderFrames = 0;
      fpsWindowStart = nowMs;
    }

    // Khi AR bật: giới hạn render WebGL 3D ở 60 FPS để không tranh GPU của MediaPipe.
    if (arActive && last3dRenderMs > 0 && nowMs - last3dRenderMs < AR_3D_FRAME_INTERVAL_MS - 0.5) {
      return;
    }
    const dt =
      last3dRenderMs > 0
        ? Math.min(MAX_DT_SEC, Math.max(0.001, (nowMs - last3dRenderMs) / 1000))
        : 1 / 60;
    last3dRenderMs = nowMs;
    renderFrames += 1;

    const reduceMotion = reducedMotionQuery.matches;
    const manipulatedId: ObjectId | null =
      gestureRotatingId ?? entities.find((e) => e.grabbed)?.id ?? null;
    const shouldDimOtherLabels = entities.length > 1 && manipulatedId !== null;

    for (const entity of entities) {
      if (boundMaxX > boundMinX) {
        entity.targetPosition.x = Math.min(boundMaxX, Math.max(boundMinX, entity.targetPosition.x));
      }
      if (boundMaxY > boundMinY) {
        entity.targetPosition.y = Math.min(boundMaxY, Math.max(boundMinY, entity.targetPosition.y));
      }

      entity.position.copy(entity.targetPosition);
      entity.root.position.copy(entity.position);
      entity.quaternion.copy(entity.targetQuaternion);
      entity.body.quaternion.copy(entity.quaternion);
      entity.scale = entity.targetScale;
      entity.root.scale.setScalar(entity.scale);

      const isManipulated = entity.grabbed || gestureRotatingId === entity.id;
      updateEntityVisuals(entity, isManipulated);

      if (vertexLabelsVisible && viewportWidth > 0 && viewportHeight > 0) {
        const targetOpacity =
          shouldDimOtherLabels && entity.id !== manipulatedId ? INACTIVE_VERTEX_LABEL_OPACITY : 1;
        for (const lbl of entity.vertexLabels) {
          vertexWorldVec
            .copy(lbl.localPos)
            .applyQuaternion(entity.quaternion)
            .multiplyScalar(entity.scale)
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
        entity.faceMaterial.opacity = 0.16 * fade;
        entity.edgeMaterial.opacity = fade;
        entity.vertexDotMaterial.opacity = fade;
        if (entity.rightAngleMaterial) {
          entity.rightAngleMaterial.opacity = fade;
        }

        deletingEntities[writeIdx] = entity;
        writeIdx += 1;
      }
      deletingEntities.length = writeIdx;
    }

    renderer.render(scene, camera);
  };

  addShape('pyramid');
  addShape('cube');
  setActive(entities[0]?.id ?? null);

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

    setRotationSession(targetId: ObjectId | null): void {
      gestureRotatingId = targetId;
    },

    setHandFrame(input: HandFrameBufferInput | null, reducedMotion = false): void {
      handTracker.setHandFrame(input, reducedMotion);
    },

    setArActive(active: boolean): void {
      arActive = active;
      applyPixelRatio();
    },

    getHandTelemetry(): RenderedHandTelemetry {
      return handTracker.getTelemetry();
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
      nextBeforeHook: ((nowMs: number) => void) | null,
      nextAfterHook?: ((nowMs: number) => void) | null,
    ): void {
      beforeHook = nextBeforeHook;
      afterHook = nextAfterHook ?? null;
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
      const hit = raycaster.intersectObjects(
        entities.map((e) => e.hitMesh),
        false,
      )[0];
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
          radius: Math.min(0.2, Math.max(0.08, MAGNETIC_BASE_RADIUS * entity.scale)),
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
            entity.grabOriginPosition.copy(entity.position);
            entity.hasGrabOrigin = true;
            const firstPt = cmd.points[0];
            if (firstPt) {
              const worldPt = screenToWorldAtZ0(firstPt, tempWorldVec);
              entity.grabOffset.copy(entity.position).sub(worldPt);
              entity.hasGrabAnchor = true;
            }
          }
          return;
        }
        case 'release': {
          for (const e of entities) {
            if (!cmd.id || e.id === cmd.id) {
              e.grabbed = false;
              e.hasGrabAnchor = false;
            }
          }
          return;
        }
        case 'move': {
          const entity = findEntity(cmd.id);
          if (entity) {
            if (cmd.to && entity.hasGrabAnchor) {
              const worldTo = screenToWorldAtZ0(cmd.to, tempWorldVec);
              entity.targetPosition.set(
                worldTo.x + entity.grabOffset.x,
                worldTo.y + entity.grabOffset.y,
                0,
              );
            } else {
              entity.targetPosition.x += cmd.dx * worldSpanX;
              entity.targetPosition.y -= cmd.dy * worldSpanY;
            }
          }
          return;
        }
        case 'rotate': {
          const entity = findEntity(cmd.id);
          if (entity) {
            rotateEntityByDrag(entity, cmd.dx, cmd.dy);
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
            removed.deleteStartMs = performance.now();
            removed.deleteStartScale = Math.max(0.1, removed.scale);
            removed.deleteSpinDir = cmd.corner === 'bottom_left' ? 1 : -1;
            deletingEntities.push(removed);
          }

          emitSnapshot();
          onShapeDeleted?.(snapshot);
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
      }
    },

    getMetrics(): ViewportMetrics {
      metricsBuf.fps = measuredRenderFps;
      metricsBuf.overlayFps = measuredOverlayFps;
      metricsBuf.pixelRatio = currentPixelRatio;
      return metricsBuf;
    },

    dispose(): void {
      dead = true;
      beforeHook = null;
      afterHook = null;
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
      sharedVertexDotGeom.dispose();
      handTracker.dispose();
      renderer.dispose();
      container.replaceChildren();
    },
  };
}
