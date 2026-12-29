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
} from '../../packages/gesture-engine/src/index';
import { makeFrame, replay } from './fixtures';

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
