// © 2026 JLD. Bảo lưu mọi quyền.
import type { Plane, PointId, Vec3 } from '@jld/geo-kernel';

export type ObjectId = string;

export const HAND_LANDMARK_COUNT = 21;
export const ROTATE_DRAG_RAD_PER_UNIT = 5.6;
export const SGK_DEFAULT_ROT_X = 0.34;
export const SGK_DEFAULT_ROT_Y = -0.58;

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface SceneTarget {
  readonly id: ObjectId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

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
  | 'corner_delete'
  | 'pinch_rotate'
  | 'two_hand_zoom';

export type Command =
  | { kind: 'hover'; id: ObjectId | null; point: ScreenPoint | null }
  | { kind: 'select'; id: ObjectId }
  | { kind: 'move'; id: ObjectId; dx: number; dy: number; to?: ScreenPoint }
  | {
      kind: 'delete';
      id: ObjectId;
      corner: DeleteCorner;
      mode: CornerDeleteMode;
      vx?: number;
      vy?: number;
    }
  | { kind: 'rotate'; dx: number; dy: number; id?: ObjectId }
  | { kind: 'grab'; points: readonly ScreenPoint[]; id?: ObjectId }
  | { kind: 'release'; id?: ObjectId }
  | { kind: 'zoom'; factor: number; id?: ObjectId }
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
  readonly enableRotate?: boolean;
}

export type GestureMode = 'explore' | 'construct' | 'cut_unfold' | 'play';

export interface GestureState {
  readonly mode: GestureMode;
  readonly active: boolean;
  readonly sinceMs: number | null;
  readonly dwellProgress?: number;
  readonly dwellTargetId?: ObjectId | null;
  readonly activeTargetId?: ObjectId | null;
  readonly lockout?: boolean;
  readonly cornerDeleteHint?: CornerDeleteHint;
}
