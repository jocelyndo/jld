// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  angularGain,
  createGestureState,
  GAIN_MAX,
  GAIN_MIN,
  POST_RELEASE_BRAKE_GUARD_MS,
  quatBetween,
  type ActionLock,
  type Command,
  type HandFrame,
  type SceneTarget,
} from '../../packages/gesture-engine/src/index';
import { makeFrame, replay, type SyntheticPose } from './fixtures';

type HandSpec = Parameters<typeof makeFrame>[1][number];

const MULTI_TARGETS: readonly SceneTarget[] = [
  { id: 'pyramid-1', x: 0.25, y: 0.5, radius: 0.15 },
  { id: 'cube-2', x: 0.55, y: 0.5, radius: 0.15 },
  { id: 'sphere-3', x: 0.82, y: 0.5, radius: 0.15 },
];

function seq(
  startMs: number,
  count: number,
  at: (i: number) => readonly HandSpec[],
  options?: {
    readonly targets?: readonly SceneTarget[];
    readonly activeObjectId?: string | null;
    readonly actionLock?: ActionLock;
  },
  stepMs = 40,
): HandFrame[] {
  return Array.from({ length: count }, (_, i) => makeFrame(startMs + i * stepMs, at(i), options));
}

const kinds = (commands: readonly Command[]): readonly string[] => commands.map((c) => c.kind);
const start = () => createGestureState('explore', true);

describe('T1-G tách bạch 5 dáng tay: 1 ngón rà (🔵), chụm cầm/gạt (🟡), không tự phanh', () => {
  it('chỉ 1 ngón rà chọn cube-2 không phát phanh; chụm 1 tay cầm & di chuyển đúng cube-2', () => {
    const out = replay(start(), [
      ...seq(0, 6, () => [{ pose: 'point', x: 0.6, y: 0.62 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(240, 8, (i) => [{ pose: 'pinch', x: 0.56 + i * 0.015, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    expect(out.commands.some((c) => c.kind === 'hover' && c.id === 'cube-2')).toBe(true);
    expect(out.commands.find((c) => c.kind === 'select')).toEqual({ kind: 'select', id: 'cube-2' });
    const moves = out.commands.filter((c) => c.kind === 'move');
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.id === 'cube-2' && m.to !== undefined)).toBe(true);
    expect(kinds(out.commands)).not.toContain('rotate');
  });

  it('vung nhanh rồi mở tay ra (gạt hình) sinh flick và KHÔNG bị tự phanh trong 320ms đầu', () => {
    const flickRun = replay(start(), [
      ...seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.055, y: 0.5 - i * 0.02 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      // Mở 5 ngón ngay sau khi vung để thả vật (trong cửa sổ bảo vệ < 320ms)
      ...seq(240, 5, () => [{ pose: 'open', x: 0.56, y: 0.38 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    const flickIdx = flickRun.commands.findIndex((c) => c.kind === 'flick');
    expect(flickIdx).toBeGreaterThanOrEqual(0);
    const afterFlick = flickRun.commands.slice(flickIdx + 1);
    expect(afterFlick.some((c) => c.kind === 'brake')).toBe(false);
  });
});

describe('T1-G nắm đấm xoay 360° (🟣), xòe 5 ngón phanh (🔴) & khóa 1 chế độ (ActionLock)', () => {
  it('nắm đấm (kể cả che 1 khớp) xoay 360°, nhả sinh spin, qua 320ms giữ xòe 5 ngón 150ms mới phanh', () => {
    const rotateRun = replay(start(), [
      ...seq(
        0,
        8,
        (i) => [
          {
            pose: i % 2 === 0 ? 'fist' : 'fist_occluded',
            x: 0.35 + i * 0.03,
            y: 0.35 + i * 0.025,
          },
        ],
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2' },
      ),
      ...seq(320, 3, () => [{ pose: 'none', x: 0.58, y: 0.55 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    ]);

    const rotates = rotateRun.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(kinds(rotateRun.commands)).not.toContain('move');
    expect(rotateRun.commands.find((c) => c.kind === 'spin')).toBeDefined();

    // Đợi qua cửa sổ bảo vệ sau khi nhả rồi giữ xòe 5 ngón yên >= 150ms -> phanh đúng 1 lần
    const braked = replay(
      rotateRun.state,
      seq(420 + POST_RELEASE_BRAKE_GUARD_MS, 10, () => [{ pose: 'open', x: 0.58, y: 0.55 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    );
    expect(braked.commands.filter((c) => c.kind === 'brake')).toHaveLength(1);
  });

  it('actionLock = rotate ép cả chụm lẫn nắm đấm chỉ xoay, tuyệt đối không phát move', () => {
    const out = replay(
      start(),
      seq(0, 8, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.025, y: 0.5 + i * 0.01 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
        actionLock: 'rotate',
      }),
    );
    expect(kinds(out.commands)).toContain('rotate');
    expect(kinds(out.commands)).not.toContain('move');
  });

  it('độ nhạy góc phi tuyến tăng đơn điệu theo tốc độ và kẹp hai đầu', () => {
    expect(angularGain(0)).toBe(GAIN_MIN);
    expect(angularGain(100)).toBe(GAIN_MAX);
    expect(angularGain(2)).toBeLessThan(angularGain(5));
  });
});

describe('T1-G ưu tiên cứng 2 tay chụm zoom (🟢 P1) > 1 tay', () => {
  const twoHands = (spread: number, pose: SyntheticPose = 'pinch'): HandSpec[] => [
    { pose, x: 0.5 - spread, y: 0.5, handedness: 'Left' },
    { pose, x: 0.5 + spread, y: 0.5, handedness: 'Right' },
  ];

  it('2 tay cùng chụm phát transform zoom & quaternion, không phát move hay rotate đơn', () => {
    const out = replay(
      start(),
      seq(0, 10, (i) => twoHands(0.1 + i * 0.015), {
        targets: MULTI_TARGETS,
        activeObjectId: 'sphere-3',
      }),
    );
    const transforms = out.commands.filter((c) => c.kind === 'transform');
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms.every((t) => t.id === 'sphere-3' && t.factor > 1)).toBe(true);
    expect(kinds(out.commands)).not.toContain('move');
    expect(kinds(out.commands)).not.toContain('rotate');
  });

  it('quatBetween quay vector hai tay 90° quanh trục Z chuẩn xác', () => {
    const q = quatBetween({ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    expect(q.z).toBeCloseTo(Math.SQRT1_2, 9);
    expect(q.w).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it('2 tay chụm bị đảo nhãn Left/Right giữa chừng vẫn giữ quaternion liên tục không lật 180°', () => {
    const frames: HandFrame[] = Array.from({ length: 10 }, (_, i) => {
      const spread = 0.12 + i * 0.01;
      const flipped = i >= 5;
      return makeFrame(
        i * 40,
        [
          {
            pose: 'pinch',
            x: 0.5 - spread,
            y: 0.5,
            handedness: flipped ? 'Right' : 'Left',
          },
          {
            pose: 'pinch',
            x: 0.5 + spread,
            y: 0.5,
            handedness: flipped ? 'Left' : 'Right',
          },
        ],
        { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' },
      );
    });
    const out = replay(start(), frames);
    const transforms = out.commands.filter((c) => c.kind === 'transform');
    expect(transforms.length).toBeGreaterThan(4);
    expect(transforms.every((t) => Math.abs(t.rotation.w) > 0.95)).toBe(true);
  });
});

describe('T1-G khắc phục đẳng hướng xoay, mục tiêu hover, thả yên không văng và chặn trượt fist→pinch', () => {
  const withAspect = (frames: readonly HandFrame[], aspectRatio: number): HandFrame[] =>
    frames.map((frame) => ({
      ...frame,
      aspectRatio,
      hands: frame.hands.map((hand) => ({
        ...hand,
        landmarks: hand.landmarks.map((pt) => ({
          x: pt.x,
          y: 0.5 + (pt.y - 0.5) * aspectRatio,
          z: pt.z,
        })),
      })),
    }));

  it('xoay nắm đấm trên màn hình 16:9 tạo biên độ ngang/dọc đẳng hướng khi cùng quãng đường vật lý', () => {
    const aspect = 16 / 9;
    const horizRun = replay(
      start(),
      withAspect(
        seq(0, 8, (i) => [{ pose: 'fist', x: 0.35 + i * 0.02, y: 0.5 }], {
          targets: MULTI_TARGETS,
          activeObjectId: 'cube-2',
        }),
        aspect,
      ),
    );
    const vertRun = replay(
      start(),
      withAspect(
        seq(0, 8, (i) => [{ pose: 'fist', x: 0.5, y: 0.35 + i * 0.02 }], {
          targets: MULTI_TARGETS,
          activeObjectId: 'cube-2',
        }),
        aspect,
      ),
    );

    const sumDx = horizRun.commands
      .filter((c) => c.kind === 'rotate')
      .reduce((acc, c) => acc + Math.abs(c.dx), 0);
    const sumDy = vertRun.commands
      .filter((c) => c.kind === 'rotate')
      .reduce((acc, c) => acc + Math.abs(c.dy), 0);

    expect(sumDx).toBeGreaterThan(0.1);
    expect(Math.abs(sumDx - sumDy) / sumDx).toBeLessThan(0.05);
  });

  it('rà 1 ngón vào cube-2 rồi nắm đấm sẽ xoay đúng cube-2 và không phát brake/grab thừa', () => {
    const out = replay(start(), [
      ...seq(0, 5, () => [{ pose: 'point', x: 0.6, y: 0.62 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(200, 6, (i) => [{ pose: 'fist', x: 0.55 + i * 0.025, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    const rotates = out.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(kinds(out.commands)).not.toContain('brake');
    expect(kinds(out.commands)).not.toContain('grab');
  });

  it('đang xoay nắm đấm mà chớp sang pinch lúc thả vẫn phát spin và không nhảy vào pinch_move', () => {
    const out = replay(start(), [
      ...seq(0, 7, (i) => [{ pose: 'fist', x: 0.3 + i * 0.035, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
      ...seq(280, 4, (i) => [{ pose: 'pinch', x: 0.52 + i * 0.02, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    ]);

    expect(out.commands.some((c) => c.kind === 'spin')).toBe(true);
    expect(kinds(out.commands)).not.toContain('move');
    expect(kinds(out.commands)).not.toContain('grab');
  });

  it('kéo pinch tới vị trí mới rồi giữ yên >= 200ms mới mở tay sẽ đặt êm, không phát flick', () => {
    const out = replay(start(), [
      ...seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.04, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(240, 6, () => [{ pose: 'pinch', x: 0.45, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(480, 4, () => [{ pose: 'open', x: 0.45, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    expect(out.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(out.commands.some((c) => c.kind === 'flick')).toBe(false);
  });
});
