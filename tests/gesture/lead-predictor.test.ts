// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  computeLeadMs,
  createHandLeadState,
  HAND_LANDMARK_COUNT,
  LEAD_MAX_AGE_MS,
  LEAD_MAX_OFFSET,
  LEAD_RESET_GAP_MS,
  LEAD_TIME_GAIN,
  predictHandLandmarks,
  resetHandLeadState,
  updateHandLeadState,
  type MutableVec3,
} from '../../packages/gesture-engine/src/index';

function makeFlatLandmarks(
  offsetX: number,
  offsetY: number,
  offsetZ = 0,
): { readonly x: number; readonly y: number; readonly z: number }[] {
  return Array.from({ length: HAND_LANDMARK_COUNT }, (_, i) => ({
    x: 0.4 + offsetX + (i % 5) * 0.01,
    y: 0.4 + offsetY + Math.floor(i / 5) * 0.01,
    z: offsetZ + (i === 8 ? -0.05 : 0),
  }));
}

function makeOutputBuffer(): MutableVec3[] {
  return Array.from({ length: HAND_LANDMARK_COUNT }, () => ({ x: 0, y: 0, z: 0 }));
}

describe('Kinematic Lead Prediction (bù trễ động học 144Hz)', () => {
  it('tay đứng yên hoặc rung cực nhỏ không bị lệch vị trí dự đoán', () => {
    const state = createHandLeadState();
    const out = makeOutputBuffer();

    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0), 0)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.0005, -0.0004), 40)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.0002, 0.0003), 80)).toBe(true);

    const last = makeFlatLandmarks(0.0002, 0.0003);
    expect(predictHandLandmarks(state, 100, out)).toBe(HAND_LANDMARK_COUNT);
    expect(state.handSpeed).toBe(0);
    for (let i = 0; i < HAND_LANDMARK_COUNT; i += 1) {
      expect(out[i]?.x).toBeCloseTo(last[i]!.x, 9);
      expect(out[i]?.y).toBeCloseTo(last[i]!.y, 9);
      expect(out[i]?.z).toBeCloseTo(last[i]!.z, 9);
    }
  });

  it('mới vào khung hình hoặc sau khoảng nghỉ > resetGapMs không tạo độ bù vọt lố', () => {
    const state = createHandLeadState();
    const out = makeOutputBuffer();

    const entry = makeFlatLandmarks(0, 0);
    expect(updateHandLeadState(state, entry, 100)).toBe(true);
    expect(predictHandLandmarks(state, 120, out)).toBe(HAND_LANDMARK_COUNT);
    expect(out[8]?.x).toBeCloseTo(entry[8]!.x, 9);
    expect(out[8]?.y).toBeCloseTo(entry[8]!.y, 9);

    expect(updateHandLeadState(state, makeFlatLandmarks(0.02, 0), 140)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.04, 0), 180)).toBe(true);

    const afterGap = makeFlatLandmarks(0.06, 0);
    expect(updateHandLeadState(state, afterGap, 180 + LEAD_RESET_GAP_MS + 10)).toBe(true);
    expect(predictHandLandmarks(state, 180 + LEAD_RESET_GAP_MS + 30, out)).toBe(
      HAND_LANDMARK_COUNT,
    );
    expect(out[8]?.x).toBeCloseTo(afterGap[8]!.x, 9);
    expect(state.handSpeed).toBe(0);
  });

  it('di chuyển đều bù đúng hướng theo 35ms * 0.7 và kẹp trần an toàn <= 0.06 (không bù trục Z)', () => {
    const state = createHandLeadState();
    const outAt20 = makeOutputBuffer();
    const outAt35 = makeOutputBuffer();
    const outAt60 = makeOutputBuffer();

    // Tốc độ đều vx = 0.02 / 0.04s = 0.5 đơn vị/giây
    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0, 0.01), 0)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.02, 0, 0.02), 40)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.04, 0, 0.03), 80)).toBe(true);
    const curr = makeFlatLandmarks(0.06, 0, 0.04);
    expect(updateHandLeadState(state, curr, 120)).toBe(true);

    predictHandLandmarks(state, 140, outAt20);
    const lead20 = (outAt20[8]?.x ?? 0) - curr[8]!.x;
    expect(lead20).toBeGreaterThan(0.005);
    expect(lead20).toBeLessThanOrEqual(LEAD_MAX_OFFSET);
    expect(outAt20[8]?.z).toBeCloseTo(curr[8]!.z, 9);

    // Tại +60ms vẫn bị kẹp trần đúng bằng +35ms (LEAD_MAX_AGE_MS * LEAD_TIME_GAIN)
    predictHandLandmarks(state, 155, outAt35);
    predictHandLandmarks(state, 180, outAt60);
    expect(outAt60[8]?.x).toBeCloseTo(outAt35[8]!.x, 9);

    // Di chuyển cực nhanh (vx = 10/s) phải bị kẹp trần đúng LEAD_MAX_OFFSET = 0.06
    const fastState = createHandLeadState();
    const fastOut = makeOutputBuffer();
    expect(updateHandLeadState(fastState, makeFlatLandmarks(0, 0), 0)).toBe(true);
    expect(updateHandLeadState(fastState, makeFlatLandmarks(0.2, 0), 20)).toBe(true);
    expect(updateHandLeadState(fastState, makeFlatLandmarks(0.4, 0), 40)).toBe(true);
    const fastCurr = makeFlatLandmarks(0.6, 0);
    expect(updateHandLeadState(fastState, fastCurr, 60)).toBe(true);
    predictHandLandmarks(fastState, 95, fastOut);
    const fastOffset = Math.hypot(
      (fastOut[8]?.x ?? 0) - fastCurr[8]!.x,
      (fastOut[8]?.y ?? 0) - fastCurr[8]!.y,
    );
    expect(fastOffset).toBeLessThanOrEqual(LEAD_MAX_OFFSET + 1e-9);
  });

  it('giảm tốc đột ngột hoặc đổi hướng thì hạ hệ số bù về 0 để không vọt lố', () => {
    const state = createHandLeadState();
    const out = makeOutputBuffer();

    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0), 0)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.03, 0), 40)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.06, 0), 80)).toBe(true);

    // Đổi hướng ngược lại từ +x sang -x
    const reversed = makeFlatLandmarks(0.04, 0);
    expect(updateHandLeadState(state, reversed, 120)).toBe(true);
    predictHandLandmarks(state, 145, out);
    expect(out[8]?.x).toBeCloseTo(reversed[8]!.x, 9);
    expect(out[8]?.y).toBeCloseTo(reversed[8]!.y, 9);

    // Dựng lại đà +x rồi hãm dừng đột ngột
    resetHandLeadState(state);
    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0), 200)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.03, 0), 240)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.06, 0), 280)).toBe(true);
    const braked = makeFlatLandmarks(0.062, 0);
    expect(updateHandLeadState(state, braked, 320)).toBe(true);
    predictHandLandmarks(state, 345, out);
    expect(out[8]?.x).toBeCloseTo(braked[8]!.x, 9);
  });

  it('xử lý an toàn dt <= 0, NaN, Infinity, mảng ngắn và nowMs < captureTs', () => {
    expect(computeLeadMs(100, 100)).toBe(0);
    expect(computeLeadMs(80, 100)).toBe(0);
    expect(computeLeadMs(120, 100)).toBeCloseTo(20 * LEAD_TIME_GAIN, 9);
    expect(computeLeadMs(200, 100)).toBeCloseTo(LEAD_MAX_AGE_MS * LEAD_TIME_GAIN, 9);
    expect(computeLeadMs(Number.NaN, 100)).toBe(0);
    expect(computeLeadMs(100, Number.POSITIVE_INFINITY)).toBe(0);

    const state = createHandLeadState();
    const out = makeOutputBuffer();
    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0).slice(0, 10), 0)).toBe(false);
    expect(updateHandLeadState(state, makeFlatLandmarks(0, 0), Number.NaN)).toBe(false);

    const valid = makeFlatLandmarks(0.01, 0.02);
    expect(updateHandLeadState(state, valid, 100)).toBe(true);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.2, 0.2), 100)).toBe(false);
    expect(updateHandLeadState(state, makeFlatLandmarks(0.2, 0.2), 80)).toBe(false);

    const nanLm = makeFlatLandmarks(0.03, 0.02);
    nanLm[4] = { x: Number.NaN, y: 0.4, z: 0 };
    expect(updateHandLeadState(state, nanLm, 140)).toBe(false);

    expect(predictHandLandmarks(state, 90, out)).toBe(HAND_LANDMARK_COUNT);
    expect(out[8]?.x).toBeCloseTo(valid[8]!.x, 9);
    expect(Number.isFinite(out[8]?.x ?? Number.NaN)).toBe(true);
  });

  it('P1-9: cân đối aspectRatio 16:9 để handSpeed và độ bù ngang/dọc đẳng hướng khi cùng tốc độ vật lý', () => {
    const aspectRatio = 16 / 9;
    const horizState = createHandLeadState();
    const vertState = createHandLeadState();
    const horizOut = makeOutputBuffer();
    const vertOut = makeOutputBuffer();

    const stepPhys = 0.02;
    for (let i = 0; i < 4; i += 1) {
      updateHandLeadState(horizState, makeFlatLandmarks(i * stepPhys, 0), i * 40, { aspectRatio });
      updateHandLeadState(vertState, makeFlatLandmarks(0, i * stepPhys * aspectRatio), i * 40, {
        aspectRatio,
      });
    }

    expect(horizState.handSpeed).toBeGreaterThan(0.1);
    expect(Math.abs(horizState.handSpeed - vertState.handSpeed) / horizState.handSpeed).toBeLessThan(
      0.01,
    );

    const lastHoriz = makeFlatLandmarks(3 * stepPhys, 0);
    const lastVert = makeFlatLandmarks(0, 3 * stepPhys * aspectRatio);
    predictHandLandmarks(horizState, 145, horizOut, { aspectRatio });
    predictHandLandmarks(vertState, 145, vertOut, { aspectRatio });

    const ox = (horizOut[8]?.x ?? 0) - lastHoriz[8]!.x;
    const oyIso = ((vertOut[8]?.y ?? 0) - lastVert[8]!.y) / aspectRatio;
    expect(ox).toBeGreaterThan(0.005);
    expect(Math.abs(ox - oyIso) / ox).toBeLessThan(0.01);
    expect(oyIso).toBeLessThanOrEqual(LEAD_MAX_OFFSET + 1e-9);
  });
});
