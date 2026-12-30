# ADR-008: Smart Delegate Fallback (GPU → CPU WASM SIMD), đầu vào 192×144 và Bàn tay Hologram XR

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-30
- Thay thế một phần: ADR-007 (bổ sung khối lòng bàn tay liền mạch, ẩn tay 3D khi bật `AR Camera`, thêm Smart Delegate Fallback và pre-warm shader)
- Liên quan: `apps/web/src/features/hand-input/delegate-guard.ts`, `apps/web/src/features/hand-input/worker.ts`, `apps/web/src/features/metrics/index.ts`, `apps/web/src/features/viewport-3d/hand-layout.ts`, `apps/web/src/features/viewport-3d/hand-renderer.ts`, `apps/web/src/app/App.tsx`

## Bối cảnh

Kiểm thử thực tế trên Windows (kể cả khi `0 hình` 3D) cho thấy khi vừa xuất hiện 2 tay, tốc độ nhận tay sập từ `17–22 Hz (41–55 ms)` xuống `2–6 Hz (201–376 ms, frame đầu 1706 ms)` và tốc độ render 3D tụt từ `102–122 FPS` xuống `61–68 FPS`. Nguyên nhân chính là tranh chấp WebGL2 GPU Process giữa MediaPipe Stage 2 (Landmark 21 điểm × 2 tay) và Three.js, cộng thêm đầu vào `256×192`, lazy shader compile, overdraw trong suốt của tay 3D cũ và việc clear canvas 2D toàn màn hình ở 144 Hz.

## Quyết định

1. **Đầu vào Worker bảo toàn tỷ lệ (`maxSide = 192 px`) & Smart Delegate Fallback bằng Respawn Worker (`delegate-guard.ts`, `landmarker.ts`, `worker.ts`):**
   - Dùng `computeScaledSize(videoWidth, videoHeight, 192)` (`resizeQuality: 'low'`) giữ nguyên tỷ lệ khung hình webcam (4:3 → `192×144`, 16:9 → `192×108`, 9:16 → `108×192`), giữ chặt 1-in-flight và `bitmap.close()` trong `finally`.
   - Áp đặt bất biến **1 ES Module Worker = tối đa 1 lần `createLandmarker`** để tránh lỗi `ModuleFactory not set` do ES Module cache của MediaPipe. Khi `GPU` init lỗi hoặc `detectMs > 90 ms` liên tiếp `5` frame có tay, Worker đóng model GPU và gửi `{ type: 'request-cpu-fallback', reason }` về main thread; main thread giữ nguyên camera sống ở trạng thái `recovering`, đợi Worker cũ `{ type: 'disposed' }` (timeout `150 ms`) rồi `terminate()` và spawn Worker mới với `delegatePreference: 'CPU'` (ghi nhớ ưu tiên CPU trong phiên hiện tại).
   - Áp dụng `evaluateGpuSlowGuard` cho cả nhánh `main` (`Siêu nhạy` / `Luồng chính`) và tách chặng đo `bitmapMs`, `detectMs`, `loopMs` trong `metrics/index.ts` và `Spike.tsx`.

2. **Triệt tiêu tải thừa nhánh "có tay" (`hand-renderer.ts`, `App.tsx`):**
   - Gọi `handRenderer.warmUp(renderer, camera)` ngay khi khởi tạo scene (đã pre-allocate `instanceColor`) để tránh lazy shader compile.
   - Early-exit `handRenderer.update()` khi 0 tay; nén `ripples` tại chỗ (Zero-GC), chỉ `clearRect` canvas 2D khi thực sự chuyển từ có nét sang trống.
   - Khử trùng `fpsTimer` khi `cameraActive`; change-gate `setMetrics` (`hasHudMetricsChanged`) và `setActiveLegend`.

3. **Redesign Bàn tay Hologram XR & Con trỏ AR tối giản (`hand-layout.ts`, `hand-renderer.ts`):**
   - Khi bật `AR Camera`: ẩn hoàn toàn bàn tay 3D, chỉ hiển thị vòng tâm mảnh (`RingGeometry` + `CircleGeometry`) tại điểm chụm/đầu ngón trỏ, co gọn `1.0 → 0.64` khi chụm hoặc giữ chọn.
   - Khi tắt `AR Camera`: thu gọn tỷ lệ còn ~46% neo quanh `indexTip`, bổ sung khối lòng bàn tay liền mạch đa giác khép kín (16 đỉnh / 28 tam giác mỗi tay), 15 xương ngón `openEnded = true` thuôn `0.86` khớp bán kính khớp cầu (`depthWrite: true, transparent: false`) và bảng màu trắng băng/cyan nhạt đồng nhất.

## Đánh đổi & Hệ quả

- **Lợi ích:** Triệt tiêu xung đột GPU Process trên Windows khi nhận 2 tay, giảm hẳn chi phí render/clear khi có tay và nâng thẩm mỹ XR gọn sạch, không bóng ma khi bật `AR Camera`.
- **Đánh đổi:** Trên máy mà `GPU` chậm liên tiếp 5 frame, ứng dụng chấp nhận chuyển một lần sang `CPU (WASM SIMD)` để giữ ổn định tốc độ khung hình 3D và độ trễ tay.
