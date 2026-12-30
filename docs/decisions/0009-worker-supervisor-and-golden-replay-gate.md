# ADR-009: Worker Supervisor FSM, Bảo toàn Camera nhánh Main và Cổng Golden Landmark Replay

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-30
- Bổ sung cho: ADR-008
- Liên quan: `apps/web/src/features/hand-input/worker-supervisor.ts`, `apps/web/src/features/hand-input/delegate-guard.ts`, `apps/web/src/features/viewport-3d/wire-geometry.ts`, `apps/web/src/app/App.tsx`, `apps/web/src/features/hand-input/Spike.tsx`, `tests/gesture/golden-replay.test.ts`, `tests/hand-input/worker-supervisor.test.ts`, `tests/viewport-3d/resource-dispose.test.ts`

## Bối cảnh

Dù CI tĩnh và unit test ban đầu đạt exit code 0, hai nhóm lỗ hổng nghiêm trọng vẫn có thể lọt qua: (1) vòng đời respawn Worker phía Main Thread nằm inline, nhân đôi giữa `App.tsx` và `Spike.tsx` nên chưa được kiểm thử xác định; (2) nhánh suy luận luồng chính (`main`) vẫn tắt camera khi `detectForVideo` lỗi trên GPU; (3) chưa có cổng replay đa frame cho `gesture-engine` và chưa có bài test khóa `.dispose()` WebGL / cấm `window.blur`.

## Quyết định

1. **Tách `worker-supervisor.ts` thuần FSM cho Main Thread:**
   - Quản lý tập trung chu trình `idle → initializing → ready → recovering → fatal | disposed`, dùng chung cho `App.tsx` và `Spike.tsx`.
   - Tuyệt đối không chạm `MediaStream`; giữ tối đa 1 lần respawn CPU mỗi phiên; bắt buộc gửi `{ type: 'dispose' }` → chờ ack `{ type: 'disposed' }` (timeout `150 ms`) → `terminate()` → mới spawn Worker mới với `delegatePreference: 'CPU'`.
   - Mở khóa `inFlight` trên mọi nhánh `result` / `dropped` / `error` / `onerror`, bỏ qua mọi thông điệp từ Worker cũ, và luôn gọi `.close()` trên `ImageBitmap` khi bị từ chối hoặc lệch epoch.
2. **Bảo toàn camera khi lỗi GPU ở nhánh `main` (`decideMainRuntimeFailure`):**
   - Tách hàm thuần `decideMainRuntimeFailure` trong `delegate-guard.ts`: lỗi GPU lần đầu ở luồng chính chuyển mềm sang CPU (`App.tsx` chuyển Worker CPU, `Spike.tsx` tạo `LandmarkerHandle` CPU) trong khi giữ sống camera; chỉ tắt camera khi đã ở CPU hoặc đã fallback trước đó.
3. **Cổng khóa hồi quy tự động (Anti-Whack-a-Mole) trong `pnpm check:all`:**
   - `tests/gesture/golden-replay.test.ts` + `tests/gesture/golden/landmark-replay.golden.json`: khóa 3 kịch bản đa frame (xoay nhanh 1 tay, chuyển `1→2` tay zoom Zero-Jump, mất tay `< 250 ms` vs `> 250 ms`) bằng RLE chuỗi lệnh + bất biến định lượng, hỗ trợ nạp trực tiếp mảng `lm` 63 số.
   - `tests/hand-input/worker-supervisor.test.ts`: 6 bài test xác định 100% bằng timer inject cho toàn bộ FSM.
   - `tests/viewport-3d/resource-dispose.test.ts`: spy `InstancedMesh.prototype.dispose` (5 lần), `SphereGeometry.prototype.dispose` (1 lần qua `wire-geometry.ts`) và kiểm tĩnh cấm `addEventListener('blur'` ở `App.tsx` / `Spike.tsx`.

## Hệ quả & Checklist Nghiệm thu Runtime (Windows Chrome)

- **Lợi ích:** Triệt tiêu hoàn toàn khoảng trống CI giữa tầng Worker/Main/3D/Gesture mà không thêm dependency mới; giữ sạch `tsconfig.pure.json`.
- **Checklist kiểm chứng thực tế trên trình duyệt (`[CHƯA CHẠY THẬT]`):**
  1. Giơ 2 tay ở chế độ `AUTO` → thấy banner *"Đang tối ưu sang CPU (WASM SIMD)…"*, console không có `Error: ModuleFactory not set`.
  2. Camera không tắt và không chớp đen mất stream trong suốt pha chuyển đổi.
  3. Delegate chuyển sang `CPU (tự chuyển)` và giữ tốc độ nhận tay `≥ 20 Hz`.
  4. Mở DevTools hoặc bấm sang màn hình phụ → camera vẫn hoạt động bình thường.
  5. Bật/tắt AR 10 lần liên tiếp không gặp cảnh báo mất WebGL context.
