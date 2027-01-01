// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  assignHandSlots,
  COLOR_HAND_DELETE_ORANGE,
  COLOR_HAND_IDLE_YELLOW,
  COLOR_HAND_PINCH_PURPLE,
  COLOR_HAND_POINT_CYAN,
  COLOR_HAND_ZOOM_EMERALD,
  computeContainRect,
  resolveHand2DStyle,
  resolveLegendKey,
} from '../../apps/web/src/features/viewport-3d/hand-layout';
import {
  createHand2DTracker,
  HAND_2D_FAST_SNAP_DIST,
} from '../../apps/web/src/features/viewport-3d/hand-renderer';
import { makeHandLandmarks } from '../gesture/fixtures';

describe('Bảng màu tay 2D 1-pass, computeContainRect & Bộ lọc Zero-Tail', () => {
  it('Idle / hover chưa kích hoạt / tay phụ nghỉ / lockout trả về màu vàng mặc định #FACC15', () => {
    expect(
      resolveHand2DStyle({
        pose: 'none',
        gestureKind: 'idle',
        isPrimaryHand: true,
        isTwoHandZoom: false,
      }),
    ).toMatchObject({ state: 'idle', active: false, strokeHex: COLOR_HAND_IDLE_YELLOW });

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'hover',
        isPrimaryHand: true,
        isTwoHandZoom: false,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'idle',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        lockout: true,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'idle',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        enableRotate: false,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'pinch_rotate',
        isPrimaryHand: false,
        isTwoHandZoom: false,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);
  });

  it('Khi sử dụng cử chỉ đổi đúng màu tương ứng và đồng nhất resolveLegendKey', () => {
    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'point_carry',
        isPrimaryHand: true,
        isTwoHandZoom: false,
      }),
    ).toMatchObject({ state: 'point', active: true, strokeHex: COLOR_HAND_POINT_CYAN });

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'pinch_rotate',
        isPrimaryHand: true,
        isTwoHandZoom: false,
      }),
    ).toMatchObject({ state: 'pinch', active: true, strokeHex: COLOR_HAND_PINCH_PURPLE });

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'two_hand_zoom',
        isPrimaryHand: false,
        isTwoHandZoom: true,
      }),
    ).toMatchObject({ state: 'zoom', active: true, strokeHex: COLOR_HAND_ZOOM_EMERALD });

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'corner_delete',
        isPrimaryHand: true,
        isTwoHandZoom: false,
      }),
    ).toMatchObject({ state: 'delete', active: true, strokeHex: COLOR_HAND_DELETE_ORANGE });

    expect(resolveLegendKey('idle', 'none', true, false)).toBe('none');
    expect(resolveLegendKey('hover', 'point', true, false)).toBe('none');
    expect(resolveLegendKey('dwell', 'point', true, false)).toBe('point');
    expect(resolveLegendKey('pinch_rotate', 'pinch', true, false)).toBe('pinch');
    expect(resolveLegendKey('two_hand_zoom', 'pinch', true, false)).toBe('zoom');
    expect(resolveLegendKey('corner_delete', 'point', true, false)).toBe('delete');
  });

  it('computeContainRect giữ trọn cảm biến 16:9 không crop mép/góc trên màn hình 16:9, 4:3, 9:16', () => {
    // Khớp 16:9
    expect(computeContainRect(640, 360, 1280, 720)).toEqual({
      offsetX: 0,
      offsetY: 0,
      drawWidth: 1280,
      drawHeight: 720,
    });

    // Video 16:9 trên màn hình 4:3 -> letterbox trên/dưới, giữ đủ chiều rộng
    const rect43 = computeContainRect(640, 360, 800, 600);
    expect(rect43.drawWidth).toBeCloseTo(800, 6);
    expect(rect43.drawHeight).toBeCloseTo(450, 6);
    expect(rect43.offsetX).toBeCloseTo(0, 6);
    expect(rect43.offsetY).toBeCloseTo(75, 6);

    // Video 16:9 trên màn hình dọc 9:16 -> letterbox lớn hơn, không crop ngang
    const rect916 = computeContainRect(640, 360, 360, 640);
    expect(rect916.drawWidth).toBeCloseTo(360, 6);
    expect(rect916.drawHeight).toBeCloseTo(202.5, 6);
    expect(rect916.offsetY).toBeCloseTo((640 - 202.5) / 2, 6);
  });

  it('createHand2DTracker: khử rung khi đứng yên, Direct-Snap 0 trễ khi vẩy nhanh', () => {
    const tracker = createHand2DTracker();

    // 1) Đứng yên rung nhỏ (±0.002) -> biên độ sau lọc nhỏ hơn biên độ thô.
    const baseX = 0.5;
    const rawAmp = 0.002;
    let minOut = Number.POSITIVE_INFINITY;
    let maxOut = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 12; i += 1) {
      const jitterX = baseX + (i % 2 === 0 ? rawAmp : -rawAmp);
      tracker.setHandFrame({
        hands: [
          {
            handedness: 'Right',
            landmarks: makeHandLandmarks('point', jitterX, 0.5, 0.12),
            pose: 'point',
            palmScale: 0.12,
          },
        ],
        captureTimestampMs: i * 33,
        isTwoHandZoom: false,
        aspectRatio: 16 / 9,
      });
      if (i >= 4) {
        const tipX = tracker.getTelemetry().hands[0]?.landmarks[8]?.x ?? 0;
        minOut = Math.min(minOut, tipX);
        maxOut = Math.max(maxOut, tipX);
      }
    }
    expect(maxOut - minOut).toBeLessThan(rawAmp * 2 * 0.85);

    // 2) Vẩy nhanh vượt ngưỡng HAND_2D_FAST_SNAP_DIST -> bám trực tiếp 100% tọa độ thật (lag === 0).
    const fastLm = makeHandLandmarks('point', baseX + HAND_2D_FAST_SNAP_DIST * 4, 0.5, 0.12);
    const expectedTipX = fastLm[8]?.x ?? 0;
    tracker.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: fastLm, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 12 * 33,
      isTwoHandZoom: false,
      aspectRatio: 16 / 9,
    });
    const snappedTipX = tracker.getTelemetry().hands[0]?.landmarks[8]?.x ?? 0;
    expect(Math.abs(snappedTipX - expectedTipX)).toBeLessThan(1e-9);

    tracker.dispose();
    expect(tracker.getTelemetry().count).toBe(0);
  });

  it('assignHandSlots giữ nguyên slot active khi chuyển 1 -> 2 tay kể cả khi đảo nhãn Left/Right', () => {
    const slots = [
      { active: true, palmX: 0.3, palmY: 0.5 },
      { active: false, palmX: 0, palmY: 0 },
    ] as const;
    const assigned = assignHandSlots(
      [
        { handedness: 'Right', palmX: 0.31, palmY: 0.51 },
        { handedness: 'Left', palmX: 0.72, palmY: 0.5 },
      ],
      slots,
      16 / 9,
    );
    expect(assigned).toEqual([0, 1]);
  });
});
