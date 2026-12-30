// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import { LEAD_TIME_GAIN } from '../../packages/gesture-engine/src/index';
import {
  assignHandSlots,
  COLOR_HAND_BRAKE_RED,
  COLOR_HAND_DELETE_ORANGE,
  COLOR_HAND_IDLE_YELLOW,
  COLOR_HAND_PINCH_PURPLE,
  COLOR_HAND_POINT_CYAN,
  COLOR_HAND_ZOOM_EMERALD,
  computeAdaptiveLeadTimeGain,
  LEAD_GAP_ATTENUATE_START_MS,
  LEAD_GAP_HARD_OFF_MS,
  resolveHand2DStyle,
  resolveLegendKey,
} from '../../apps/web/src/features/viewport-3d/hand-layout';
import { createHand3DRenderer } from '../../apps/web/src/features/viewport-3d/hand-renderer';
import { Scene } from '../../apps/web/src/features/viewport-3d/wire-geometry';
import { makeHandLandmarks } from '../gesture/fixtures';

describe('Bảng màu trạng thái tay 2D & Bộ đệm nội suy 144Hz thống nhất', () => {
  it('Idle / hover chưa kích hoạt cử chỉ / tay phụ nghỉ / lockout trả về màu vàng mặc định #FACC15 với viền tương phản Sáng & Tối', () => {
    const idleDark = resolveHand2DStyle({
      pose: 'none',
      gestureKind: 'idle',
      isPrimaryHand: true,
      isTwoHandZoom: false,
      actionLock: 'auto',
      theme: 'dark',
    });
    expect(idleDark.state).toBe('idle');
    expect(idleDark.active).toBe(false);
    expect(idleDark.strokeHex).toBe(COLOR_HAND_IDLE_YELLOW);
    expect(idleDark.casingRgba).toContain('rgba(');
    expect(idleDark.glowRgba).toContain('250, 204, 21');

    // Hover 1 ngón chưa kích hoạt dwell/carry -> vẫn màu vàng mặc định.
    const hoverLight = resolveHand2DStyle({
      pose: 'point',
      gestureKind: 'hover',
      isPrimaryHand: true,
      isTwoHandZoom: false,
      actionLock: 'auto',
      theme: 'light',
    });
    expect(hoverLight.state).toBe('idle');
    expect(hoverLight.active).toBe(false);
    expect(hoverLight.strokeHex).toBe(COLOR_HAND_IDLE_YELLOW);
    expect(hoverLight.casingRgba).not.toBe(idleDark.casingRgba);

    // Xòe tay nghỉ chưa phanh -> vàng mặc định.
    const openIdle = resolveHand2DStyle({
      pose: 'open',
      gestureKind: 'idle',
      isPrimaryHand: true,
      isTwoHandZoom: false,
      actionLock: 'auto',
      brakeActive: false,
    });
    expect(openIdle.state).toBe('idle');
    expect(openIdle.strokeHex).toBe(COLOR_HAND_IDLE_YELLOW);

    // Pinch bị lockout ngoài nền trống hoặc khóa actionLock='move' -> vàng mặc định.
    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'idle',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
        lockout: true,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'idle',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'move',
        lockout: false,
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);

    // Tay phụ nghỉ khi không zoom 2 tay -> vàng mặc định.
    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'pinch_rotate',
        isPrimaryHand: false,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }).strokeHex,
    ).toBe(COLOR_HAND_IDLE_YELLOW);
  });

  it('Khi sử dụng bình thường tự chuyển đúng màu của từng cử chỉ đang hoạt động', () => {
    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'dwell',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'point', active: true, strokeHex: COLOR_HAND_POINT_CYAN });

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'point_carry',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'point', active: true, strokeHex: COLOR_HAND_POINT_CYAN });

    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'pinch_rotate',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'pinch', active: true, strokeHex: COLOR_HAND_PINCH_PURPLE });

    // Zoom 2 tay: cả tay chính lẫn tay phụ đều chuyển sang xanh lục bảo.
    expect(
      resolveHand2DStyle({
        pose: 'pinch',
        gestureKind: 'two_hand_zoom',
        isPrimaryHand: false,
        isTwoHandZoom: true,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'zoom', active: true, strokeHex: COLOR_HAND_ZOOM_EMERALD });

    expect(
      resolveHand2DStyle({
        pose: 'open',
        gestureKind: 'brake',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'brake', active: true, strokeHex: COLOR_HAND_BRAKE_RED });

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'corner_delete',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
      }),
    ).toMatchObject({ state: 'delete', active: true, strokeHex: COLOR_HAND_DELETE_ORANGE });

    expect(
      resolveHand2DStyle({
        pose: 'point',
        gestureKind: 'point_carry',
        isPrimaryHand: true,
        isTwoHandZoom: false,
        actionLock: 'auto',
        cornerDeleteArmed: true,
      }),
    ).toMatchObject({ state: 'delete', active: true, strokeHex: COLOR_HAND_DELETE_ORANGE });
  });

  it('resolveLegendKey đồng nhất với bảng màu 2D (Idle/Hover/Lockout -> none; Active -> đúng khóa cử chỉ)', () => {
    expect(resolveLegendKey('idle', 'none', 'auto', false)).toBe('none');
    expect(resolveLegendKey('hover', 'point', 'auto', false)).toBe('none');
    expect(resolveLegendKey('idle', 'pinch', 'auto', true)).toBe('none');
    expect(resolveLegendKey('dwell', 'point', 'auto', false)).toBe('point');
    expect(resolveLegendKey('point_carry', 'point', 'auto', false)).toBe('point');
    expect(resolveLegendKey('pinch_rotate', 'pinch', 'auto', false)).toBe('pinch');
    expect(resolveLegendKey('two_hand_zoom', 'pinch', 'auto', false)).toBe('zoom');
    expect(resolveLegendKey('brake', 'open', 'auto', false)).toBe('brake');
    expect(resolveLegendKey('corner_delete', 'point', 'auto', false)).toBe('delete');
  });

  it('computeAdaptiveLeadTimeGain & handRenderer tự giảm/tắt ngoại suy lead khi khoảng cách 2 frame nhận tay > 60 ms', () => {
    expect(LEAD_GAP_ATTENUATE_START_MS).toBe(60);
    expect(computeAdaptiveLeadTimeGain(33, 16)).toBeCloseTo(LEAD_TIME_GAIN, 6);
    expect(computeAdaptiveLeadTimeGain(60, 20)).toBeCloseTo(LEAD_TIME_GAIN, 6);

    const midGap = (LEAD_GAP_ATTENUATE_START_MS + LEAD_GAP_HARD_OFF_MS) / 2;
    expect(computeAdaptiveLeadTimeGain(midGap, 10)).toBeCloseTo(LEAD_TIME_GAIN * 0.5, 6);
    expect(computeAdaptiveLeadTimeGain(LEAD_GAP_HARD_OFF_MS, 10)).toBe(0);
    expect(computeAdaptiveLeadTimeGain(120, 10)).toBe(0);
    expect(computeAdaptiveLeadTimeGain(33, 95)).toBe(0);

    // Kiểm chứng thực tế trên createHand3DRenderer với khoảng cách frame 95 ms (> 60 ms): không vọt lố vượt quá landmark thật.
    const scene = new Scene();
    const tracker = createHand3DRenderer(scene, 'dark');

    const lm1 = makeHandLandmarks('point', 0.4, 0.5, 0.12);
    const lm2 = makeHandLandmarks('point', 0.5, 0.5, 0.12);
    const lm3 = makeHandLandmarks('point', 0.6, 0.5, 0.12);
    const realIndexTipX3 = lm3[8]?.x ?? 0;

    tracker.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: lm1, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 0,
      isTwoHandZoom: false,
      actionLock: 'auto',
      aspectRatio: 16 / 9,
    });
    tracker.update(10, 0.016, undefined, false);

    tracker.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: lm2, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 95,
      isTwoHandZoom: false,
      actionLock: 'auto',
      aspectRatio: 16 / 9,
    });
    tracker.update(110, 0.016, undefined, false);

    tracker.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: lm3, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 190,
      isTwoHandZoom: false,
      actionLock: 'auto',
      aspectRatio: 16 / 9,
    });
    tracker.update(215, 0.016, undefined, false);

    const renderedTipX = tracker.getTelemetry().hands[0]?.landmarks[8]?.x ?? 0;
    expect(renderedTipX).toBeLessThanOrEqual(realIndexTipX3 + 1e-6);

    tracker.dispose();
  });

  it('P1-9: assignHandSlots giữ nguyên slot active khi chuyển 1 -> 2 tay kể cả khi đảo nhãn Left/Right', () => {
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
