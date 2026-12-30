// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';
import {
  createHandLeadState,
  HAND_LANDMARK_COUNT,
  predictHandLandmarks,
  resetHandLeadState,
  updateHandLeadState,
  type ActionLock,
  type HandLeadState,
  type HoloGestureKind,
  type MutableVec3,
  type PoseKind,
  type ScreenPoint,
} from '@jld/gesture-engine';
import {
  AR_CURSOR_IDLE_SCALE,
  AR_CURSOR_CORE_IDLE_SCALE,
  assignHandSlots,
  BONE_TOP_RADIUS_RATIO,
  buildPalmIndices,
  COLOR_HOLO_BODY_DARK,
  COLOR_HOLO_BODY_LIGHT,
  COLOR_HOLO_PALM_DARK,
  COLOR_HOLO_PALM_LIGHT,
  computeVisualPalmSpan,
  DEFAULT_VISUAL_PALM_SPAN,
  FINGER_BONE_CONNECTIONS,
  JOINT_RADIUS_FACTOR,
  PALM_HALF_THICKNESS_RATIO,
  PALM_INDICES_PER_HAND,
  PALM_PERIMETER_COUNT,
  PALM_PERIMETER_INDICES,
  PALM_VERTS_PER_HAND,
  resolveArCursorVisual,
  resolveTipAccent,
  SLOT_MATCH_MAX_DIST,
  type HandPalmInput,
  type SlotPalmSnapshot,
} from './hand-layout';

type HandTheme = 'dark' | 'light';

export interface HandSampleInput {
  readonly handedness: 'Left' | 'Right';
  readonly landmarks: readonly {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  readonly pose: PoseKind;
  readonly palmScale: number;
}

export interface HandFrameBufferInput {
  readonly hands: readonly HandSampleInput[];
  readonly captureTimestampMs: number;
  readonly isTwoHandZoom: boolean;
  readonly actionLock: ActionLock;
  readonly gestureKind?: HoloGestureKind;
  readonly aspectRatio?: number;
  readonly lockout?: boolean;
}

export interface RenderedHandTelemetry {
  readonly count: number;
  readonly primarySpeed: number;
  readonly primaryPose: PoseKind;
  readonly pinchCenters: readonly ScreenPoint[];
  readonly primaryPointer: ScreenPoint | null;
}

export interface Hand3DRenderer {
  readonly setHandFrame: (input: HandFrameBufferInput | null) => void;
  readonly setArCameraMode: (active: boolean) => void;
  readonly setTheme: (theme: HandTheme) => void;
  readonly hasPendingSample: () => boolean;
  readonly warmUp: (renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) => void;
  readonly update: (
    nowMs: number,
    dtSec: number,
    camera: THREE.PerspectiveCamera,
    reducedMotion: boolean,
  ) => void;
  readonly getTelemetry: () => RenderedHandTelemetry;
  readonly dispose: () => void;
}

const MAX_HANDS = 2;
const BONES_PER_HAND = FINGER_BONE_CONNECTIONS.length; // 15
const MAX_JOINT_INSTANCES = MAX_HANDS * HAND_LANDMARK_COUNT; // 42
const MAX_BONE_INSTANCES = MAX_HANDS * BONES_PER_HAND; // 30

const HAND_CAMERA_DIST = 4.8;
const MIN_PALM_SCALE = 0.04;
const MAX_REL_Z_NORM = 0.6;
const Z_CURVATURE_SCALE = 0.38;
const MIN_BONE_LENGTH = 1e-4;
const AR_CURSOR_BASE_RADIUS = 0.095;
const TIP_ACCENT_SCALE = 1.48;

// Nội suy mũ 144Hz: bám nhanh nhưng vẫn mượt giữa các frame Worker (~20–30Hz).
const XY_DAMPING = 44;
const Z_DAMPING = 18;
const PALM_SPAN_DAMPING = 14;
const CURSOR_SCALE_DAMPING = 22;
const MAX_DT_SEC = 0.05;

const WRIST_IDX = 0;
const THUMB_TIP_IDX = 4;
const INDEX_MCP_IDX = 5;
const INDEX_TIP_IDX = 8;
const MIDDLE_MCP_IDX = 9;
const MIDDLE_TIP_IDX = 12;
const RING_TIP_IDX = 16;
const PINKY_MCP_IDX = 17;
const PINKY_TIP_IDX = 20;

interface HandSlot {
  active: boolean;
  hasDisplay: boolean;
  handedness: 'Left' | 'Right';
  pose: PoseKind;
  palmScale: number;
  smoothVisualPalmSpan: number;
  smoothCursorScale: number;
  smoothCoreScale: number;
  readonly leadState: HandLeadState;
  readonly predictedPts: MutableVec3[];
  readonly displayPts: MutableVec3[];
  readonly worldPts: THREE.Vector3[];
  readonly jointRadii: Float64Array;
}

function createMutablePts(): MutableVec3[] {
  const arr: MutableVec3[] = [];
  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    arr.push({ x: 0, y: 0, z: 0 });
  }
  return arr;
}

function createWorldPts(): THREE.Vector3[] {
  const arr: THREE.Vector3[] = [];
  for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
    arr.push(new THREE.Vector3());
  }
  return arr;
}

function createHandSlot(defaultHandedness: 'Left' | 'Right'): HandSlot {
  return {
    active: false,
    hasDisplay: false,
    handedness: defaultHandedness,
    pose: 'none',
    palmScale: 0.12,
    smoothVisualPalmSpan: DEFAULT_VISUAL_PALM_SPAN,
    smoothCursorScale: AR_CURSOR_IDLE_SCALE,
    smoothCoreScale: AR_CURSOR_CORE_IDLE_SCALE,
    leadState: createHandLeadState(),
    predictedPts: createMutablePts(),
    displayPts: createMutablePts(),
    worldPts: createWorldPts(),
    jointRadii: new Float64Array(HAND_LANDMARK_COUNT),
  };
}

function palmDistance(hand: HandSampleInput, slot: HandSlot, aspectRatio: number): number {
  const wrist = hand.landmarks[WRIST_IDX];
  const middle = hand.landmarks[MIDDLE_MCP_IDX];
  if (!wrist || !middle) {
    return Number.POSITIVE_INFINITY;
  }
  const hx = (wrist.x + middle.x) * 0.5;
  const hy = (wrist.y + middle.y) * 0.5;
  const sx =
    ((slot.leadState.posX[WRIST_IDX] ?? 0) + (slot.leadState.posX[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  const sy =
    ((slot.leadState.posY[WRIST_IDX] ?? 0) + (slot.leadState.posY[MIDDLE_MCP_IDX] ?? 0)) * 0.5;
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio >= 0.1 && aspectRatio <= 10 ? aspectRatio : 1;
  return Math.hypot(hx - sx, (hy - sy) / safeAspect);
}

function getSlotPalmSnapshot(slot: HandSlot): SlotPalmSnapshot {
  return {
    active: slot.active,
    palmX:
      ((slot.leadState.posX[WRIST_IDX] ?? 0) + (slot.leadState.posX[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
    palmY:
      ((slot.leadState.posY[WRIST_IDX] ?? 0) + (slot.leadState.posY[MIDDLE_MCP_IDX] ?? 0)) * 0.5,
  };
}

function getHandPalmInput(hand: HandSampleInput): HandPalmInput {
  const wrist = hand.landmarks[WRIST_IDX];
  const middle = hand.landmarks[MIDDLE_MCP_IDX];
  return {
    handedness: hand.handedness,
    palmX: wrist && middle ? (wrist.x + middle.x) * 0.5 : 0.5,
    palmY: wrist && middle ? (wrist.y + middle.y) * 0.5 : 0.5,
  };
}

function shouldAccentJoint(idx: number, accentKind: string): boolean {
  if (accentKind === 'point') {
    return idx === INDEX_TIP_IDX;
  }
  if (accentKind === 'pinch' || accentKind === 'zoom') {
    return idx === THUMB_TIP_IDX || idx === INDEX_TIP_IDX;
  }
  if (accentKind === 'brake') {
    return (
      idx === THUMB_TIP_IDX ||
      idx === INDEX_TIP_IDX ||
      idx === MIDDLE_TIP_IDX ||
      idx === RING_TIP_IDX ||
      idx === PINKY_TIP_IDX
    );
  }
  return false;
}

/**
 * Bộ dựng bàn tay 3D chuẩn Hologram XR (nền sạch) + con trỏ tương tác tối giản (AR Camera).
 * Toàn bộ geometry/material/scratch được cấp phát một lần duy nhất (Zero-GC trong rAF)
 * và được pre-warm qua renderer.compile() để tránh khựng shader lần đầu xuất hiện tay.
 */
export function createHand3DRenderer(
  scene: THREE.Scene,
  initialTheme: HandTheme,
): Hand3DRenderer {
  // 1. Khối lòng bàn tay liền mạch 3D đa giác khép kín (28 tam giác/tay)
  const palmPosArray = new Float32Array(MAX_HANDS * PALM_VERTS_PER_HAND * 3);
  const palmNormalArray = new Float32Array(MAX_HANDS * PALM_VERTS_PER_HAND * 3);
  const palmGeom = new THREE.BufferGeometry();
  const palmPosAttr = new THREE.BufferAttribute(palmPosArray, 3);
  palmPosAttr.setUsage(THREE.DynamicDrawUsage);
  const palmNormalAttr = new THREE.BufferAttribute(palmNormalArray, 3);
  palmNormalAttr.setUsage(THREE.DynamicDrawUsage);
  palmGeom.setAttribute('position', palmPosAttr);
  palmGeom.setAttribute('normal', palmNormalAttr);
  palmGeom.setIndex(new THREE.BufferAttribute(buildPalmIndices(MAX_HANDS), 1));
  palmGeom.setDrawRange(0, 0);

  const palmMat = new THREE.MeshPhongMaterial({
    color: initialTheme === 'dark' ? COLOR_HOLO_PALM_DARK : COLOR_HOLO_PALM_LIGHT,
    emissive: 0x38bdf8,
    emissiveIntensity: initialTheme === 'dark' ? 0.16 : 0.08,
    shininess: 54,
    depthWrite: true,
    transparent: false,
  });
  const palmMesh = new THREE.Mesh(palmGeom, palmMat);
  palmMesh.frustumCulled = false;
  palmMesh.visible = false;
  palmMesh.renderOrder = 1;

  // 2. 15 đoạn xương ngón thuôn khít với đường kính khớp cầu (openEnded = true, không nắp thừa)
  const boneGeom = new THREE.CylinderGeometry(BONE_TOP_RADIUS_RATIO, 1.0, 1, 12, 1, true);
  const boneMat = new THREE.MeshPhongMaterial({
    color: initialTheme === 'dark' ? COLOR_HOLO_BODY_DARK : COLOR_HOLO_BODY_LIGHT,
    emissive: 0x38bdf8,
    emissiveIntensity: initialTheme === 'dark' ? 0.14 : 0.07,
    shininess: 64,
    depthWrite: true,
    transparent: false,
  });
  const bonesMesh = new THREE.InstancedMesh(boneGeom, boneMat, MAX_BONE_INSTANCES);
  bonesMesh.frustumCulled = false;
  bonesMesh.renderOrder = 1;

  // 3. 21 khớp cầu đồng nhất (depthWrite: true, loại bỏ hoàn toàn vết chồng đè loang lổ)
  const jointGeom = new THREE.SphereGeometry(1, 12, 10);
  const jointMat = new THREE.MeshPhongMaterial({
    color: 0xffffff,
    emissive: 0x38bdf8,
    emissiveIntensity: initialTheme === 'dark' ? 0.14 : 0.07,
    shininess: 72,
    depthWrite: true,
    transparent: false,
  });
  const jointsMesh = new THREE.InstancedMesh(jointGeom, jointMat, MAX_JOINT_INSTANCES);
  jointsMesh.frustumCulled = false;
  jointsMesh.renderOrder = 1;

  // 4. Quầng nhấn đầu ngón / điểm chụm cực mảnh (chỉ hiện khi cử chỉ kích hoạt)
  const tipAccentGeom = new THREE.SphereGeometry(1, 12, 10);
  const tipAccentMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    depthTest: true,
  });
  const tipAccentMesh = new THREE.InstancedMesh(tipAccentGeom, tipAccentMat, MAX_HANDS);
  tipAccentMesh.frustumCulled = false;
  tipAccentMesh.renderOrder = 3;

  // 5 & 6. Con trỏ tương tác XR tối giản chỉ dùng ở chế độ AR Camera
  const arCursorRingGeom = new THREE.RingGeometry(0.76, 1.0, 32);
  const arCursorRingMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.86,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const arCursorRingMesh = new THREE.InstancedMesh(arCursorRingGeom, arCursorRingMat, MAX_HANDS);
  arCursorRingMesh.frustumCulled = false;
  arCursorRingMesh.renderOrder = 20;

  const arCursorCoreGeom = new THREE.CircleGeometry(0.24, 16);
  const arCursorCoreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const arCursorCoreMesh = new THREE.InstancedMesh(arCursorCoreGeom, arCursorCoreMat, MAX_HANDS);
  arCursorCoreMesh.frustumCulled = false;
  arCursorCoreMesh.renderOrder = 21;

  // Pre-allocate instanceColor cho tất cả InstancedMesh có màu trước khi warmUp để tránh shader recompile.
  const initMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const initColor = new THREE.Color(0xffffff);
  for (let i = 0; i < MAX_JOINT_INSTANCES; i += 1) {
    jointsMesh.setMatrixAt(i, initMatrix);
    jointsMesh.setColorAt(i, initColor);
  }
  for (let i = 0; i < MAX_BONE_INSTANCES; i += 1) {
    bonesMesh.setMatrixAt(i, initMatrix);
  }
  for (let i = 0; i < MAX_HANDS; i += 1) {
    tipAccentMesh.setMatrixAt(i, initMatrix);
    tipAccentMesh.setColorAt(i, initColor);
    arCursorRingMesh.setMatrixAt(i, initMatrix);
    arCursorRingMesh.setColorAt(i, initColor);
    arCursorCoreMesh.setMatrixAt(i, initMatrix);
    arCursorCoreMesh.setColorAt(i, initColor);
  }

  jointsMesh.count = 0;
  jointsMesh.visible = false;
  bonesMesh.count = 0;
  bonesMesh.visible = false;
  tipAccentMesh.count = 0;
  tipAccentMesh.visible = false;
  arCursorRingMesh.count = 0;
  arCursorRingMesh.visible = false;
  arCursorCoreMesh.count = 0;
  arCursorCoreMesh.visible = false;

  scene.add(palmMesh, bonesMesh, jointsMesh, tipAccentMesh, arCursorRingMesh, arCursorCoreMesh);

  const slots: readonly [HandSlot, HandSlot] = [
    createHandSlot('Left'),
    createHandSlot('Right'),
  ];

  // Các biến scratch cấp phát 1 lần duy nhất ngoài vòng lặp rAF.
  const camForward = new THREE.Vector3();
  const rayDir = new THREE.Vector3();
  const wristBasePos = new THREE.Vector3();
  const middleMcpBasePos = new THREE.Vector3();
  const anchorPos = new THREE.Vector3();
  const palmEdgeA = new THREE.Vector3();
  const palmEdgeB = new THREE.Vector3();
  const palmNormal = new THREE.Vector3();
  const palmCenter = new THREE.Vector3();
  const midVec = new THREE.Vector3();
  const dirVec = new THREE.Vector3();
  const scaleVec = new THREE.Vector3();
  const cursorPos = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);
  const identityQuat = new THREE.Quaternion();
  const boneQuat = new THREE.Quaternion();
  const instMat = new THREE.Matrix4();
  const bodyColor = new THREE.Color();
  const accentColor = new THREE.Color();
  const jointColor = new THREE.Color();
  const cursorColor = new THREE.Color();

  const pinchCenterA = { x: 0, y: 0 };
  const pinchCenterB = { x: 0, y: 0 };
  const pinchList: ScreenPoint[] = [];
  const primaryPointerBuf = { x: 0, y: 0 };

  let theme: HandTheme = initialTheme;
  let arCameraActive = false;
  let isTwoHandZoom = false;
  let actionLock: ActionLock = 'auto';
  let gestureKind: HoloGestureKind = 'idle';
  let currentAspectRatio = 1;
  let pinchLockout = false;
  let primarySlotIndex = 0;
  let pendingSample = false;

  const telemetry = {
    count: 0,
    primarySpeed: 0,
    primaryPose: 'none' as PoseKind,
    pinchCenters: pinchList as readonly ScreenPoint[],
    primaryPointer: null as ScreenPoint | null,
  };

  const applyThemeColors = (): void => {
    const isDark = theme === 'dark';
    palmMat.color.setHex(isDark ? COLOR_HOLO_PALM_DARK : COLOR_HOLO_PALM_LIGHT);
    palmMat.emissiveIntensity = isDark ? 0.16 : 0.08;
    boneMat.color.setHex(isDark ? COLOR_HOLO_BODY_DARK : COLOR_HOLO_BODY_LIGHT);
    boneMat.emissiveIntensity = isDark ? 0.14 : 0.07;
    jointMat.emissiveIntensity = isDark ? 0.14 : 0.07;
    bodyColor.setHex(isDark ? COLOR_HOLO_BODY_DARK : COLOR_HOLO_BODY_LIGHT);
  };
  applyThemeColors();

  const hideHandMeshes = (): void => {
    if (palmMesh.visible) {
      palmGeom.setDrawRange(0, 0);
      palmMesh.visible = false;
    }
    if (bonesMesh.visible) {
      bonesMesh.count = 0;
      bonesMesh.visible = false;
    }
    if (jointsMesh.visible) {
      jointsMesh.count = 0;
      jointsMesh.visible = false;
    }
    if (tipAccentMesh.visible) {
      tipAccentMesh.count = 0;
      tipAccentMesh.visible = false;
    }
  };

  const hideArCursorMeshes = (): void => {
    if (arCursorRingMesh.visible) {
      arCursorRingMesh.count = 0;
      arCursorRingMesh.visible = false;
    }
    if (arCursorCoreMesh.visible) {
      arCursorCoreMesh.count = 0;
      arCursorCoreMesh.visible = false;
    }
  };

  const hideAllMeshes = (): void => {
    hideHandMeshes();
    hideArCursorMeshes();
  };

  const clearSlots = (): void => {
    for (let i = 0; i < MAX_HANDS; i += 1) {
      const slot = slots[i];
      if (!slot) {
        continue;
      }
      slot.active = false;
      slot.hasDisplay = false;
      slot.pose = 'none';
      slot.smoothCursorScale = AR_CURSOR_IDLE_SCALE;
      slot.smoothCoreScale = AR_CURSOR_CORE_IDLE_SCALE;
      resetHandLeadState(slot.leadState);
    }
    isTwoHandZoom = false;
    gestureKind = 'idle';
    pendingSample = false;
    pinchList.length = 0;
    telemetry.count = 0;
    telemetry.primarySpeed = 0;
    telemetry.primaryPose = 'none';
    telemetry.primaryPointer = null;
    hideAllMeshes();
  };

  const projectScreenToPlane = (
    nx: number,
    ny: number,
    planeDepth: number,
    camera: THREE.PerspectiveCamera,
    out: THREE.Vector3,
  ): void => {
    rayDir.set(nx * 2 - 1, 1 - ny * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    const cosTheta = Math.max(0.2, rayDir.dot(camForward));
    out.copy(camera.position).addScaledVector(rayDir, planeDepth / cosTheta);
  };

  const writePalmMesh = (handIndex: number, worldPts: readonly THREE.Vector3[], span: number): void => {
    const p0 = worldPts[WRIST_IDX];
    const p5 = worldPts[INDEX_MCP_IDX];
    const p17 = worldPts[PINKY_MCP_IDX];
    if (!p0 || !p5 || !p17) {
      return;
    }

    palmEdgeA.subVectors(p5, p0);
    palmEdgeB.subVectors(p17, p0);
    palmNormal.crossVectors(palmEdgeA, palmEdgeB);
    const normLen = palmNormal.length();
    if (normLen > 1e-5) {
      palmNormal.multiplyScalar(1 / normLen);
    } else {
      palmNormal.set(0, 0, 1);
    }

    const halfThick = span * PALM_HALF_THICKNESS_RATIO;
    const baseVertex = handIndex * PALM_VERTS_PER_HAND;
    palmCenter.set(0, 0, 0);

    for (let i = 0; i < PALM_PERIMETER_COUNT; i += 1) {
      const lmIdx = PALM_PERIMETER_INDICES[i] ?? 0;
      const pt = worldPts[lmIdx];
      if (!pt) {
        continue;
      }
      palmCenter.add(pt);

      const frontOffset = (baseVertex + i) * 3;
      palmPosArray[frontOffset] = pt.x + palmNormal.x * halfThick;
      palmPosArray[frontOffset + 1] = pt.y + palmNormal.y * halfThick;
      palmPosArray[frontOffset + 2] = pt.z + palmNormal.z * halfThick;

      const backOffset = (baseVertex + PALM_PERIMETER_COUNT + i) * 3;
      palmPosArray[backOffset] = pt.x - palmNormal.x * halfThick;
      palmPosArray[backOffset + 1] = pt.y - palmNormal.y * halfThick;
      palmPosArray[backOffset + 2] = pt.z - palmNormal.z * halfThick;
    }

    palmCenter.multiplyScalar(1 / PALM_PERIMETER_COUNT);
    const centerThick = halfThick * 1.18;
    const frontCenterOffset = (baseVertex + PALM_PERIMETER_COUNT * 2) * 3;
    palmPosArray[frontCenterOffset] = palmCenter.x + palmNormal.x * centerThick;
    palmPosArray[frontCenterOffset + 1] = palmCenter.y + palmNormal.y * centerThick;
    palmPosArray[frontCenterOffset + 2] = palmCenter.z + palmNormal.z * centerThick;

    const backCenterOffset = (baseVertex + PALM_PERIMETER_COUNT * 2 + 1) * 3;
    palmPosArray[backCenterOffset] = palmCenter.x - palmNormal.x * centerThick;
    palmPosArray[backCenterOffset + 1] = palmCenter.y - palmNormal.y * centerThick;
    palmPosArray[backCenterOffset + 2] = palmCenter.z - palmNormal.z * centerThick;
  };

  return {
    setHandFrame(input: HandFrameBufferInput | null): void {
      if (!input || input.hands.length === 0) {
        clearSlots();
        return;
      }

      isTwoHandZoom = input.isTwoHandZoom;
      actionLock = input.actionLock;
      gestureKind = input.gestureKind ?? 'idle';
      currentAspectRatio =
        input.aspectRatio !== undefined &&
        Number.isFinite(input.aspectRatio) &&
        input.aspectRatio >= 0.1 &&
        input.aspectRatio <= 10
          ? input.aspectRatio
          : 1;
      pinchLockout = Boolean(input.lockout);

      const count = Math.min(MAX_HANDS, input.hands.length);
      const handPalms: HandPalmInput[] = [];
      for (let i = 0; i < count; i += 1) {
        const hand = input.hands[i];
        if (hand) {
          handPalms.push(getHandPalmInput(hand));
        }
      }
      const assigned = assignHandSlots(
        handPalms,
        [getSlotPalmSnapshot(slots[0]), getSlotPalmSnapshot(slots[1])],
        currentAspectRatio,
      );

      const used0 = assigned[0] === 0 || assigned[1] === 0;
      const used1 = assigned[0] === 1 || assigned[1] === 1;
      if (!used0) {
        slots[0].active = false;
        slots[0].hasDisplay = false;
        slots[0].pose = 'none';
        resetHandLeadState(slots[0].leadState);
      }
      if (!used1) {
        slots[1].active = false;
        slots[1].hasDisplay = false;
        slots[1].pose = 'none';
        resetHandLeadState(slots[1].leadState);
      }

      primarySlotIndex = assigned[0] >= 0 ? assigned[0] : 0;
      for (let i = 0; i < count; i += 1) {
        const hand = input.hands[i];
        const slotIdx = assigned[i];
        if (!hand || slotIdx === undefined || slotIdx < 0) {
          continue;
        }
        const slot = slots[slotIdx];
        if (!slot) {
          continue;
        }
        if (slot.active && palmDistance(hand, slot, currentAspectRatio) >= SLOT_MATCH_MAX_DIST) {
          slot.hasDisplay = false;
          resetHandLeadState(slot.leadState);
        }
        slot.active = true;
        slot.handedness = hand.handedness;
        slot.pose = hand.pose;
        slot.palmScale = Math.max(MIN_PALM_SCALE, hand.palmScale);
        updateHandLeadState(slot.leadState, hand.landmarks, input.captureTimestampMs, {
          aspectRatio: currentAspectRatio,
        });
      }
      pendingSample = true;
    },

    setArCameraMode(active: boolean): void {
      arCameraActive = active;
      if (active) {
        hideHandMeshes();
      } else {
        hideArCursorMeshes();
      }
    },

    setTheme(nextTheme: HandTheme): void {
      theme = nextTheme;
      applyThemeColors();
    },

    hasPendingSample(): boolean {
      return pendingSample;
    },

    warmUp(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): void {
      palmGeom.setDrawRange(0, PALM_INDICES_PER_HAND);
      palmMesh.visible = true;
      bonesMesh.count = 1;
      bonesMesh.visible = true;
      jointsMesh.count = 1;
      jointsMesh.visible = true;
      tipAccentMesh.count = 1;
      tipAccentMesh.visible = true;
      arCursorRingMesh.count = 1;
      arCursorRingMesh.visible = true;
      arCursorCoreMesh.count = 1;
      arCursorCoreMesh.visible = true;

      renderer.compile(scene, camera);

      hideAllMeshes();
    },

    update(
      nowMs: number,
      dtSec: number,
      camera: THREE.PerspectiveCamera,
      reducedMotion: boolean,
    ): void {
      pendingSample = false;

      // Early-exit tuyệt đối khi không có tay để không tốn CPU/GPU mỗi frame rAF.
      if (!slots[0].active && !slots[1].active) {
        hideAllMeshes();
        return;
      }

      const safeDt = Math.min(MAX_DT_SEC, Math.max(0.001, dtSec));
      const xyAlpha = reducedMotion ? 1 : 1 - Math.exp(-XY_DAMPING * safeDt);
      const zAlpha = reducedMotion ? 1 : 1 - Math.exp(-Z_DAMPING * safeDt);
      const palmSpanAlpha = reducedMotion ? 1 : 1 - Math.exp(-PALM_SPAN_DAMPING * safeDt);
      const cursorAlpha = reducedMotion ? 1 : 1 - Math.exp(-CURSOR_SCALE_DAMPING * safeDt);

      camera.updateMatrixWorld();
      camera.getWorldDirection(camForward);

      let activeCount = 0;
      let palmCount = 0;
      let jointCount = 0;
      let boneCount = 0;
      let accentCount = 0;
      let cursorCount = 0;

      pinchList.length = 0;
      telemetry.primaryPointer = null;
      telemetry.primarySpeed = 0;
      telemetry.primaryPose = 'none';

      for (let sIdx = 0; sIdx < MAX_HANDS; sIdx += 1) {
        const slot = slots[sIdx];
        if (!slot || !slot.active) {
          continue;
        }
        const predictedCount = predictHandLandmarks(slot.leadState, nowMs, slot.predictedPts, {
          aspectRatio: currentAspectRatio,
        });
        if (predictedCount < HAND_LANDMARK_COUNT) {
          continue;
        }

        activeCount += 1;

        for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
          const pred = slot.predictedPts[j];
          const disp = slot.displayPts[j];
          if (!pred || !disp) {
            continue;
          }
          if (!slot.hasDisplay || reducedMotion) {
            disp.x = pred.x;
            disp.y = pred.y;
            disp.z = pred.z;
          } else {
            disp.x += (pred.x - disp.x) * xyAlpha;
            disp.y += (pred.y - disp.y) * xyAlpha;
            disp.z += (pred.z - disp.z) * zAlpha;
          }
        }

        const wristDisp = slot.displayPts[WRIST_IDX];
        const midMcpDisp = slot.displayPts[MIDDLE_MCP_IDX];
        const thumbDisp = slot.displayPts[THUMB_TIP_IDX];
        const indexDisp = slot.displayPts[INDEX_TIP_IDX];
        if (!wristDisp || !midMcpDisp) {
          continue;
        }

        const isPinching = slot.pose === 'pinch' || isTwoHandZoom;
        if (slot.pose === 'pinch' && thumbDisp && indexDisp) {
          const buf = pinchList.length === 0 ? pinchCenterA : pinchCenterB;
          buf.x = (thumbDisp.x + indexDisp.x) * 0.5;
          buf.y = (thumbDisp.y + indexDisp.y) * 0.5;
          pinchList.push(buf);
        }

        let ptrX = indexDisp?.x ?? wristDisp.x;
        let ptrY = indexDisp?.y ?? wristDisp.y;
        if (isPinching && thumbDisp && indexDisp) {
          ptrX = (thumbDisp.x + indexDisp.x) * 0.5;
          ptrY = (thumbDisp.y + indexDisp.y) * 0.5;
        }

        if (sIdx === primarySlotIndex) {
          telemetry.primarySpeed = slot.leadState.handSpeed;
          telemetry.primaryPose = slot.pose;
          primaryPointerBuf.x = ptrX;
          primaryPointerBuf.y = ptrY;
          telemetry.primaryPointer = primaryPointerBuf;
        }

        // Nhánh AR Camera: ẩn hoàn toàn tay 3D, chỉ hiển thị vòng con trỏ XR tối giản.
        if (arCameraActive) {
          slot.hasDisplay = true;
          const showForSlot = sIdx === primarySlotIndex || isTwoHandZoom || slot.pose === 'pinch';
          if (!showForSlot) {
            continue;
          }
          const cursorVisual = resolveArCursorVisual(
            true,
            slot.pose,
            gestureKind,
            isTwoHandZoom,
            actionLock,
            pinchLockout,
          );
          if (reducedMotion) {
            slot.smoothCursorScale = cursorVisual.ringScale;
            slot.smoothCoreScale = cursorVisual.coreScale;
          } else {
            slot.smoothCursorScale += (cursorVisual.ringScale - slot.smoothCursorScale) * cursorAlpha;
            slot.smoothCoreScale += (cursorVisual.coreScale - slot.smoothCoreScale) * cursorAlpha;
          }

          projectScreenToPlane(ptrX, ptrY, HAND_CAMERA_DIST, camera, cursorPos);
          cursorColor.setHex(cursorVisual.colorHex);

          scaleVec.setScalar(AR_CURSOR_BASE_RADIUS * slot.smoothCursorScale);
          instMat.compose(cursorPos, camera.quaternion, scaleVec);
          arCursorRingMesh.setMatrixAt(cursorCount, instMat);
          arCursorRingMesh.setColorAt(cursorCount, cursorColor);

          scaleVec.setScalar(AR_CURSOR_BASE_RADIUS * slot.smoothCoreScale);
          instMat.compose(cursorPos, camera.quaternion, scaleVec);
          arCursorCoreMesh.setMatrixAt(cursorCount, instMat);
          arCursorCoreMesh.setColorAt(cursorCount, cursorColor);
          cursorCount += 1;
          continue;
        }

        // Nhánh nền sạch (Hologram XR): thu gọn ~46%, lòng bàn tay liền mạch, xương-khớp khít 100%.
        projectScreenToPlane(wristDisp.x, wristDisp.y, HAND_CAMERA_DIST, camera, wristBasePos);
        projectScreenToPlane(midMcpDisp.x, midMcpDisp.y, HAND_CAMERA_DIST, camera, middleMcpBasePos);
        const rawWorldPalmSpan = Math.max(1e-3, wristBasePos.distanceTo(middleMcpBasePos));
        const targetVisualSpan = computeVisualPalmSpan(rawWorldPalmSpan);

        if (!slot.hasDisplay || reducedMotion) {
          slot.smoothVisualPalmSpan = targetVisualSpan;
          slot.hasDisplay = true;
        } else {
          slot.smoothVisualPalmSpan +=
            (targetVisualSpan - slot.smoothVisualPalmSpan) * palmSpanAlpha;
        }

        const visualRatio = slot.smoothVisualPalmSpan / rawWorldPalmSpan;
        const safePalm = Math.max(MIN_PALM_SCALE, slot.palmScale);
        const wristZ = wristDisp.z;

        for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
          const disp = slot.displayPts[j];
          const worldPt = slot.worldPts[j];
          if (!disp || !worldPt) {
            continue;
          }
          const relZNorm = Math.min(
            MAX_REL_Z_NORM,
            Math.max(-MAX_REL_Z_NORM, (disp.z - wristZ) / safePalm),
          );
          const planeDepth =
            HAND_CAMERA_DIST + relZNorm * slot.smoothVisualPalmSpan * Z_CURVATURE_SCALE;
          projectScreenToPlane(disp.x, disp.y, planeDepth, camera, worldPt);
          slot.jointRadii[j] = (JOINT_RADIUS_FACTOR[j] ?? 0.04) * slot.smoothVisualPalmSpan;
        }

        // Thu tỷ lệ bàn tay quanh đầu ngón trỏ (indexTip) để giữ 1:1 tọa độ tương tác màn hình.
        const indexWorld = slot.worldPts[INDEX_TIP_IDX];
        if (indexWorld) {
          anchorPos.copy(indexWorld);
          for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
            const worldPt = slot.worldPts[j];
            if (!worldPt) {
              continue;
            }
            worldPt.sub(anchorPos).multiplyScalar(visualRatio).add(anchorPos);
          }
        }

        writePalmMesh(palmCount, slot.worldPts, slot.smoothVisualPalmSpan);
        palmCount += 1;

        const tipAccent = resolveTipAccent(
          slot.pose,
          gestureKind,
          isTwoHandZoom,
          actionLock,
          pinchLockout,
        );
        if (tipAccent.colorHex !== null) {
          accentColor.setHex(tipAccent.colorHex);
        }

        for (let j = 0; j < HAND_LANDMARK_COUNT; j += 1) {
          const worldPt = slot.worldPts[j];
          if (!worldPt) {
            continue;
          }
          const radius = slot.jointRadii[j] ?? 0.025;
          jointColor.copy(bodyColor);
          if (tipAccent.colorHex !== null && shouldAccentJoint(j, tipAccent.kind)) {
            jointColor.lerp(accentColor, 0.72);
          }
          scaleVec.setScalar(radius);
          instMat.compose(worldPt, identityQuat, scaleVec);
          jointsMesh.setMatrixAt(jointCount, instMat);
          jointsMesh.setColorAt(jointCount, jointColor);
          jointCount += 1;
        }

        for (let bIdx = 0; bIdx < FINGER_BONE_CONNECTIONS.length; bIdx += 1) {
          const pair = FINGER_BONE_CONNECTIONS[bIdx];
          if (!pair) {
            continue;
          }
          const idxA = pair[0];
          const idxB = pair[1];
          const ptA = slot.worldPts[idxA];
          const ptB = slot.worldPts[idxB];
          if (!ptA || !ptB) {
            continue;
          }
          dirVec.subVectors(ptB, ptA);
          const len = dirVec.length();
          if (len <= MIN_BONE_LENGTH) {
            continue;
          }
          dirVec.multiplyScalar(1 / len);
          midVec.addVectors(ptA, ptB).multiplyScalar(0.5);
          if (dirVec.y < -0.9999) {
            boneQuat.set(1, 0, 0, 0);
          } else {
            boneQuat.setFromUnitVectors(upVec, dirVec);
          }
          // Đáy ống (ptA) = rA, đỉnh ống (ptB) = rA * BONE_TOP_RADIUS_RATIO ≈ rB → khít mượt không lộ vết chồng.
          const rA = slot.jointRadii[idxA] ?? 0.025;
          scaleVec.set(rA, len, rA);
          instMat.compose(midVec, boneQuat, scaleVec);
          bonesMesh.setMatrixAt(boneCount, instMat);
          boneCount += 1;
        }

        if (tipAccent.active && tipAccent.colorHex !== null) {
          const thumbWorld = slot.worldPts[THUMB_TIP_IDX];
          if (
            (tipAccent.kind === 'pinch' || tipAccent.kind === 'zoom') &&
            thumbWorld &&
            indexWorld
          ) {
            midVec.addVectors(thumbWorld, indexWorld).multiplyScalar(0.5);
            scaleVec.setScalar(
              (slot.jointRadii[INDEX_TIP_IDX] ?? 0.02) * TIP_ACCENT_SCALE,
            );
            instMat.compose(midVec, identityQuat, scaleVec);
            tipAccentMesh.setMatrixAt(accentCount, instMat);
            tipAccentMesh.setColorAt(accentCount, accentColor);
            accentCount += 1;
          } else if (tipAccent.kind === 'point' && indexWorld) {
            scaleVec.setScalar(
              (slot.jointRadii[INDEX_TIP_IDX] ?? 0.02) * TIP_ACCENT_SCALE,
            );
            instMat.compose(indexWorld, identityQuat, scaleVec);
            tipAccentMesh.setMatrixAt(accentCount, instMat);
            tipAccentMesh.setColorAt(accentCount, accentColor);
            accentCount += 1;
          }
        }
      }

      telemetry.count = activeCount;

      if (arCameraActive) {
        hideHandMeshes();
        if (cursorCount === 0) {
          hideArCursorMeshes();
          return;
        }
        arCursorRingMesh.count = cursorCount;
        arCursorRingMesh.visible = true;
        arCursorRingMesh.instanceMatrix.needsUpdate = true;
        if (arCursorRingMesh.instanceColor) {
          arCursorRingMesh.instanceColor.needsUpdate = true;
        }
        arCursorCoreMesh.count = cursorCount;
        arCursorCoreMesh.visible = true;
        arCursorCoreMesh.instanceMatrix.needsUpdate = true;
        if (arCursorCoreMesh.instanceColor) {
          arCursorCoreMesh.instanceColor.needsUpdate = true;
        }
        return;
      }

      hideArCursorMeshes();
      if (palmCount === 0 || jointCount === 0) {
        hideHandMeshes();
        return;
      }

      palmGeom.setDrawRange(0, palmCount * PALM_INDICES_PER_HAND);
      palmPosAttr.needsUpdate = true;
      palmGeom.computeVertexNormals();
      palmMesh.visible = true;

      jointsMesh.count = jointCount;
      jointsMesh.visible = true;
      jointsMesh.instanceMatrix.needsUpdate = true;
      if (jointsMesh.instanceColor) {
        jointsMesh.instanceColor.needsUpdate = true;
      }

      bonesMesh.count = boneCount;
      bonesMesh.visible = boneCount > 0;
      bonesMesh.instanceMatrix.needsUpdate = true;

      if (accentCount > 0) {
        tipAccentMesh.count = accentCount;
        tipAccentMesh.visible = true;
        tipAccentMesh.instanceMatrix.needsUpdate = true;
        if (tipAccentMesh.instanceColor) {
          tipAccentMesh.instanceColor.needsUpdate = true;
        }
      } else if (tipAccentMesh.visible) {
        tipAccentMesh.count = 0;
        tipAccentMesh.visible = false;
      }
    },

    getTelemetry(): RenderedHandTelemetry {
      return telemetry;
    },

    dispose(): void {
      clearSlots();
      scene.remove(
        palmMesh,
        bonesMesh,
        jointsMesh,
        tipAccentMesh,
        arCursorRingMesh,
        arCursorCoreMesh,
      );
      bonesMesh.dispose();
      jointsMesh.dispose();
      tipAccentMesh.dispose();
      arCursorRingMesh.dispose();
      arCursorCoreMesh.dispose();
      palmGeom.dispose();
      boneGeom.dispose();
      jointGeom.dispose();
      tipAccentGeom.dispose();
      arCursorRingGeom.dispose();
      arCursorCoreGeom.dispose();
      palmMat.dispose();
      boneMat.dispose();
      jointMat.dispose();
      tipAccentMat.dispose();
      arCursorRingMat.dispose();
      arCursorCoreMat.dispose();
    },
  };
}
