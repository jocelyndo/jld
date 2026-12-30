// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';

export { InstancedMesh, Scene, SphereGeometry } from 'three';

export function createSphereWireframeGeometry(
  radius = 0.725,
  widthSegments = 12,
  heightSegments = 8,
): THREE.WireframeGeometry {
  const wireSrc = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
  try {
    return new THREE.WireframeGeometry(wireSrc);
  } finally {
    wireSrc.dispose();
  }
}
