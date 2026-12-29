// © 2026 JLD. Bảo lưu mọi quyền.
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E; reason?: string };
export type PointId = string;
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
export interface Plane {
  readonly normal: Vec3;
  readonly offset: number;
}
export interface GeoSpec {
  readonly version: 1;
  readonly unit: string;
  readonly objects: readonly Record<string, unknown>[];
  readonly relations: readonly Record<string, unknown>[];
}
export interface Scene {
  readonly points: Readonly<Record<PointId, Vec3>>;
  readonly faces: readonly (readonly PointId[])[];
}
export interface Polygon {
  readonly vertices: readonly Vec3[];
}
