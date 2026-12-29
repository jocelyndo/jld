// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  classifyPose,
  createGestureState,
  ENABLE_HOLD_MS,
  FILTER_RESET_GAP_MS,
  LOST_HAND_GRACE_MS,
  oneEuro,
  step,
  type HandFrame,
} from '../../packages/gesture-engine/src/index';
import { makeFrame, makeHandLandmarks, replay, type SyntheticPose } from './fixtures';

function projectByAspect(frame: HandFrame, aspectRatio: number): HandFrame {
  return {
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
  };
}

describe('T1-G bộ lọc oneEuro', () => {
  it('xử lý an toàn dt <= 0, NaN/Infinity và đặt lại sau khoảng mất dấu', () => {
    const s0 = oneEuro(null, 0.5, 100);
    expect(s0).toEqual({ t: 100, x: 0.5, dx: 0 });
    expect(oneEuro(s0, 0.9, 100)).toBe(s0);
    expect(oneEuro(s0, 0.9, 80)).toBe(s0);
    expect(oneEuro(s0, Number.NaN, 120)).toBe(s0);
    expect(oneEuro(s0, 0.6, Number.POSITIVE_INFINITY)).toBe(s0);
    const later = 100 + FILTER_RESET_GAP_MS + 50;
    expect(oneEuro(s0, 0.2, later)).toEqual({ t: later, x: 0.2, dx: 0 });
  });
});

describe('T1-G phân biệt 100% 5 dáng tay chuẩn hóa theo cỡ bàn tay', () => {
  it('phân tách rạch ròi point, pinch, fist, open, none trên nhiều cỡ bàn tay', () => {
    for (const scale of [0.08, 0.12, 0.25]) {
      expect(classifyPose(makeFrame(0, [{ pose: 'point', scale }]))).toBe('point');
      expect(classifyPose(makeFrame(0, [{ pose: 'pinch', scale }]))).toBe('pinch');
      expect(classifyPose(makeFrame(0, [{ pose: 'pinch_curled', scale }]))).toBe('pinch');
      expect(classifyPose(makeFrame(0, [{ pose: 'fist', scale }]))).toBe('fist');
      expect(classifyPose(makeFrame(0, [{ pose: 'fist_occluded', scale }]))).toBe('fist');
      expect(classifyPose(makeFrame(0, [{ pose: 'open', scale }]))).toBe('open');
    }
    expect(classifyPose(makeFrame(0, [{ pose: 'open_tilted' }]))).toBe('open');
    expect(classifyPose(makeFrame(0, [{ pose: 'none' }]))).toBe('none');
    expect(classifyPose(makeFrame(0, []))).toBe('none');
  });

  it('nhận đúng 5 dáng tay trên khung hình không vuông (16:9 và 9:16) khi có aspectRatio', () => {
    const poses: readonly (readonly [SyntheticPose, string])[] = [
      ['point', 'point'],
      ['pinch', 'pinch'],
      ['pinch_curled', 'pinch'],
      ['fist', 'fist'],
      ['fist_occluded', 'fist'],
      ['open', 'open'],
    ];
    for (const aspect of [16 / 9, 9 / 16]) {
      for (const [pose, expected] of poses) {
        const projected = projectByAspect(makeFrame(0, [{ pose, scale: 0.12 }]), aspect);
        expect(classifyPose(projected)).toBe(expected);
      }
    }
  });

  it('nắm đấm hơi nới lỏng (ngón cái sát ngón trỏ đang gập) không bị nhận nhầm thành pinch', () => {
    const looseningFist = [...makeHandLandmarks('fist', 0.5, 0.5, 0.12)];
    // Nới 2 ngón nhẫn + út để isFist = false nhưng ngón trỏ vẫn gập sát ngón cái
    looseningFist[14] = { x: 0.5 + 0.32 * 0.12, y: 0.5 - 0.45 * 0.12, z: 0 };
    looseningFist[15] = { x: 0.5 + 0.34 * 0.12, y: 0.5 - 0.75 * 0.12, z: 0 };
    looseningFist[16] = { x: 0.5 + 0.36 * 0.12, y: 0.5 - 1.05 * 0.12, z: 0 };
    looseningFist[18] = { x: 0.5 + 0.62 * 0.12, y: 0.5 - 0.3 * 0.12, z: 0 };
    looseningFist[19] = { x: 0.5 + 0.66 * 0.12, y: 0.5 - 0.55 * 0.12, z: 0 };
    looseningFist[20] = { x: 0.5 + 0.7 * 0.12, y: 0.5 - 0.8 * 0.12, z: 0 };
    const pose = classifyPose({
      timestampMs: 0,
      hands: [{ handedness: 'Right', landmarks: looseningFist }],
    });
    expect(pose).not.toBe('pinch');
  });
});

describe('T1-G bật chế độ đứng lớp và giữ trạng thái khi mất dấu ngắn', () => {
  it('xòe tay giữ 0,5s mới bật khi startActive = false và chịu được 1 khung nhiễu', () => {
    const early = replay(createGestureState('explore', false), [
      makeFrame(0, [{ pose: 'open' }]),
      makeFrame(260, [{ pose: 'none' }]),
      makeFrame(320, [{ pose: 'open' }]),
    ]);
    expect(early.state.active).toBe(false);
    expect(step(early.state, makeFrame(ENABLE_HOLD_MS, [{ pose: 'open' }])).state.active).toBe(
      true,
    );
  });

  it('mất dấu tay <= 250ms giữ êm trạng thái, quá 250ms mới nhả mềm không văng hình', () => {
    const active = createGestureState('explore', true);
    const holding = replay(active, [
      makeFrame(0, [{ pose: 'pinch', x: 0.5, y: 0.5 }], {
        targets: [{ id: 'cube-1', x: 0.5, y: 0.5, radius: 0.18 }],
      }),
      makeFrame(60, [{ pose: 'pinch', x: 0.52, y: 0.5 }], {
        targets: [{ id: 'cube-1', x: 0.52, y: 0.5, radius: 0.18 }],
      }),
    ]);
    expect(holding.state.internal?.engagement).toBe('pinch_move');

    const shortLost = step(holding.state, makeFrame(60 + 180, []));
    expect(shortLost.state.internal?.engagement).toBe('pinch_move');
    expect(shortLost.commands).toHaveLength(0);

    const longLost = step(shortLost.state, makeFrame(60 + LOST_HAND_GRACE_MS + 30, []));
    expect(longLost.state.internal?.engagement).toBe('idle');
    expect(longLost.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(longLost.commands.some((c) => c.kind === 'flick')).toBe(false);
  });
});
