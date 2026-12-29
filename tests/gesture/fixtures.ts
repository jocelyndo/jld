// © 2026 JLD. Bảo lưu mọi quyền.
import type { Vec3 } from '../../packages/geo-kernel/src/index';
import {
  step,
  type ActionLock,
  type Command,
  type GestureMachineState,
  type HandFrame,
  type ObjectId,
  type SceneTarget,
} from '../../packages/gesture-engine/src/index';

export type SyntheticPose =
  'point' | 'open' | 'open_tilted' | 'fist' | 'fist_occluded' | 'pinch' | 'pinch_curled' | 'none';

export function makeHandLandmarks(
  pose: SyntheticPose,
  cx = 0.5,
  cy = 0.5,
  scale = 0.12,
): readonly Vec3[] {
  const pts: Vec3[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const set = (idx: number, dx: number, dy: number, dz = 0): void => {
    pts[idx] = { x: cx + dx * scale, y: cy + dy * scale, z: dz * scale };
  };

  set(0, 0, 1.0);
  set(1, -0.35, 0.7);
  set(2, -0.55, 0.4);
  set(3, -0.7, 0.15);

  set(5, -0.35, 0.05);
  set(9, 0, 0);
  set(13, 0.3, 0.08);
  set(17, 0.55, 0.2);

  if (pose === 'open') {
    set(4, -0.9, -0.1);
    set(6, -0.4, -0.45);
    set(7, -0.42, -0.75);
    set(8, -0.45, -1.05);
    set(10, 0, -0.55);
    set(11, 0, -0.85);
    set(12, 0, -1.15);
    set(14, 0.32, -0.45);
    set(15, 0.34, -0.75);
    set(16, 0.36, -1.05);
    set(18, 0.62, -0.3);
    set(19, 0.66, -0.55);
    set(20, 0.7, -0.8);
  } else if (pose === 'open_tilted') {
    set(4, -0.32, 0.12, -0.35);
    set(6, -0.36, -0.25, -0.35);
    set(7, -0.37, -0.42, -0.58);
    set(8, -0.38, -0.58, -0.8);
    set(10, 0, -0.3, -0.38);
    set(11, 0, -0.48, -0.62);
    set(12, 0, -0.65, -0.85);
    set(14, 0.3, -0.25, -0.35);
    set(15, 0.31, -0.42, -0.58);
    set(16, 0.32, -0.58, -0.8);
    set(18, 0.56, -0.12, -0.25);
    set(19, 0.57, -0.22, -0.42);
    set(20, 0.58, -0.32, -0.58);
  } else if (pose === 'point') {
    // Chỉ 1 ngón trỏ thẳng, 3 ngón giữa–nhẫn–út gập sát
    set(4, -0.1, 0.4);
    set(6, -0.4, -0.45);
    set(7, -0.42, -0.75);
    set(8, -0.45, -1.05);
    set(10, 0, -0.22);
    set(11, 0, 0.15);
    set(12, 0, 0.35);
    set(14, 0.3, -0.18);
    set(15, 0.25, 0.15);
    set(16, 0.22, 0.36);
    set(18, 0.52, -0.05);
    set(19, 0.46, 0.2);
    set(20, 0.42, 0.4);
  } else if (pose === 'fist') {
    set(4, -0.15, 0.3);
    set(6, -0.35, -0.2);
    set(7, -0.3, 0.15);
    set(8, -0.22, 0.32);
    set(10, 0, -0.22);
    set(11, 0, 0.15);
    set(12, 0, 0.35);
    set(14, 0.3, -0.18);
    set(15, 0.25, 0.15);
    set(16, 0.22, 0.36);
    set(18, 0.52, -0.05);
    set(19, 0.46, 0.2);
    set(20, 0.42, 0.4);
  } else if (pose === 'fist_occluded') {
    set(4, -0.15, 0.3);
    set(6, -0.35, -0.2);
    set(7, -0.3, 0.15);
    set(8, -0.22, 0.32);
    set(10, 0, -0.22);
    set(11, 0, 0.15);
    set(12, 0, 0.35);
    set(14, 0.3, -0.18);
    set(15, 0.25, 0.15);
    set(16, 0.22, 0.36);
    set(18, 0.58, -0.1);
    set(19, 0.62, -0.22);
    set(20, 0.65, -0.35);
  } else if (pose === 'pinch') {
    set(4, -0.3, -0.45);
    set(6, -0.38, -0.35);
    set(7, -0.34, -0.42);
    set(8, -0.28, -0.46);
    set(10, 0, -0.55);
    set(11, 0, -0.85);
    set(12, 0, -1.15);
    set(14, 0.32, -0.45);
    set(15, 0.34, -0.75);
    set(16, 0.36, -1.05);
    set(18, 0.62, -0.3);
    set(19, 0.66, -0.55);
    set(20, 0.7, -0.8);
  } else if (pose === 'pinch_curled') {
    set(4, -0.24, -0.44);
    set(6, -0.36, -0.32);
    set(7, -0.32, -0.4);
    set(8, -0.22, -0.46);
    set(10, 0, -0.22);
    set(11, 0, 0.15);
    set(12, 0, 0.35);
    set(14, 0.3, -0.18);
    set(15, 0.25, 0.15);
    set(16, 0.22, 0.36);
    set(18, 0.52, -0.05);
    set(19, 0.46, 0.2);
    set(20, 0.42, 0.4);
  } else {
    // Dáng trung gian nghỉ (3 ngón mở lửng, ngón cái khép)
    set(4, 0.2, 0.35);
    set(6, -0.4, -0.45);
    set(7, -0.42, -0.75);
    set(8, -0.45, -1.05);
    set(10, 0, -0.55);
    set(11, 0, -0.85);
    set(12, 0, -1.15);
    set(14, 0.32, -0.45);
    set(15, 0.34, -0.75);
    set(16, 0.36, -1.05);
    set(18, 0.52, -0.05);
    set(19, 0.46, 0.2);
    set(20, 0.42, 0.4);
  }

  return pts;
}

export function makeFrame(
  timestampMs: number,
  hands: readonly {
    readonly pose: SyntheticPose;
    readonly x?: number;
    readonly y?: number;
    readonly scale?: number;
    readonly handedness?: 'Left' | 'Right';
  }[],
  options?: {
    readonly targets?: readonly SceneTarget[];
    readonly activeObjectId?: ObjectId | null;
    readonly actionLock?: ActionLock;
  },
): HandFrame {
  return {
    timestampMs,
    hands: hands.map((h) => ({
      handedness: h.handedness ?? 'Right',
      landmarks: makeHandLandmarks(h.pose, h.x ?? 0.5, h.y ?? 0.5, h.scale ?? 0.12),
    })),
    targets: options?.targets,
    activeObjectId: options?.activeObjectId,
    actionLock: options?.actionLock,
  };
}

export function replay(
  initial: GestureMachineState,
  frames: readonly HandFrame[],
): { readonly state: GestureMachineState; readonly commands: readonly Command[] } {
  let state = initial;
  const commands: Command[] = [];
  for (const frame of frames) {
    const out = step(state, frame);
    state = out.state;
    commands.push(...out.commands);
  }
  return { state, commands };
}
