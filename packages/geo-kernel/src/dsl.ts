// © 2026 JLD. Bảo lưu mọi quyền.
import type { GeoSpec, Result } from './types';
type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === 'string' && v.length > 0;
const pos: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const opt =
  (c: Check): Check =>
  (v) =>
    v === undefined || c(v);
type Shape = Record<string, Check>;
const OBJECTS: Record<string, Shape> = {
  polygon: { id: str, shape: (v) => v === 'square', side: pos },
  point: { id: str, on: opt(str) },
};
const RELATIONS: Record<string, Shape> = {
  perpendicular: { a: str, b: str },
  length: { of: str, value: (v) => str(v) || pos(v) },
};
const exact = (v: Record<string, unknown>, s: Shape) =>
  Object.keys(v).every((k) => Object.hasOwn(s, k)) && Object.entries(s).every(([k, c]) => c(v[k]));
const tagged =
  (table: Record<string, Shape>): Check =>
  (v) => {
    if (!isObj(v)) return false;
    const { type, ...rest } = v;
    const s = typeof type === 'string' && Object.hasOwn(table, type) ? table[type] : undefined;
    return s !== undefined && exact(rest, s);
  };
const list =
  (c: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(c);
export function validateGeoSpec(input: unknown): Result<GeoSpec, 'INVALID'> {
  const ok =
    isObj(input) &&
    exact(input, {
      version: (v) => v === 1,
      unit: str,
      objects: list(tagged(OBJECTS)),
      relations: list(tagged(RELATIONS)),
    });
  return ok ? { ok: true, value: input as unknown as GeoSpec } : { ok: false, error: 'INVALID' };
}
