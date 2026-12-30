// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  angularGain,
  AXIS_MINOR_FACTOR,
  axisAssist,
  BRAKE_HOLD_MS,
  createGestureState,
  EDGE_ZONE_MARGIN,
  edgeOrbitVelocity,
  findMagneticViewSnap,
  GAIN_MAX,
  GAIN_MIN,
  LOST_HAND_GRACE_MS,
  normalizeQuat,
  POINT_DWELL_MS,
  POINT_DWELL_RADIUS,
  POST_RELEASE_BRAKE_GUARD_MS,
  quatAngularDistanceDeg,
  quatBetween,
  quatFromEulerYXZ,
  ROTATE_DRAG_RAD_PER_UNIT,
  SGK_DEFAULT_ROT_X,
  SGK_DEFAULT_ROT_Y,
  SGK_VIEW_PRESETS,
  shouldAllowMagneticViewSnap,
  step,
  velocityGain,
  VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S,
  VIEW_SNAP_THRESHOLD_DEG,
  type ActionLock,
  type Command,
  type HandFrame,
  type InteractionMode,
  type Quat,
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
    readonly interactionMode?: InteractionMode;
  },
  stepMs = 40,
): HandFrame[] {
  return Array.from({ length: count }, (_, i) => makeFrame(startMs + i * stepMs, at(i), options));
}

const kinds = (commands: readonly Command[]): readonly string[] => commands.map((c) => c.kind);
const start = () => createGestureState('explore', true);

describe('T1-G 1 ngón trỏ (🔵/🟡): dwell 0,5s chưa khóa; đủ 0,6s khóa & dời 1:1 + flick', () => {
  it('giữ 1 ngón trỏ 0,5s dù rung nhẹ <= 0.035 vẫn chưa khóa; đủ 0,6s khóa cube-2 & dời 1:1', () => {
    const jitterRadius = POINT_DWELL_RADIUS * 0.45;
    const dwellOptions = { targets: MULTI_TARGETS, activeObjectId: 'pyramid-1' };

    const beforeLock = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.6, y: 0.62 }], dwellOptions),
      makeFrame(200, [{ pose: 'point', x: 0.6 + jitterRadius, y: 0.62 }], dwellOptions),
      makeFrame(
        350,
        [{ pose: 'point', x: 0.6 - jitterRadius, y: 0.62 + jitterRadius }],
        dwellOptions,
      ),
      makeFrame(500, [{ pose: 'point', x: 0.6, y: 0.62 - jitterRadius }], dwellOptions),
    ]);

    expect(beforeLock.state.internal?.engagement).toBe('idle');
    expect(beforeLock.state.internal?.gestureKind).toBe('dwell');
    expect(beforeLock.state.dwellTargetId).toBe('cube-2');
    expect(beforeLock.state.dwellProgress).toBeGreaterThan(0.8);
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
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2', interactionMode: 'focus' },
      ),
      ...seq(320, 3, () => [{ pose: 'none', x: 0.58, y: 0.55 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
        interactionMode: 'focus',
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

  it('chuyển tiếp 1 tay pinch_rotate -> 2 tay two_hand tái neo tại frame đầu, không nhảy góc hay tỷ lệ', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' };
    const singleRun = replay(
      start(),
      seq(0, 4, (i) => [{ pose: 'pinch', x: 0.35 + i * 0.01, y: 0.5, handedness: 'Left' }], opts),
    );
    expect(singleRun.state.internal?.engagement).toBe('pinch_rotate');

    const enterTwo = step(
      singleRun.state,
      makeFrame(
        160,
        [
          { pose: 'pinch', x: 0.39, y: 0.5, handedness: 'Left' },
          { pose: 'pinch', x: 0.75, y: 0.5, handedness: 'Right' },
        ],
        opts,
      ),
    );
    expect(enterTwo.state.internal?.engagement).toBe('two_hand');
    expect(kinds(enterTwo.commands)).not.toContain('rotate');
    expect(kinds(enterTwo.commands)).not.toContain('transform');

    const nextTwo = step(
      enterTwo.state,
      makeFrame(
        200,
        [
          { pose: 'pinch', x: 0.38, y: 0.5, handedness: 'Left' },
          { pose: 'pinch', x: 0.76, y: 0.5, handedness: 'Right' },
        ],
        opts,
      ),
    );
    const t = nextTwo.commands.find((c) => c.kind === 'transform');
    expect(t).toBeDefined();
    expect(t!.factor).toBeGreaterThanOrEqual(0.9);
    expect(t!.factor).toBeLessThanOrEqual(1.15);
    expect(Math.abs(t!.rotation.w)).toBeGreaterThan(0.98);
  });

  it('chuyển tiếp 2 tay two_hand -> 1 tay pinch_rotate êm ái khi mở hoặc hạ bất kỳ tay nào, không lockout và không nhảy delta', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' };
    const twoRun = replay(
      start(),
      seq(0, 5, (i) => twoHands(0.12 + i * 0.01), opts),
    );
    expect(twoRun.state.internal?.engagement).toBe('two_hand');

    // Trường hợp 1: mở tay phụ (Right) đủ thời gian debounce (OPEN_CONFIRM_MS = 45ms), giữ tay chính (Left)
    const dropRightFirst = step(
      twoRun.state,
      makeFrame(
        200,
        [
          { pose: 'pinch', x: 0.34, y: 0.5, handedness: 'Left' },
          { pose: 'open', x: 0.68, y: 0.5, handedness: 'Right' },
        ],
        opts,
      ),
    );
    const dropRight = step(
      dropRightFirst.state,
      makeFrame(
        250,
        [
          { pose: 'pinch', x: 0.34, y: 0.5, handedness: 'Left' },
          { pose: 'open', x: 0.68, y: 0.5, handedness: 'Right' },
        ],
        opts,
      ),
    );
    expect(dropRight.state.internal?.engagement).toBe('pinch_rotate');
    expect(dropRight.state.internal?.lockout).toBe(false);
    expect(dropRight.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(kinds(dropRight.commands)).not.toContain('rotate');

    const continueRight = replay(
      dropRight.state,
      seq(
        290,
        3,
        (i) => [{ pose: 'pinch', x: 0.34 + (i + 1) * 0.01, y: 0.5, handedness: 'Left' }],
        opts,
      ),
    );
    const contRotates = continueRight.commands.filter((c) => c.kind === 'rotate');
    expect(contRotates.length).toBeGreaterThan(0);
    expect(contRotates.every((r) => r.id === 'sphere-3' && Math.hypot(r.dx, r.dy) < 0.12)).toBe(
      true,
    );

    // Trường hợp 2: hạ hẳn tay chính (Left), giữ tay phụ (Right)
    const dropLeft = step(
      twoRun.state,
      makeFrame(200, [{ pose: 'pinch', x: 0.68, y: 0.5, handedness: 'Right' }], opts),
    );
    expect(dropLeft.state.internal?.engagement).toBe('pinch_rotate');
    expect(dropLeft.state.internal?.primaryHandedness).toBe('Right');
    expect(kinds(dropLeft.commands)).not.toContain('rotate');

    const continueLeft = replay(
      dropLeft.state,
      seq(
        240,
        3,
        (i) => [{ pose: 'pinch', x: 0.68 + (i + 1) * 0.01, y: 0.5, handedness: 'Right' }],
        opts,
      ),
    );
    const leftRotates = continueLeft.commands.filter((c) => c.kind === 'rotate');
    expect(leftRotates.length).toBeGreaterThan(0);
    expect(leftRotates.every((r) => r.id === 'sphere-3' && Math.hypot(r.dx, r.dy) < 0.12)).toBe(
      true,
    );

    // Khi actionLock = 'zoom', hạ 1 tay không được chuyển sang pinch_rotate
    const zoomLockedTwo = replay(
      start(),
      seq(0, 5, (i) => twoHands(0.12 + i * 0.01), { ...opts, actionLock: 'zoom' }),
    );
    const zoomLockedDrop = step(
      zoomLockedTwo.state,
      makeFrame(200, [{ pose: 'pinch', x: 0.34, y: 0.5, handedness: 'Left' }], {
        ...opts,
        actionLock: 'zoom',
      }),
    );
    expect(zoomLockedDrop.state.internal?.engagement).toBe('idle');
    expect(kinds(zoomLockedDrop.commands)).not.toContain('rotate');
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
          interactionMode: 'focus',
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
          interactionMode: 'focus',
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

describe('T1-G Pha 1 nhẹ tay tức thì', () => {
  it('Velocity-Based CD Gain có tỷ lệ GAIN_MAX/GAIN_MIN trong [3.0, 3.5] và an toàn với dt<=0, NaN, Infinity', () => {
    const ratio = GAIN_MAX / GAIN_MIN;
    expect(ratio).toBeGreaterThanOrEqual(3.0);
    expect(ratio).toBeLessThanOrEqual(3.5);
    expect(velocityGain(0.05, 0, 0.12)).toBe(GAIN_MIN);
    expect(velocityGain(0.05, -10, 0.12)).toBe(GAIN_MIN);
    expect(velocityGain(Number.NaN, 16, 0.12)).toBe(GAIN_MIN);
    expect(velocityGain(0.05, 16, 0)).toBe(GAIN_MIN);
    expect(angularGain(Number.NaN)).toBe(GAIN_MIN);
    expect(angularGain(Number.POSITIVE_INFINITY)).toBe(GAIN_MIN);

    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2' };
    const first = step(start(), makeFrame(100, [{ pose: 'pinch', x: 0.4, y: 0.5 }], opts));
    const sameTs = step(first.state, makeFrame(100, [{ pose: 'pinch', x: 0.45, y: 0.5 }], opts));
    const backTs = step(first.state, makeFrame(80, [{ pose: 'pinch', x: 0.45, y: 0.5 }], opts));
    expect(sameTs.commands).toHaveLength(0);
    expect(sameTs.state).toBe(first.state);
    expect(backTs.commands).toHaveLength(0);
    expect(backTs.state).toBe(first.state);
  });

  it('Velocity-Based CD Gain: cùng quãng đường 0.12 nhưng vẩy nhanh tạo góc xoay lớn hơn rõ rệt so với nhích chậm', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2' };
    const fastFrames: HandFrame[] = [
      makeFrame(0, [{ pose: 'pinch', x: 0.35, y: 0.5 }], opts),
      ...seq(16, 4, (i) => [{ pose: 'pinch', x: 0.35 + (i + 1) * 0.03, y: 0.5 }], opts, 16),
      ...seq(80, 6, () => [{ pose: 'pinch', x: 0.47, y: 0.5 }], opts, 16),
    ];
    const slowFrames: HandFrame[] = [
      makeFrame(0, [{ pose: 'pinch', x: 0.35, y: 0.5 }], opts),
      ...seq(40, 24, (i) => [{ pose: 'pinch', x: 0.35 + (i + 1) * 0.005, y: 0.5 }], opts, 40),
      ...seq(1000, 6, () => [{ pose: 'pinch', x: 0.47, y: 0.5 }], opts, 40),
    ];

    const fastRotates = replay(start(), fastFrames).commands.filter((c) => c.kind === 'rotate');
    const slowRotates = replay(start(), slowFrames).commands.filter((c) => c.kind === 'rotate');

    expect(
      [...fastRotates, ...slowRotates].every((r) => Number.isFinite(r.dx) && Number.isFinite(r.dy)),
    ).toBe(true);
    const fastSum = fastRotates.reduce((acc, r) => acc + Math.abs(r.dx), 0);
    const slowSum = slowRotates.reduce((acc, r) => acc + Math.abs(r.dx), 0);
    expect(slowSum).toBeGreaterThan(0);
    expect(fastSum).toBeGreaterThan(slowSum * 1.8);
  });

  it('Smart Axis-Assist: lệch 5° nén trục phụ ~18% (cả ngang và dọc), kéo chéo 45° mở tự do cả 2 trục', () => {
    const tan5 = Math.tan((5 * Math.PI) / 180);
    const horiz = axisAssist(1, tan5);
    expect(horiz.x).toBe(1);
    expect(horiz.y).toBeCloseTo(0.18 * tan5, 3);

    const vert = axisAssist(tan5, 1);
    expect(vert.y).toBe(1);
    expect(vert.x).toBeCloseTo(0.18 * tan5, 3);

    const diag = axisAssist(1, 1);
    expect(diag).toEqual({ x: 1, y: 1 });

    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2' };
    const shallowRun = replay(start(), [
      makeFrame(0, [{ pose: 'pinch', x: 0.35, y: 0.5 }], opts),
      ...seq(
        40,
        7,
        (i) => [{ pose: 'pinch', x: 0.35 + (i + 1) * 0.02, y: 0.5 + (i + 1) * 0.02 * tan5 }],
        opts,
      ),
    ]);
    const shallowRot = shallowRun.commands.filter((c) => c.kind === 'rotate');
    const shallowDx = shallowRot.reduce((acc, r) => acc + Math.abs(r.dx), 0);
    const shallowDy = shallowRot.reduce((acc, r) => acc + Math.abs(r.dy), 0);
    expect(shallowDy).toBeGreaterThan(0);
    expect(shallowDy / shallowDx).toBeLessThan(0.3 * tan5);

    const diagRun = replay(start(), [
      makeFrame(0, [{ pose: 'pinch', x: 0.35, y: 0.5 }], opts),
      ...seq(
        40,
        6,
        (i) => [{ pose: 'pinch', x: 0.35 + (i + 1) * 0.015, y: 0.5 + (i + 1) * 0.015 }],
        opts,
      ),
    ]);
    const diagRot = diagRun.commands.filter((c) => c.kind === 'rotate');
    const diagDx = diagRot.reduce((acc, r) => acc + Math.abs(r.dx), 0);
    const diagDy = diagRot.reduce((acc, r) => acc + Math.abs(r.dy), 0);
    expect(diagDy / diagDx).toBeGreaterThan(0.9);
    expect(diagDy / diagDx).toBeLessThan(1.1);
  });

  it('edgeOrbitVelocity: tâm trung tính trả 0, vùng biên và vượt bán kính thoải mái tạo vận tốc đúng hướng', () => {
    expect(EDGE_ZONE_MARGIN).toBe(0.12);
    expect(edgeOrbitVelocity({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, 1)).toEqual({ x: 0, y: 0 });
    const rightEdge = edgeOrbitVelocity({ x: 0.99, y: 0.5 }, { x: 0.99, y: 0.5 }, 1);
    expect(rightEdge.x).toBeGreaterThan(0);
    expect(rightEdge.y).toBeCloseTo(0, 9);
    const farUp = edgeOrbitVelocity({ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.5 }, 1);
    expect(farUp.y).toBeLessThan(0);
  });

  it('Edge-Zone Auto-Orbit: đứng yên sát mép (x = 0.95) phát rotate đều theo dt và dừng ngay khi thả tay / mất tay', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'sphere-3' };

    const orbitRun = replay(
      start(),
      seq(0, 10, () => [{ pose: 'pinch', x: 0.95, y: 0.5 }], opts, 40),
    );
    const rotates = orbitRun.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThanOrEqual(8);
    expect(rotates.every((r) => r.dx > 0 && r.id === 'sphere-3')).toBe(true);
    expect(orbitRun.state.edgeOrbitActive).toBe(true);
    const lastFive = rotates.slice(-5);
    const steadyDx = lastFive[lastFive.length - 1]?.dx ?? 0;
    for (const cmd of lastFive) {
      expect(cmd.dx).toBeCloseTo(steadyDx, 6);
    }

    const halfDt = step(
      orbitRun.state,
      makeFrame(380, [{ pose: 'pinch', x: 0.95, y: 0.5 }], opts),
    );
    const halfRotate = halfDt.commands.find((c) => c.kind === 'rotate');
    expect(halfRotate).toBeDefined();
    expect((halfRotate?.dx ?? 0) / steadyDx).toBeGreaterThanOrEqual(0.49);
    expect((halfRotate?.dx ?? 0) / steadyDx).toBeLessThanOrEqual(0.51);

    const releaseRun = replay(
      halfDt.state,
      seq(420, 5, () => [{ pose: 'open', x: 0.95, y: 0.5 }], opts, 40),
    );
    const releaseIdx = releaseRun.commands.findIndex((c) => c.kind === 'release');
    expect(releaseIdx).toBeGreaterThanOrEqual(0);
    expect(kinds(releaseRun.commands.slice(releaseIdx + 1))).not.toContain('rotate');
    expect(kinds(releaseRun.commands)).not.toContain('spin');
    expect(releaseRun.state.edgeOrbitActive).toBe(false);

    const lostHand = step(orbitRun.state, makeFrame(400, [], opts));
    expect(kinds(lostHand.commands)).not.toContain('rotate');

    const centerRun = replay(
      start(),
      seq(0, 8, () => [{ pose: 'pinch', x: 0.5, y: 0.5 }], opts, 40),
    );
    expect(kinds(centerRun.commands)).not.toContain('rotate');
    expect(centerRun.state.edgeOrbitActive).toBe(false);
  });
});

function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function quatFromAxisAngleDeg(ax: number, ay: number, az: number, deg: number): Quat {
  const len = Math.hypot(ax, ay, az);
  const half = (deg * Math.PI) / 360;
  const s = Math.sin(half) / len;
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(half) };
}

describe('T1-G Pha 2: Chạm trực tiếp vs Xoay rảnh tay & Magnetic View-Snap ±6°', () => {
  it('ở Chạm trực tiếp (mặc định và tường minh), pinch ngoài nền trống giữ idle và không tác động hình cũ', () => {
    for (const mode of [undefined, 'direct'] as const) {
      const opts = {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
        interactionMode: mode,
      };
      const emptyPinch = replay(
        start(),
        seq(0, 7, (i) => [{ pose: 'pinch', x: 0.08 + i * 0.02, y: 0.88 }], opts),
      );
      expect(emptyPinch.state.internal?.engagement).toBe('idle');
      expect(emptyPinch.state.internal?.gestureKind).toBe('idle');
      expect(emptyPinch.state.activeTargetId).toBeNull();
      expect(kinds(emptyPinch.commands)).not.toContain('rotate');
      expect(kinds(emptyPinch.commands)).not.toContain('select');
      expect(kinds(emptyPinch.commands)).not.toContain('spin');

      // Kéo cú pinch đang giữ từ nền trống băng ngang qua cube-2 vẫn không bám nhầm giữa chừng.
      const sweepAcross = replay(
        emptyPinch.state,
        seq(320, 6, (i) => [{ pose: 'pinch', x: 0.45 + i * 0.03, y: 0.52 }], opts),
      );
      expect(sweepAcross.state.internal?.engagement).toBe('idle');
      expect(kinds(sweepAcross.commands)).not.toContain('rotate');

      // Mở tay rồi chụm trực tiếp lên pyramid-1 sẽ chọn và xoay đúng pyramid-1.
      const reopenAndHit = replay(sweepAcross.state, [
        ...seq(600, 3, () => [{ pose: 'none', x: 0.28, y: 0.54 }], opts),
        ...seq(740, 6, (i) => [{ pose: 'pinch', x: 0.28 + i * 0.02, y: 0.54 }], opts),
      ]);
      const rotates = reopenAndHit.commands.filter((c) => c.kind === 'rotate');
      expect(rotates.length).toBeGreaterThan(0);
      expect(rotates.every((r) => r.id === 'pyramid-1')).toBe(true);
    }
  });

  it('ở Xoay rảnh tay (focus), pinch ngoài nền trống khóa đúng active target hoặc khối duy nhất và phát rotate', () => {
    const focusOpts = {
      targets: MULTI_TARGETS,
      activeObjectId: 'cube-2',
      interactionMode: 'focus' as const,
    };
    const remoteRun = replay(
      start(),
      seq(0, 7, (i) => [{ pose: 'pinch', x: 0.08 + i * 0.025, y: 0.88 }], focusOpts),
    );
    expect(remoteRun.state.internal?.engagement).toBe('pinch_rotate');
    expect(remoteRun.state.activeTargetId).toBe('cube-2');
    const rotates = remoteRun.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);

    // Cảnh chỉ có 1 khối dù activeObjectId = null vẫn tự khóa và xoay đúng khối duy nhất đó.
    const singleTarget = MULTI_TARGETS[0];
    expect(singleTarget).toBeDefined();
    const singleOpts = {
      targets: singleTarget ? [singleTarget] : [],
      activeObjectId: null,
      interactionMode: 'focus' as const,
    };
    const singleRun = replay(
      start(),
      seq(0, 6, (i) => [{ pose: 'pinch', x: 0.85, y: 0.88 - i * 0.02 }], singleOpts),
    );
    const singleRotates = singleRun.commands.filter((c) => c.kind === 'rotate');
    expect(singleRotates.length).toBeGreaterThan(0);
    expect(singleRotates.every((r) => r.id === 'pyramid-1')).toBe(true);
    expect(singleRun.commands.some((c) => c.kind === 'select' && c.id === 'pyramid-1')).toBe(true);

    // Cảnh nhiều khối nhưng chưa có activeObjectId thì pinch ngoài nền trống giữ idle an toàn.
    const noActiveMulti = replay(
      start(),
      seq(0, 6, (i) => [{ pose: 'pinch', x: 0.08 + i * 0.02, y: 0.88 }], {
        targets: MULTI_TARGETS,
        activeObjectId: null,
        interactionMode: 'focus',
      }),
    );
    expect(noActiveMulti.state.internal?.engagement).toBe('idle');
    expect(kinds(noActiveMulti.commands)).not.toContain('rotate');
  });

  it('Magnetic View-Snap ±6° nhận diện đúng trong ngưỡng, bỏ qua ngoài ngưỡng, an toàn với quaternion chưa chuẩn hóa & biên xấu', () => {
    expect(VIEW_SNAP_THRESHOLD_DEG).toBe(6);

    const sgkQuat = quatFromEulerYXZ(SGK_DEFAULT_ROT_X, SGK_DEFAULT_ROT_Y, 0);
    const exactSgk = findMagneticViewSnap(sgkQuat);
    expect(exactSgk).not.toBeNull();
    expect(exactSgk?.preset.id).toBe('sgk-34');
    expect(exactSgk?.preset.label).toBe('Góc chuẩn SGK');
    expect(exactSgk?.angleDeg).toBeCloseTo(0, 6);

    // Lệch 4.2° quanh trục chéo so với Góc chuẩn SGK → hút đúng Góc chuẩn SGK.
    const nearSgk = multiplyQuat(quatFromAxisAngleDeg(1, 2, -1, 4.2), sgkQuat);
    const matchNearSgk = findMagneticViewSnap(nearSgk);
    expect(matchNearSgk?.preset.id).toBe('sgk-34');
    expect(matchNearSgk?.angleDeg).toBeCloseTo(4.2, 4);

    // Lệch 5.9° so với Mặt đáy → vẫn trong ngưỡng ±6°.
    const bottomPreset = SGK_VIEW_PRESETS.find((p) => p.id === 'bottom');
    expect(bottomPreset).toBeDefined();
    const nearBottom = multiplyQuat(
      quatFromAxisAngleDeg(0, 1, 1, 5.9),
      bottomPreset!.quaternion,
    );
    const matchBottom = findMagneticViewSnap(nearBottom);
    expect(matchBottom?.preset.id).toBe('bottom');
    expect(matchBottom?.preset.label).toBe('Mặt đáy');
    expect(matchBottom?.angleDeg).toBeCloseTo(5.9, 4);

    // Lệch ngoài ngưỡng ±6° (6.2° và 18°) → bỏ qua trả null.
    const outsideBottom = multiplyQuat(
      quatFromAxisAngleDeg(0, 1, 0, 6.2),
      bottomPreset!.quaternion,
    );
    expect(findMagneticViewSnap(outsideBottom)).toBeNull();
    const farFromAll = multiplyQuat(quatFromAxisAngleDeg(1, 1, 0, 18), sgkQuat);
    expect(findMagneticViewSnap(farFromAll)).toBeNull();

    // Quaternion chưa chuẩn hóa (nhân 9.5 và 0.02) + dấu đối cực phủ kép (-q) vẫn khớp chính xác & trả unit quat cùng bán cầu.
    const antipodalUnnorm: Quat = {
      x: -nearSgk.x * 9.5,
      y: -nearSgk.y * 9.5,
      z: -nearSgk.z * 9.5,
      w: -nearSgk.w * 9.5,
    };
    const matchAntipodal = findMagneticViewSnap(antipodalUnnorm);
    expect(matchAntipodal?.preset.id).toBe('sgk-34');
    expect(matchAntipodal?.angleDeg).toBeCloseTo(4.2, 4);
    const returnedQ = matchAntipodal!.quaternion;
    expect(Math.hypot(returnedQ.x, returnedQ.y, returnedQ.z, returnedQ.w)).toBeCloseTo(1, 9);
    const normInput = normalizeQuat(antipodalUnnorm)!;
    const dot =
      normInput.x * returnedQ.x +
      normInput.y * returnedQ.y +
      normInput.z * returnedQ.z +
      normInput.w * returnedQ.w;
    expect(dot).toBeGreaterThanOrEqual(0);

    const tinyUnnormFront: Quat = { x: 0, y: 0, z: 0, w: 0.02 };
    expect(findMagneticViewSnap(tinyUnnormFront)?.preset.id).toBe('front');

    // Biên xấu: 0, cực nhỏ, NaN, Infinity, ngưỡng âm/NaN, preset rỗng → trả null an toàn.
    expect(findMagneticViewSnap({ x: 0, y: 0, z: 0, w: 0 })).toBeNull();
    expect(findMagneticViewSnap({ x: 1e-12, y: 0, z: 0, w: 0 })).toBeNull();
    expect(findMagneticViewSnap({ x: Number.NaN, y: 0, z: 0, w: 1 })).toBeNull();
    expect(findMagneticViewSnap({ x: 0, y: Number.POSITIVE_INFINITY, z: 0, w: 1 })).toBeNull();
    expect(findMagneticViewSnap(sgkQuat, SGK_VIEW_PRESETS, -1)).toBeNull();
    expect(findMagneticViewSnap(sgkQuat, SGK_VIEW_PRESETS, Number.NaN)).toBeNull();
    expect(findMagneticViewSnap(sgkQuat, [])).toBeNull();
    expect(quatAngularDistanceDeg({ x: 0, y: 0, z: 0, w: 0 }, sgkQuat)).toBeNull();
  });

  it('shouldAllowMagneticViewSnap chỉ cho phép hút góc khi tốc độ thả nhỏ và releaseSpeed phản ánh đúng ý định', () => {
    expect(shouldAllowMagneticViewSnap(0)).toBe(true);
    expect(shouldAllowMagneticViewSnap(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S)).toBe(true);
    expect(shouldAllowMagneticViewSnap(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S + 0.01)).toBe(false);
    expect(shouldAllowMagneticViewSnap(3.2)).toBe(false);
    expect(shouldAllowMagneticViewSnap(-0.1)).toBe(false);
    expect(shouldAllowMagneticViewSnap(Number.NaN)).toBe(false);
    expect(shouldAllowMagneticViewSnap(Number.POSITIVE_INFINITY)).toBe(false);

    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2', interactionMode: 'focus' as const };
    // Xoay chậm rồi dừng giữ yên và thả tay -> releaseSpeed nhỏ, không phát spin.
    const gentleRelease = replay(start(), [
      ...seq(0, 5, (i) => [{ pose: 'pinch', x: 0.4 + i * 0.005, y: 0.5 }], opts, 40),
      ...seq(200, 6, () => [{ pose: 'pinch', x: 0.42, y: 0.5 }], opts, 40),
      ...seq(440, 3, () => [{ pose: 'none', x: 0.42, y: 0.5 }], opts, 40),
    ]);
    const gentleRelCmd = gentleRelease.commands.find((c) => c.kind === 'release');
    expect(gentleRelCmd).toBeDefined();
    expect(gentleRelCmd?.releaseSpeed ?? 0).toBeLessThanOrEqual(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S);
    expect(kinds(gentleRelease.commands)).not.toContain('spin');

    // Vẩy nhanh rồi thả tay ngay -> phát spin và releaseSpeed lớn.
    const fastRelease = replay(start(), [
      ...seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.055, y: 0.5 }], opts, 30),
      ...seq(180, 3, () => [{ pose: 'none', x: 0.55, y: 0.5 }], opts, 30),
    ]);
    const fastRelCmd = fastRelease.commands.find((c) => c.kind === 'release');
    expect(fastRelCmd).toBeDefined();
    expect(fastRelCmd?.releaseSpeed ?? 0).toBeGreaterThan(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S);
    expect(kinds(fastRelease.commands)).toContain('spin');
  });

  it('P1-6: releaseSpeed dùng thống nhất đơn vị rad/s cho cả xoay 1 tay và xoay 2 tay', () => {
    expect(ROTATE_DRAG_RAD_PER_UNIT).toBeCloseTo(5.6, 5);
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2', interactionMode: 'focus' as const };

    // Xoay 2 tay nhanh (góc thay đổi rõ giữa 2 tay) rồi mở cả 2 tay -> releaseSpeed > VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S.
    const twoFast = replay(start(), [
      ...seq(
        0,
        7,
        (i) => {
          const angle = i * 0.22;
          const r = 0.14;
          return [
            {
              pose: 'pinch',
              x: 0.5 - Math.cos(angle) * r,
              y: 0.5 - Math.sin(angle) * r,
              handedness: 'Left',
            },
            {
              pose: 'pinch',
              x: 0.5 + Math.cos(angle) * r,
              y: 0.5 + Math.sin(angle) * r,
              handedness: 'Right',
            },
          ];
        },
        opts,
        30,
      ),
      ...seq(
        210,
        3,
        () => [
          { pose: 'none', x: 0.4, y: 0.4, handedness: 'Left' },
          { pose: 'none', x: 0.6, y: 0.6, handedness: 'Right' },
        ],
        opts,
        30,
      ),
    ]);
    const twoFastRel = twoFast.commands.find((c) => c.kind === 'release');
    expect(twoFastRel).toBeDefined();
    expect(twoFastRel?.releaseSpeed ?? 0).toBeGreaterThan(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S);
  });

  it('P1-7: observeHands không gán nhầm tay khi chuyển 2 tay gần nhau -> 1 tay (cả two_hand và point_carry)', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2' };

    // 1) 2 tay gần nhau (khoảng cách 0.14 <= 0.25) đang two_hand, hạ tay chính Left -> giữ đúng tay phụ Right.
    const closeTwo = replay(
      start(),
      seq(
        0,
        5,
        () => [
          { pose: 'pinch', x: 0.43, y: 0.5, handedness: 'Left' },
          { pose: 'pinch', x: 0.57, y: 0.5, handedness: 'Right' },
        ],
        opts,
        40,
      ),
    );
    expect(closeTwo.state.internal?.engagement).toBe('two_hand');

    const dropCloseLeft = step(
      closeTwo.state,
      makeFrame(200, [{ pose: 'pinch', x: 0.57, y: 0.5, handedness: 'Right' }], opts),
    );
    expect(dropCloseLeft.state.internal?.engagement).toBe('pinch_rotate');
    expect(dropCloseLeft.state.internal?.primaryHandedness).toBe('Right');

    // 2) Tay chính Left đang point_carry cube-2, có tay phụ Right đứng gần (dist = 0.14), hạ Left -> nhả sạch không nhảy sang Right.
    const carryWithCloseRight = replay(start(), [
      makeFrame(
        0,
        [
          { pose: 'point', x: 0.55, y: 0.62, handedness: 'Left' },
          { pose: 'point', x: 0.69, y: 0.62, handedness: 'Right' },
        ],
        opts,
      ),
      makeFrame(
        POINT_DWELL_MS,
        [
          { pose: 'point', x: 0.55, y: 0.62, handedness: 'Left' },
          { pose: 'point', x: 0.69, y: 0.62, handedness: 'Right' },
        ],
        opts,
      ),
    ]);
    expect(carryWithCloseRight.state.internal?.engagement).toBe('point_carry');
    expect(carryWithCloseRight.state.internal?.primaryHandedness).toBe('Left');

    const droppedCarrier = step(
      carryWithCloseRight.state,
      makeFrame(POINT_DWELL_MS + 40, [{ pose: 'point', x: 0.69, y: 0.62, handedness: 'Right' }], opts),
    );
    expect(droppedCarrier.state.internal?.engagement).toBe('idle');
    expect(droppedCarrier.state.internal?.primaryHandedness).toBe('Right');
    expect(kinds(droppedCarrier.commands)).toContain('release');
    expect(kinds(droppedCarrier.commands)).not.toContain('move');
  });

  it('P1-7 & edgeOrbit: mất tay ngắn (<= 250ms) reset rotateAnchor để không tự quay ngược; mất tay dài nhả hẳn', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2', interactionMode: 'focus' as const };
    const rotating = replay(
      start(),
      seq(0, 4, () => [{ pose: 'pinch', x: 0.28, y: 0.5 }], opts, 40),
    );
    expect(rotating.state.internal?.engagement).toBe('pinch_rotate');
    expect(rotating.state.internal?.rotateAnchor).not.toBeNull();

    // Mất tay ngắn 120ms (<= 250ms) -> giữ engagement nhưng PHẢI reset rotateAnchor = null và tắt edgeOrbit.
    const shortGap = step(rotating.state, makeFrame(240, [], opts));
    expect(shortGap.state.internal?.engagement).toBe('pinch_rotate');
    expect(shortGap.state.internal?.rotateAnchor).toBeNull();
    expect(shortGap.state.edgeOrbitActive).toBe(false);

    // Xuất hiện lại ở giữa màn hình cách vị trí cũ > 0.25 (0.62 - 0.28 = 0.34) -> tái neo tại 0.62, KHÔNG tự quay comfort-orbit.
    const reappear = replay(
      shortGap.state,
      seq(280, 4, () => [{ pose: 'pinch', x: 0.62, y: 0.5 }], opts, 40),
    );
    expect(reappear.state.edgeOrbitActive).toBe(false);
    expect(kinds(reappear.commands)).not.toContain('rotate');

    // Mất tay dài > LOST_HAND_GRACE_MS từ trạng thái đang edgeOrbit sát mép -> nhả sạch và tắt edgeOrbit.
    const edgeRun = replay(
      start(),
      seq(0, 6, () => [{ pose: 'pinch', x: 0.96, y: 0.5 }], opts, 40),
    );
    expect(edgeRun.state.edgeOrbitActive).toBe(true);
    const longLost = step(edgeRun.state, makeFrame(240 + LOST_HAND_GRACE_MS + 40, [], opts));
    expect(longLost.state.internal?.engagement).toBe('idle');
    expect(longLost.state.edgeOrbitActive).toBe(false);
    expect(kinds(longLost.commands)).toContain('release');
  });

  it('P1-8 & axisAssist 8°-12°: lockout bật khi pinch nền trống ở direct và axisAssist chuyển tiếp mượt đúng dải 8°-12°', () => {
    const emptyDirect = replay(
      start(),
      seq(0, 4, () => [{ pose: 'pinch', x: 0.08, y: 0.88 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
        interactionMode: 'direct',
      }),
    );
    expect(emptyDirect.state.lockout).toBe(true);
    expect(emptyDirect.state.internal?.gestureKind).toBe('idle');

    // Dải chuyển tiếp axisAssist 8° -> 10° -> 12°.
    const tan8 = Math.tan((8 * Math.PI) / 180);
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const tan12 = Math.tan((12 * Math.PI) / 180);

    const at8 = axisAssist(1, tan8);
    const at10 = axisAssist(1, tan10);
    const at12 = axisAssist(1, tan12);

    expect(at8.y / tan8).toBeCloseTo(AXIS_MINOR_FACTOR, 6);
    expect(at10.y / tan10).toBeGreaterThan(AXIS_MINOR_FACTOR);
    expect(at10.y / tan10).toBeLessThan(1);
    expect(at10.y / tan10).toBeCloseTo(AXIS_MINOR_FACTOR + (1 - AXIS_MINOR_FACTOR) * 0.5, 4);
    expect(at12.y / tan12).toBeCloseTo(1, 6);
  });
});
