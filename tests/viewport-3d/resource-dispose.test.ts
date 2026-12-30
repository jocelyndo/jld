// © 2026 JLD. Bảo lưu mọi quyền.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHand3DRenderer } from '../../apps/web/src/features/viewport-3d/hand-renderer';
import {
  createSphereWireframeGeometry,
  InstancedMesh,
  Scene,
  SphereGeometry,
} from '../../apps/web/src/features/viewport-3d/wire-geometry';

describe('Khóa hồi quy giải phóng GPU (P1-2) & cấm window.blur (P0-4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('P1-2: handRenderer.dispose() gọi .dispose() đủ 5 InstancedMesh và gỡ sạch 6 mesh khỏi scene', () => {
    const instancedDisposeSpy = vi.spyOn(InstancedMesh.prototype, 'dispose');
    const scene = new Scene();

    const handRenderer = createHand3DRenderer(scene, 'dark');
    expect(scene.children.length).toBe(6);

    handRenderer.dispose();

    expect(instancedDisposeSpy).toHaveBeenCalledTimes(5);
    expect(scene.children.length).toBe(0);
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
});
