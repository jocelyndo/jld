// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  createGestureState,
  LOST_HAND_GRACE_MS,
  POINT_DWELL_MS,
  POINT_DWELL_RADIUS,
  step,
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
    readonly enableRotate?: boolean;
  },
  stepMs = 40,
): HandFrame[] {
  return Array.from({ length: count }, (_, i) => makeFrame(startMs + i * stepMs, at(i), options));
}

const kinds = (commands: readonly Command[]): readonly string[] => commands.map((c) => c.kind);
const start = () => createGestureState('explore', true);

describe('Lõi gesture-engine tinh gọn: 1 ngón chọn & kéo 1:1 (không quán tính)', () => {
  it('giữ 1 ngón trỏ 0,5s chưa khóa; đủ 0,6s khóa cube-2 & dời 1:1; thả ngoài góc chỉ phát release (0 flick, 0 brake)', () => {
    const jitterRadius = POINT_DWELL_RADIUS * 0.45;
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'pyramid-1' };

    const beforeLock = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.6, y: 0.62 }], opts),
      makeFrame(250, [{ pose: 'point', x: 0.6 + jitterRadius, y: 0.62 }], opts),
      makeFrame(500, [{ pose: 'point', x: 0.6, y: 0.62 - jitterRadius }], opts),
    ]);
    expect(beforeLock.state.internal?.engagement).toBe('idle');
    expect(beforeLock.state.internal?.gestureKind).toBe('dwell');
    expect(beforeLock.state.dwellTargetId).toBe('cube-2');
    expect(kinds(beforeLock.commands)).not.toContain('select');
    expect(kinds(beforeLock.commands)).not.toContain('move');

    const locked = step(
      beforeLock.state,
      makeFrame(POINT_DWELL_MS, [{ pose: 'point', x: 0.6, y: 0.62 }], opts),
    );
    expect(locked.state.internal?.engagement).toBe('point_carry');
    expect(locked.commands.find((c) => c.kind === 'select')).toEqual({
      kind: 'select',
      id: 'cube-2',
    });

    const movedAndReleased = replay(locked.state, [
      ...seq(
        POINT_DWELL_MS + 40,
        6,
        (i) => [{ pose: 'point', x: 0.6 + (i + 1) * 0.02, y: 0.62 }],
        opts,
      ),
      ...seq(POINT_DWELL_MS + 320, 4, () => [{ pose: 'open', x: 0.72, y: 0.62 }], opts),
    ]);
    const moves = movedAndReleased.commands.filter((c) => c.kind === 'move');
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.id === 'cube-2' && m.to !== undefined)).toBe(true);
    expect(kinds(movedAndReleased.commands)).toContain('release');
    expect(kinds(movedAndReleased.commands)).not.toContain('rotate');
    expect(kinds(movedAndReleased.commands)).not.toContain('delete');
  });
});

describe('Xoay 1 tay tuyến tính nhẹ (tùy chọn enableRotate) & Zoom 2 tay', () => {
  it('chụm 1 tay trên hình xoay tuyến tính trực tiếp; thả tay dừng ngay; chụm ngoài nền trống bị lockout', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2', enableRotate: true };
    const rotateRun = replay(start(), [
      ...seq(
        0,
        6,
        (i) => [{ pose: i % 2 === 0 ? 'pinch' : 'pinch_cluster', x: 0.52 + i * 0.02, y: 0.54 }],
        opts,
      ),
      ...seq(260, 3, () => [{ pose: 'open', x: 0.62, y: 0.54 }], opts),
    ]);

    const rotates = rotateRun.commands.filter((c) => c.kind === 'rotate');
    expect(rotates.length).toBeGreaterThan(0);
    expect(rotates.every((r) => r.id === 'cube-2')).toBe(true);
    expect(kinds(rotateRun.commands)).toContain('release');
    expect(kinds(rotateRun.commands)).not.toContain('move');

    // Chụm ngoài nền trống -> lockout, không xoay hình cũ.
    const emptyDirect = replay(
      start(),
      seq(0, 5, () => [{ pose: 'pinch', x: 0.08, y: 0.88 }], opts),
    );
    expect(emptyDirect.state.lockout).toBe(true);
    expect(kinds(emptyDirect.commands)).not.toContain('rotate');

    // Tắt enableRotate -> không phát rotate dù chụm đúng lên hình.
    const disabledRun = replay(
      start(),
      seq(0, 6, (i) => [{ pose: 'pinch', x: 0.52 + i * 0.02, y: 0.54 }], {
        ...opts,
        enableRotate: false,
      }),
    );
    expect(kinds(disabledRun.commands)).not.toContain('rotate');
  });

  it('xoay 1 tay đẳng hướng trên khung hình 16:9 khi cùng quãng đường vật lý', () => {
    const aspect = 16 / 9;
    const withAspect = (frames: readonly HandFrame[]): HandFrame[] =>
      frames.map((frame) => ({
        ...frame,
        aspectRatio: aspect,
        hands: frame.hands.map((hand) => ({
          ...hand,
          landmarks: hand.landmarks.map((pt) => ({
            x: pt.x,
            y: 0.5 + (pt.y - 0.5) * aspect,
            z: pt.z,
          })),
        })),
      }));
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2', enableRotate: true };

    const horiz = replay(
      start(),
      withAspect(seq(0, 6, (i) => [{ pose: 'pinch', x: 0.48 + i * 0.02, y: 0.5 }], opts)),
    );
    const vert = replay(
      start(),
      withAspect(seq(0, 6, (i) => [{ pose: 'pinch', x: 0.55, y: 0.43 + i * 0.02 }], opts)),
    );

    const sumDx = horiz.commands
      .filter((c) => c.kind === 'rotate')
      .reduce((acc, c) => acc + Math.abs(c.dx), 0);
    const sumDy = vert.commands
      .filter((c) => c.kind === 'rotate')
      .reduce((acc, c) => acc + Math.abs(c.dy), 0);

    expect(sumDx).toBeGreaterThan(0.05);
    expect(Math.abs(sumDx - sumDy) / sumDx).toBeLessThan(0.05);
  });

  it('2 tay cùng chụm phát zoom đơn điệu, hạ 1 tay chuyển êm sang pinch_rotate không lockout', () => {
    const twoHands = (spread: number, leftPose: SyntheticPose = 'pinch'): HandSpec[] => [
      { pose: leftPose, x: 0.5 - spread, y: 0.5, handedness: 'Left' },
      { pose: 'pinch', x: 0.5 + spread, y: 0.5, handedness: 'Right' },
    ];
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'sphere-3', enableRotate: true };

    const twoRun = replay(
      start(),
      seq(0, 6, (i) => twoHands(0.1 + i * 0.015), opts),
    );
    const zooms = twoRun.commands.filter((c) => c.kind === 'zoom');
    expect(zooms.length).toBeGreaterThan(0);
    expect(zooms.every((z) => z.id === 'sphere-3' && z.factor > 1)).toBe(true);
    expect(kinds(twoRun.commands)).not.toContain('move');
    expect(kinds(twoRun.commands)).not.toContain('rotate');

    const dropLeft = step(
      twoRun.state,
      makeFrame(240, [{ pose: 'pinch', x: 0.68, y: 0.5, handedness: 'Right' }], opts),
    );
    expect(dropLeft.state.internal?.engagement).toBe('pinch_rotate');
    expect(dropLeft.state.lockout).toBe(false);
    expect(kinds(dropLeft.commands)).toContain('release');
    expect(kinds(dropLeft.commands)).not.toContain('rotate');

    const cont = replay(
      dropLeft.state,
      seq(280, 3, (i) => [{ pose: 'pinch', x: 0.68 + (i + 1) * 0.015, y: 0.5, handedness: 'Right' }], opts),
    );
    expect(kinds(cont.commands)).toContain('rotate');
  });

  it('mất dấu tay dài > LOST_HAND_GRACE_MS từ point_carry nhả sạch về idle', () => {
    const opts = { targets: MULTI_TARGETS, activeObjectId: 'cube-2' };
    const holding = replay(start(), [
      makeFrame(0, [{ pose: 'point', x: 0.6, y: 0.62 }], opts),
      makeFrame(POINT_DWELL_MS, [{ pose: 'point', x: 0.6, y: 0.62 }], opts),
    ]);
    expect(holding.state.internal?.engagement).toBe('point_carry');

    const longLost = step(holding.state, makeFrame(POINT_DWELL_MS + LOST_HAND_GRACE_MS + 40, [], opts));
    expect(longLost.state.internal?.engagement).toBe('idle');
    expect(kinds(longLost.commands)).toContain('release');
    expect(kinds(longLost.commands)).not.toContain('delete');
  });
});
