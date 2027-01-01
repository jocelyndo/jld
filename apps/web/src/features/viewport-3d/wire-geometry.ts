// © 2026 JLD. Bảo lưu mọi quyền.
import * as THREE from 'three';

export { SphereGeometry } from 'three';

export function createSphereWireframeGeometry(
  radius = 0.725,
  widthSegments = 10,
  heightSegments = 7,
): THREE.WireframeGeometry {
  const wireSrc = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
  try {
    return new THREE.WireframeGeometry(wireSrc);
  } finally {
    wireSrc.dispose();
  }
}
