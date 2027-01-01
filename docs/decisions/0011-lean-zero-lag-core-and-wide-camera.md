# ADR-0011: Lean Zero-Lag Core & Wide Camera Stage

- **Trạng thái:** Đã chấp nhận
- **Ngày:** 2027-01-01
- **Nhánh:** `refactor/lean-zero-lag-core` (tách từ `feat/2d-hand-yellow-and-corner-flick-delete` tại `2d5fdad`)
- **Liên quan:** `apps/web/src/features/hand-input/*`, `packages/gesture-engine/src/*`, `apps/web/src/features/viewport-3d/*`, `apps/web/src/app/App.tsx`, `apps/web/src/styles/tokens.css`, `scripts/bench-ar.mjs`

## Bối cảnh

Ưu tiên tối thượng của dự án là tốc độ nhận tay `25–30 Hz+` (`detectMs ≤ 30 ms`), độ trễ bám tay 2D gần bằng `0`, và góc camera rộng thoáng để thao tác kéo thả và gạt góc xóa thoải mái. Phiên bản trước bị chậm do: `numHands: 2` mặc định, `evaluateGpuSlowGuard` dính phiên `CPU`, `WebGLRenderer` chạy `144 FPS` với `MeshPhongMaterial` + đèn động + `pixelRatio = 1.5`, ngoại suy `Lead Predictor` gây vọt lố/kéo đuôi, `object-fit: cover` cắt mép cảm biến webcam, và `setMetrics` gây React re-render liên tục.

## Quyết định

1. **Đường ống CV đơn tuyến (`hand-input`):**
   - Duy nhất 1 ES Module Worker (`worker.ts` + `worker-supervisor.ts`), bỏ nhánh `runtime === 'main'` trong `App.tsx`.
   - Mặc định cứng `numHands = 1`, khóa mặc định `GPU`, gỡ bỏ `evaluateGpuSlowGuard` & `autoCpuSessionRef` (chỉ fallback CPU khi WebGL2/GPU thực sự lỗi khởi tạo hoặc crash).
   - Kích hoạt gửi frame trực tiếp từ `video.requestVideoFrameCallback` (fallback kiểm tra `video.currentTime`), kích thước ảnh đầu vào `<= 256px` (`256×144` cho 16:9).
2. **Wide & Far Camera (Bất biến 2):**
   - Camera 3D: `fov = 58°` (cũ `44°`), `cameraZ = 9.0` (cũ `6.2`), `cameraY = 0.35`, `far = 100` (cũ `60`), `floorY = -3.4`.
   - Unproject `screenToWorldAtZ0` dùng `Raycaster` giao mặt phẳng `z = 0` thay xấp xỉ `visibleHalfW/H`.
   - Webcam: `640×360` tỷ lệ `16:9` gốc + `zoom: capabilities.zoom.min` (nếu hỗ trợ), CSS `.ar-video { object-fit: contain; }` kết hợp `computeContainRect` ánh xạ 1:1.
3. **Đồ họa 3D & 2D siêu nhẹ:**
   - `WebGLRenderer`: `antialias: false`, `shadowMap.enabled = false`, `pixelRatio = 1` và giới hạn render 3D `60 FPS` khi AR bật.
   - `MeshBasicMaterial` bán trong suốt + `LineSegments`; xóa 3 đèn động, `shadowMesh`, `contactOrb`, `badgeSprite`.
   - Tay 2D **1-pass**: 1 `stroke` xương + 1 `fill` khớp, màu vàng `#FACC15` mặc định, `0 shadowBlur`, `0 gradient`, `DPR = 1`, Zero-GC.
4. **Zero-Tail & Tinh gọn cử chỉ:**
   - Xóa `lead-predictor.ts`, `view-snap.ts`, `motion.ts`; thay bộ lọc tay 2D bằng One-Euro cao-beta (`minCutoff = 3.5`, `beta = 35`) + Direct-Snap (`dispIso >= 0.015` hoặc `speed >= 0.35`).
   - Giữ đúng lõi: kéo 1:1 (`point_carry`), gạt/kéo góc xóa (`corner-delete` + Undo 4s), xoay 1 tay tuyến tính nhẹ tùy chọn (`enableRotate`), zoom 2 tay tỷ lệ.
   - Cập nhật HUD/legend trực tiếp qua DOM `ref` (**0 React re-render** khi đang theo dõi tay), xuất telemetry tại `window.__JLD_PERF__`.

## Đánh đổi & Hệ quả

- Bỏ xoay/trượt quán tính, Magnetic View-Snap, `edgeOrbit`, `axisAssist`, phanh 5 ngón và bóng đổ/ánh sáng PBR để đổi lấy độ mượt tối đa, không tranh GPU với MediaPipe và mã nguồn tinh gọn dễ bảo trì.
