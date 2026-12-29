# ADR-001: Tách lõi Gesture Engine bằng TypeScript thuần

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-29
- Liên quan: `tsconfig.pure.json`, `eslint.config.js`, `packages/gesture-engine/`, `packages/geo-kernel/`, `packages/game-rules/`

## Bối cảnh

Xử lý cử chỉ tay 3D có nhiều trạng thái chuyển tiếp nhạy cảm (dwell, debounce, flick, xoay hai tay). Nếu trộn logic này vào React component, DOM hoặc Three.js thì khó tái lập lỗi, unit test phải dựng môi trường giả lập nặng nề (jsdom, WebGL, MediaPipe) và khó đảm bảo cùng đầu vào luôn cho cùng đầu ra.

## Quyết định

Tách lõi xử lý vào các package thuần TypeScript (`packages/gesture-engine`, cùng `packages/geo-kernel` và `packages/game-rules`) với hai hàng rào kiểm tra tự động:

- Biên dịch bằng `tsconfig.pure.json` đặt `"lib": ["ES2022"]` và `"types": []`, loại bỏ hoàn toàn kiểu dữ liệu DOM/Node ở tầng typecheck.
- Áp dụng ESLint trong `eslint.config.js` cho `packages/**/*.ts`:
  - `no-restricted-imports`: cấm `react`, `react*/**`, `three`, `three/**`, `@mediapipe/**`, `**/apps/**`, `@jld/web`, `node:*`.
  - `no-restricted-globals`: cấm `window`, `document`, `navigator`, `fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`.
- Cấm gọi `Date.now()` bên trong lõi; mọi hàm đều nhận thời gian tường minh qua `timestampMs` từ tầng gọi.

Đầu ra của engine là các đối tượng lệnh (`Command`) thuần dữ liệu để tầng ứng dụng chuyển tiếp tới `geo-kernel` và renderer.

## Đánh đổi & Hệ quả

- **Lợi ích:** Cùng chuỗi landmarks và `timestampMs` luôn sinh ra cùng chuỗi `Command` (100% deterministic), dễ ghi lại và phát lại để gỡ lỗi.
- **Lợi ích:** Unit test bằng Vitest chạy trực tiếp trên Node, không cần jsdom hay GPU giả lập; ranh giới kiến trúc được CI cưỡng chế thay vì chỉ dựa vào quy ước miệng.
- **Đánh đổi:** Tầng `apps/web` phải viết lớp adapter để chuyển đổi landmarks, kích thước viewport và `timestampMs` vào lõi trước khi áp dụng lệnh lên Three.js.
- **Đánh đổi:** Quy trình kiểm tra phải duy trì thêm một bước typecheck riêng (`tsc -p tsconfig.pure.json`) song song với `apps/web/tsconfig.json`.
