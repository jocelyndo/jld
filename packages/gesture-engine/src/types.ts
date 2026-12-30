// © 2026 JLD. Bảo lưu mọi quyền.
import type { Plane, PointId, Vec3 } from '@jld/geo-kernel';

export type ObjectId = string;

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

export interface SceneTarget {
  readonly id: ObjectId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export type ActionLock = 'auto' | 'move' | 'rotate' | 'zoom';

export type InteractionMode = 'direct' | 'focus';

export type DeleteCorner = 'bottom_left' | 'bottom_right';

export type CornerDeleteMode = 'drag' | 'flick';

export interface CornerDeleteHint {
  readonly active: boolean;
  readonly targetCorner: DeleteCorner | null;
  readonly mode: CornerDeleteMode | null;
  readonly leftIntensity: number;
  readonly rightIntensity: number;
}

export type HoloGestureKind =
  | 'idle'
  | 'hover'
  | 'dwell'
  | 'point_carry'
  | 'flick'
  | 'corner_delete'
  | 'pinch_rotate'
  | 'two_hand_zoom'
  | 'brake';

export type Command =
  | { kind: 'hover'; id: ObjectId | null; point: ScreenPoint | null }
  | { kind: 'select'; id: ObjectId }
  | { kind: 'move'; id: ObjectId; dx: number; dy: number; to?: ScreenPoint }
  | { kind: 'flick'; id: ObjectId; vx: number; vy: number }
  | {
      kind: 'delete';
      id: ObjectId;
      corner: DeleteCorner;
      mode: CornerDeleteMode;
      vx?: number;
      vy?: number;
    }
  | { kind: 'rotate'; dx: number; dy: number; id?: ObjectId }
  | { kind: 'spin'; velocity: number; velocityY?: number; id?: ObjectId }
  | { kind: 'grab'; points: readonly ScreenPoint[]; id?: ObjectId }
  | { kind: 'release'; id?: ObjectId; releaseSpeed?: number }
  | { kind: 'transform'; panX: number; panY: number; rotation: Quat; factor: number; id?: ObjectId }
  | { kind: 'brake'; id?: ObjectId }
  | { kind: 'zoom'; factor: number; id?: ObjectId }
  | { kind: 'toss'; speed: number; id?: ObjectId }
  | { kind: 'dragPoint'; id: PointId; to: Vec3 }
  | { kind: 'cut'; plane: Plane }
  | { kind: 'undo' }
  | { kind: 'redo' };

export interface HandFrame {
  readonly timestampMs: number;
  readonly hands: readonly {
    readonly landmarks: readonly Vec3[];
    readonly handedness: 'Left' | 'Right';
  }[];
  readonly aspectRatio?: number;
  readonly targets?: readonly SceneTarget[];
  readonly activeObjectId?: ObjectId | null;
  readonly actionLock?: ActionLock;
  readonly interactionMode?: InteractionMode;
}

export type GestureMode = 'explore' | 'construct' | 'cut_unfold' | 'play';

export interface GestureState {
  readonly mode: GestureMode;
  readonly active: boolean;
  readonly sinceMs: number | null;
  readonly dwellProgress?: number;
  readonly dwellTargetId?: ObjectId | null;
  readonly edgeOrbitActive?: boolean;
  readonly activeTargetId?: ObjectId | null;
  readonly lockout?: boolean;
  readonly cornerDeleteHint?: CornerDeleteHint;
}
