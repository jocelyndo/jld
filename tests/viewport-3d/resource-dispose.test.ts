// © 2026 JLD. Bảo lưu mọi quyền.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHand3DRenderer } from '../../apps/web/src/features/viewport-3d/hand-renderer';
import { DELETE_ANIM_DURATION_MS } from '../../apps/web/src/features/viewport-3d/index';
import {
  createSphereWireframeGeometry,
  Scene,
  SphereGeometry,
} from '../../apps/web/src/features/viewport-3d/wire-geometry';
import { makeHandLandmarks } from '../gesture/fixtures';

describe('Khóa hồi quy giải phóng GPU (P1-2), bỏ lưới tay 3D & cấm window.blur (P0-4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('P1-2 & Bất biến 2: handRenderer không gắn lưới tay 3D vào scene và xuất 1 nguồn tọa độ lọc chung cho tay 2D & HUD', () => {
    const scene = new Scene();

    const handRenderer = createHand3DRenderer(scene, 'dark');
    expect(scene.children.length).toBe(0);

    const lm = makeHandLandmarks('point', 0.5, 0.5, 0.12);
    handRenderer.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: lm, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 100,
      isTwoHandZoom: false,
      actionLock: 'auto',
      aspectRatio: 16 / 9,
    });
    handRenderer.update(116, 0.016, undefined, false);

    const telemetry = handRenderer.getTelemetry();
    expect(telemetry.count).toBe(1);
    expect(telemetry.hands).toHaveLength(1);
    expect(telemetry.hands[0]?.landmarks).toHaveLength(21);
    expect(telemetry.primaryPointer).toEqual(telemetry.hands[0]?.pointer);
    expect(telemetry.primaryPointer?.x).toBeCloseTo(telemetry.hands[0]?.landmarks[8]?.x ?? -1, 9);
    expect(telemetry.primaryPointer?.y).toBeCloseTo(telemetry.hands[0]?.landmarks[8]?.y ?? -1, 9);
    expect(scene.children.length).toBe(0);

    handRenderer.dispose();
    expect(handRenderer.getTelemetry().count).toBe(0);
    expect(handRenderer.getTelemetry().hands).toHaveLength(0);
  });

  it('P1-2: createSphereWireframeGeometry giải phóng ngay SphereGeometry tạm (1 lần dispose)', () => {
    const sphereDisposeSpy = vi.spyOn(SphereGeometry.prototype, 'dispose');

    const wireGeom = createSphereWireframeGeometry();
    expect(sphereDisposeSpy).toHaveBeenCalledTimes(1);
    const posAttr = wireGeom.getAttribute('position');
    expect(posAttr).toBeDefined();
    expect(posAttr.count).toBeGreaterThan(0);

    wireGeom.dispose();
  });

  it('P0-4: App.tsx và Spike.tsx không đăng ký window.blur và đều dùng document.hidden', () => {
    const appSource = readFileSync(
      new URL('../../apps/web/src/app/App.tsx', import.meta.url),
      'utf8',
    );
    const spikeSource = readFileSync(
      new URL('../../apps/web/src/features/hand-input/Spike.tsx', import.meta.url),
      'utf8',
    );

    expect(appSource).not.toMatch(/addEventListener\(\s*['"]blur['"]/);
    expect(spikeSource).not.toMatch(/addEventListener\(\s*['"]blur['"]/);
    expect(appSource).toContain('document.hidden');
    expect(spikeSource).toContain('document.hidden');
  });

  it('Overlay 2D, vòng cung góc hủy và thanh Undo 4s giữ pointer-events: none và thời lượng xoáy xóa 240 ms', () => {
    expect(DELETE_ANIM_DURATION_MS).toBe(240);
    const cssSource = readFileSync(
      new URL('../../apps/web/src/styles/tokens.css', import.meta.url),
      'utf8',
    );
    expect(cssSource).toMatch(/\.hand-hud-canvas\s*\{[^}]*pointer-events:\s*none;/s);
    expect(cssSource).toMatch(/\.undo-delete-wrap\s*\{[^}]*pointer-events:\s*none;/s);
    expect(cssSource).toMatch(/\.undo-delete-btn\s*\{[^}]*pointer-events:\s*auto;/s);
  });
});
