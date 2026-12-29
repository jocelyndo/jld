# Bàn giao JLD cho Google AI Studio

## Bản đồ module

| Nơi                                          | Việc             | Trạng thái                    |
| -------------------------------------------- | ---------------- | ----------------------------- |
| geo-kernel/dsl.ts                            | kiểm tra GeoSpec | đã làm                        |
| geo-kernel/dag, solver, section, hidden-line | toán             | stub (Mốc 2)                  |
| gesture-engine/one-euro.ts                   | lọc nhiễu        | đã làm, chưa có test          |
| gesture-engine/pose, machine                 | cử chỉ           | stub (Mốc 1)                  |
| game-rules/cutter.ts                         | chấm điểm        | stub (Mốc 3)                  |
| apps/web/features/hand-input                 | camera, Worker   | Mốc 0, chưa thử trên máy thật |
| viewport-3d, pointer-input, exporter, game   | giao diện        | stub                          |
| workers/edge-api                             | AI, lớp học      | Mốc 4                         |

## Hợp đồng v1 (không tự ý đổi)

### geo-kernel

```ts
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
```

### gesture-engine

```ts
import type { Plane, PointId, Vec3 } from '@jld/geo-kernel';
export type Command =
  | { kind: 'rotate'; dx: number; dy: number }
  | { kind: 'spin'; velocity: number }
  | { kind: 'brake' }
  | { kind: 'zoom'; factor: number }
  | { kind: 'toss'; speed: number }
  | { kind: 'dragPoint'; id: PointId; to: Vec3 }
  | { kind: 'cut'; plane: Plane }
  | { kind: 'undo' }
  | { kind: 'redo' };
export interface HandFrame {
  readonly timestampMs: number;
  readonly hands: readonly {
    readonly landmarks: readonly Vec3[];
    readonly handedness: 'Left' | 'Right';
  }[];
}
export type GestureMode = 'explore' | 'construct' | 'cut_unfold' | 'play';
export interface GestureState {
  readonly mode: GestureMode;
  readonly active: boolean;
  readonly sinceMs: number | null;
}
```

## Quy tắc

1. `packages/*` không dùng DOM, React, Three, MediaPipe, mạng.
2. Chỉ import qua `@jld/<gói>`.
3. Không `any`, không `eval`.
4. Tệp `.ts/.tsx` mở đầu bằng `// © 2026 JLD. Bảo lưu mọi quyền.`
5. Thời gian lấy từ `HandFrame.timestampMs`, không gọi đồng hồ trong lõi.
6. Vòng vẽ 3D nằm ngoài state React.
7. Chữ trên giao diện và thông báo lỗi bằng tiếng Việt.
8. Video không rời máy; không ghi log khung hình.

## Cách làm mỗi lượt

- Một tính năng, sửa ít tệp nhất, kèm test.
- Chạy `pnpm check:all` trước khi xong.

## Chữ ký hàm

- `validateGeoSpec(input: unknown): Result<GeoSpec, 'INVALID'>`
- `solve(doc): Result<Scene, 'INVALID' | 'NOT_FOUND' | 'UNSATISFIABLE'>`
- `section(scene, plane): Result<Polygon, 'NO_INTERSECTION' | 'DEGENERATE'>`
- `step(state, frame): { state; commands }`

## Cử chỉ Mốc 1 (theo kế hoạch v3.0)

- Xòe tay giữ 0,5 giây: bật điều khiển.
- Nắm tròn giữ 0,3 giây: ngắt, hình giữ vị trí trước lúc ngón co.
- Chụm vào khoảng trống rồi kéo: xoay; nhả nhanh thì quay theo đà.
- Giơ lòng bàn tay khi đang quay: phanh.
- Hai tay chụm, kéo ra vào: phóng to, thu nhỏ.
- Hất nhanh lên khi xòe tay: khối bay lên rồi về chỗ.
- Mọi thao tác tay đều có đường thay thế bằng chuột và cảm ứng.

## Cổng qua mốc

| Mốc | Điều kiện                                                                           |
| --- | ----------------------------------------------------------------------------------- |
| 0   | Camera và nhận tay chạy được trên A36 (Zalo), iPhone Safari, hoặc có phương án thay |
| 1   | Đạt chỉ tiêu mục 5.4 của kế hoạch                                                   |
| 2   | 20 đề thật có đáp án đều đúng                                                       |
| 3   | Người thử chơi hết một màn không cần trợ giúp                                       |
| 4   | Đạt cổng bảo mật và pháp lý mục 9                                                   |

## Lệnh

- `pnpm dev`: chạy màn hình Mốc 0.
- `pnpm test`: kiểm thử.
- `pnpm check:all`: toàn bộ cổng kiểm tra.
- `pnpm format`: định dạng mã.
- `pnpm build`: đóng gói.
