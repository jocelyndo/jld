// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import {
  AR_CURSOR_ACTIVE_SCALE,
  AR_CURSOR_IDLE_SCALE,
  assignHandSlots,
  BONE_TOP_RADIUS_RATIO,
  buildPalmIndices,
  COLOR_ACCENT_PINCH,
  COLOR_ACCENT_POINT,
  COLOR_ACCENT_ZOOM,
  COLOR_CURSOR_IDLE,
  computeVisualPalmSpan,
  DEFAULT_VISUAL_PALM_SPAN,
  FINGER_BONE_CONNECTIONS,
  HAND_VISUAL_SCALE,
  JOINT_RADIUS_FACTOR,
  MAX_VISUAL_PALM_SPAN,
  MIN_VISUAL_PALM_SPAN,
  PALM_HALF_THICKNESS_RATIO,
  PALM_INDICES_PER_HAND,
  PALM_PERIMETER_COUNT,
  PALM_PERIMETER_INDICES,
  PALM_VERTS_PER_HAND,
  resolveArCursorVisual,
  resolveLegendKey,
  resolveTipAccent,
} from '../../apps/web/src/features/viewport-3d/hand-layout';

describe('Thiết kế lại bàn tay 3D Hologram XR & con trỏ AR tối giản', () => {
  it('thu gọn tỷ lệ tổng thể ~46%, kẹp biên an toàn và chống NaN/âm', () => {
    expect(HAND_VISUAL_SCALE).toBeCloseTo(0.46, 3);
    expect(computeVisualPalmSpan(0.8)).toBeCloseTo(0.8 * HAND_VISUAL_SCALE, 5);
    expect(computeVisualPalmSpan(0.1)).toBe(MIN_VISUAL_PALM_SPAN);
    expect(computeVisualPalmSpan(2.5)).toBe(MAX_VISUAL_PALM_SPAN);
    expect(computeVisualPalmSpan(Number.NaN)).toBe(DEFAULT_VISUAL_PALM_SPAN);
    expect(computeVisualPalmSpan(-1)).toBe(DEFAULT_VISUAL_PALM_SPAN);
  });

  it('đồng bộ tỷ lệ thuôn ống xương với bán kính khớp cầu liền kề để xóa vết chồng khớp', () => {
    expect(FINGER_BONE_CONNECTIONS).toHaveLength(15);
    for (const [idxA, idxB] of FINGER_BONE_CONNECTIONS) {
      const rA = JOINT_RADIUS_FACTOR[idxA] ?? 0;
      const rB = JOINT_RADIUS_FACTOR[idxB] ?? 0;
      expect(rA).toBeGreaterThan(0);
      expect(rB).toBeGreaterThan(0);
      const ratio = rB / rA;
      expect(Math.abs(ratio - BONE_TOP_RADIUS_RATIO)).toBeLessThanOrEqual(0.02);
    }
  });

  it('khối lòng bàn tay nối liền cổ tay (0) với đủ 4 MCP (5, 9, 13, 17) và chỉ số hợp lệ cho 2 tay', () => {
    expect(PALM_PERIMETER_INDICES).toContain(0);
    expect(PALM_PERIMETER_INDICES).toContain(5);
    expect(PALM_PERIMETER_INDICES).toContain(9);
    expect(PALM_PERIMETER_INDICES).toContain(13);
    expect(PALM_PERIMETER_INDICES).toContain(17);

    const indices = buildPalmIndices(2);
    expect(indices.length).toBe(2 * PALM_INDICES_PER_HAND);
    const maxVertexIndex = 2 * PALM_VERTS_PER_HAND - 1;
    for (let i = 0; i < indices.length; i += 1) {
      const v = indices[i] ?? -1;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(maxVertexIndex);
    }
  });

  it('nhấn màu tinh tế chỉ khi có cử chỉ và ẩn hoàn toàn tay 3D ở chế độ AR Camera', () => {
    expect(resolveTipAccent('none', 'idle', false, 'auto')).toEqual({
      kind: 'none',
      colorHex: null,
      active: false,
    });
    expect(resolveTipAccent('point', 'idle', false, 'auto').colorHex).toBe(COLOR_ACCENT_POINT);
    expect(resolveTipAccent('pinch', 'pinch_rotate', false, 'auto').colorHex).toBe(
      COLOR_ACCENT_PINCH,
    );
    expect(resolveTipAccent('pinch', 'two_hand_zoom', true, 'auto').colorHex).toBe(
      COLOR_ACCENT_ZOOM,
    );
    // Khi actionLock = 'move', pinch không bật nhấn màu xoay.
    expect(resolveTipAccent('pinch', 'idle', false, 'move').active).toBe(false);

    // Chế độ AR Camera: ẩn tay 3D, chỉ hiện vòng tâm XR mảnh gọn.
    const arIdle = resolveArCursorVisual(true, 'none', 'idle', false, 'auto');
    expect(arIdle.showHandMesh).toBe(false);
    expect(arIdle.showArCursor).toBe(true);
    expect(arIdle.isEngaged).toBe(false);
    expect(arIdle.ringScale).toBe(AR_CURSOR_IDLE_SCALE);

    const arPinch = resolveArCursorVisual(true, 'pinch', 'pinch_rotate', false, 'auto');
    expect(arPinch.showHandMesh).toBe(false);
    expect(arPinch.showArCursor).toBe(true);
    expect(arPinch.isEngaged).toBe(true);
    expect(arPinch.ringScale).toBe(AR_CURSOR_ACTIVE_SCALE);
    expect(arPinch.ringScale).toBeLessThan(arIdle.ringScale);

    // Chế độ nền sạch: hiện tay 3D Hologram, ẩn vòng con trỏ AR.
    const clean = resolveArCursorVisual(false, 'point', 'dwell', false, 'auto');
    expect(clean.showHandMesh).toBe(true);
    expect(clean.showArCursor).toBe(false);
    expect(clean.isEngaged).toBe(true);
  });

  it('P1-1: buildPalmIndices tạo mặt pháp tuyến hướng ra ngoài (dot > 0) cho cả 28 tam giác ở cả 2 bàn tay', () => {
    const indices = buildPalmIndices(2);
    const span = 0.4;
    const halfThick = span * PALM_HALF_THICKNESS_RATIO;
    const centerThick = halfThick * 1.18;

    const buildHandVertices = (mirrorX: 1 | -1) => {
      const perim: readonly (readonly [number, number, number])[] = [
        [0, -1, 0], // 0: wrist
        [mirrorX * -0.4, -0.7, 0], // 1: thumb cmc
        [mirrorX * -0.6, -0.3, 0], // 2: thumb mcp
        [mirrorX * -0.4, 0.5, 0], // 5: index mcp
        [0, 0.6, 0], // 9: middle mcp
        [mirrorX * 0.35, 0.5, 0], // 13: ring mcp
        [mirrorX * 0.6, 0.3, 0], // 17: pinky mcp
      ];
      const p0 = perim[0]!;
      const p5 = perim[3]!;
      const p17 = perim[6]!;
      const ax = p5[0] - p0[0];
      const ay = p5[1] - p0[1];
      const az = p5[2] - p0[2];
      const bx = p17[0] - p0[0];
      const by = p17[1] - p0[1];
      const bz = p17[2] - p0[2];
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const nLen = Math.hypot(nx, ny, nz);
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const verts: [number, number, number][] = Array.from({ length: PALM_VERTS_PER_HAND }, () => [
        0, 0, 0,
      ]);
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let i = 0; i < PALM_PERIMETER_COUNT; i += 1) {
        const pt = perim[i]!;
        cx += pt[0];
        cy += pt[1];
        cz += pt[2];
        verts[i] = [pt[0] + nx * halfThick, pt[1] + ny * halfThick, pt[2] + nz * halfThick];
        verts[PALM_PERIMETER_COUNT + i] = [
          pt[0] - nx * halfThick,
          pt[1] - ny * halfThick,
          pt[2] - nz * halfThick,
        ];
      }
      cx /= PALM_PERIMETER_COUNT;
      cy /= PALM_PERIMETER_COUNT;
      cz /= PALM_PERIMETER_COUNT;
      verts[PALM_PERIMETER_COUNT * 2] = [
        cx + nx * centerThick,
        cy + ny * centerThick,
        cz + nz * centerThick,
      ];
      verts[PALM_PERIMETER_COUNT * 2 + 1] = [
        cx - nx * centerThick,
        cy - ny * centerThick,
        cz - nz * centerThick,
      ];
      return { verts, normal: [nx, ny, nz] as const, center: [cx, cy, cz] as const };
    };

    const hands = [buildHandVertices(1), buildHandVertices(-1)];
    for (let h = 0; h < hands.length; h += 1) {
      const hand = hands[h]!;
      const baseIndex = h * PALM_INDICES_PER_HAND;
      const baseVert = h * PALM_VERTS_PER_HAND;
      for (let tri = 0; tri < PALM_PERIMETER_COUNT * 4; tri += 1) {
        const offset = baseIndex + tri * 3;
        const a = hand.verts[(indices[offset] ?? 0) - baseVert]!;
        const b = hand.verts[(indices[offset + 1] ?? 0) - baseVert]!;
        const c = hand.verts[(indices[offset + 2] ?? 0) - baseVert]!;
        const ux = b[0] - a[0];
        const uy = b[1] - a[1];
        const uz = b[2] - a[2];
        const vx = c[0] - a[0];
        const vy = c[1] - a[1];
        const vz = c[2] - a[2];
        const tnx = uy * vz - uz * vy;
        const tny = uz * vx - ux * vz;
        const tnz = ux * vy - uy * vx;

        const kind = tri % 4;
        if (kind === 0) {
          // Mặt trước hướng +palmNormal
          const dot = tnx * hand.normal[0] + tny * hand.normal[1] + tnz * hand.normal[2];
          expect(dot).toBeGreaterThan(0);
        } else if (kind === 1) {
          // Mặt sau hướng -palmNormal
          const dot = tnx * -hand.normal[0] + tny * -hand.normal[1] + tnz * -hand.normal[2];
          expect(dot).toBeGreaterThan(0);
        } else {
          // Viền cạnh hướng tâm ra ngoài
          const mx = (a[0] + b[0] + c[0]) / 3 - hand.center[0];
          const my = (a[1] + b[1] + c[1]) / 3 - hand.center[1];
          const mz = (a[2] + b[2] + c[2]) / 3 - hand.center[2];
          const dot = tnx * mx + tny * my + tnz * mz;
          expect(dot).toBeGreaterThan(0);
        }
      }
    }
  });

  it('P1-8: khi bị lockout ngoài nền trống ở chế độ direct không bật màu tím và không co vòng AR', () => {
    expect(resolveTipAccent('pinch', 'idle', false, 'auto', true)).toEqual({
      kind: 'none',
      colorHex: null,
      active: false,
    });
    expect(resolveLegendKey('idle', 'pinch', 'auto', true)).toBe('none');
    expect(resolveLegendKey('pinch_rotate', 'pinch', 'auto', false)).toBe('pinch');

    const arLockedOut = resolveArCursorVisual(true, 'pinch', 'idle', false, 'auto', true);
    expect(arLockedOut.isEngaged).toBe(false);
    expect(arLockedOut.ringScale).toBe(AR_CURSOR_IDLE_SCALE);
    expect(arLockedOut.colorHex).toBe(COLOR_CURSOR_IDLE);

    // 1 tay chụm khi actionLock = 'zoom' cũng không bật nhấn tím.
    expect(resolveTipAccent('pinch', 'idle', false, 'zoom', false).active).toBe(false);
  });

  it('P1-9: assignHandSlots giữ nguyên slot active khi chuyển 1 -> 2 tay kể cả khi đảo nhãn Left/Right', () => {
    // Trước đó chỉ slot 0 đang active tại (0.3, 0.5) (dù nhãn mới bị MediaPipe lật thành Right).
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
