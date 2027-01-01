// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  computeScaledSize,
  DEFAULT_DELEGATE_PREFERENCE,
  DEFAULT_NUM_HANDS,
  formatDelegateLabel,
  WORKER_INPUT_HEIGHT_PX,
  WORKER_INPUT_MAX_SIDE_PX,
  WORKER_INPUT_WIDTH_PX,
} from '../../apps/web/src/features/hand-input/delegate-guard';

describe('Cấu hình mặc định CV tinh gọn (numHands=1, khóa GPU, input <= 256px)', () => {
  it('mặc định cứng 1 tay, khóa GPU và kích thước đầu vào 256×144 (16:9)', () => {
    expect(DEFAULT_NUM_HANDS).toBe(1);
    expect(DEFAULT_DELEGATE_PREFERENCE).toBe('GPU');
    expect(WORKER_INPUT_MAX_SIDE_PX).toBe(256);
    expect(WORKER_INPUT_WIDTH_PX).toBe(256);
    expect(WORKER_INPUT_HEIGHT_PX).toBe(144);
  });

  it('tính kích thước giữ đúng tỷ lệ khung hình (16:9, 4:3, 9:16) và định dạng nhãn delegate', () => {
    expect(computeScaledSize(640, 360, WORKER_INPUT_MAX_SIDE_PX)).toEqual({
      width: 256,
      height: 144,
    });
    expect(computeScaledSize(1280, 720, WORKER_INPUT_MAX_SIDE_PX)).toEqual({
      width: 256,
      height: 144,
    });
    expect(computeScaledSize(720, 1280, WORKER_INPUT_MAX_SIDE_PX)).toEqual({
      width: 144,
      height: 256,
    });
    expect(computeScaledSize(640, 480, WORKER_INPUT_MAX_SIDE_PX)).toEqual({
      width: 256,
      height: 192,
    });
    expect(computeScaledSize(200, 120, WORKER_INPUT_MAX_SIDE_PX)).toEqual({
      width: 200,
      height: 120,
    });

    expect(formatDelegateLabel('GPU', false)).toBe('GPU');
    expect(formatDelegateLabel('CPU', true)).toBe('CPU (dự phòng)');
    expect(formatDelegateLabel('CPU', false)).toBe('CPU (WASM)');
  });
});
