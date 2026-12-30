// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  computeCornerDeleteHint,
  CORNER_DRAG_ENTER_RADIUS,
  CORNER_DRAG_EXIT_RADIUS,
  cornerDistanceMinSide,
  createGestureState,
  DELETE_COOLDOWN_MS,
  detectCornerVelocityFlick,
  isInDeleteCooldown,
  LOST_HAND_GRACE_MS,
  POINT_DWELL_MS,
  step,
  updateDragCornerArm,
  type Command,
  type SceneTarget,
} from '../../packages/gesture-engine/src/index';
import { makeFrame, replay } from './fixtures';

const TARGETS: readonly SceneTarget[] = [
  { id: 'pyramid-1', x: 0.45, y: 0.48, radius: 0.16 },
  { id: 'cube-2', x: 0.62, y: 0.48, radius: 0.16 },
];

function pointAtTip(
  t: number,
  tipX: number,
  tipY: number,
  targets: readonly SceneTarget[] = TARGETS,
  aspectRatio = 16 / 9,
) {
  // Trong makeHandLandmarks('point', cx, cy, 0.12), indexTip = (cx - 0.054, cy - 0.126).
  return {
    ...makeFrame(t, [{ pose: 'point', x: tipX + 0.054, y: tipY + 0.126 }], {
      targets,
      activeObjectId: targets[0]?.id ?? null,
    }),
    aspectRatio,
  };
}

function openAt(
  t: number,
  tipX: number,
  tipY: number,
  targets: readonly SceneTarget[] = TARGETS,
  aspectRatio = 16 / 9,
) {
  return {
    ...makeFrame(t, [{ pose: 'open', x: tipX + 0.054, y: tipY + 0.126 }], {
      targets,
      activeObjectId: targets[0]?.id ?? null,
    }),
    aspectRatio,
  };
}

describe('Fling-to-Corner Delete (Pure TS gesture-engine)', () => {
  it('metric đẳng hướng minSide & Schmitt Hysteresis hoạt động nhất quán trên 16:9 và 9:16', () => {
    expect(cornerDistanceMinSide({ x: 0, y: 1 }, 'bottom_left', 16 / 9)).toBeCloseTo(0, 9);
    expect(cornerDistanceMinSide({ x: 1, y: 1 }, 'bottom_right', 16 / 9)).toBeCloseTo(0, 9);
    expect(cornerDistanceMinSide({ x: 0, y: 1 }, 'bottom_left', 9 / 16)).toBeCloseTo(0, 9);

    // Vào vùng từ tính ở góc dưới-trái
    const inside = { x: 0.08, y: 0.86 };
    expect(cornerDistanceMinSide(inside, 'bottom_left', 16 / 9)).toBeLessThanOrEqual(
      CORNER_DRAG_ENTER_RADIUS,
    );
    expect(updateDragCornerArm(inside, null, 16 / 9)).toBe('bottom_left');

    // Ở vùng đệm giữa ENTER (0.24) và EXIT (0.275): nếu đã armed thì giữ nguyên, chưa armed thì không kích hoạt.
    const bufferPt = { x: 0.1, y: 0.81 };
    const bufferDist = cornerDistanceMinSide(bufferPt, 'bottom_left', 16 / 9);
    expect(bufferDist).toBeGreaterThan(CORNER_DRAG_ENTER_RADIUS);
    expect(bufferDist).toBeLessThan(CORNER_DRAG_EXIT_RADIUS);
    expect(updateDragCornerArm(bufferPt, 'bottom_left', 16 / 9)).toBe('bottom_left');
    expect(updateDragCornerArm(bufferPt, null, 16 / 9)).toBeNull();

    // Ra ngoài EXIT -> nhả trạng thái armed.
    expect(updateDragCornerArm({ x: 0.5, y: 0.5 }, 'bottom_left', 16 / 9)).toBeNull();
  });

  it('detectCornerVelocityFlick nhận cú gạt nhanh hướng góc trái/phải và từ chối gạt ngang, hướng lên, tốc độ thấp', () => {
    const leftMatch = detectCornerVelocityFlick({
      origin: { x: 0.5, y: 0.48 },
      vx: -1.4,
      vy: 1.45,
      travelX: -0.18,
      travelY: 0.18,
      aspectRatio: 16 / 9,
    });
    expect(leftMatch).not.toBeNull();
    expect(leftMatch?.corner).toBe('bottom_left');

    const rightMatch = detectCornerVelocityFlick({
      origin: { x: 0.5, y: 0.48 },
      vx: 1.4,
      vy: 1.45,
      travelX: 0.18,
      travelY: 0.18,
      aspectRatio: 16 / 9,
    });
    expect(rightMatch).not.toBeNull();
    expect(rightMatch?.corner).toBe('bottom_right');

    // Gạt hướng lên trên (vy < 0) -> từ chối
    expect(
      detectCornerVelocityFlick({
        origin: { x: 0.35, y: 0.6 },
        vx: 1.6,
        vy: -0.5,
        travelX: 0.25,
        travelY: -0.08,
        aspectRatio: 16 / 9,
      }),
    ).toBeNull();

    // Gạt ngang thuần (vy ≈ 0) -> từ chối
    expect(
      detectCornerVelocityFlick({
        origin: { x: 0.5, y: 0.5 },
        vx: 1.8,
        vy: 0.05,
        travelX: 0.25,
        travelY: 0.01,
        aspectRatio: 16 / 9,
      }),
    ).toBeNull();

    // Tốc độ chậm -> từ chối
    expect(
      detectCornerVelocityFlick({
        origin: { x: 0.5, y: 0.5 },
        vx: 0.2,
        vy: 0.2,
        travelX: 0.12,
        travelY: 0.12,
        aspectRatio: 16 / 9,
      }),
    ).toBeNull();
  });

  it('Drag-to-Corner: kéo vào vùng từ tính góc rồi thả phát delete; kéo ra khỏi góc trước khi thả KHÔNG xóa', () => {
    const start = createGestureState('explore', true);
    const locked = replay(start, [pointAtTip(0, 0.45, 0.48), pointAtTip(POINT_DWELL_MS, 0.45, 0.48)]);
    expect(locked.state.internal?.engagement).toBe('point_carry');
    expect(locked.state.cornerDeleteHint?.active).toBe(true);

    // Kéo từ từ vào góc Dưới-Trái rồi dừng yên và thả tay
    const dragIntoCorner = replay(locked.state, [
      pointAtTip(650, 0.3, 0.62),
      pointAtTip(700, 0.18, 0.76),
      pointAtTip(750, 0.08, 0.88),
      pointAtTip(950, 0.08, 0.88),
      pointAtTip(1150, 0.08, 0.88),
    ]);
    expect(dragIntoCorner.state.cornerDeleteHint?.targetCorner).toBe('bottom_left');
    expect(dragIntoCorner.state.cornerDeleteHint?.mode).toBe('drag');
    expect(dragIntoCorner.state.cornerDeleteHint?.leftIntensity).toBe(1);

    const releasedDelete = replay(dragIntoCorner.state, [
      openAt(1190, 0.08, 0.88),
      openAt(1250, 0.08, 0.88),
    ]);
    const deleteCmd = releasedDelete.commands.find(
      (c): c is Extract<Command, { readonly kind: 'delete' }> => c.kind === 'delete',
    );
    expect(deleteCmd).toEqual({
      kind: 'delete',
      id: 'pyramid-1',
      corner: 'bottom_left',
      mode: 'drag',
    });

    // Kéo vào góc rồi kéo ngược ra giữa màn hình trước khi thả -> KHÔNG xóa
    const pullBack = replay(dragIntoCorner.state, [
      pointAtTip(1200, 0.28, 0.65),
      pointAtTip(1380, 0.45, 0.5),
      pointAtTip(1560, 0.45, 0.5),
      openAt(1600, 0.45, 0.5),
      openAt(1660, 0.45, 0.5),
    ]);
    expect(pullBack.commands.some((c) => c.kind === 'delete')).toBe(false);
    expect(pullBack.commands.some((c) => c.kind === 'release')).toBe(true);
  });

  it('Velocity Flick từ giữa màn hình (không chạm mép) hướng góc Dưới-Phải phát đúng 1 lệnh delete', () => {
    const start = createGestureState('explore', true);
    const run = replay(start, [
      pointAtTip(0, 0.45, 0.48),
      pointAtTip(POINT_DWELL_MS, 0.45, 0.48),
      pointAtTip(633, 0.5, 0.525),
      pointAtTip(666, 0.55, 0.57),
      pointAtTip(700, 0.6, 0.615),
      pointAtTip(733, 0.65, 0.66),
      openAt(766, 0.65, 0.66),
      openAt(820, 0.65, 0.66),
    ]);

    const deletes = run.commands.filter(
      (c): c is Extract<Command, { readonly kind: 'delete' }> => c.kind === 'delete',
    );
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.id).toBe('pyramid-1');
    expect(deletes[0]?.corner).toBe('bottom_right');
    expect(deletes[0]?.mode).toBe('flick');
    expect(run.commands.some((c) => c.kind === 'flick')).toBe(false);
  });

  it('Chống kích hoạt nhầm: không giữ hình, mất dấu tay dài trong góc, hoặc đang trong cooldown KHÔNG phát delete', () => {
    expect(isInDeleteCooldown(null, 1000)).toBe(false);
    expect(isInDeleteCooldown(1000, 1000 + DELETE_COOLDOWN_MS - 1)).toBe(true);
    expect(isInDeleteCooldown(1000, 1000 + DELETE_COOLDOWN_MS)).toBe(false);

    const hintCooldown = computeCornerDeleteHint({
      active: true,
      point: { x: 0.05, y: 0.92 },
      armedCorner: 'bottom_left',
      flickCorner: null,
      inCooldown: true,
      aspectRatio: 16 / 9,
    });
    expect(hintCooldown.targetCorner).toBeNull();

    // 1) Vẩy tay không giữ hình (chỉ hover) hướng góc -> 0 delete
    const idleWave = replay(createGestureState('explore', true), [
      pointAtTip(0, 0.2, 0.3),
      pointAtTip(33, 0.15, 0.55),
      pointAtTip(66, 0.1, 0.78),
      pointAtTip(100, 0.05, 0.92),
      openAt(133, 0.05, 0.92),
      openAt(190, 0.05, 0.92),
    ]);
    expect(idleWave.commands.some((c) => c.kind === 'delete')).toBe(false);

    // 2) Đang giữ hình trong góc nhưng mất dấu camera > LOST_HAND_GRACE_MS -> chỉ release, KHÔNG xóa
    const lostInCorner = replay(createGestureState('explore', true), [
      pointAtTip(0, 0.45, 0.48),
      pointAtTip(POINT_DWELL_MS, 0.45, 0.48),
      pointAtTip(660, 0.06, 0.92),
    ]);
    const afterLoss = step(lostInCorner.state, {
      timestampMs: 660 + LOST_HAND_GRACE_MS + 40,
      hands: [],
      targets: TARGETS,
      aspectRatio: 16 / 9,
    });
    expect(afterLoss.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(afterLoss.commands.some((c) => c.kind === 'delete')).toBe(false);
  });
});
