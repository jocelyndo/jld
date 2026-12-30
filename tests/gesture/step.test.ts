// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  classifyPose,
  createGestureState,
  ENABLE_HOLD_MS,
  FILTER_RESET_GAP_MS,
  LOST_HAND_GRACE_MS,
  measureHand,
  oneEuro,
  POINT_DWELL_MS,
  step,
  type HandFrame,
  type PoseKind,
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
  it('xử lý an toàn dt <= 0, NaN/Infinity, tham số biên xấu và đặt lại sau khoảng mất dấu', () => {
    const s0 = oneEuro(null, 0.5, 100);
    expect(s0).toEqual({ t: 100, x: 0.5, dx: 0 });
    expect(oneEuro(s0, 0.9, 100)).toBe(s0);
    expect(oneEuro(s0, 0.9, 80)).toBe(s0);
    expect(oneEuro(s0, Number.NaN, 120)).toBe(s0);
    expect(oneEuro(s0, 0.6, Number.POSITIVE_INFINITY)).toBe(s0);

    const badParams = oneEuro(s0, 0.6, 140, Number.NaN, -5, Number.NaN);
    expect(Number.isFinite(badParams.x)).toBe(true);
    expect(Number.isFinite(badParams.dx)).toBe(true);

    const later = 100 + FILTER_RESET_GAP_MS + 50;
    expect(oneEuro(s0, 0.2, later)).toEqual({ t: later, x: 0.2, dx: 0 });
  });

  it('ổn định rõ rệt khi đứng yên có rung nhiễu ở 20 Hz', () => {
    let state = oneEuro(null, 0.5, 0, 1.4, 14, 2.0);
    let minOut = Number.POSITIVE_INFINITY;
    let maxOut = Number.NEGATIVE_INFINITY;
    const rawAmp = 0.004;

    for (let i = 1; i <= 30; i += 1) {
      const noisy = 0.5 + (i % 2 === 0 ? rawAmp : -rawAmp);
      state = oneEuro(state, noisy, i * 50, 1.4, 14, 2.0);
      if (i >= 10) {
        minOut = Math.min(minOut, state.x);
        maxOut = Math.max(maxOut, state.x);
      }
    }

    const rawPeakToPeak = rawAmp * 2;
    const filteredPeakToPeak = maxOut - minOut;
    expect(filteredPeakToPeak).toBeLessThan(rawPeakToPeak * 0.45);
  });

  it('phản hồi nhanh khi vẩy nhờ thành phần beta thích ứng', () => {
    let fastState = oneEuro(null, 0, 0, 1.4, 14, 2.0);
    let slowState = oneEuro(null, 0, 0, 1.4, 0, 2.0);
    let target = 0;

    for (let i = 1; i <= 6; i += 1) {
      target = i * 0.04;
      fastState = oneEuro(fastState, target, i * 40, 1.4, 14, 2.0);
      slowState = oneEuro(slowState, target, i * 40, 1.4, 0, 2.0);
    }

    const fastLag = Math.abs(target - fastState.x);
    const slowLag = Math.abs(target - slowState.x);
    expect(fastLag).toBeLessThan(0.015);
    expect(fastLag).toBeLessThan(slowLag * 0.5);
  });
});

describe('T1-G phân biệt 100% 4 dáng tay chuẩn hóa theo cỡ bàn tay', () => {
  it('phân tách rạch ròi point, pinch (2 ngón & cụm 5 ngón), open, none trên nhiều cỡ bàn tay', () => {
    for (const scale of [0.08, 0.12, 0.25]) {
      expect(classifyPose(makeFrame(0, [{ pose: 'point', scale }]))).toBe('point');
      expect(classifyPose(makeFrame(0, [{ pose: 'pinch', scale }]))).toBe('pinch');
      expect(classifyPose(makeFrame(0, [{ pose: 'pinch_curled', scale }]))).toBe('pinch');
      expect(classifyPose(makeFrame(0, [{ pose: 'pinch_cluster', scale }]))).toBe('pinch');
      expect(classifyPose(makeFrame(0, [{ pose: 'open', scale }]))).toBe('open');
    }
    expect(classifyPose(makeFrame(0, [{ pose: 'open_tilted' }]))).toBe('open');
    expect(classifyPose(makeFrame(0, [{ pose: 'none' }]))).toBe('none');
    expect(classifyPose(makeFrame(0, []))).toBe('none');
  });

  it('nhận đúng 4 dáng tay trên khung hình không vuông (16:9 và 9:16) khi có aspectRatio', () => {
    const poses: readonly (readonly [SyntheticPose, PoseKind])[] = [
      ['point', 'point'],
      ['pinch', 'pinch'],
      ['pinch_curled', 'pinch'],
      ['pinch_cluster', 'pinch'],
      ['open', 'open'],
      ['open_tilted', 'open'],
      ['none', 'none'],
    ];
    for (const aspect of [16 / 9, 9 / 16]) {
      for (const [pose, expected] of poses) {
        const projected = projectByAspect(makeFrame(0, [{ pose, scale: 0.12 }]), aspect);
        expect(classifyPose(projected)).toBe(expected);
      }
    }
  });

  it('cụm 5 ngón (pinch_cluster) nhận qua độ tụ cụm ngay cả khi Cái–Trỏ tách > 0.42', () => {
    const metrics = measureHand(
      { handedness: 'Right', landmarks: makeHandLandmarks('pinch_cluster', 0.5, 0.5, 0.12) },
      'none',
      1,
    );
    expect(metrics).not.toBeNull();
    expect(metrics?.pose).toBe('pinch');
    expect(metrics?.pinchRatio).toBeGreaterThan(0.42);
    expect(metrics?.clusterSpreadRatio).toBeLessThanOrEqual(0.42);
  });

  it('bàn tay xòe hoặc nghỉ nới lỏng không bị nhận nhầm thành point hay pinch', () => {
    const relaxedOpen = [...makeHandLandmarks('open', 0.5, 0.5, 0.12)];
    // Khép nhẹ ngón cái nhưng 4 ngón vẫn mở rộng → không thành point/pinch/open
    relaxedOpen[4] = { x: 0.5 + 0.18 * 0.12, y: 0.5 + 0.35 * 0.12, z: 0 };
    const pose = classifyPose({
      timestampMs: 0,
      hands: [{ handedness: 'Right', landmarks: relaxedOpen }],
    });
    expect(pose).toBe('none');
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

  it('mất dấu tay <= 250ms giữ êm trạng thái point_carry, quá 250ms mới nhả mềm không văng hình', () => {
    const active = createGestureState('explore', true);
    const holding = replay(active, [
      makeFrame(0, [{ pose: 'point', x: 0.55, y: 0.62 }], {
        targets: [{ id: 'cube-1', x: 0.5, y: 0.5, radius: 0.18 }],
      }),
      makeFrame(POINT_DWELL_MS, [{ pose: 'point', x: 0.55, y: 0.62 }], {
        targets: [{ id: 'cube-1', x: 0.5, y: 0.5, radius: 0.18 }],
      }),
      makeFrame(POINT_DWELL_MS + 60, [{ pose: 'point', x: 0.57, y: 0.62 }], {
        targets: [{ id: 'cube-1', x: 0.52, y: 0.5, radius: 0.18 }],
      }),
    ]);
    expect(holding.state.internal?.engagement).toBe('point_carry');

    const shortLost = step(holding.state, makeFrame(POINT_DWELL_MS + 60 + 180, []));
    expect(shortLost.state.internal?.engagement).toBe('point_carry');
    expect(shortLost.commands).toHaveLength(0);

    const longLost = step(
      shortLost.state,
      makeFrame(POINT_DWELL_MS + 60 + LOST_HAND_GRACE_MS + 30, []),
    );
    expect(longLost.state.internal?.engagement).toBe('idle');
    expect(longLost.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(longLost.commands.some((c) => c.kind === 'flick')).toBe(false);
  });
});
