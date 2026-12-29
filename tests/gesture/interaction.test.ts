// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  angularGain,
  BRAKE_HOLD_MS,
  createGestureState,
  GAIN_MAX,
  GAIN_MIN,
  POINT_DWELL_MS,
  POINT_DWELL_RADIUS,
  POST_RELEASE_BRAKE_GUARD_MS,
  quatBetween,
  step,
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

describe('T1-G 1 ngón trỏ (🔵/🟡): dwell 1,4s chưa khóa; đủ 1,5s khóa & dời 1:1 + flick', () => {
  it('giữ 1 ngón trỏ 1,4s dù rung nhẹ <= 0.035 vẫn chưa khóa; đủ 1,5s khóa cube-2 & dời 1:1', () => {
    const jitterRadius = POINT_DWELL_RADIUS * 0.45;
    const dwellOptions = { targets: MULTI_TARGETS, activeObjectId: 'pyramid-1' };

    const beforeLock = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.6, y: 0.62 }], dwellOptions),
      makeFrame(500, [{ pose: 'point', x: 0.6 + jitterRadius, y: 0.62 }], dwellOptions),
      makeFrame(
        1000,
        [{ pose: 'point', x: 0.6 - jitterRadius, y: 0.62 + jitterRadius }],
        dwellOptions,
      ),
      makeFrame(1400, [{ pose: 'point', x: 0.6, y: 0.62 - jitterRadius }], dwellOptions),
    ]);

    expect(beforeLock.state.internal?.engagement).toBe('idle');
    expect(beforeLock.state.internal?.gestureKind).toBe('dwell');
    expect(beforeLock.state.dwellTargetId).toBe('cube-2');
    expect(beforeLock.state.dwellProgress).toBeGreaterThan(0.9);
    expect(beforeLock.state.dwellProgress).toBeLessThan(1);
    expect(kinds(beforeLock.commands)).not.toContain('select');
    expect(kinds(beforeLock.commands)).not.toContain('move');
    expect(kinds(beforeLock.commands)).not.toContain('brake');

    const locked = step(
      beforeLock.state,
      makeFrame(
        POINT_DWELL_MS,
        [{ pose: 'point', x: 0.6 + jitterRadius * 0.5, y: 0.62 }],
        dwellOptions,
      ),
    );
    expect(locked.state.internal?.engagement).toBe('point_carry');
    expect(locked.commands.find((c) => c.kind === 'select')).toEqual({
      kind: 'select',
      id: 'cube-2',
    });
    expect(locked.commands.some((c) => c.kind === 'grab' && c.id === 'cube-2')).toBe(true);

    const moved = replay(
      locked.state,
      seq(
        POINT_DWELL_MS + 40,
        8,
        (i) => [{ pose: 'point', x: 0.6 + (i + 1) * 0.015, y: 0.62 }],
        dwellOptions,
      ),
    );
    const moves = moved.commands.filter((c) => c.kind === 'move');
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.id === 'cube-2' && m.to !== undefined)).toBe(true);
    expect(kinds(moved.commands)).not.toContain('rotate');
  });

  it('vung nhanh bằng point_carry rồi mở tay ra sinh flick và KHÔNG tự phanh trong 320ms đầu', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'pyramid-1' };
    const locked = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.3, y: 0.62 }], opts),
      makeFrame(POINT_DWELL_MS, [{ pose: 'point', x: 0.3, y: 0.62 }], opts),
    ]);
    expect(locked.state.internal?.engagement).toBe('point_carry');

    const flickRun = replay(locked.state, [
      ...seq(
        POINT_DWELL_MS + 40,
        6,
        (i) => [{ pose: 'point', x: 0.32 + i * 0.055, y: 0.62 - i * 0.02 }],
        opts,
      ),
      ...seq(POINT_DWELL_MS + 280, 5, () => [{ pose: 'open', x: 0.6, y: 0.5 }], opts),
    ]);

    const flickIdx = flickRun.commands.findIndex((c) => c.kind === 'flick');
    expect(flickIdx).toBeGreaterThanOrEqual(0);
    expect(flickRun.commands.some((c) => c.kind === 'release' && c.id === 'pyramid-1')).toBe(true);
    const afterFlick = flickRun.commands.slice(flickIdx + 1);
    expect(afterFlick.some((c) => c.kind === 'brake')).toBe(false);
  });

  it('dời point_carry tới vị trí mới rồi giữ yên >= 200ms mới mở tay sẽ đặt êm, không phát flick', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'pyramid-1' };
    const out = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.3, y: 0.62 }], opts),
      makeFrame(POINT_DWELL_MS, [{ pose: 'point', x: 0.3, y: 0.62 }], opts),
      ...seq(POINT_DWELL_MS + 40, 6, (i) => [{ pose: 'point', x: 0.32 + i * 0.03, y: 0.62 }], opts),
      ...seq(POINT_DWELL_MS + 280, 6, () => [{ pose: 'point', x: 0.47, y: 0.62 }], opts),
      ...seq(POINT_DWELL_MS + 520, 4, () => [{ pose: 'open', x: 0.47, y: 0.62 }], opts),
    ]);

    expect(out.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(out.commands.some((c) => c.kind === 'flick')).toBe(false);
  });
});

describe('T1-G 1 tay chụm xoay 360° (🟣), xòe 5 ngón phanh (🔴) & khóa chế độ (ActionLock)', () => {
  it('1 tay chụm (cả 2 ngón & cụm 5 ngón) chỉ xoay 360°, nhả sinh spin, qua 320ms giữ open 150ms mới phanh', () => {
    const rotateRun = replay(start(), [
      ...seq(
        0,
        8,
        (i) => [
          {
            pose: i % 2 === 0 ? 'pinch' : 'pinch_cluster',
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
    expect(kinds(rotateRun.commands)).not.toContain('grab');
    expect(rotateRun.commands.find((c) => c.kind === 'spin')).toBeDefined();

    // Trong cửa sổ bảo vệ 320ms chưa bắt đầu đếm phanh
    const stillInGuard = replay(
      rotateRun.state,
      seq(
        420,
        4,
        () => [{ pose: 'open', x: 0.58, y: 0.55 }],
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2' },
        50,
      ),
    );
    expect(kinds(stillInGuard.commands)).not.toContain('brake');

    // Qua 320ms bảo vệ, giữ xòe 5 ngón đủ 150ms mới phanh đúng 1 lần
    const afterGuardStart = 420 + POST_RELEASE_BRAKE_GUARD_MS;
    const beforeBrakeHold = replay(
      stillInGuard.state,
      seq(
        afterGuardStart,
        3,
        () => [{ pose: 'open', x: 0.58, y: 0.55 }],
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2' },
        40,
      ),
    );
    expect(kinds(beforeBrakeHold.commands)).not.toContain('brake');

    const braked = replay(
      beforeBrakeHold.state,
      seq(
        afterGuardStart + BRAKE_HOLD_MS,
        4,
        () => [{ pose: 'open', x: 0.58, y: 0.55 }],
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2' },
        40,
      ),
    );
    expect(braked.commands.filter((c) => c.kind === 'brake')).toHaveLength(1);
  });

  it('rà 1 ngón vào cube-2 rồi chụm cụm 5 ngón sẽ xoay đúng cube-2 và không phát brake/move/grab', () => {
    const out = replay(start(), [
      ...seq(0, 5, () => [{ pose: 'point', x: 0.6, y: 0.62 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(200, 6, (i) => [{ pose: 'pinch_cluster', x: 0.55 + i * 0.025, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    const rotates = out.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(kinds(out.commands)).not.toContain('move');
    expect(kinds(out.commands)).not.toContain('brake');
    expect(kinds(out.commands)).not.toContain('grab');
  });

  it('actionLock = rotate chặn dwell/move của point và vẫn cho pinch xoay; actionLock = move chặn pinch xoay', () => {
    const rotateLocked = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.6, y: 0.62 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
        actionLock: 'rotate',
      }),
      makeFrame(POINT_DWELL_MS + 100, [{ pose: 'point', x: 0.64, y: 0.62 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
        actionLock: 'rotate',
      }),
      ...seq(
        POINT_DWELL_MS + 200,
        6,
        (i) => [{ pose: 'pinch', x: 0.3 + i * 0.025, y: 0.5 }],
        {
          targets: MULTI_TARGETS,
          activeObjectId: 'pyramid-1',
          actionLock: 'rotate',
        },
      ),
    ]);
    expect(kinds(rotateLocked.commands)).toContain('rotate');
    expect(kinds(rotateLocked.commands)).not.toContain('move');
    expect(kinds(rotateLocked.commands)).not.toContain('grab');

    const moveLocked = replay(
      start(),
      seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.025, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
        actionLock: 'move',
      }),
    );
    expect(kinds(moveLocked.commands)).not.toContain('rotate');
  });

  it('độ nhạy góc phi tuyến tăng đơn điệu theo tốc độ và kẹp hai đầu', () => {
    expect(angularGain(0)).toBe(GAIN_MIN);
    expect(angularGain(100)).toBe(GAIN_MAX);
    expect(angularGain(2)).toBeLessThan(angularGain(5));
  });
});

describe('T1-G ưu tiên cứng 2 tay chụm zoom/xoay (🟢 P1) > 1 tay', () => {
  const twoHands = (
    spread: number,
    leftPose: SyntheticPose = 'pinch',
    rightPose: SyntheticPose = 'pinch',
  ): HandSpec[] => [
    { pose: leftPose, x: 0.5 - spread, y: 0.5, handedness: 'Left' },
    { pose: rightPose, x: 0.5 + spread, y: 0.5, handedness: 'Right' },
  ];

  it('2 tay cùng chụm (gồm cả cụm 5 ngón) ưu tiên cao nhất, phát transform zoom & quaternion, không phát move hay rotate đơn', () => {
    const out = replay(start(), [
      ...seq(0, 3, (i) => [{ pose: 'pinch', x: 0.35 + i * 0.01, y: 0.5, handedness: 'Left' }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'sphere-3',
      }),
      ...seq(
        120,
        10,
        (i) => twoHands(0.1 + i * 0.015, 'pinch', i % 2 === 0 ? 'pinch' : 'pinch_cluster'),
        { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' },
      ),
    ]);

    const twoHandCommands = out.commands.slice(out.commands.findIndex((c) => c.kind === 'grab'));
    const transforms = twoHandCommands.filter((c) => c.kind === 'transform');
    expect(transforms.length).toBeGreaterThan(0);
    expect(transforms.every((t) => t.id === 'sphere-3' && t.factor > 1)).toBe(true);
    expect(kinds(twoHandCommands)).not.toContain('move');
    expect(kinds(twoHandCommands)).not.toContain('rotate');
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

  it('nhả 1 tay khi đang zoom 2 tay khóa không nhảy sang xoay 1 tay cho tới khi mở tay còn lại', () => {
    const out = replay(start(), [
      ...seq(0, 5, (i) => twoHands(0.12 + i * 0.01), {
        targets: MULTI_TARGETS,
        activeObjectId: 'sphere-3',
      }),
      ...seq(
        200,
        4,
        (i) => [
          { pose: 'pinch', x: 0.34 - i * 0.02, y: 0.5, handedness: 'Left' },
          { pose: 'open', x: 0.68, y: 0.5, handedness: 'Right' },
        ],
        { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' },
      ),
    ]);

    const releaseIdx = out.commands.findIndex((c) => c.kind === 'release');
    expect(releaseIdx).toBeGreaterThanOrEqual(0);
    expect(kinds(out.commands.slice(releaseIdx + 1))).not.toContain('rotate');
    expect(out.state.internal?.lockout).toBe(true);
  });
});

describe('T1-G khắc phục đẳng hướng xoay 1 tay pinch trên màn hình 16:9', () => {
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

  it('xoay pinch trên màn hình 16:9 tạo biên độ ngang/dọc đẳng hướng khi cùng quãng đường vật lý', () => {
    const aspect = 16 / 9;
    const horizRun = replay(
      start(),
      withAspect(
        seq(0, 8, (i) => [{ pose: 'pinch', x: 0.35 + i * 0.02, y: 0.5 }], {
          targets: MULTI_TARGETS,
          activeObjectId: 'cube-2',
        }),
        aspect,
      ),
    );
    const vertRun = replay(
      start(),
      withAspect(
        seq(0, 8, (i) => [{ pose: 'pinch', x: 0.5, y: 0.35 + i * 0.02 }], {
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
});
