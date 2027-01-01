// © 2026 JLD. Bảo lưu mọi quyền.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHand2DTracker } from '../../apps/web/src/features/viewport-3d/hand-renderer';
import {
  AR_3D_MAX_FPS,
  DELETE_ANIM_DURATION_MS,
  STAGE_CAMERA_CONFIG,
} from '../../apps/web/src/features/viewport-3d/index';
import {
  createSphereWireframeGeometry,
  SphereGeometry,
} from '../../apps/web/src/features/viewport-3d/wire-geometry';
import { makeHandLandmarks } from '../gesture/fixtures';

describe('Khóa hồi quy Wide Camera, đồ họa 3D siêu nhẹ, giải phóng GPU & cấm window.blur', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('STAGE_CAMERA_CONFIG mở rộng FOV 55°-60°, kéo xa cameraZ >= 8.5, far >= 90 và trần 60 FPS khi AR bật', () => {
    expect(STAGE_CAMERA_CONFIG.fov).toBe(58);
    expect(STAGE_CAMERA_CONFIG.cameraZ).toBe(9.0);
    expect(STAGE_CAMERA_CONFIG.far).toBe(100);
    expect(STAGE_CAMERA_CONFIG.floorY).toBeLessThan(-3);
    expect(AR_3D_MAX_FPS).toBe(60);
  });

  it('viewport-3d/index.ts dùng MeshBasicMaterial, tắt antialias/shadowMap, không có đèn động & ép pixelRatio = 1 khi AR bật', () => {
    const src = readFileSync(
      new URL('../../apps/web/src/features/viewport-3d/index.ts', import.meta.url),
      'utf8',
    );
    expect(src).toContain('MeshBasicMaterial');
    expect(src).not.toContain('MeshPhongMaterial');
    expect(src).not.toContain('DirectionalLight');
    expect(src).not.toContain('AmbientLight');
    expect(src).toMatch(/antialias:\s*false/);
    expect(src).toMatch(/shadowMap\.enabled\s*=\s*false/);
    expect(src).toContain('arActive ? 1');
  });

  it('handTracker xuất 1 nguồn tọa độ lọc 2D chung cho khung xương và HUD, không phụ thuộc Three.js', () => {
    const tracker = createHand2DTracker();
    const lm = makeHandLandmarks('point', 0.5, 0.5, 0.12);
    tracker.setHandFrame({
      hands: [{ handedness: 'Right', landmarks: lm, pose: 'point', palmScale: 0.12 }],
      captureTimestampMs: 100,
      isTwoHandZoom: false,
      aspectRatio: 16 / 9,
    });

    const telemetry = tracker.getTelemetry();
    expect(telemetry.count).toBe(1);
    expect(telemetry.hands).toHaveLength(1);
    expect(telemetry.hands[0]?.landmarks).toHaveLength(21);
    expect(telemetry.primaryPointer).toEqual(telemetry.hands[0]?.pointer);

    tracker.dispose();
    expect(tracker.getTelemetry().count).toBe(0);
  });

  it('P1-2: createSphereWireframeGeometry giải phóng ngay SphereGeometry tạm (1 lần dispose)', () => {
    const sphereDisposeSpy = vi.spyOn(SphereGeometry.prototype, 'dispose');
    const wireGeom = createSphereWireframeGeometry();
    expect(sphereDisposeSpy).toHaveBeenCalledTimes(1);
    expect(wireGeom.getAttribute('position').count).toBeGreaterThan(0);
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
