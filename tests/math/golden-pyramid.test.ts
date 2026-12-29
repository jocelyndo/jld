// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import { validateGeoSpec } from '../../packages/geo-kernel/src/index';
const pyramid = {
  version: 1,
  unit: 'a',
  objects: [
    { type: 'polygon', id: 'ABCD', shape: 'square', side: 1 },
    { type: 'point', id: 'S' },
  ],
  relations: [
    { type: 'perpendicular', a: 'line:SA', b: 'plane:ABCD' },
    { type: 'length', of: 'SA', value: 'sqrt(2)' },
  ],
};
describe('T1-M chóp S.ABCD', () => {
  it('nhận GeoSpec hợp lệ', () => expect(validateGeoSpec(pyramid).ok).toBe(true));
  it('từ chối trường lạ', () => {
    expect(validateGeoSpec({ ...pyramid, extra: 1 }).ok).toBe(false);
    expect(validateGeoSpec({ ...pyramid, objects: [{ type: 'point', id: 'S', x: 1 }] }).ok).toBe(
      false,
    );
  });
  it('từ chối sai kiểu', () => expect(validateGeoSpec({ ...pyramid, unit: 2 }).ok).toBe(false));
  it.todo('V = a³√2/3; SC = 2a; góc (SC,(ABCD)) = 45°; d(A,SC) = a');
  it.todo("mp qua A vuông góc SC: SM/SC = 1/2; SB'/SB = SD'/SD = 2/3");
  it.todo("thiết diện AB'MD': tứ giác, hai đường chéo vuông góc, diện tích a²√2/3");
});
