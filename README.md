# JLD — Hình học không gian điều khiển bằng tay

Thao tác, xoay và khám phá hình học không gian 3D bằng cử chỉ tay qua webcam, chạy hoàn toàn trên trình duyệt.

<!-- Thay <owner>/<repo> khi đẩy lên GitHub -->
[![CI](https://github.com/<owner>/<repo>/actions/workflows/ci.yml/badge.svg)](https://github.com/<owner>/<repo>/actions/workflows/ci.yml)

<!-- Demo GIF: docs/assets/demo.gif -->
**Live Demo:** _sắp có_ <!-- URL -->

## Kiến trúc

```mermaid
flowchart LR
  Cam["Webcam (Video Frame)"] --> W
  subgraph W["MediaPipe Web Worker"]
    HL["HandLandmarker (@mediapipe/tasks-vision)"]
  end
  HL -- "landmarks + timestampMs" --> G
  subgraph G["Pure TS Gesture Engine (tsconfig.pure.json)"]
    P["Pose & Motion (motion.ts)"] --> M["State Machine (machine.ts)"] --> C["Command"]
  end
  PT["Pointer / Touch Input"] -- "Command" --> V
  C --> V
  subgraph V["Three.js rAF Viewport"]
    GK["geo-kernel"] --> R["Renderer (requestAnimationFrame)"]
  end
```

Chuột và cảm ứng phát cùng loại `Command` với bộ nhận diện cử chỉ tay, giữ một đường dẫn điều khiển thống nhất cho tầng 3D.

## Hệ thống 4 cử chỉ

| Mã | Cử chỉ | Hành vi | Thông số thực tế (`machine.ts`) |
| --- | --- | --- | --- |
| P1 | 2 tay cùng chụm | Zoom + xoay 3D theo trục 2 tay | Ngưỡng tỉ lệ `0.42`, vùng zoom `0.78–1.28` |
| P2 | 1 ngón trỏ | Rà chọn, giữ yên để khóa và dời 1:1 + flick khi thả | Dwell `600 ms`, dung sai rung `0.035`, cửa sổ flick `150 ms` |
| P3 | 1 tay chụm 2 ngón hoặc cụm 5 ngón | Xoay 360° mọi hướng + spin | CD Gain `0.85 → 2.8`, trục phụ nén `18%` |
| P4 | Xòe thẳng 5 ngón | Thả hình và giữ yên để phanh dừng | Giữ yên `150 ms`, vùng bảo vệ sau thả `320 ms` |

## Điểm nhấn kỹ thuật

| Hạng mục | Thiết kế & con số kiểm chứng |
| --- | --- |
| Công thái học chống mỏi tay | Velocity-Based CD Gain `0.85 → 2.8` (smoothstep `1 → 7` palms/s); Edge-Zone Auto-Orbit biên `12%`, bán kính thoải mái `0.25` (ramp `0.15`), tốc độ tối đa `0.75`, chặn `dt ≤ 50 ms`; Smart Axis-Assist `8°–12°` (nén trục phụ còn `18%`). |
| Ranh giới `tsconfig.pure.json` | `lib: ["ES2022"]`, `types: []` cho `packages/*/src`. ESLint cấm `react`, `three`, `@mediapipe/**`, `**/apps/**`, `node:*` cùng globals DOM/Web (`window`, `document`, `navigator`, `fetch`, ...). Thời gian truyền qua `timestampMs` (cấm `Date.now()`). |
| Web Worker Offload | Chế độ mặc định `'worker'` trong `apps/web/src/app/App.tsx` (nhãn UI `'Worker 144 FPS'` là mục tiêu thiết kế, không phải số đo benchmark). Khung hình truyền qua transferable `postMessage`. Có chế độ dự phòng `'main'` ("Siêu nhạy GPU"). |
| Cổng kiểm định `pnpm check:all` | 7 bước nối tiếp: `check:headers` → `check:secrets` → `check:licenses` → `typecheck` (`pure` + `web`) → `lint` → `test` (Vitest) → `build` (Vite 7). |
| CI trên GitHub Actions | `.github/workflows/ci.yml` chạy `pnpm install --frozen-lockfile` và `pnpm check:all` trên `ubuntu-latest` (Node từ `.nvmrc`, pnpm từ `packageManager`). |

## Tài liệu quyết định kiến trúc (ADR)

Xem toàn bộ tại [`docs/decisions/`](docs/decisions/):

- [`0001-modular-monolith.md`](docs/decisions/0001-modular-monolith.md) — Kiến trúc modular monolith nền tảng.
- [`0002-pure-ts-gesture-engine.md`](docs/decisions/0002-pure-ts-gesture-engine.md) — Tách lõi Gesture Engine bằng TypeScript thuần.
- [`0003-worker-offload-144hz.md`](docs/decisions/0003-worker-offload-144hz.md) — Đẩy MediaPipe sang Web Worker để giữ mượt viewport 3D.
- [`0004-ergonomic-cd-gain-and-axis-assist.md`](docs/decisions/0004-ergonomic-cd-gain-and-axis-assist.md) — Công thái học chống mỏi vai bằng CD Gain, Edge Auto-Orbit và Axis-Assist.

## Chạy cục bộ

Yêu cầu: **Node.js 22** (`.nvmrc`; `engines.node >= 20`) và **pnpm 10** (`packageManager: "pnpm@10.0.0"`).

```bash
corepack enable
pnpm install
pnpm dev
```

Các lệnh thường dùng:

- `pnpm dev`: chạy `node ../../scripts/assets.mjs && vite --host` (lần đầu cần mạng để tải mô hình và WASM vào `apps/web/public`).
- `pnpm test`: chạy bộ unit test bằng Vitest.
- `pnpm build`: tải asset cần thiết và build bản production bằng Vite 7.
- `pnpm check:all`: chạy đầy đủ 7 cổng kiểm định trước khi commit/mở PR.

> **Lưu ý Windows PowerShell 5.1:** khi nối nhiều lệnh, dùng `;` thay cho `&&`.

## Cấu trúc thư mục

- `apps/web/`: ứng dụng React 19 + Three.js (`^0.180`) + MediaPipe Tasks Vision (`^0.10`) + Vite 7.
- `packages/gesture-engine/`: lõi nhận diện tư thế, bộ lọc, công thái học và state machine thuần TypeScript.
- `packages/geo-kernel/`: nhân hình học thuần TypeScript.
- `packages/game-rules/`: quy tắc trò chơi thuần TypeScript.
- `workers/edge-api/`: mã nguồn worker edge API.
- `scripts/`: công cụ kiểm tra header, secret, license, tải asset và xuất context.
- `docs/`: tài liệu ADR, đặc tả và hướng dẫn vận hành.

## Giấy phép

Bản quyền © 2026 JLD — `UNLICENSED`, xem [`LICENSE`](LICENSE).
