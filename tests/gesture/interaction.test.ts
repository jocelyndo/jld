// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  angularGain,
  createGestureState,
  GAIN_MAX,
  GAIN_MIN,
  quatBetween,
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
  options?: { readonly targets?: readonly SceneTarget[]; readonly activeObjectId?: string | null },
  stepMs = 40,
): HandFrame[] {
  return Array.from({ length: count }, (_, i) => makeFrame(startMs + i * stepMs, at(i), options));
}

const kinds = (commands: readonly Command[]): readonly string[] => commands.map((c) => c.kind);
const start = () => createGestureState('explore', true);

describe('T1-G chọn & cầm dính 1:1 đúng objectId giữa nhiều hình (P2)', () => {
  it('chụm trúng cube-2 phát select + move kèm tọa độ tuyệt đối to; không phát rotate', () => {
    const out = replay(start(), [
      ...seq(0, 4, () => [{ pose: 'open', x: 0.58, y: 0.58 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(160, 8, (i) => [{ pose: 'pinch', x: 0.56 + i * 0.015, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    expect(out.commands.find((c) => c.kind === 'select')).toEqual({ kind: 'select', id: 'cube-2' });
    const moves = out.commands.filter((c) => c.kind === 'move');
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.id === 'cube-2' && m.to !== undefined)).toBe(true);
    expect(kinds(out.commands)).not.toContain('rotate');
  });

  it('chụm ở khoảng trống ngoài các hình chuyển êm sang xoay 360° cho hình đang Active', () => {
    const out = replay(
      start(),
      seq(0, 8, (i) => [{ pose: 'pinch', x: 0.5 + i * 0.025, y: 0.14 + i * 0.01 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    );
    const rotates = out.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(kinds(out.commands)).not.toContain('move');
  });

  it('vung nhanh khi đang chụm rồi nhả sinh lệnh flick hợp lệ; kéo chậm thả không flick', () => {
    const flickRun = replay(start(), [
      ...seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.055, y: 0.5 - i * 0.02 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(240, 4, () => [{ pose: 'open', x: 0.56, y: 0.38 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);

    const flick = flickRun.commands.find((c) => c.kind === 'flick');
    expect(flick).toBeDefined();
    if (flick && flick.kind === 'flick') {
      expect(flick.id).toBe('pyramid-1');
      expect(flick.vx).toBeGreaterThan(0.5);
      expect(flick.vy).toBeLessThan(0);
    }

    const gentleDrop = replay(start(), [
      ...seq(0, 6, (i) => [{ pose: 'pinch', x: 0.25 + i * 0.004, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
      ...seq(240, 4, () => [{ pose: 'open', x: 0.27, y: 0.5 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'pyramid-1',
      }),
    ]);
    expect(kinds(gentleDrop.commands)).not.toContain('flick');
  });
});

describe('T1-G nắm đấm chống che khớp xoay 360° (P3) & xòe 5 ngón phanh dừng (P4)', () => {
  it('nắm đấm kể cả bị che 1 khớp vẫn xoay 360° chéo, nhả sinh spin, xòe 5 ngón 150ms phanh đứng', () => {
    const rotateRun = replay(start(), [
      ...seq(
        0,
        8,
        (i) => [
          { pose: i % 2 === 0 ? 'fist' : 'fist_occluded', x: 0.35 + i * 0.03, y: 0.35 + i * 0.025 },
        ],
        { targets: MULTI_TARGETS, activeObjectId: 'cube-2' },
      ),
      ...seq(320, 4, () => [{ pose: 'none', x: 0.58, y: 0.55 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    ]);

    const rotates = rotateRun.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(rotates.some((r) => r.dx > 0 && r.dy > 0)).toBe(true);
    expect(kinds(rotateRun.commands)).not.toContain('move');

    const spin = rotateRun.commands.find((c) => c.kind === 'spin');
    expect(spin).toBeDefined();

    const braked = replay(
      rotateRun.state,
      seq(520, 10, () => [{ pose: 'open', x: 0.58, y: 0.55 }], {
        targets: MULTI_TARGETS,
        activeObjectId: 'cube-2',
      }),
    );
    expect(braked.commands.filter((c) => c.kind === 'brake')).toHaveLength(1);
  });

  it('clutching: nhả nắm đấm, đưa tay về giữa rồi nắm lại không gây nhảy góc', () => {
    const first = replay(
      start(),
      seq(0, 5, () => [{ pose: 'fist', x: 0.72, y: 0.5 }], { activeObjectId: 'cube-2' }),
    );
    const open = replay(
      first.state,
      seq(200, 5, () => [{ pose: 'open', x: 0.72, y: 0.5 }], { activeObjectId: 'cube-2' }),
    );
    const regrab = replay(
      open.state,
      seq(400, 5, () => [{ pose: 'fist', x: 0.35, y: 0.5 }], { activeObjectId: 'cube-2' }),
    );
    expect(kinds(regrab.commands)).not.toContain('rotate');
  });

  it('độ nhạy góc phi tuyến tăng đơn điệu theo tốc độ và kẹp hai đầu', () => {
    expect(angularGain(0)).toBe(GAIN_MIN);
    expect(angularGain(100)).toBe(GAIN_MAX);
    expect(angularGain(2)).toBeLessThan(angularGain(5));
  });
});

describe('T1-G ưu tiên cứng 2 tay chụm (P1) > 1 tay chụm (P2)', () => {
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

  it('nhả 1 tay khi đang zoom 2 tay khóa kéo nhầm cho đến khi tay còn lại thả chụm', () => {
    const zooming = replay(
      start(),
      seq(0, 6, () => twoHands(0.15), { activeObjectId: 'sphere-3' }),
    );
    const oneLeft = replay(
      zooming.state,
      seq(
        240,
        8,
        (i) => [
          { pose: 'pinch', x: 0.35 + i * 0.02, y: 0.5, handedness: 'Left' },
          { pose: 'open', x: 0.65, y: 0.5, handedness: 'Right' },
        ],
        { activeObjectId: 'sphere-3' },
      ),
    );
    expect(kinds(oneLeft.commands)).toContain('release');
    expect(kinds(oneLeft.commands)).not.toContain('move');
  });

  it('quatBetween quay vector hai tay 90° quanh trục Z chuẩn xác', () => {
    const q = quatBetween({ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    expect(q.z).toBeCloseTo(Math.SQRT1_2, 9);
    expect(q.w).toBeCloseTo(Math.SQRT1_2, 9);
  });
});
